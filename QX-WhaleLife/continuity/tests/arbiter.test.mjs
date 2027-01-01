import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, rmSync, readdirSync, rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Worker} from 'node:worker_threads';
import {once} from 'node:events';
import {openMemory} from '../../migration/index.mjs';
import {openCloudMemory} from '../../memory/cloud.mjs';
import {createLifeEngine} from '../../native-life/world.mjs';
import {claim, semanticFixture} from './semantic-fixture.mjs';
import {openArbiter, bindOwnerLedger} from '../arbiter.mjs';
import {digest} from '../../migration/format.mjs';

const day = 86400000;
const start = Date.parse('2026-08-14T03:13:24Z');
const owner = 'private-owner';
const files = rows => [{name: 'owner.json', text: JSON.stringify(rows)}];
const seed = (m, rows) => {
  const selected = files(rows), preview = m.preview(selected);
  return m.import(selected, preview.digest);
};
const chat = (text, extra = {}) => ({type: 'message', role: 'user', channel: 'web', account: 'local', persona_id: 'qx',
  origin: {channel: 'web', plugin: 'core', platform: '控制台'}, session: 'web_'+'1'.repeat(32),
  external_message_id: 'web_example', ts: start, text, ...extra});
function setup(t, {legacy = []} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'qx-011-arbiter-'));
  const state = {root, path: join(root, 'qx-memory.sqlite'), at: start};
  const now = () => state.at;
  if (legacy.length) {
    const original = openMemory(root, owner, {now});
    seed(original, legacy);
    original.close();
  }
  const m = openArbiter(root, owner, {now});
  t.after(() => {m.close(); rmSync(root, {recursive: true, force: true});});
  return {m, state, now, writer: semanticFixture(m, owner, now)};
}

test('a selected legacy note keeps its original session, expiry and reversible withdrawal in the owner ledger', t => {
  const {m, state} = setup(t);
  const a = 'web_'+'a'.repeat(32), b = 'web_'+'b'.repeat(32);
  const old = {id: 'old', scopeId: a, persona: 'qx', kind: 'private', state: 'approved', rev: 2,
    updatedAt: start-day, expiresAt: start+day, importance: 4, origin: '旧会话', text: '合成的纸灯是湖蓝色。'};
  const edit = (session, action, row) => m.editSessionNote(session, [old], {action, id: row.id, rev: row.rev});
  assert.equal(m.sessionNotes(a, [old])[0].state, 'archived');
  assert.deepEqual(m.sessionNotes(b, [old]), []);
  assert.throws(() => edit(b, 'approve', old));
  const pending = {...old, state: 'candidate'};
  assert.throws(() => m.editSessionNote(a, [pending], {action: 'reject', id: pending.id, rev: pending.rev}));
  assert.deepEqual(m.sessionNotes(a), []);
  edit(a, 'approve', old);
  const [record] = m.sessionNotes(a, [old]);
  assert.equal(record.importance, 4);
  assert.equal(m.sessionRecords(a)[0].externalId, old.id);
  assert.deepEqual(m.sessionRecords(b), []);
  assert.deepEqual(m.records(), []); assert.deepEqual(m.indexable(), []);
  assert.deepEqual(m.searchOwnerNotes('纸灯', 5), []);
  assert.equal(m.current(record.id), null);
  assert.throws(() => edit(a, 'approve', old));
  edit(a, 'forget', record);
  assert.throws(() => edit(a, 'forget', record));
  const source = {id: 'assistant-row', session: a, type: 'message', role: 'assistant', account: 'local', channel: 'web', persona_id: 'qx',
    origin: {plugin: 'core', channel: 'web'}, text: '它是湖蓝的。', qx_note_sources: [record.id]};
  const ownerRow = {...source, id: 'owner-row', role: 'user', text: old.text, qx_note_sources: undefined};
  assert.deepEqual(m.sessionNoteHistory(a, [source, ownerRow], [old], true), [ownerRow]);
  edit(a, 'restore', m.sessionNotes(a)[0]);
  assert.deepEqual(m.sessionNoteHistory(a, [source, ownerRow], [old], true), [source, ownerRow]);
  assert.deepEqual(m.sessionNoteHistory(a, [source, ownerRow], [old], false), [ownerRow]);
  const unrelated = {...source, session: b, qx_note_sources: undefined};
  assert.deepEqual(m.sessionNoteHistory(b, [unrelated], [], true), [unrelated]);
  state.at += day;
  assert.deepEqual(m.sessionRecords(a), []);
  assert.equal(m.sessionNotes(a, [old])[0].state, 'expired');
  assert.throws(() => edit(a, 'approve', old));
  assert.deepEqual(readdirSync(state.root), ['qx-memory.sqlite']);
});

