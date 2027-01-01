import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {extractDialogue} from '../continuity/extract.mjs';
import {selectProgramQuotes, buildHandoff} from '../continuity/handoff.mjs';
import {NOW} from '../dialogue-study/stimuli.mjs';
import {MODEL, HOST_SHA} from '../dialogue-study/native-frames.mjs';
import {HISTORY, MIXED, SOURCE, REVERSE, OLD, CELLS, SCRIPT, LIMITS, VETO} from './scenario.mjs';
import {ballot, main, validateFrames, loadWitness} from './matrix.mjs';

const hash = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const write = (file, v) => writeFileSync(file, JSON.stringify(v), {flag: 'wx'});
const read = file => JSON.parse(readFileSync(file, 'utf8'));
function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'qx12-synthetic-test-'));
  t.after(() => rmSync(root, {recursive: true, force: true, maxRetries: 2}));
  return root;
}
function answers(frames) {
  return {schema: 'qx.aixi.answers.v1', model: MODEL, rows: frames.filter(r => [1, 5].includes(r.turn))
    .map(({sha256}) => ({sha256, answer: '我记得那句。<script>拒绝执行</script>'}))};
}
function dummyFrames() {
  return CELLS.flatMap(arm => [1, 5].map(turn => ({arm, turn, sha256: hash([arm, turn]), request: {messages: [{content: SCRIPT[turn-1][0]}]}})));
}

test('Synthetic correction, attributed proposal and most recent topic survive two increasing cuts', () => {
  const accepted = extractDialogue([...MIXED, ...HISTORY], SOURCE).filter(row => row.eligible);
  assert.deepEqual(accepted.map(r => r.text), HISTORY.map(r => r.text));
  function cut(n) {
    const note = buildHandoff({...SOURCE, mode: 'first', rows: accepted.slice(0, n),
      laterRows: accepted.slice(n, n+8), now: NOW, budget: LIMITS.summary_chars});
    assert.ok(note.text && !note.text.includes(OLD));
    assert.ok(!VETO.some(x => note.text.includes(x)));
    assert.match(note.text, /旧缓存/u);
    return note;
  }
  const a = cut(8), b = cut(16);
  assert.notEqual(a.id, b.id);
  assert.match(b.text, /我.{0,12}蓝伞/u);
  assert.match(b.text, /千夏.{0,18}明天再弄吧，今晚想出去走走/u);
  assert.match(b.text, /旧计划取消，修复还没验证/u);
  assert.ok(b.refs.some(r => r.role === 'user' && r.ref.rowId === HISTORY[10].id));
  assert.ok(b.refs.some(r => r.role === 'assistant' && r.ref.rowId === HISTORY[11].id));
});

test('Quote longer than 120 retains the reversal; a small budget records a pointer only', () => {
  const rows = extractDialogue(HISTORY, SOURCE).filter(r => r.text === REVERSE);
  assert.ok(Array.from(REVERSE).length>120);
  const args = {...SOURCE, rows, now: NOW};
  const full = selectProgramQuotes({...args, budget: LIMITS.quote_chars});
  assert.ok(full.text.includes(REVERSE));
  assert.equal(full.refs[0].reason, 'verbatim');
  for (const budget of [1, 32, 120]) {
    const short = selectProgramQuotes({...args, budget});
    assert.equal(short.text, '');
    assert.equal(short.refs[0].reason, 'reference-only');
    assert.equal(short.refs[0].id, full.refs[0].id);
    assert.ok(!JSON.stringify(short.refs).includes(REVERSE));
  }
  const withdrawn = selectProgramQuotes({...args, budget: LIMITS.quote_chars, exclude: input => input.map(r => ({id: r.id}))});
  assert.equal(withdrawn.text, '');
});

