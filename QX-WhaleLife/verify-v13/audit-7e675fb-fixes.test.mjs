import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createLocalPlanner} from '../planner/index.mjs';
import {createAutoRecallPolicy,evaluateAutoRecall} from '../memory/auto-recall.mjs';
import {openNovelArt,previewNovelArt} from '../services/novel/novel-art.mjs';
import {createLifeEngine} from '../native-life/world-v06.mjs';
import {openDialogue,parseDialogueFile} from '../continuity/extract.mjs';
import {readAppointment,cstMinute} from '../native-life/chat-appointments.mjs';
import {createMemoryProvider,localSemanticModel} from '../memory/hybrid/providers.mjs';
import {createHomeLedger} from '../home/ledger.mjs';
import {noteSources} from '../continuity/native-bridge-session.mjs';

test('P0-1: planner & auto-recall Promise.race do not leak unhandled rejections on timeout/abort', async () => {
  const unhandled = [];
  const onUnhandled = err => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  try {
    const planner = createLocalPlanner(':memory:', {
      timeoutMs: 100,
      invoke: ({signal}) => new Promise((_, reject) => {
        signal.addEventListener('abort', () => setTimeout(() => reject(new Error('late-abort-error')), 15), {once: true});
      }),
    });
    planner.settings('scope-a', {enabled: true, rev: 0});
    const r = await planner.run({scope: 'scope-a', kind: 'plan', windowKey: 'w1'});
    assert.equal(r.status, 'uncertain');
    planner.close();

    const policy = createAutoRecallPolicy({
      resolveScope: async ({sessionId, persona}) => ({kind: 'private', id: sessionId, persona}),
      recall: ({signal}) => new Promise((_, reject) => {
        signal.addEventListener('abort', () => setTimeout(() => reject(new Error('late-recall-abort')), 15), {once: true});
      }),
      options: {deadlineMs: 75},
    });
    const res = await policy({channel: 'web', personaId: 'qx', sessionId: 'web_race', text: '你还记得上次我们去哪里了吗？'});
    assert.equal(res, null);

    await new Promise(r => setTimeout(r, 60));
    assert.equal(unhandled.length, 0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('P0-2: novel-art close() during in-flight run aborts and settles row as unconfirmed instead of throwing DB-closed', async () => {
  const draft = {prompt: 'blue sky, clouds', model: 'nai-diffusion-4-5-full', layout: 'portrait', seed: 42};
  const preview = previewNovelArt(draft);
  let releaseFetch;
  const art = openNovelArt(':memory:', {
    enabled: true,
    mode: 'fixture',
    limits: {perRequest: 100, perDay: 500, perMonth: 2000},
    transport: (_u, {signal}) => new Promise((_, reject) => {
      releaseFetch = () => reject(new Error('aborted'));
      signal.addEventListener('abort', () => setTimeout(releaseFetch, 10), {once: true});
    }),
  });
  const scope = {kind: 'private', id: 'owner'};
  const g = art.grant(scope, draft, {approved: true, acceptMaximumCharge: true, requestHash: preview.requestHash, estimateUnits: 20});
  const pending = art.run(scope, g.id, draft);
  await new Promise(r => setTimeout(r, 15));
  art.close();
  const settled = await pending;
  assert.equal(settled.state, 'unconfirmed');
});

test('P0-3: world changeByTitle checks .changes and never writes fake rescheduled event on reviewed due activity', () => {
  let at = Date.parse('2026-12-18T09:00:00+08:00');
  const world = createLifeEngine(':memory:', {now: () => at});
  try {
    const act = world.schedule({title: '自动整理本机活动回顾', dueAt: at + 60000, nextAction: 'world-review'});
    at += 120000;
    world.tick(); // becomes due & writes review-outcome (no-evidence) while remaining state='due'
    const first = world.changeByTitle({action: 'reschedule', title: '自动整理本机活动回顾', dueAt: at + 3600000, receiptId: 'r-1'});
    assert.equal(first, null);
    const second = world.changeByTitle({action: 'reschedule', title: '自动整理本机活动回顾', dueAt: at + 7200000, receiptId: 'r-2'});
    assert.equal(second, null);
    const evs = world.snapshot().events.filter(e => e.activityId === act.id && e.type === 'owner-rescheduled');
    assert.equal(evs.length, 0);
  } finally {
    world.close();
  }
});

test('P1-6 & P1-10: null-rowId revoke succeeds and cross-year appointment date rolls forward', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const dialogue = openDialogue(db, 'qx-owner');
    const rows = parseDialogueFile('notes.md', '千夏：这是第一句\n千星：这是第二句\n', 'move');
    const ing = dialogue.ingest(rows, {source: 'move', sourceId: 'src-md', scope: 'qx-owner', ownerConfirmed: true});
    assert.equal(ing.ids.length, 2);
    const rev = dialogue.revoke(ing.ids[0]);
    assert.equal(rev.changed, true);
    assert.equal(dialogue.byId(ing.ids[0]), null);
  } finally {
    db.close();
  }

  const dec29 = Date.parse('2026-12-29T10:00:00+08:00');
  const appt = readAppointment({
    type: 'message', role: 'user', session: 'web_s1', channel: 'web', account: 'local', persona_id: 'qx',
    origin: {plugin: 'core', channel: 'web', platform: '控制台'}, external_message_id: 'web_dec29',
    text: '提醒我 1月2日上午10点去看展', ts: dec29,
  }, dec29);
  assert.equal(appt?.dueAt, cstMinute('2027-01-02 10:00'));
});

test('P2-11/16 & P3: provider cancels bad body & allows [::1]; home ledger rejects symlinks; noteSources tolerates non-JSON', async () => {
  let cancelled = false;
  const prov = createMemoryProvider({
    enabled: true,
    embedding: {url: 'http://[::1]:8080/v1/embeddings', model: 'm', dimensions: 2},
  }, {
    fetchImpl: async () => ({
      ok: false,
      headers: new Headers({'content-type': 'text/plain'}),
      body: {async cancel() { cancelled = true; }},
    }),
  });
  await assert.rejects(() => prov.embed('hello'));
  assert.equal(cancelled, true);

  const v6 = localSemanticModel({
    connection: () => ({type: 'embedding', protocol: 'openai-compatible', base_url: 'http://[::1]:11434/v1', model: 'm', provider_id: 'p', dimensions: 128}),
  }, 'local-v6', 'embedding');
  assert.ok(v6 && v6.url === 'http://[::1]:11434/v1/embeddings');

  // Ordinary English "no exception" should not trigger technical-or-pasted
  const gate = evaluateAutoRecall({
    input: {channel: 'web', personaId: 'qx', sessionId: 'web_eng', text: 'This is no exception, do you remember my tea?'},
    scope: {kind: 'private', id: 'web_eng', persona: 'qx'},
  });
  assert.equal(gate.enabled, true);

  // noteSources tolerates malformed JSON in reference/tool messages
  assert.deepEqual(noteSources([{id: 'n1', text: 'abc'}], {content: '【本轮插件参考资料】\n{broken'}, [{role: 'assistant', tool_calls: [{id: 'c1', function: {name: 'qx_read_local_memory'}}]}, {role: 'tool', tool_call_id: 'c1', content: 'not-json'}]), []);

  // Home ledger refuses symlink
  const dir = mkdtempSync(join(tmpdir(), 'qx-home-sym-'));
  try {
    const target = join(dir, 'real.sqlite');
    writeFileSync(target, '');
    const link = join(dir, 'link.sqlite');
    let linked = false;
    try { symlinkSync(target, link); linked = true; } catch { /* Windows without dev mode may deny symlink */ }
    if (linked) assert.throws(() => createHomeLedger({file: link}), /unsafe-store/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