test('legacy short-note matching requires an exact whole reply or a bounded attributed quote', t => {
  const {m} = setup(t), session = 'web_'+'b'.repeat(32);
  const text = '蔷薇折扇QX_SCOPE_COLOR_452。', common = '明天见。';
  const archive = [text, common].map((text, i) => ({id: 'old-'+i, scopeId: session, persona: 'qx', kind: 'private', state: 'approved', rev: 2, text,
    updatedAt: start, expiresAt: null, importance: 4, origin: '旧会话'}));
  const rows = [text, '记得：'+text, '我还记得原文：“'+text+'”', '原话是：「'+text+'」。', common,
    '记得：'+common, '今天先聊别的。记得：'+text, '记得：我想带那个折扇。', '记得：'+text+'今天不聊这个。', text]
    .map((text, i) => ({id: i, session, type: 'message', role: i === 9 ? 'user' : 'assistant', account: 'local', channel: 'web',
      persona_id: 'qx', origin: {plugin: 'core', channel: 'web'}, text}));
  assert.deepEqual(m.sessionNoteHistory(session, rows, archive, true).map(r => r.id), [5, 6, 7, 8, 9]);
  assert.deepEqual(m.sessionNoteHistory(session, rows, [], true), rows);
});
test('an exact verbatim follow-up tracks only the preceding sourced reply and native prompt', t => {
  const {m} = setup(t), session = 'web_'+'c'.repeat(32);
  const base = {session, type: 'message', account: 'local', channel: 'web', persona_id: 'qx', origin: {plugin: 'core', channel: 'web'}};
  const text = '那盏是我们在青石小路旁买下的湖蓝色纸灯。';
  const first = {...base, id: 'sourced', role: 'assistant', text, qx_note_sources: ['known-withdrawn-id']};
  const ask = {...base, id: 'repeat', role: 'user', text: '刚才那句再念一遍，别查记忆。'};
  const alternate = {...ask, text: '千星，麻烦把你上一条回复原样再发一遍，别查记忆。'};
  const echo = {...base, id: 'verbatim', role: 'assistant', qx_turn: ask.id, text, context_policy: {history_enabled: true}};
  const ordinary = {...ask, id: 'ordinary', text: '你先聊聊今天的天气。'};
  const weather = {...echo, id: 'ordinary-reply', qx_turn: ordinary.id, text: '今晚有点凉。'};
  const rephrased = {...echo, text: '纸灯的颜色比较蓝。'};
  const noHistory = {...echo, context_policy: {history_enabled: false}};
  const open = (rows) => m.sessionNoteHistory(session, rows, [], true);
  const later = {...ordinary, id: 'later'};
  const nonadjacent = {...echo, id: 'nonadjacent', qx_turn: later.id};
  assert.deepEqual(open([first, ask, echo, ordinary, weather, later, nonadjacent]), [ask, ordinary, weather, later, nonadjacent]);
  assert.deepEqual(open([first, alternate, echo]), [alternate]);
  assert.deepEqual(open([first, ask, rephrased]), [ask, rephrased]);
  assert.deepEqual(open([first, ask, noHistory]), [ask, noHistory]);
  assert.deepEqual(open([first, ask, {...echo, qx_turn: ordinary.id}]), [ask, {...echo, qx_turn: ordinary.id}]);
  assert.deepEqual(open([first, ask, {...echo, session: 'web_'+'d'.repeat(32)}]), [ask, {...echo, session: 'web_'+'d'.repeat(32)}]);
  for (const text of ['好。', '对。', 'OK.']) {
    const short = {...echo, text};
    assert.deepEqual(open([{...first, text}, ordinary, {...short, qx_turn: ordinary.id}]), [ordinary, {...short, qx_turn: ordinary.id}]);
  }
});
test('0.10 ledger retained: five logical layers project real World rows, references and diary without duplicate facts', t => {
  const {m, state, now} = setup(t, {legacy: [
    {kind: 'identity', text: '你叫夏灯。'}, {kind: 'relationship', text: '我们是同学。'},
    {kind: 'history', text: '上个月曾经去过茶山。', observedAt: start-day*15},
    {kind: 'state', text: '最近看花。'}, {kind: 'history', text: '一条明确过期的记录', expiresAt: start-day},
  ]});
  assert.deepEqual(readdirSync(state.root), ['qx-memory.sqlite']);
  const world = createLifeEngine(':memory:', {now});
  try {
    const item = world.schedule({title: '去看晚霞', dueAt: now()+3600000});
    world.schedule({title: '内部策略', dueAt: now()+day, source: 'local-policy'});
    world.tick({reviewNow: true});
    const view = m.layers({world: world.snapshot(), continuity: [
      {id: 'excerpt-a', text: '短消息', scope: owner}, {id: 'group', scope: 'group'},
    ], archives: [{id: 'extract-c', text: 'history text', scope: 'private'}],
    diary: {day: '2026-08-13', status: 'saved', text: 'diary-canary'}});
    assert.deepEqual(view.L0.map(r => r.kind).sort(), ['identity', 'relationship']);
    assert.ok(view.L1.some(r => r.sourceId === item.id && r.evidence === 'plan' && r.state === 'scheduled'));
    assert.ok(view.L1.some(r => r.kind === 'state'));
    assert.equal(view.L2.length, 1);
    assert.ok(view.L3.some(r => r.kind === 'diary' && r.evidence === 'review-only'));
    assert.ok(view.L3.some(r => r.kind === 'history'));
    assert.ok(view.L4.some(r => r.kind === 'receipt'));
    assert.ok(view.L4.some(r => r.status === 'expired'));
    assert.doesNotMatch(JSON.stringify(view), /diary-canary|history text|内部策略|group|明确过期|短消息/u);
    world.cancel(item.id, item.rev);
    assert.ok(!m.layers({world: world.snapshot()}).L1.some(r => r.sourceId === item.id));
    assert.equal(m.status().total, 5);
    assert.ok(m.indexable().every(r => r.kind !== 'identity'));
  } finally {world.close();}
});