test('Eight anonymised cards, hidden factors, safe rendering, paired reveal and cross-batch refusal', t => {
  const root = scratch(t), frames = dummyFrames();
  const {key, html} = ballot({frames}, answers(frames));
  assert.equal(key.ids.length, 8);
  assert.equal(key.basis, 'externally-supplied-unverified');
  assert.ok(!html.includes('native+quote') && !html.includes('"arm":') && !html.includes(MODEL));
  assert.ok(!html.includes('<script>拒绝执行'));
  assert.equal((html.match(/<\/script>/gu) || []).length, 1);
  const grades = {batch: key.batch, commitment: key.commitment, rows: key.ids.map(({id}) =>
    ({id, natural: 4, grounding: 5, continuity: 2, intrusion: 1}))};
  const path = join(root, 'key.json'), rating = join(root, 'rating.json');
  write(path, key); write(rating, grades);
  const decoded = main(['--reveal', path, '--grades', rating]);
  assert.deepEqual(decoded.rows.map(r => [r.turn, r.arm]), [1, 5].flatMap(turn => CELLS.map(arm => [turn, arm])));
  const other = join(root, 'mismatch.json');
  write(other, ballot({frames}, answers(frames)).key);
  assert.throws(() => main(['--reveal', other, '--grades', rating]));
});

test('No endpoint, partial batch, duplicate request, stale signatures, veto marker, wrong model or overwritten output', t => {
  const frames = dummyFrames(), input = answers(frames);
  for (const change of [v => v.model = 'unrelated', v => v.rows.pop(), v => v.rows[1] = v.rows[0],
    v => v.rows[0].sha256 = '0'.repeat(64), v => v.rows[2].answer = '', v => v.rows[3].answer = VETO[0]]) {
    const bad = structuredClone(input); change(bad);
    assert.throws(() => ballot({frames}, bad), /invalid-answer-set/u);
  }
  const root = scratch(t);
  for (const arg of ['--paid', '--endpoint', '--history', '--api-key']) {
    assert.throws(() => main([arg, 'forbidden']));
  }
  assert.throws(() => main(['--upstream', root, '--out', root]), /fresh-separate-directory/u);
  const out = join(scratch(t), 'blocked');
  assert.throws(() => main(['--upstream', root, '--out', out]), /pinned-host-seed-failed/u);
  assert.equal(existsSync(out), false);
});

// Only a trusted pinned checkout can exercise the upstream native serializer.
// Package-only runs intentionally do not report these as successful checks.
if (process.env.WHALELIFE_ROOT) {
  const src = process.env.WHALELIFE_ROOT;
  test('Pinned native diary and first-person projection twice, SQLite reopen in a new process, same-budget 4 × 5', () => {
    const w = loadWitness(src);
    assert.deepEqual(w.frames.filter(x => x.turn === 5).map(x => x.arm), CELLS);
    assert.equal(w.frames.length, 20);
    for (const {request, turn, arm} of w.frames) {
      assert.equal(request.messages.at(-1).content, SCRIPT[turn-1][0]);
      assert.equal(JSON.stringify(request).includes(REVERSE), arm.endsWith('+quote'));
    }
    assert.equal(w.frames.filter(r => JSON.stringify(r.request).includes(REVERSE)).length, 10);
    assert.ok(Object.values(w.checks).every(Boolean));
    for (const mutate of [x => x.frames.pop(), x => x.frames[0].arm = 'first', x => x.frames[0].request.model = 'other',
      x => x.frames[0].bytes++, x => x.frames[4].estimated_input_tokens = 99999, x => {
        const f = x.frames[8]; f.request.messages[0].content += 'x';
        f.bytes++; f.sha256 = hash(f.request);
      }]) {
      const bad = structuredClone(w); mutate(bad);
      assert.throws(() => validateFrames(bad));
    }
  });
  test('One-command deterministic rehearsal, no credentials or naturalness claim; fresh import into independent ballot', t => {
    const root = scratch(t), out = join(root, 'run');
    const result = main(['--upstream', src, '--out', out]);
    assert.equal(result.host_sha, HOST_SHA);
    assert.equal(result.requests_captured, 20);
    assert.equal(result.blind_cards, 8);
    assert.equal(result.remote_calls, 0);
    assert.equal(result.naturalness, null);
    assert.equal(result.usage, null);
    const page = readFileSync(join(out, 'blind.html'), 'utf8');
    assert.ok(page.includes('流程演练'));
    const frames = read(join(out, 'synthetic-requests.json'));
    const inputs = read(join(out, 'answer-template.json'));
    assert.equal(inputs.rows.length, 8);
    const file = join(root, 'filled.json');
    write(file, answers(frames));
    const again = main(['--upstream', src, '--out', join(root, 'review'), '--answers', file]);
    assert.equal(again.wire_sha256, result.wire_sha256);
    assert.equal(again.reply_source, 'externally-supplied-unverified');
  });
}
