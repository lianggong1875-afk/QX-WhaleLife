import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {inspectWorldSnapshot} from './dry-run.mjs';

const asOf = '2026-12-15T20:01:00+08:00';
const dueAt = '2026-12-16T19:30:00+08:00';
const secret = 'SYNTHETIC_PRIVATE_MARKER_NEVER_RETURN';
const cli = fileURLToPath(new URL('./dry-run.mjs', import.meta.url));
const sample = fileURLToPath(new URL('./fixtures/minimal/', import.meta.url));
const alarm = {at: dueAt, note: secret, setAt: '2026-12-15T12:00:00.000Z', source: 'plan'};
const ready = {version: 1, alarm, spend: {day: '2026-12-15', yuan: 0}, partnerContact: {outgoing: {at: 0, text: secret}}, [secret]: true};
const key = f => createHash('sha256').update(readFileSync(f)).digest('hex');

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'qx-w07-copy-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}
function use(t, state = ready) {
  const snapshot = temporary(t);
  const file = join(snapshot, 'life.json');
  writeFileSync(file, JSON.stringify(state));
  return {snapshot, file};
}
function invoke(snapshot, options = []) {
  const out = spawnSync(process.execPath, [cli, '--snapshot', snapshot, '--as-of', asOf, ...options], {encoding: 'utf8'});
  assert.equal(out.stderr, '');
  return {status: out.status, body: JSON.parse(out.stdout), stdout: out.stdout};
}

test('published shape fixture converts explicit future plan to one review-only compatibility candidate', () => {
  const r = invoke(sample, ['--confirm-offline-copy', '--count-wakes']);
  assert.equal(r.status, 0);
  assert.equal(r.body.alarmDecision, 'ready_for_separate_owner_review');
  assert.deepEqual(r.body.stagedCounts, {appointmentCandidates: 1, runnableImported: 0});
  assert.equal(r.body.wakes.validDistinct, 2);
  assert.equal(r.body.wakes.bySource.review, 1);
  assert.equal(r.body.wakes.bySource.fallback, 1);
  assert.doesNotMatch(r.stdout, /synthetic-session|整理计划|2026-12|qx-w07-copy/i);
});

test('drops source text, opaque identifiers, timestamps, finance and unknown field names; leaves copy unchanged', t => {
  const {snapshot, file} = use(t);
  const before = key(file);
  // If unwittingly traversed, this forbidden/unparseable content would not be valid life input.
  mkdirSync(join(snapshot, '.horon'));
  writeFileSync(join(snapshot, '.horon', 'life.json'), secret);
  writeFileSync(join(snapshot, 'compactions.jsonl'), secret);
  const out = invoke(snapshot, ['--confirm-offline-copy']);
  assert.equal(out.status, 0);
  assert.equal(out.body.ignoredFields.privateContact, 1);
  assert.equal(out.body.ignoredFields.costState, 1);
  assert.equal(out.body.ignoredFields.unknown, 1);
  assert.equal(out.body.wakes.inspected, false);
  assert.equal(key(file), before);
  assert.ok(!out.stdout.includes(secret));
  assert.ok(!out.stdout.includes(snapshot));
  assert.ok(!out.stdout.includes(dueAt));
});

test('pending delivery, fallback, past, malformed time and unsafe title are not stageable', t => {
  const {snapshot, file} = use(t);
  for (const [state, alarmDecision] of [
    [{version: 1, alarm, delivering: {messageId: secret}}, 'blocked_pending_wake'],
    [{version: 1, alarm: {...alarm, source: 'fallback'}}, 'fallback_not_imported'],
    [{version: 1, alarm: {...alarm, at: asOf}}, 'due_or_past_not_imported'],
    [{version: 1, alarm: {...alarm, at: '2026-02-30T19:30:00+08:00'}}, 'invalid'],
    [{version: 1, alarm: {...alarm, note: '\n'}}, 'title_requires_manual_review'],
    [{version: 1}, 'absent'],
  ]) {
    writeFileSync(file, JSON.stringify(state));
    const r = inspectWorldSnapshot({snapshot, asOf});
    assert.equal(r.alarmDecision, alarmDecision);
    assert.deepEqual(r.stagedCounts, {appointmentCandidates: 0, runnableImported: 0});
  }
});