test('storage authority keeps one fact, independent raw links, and cannot promote other producers', t => {
  const {m, state, writer} = setup(t);
  const source = chat('我平时喜欢花草茶。');
  const row = writer.approve(source, claim('preference', source.text));
  assert.equal(row.changed, true);
  const independent = chat(source.text, {external_message_id: 'web_another_evidence'});
  const extra = writer.approve(independent, claim('preference', source.text));
  assert.equal(extra.id, row.id);
  assert.equal(writer.prepare(source).status, 'duplicate');
  assert.equal(writer.prepare({...source, text: '我平时喜欢音乐。'}).status, 'conflict');
  assert.equal(m.current(row.id).claim.evidenceIds.length, 2);
  for (const producer of ['world', 'diary', 'plugin', 'model', 'agent', 'compression', 'handoff', 'expression', 'dsh',
    'engineering', 'native', 'review', 'web', 'summary', 'virtual', 'raw', 'receipt', 'semantic', 'recall']) {
    const input = {id: 'source-1', kind: 'identity', text: '不应当写入原文', supersedes: row.id, memoryId: row.id};
    const x = m.contribute(producer, input);
    assert.ok(!x.inserted);
    assert.deepEqual(m.contribute(producer, input), x);
  }
  assert.throws(() => m.contribute('other', {id: 'z'}));
  assert.throws(() => m.contribute('owner-chat', {id: 'x', kind: 'history', text: '旧写入不可绕过去。'}));
  assert.equal(m.write, undefined);
  assert.equal(m.status().total, 1);
  assert.equal(m.history(row.id).changes.length, 1);
  const db = new DatabaseSync(state.path);
  try {
    const links = db.prepare('SELECT * FROM qx_source_links').all();
    assert.ok(links.length >= 17 && !links.some(x => ['recall', 'semantic', 'owner-chat'].includes(x.producer)));
    assert.ok(links.every(x => x.memoryId === row.id));
    assert.doesNotMatch(JSON.stringify(links), /不应当写入|花草茶/u);
    assert.equal(db.prepare("SELECT count(*) AS n FROM qx_semantic_receipts WHERE state='applied'").get().n, 2);
  } finally {db.close();}
});
test('manual correction preserves originals; no divergent restoration or stale model result, including after withdraw', t => {
  const {m, state, now} = setup(t);
  const initial = seed(m, [{kind: 'preference', text: '我原先喜欢桂花糕。'}]);
  const old = m.records()[0];
  const first = m.search('桂花糕')[0];
  const change = {text: '现在我喜欢栗子糕。', reason: '过敏不再吃'};
  const c = m.correct(old.id, {...change, expectedVersion: first.version});
  assert.equal(m.correct(old.id, change).inserted, false);
  assert.throws(() => m.correct(old.id, {...change, expectedVersion: first.version}));
  assert.equal(m.current(old.id), null);
  assert.ok(!m.recall('我喜欢什么？', {rankedIds: [old.id]}).some(r => r.id === old.id));
  assert.equal(m.history(old.id).record.text, old.text);
  assert.deepEqual(m.history(c.id).predecessors, [old.id]);
  assert.equal(m.history(old.id).changes.at(-1).reason, change.reason);
  assert.equal(m.invalidated()[0].successor, c.id);
  assert.throws(() => m.restore(old.id));
  m.retire(c.id, '已取消');
  assert.ok(m.history(old.id).record.canRestore);
  m.restore(old.id, '决定仍按原来的办');
  assert.throws(() => m.restore(c.id));
  assert.equal(m.records().length, 1);
  const next = m.correct(old.id, {text: '现在喜欢别的。\n请保留换行。', reason: ''});
  assert.notEqual(next.id, c.id);
  const reopened = openArbiter(state.root, owner, {now});
  const foreign = openArbiter(state.root, 'other', {now});
  try {
    assert.equal(reopened.current(next.id).text, '现在喜欢别的。\n请保留换行。');
    assert.equal(foreign.history(old.id), null);
    assert.throws(() => foreign.correct(next.id, change));
    assert.throws(() => foreign.retire(old.id));
    assert.throws(() => foreign.contribute('plugin', {id: 'other', memoryId: next.id}));
    assert.deepEqual(foreign.invalidated(), []);
    assert.equal(foreign.hasLedger(), false);
    reopened.withdraw(initial.batchId);
    assert.deepEqual(m.records(), []);
    assert.deepEqual(m.invalidated(), []);
    assert.deepEqual(m.search('喜欢'), []);
    assert.equal(m.hasLedger(), true);
    assert.equal(m.history(next.id), null);
    assert.throws(() => m.restore(old.id));
    assert.deepEqual(m.invalidated({matching: [{id: 'a', scope: owner, text: old.text}]}), [{id: 'a'}]);
    assert.deepEqual(foreign.invalidated({matching: [{id: 'b', scope: 'other', text: old.text}]}), []);
  } finally {reopened.close(); foreign.close();}
});

test('time and decay: temporary claims expire, long-term stale guards return only matched line IDs, renewal requires a new validity', t => {
  const {m, state, writer} = setup(t);
  const item = writer.approve(chat('我正在学习编花。'), claim('state', '我正在学习编花。'));
  state.at += 7*day;
  assert.equal(m.current(item.id), null);
  assert.equal(m.invalidated()[0].status, 'expired');
  assert.deepEqual(m.indexable(), []);
  state.at += 8*day;
  assert.deepEqual(m.invalidated(), []);
  assert.deepEqual(m.invalidated({matching: [{id: 'raw', scope: owner, text: '我正在学习编花。'}, {id: 'other', text: '无关'}]}), [{id: 'raw'}]);
  assert.equal(m.history(item.id).changes.at(-1).at, start+7*day);
  assert.throws(() => m.restore(item.id));
  assert.throws(() => m.restore(item.id, {expiresAt: state.at}));
  const replacement = m.restore(item.id, {expiresAt: state.at+day});
  assert.notEqual(replacement.id, item.id);
  assert.equal(m.current(replacement.id).expiresAt, state.at+day);
  assert.equal(m.history(item.id).record.expiresAt, start+7*day);
  assert.equal(m.records().length, 1);
});

