import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { deployManagedLife } from '../native-runtime/plugin-deploy.mjs';
import { qqVisibleText, qqSavedRoomKey } from '../native-life/onebot.mjs';
import { openBodyLedger, readQQMeaningSources } from '../native-life/onebot-store.mjs';
import { openArbiter, bindOwnerLedger } from '../continuity/arbiter.mjs';
import { meaningFrame } from '../continuity/semantic-memory.mjs';
import { matchesClaim } from '../migration/recall.mjs';
import { digest } from '../migration/format.mjs';
import { CLOUD_DEFAULTS } from '../memory/cloud-format.mjs';

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));

async function deployPlugin(dir) {
  const hostDir = join(dir, 'host');
  const deployed = await deployManagedLife(hostDir, projectRoot, 'p0-fixes-test');
  await deployed.commit();
  const pluginRoot = join(hostDir, 'plugins', 'qx-life');
  const [{ createQQTurnRunner, createQQContactTarget }, { createPrivateContext }] = await Promise.all([
    import(pathToFileURL(join(pluginRoot, 'qq-turn.mjs')).href),
    import(pathToFileURL(join(pluginRoot, 'private-context.mjs')).href),
  ]);
  return { createQQTurnRunner, createPrivateContext, createQQContactTarget };
}

function makeTemp(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function cleanupTemp(t, dir, onBeforeRm) {
  t.after(() => {
    onBeforeRm?.();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
}

test('QQ receipt stops snowballing seenHistoryRefs/semantic.refs and normal revision preserves history', async t => {
  const dir = makeTemp('qx-p0-snowball-');
  let memory;
  cleanupTemp(t, dir, () => memory?.close());
  const { createQQTurnRunner, createPrivateContext } = await deployPlugin(dir);
  const personaPath = join(dir, 'qx.md');
  writeFileSync(personaPath, '我是千星。', 'utf8');
  const prevPersona = process.env.QX_QQ_PERSONA;
  process.env.QX_QQ_PERSONA = personaPath;
  t.after(() => {
    if (prevPersona === undefined) delete process.env.QX_QQ_PERSONA;
    else process.env.QX_QQ_PERSONA = prevPersona;
  });

  let clock = Date.parse('2026-12-21T11:30:00Z');
  const owner = 'owner-synth';
  memory = openArbiter(dir, owner, { now: () => clock });
  const ledger = bindOwnerLedger(memory, owner);

  // Stage & apply initial preference, then later revise it mid-conversation.
  const src1 = {
    id: 'qq-src-1', channel: 'qq', scope: 'room-1', nativeId: 'm1', lineId: 'qq-src-1',
    actor: 'owner', at: clock, text: '聊天别像客服一样端着', signature: digest('聊天别像客服一样端着'),
  };
  ledger.stage(src1);
  const applied1 = ledger.applySemantics(src1, [], {
    operations: [{
      action: 'create', kind: 'preference', text: '主人希望聊天口吻自然克制。',
      quote: '聊天别像客服一样端着', subject: 'owner', world: 'real', certainty: 'stated', persistence: 'lasting',
    }],
  });
  assert.equal(applied1.status, 'applied');
  const prefV1 = memory.records().find(r => r.text === src1.text);
  assert.ok(prefV1);

  const privateCtx = createPrivateContext({
    ctx: { memory: { readSession: async () => [] } },
    dataRoot: dir,
    memory,
    hip: { recall: () => memory.records(), currentConfig: () => ({ enabled: true }) },
    settings: {},
    cycle: { recallPaused: () => false },
    world: null,
    selfKnowledge: { read: () => ({}) },
    recallLimit: () => 5,
    pendingTargets: () => new Map(),
    trusted: async () => null,
    letterPolicy: { access: () => ({ blocked: new Set(), stop: false, inventoryOnly: false }) },
    letterShelf: { list: () => [] },
    readLetter: () => null,
    notebookRead: () => null,
    galleryList: () => [],
    galleryRead: () => null,
    galleryOriginal: () => null,
    modelIdentity: () => null,
    modelHistory: () => [],
    warn: () => {},
  });

  const room = { key: 'private:10001', rows: [] };
  const rooms = new Map([['private:10001', room]]);
  const sentRequests = [];
  let revision;
  const runner = createQQTurnRunner({
    ctx: {
      llm: {
        async chat(req) {
          sentRequests.push(req.messages);
          if (req.messages.at(-1).content === revision?.source.text) {
            return { text: '', toolCalls: [
              { id: 'change', name: 'qx_organize_memory', arguments: JSON.stringify(revision.input) },
              { id: 'read', name: 'qx_thought', arguments: '{"action":"list"}' },
            ] };
          }
          return { text: '收到，第' + sentRequests.length + '轮回复。' };
        },
      },
      logger: { warn() {}, info() {} },
    },
    normal: {
      thoughts: { read: () => ({ items: [] }) },
      async qqRecall(text) {
        if (text.includes('口吻') || text === revision?.source.text) return privateCtx.qqRecall(text, {}, {}, true);
        return null;
      },
      async qqShareAllowed() { return true; },
      recallRefsValid: privateCtx.recallRefsValid,
    },
    rooms,
    roomOf: () => room,
    pictureKey: k => k,
    owner: '10001',
    ownerScope: 'owner:10001',
    shared: true,
    crossModel: true,
    publicVoice: '公开声音。',
    organize: {
      qqFrame: ({ text }) => ({
        prompt: { role: 'system', content: '【当轮记忆整理】' + text },
        tool: { name: 'qx_organize_memory', parameters: { type: 'object', properties: {} } },
        apply: input => ledger.applySemantics(revision.source, [prefV1], input),
        refs: [{ id: prefV1.id, version: prefV1.version, status: 'current', sourceEvicted: null }],
      }),
    },
    control: new AbortController(),
    lifeStamp: v => 'life:' + v,
    currentModel: () => ({
      provider: { id: 'm1', model: 'deepseek-v4.1-flash', context_window: 32768 },
      version: 1,
      selected: { id: 'm1', name: 'm1', requested: 'deepseek-v4.1-flash', receiver: 'rec-1' },
    }),
    hasBudget: () => true,
    canSpend: () => true,
    s: { approved: 'm1', paused: false, remaining: null, lastRecall: false, tide: null },
  });

  async function sendTurn(id, text) {
    const row = { id, sender: '10001', text, status: 'pending', answer: '', context: '', recalled: false };
    room.rows.push(row);
    const out = await runner.runTurn({ kind: 'private', peer: '10001', sender: '10001', message: id, text, at: clock });
    row.status = 'sent';
    row.answer = out.text;
    row.context = out.context;
    return out;
  }

  // Turn 1 recalls prefV1; Turn 2 & Turn 3 are ordinary turns (must NOT snowball prefV1!).
  const out1 = await sendTurn('t1', '还记得我喜欢的口吻吗？');
  const out2 = await sendTurn('t2', '今天风好大呀');
  const out3 = await sendTurn('t3', '晚饭想吃番茄面');

  assert.deepEqual(JSON.parse(out1.context).refs.map(r => r.id), [prefV1.id]);
  assert.equal(JSON.parse(out2.context).refs, undefined, 'ordinary turn must not snowball prior refs or semantic targets');
  assert.equal(JSON.parse(out3.context).refs, undefined, 'ordinary turn must not snowball prior refs or semantic targets');

  const active = await privateCtx.qqRecall('口吻', {}, {}, true);
  assert.deepEqual(active.refs.map(ref => ref.id), [prefV1.id]);
  assert.equal(active.stillActive(), true);

  // Normally revise prefV1 mid-chat -> Turn 1..3 assistant replies MUST all stay replayable!
  clock += 60_000;
  const src2 = {
    id: 'qq-src-2', channel: 'qq', scope: 'room-1', nativeId: 'm2', lineId: 'qq-src-2',
    actor: 'owner', at: clock, text: '其实轻松随意一点更好', signature: digest('其实轻松随意一点更好'),
  };
  ledger.stage(src2);
  revision = { source: src2, input: {
    operations: [{
      action: 'revise', target: 0, kind: 'preference', text: '主人希望聊天轻松随意、不端着。',
      quote: '其实轻松随意一点更好', subject: 'owner', world: 'real', certainty: 'stated', persistence: 'lasting',
    }],
  } };
  const correction = await sendTurn('m2', src2.text);
  const evidence = req => req.filter(m => m.role === 'system' && m.content.startsWith('相关往事')).map(m => m.content).join('');
  assert.match(evidence(sentRequests.at(-2)), /聊天别像客服一样端着/);
  assert.doesNotMatch(evidence(sentRequests.at(-1)), /聊天别像客服一样端着/);
  assert.match(evidence(sentRequests.at(-1)), /轻松随意/);
  assert.ok(correction.recallCurrent());
  assert.equal(privateCtx.recallRefsValid([{ id: prefV1.id, version: prefV1.version, status: 'current', sourceEvicted: null }]), true);

  assert.equal(active.stillActive(), false, 'history can replay but the old preference is stale in a live request');
  const fresh = await privateCtx.qqRecall('口吻', {}, {}, true);
  assert.equal(fresh.stillActive(), true);
  assert.deepEqual(fresh.refs.map(ref => ref.id), [memory.records().find(r => r.text.includes('轻松随意')).id]);

  await sendTurn('t4', '那继续聊吧');
  const t4Assistants = sentRequests.at(-1).filter(m => m.role === 'assistant').map(m => m.content);
  assert.equal(t4Assistants.length, 4, 'normal mid-chat revision must not blank any earlier QQ assistant replies');

  // Withdrawing the correction hides both dependent answers, but leaves the three unrelated replies.
  ledger.retract('qq', 'room-1', 'm2');
  assert.equal(fresh.stillActive(), false);
  assert.equal(privateCtx.recallRefsValid([{ id: prefV1.id, version: prefV1.version, status: 'current', sourceEvicted: null }]), false);
  await sendTurn('t5', '撤回后再聊');
  const t5Assistants = sentRequests.at(-1).filter(m => m.role === 'assistant').map(m => m.content);
  assert.equal(t5Assistants.length, 3);
  assert.ok(!t5Assistants.includes(correction.text));
  assert.ok(!t5Assistants.includes('收到，第1轮回复。'));
});

test('QQ reads matching legacy history and preserves new replies and proactive messages across persona edits', async t => {
  const dir = makeTemp('qx-p0-punct-');
  let db;
  cleanupTemp(t, dir, () => db?.close());
  const { createQQTurnRunner, createQQContactTarget } = await deployPlugin(dir);
  const personaPath = join(dir, 'qx.md');
  const v1 = '我是千星。住在海边。';
  writeFileSync(personaPath, v1, 'utf8');
  const prevPersona = process.env.QX_QQ_PERSONA;
  process.env.QX_QQ_PERSONA = personaPath;
  t.after(() => {
    if (prevPersona === undefined) delete process.env.QX_QQ_PERSONA;
    else process.env.QX_QQ_PERSONA = prevPersona;
  });

  // Pre-seed a legacy row written by older versions using sha256(voice)
  const legacyVoiceId = digest(['qx', v1]);
  const legacyScope = digest(['qq-direct-dialogue-v2', 'm1', legacyVoiceId]) +
    ':' + digest(['qq-private-dialogue-v2', 'private:10001', legacyVoiceId, true]);
  const room = {
    key: 'private:10001',
    rows: [{
      id: 'legacy-1', sender: '10001', text: '旧版本的一句话', status: 'sent',
      answer: '旧版本的回复', recalled: false,
      context: JSON.stringify({ v: 3, scope: legacyScope, replay: true, receipt: { id: 'm1', receiver: 'rec-1' } }),
    }, {
      id: 'legacy-2', sender: '10001', text: '老格式的原话', status: 'sent',
      answer: '无法核验来源的旧回复', recalled: false,
      context: JSON.stringify({ v: 2, scope: legacyScope, replay: true }),
    }],
  };
  const path = join(dir, 'qq.sqlite');
  const cfg = { url: 'ws://127.0.0.1:3001', account: '90001' };
  db = new DatabaseSync(path);
  db.exec('CREATE TABLE qq_receipts(account,kind,peer,id,status,receipt,updated, PRIMARY KEY(account,kind,peer,id))');
  const ledger = openBodyLedger(db, cfg);
  for (const row of room.rows) {
    const seed = { kind: 'private', peer: '10001', message: row.id, sender: row.sender, text: row.text, display: {} };
    db.prepare("INSERT INTO qq_receipts VALUES('90001','private','10001',?,'sent',?,0)").run(row.id, row.id);
    ledger.add(seed, 0);
    ledger.update(seed, { text: row.answer, context: row.context });
  }
  const sent = [];
  const runner = createQQTurnRunner({
    ctx: { llm: { async chat(req) { sent.push(req.messages); return { text: '好的。' }; } }, logger: { warn() {}, info() {} } },
    normal: { async qqRecall() { return { texts: [], items: [], refs: [], stillActive: () => true }; }, async qqShareAllowed() { return true; }, recallRefsValid: () => true },
    rooms: new Map([['private:10001', room]]),
    upgradeContexts: ledger.upgradeContexts,
    roomOf: () => room,
    pictureKey: k => k,
    owner: '10001', ownerScope: 'owner:10001', shared: true, crossModel: true, publicVoice: '', organize: null,
    control: new AbortController(), lifeStamp: v => 'life:' + v,
    currentModel: () => ({ provider: { id: 'm1', model: 'deepseek-v4.1-flash', context_window: 32768 }, version: 1, selected: { id: 'm1', receiver: 'rec-1' } }),
    hasBudget: () => true, canSpend: () => true, s: { approved: 'm1', paused: false, remaining: null, lastRecall: false, tide: null },
  });

  const row1 = { id: 'n1', sender: '10001', text: '改标点前的问题', status: 'pending', answer: '', context: '', recalled: false };
  room.rows.push(row1);
  const out1 = await runner.runTurn({ kind: 'private', peer: '10001', sender: '10001', message: 'n1', text: row1.text, at: Date.now() });
  row1.status = 'sent'; row1.answer = out1.text; row1.context = out1.context;
  assert.ok(sent[0].some(m => m.role === 'assistant' && m.content === '旧版本的回复'), 'legacy row replays seamlessly on upgrade');

  const stale = { id: 'legacy-1', context: 'obsolete' };
  assert.deepEqual(ledger.upgradeContexts('10001', [{ row: stale, next: 'invalid' }]), []);
  assert.deepEqual(ledger.upgradeContexts('10002', [{ row: room.rows[0], next: 'invalid' }]), []);
  db.close();
  db = new DatabaseSync(path);
  const [restored, older] = openBodyLedger(db, cfg).read('private', '10001');
  assert.equal(restored.context, room.rows[0].context);
  assert.deepEqual(JSON.parse(restored.context), {
    v: 3, scope: JSON.parse(row1.context).scope, replay: true, receipt: { id: 'm1', receiver: 'rec-1' },
  });
  assert.deepEqual(JSON.parse(older.context), { v: 2, scope: JSON.parse(row1.context).scope, replay: true });
  room.rows.splice(0, 2, restored, older);
  const target = createQQContactTarget({
    ownerScope: 'owner:10001', s: { approved: 'm1' }, control: new AbortController(),
    currentModel: () => ({ version: 'm1', provider: {} }),
    lifeStamp: v => 'life:' + v,
    client: { ownerTarget: () => ({
      send(turn, answer, context, submit) {
        assert.ok(submit());
        room.rows.push({ id: 'life:' + turn, status: 'sent', answer, context });
      },
    }) },
  });
  await target.deliver('hello', '刚看见一颗流星。', () => true);
  room.rows.push({ id: 'life:other', status: 'sent', answer: '其他范围', context: 'life:other' });
  writeFileSync(personaPath, '我是千星！住在海边。', 'utf8');
  const row2 = { id: 'n2', sender: '10001', text: '改标点后的问题', status: 'pending', answer: '', context: '', recalled: false };
  room.rows.push(row2);
  await runner.runTurn({ kind: 'private', peer: '10001', sender: '10001', message: 'n2', text: row2.text, at: Date.now() });
  assert.ok(sent[1].some(m => m.role === 'assistant' && m.content === '旧版本的回复'));
  assert.ok(sent[1].some(m => m.role === 'user' && m.content === '老格式的原话'));
  assert.ok(!sent[1].some(m => m.content === '无法核验来源的旧回复'));
  assert.ok(sent[1].some(m => m.role === 'assistant' && m.content === '刚看见一颗流星。'));
  assert.ok(!sent[1].some(m => m.content === '其他范围'));
  assert.ok(sent[1].some(m => m.role === 'user' && m.content === '改标点前的问题'));
  assert.ok(sent[1].some(m => m.role === 'assistant' && m.content === '好的。'), 'editing 1 punctuation mark in qx.md must not wipe QQ history');
});

test('matchesClaim default allows persona birthday (history/event) while blocking third-party/dream/virtual/uncertain', () => {
  const bdayHistory = { kind: 'history', claim: { subject: 'persona', world: 'real', certainty: 'stated' } };
  const bdayEvent = { kind: 'event', claim: { subject: 'persona', world: 'real', certainty: 'stated' } };
  const thirdParty = { kind: 'history', claim: { subject: 'third-party', world: 'real', certainty: 'stated' } };
  const dreamPersona = { kind: 'event', claim: { subject: 'persona', world: 'dream', certainty: 'stated' } };
  const uncertainPersona = { kind: 'history', claim: { subject: 'persona', world: 'real', certainty: 'uncertain' } };
  assert.equal(matchesClaim(bdayHistory), true);
  assert.equal(matchesClaim(bdayEvent), true);
  assert.equal(matchesClaim(thirdParty), false);
  assert.equal(matchesClaim(dreamPersona), false);
  assert.equal(matchesClaim(uncertainPersona), false);
});

test('semanticQueue drains both web and qq channels and readQQMeaningSources verifies non-recalled rows', t => {
  const dir = makeTemp('qx-p0-qq-queue-');
  let memory;
  cleanupTemp(t, dir, () => memory?.close());
  const owner = 'owner-qq';
  const now = Date.parse('2026-12-21T12:00:00Z');
  memory = openArbiter(dir, owner, { now: () => now });
  const ledger = bindOwnerLedger(memory, owner);

  const qqDbPath = join(dir, 'qx-qq-receipts.sqlite');
  const cfg = { url: 'ws://127.0.0.1:3001', account: '90001' };
  const scopeKey = qqSavedRoomKey(cfg, 'private:10001');
  const qdb = new DatabaseSync(qqDbPath);
  qdb.exec(`CREATE TABLE qq_receipts (account TEXT NOT NULL, kind TEXT NOT NULL, peer TEXT NOT NULL, id TEXT NOT NULL,
    status TEXT NOT NULL, receipt TEXT, updated INTEGER NOT NULL, PRIMARY KEY(account, kind, peer, id))`);
  const bodies = openBodyLedger(qdb, cfg);
  qdb.prepare("INSERT INTO qq_receipts VALUES('90001','private','10001','q1','sent','r1',?)").run(now - 2000);
  bodies.add({ kind: 'private', peer: '10001', message: 'q1', sender: '10001', text: '先铺垫一句', display: {} }, now - 2000);
  qdb.prepare("INSERT INTO qq_receipts VALUES('90001','private','10001','q2','sent','r2',?)").run(now - 1000);
  bodies.add({ kind: 'private', peer: '10001', message: 'q2', sender: '10001', text: '千星的生日是12月1日', display: {} }, now - 1000);
  qdb.prepare("INSERT INTO qq_receipts VALUES('90001','private','10001','q3','recalled',NULL,?)").run(now);
  bodies.add({ kind: 'private', peer: '10001', message: 'q3', sender: '10001', text: '这条撤回了', display: {} }, now);
  qdb.close();

  const qqId = 'qq-' + digest([scopeKey, 'q2']);
  ledger.stage({
    id: qqId, channel: 'qq', scope: scopeKey, nativeId: 'q2', lineId: qqId,
    actor: 'owner', at: now - 1000, text: '千星的生日是12月1日', signature: digest('千星的生日是12月1日'),
  });
  const queued = ledger.semanticQueue(['web', 'qq'], 12, []);
  assert.equal(queued.length, 1);
  assert.equal(queued[0].channel, 'qq');
  assert.equal(queued[0].nativeId, 'q2');

  const rows = readQQMeaningSources(qqDbPath, scopeKey, ['q2', 'q3']);
  assert.equal(rows.length, 1, 'recalled QQ message q3 must never enter semantic extraction');
  assert.equal(rows[0].id, 'q2');
  assert.deepEqual(rows[0].prior, ['先铺垫一句']);
  const opened = ledger.openSource('qq', scopeKey, rows[0].id, rows[0].text);
  assert.ok(opened && opened.text === '千星的生日是12月1日');
});

test('desktop meaningFrame dedupes current user text, CLOUD_DEFAULTS.rerank is false, and qqVisibleText strips spaced DSML', () => {
  const webFrame = meaningFrame({ channel: 'web', actor: 'owner', at: Date.now(), text: '今天吃什么' }, [], ['刚才饿了']);
  const payload = JSON.parse(webFrame.content.split('\n').at(-1));
  assert.equal(payload.原话.来源, '最后一条用户消息');
  assert.equal(Object.hasOwn(payload.原话, '内容'), false);
  assert.deepEqual(payload.同一会话前文, ['刚才饿了']);

  const worldFrame = meaningFrame({ channel: 'world', actor: 'persona', at: Date.now(), text: '整理了书桌' }, []);
  const worldPayload = JSON.parse(worldFrame.content.split('\n').at(-1));
  assert.equal(worldPayload.原话.内容, '整理了书桌');

  assert.equal(CLOUD_DEFAULTS.rerank, false);
  assert.equal(qqVisibleText('</｜｜DSML｜｜ invoke>\n\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>'), '');
  assert.equal(qqVisibleText('正常正文</｜｜DSML｜｜ invoke>尾巴'), '正常正文尾巴');
});