test('wake log remains optional; explicitly counted records are aggregate, validated, and deduplicated', t => {
  const {snapshot} = use(t);
  assert.deepEqual(inspectWorldSnapshot({snapshot, asOf, countWakes: true}).wakes, {inspected: true, available: false});
  const dir = join(snapshot, 'life'); mkdirSync(dir);
  const w = {scheduledAt: '2026-12-13T23:00:00Z', deliveredAt: '2026-12-13T23:01:00Z', source: 'first', lateMs: 60000};
  const lines = [JSON.stringify({...w, extra: secret}), JSON.stringify(w), secret, JSON.stringify({...w, lateMs: 0}), JSON.stringify({...w, source: secret})];
  const file = join(dir, 'wakes.jsonl'); writeFileSync(file, lines.join('\n'));
  const before = key(file);
  const out = invoke(snapshot, ['--confirm-offline-copy', '--count-wakes']);
  assert.equal(out.status, 0);
  assert.equal(out.body.wakes.records, 5);
  assert.equal(out.body.wakes.validDistinct, 1);
  assert.equal(out.body.wakes.invalid, 3);
  assert.equal(out.body.wakes.duplicates, 1);
  assert.equal(out.body.wakes.bySource.first, 1);
  assert.equal(key(file), before);
  assert.ok(!out.stdout.includes(secret));
});

test('unconfirmed, mutating, oversized, unsupported-version and invalid UTF-8 inputs fail with code-only output', t => {
  const {snapshot, file} = use(t);
  assert.deepEqual(invoke(snapshot).body, {ok: false, code: 'offline_copy_confirmation_required'});
  assert.equal(invoke(snapshot, ['--confirm-offline-copy', '--apply']).body.code, 'dry_run_only');
  for (const [input, code] of [
    [JSON.stringify({version: 2, raw: secret}), 'unsupported_life_schema'],
    [secret, 'invalid_life_json'],
    [' '.repeat(256*1024+1), 'file_size_limit'],
    [Buffer.from([0xff, 0x80]), 'invalid_utf8'],
  ]) {
    writeFileSync(file, input);
    const r = invoke(snapshot, ['--confirm-offline-copy']);
    assert.equal(r.status, 1);
    assert.equal(r.body.code, code);
    assert.ok(!r.stdout.includes(secret));
    assert.ok(!r.stdout.includes(snapshot));
  }
});

test('refuses regular-looking hardlinks (including owned-looking directory root)', t => {
  const {snapshot, file} = use(t);
  linkSync(file, join(snapshot, 'second-name'));
  assert.equal(invoke(snapshot, ['--confirm-offline-copy']).body.code, 'file_not_regular_single_link');
});

test('refuses symlink files', t => {
  const input = temporary(t); const other = temporary(t);
  const file = join(other, 'life.json'); writeFileSync(file, JSON.stringify(ready));
  try {symlinkSync(file, join(input, 'life.json'));}
  catch (e) {
    if (process.platform === 'win32' && e.code === 'EPERM')
      return t.skip('Windows file symlinks require Developer Mode; junctions and hard links are tested separately');
    throw e;
  }
  assert.equal(invoke(input, ['--confirm-offline-copy']).body.code, 'file_not_regular_single_link');
});

test('refuses optional log links, linked root, and Horon-selected paths', t => {
  const input = temporary(t), other = temporary(t);
  writeFileSync(join(other, 'life.json'), JSON.stringify(ready));
  const kind = process.platform === 'win32' ? 'junction' : 'dir';
  const link = join(input, 'alias'); symlinkSync(other, link, kind);
  assert.equal(invoke(link, ['--confirm-offline-copy']).body.code, 'directory_not_regular');
  const live = join(input, '.horon'); mkdirSync(live); writeFileSync(join(live, 'life.json'), JSON.stringify(ready));
  assert.equal(invoke(live, ['--confirm-offline-copy']).body.code, 'forbidden_directory');
  symlinkSync(input, join(other, 'life'), kind);
  assert.equal(invoke(other, ['--confirm-offline-copy', '--count-wakes']).body.code, 'directory_not_regular');
});

test('legacy planned World alarm only becomes a non-runnable inferred candidate from an explicit offline copy', async t => {
 const {makeWorldReviewCandidate} = await import('./dry-run.mjs');
 const {fileURLToPath} = await import('node:url');
 const fixtureSrc = fileURLToPath(new URL('./fixtures/minimal', import.meta.url));
 // Copy the fixture into an OS temp directory so the test does not trip the production
 // path-blacklist guard when the repository itself is checked out under a trial/live root.
 const root = mkdtempSync(join(tmpdir(), 'qx-world-fixture-'));
 t.after(() => rmSync(root, {recursive: true, force: true}));
 cpSync(fixtureSrc, root, {recursive: true});
 const opts = {snapshot: root, asOf: '2026-12-15T20:01:00+08:00', source: 'world-fixture', confirmedOfflineCopy: true};
 const out = makeWorldReviewCandidate(opts);
 assert.equal(out.inventory.stagedCounts.runnableImported, 0);
 assert.equal(out.candidate.status, 'candidate');
 assert.equal(out.candidate.evidence, 'inferred');
 assert.equal(out.candidate.valid_until, '2026-12-16T19:30:00+08:00');
 assert.equal(makeWorldReviewCandidate({...opts, asOf: '2026-12-18T20:01:00+08:00'}).candidate, null);
 assert.throws(() => makeWorldReviewCandidate({...opts, confirmedOfflineCopy: false}), /explicit/);
});