test('large stale-phrase sets retain whole short matches, UTF-16 substrings and overlapping prefixes', t => {
  const {m} = setup(t);
  const retired = ['abcde', 'ＢＣＤＦ', '绿🍀苗', '晚。安', '雨后的花园', '从旧到新', '我写过一些字', '不要从旧到新',
    '我们看到北方的花圃', '有好多花圃'];
  const old = seed(m, retired.map(text => ({kind: 'history', text})));
  m.withdraw(old.batchId);
  seed(m, [{kind: 'history', text: '我仍然喜欢早起。'}]);
  const matches = [['suffix', '这时是 abcdＦ。'], ['emoji', '在绿🍀苗，旁边坐。'], ['short', '晚，安！'],
    ['long', '好像有好多花圃呀。'], ['before', '不要从 旧到，新。'], ['foreign', '内容无关', 'group']];
  const kept = [['only-prefix', 'abCdx 通常不会命中。'], ['partial-short', '晚安小朋友。'],
    ['partial-emoji', '橙🍀苗。'], ['live', '我仍然喜欢早起。']];
  const matching = [...matches, ...kept].map(([id, text, scope = owner]) => ({id, text, scope}));
  const blocked = m.invalidated({matching});
  assert.deepEqual(new Set(blocked.map(r => r.id)), new Set(matches.map(([id]) => id)));
  assert.ok(blocked.every(r => Object.keys(r).join() === 'id'));
});

test('withdrawal invalidates every linked owner receipt, even when its history text is different', t => {
  const {m, writer} = setup(t);
  const first = chat('我平时喜欢长叶茶。');
  const next = chat(first.text, {external_message_id: 'web_followup'});
  const added = writer.approve(first, claim('preference', first.text));
  assert.equal(writer.approve(next, claim('preference', next.text)).id, added.id);
  const record = m.current(added.id);
  const matching = [first, next].map((r, i) => ({id: 'raw-'+i, session: r.session, text: '省略前面的完整内容。',
    ref: {messageId: r.external_message_id}}));
  assert.deepEqual(m.invalidated({matching}), []);
  m.withdraw(record.batchId);
  assert.deepEqual(m.invalidated({matching}), matching.map(({id}) => ({id})));
});

test('L1 capacity, decay and query reheating never mutate the evidence trail', t => {
  const {m, state} = setup(t);
  for (let i = 0; i<12; i++)m.recordOwnerNote({kind: 'preference', text: '我喜欢纸灯编号'+i});
  assert.equal(m.layers().L1.length, 8);
  assert.equal(m.layers().L3.length, 4);
  state.at += 3*day;
  assert.equal(m.layers().L1.length, 0);
  const row = m.layers({query: '纸灯编号11'}).L1[0];
  assert.equal(row.text, '我喜欢纸灯编号11');
  assert.equal(m.history(row.id).changes.length, 1);
  assert.equal(m.layers().L1.length, 0);
});


test('writing depends on authenticated source, a grounded operation and an offered version', t => {
  const {m, state, writer} = setup(t);
  const initial = writer.approve(chat('我平时喜欢花草茶。'), claim('preference', '我平时喜欢花草茶。'));
  const row = chat('茶我现在改喝淡乌龙了。', {external_message_id: 'web_other'});
  for (const change of [{channel: 'qq'}, {groupId: '99'}, {role: 'assistant'}, {context_scope: 'task'},
    {origin: {channel: 'web', plugin: 'foo'}}, {metadata: {identity: {groupId: 3}}}, {sender: 'other'}, {peer: 'web_'+'9'.repeat(32)},
    {delegated: true}, {purpose: 'engineering'}, {ts: start+1}])
    assert.equal(writer.prepare({...row, ...change}).status, 'ignored');
  const staged = writer.prepare(row);
  assert.ok(m.current(initial.id));
  const change = {...claim('preference', '我日常喝淡乌龙。'), action: 'revise', record: initial.id};
  assert.equal(writer.decide(staged.source, [{...change, quote: '这不是原话'}], [initial.id]).status, 'rejected');
  assert.ok(m.current(initial.id));
  assert.equal(writer.decide(staged.source, [change], []).status, 'rejected');
  const chosen = writer.decide(staged.source, [change], [initial.id]);
  assert.ok(!m.current(initial.id));
  assert.equal(m.current(chosen.id).text, row.text);
  assert.equal(m.history(chosen.id).changes[0].actor, 'semantic');
  assert.match(m.history(chosen.id).changes[0].ref, /^ref-/u);
  assert.equal(writer.prepare(row).status, 'duplicate');
  state.at += 8*day;
  assert.equal(m.records().length, 1);
  const other = chat('我暂时不喝浓茶。', {ts: state.at, external_message_id: 'web_temporary'});
  const status = writer.approve(other, claim('state', other.text));
  assert.equal(m.current(status.id).expiresAt, state.at+day*7);
  assert.ok(m.current(chosen.id));
});

test('legacy automatic assertions stay archived for source review; explicit hand notes still work', t => {
  const {m, now, state, writer} = setup(t);
  const original = openMemory(state.root, owner, {now});
  let legacy;
  try {
    legacy = original.write({id: 'legacy-unreviewed', kind: 'preference', text: '我喜欢咸柠檬才怪。',
      source: '主人私人聊天', evidence: 'owner-statement', observedAt: start});
  } finally {original.close();}
  const noted = m.recordOwnerNote({kind: 'preference', text: '我仍然喜欢做紫藤标本。'});
  assert.equal(m.current(legacy.id), null);
  assert.equal(m.history(legacy.id).record.unverified, true);
  assert.ok(!m.records().some(row => row.id === legacy.id));
  assert.ok(!m.indexable().some(row => row.id === legacy.id));
  assert.ok(!m.recall('咸柠檬').some(row => row.id === legacy.id));
  assert.ok(m.current(noted.id));
  assert.ok(!m.records({history: true}).some(row => row.id === legacy.id));
  const pending = writer.prepare(chat('咸柠檬可不是我的口味，刚才是玩笑。'));
  assert.equal(pending.status, 'pending');
  assert.equal(m.review(legacy.id, false).status, 'superseded');
  assert.equal(m.history(legacy.id).record.text, legacy.text);
});
test('bounded QQ archives do not leave phantom pending sources or resurrect a disputed claim', t => {
  const {writer, m, state} = setup(t);
  const scope = 'verified-qq-private-binding';
  const make = (nativeId, text) => ({id: 'original-'+nativeId, channel: 'qq', scope, actor: 'owner',
    nativeId, lineId: 'qq-line-'+nativeId, at: state.at, text, signature: digest(text)});
  // openSource uses the stored digest from the original, not an alleged model quote.
  const applied = {...make('approved', '我写完了海边的贺卡。')};
  const pending = {...make('pending', '最近想养几盆水仙。')};
  const conflict = {...make('disputed', '贺卡的事先别当真。')};
  assert.equal(writer.stage(applied), 'pending');
  assert.equal(writer.stage(pending), 'pending');
  assert.equal(writer.evictQQ('another-binding', [pending.nativeId]), false);
  const result = writer.decide(writer.openSource('qq', scope, applied.nativeId, applied.text), [claim('event', applied.text)]);
  assert.ok(m.current(result.id));
  assert.equal(writer.evictQQ(scope, [applied.nativeId, pending.nativeId]), true);
  assert.equal(writer.semanticStatus()['evicted-applied'], 1);
  assert.equal(writer.semanticStatus().evicted, 1);
  assert.deepEqual(writer.semanticQueue('qq'), []);
  assert.equal(m.current(result.id).sourceEvicted, true);
  state.at += day;
  writer.stage({...conflict, at: state.at});
  assert.equal(writer.decide(writer.openSource('qq', scope, conflict.nativeId, conflict.text),
    [{action: 'conflict', record: result.id}], [result.id]).status, 'conflict');
  assert.equal(m.current(result.id), null);
  writer.evictQQ(scope, [conflict.nativeId]);
  assert.equal(m.current(result.id), null, 'a preserved conflict is not an unprocessed missing original');
  assert.equal(writer.retract('qq', scope, applied.nativeId), true);
  assert.equal(m.history(result.id), null);
});
test('an owner correction preserves the current primary original after partial source eviction', t => {
  const {writer, m, state} = setup(t), scope = 'verified-qq-correction', text = '我装好了雾蓝合成纸灯。';
  const confirm = nativeId => {
    const source = {id: 'original-'+nativeId, nativeId, lineId: 'qq-line-'+nativeId, channel: 'qq', scope, actor: 'owner',
      text, at: state.at++, signature: digest(text)};
    assert.equal(writer.stage(source), 'pending');
    return writer.decide(writer.openSource('qq', scope, nativeId, text), [claim('event', text)]);
  };
  const version = confirm('first');
  confirm('second');
  const existing = m.current(version.id).claim.evidenceIds;
  assert.deepEqual(existing, ['qq-line-first', 'qq-line-second']);
  assert.equal(writer.evictQQ(scope, ['first']), true);
  const corrected = m.correct(version.id, {text: '雾蓝合成纸灯主体已装好，尚未装底座。'});
  assert.equal(corrected.sourceEvicted, undefined);
  assert.deepEqual(corrected.claim.evidenceIds, existing);
  assert.deepEqual(corrected.originalIds, ['qq-line-second']);
});
test('untrusted summary-only, derived diary, model and competing successors cannot overwrite an assertion', t => {
  const {m} = setup(t);
  const wrappers = [
    {origin: {type: 'summary'}, records: [{kind: 'identity', text: '仅作摘要', origin: 'owner'}]},
    {source: 'diary', data: [{kind: 'identity', text: '仅作日记', source: 'owner'}]},
    {context_scope: 'engineering', records: [{kind: 'identity', text: '不应出现', scope: 'private'}]},
    {meta: {groupId: 'group'}, records: [{kind: 'identity', text: '不应出现', meta: {}}]},
  ].map((v, i) => ({name: 'test-'+i+'.json', text: JSON.stringify(v)}));
  const p = m.preview(wrappers);
  assert.equal(p.counts.candidate, 2);
  assert.equal(p.skipped.length, 2);
  assert.doesNotMatch(JSON.stringify(p.items), /不应出现/u);
  seed(m, [{id: 'choice', text: '我喜欢桂花。', kind: 'preference'}]);
  const old = m.records()[0];
  const records = [
    {kind: 'identity', summary: '我是另一位。'},
    {kind: 'preference', source: {type: 'diary'}, text: '我喜欢这个。', supersedes: 'choice'},
    {kind: 'preference', evidence: 'model', text: '猜想喜欢这个。', supersedes: 'choice'},
    {kind: 'preference', id: 'a', text: '改为一。', supersedes: 'choice'},
    {kind: 'preference', id: 'b', text: '改为二。', supersedes: 'choice'},
    {kind: 'preference', id: 'c', text: '改为三。', supersedes: 'a'},
  ];
  assert.equal(m.preview(files(records)).counts.candidate, 6);
  seed(m, records);
  assert.deepEqual(m.records().map(x => x.id), [old.id]);
  const candidate = m.search('改为一')[0];
  m.review(candidate.id, true);
  assert.equal(m.current(old.id), null);
  assert.throws(() => m.review(m.search('改为二')[0].id, true));
  assert.equal(m.preview(files([{kind: 'preference', text: '迟到的新版本', supersedes: 'choice'}])).counts.candidate, 1);
});

test('one canonical writer: injected annotation failure rolls back fact, successor and source link in the same transaction', t => {
  const {m, state} = setup(t);
  const db = new DatabaseSync(state.path);
  try {
    const old = m.recordOwnerNote({kind: 'preference', text: '喜欢月亮'});
    db.exec("CREATE TRIGGER break_edit BEFORE INSERT ON qx_rulings BEGIN SELECT RAISE(ABORT,'fixture edit fault'); END");
    assert.throws(() => m.correct(old.id, {text: '喜欢星星'}), /fixture edit fault/u);
    assert.equal(m.status().total, 1);
    assert.equal(m.current(old.id).text, '喜欢月亮');
    assert.equal(m.history(old.id).changes.length, 1);
    db.exec("DROP TRIGGER break_edit;CREATE TRIGGER break_link BEFORE INSERT ON qx_semantic_claims BEGIN SELECT RAISE(ABORT,'fixture link fault'); END");
    const write = semanticFixture(m, owner, () => state.at);
    assert.throws(() => write.approve(chat('看了一场雨。'), claim('event', '看了一场雨。')), /fixture link fault/u);
    assert.equal(m.status().total, 1);
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {db.close();}
});

test('four independent clients race the same revision; exactly one wins and each sees the same active index', async t => {
  const {m, state} = setup(t);
  const old = m.recordOwnerNote({kind: 'preference', text: '选择零。'});
  const worker = `const {parentPort,workerData:d}=require('node:worker_threads');
    import(d.module).then(({openArbiter})=>{
      const m=openArbiter(d.root,d.owner,{now:()=>d.at});
      let key,active;try{
        key=m.correct(d.id,{text:d.text,expectedVersion:d.version}).id;
      }catch(e){if(!/记录已变化/u.test(e.message))throw e;}
      finally{active=m.indexable().map(x=>x.id);m.close();}
      parentPort.postMessage({key,active});
    });`;
  const workers = Array.from({length: 4}, (_, i) => new Worker(worker, {eval: true, workerData: {
    module: new URL('../arbiter.mjs', import.meta.url).href, root: state.root, owner, at: start,
    id: old.id, version: old.version, text: '选择'+i+'号。'}}));
  try {
    const results = (await Promise.all(workers.map(w => once(w, 'message')))).flat();
    assert.equal(results.filter(x => x.key).length, 1);
    const winner = results.find(x => x.key).key;
    for (const tx of results)assert.deepEqual(tx.active, [winner]);
    assert.deepEqual(m.history(old.id).successors, [winner]);
    assert.equal(m.status().total, 2);
  } finally {await Promise.all(workers.map(w => w.terminate()));}
});

test('real cloud adapter with local stub rejects a just-replaced semantic hit between request and response', async t => {
  const {m, state, now} = setup(t);
  const old = m.recordOwnerNote({kind: 'preference', text: '选择桂花。'});
  let race = false, replacement = null;
  const cloud = openCloudMemory({dir: join(state.root, 'semantic'), scope: owner, now, readRecords: () => m.indexable(),
    fetchImpl: async(url, opts) => {
      const r = JSON.parse(opts.body);
      if (r.documents) {
        if (race) {replacement = m.correct(old.id, {text: '改用松针。'}); race = false;}
        return Response.json({results: [{index: 0, relevance_score: 0.85}]});
      }
      return Response.json({data: r.input.map((_, index) => ({index, embedding: Array.from({length: r.dimensions}, (_, i) => Number(i === 0))}))});
    }});
  try {
    cloud.configure({enabled: true, rerank: true, apiKey: 'synthetic-not-a-live-key'});
    assert.equal((await cloud.sync()).indexed, 1);
    race = true;
    assert.deepEqual(await cloud.search('选择了什么？'), []);
    assert.equal(cloud.status().indexed, 0);
    assert.equal((await cloud.sync()).indexed, 1);
    assert.equal((await cloud.search('现在呢？'))[0].id, replacement.id);
    m.retire(replacement.id);
    assert.equal(cloud.status().indexed, 0);
    assert.equal((await cloud.sync()).indexed, 0);
  } finally {cloud.close();}
});

test('Owner note replacement retains the exact retired hand-note from the old UI, not arbitrary imports', t => {
  const root = mkdtempSync(join(tmpdir(), 'qx-owner-note-upgrade-'));
  let memory;
  t.after(() => {memory?.close(); rmSync(join(root, 'qx-memory.sqlite'), {force: true}); rmdirSync(root);});
  const canonical = (text, extra = {}) => JSON.stringify({kind: 'history', scope: 'private', status: 'current', text, ...extra})+'\n';
  const withdrawn = '旧手记 ArchiveA 保留撤回';
  const ordinary = '普通导入 ArchiveB 同样正文';
  const borrowedSource = '普通导入 ArchiveC 自报手记来源';
  const borrowedName = '普通导入 ArchiveD 使用同名文件';
  const stillVisible = '老手记 ArchiveE 未共享';
  const foreign = '其他库 ArchiveF 的已撤回手记';
  const put = (m, name, text, retract = true) => {
    const files = [{name, text}];
    const result = m.import(files, m.preview(files).digest);
    assert.equal(result.inserted, 1);
    if (retract)m.withdraw(result.batchId);
  };
  const old = openMemory(root, owner, {now: () => start});
  try {
    put(old, '私人手记.jsonl', canonical(withdrawn));
    put(old, '普通导入.jsonl', canonical(ordinary));
    put(old, '普通导入.jsonl', canonical(borrowedSource, {source: '私人手记.jsonl'}));
    put(old, '私人手记.jsonl', canonical(borrowedName, {owner: 'external-import'}));
    put(old, '私人手记.jsonl', canonical(stillVisible), false);
  } finally {old.close();}
  const other = openMemory(root, 'other', {now: () => start});
  try {put(other, '私人手记.jsonl', canonical(foreign));} finally {other.close();}
  memory = openArbiter(root, owner, {now: () => start+day});
  const note = text => memory.recordOwnerNote({kind: 'history', text});
  assert.deepEqual(note(withdrawn.toLowerCase()), {inserted: false, active: false, withdrawn: true});
  assert.deepEqual(memory.searchOwnerNotes('ArchiveA', 8), []);
  assert.deepEqual(memory.searchOwnerNotes('ArchiveE', 8), [], 'an old non-withdrawn note is not current desktop-source proof');
  for (const text of [ordinary, borrowedSource, borrowedName, foreign]) {
    assert.equal(note(text).inserted, true, 'the owner may record a fresh note despite a different source tombstone');
    assert.equal(memory.searchOwnerNotes(text, 8)[0].origin, 'owner-note');
  }
});

test('N+1 regression: view, semantic dedupe and supersede stay scoped without full-table dispute or record scans', t => {
  const {m, state, writer} = setup(t);
  // Seed many records across kinds, plus duplicate normalized assertions in two files.
  const bulk = [];
  for (let i = 0; i<120; i++) {
    bulk.push({id: 'bulk-hist-'+i, kind: 'history', text: `历史记录编号 ${i} 的背景细节。`});
  }
  seed(m, bulk);
  const dupA = [{name: 'dup-a.json', text: JSON.stringify([{id: 'dup-pref-a', kind: 'preference', text: '偏好手冲深烘咖啡。'}])}];
  const dupB = [{name: 'dup-b.json', text: JSON.stringify([{id: 'dup-pref-b', kind: 'preference', text: '  偏好手冲深烘咖啡。  '}])}];
  assert.equal(m.import(dupA, m.preview(dupA).digest).inserted, 1);
  assert.equal(m.import(dupB, m.preview(dupB).digest).inserted, 1);
  // Create semantic facts and mark one as contested via semantic-conflict.
  const first = writer.approve(
    chat('我最近很喜欢喝茉莉花茶。', {external_message_id: 'web_n1_1', ts: start}),
    claim('preference', '喜欢喝茉莉花茶。')
  );
  assert.equal(first.status, 'applied');
  assert.ok(first.id);
  const second = writer.approve(
    chat('周末打算去植物园看多肉。', {external_message_id: 'web_n1_2', ts: start}),
    claim('commitment', '周末去植物园看多肉。')
  );
  assert.equal(second.status, 'applied');
  assert.ok(second.id);
  state.at = start+5000;
  const conflictRes = writer.approve(
    chat('其实我对茉莉花茶不太确定，好像有时喝不惯。', {external_message_id: 'web_n1_3', ts: state.at}),
    {action: 'conflict', record: first.id}
  );
  assert.equal(conflictRes.status, 'conflict');

  // 1) view() via current/history/search reflects contested state for first, active for second.
  assert.equal(m.current(first.id), null);
  const histFirst = m.history(first.id);
  assert.equal(histFirst.record.status, 'candidate');
  assert.equal(histFirst.record.conflict, true);
  assert.equal(m.current(second.id).active, true);
  const searched = m.search('茉莉花茶', 10);
  assert.equal(searched.length, 1);
  assert.equal(searched[0].conflict, true);

  // 2) Semantic dedupe (matchingFacts): same text against an active non-contested fact attaches evidence
  //    rather than creating a duplicate; fresh evidence reuses the disputed ID and withdrawal restores the dispute.
  state.at = start+10000;
  const dedupeActive = writer.approve(
    chat('周末打算去植物园看多肉。', {external_message_id: 'web_n1_4', ts: state.at}),
    claim('commitment', '周末去植物园看多肉。')
  );
  assert.equal(dedupeActive.status, 'applied');
  assert.equal(dedupeActive.id, second.id);
  assert.equal(m.history(second.id).record.claim.evidenceIds.length, 2);

  state.at = start+15000;
  const afterConflict = writer.approve(
    chat('我最近很喜欢喝茉莉花茶。', {external_message_id: 'web_n1_5', ts: state.at}),
    claim('preference', '喜欢喝茉莉花茶。')
  );
  assert.equal(afterConflict.status, 'applied');
  assert.equal(afterConflict.id, first.id);
  assert.equal(m.current(afterConflict.id).active, true);
  assert.equal(m.search('茉莉花茶', 10).length, 1);
  assert.equal(writer.retract('web', chat('').session, 'web_n1_5'), true);
  assert.equal(m.current(first.id), null);
  assert.equal(m.history(first.id).record.conflict, true);

  // 3) supersede() retires both duplicate copies of the same kind/text without touching other kinds.
  const prefs = m.records().filter(r => r.kind === 'preference' && r.text.includes('手冲深烘咖啡'));
  assert.equal(prefs.length, 2);
  const retired = m.retire(prefs[0].id, {reason: '已换口味'});
  assert.equal(retired.status, 'superseded');
  assert.equal(m.current(prefs[0].id), null);
  assert.equal(m.current(prefs[1].id), null);
  assert.equal(m.history(prefs[1].id).record.status, 'superseded');
  assert.equal(m.records().filter(r => r.kind === 'history').length, 120);

  // 4) readOnlyDb without semantic tables (legacy schema) still works when contested/contestedOne are null.
  const legacyRoot = mkdtempSync(join(tmpdir(), 'qx-011-legacy-ro-'));
  const baseMem = openMemory(legacyRoot, owner, {now: () => start});
  seed(baseMem, [{id: 'ro-1', kind: 'preference', text: '只读旧表偏好。'}]);
  baseMem.close();
  // Create a minimal arbiter DB, drop semantic tables, then reopen readOnlyDb so hasSemantics=false.
  const prepArbiter = openArbiter(legacyRoot, owner, {now: () => start});
  prepArbiter.close();
  const stripDb = new DatabaseSync(join(legacyRoot, 'qx-memory.sqlite'));
  stripDb.exec('DROP TABLE IF EXISTS qx_semantic_claims; DROP TABLE IF EXISTS qx_semantic_receipts;');
  stripDb.close();
  const roDb = new DatabaseSync(join(legacyRoot, 'qx-memory.sqlite'));
  try {
    roDb.exec('PRAGMA query_only=ON; BEGIN;');
    const roArbiter = openArbiter(legacyRoot, owner, {now: () => start, readOnlyDb: roDb});
    const roRows = roArbiter.records();
    assert.equal(roRows.length, 1);
    assert.equal(roArbiter.current(roRows[0].id).text, '只读旧表偏好。');
    assert.equal(roArbiter.search('只读旧表', 5).length, 1);
    // Closing an arbiter backed by a caller-owned readOnlyDb must not close roDb.
    roArbiter.close();
    assert.equal(roDb.prepare('SELECT count(*) n FROM qx_memories').get().n, 1);
    roDb.exec('COMMIT;');
  } finally {
    roDb.close();
    rmSync(legacyRoot, {recursive: true, force: true});
  }

  // 5) supersede must NOT retire same-text facts belonging to a different subject or world.
  state.at = start+20000;
  const realOwner = writer.approve(
    chat('喜欢喝苹果汁。', {external_message_id: 'web_n1_subj_1', ts: state.at}),
    {...claim('preference', '喜欢喝苹果汁。'), subject: 'owner', world: 'real'}
  );
  state.at = start+21000;
  const realPersona = writer.approve(
    chat('喜欢喝苹果汁。', {external_message_id: 'web_n1_subj_2', ts: state.at}),
    {...claim('preference', '喜欢喝苹果汁。'), subject: 'persona', world: 'real'}
  );
  state.at = start+22000;
  const gameOwner = writer.approve(
    chat('喜欢喝苹果汁。', {external_message_id: 'web_n1_subj_3', ts: state.at}),
    {...claim('preference', '喜欢喝苹果汁。'), subject: 'owner', world: 'virtual'}
  );
  assert.ok(m.current(realOwner.id));
  assert.ok(m.current(realPersona.id));
  assert.equal(new Set([realOwner.id, realPersona.id, gameOwner.id]).size, 3);
  assert.equal(m.current(gameOwner.id).claim.world, "virtual");
  m.retire(realOwner.id, {reason: '主人现实换口味'});
  assert.equal(m.current(realOwner.id), null);
  assert.ok(m.current(realPersona.id), 'different subject must not be retired by same-text supersede');
  assert.ok(m.current(gameOwner.id), 'different world must not be retired by same-text supersede');
});

test('a damaged parent list cannot hide a healthy search hit or bypass history filtering', t => {
  const { m } = setup(t);
  seed(m, [
    { id: 'good', text: '织锦样本甲', kind: 'preference' },
    { id: 'bad', text: '织锦样本乙', kind: 'preference' },
  ]);
  const { db } = bindOwnerLedger(m, owner);
  const corrupt = db.prepare('UPDATE qx_memories SET supersedes=? WHERE owner=? AND externalId=?');
  for (const raw of ['[', '{}', '[17]']) {
    assert.equal(corrupt.run(raw, owner, 'bad').changes, 1);
    assert.deepEqual(m.search('织锦', 1).map(x => x.text), ['织锦样本甲']);
    assert.deepEqual(m.search('织锦', 20, { history: true }).map(x => x.text), ['织锦样本甲']);
    assert.equal(db.prepare("SELECT supersedes FROM qx_memories WHERE owner=? AND externalId='bad'").get(owner).supersedes, raw);
  }
});

for (const explicitFirst of [true, false]) {
  test('legacy and lasting preferences retain both sources, explicit first = ' + explicitFirst, t => {
    const { m, state, writer } = setup(t);
    const text = '我平时喜欢薄荷味的饼干。';
    const rows = [0, 1].map(i => chat(text, { id: 'web_source_' + i, external_message_id: 'web_source_' + i,
      ts: start + i * 5000 }));
    const results = rows.map((row, i) => {
      state.at = row.ts;
      return writer.approve(row, { ...claim('preference', text),
        ...((i === 0) === explicitFirst && { persistence: 'lasting' }) });
    });
    assert.equal(results[0].id, results[1].id);
    assert.equal(m.records().length, 1);
    assert.equal(m.current(results[0].id).claim.evidenceIds.length, 2);
    if (!explicitFirst) rows.reverse();
    m.retractWebSources([rows[0]]);
    assert.equal(m.current(results[0].id).claim.evidenceIds.length, 1);
    m.retractWebSources([rows[1]]);
    assert.equal(m.records().length, 0);
  });
}

test('invalid stored dimensions stay out of current memory and valid leap days remain readable', t => {
  const { m, writer } = setup(t);
  const text = '我平时喜欢蓝莓味的饼干。';
  const { id } = writer.approve(chat(text), claim('preference', text));
  const db = bindOwnerLedger(m, owner).db;
  const original = JSON.parse(db.prepare('SELECT body FROM qx_semantic_claims WHERE id=?').get(id).body);
  const update = db.prepare('UPDATE qx_semantic_claims SET body=? WHERE id=?');
  for (const change of [{ subject: 'unknown' }, { world: 'unknown' }, { certainty: 'unknown' },
    { persistence: 'unknown' }, { eventAt: '2025-02-29' }, { eventAt: '2026-02-31' }]) {
    update.run(JSON.stringify({ ...original, ...change }), id);
    assert.ok(!m.current(id), JSON.stringify(change));
    assert.equal(m.records().length, 0);
  }
  update.run(JSON.stringify({ ...original, eventAt: '2024-02-29', certainty: 'certain' }), id);
  assert.ok(m.current(id));
});
