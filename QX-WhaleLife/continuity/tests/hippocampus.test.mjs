import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Worker} from 'node:worker_threads';
import {once} from 'node:events';
import {openArbiter} from '../arbiter.mjs';
import {openContinuitySettings, QX_OWNER} from '../settings.mjs';
import {openHippocampus, hipProgress, backgroundHistory} from '../hippocampus.mjs';
import {openCacheDashboard} from '../cache-dashboard.mjs';
import {claim, semanticFixture} from './semantic-fixture.mjs';
import {createLifeEngine} from '../../native-life/world.mjs';

const day = 86_400_000, start = Date.parse('2026-01-01T04:00:00Z'), session = 'web_'+'9'.repeat(32);
const make = (text, id, ts = start) => ({id: 'event-'+id, session, peer: session, account: 'local', channel: 'web', type: 'message', role: 'user',
  persona_id: 'qx', external_message_id: 'web_user_'+id, origin: {channel: 'web', plugin: 'core', platform: '控制台', action: '接收消息'}, text, ts});
function boot(t) {
  const root = mkdtempSync(join(tmpdir(), 'qx12-synthetic-hip-'));
  let at = start, serial = 0;
  const now = () => at, advance = n => {at += n*day;};
  const memory = openArbiter(root, QX_OWNER, {now});
  const settings = openContinuitySettings(root);
  const hip = openHippocampus(settings.db, QX_OWNER, {memory, now});
  const writer = semanticFixture(memory, QX_OWNER, now);
  const submit = (text, operations = [], options = {}) => writer.approve({...make(text, serial++, at), ...options}, ...operations);
  const add = (text, kind, meta = {}, options = {}) => submit(text, kind ? [claim(kind, text, meta)] : [], options);
  const seed = rows => {
    const files = [{name: 'owner.json', text: JSON.stringify(rows)}];
    return memory.import(files, memory.preview(files).digest);
  };
  t.after(() => {settings.close(); memory.close(); rmSync(root, {recursive: true, force: true});});
  return {root, now, advance, memory, hip, add, submit, writer, seed, db: settings.db};
}
test('游戏经历能在相同环境追忆，但不当成现实生活或本人认知的证据', t => {
  const {hip, add} = boot(t);
  const event = add('我在游戏里修好了海边的玻璃风车。', 'event', {world: 'virtual'});
  assert.ok(event.changed);
  const opts = {rankedIds: [event.id], session};
  assert.equal(hip.recall('修好玻璃风车了吗？', opts).length, 0);
  const [hit] = hip.recall('游戏里的玻璃风车呢？', {...opts, world: 'virtual', criteria: {world: 'virtual'}});
  assert.equal(hit?.id, event.id);
  assert.ok(hit.text.includes('游戏里'));
  assert.equal(hip.explain(event.id).record.facet, 'virtual');
  assert.equal(hip.explain(event.id).record.active, false);
  hip.configure({revision: 0, enabled: false});
  assert.equal(hip.recall('修好玻璃风车了吗？', opts).length, 0);
});
test('没打问号的追问、猜想和差点做成的事不成为承诺、偏好或完成事实', t => {
  const {add, memory} = boot(t);
  for (const text of ['我们说好了下周去湖边看白鹭了吗', '我喜欢薄荷口味吗', '我以为已经把画交了', '我差点以为我们已经把荷花画完了']) {
    assert.equal(add(text).status, 'pending', text);
  }
  assert.equal(memory.records().length, 0);
  assert.equal(add('我确实修复了相框。', 'event').kind, 'event');
  assert.equal(add('我们说好下周去湖边看白鹭。', 'commitment', {subject: 'joint'}).kind, 'commitment');
});
function experience(x) {
  const ids = [];
  for (const t of ['我修改了一个 Moonlight 模组。', '我继续研究 Moonlight 模组兼容性。', '我开发新的 Moonlight 模组功能。']) {
    ids.push(x.add(t, 'event').id); x.advance(4);
  }
  return ids;
}
test('background view caps stored outcomes and excludes bodies and foreign runs', t => {
  const {db} = boot(t);
  db.exec('CREATE TABLE IF NOT EXISTS qx_private_diary(day TEXT PRIMARY KEY, state TEXT, body TEXT, attempted_at INTEGER)');
  db.prepare('INSERT INTO qx_private_diary VALUES(?,?,?,?)').run('2026-01-01', 'withdrawn', 'PRIVATE', 40);
  const put = db.prepare('INSERT INTO qx_hip_runs(owner,at,body) VALUES(?,?,?)');
  for (let at = 1; at <= 22; at++)put.run(QX_OWNER, at, JSON.stringify({created: 2, updated: 1, archived: 0, notes: 'PRIVATE'}));
  put.run('foreign', 30, '{}');
  const rows = backgroundHistory(db, QX_OWNER);
  assert.equal(rows.length, 20);
  assert.deepEqual(rows[0], {kind: 'diary', at: 40, state: 'withdrawn'});
  assert.deepEqual(rows[1], {kind: 'hip', at: 22, created: 2, updated: 1, archived: 0});
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});
test('actual maintenance calendar distinguishes empty checks and missing sessions; heat follows the evidence, not the timer', t => {
  const {db, now, advance, hip, add} = boot(t);
  const progress = () => hipProgress(db, QX_OWNER, now());
  assert.equal(progress().status, 'pending');
  assert.equal(hip.run().status, 'unchanged');
  assert.equal(progress().status, 'unchanged');
  assert.equal(progress().success, null);
  const event = add('我去过了桃花桥。', 'event'), pending = add('咱们说好去修整凉亭。', 'commitment', {subject: 'joint'});
  let last = 1;
  for (const delta of [7, 23, 60, 275]) {
    advance(delta);
    assert.equal(progress().status, 'due');
    hip.run();
    const recent = hip.explain(event.id).record;
    assert.ok(recent.score<last);
    last = recent.score;
    assert.equal(hip.explain(pending.id).record.score, 1);
    assert.ok(progress().next>now());
    assert.equal(hip.run().status, 'not-due');
  }
  assert.ok(hip.recall('以前去过桃花桥吗？').some(x => x.id === event.id));
  const progressAtYear = progress();
  advance(-100);
  assert.equal(hip.run().status, 'not-due');
  assert.deepEqual(progress(), progressAtYear);
  hip.configure({revision: hip.currentConfig().revision, enabled: false});
  assert.equal(progress().status, 'disabled');
});

test('a short promise can be understood, revised and cancelled without a diary or dummy keyword match', t => {
  const {hip, add, submit, memory, advance} = boot(t);
  const a = add('我们说好下周去湖边看白鹭。', 'commitment', {subject: 'joint'});
  assert.equal(a.kind, 'commitment');
  for (const text of ['咱们是不是说好下周去看老虎？', '他说我们说好了吧', '好呀']) {
    assert.equal(add(text).status, 'pending');
  }
  assert.equal(memory.records().length, 1);
  advance(365);
  assert.equal(hip.recall('下周去湖边看白鹭')[0]?.id, a.id);
  const b = submit('湖边那趟不顺路，我们换成下周去海边捡贝壳。', [
    {...claim('commitment', '我们约好下周去海边捡贝壳。', {subject: 'joint'}), action: 'revise', record: a.id}
  ]);
  assert.equal(b.kind, 'commitment');
  assert.equal(memory.current(a.id), null);
  assert.ok(hip.recall('海边捡贝壳').some(r => r.id === b.id));
  assert.equal(submit('贝壳先不捡了，改天再说。', [{action: 'cancel', record: b.id}]).status, 'applied');
  advance(-360);
  assert.equal(memory.records().length, 0);
});
test('a semantic cancel cannot smuggle a replacement claim into the same operation', t => {
  const { add, memory, writer } = boot(t);
  const plan = add('我们说好周五看白鹭。', 'commitment', { subject: 'joint' });
  const { source } = writer.prepare(make('周五的白鹭约定取消了。', 'cancel-with-extra-fields'));
  const cancel = { action: 'cancel', record: plan.id };
  const rejected = writer.decide(source, [{ ...cancel, text: '改成周六看白鹭。' }], [plan.id]);
  assert.equal(rejected.status, 'rejected');
  assert.deepEqual(rejected.rejection, { code: 'operation', operation: 0 });
  assert.equal(memory.current(plan.id)?.text, '我们说好周五看白鹭。');
  assert.equal(writer.decide(source, [cancel], [plan.id]).status, 'applied');
  assert.equal(memory.current(plan.id), null);
});
test('one DB + one owner; rejects foreign transport, automation, hidden text and false confirmations', t => {
  const {root, memory, hip, add, db} = boot(t);
  assert.deepEqual(readdirSync(root), ['qx-memory.sqlite']);
  assert.throws(() => openHippocampus(db, 'wrong-owner', {memory}));
  const foreign = openArbiter(root, 'foreign');
  foreign.recordOwnerNote({kind: 'history', text: '我修改了外部记录'});
  const other = boot(t);
  assert.throws(() => openHippocampus(other.db, QX_OWNER, {memory}));
  foreign.close();
  for (const patch of [
    {role: 'assistant'}, {type: 'tool'}, {source: 'native'}, {channel: 'qq'}, {groupId: '218'}, {peer: 'web_'+'2'.repeat(32)},
    {owner: 'another'}, {context_scope: 'communal'}, {persona_id: 'another'}, {sender: 'friend'}, {delegated: true},
    {metadata: {identity: {groupId: 7}}}, {purpose: 'engineering'}, {is_summary: true}, {origin: {channel: 'web', plugin: 'core', platform: '控制台', action: '生成回复'}},
    {ts: '2025-02-29T12:00:00Z'}, {ts: start+1}, {ts: 7}, {role: 'tool'}, {senderProfile: {}}, {tool_calls: [{}]},
    {text: '我喜欢密码：CANARY_8888'}, {status: 'pending'}, {type: 'plugin_context'}
  ])assert.equal(add('我平时喜欢薄荷糖。', null, {}, patch).status, 'ignored', JSON.stringify(patch));
  assert.deepEqual(memory.records(), []); assert.equal(hip.view().stats.receipts, 0);
  assert.deepEqual(hip.recall('修改了外部记录'), []);
  assert.equal(hip.run().status, 'unchanged');
  assert.deepEqual(hip.view().runs, []);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
});

test('a failed semantic decision keeps the source pending, same ID replay is idempotent and independent evidence survives withdrawal', t => {
  const {db, memory, writer, advance} = boot(t);
  const original = make('读书时我一直喜欢看窗外的云。', 8);
  const stage = writer.prepare(original);
  assert.equal(stage.status, 'pending');
  assert.equal(memory.records().length, 0);
  db.exec("CREATE TRIGGER injected BEFORE INSERT ON qx_semantic_claims BEGIN SELECT RAISE(ABORT,'synthetic'); END");
  assert.throws(() => writer.decide(stage.source, [claim('preference', original.text)]), /synthetic/u);
  assert.equal(memory.status().total, 0);
  assert.equal(writer.semanticStatus().pending, 1);
  db.exec('DROP TRIGGER injected');
  const entry = writer.decide(stage.source, [claim('preference', original.text)]);
  assert.equal(entry.changed, true);
  assert.equal(writer.prepare(original).status, 'duplicate');
  assert.equal(writer.prepare({...original, text: '我喜欢别的。'}).status, 'conflict');
  advance(2);
  const next = make(original.text, 9, stage.source.at+2*day);
  const duplicate = writer.approve(next, claim('preference', original.text));
  assert.equal(duplicate.id, entry.id);
  assert.equal(memory.status().total, 1);
  assert.equal(memory.current(entry.id).claim.evidenceIds.length, 2);
  writer.retract('web', next.session, next.id);
  assert.deepEqual(memory.current(entry.id).claim.evidenceIds, [stage.source.lineId]);
  writer.retract('web', original.session, original.id);
  assert.equal(memory.history(entry.id), null);
});
test('identical model summaries cannot merge different owner statements', t => {
  const { writer, memory } = boot(t);
  const first = make('我喜欢香菜。', 30);
  const second = make('我不喜欢香菜。', 31);
  for (const row of [first, second]) writer.approve(row, claim('preference', first.text));
  writer.retract('web', first.session, first.id);
  assert.deepEqual(memory.records().map(r => r.text), [second.text]);
});

test('three independent dates -> reversible inference, never a fact; no promotion by replay or inferred source', t => {
  const x = boot(t), {hip, memory, advance, add} = x;
  for (let j = 0; j<8; j++) {add('我开发了 Moonlight 模组。', 'event'); advance(2);}
  assert.equal(hip.run({manual: true}).created, 0);
  const ids = experience(x);
  const result = hip.run({manual: true});
  assert.equal(result.created, 1);
  const [c] = hip.view().cognition;
  assert.equal(c.status, 'inferred'); assert.equal(c.kind, 'cognition'); assert.ok(c.evidence.length >= 3);
  assert.ok(ids.every(id => c.evidence.includes(id)));
  assert.ok(hip.explain(ids[0]).links.some(x => x.kind === 'supports'));
  assert.equal(hip.explain(c.id).evidence.length, c.evidence.length);
  assert.ok(!memory.records().some(x => x.id === c.id));
  assert.equal(hip.run({manual: true}).status, 'unchanged');
  const newer = hip.revise(c.id, {action: 'correct', text: '只是阶段性工作。', expectedVersion: c.version});
  assert.equal(newer.version, 2);
  assert.throws(() => hip.revise(c.id, {action: 'retire', expectedVersion: c.version}));
  hip.revise(c.id, {action: 'retire', expectedVersion: 2});
  assert.equal(hip.view().cognition.length, 0);
  add('我调试了 Moonlight 模组。', 'event'); hip.run({manual: true});
  assert.equal(hip.view().cognition.length, 0);
  assert.equal(hip.revise(c.id, {action: 'restore'}).text, '只是阶段性工作。');
  assert.equal(hip.explain(c.id).changes.length, 4);
  const count = memory.status().total;
  memory.retire(ids[0]);
  assert.equal(hip.explain(c.id).valid, false);
  assert.equal(hip.view().cognition.length, 0);
  assert.throws(() => hip.revise(c.id, {action: 'confirm'}));
  assert.equal(memory.status().total, count);
  assert.ok(memory.current(ids[1]));
});
test('one source under multiple dates, model summary and non-owner repeated stories cannot pass independent evidence', t => {
  const {hip, memory, advance, add, seed} = boot(t);
  for (const title of ['我修改了 Nectar 模组。', '我开发了 Nectar 模组。', '我更新了 Nectar 模组。']) {
    add(title, 'event', {}, {role: 'assistant'});
    add('我的朋友说'+title, 'event', {subject: 'third-party'});
    add(title, 'event', {}, {ts: null});
    advance(5);
  }
  seed(['我修改了', '我研究了', '我开发了'].map((t, i) => ({
    id: 'same-document', source: '原始记录-'+i, kind: 'event', text: t+' Lumen 模组。', observedAt: start+i*4*day
  })));
  seed(['我修改了', '我研究了', '我开发了'].map((t, i) => ({
    id: 'summary-'+i, evidence: 'summary', kind: 'event', text: t+' Bloom 模组。', observedAt: start+i*4*day
  })));
  for (const r of memory.status().candidates)memory.review(r.id, true);
  assert.equal(hip.run({manual: true}).created, 0);
  assert.deepEqual(hip.view().cognition, []);
});

test('temporary state expires while the independent durable preference remains; explicit later changes retain history', t => {
  const {hip, memory, add, submit, advance} = boot(t);
  const first = add('我喜欢咖啡。', 'preference'), other = add('我喜欢花茶。', 'preference');
  const temporary = add('我最近睡眠不好，暂时不喝咖啡。', 'state');
  assert.equal(temporary.kind, 'state');
  assert.ok(memory.current(first.id)); assert.ok(memory.current(other.id));
  assert.equal(hip.recall('最近睡眠不好暂时不喝咖啡', {rankedIds: [temporary.id]})[0]?.id, temporary.id);
  advance(7);
  assert.ok(!hip.recall('最近睡眠不好暂时不喝咖啡', {rankedIds: [temporary.id]}).some(x => x.id === temporary.id));
  assert.equal(hip.archive('睡眠不好')[0].status, 'expired');
  assert.ok(memory.current(first.id));
  assert.equal(submit('我昨天说错了。', [{action: 'conflict'}]).status, 'conflict');
  assert.ok(memory.current(first.id));
  assert.equal(submit('咖啡已经不是我平时喝的了。', [{action: 'retire', record: first.id}]).status, 'applied');
  assert.equal(memory.current(first.id), null);
  assert.equal(hip.archive('我喜欢咖啡')[0].status, 'superseded');
  assert.ok(!hip.recall('现在我喜欢咖啡吗', {rankedIds: [first.id]}).some(x => x.id === first.id));
  advance(1);
  assert.equal(add('我喜欢咖啡。', 'preference').status, 'applied');
  assert.equal(memory.records().filter(x => x.text === '我喜欢咖啡。').length, 1);
});

test('a temporary exception leaves the habit intact; a later sourced revision can promote it', t => {
  const {add, submit, memory, advance, writer, now} = boot(t);
  const coffee = add('我平时喝咖啡。', 'preference');
  advance(1);
  const exception = submit('只是今天，破例喝一杯茶。', [{
    ...claim('preference', '千夏今天喝了茶。'), action: 'revise', record: coffee.id, persistence: 'temporary',
  }]);
  assert.equal(exception.status, 'applied');
  const temporary = memory.records().find(row => row.kind === 'state');
  assert.ok(temporary);
  assert.ok(memory.current(coffee.id));
  advance(1);
  const preference = '千夏现在平时喝茶了。';
  const source = writer.prepare(make('请更正，现在我平时喝茶，咖啡已经不喝了。', 88, now())).source;
  const targets = [temporary.id, coffee.id];
  const revisions = targets.map((record, i) => ({
    ...claim(i ? 'preference' : 'state', preference), action: 'revise', record, persistence: 'lasting',
  }));
  const result = writer.decide(source, revisions, targets);
  assert.equal(result.status, 'applied');
  assert.equal(result.changed, true);
  const active = memory.records();
  assert.equal(active.length, 1);
  const [tea] = active;
  assert.equal(tea.kind, 'preference');
  assert.equal(tea.text, source.text);
  assert.deepEqual(tea.claim.evidenceIds, [source.lineId]);
  for (const id of targets)assert.equal(memory.history(id).record.successor, tea.id);
  advance(8);
  assert.ok(memory.current(tea.id));
  assert.equal(writer.retract('web', source.scope, source.nativeId), true);
  assert.equal(memory.current(tea.id), null);
  assert.equal(memory.current(coffee.id), null);
});


test('same-title revisions do not collapse different dates or durations', t => {
  const {add, submit, memory} = boot(t);
  const proposed = [
    {eventAt: '2026-01-10', persistence: 'lasting'},
    {eventAt: '2026-01-18', persistence: 'lasting'},
    {eventAt: '2026-01-10'},
  ];
  const originals = ['周末临时去看展', '下周去听演讲', '这周另一个既定计划'].map(text => add(text, 'commitment'));
  const text = '千夏和千星一起看展。';
  const result = submit('十日和十八日原先的安排都换成看展；十日另一个安排也改成看展。', proposed.map((attributes, i) => ({
    ...claim('commitment', text), action: 'revise', record: originals[i].id, ...attributes,
  })));
  assert.equal(result.status, 'applied');
  const successors = originals.map(({id}) => memory.history(id).record.successor);
  assert.equal(new Set(successors).size, proposed.length);
  for (const [i, id] of successors.entries()) {
    const {claim} = memory.current(id);
    assert.equal(claim.eventAt, proposed[i].eventAt);
    assert.equal(claim.persistence, proposed[i].persistence);
  }
});


test('one raw event can close a plan and add the verified completion; fault rolls back both', t => {
  const {add, submit, memory, db} = boot(t);
  const a = add('我想做藤架。', 'commitment');
  const b = submit('那道藤架不用了，我们改做花架。', [
    {...claim('commitment', '我决定做花架。'), action: 'revise', record: a.id}
  ]);
  assert.ok(memory.current(b.id)); assert.equal(memory.current(a.id), null);
  db.exec("CREATE TRIGGER fail_completion BEFORE INSERT ON qx_semantic_claims BEGIN SELECT RAISE(ABORT,'fail completion'); END");
  const output = [{action: 'retire', record: b.id}, claim('event', '我完成了花架。')];
  assert.throws(() => submit('好啦，花架做完了！', output), /fail completion/u);
  assert.ok(memory.current(b.id));
  assert.ok(!memory.records().some(row => row.kind === 'event'));
  db.exec('DROP TRIGGER fail_completion');
  const result = submit('花架确实已经做完。', output);
  assert.equal(result.status, 'applied');
  assert.equal(memory.current(b.id), null);
  const complete = memory.records().find(row => row.text === '花架确实已经做完。');
  assert.ok(complete?.claim.evidenceIds.length === 1);
});

test('not a fact until the model responds; only a specifically linked unresolved report pauses the prior claim', t => {
  const {add, submit, memory, writer, advance} = boot(t);
  const trip = add('我计划周末去莲溪公园。', 'commitment');
  const tea = add('我约定去海街喝茶。', 'commitment');
  advance(1);
  const pending = add('莲溪公园的事情，周末不一定去了。');
  assert.equal(pending.status, 'pending');
  assert.equal(writer.pendingTargets().has(trip.id), true);
  assert.equal(writer.pendingTargets().has(tea.id), false);
  const same = {channel: 'web', scope: session, nativeId: pending.source.nativeId};
  assert.equal(writer.pendingTargets(same).has(trip.id), false);
  assert.equal(writer.pendingTargets({...same, scope: 'web_'+'8'.repeat(32)}).has(trip.id), true);
  assert.equal(writer.pendingTargets({...same, channel: 'qq'}).has(trip.id), true);
  assert.ok(memory.current(trip.id));
  assert.equal(submit('不是很确定莲溪公园那一项还去不去。', [{action: 'conflict', record: trip.id}]).status, 'conflict');
  assert.equal(memory.current(trip.id), null);
  assert.ok(memory.current(tea.id));
  assert.equal(memory.history(trip.id).record.reason, '较新的相关原话含义未确定');
});

test('late source and stale fact versions cannot overwrite or confirm a newer record', t => {
  const {writer, add, memory, advance, submit} = boot(t);
  advance(3);
  const pref = add('我喜欢红茶。', 'preference');
  const older = writer.prepare(make('我不想喝红茶了。', 100, start));
  assert.equal(writer.decide(older.source, [{action: 'retire', record: pref.id}], [pref.id]).status, 'stale');
  const delayed = writer.prepare(make('红茶换成了绿茶。', 101, start+3*day));
  const prior = memory.history(pref.id).record;
  advance(1);
  const actual = submit('比起红茶，我现在喝乌龙。', [
    {...claim('preference', '我喜欢乌龙。'), action: 'revise', record: pref.id}
  ]);
  assert.ok(memory.current(actual.id));
  const wrong = writer.applySemantics(delayed.source, [prior], {operations: [{
    ...claim('preference', '我喜欢绿茶。'), action: 'revise', quote: '红茶换成了绿茶', target: 0
  }]});
  assert.equal(wrong.status, 'stale');
  assert.equal(writer.semanticStatus().pending, 2);
  assert.deepEqual(memory.records().map(x => x.text), ['比起红茶，我现在喝乌龙。']);
});

test('retrieval decays old lexical and ranked matches; a query does not change validity or evidence', t => {
  const {hip, add, advance, memory, now} = boot(t);
  const previous = add('我给温室的东侧添了木格。', 'event');
  const preference = add('我喜欢柠檬。', 'preference');
  advance(30);
  const current = add('我给温室的西侧换了木格。', 'event');
  const old = hip.explain(previous.id).record;
  assert.ok(old.score<hip.explain(current.id).record.score);
  const before = hip.view().stats;
  assert.ok(hip.recall('之前温室东侧木格', {rankedIds: [previous.id]}).some(row => row.id === previous.id));
  assert.deepEqual(hip.view().stats, before);
  assert.deepEqual(hip.recall('谢谢', {rankedIds: [previous.id]}), []);
  assert.deepEqual(hip.recall('不要检索以前的记忆。', {rankedIds: [previous.id]}), []);
  assert.equal(memory.history(preference.id).changes.length, 1);
  assert.equal(memory.current(preference.id).observedAt, now()-30*day);
  assert.equal(hip.configure({revision: 0, halfLives: {daily: 1}}).halfLives.daily, 1);
  assert.ok(hip.explain(previous.id).record.score<old.score);
  assert.throws(() => hip.configure({revision: 0, weeklyDays: 4}));
  assert.throws(() => hip.configure({revision: 1, halfLives: {engine: 0}}));
  assert.throws(() => hip.configure({revision: 1, dailyDays: -1}));
});
test('judgements are append-only, cannot turn into facts or survive source withdrawal, never save private reasoning', t => {
  const {hip, seed, memory} = boot(t);
  const b = seed([{kind: 'event', text: '我们一起看了白色铃铛。'}]), ref = memory.records()[0];
  const thought = {text: '我当时以为你可能在挑礼物。', evidence: [ref.id]};
  const initial = hip.reflect(thought);
  assert.equal(hip.reflect(thought).version, 1);
  assert.equal(initial.status, 'judgement');
  assert.throws(() => hip.reflect({...thought, reasoning: 'not allowed'}));
  assert.throws(() => hip.reflect({...thought, text: '隐藏推理：错误请求'}));
  assert.throws(() => hip.reflect({...thought, id: 'other', evidence: ['unknown']}));
  assert.throws(() => hip.reflect({...thought, text: '未经版本核对。', previousId: initial.id}));
  const next = hip.reflect({...thought, text: '后来我意识到这只是猜测。', previousId: initial.id, expectedVersion: 1});
  assert.equal(next.version, 2);
  assert.equal(hip.explain(next.id).changes[0].text, initial.text);
  assert.equal(hip.view().thoughts[0].text, next.text);
  assert.equal(memory.records().length, 1);
  assert.equal(hip.recall('你以为我在挑礼物吗？').some(x => x.id === next.id), false);
  memory.withdraw(b.batchId);
  assert.equal(hip.explain(next.id), null);
  assert.doesNotMatch(JSON.stringify(hip.view()), /礼物|白色铃铛|猜测/u);
  assert.throws(() => hip.revise(next.id, {action: 'confirm'}));
});

test('raw-source withdrawal removes a linked perception before maintenance even if indexed first', t => {
  const {memory, hip, writer, advance} = boot(t);
  const originals = ['我找来一盆 Jasmine 茉莉。', '我把 Jasmine 茉莉搬进窗台。', '我给 Jasmine 茉莉换了新盆。']
    .map((text, i) => {const row = make(text, i, start+i*4*day); if (i>0)advance(4); return row;});
  for (const row of originals)writer.approve(row, claim('event', row.text));
  hip.run();
  const first = memory.records().find(x => x.text === originals[0].text).id;
  writer.retract('web', originals[0].session, originals[0].id);
  assert.equal(memory.history(first), null);
  assert.ok(!hip.recall('Jasmine 茉莉', {rankedIds: [first]}).some(x => x.id === first));
  assert.ok(!hip.view().cognition.some(x => x.evidence.includes(first)));
});
test('independent agendas: no repeat diary/body storage, no manufactured completion, pause and clock boundaries', t => {
  const {hip, memory, now, advance, add} = boot(t);
  const world = createLifeEngine(':memory:', {now});
  try {
    const w = world.schedule({title: '只在 World 出现', dueAt: now()+60000});
    world.schedule({title: '本机策略', source: 'local-policy', dueAt: now()+60000});
    const diary = {day: '2026-01-01', status: 'saved', text: '日记文字不进事实'};
    const execute = (manual = false) => hip.run({manual, world: world.snapshot(), diary});
    const first = execute();
    assert.deepEqual(first.cycles, ['daily', 'weekly', 'monthly']);
    assert.equal(first.activities, 1); assert.equal(first.diaries, 1);
    assert.equal(execute().status, 'not-due');
    assert.equal(execute(true).status, 'unchanged');
    assert.equal(hip.view().runs.length, 1);
    advance(1); world.tick({reviewNow: true});
    const due = world.snapshot();
    const records = hip.view({world: due, diary});
    assert.ok(!records.activities.some(x => x.status === 'completed'));
    assert.doesNotMatch(JSON.stringify(records), /日记文字|本机策略|只在 World 出现/u);
    world.complete(w.id);
    assert.equal(hip.view({world: world.snapshot()}).activities[0].status, 'completed');
    assert.deepEqual(execute().cycles, ['daily']);
    assert.equal(memory.records().length, 0);
    assert.equal(hip.run({manual: true, world: {state: 'paused'}}).status, 'paused');
    assert.equal(hip.run({world: {state: 'quiet'}}).status, 'paused');
    hip.configure({revision: 0, enabled: false});
    assert.equal(add('我喜欢杏子。').status, 'pending');
    assert.equal(execute(true).status, 'disabled');
    hip.configure({revision: 1, enabled: true, dailyDays: 2, weeklyDays: 4, monthlyDays: 10});
    add('我喜欢杏子。', 'preference');
    advance(1); assert.equal(execute().status, 'not-due');
    advance(1); assert.deepEqual(execute().cycles, ['daily']);
    advance(1); assert.deepEqual(execute().cycles, ['weekly']);
    advance(6); assert.deepEqual(execute().cycles, ['monthly']);
  } finally {world.close();}
});
test('concurrent maintenance workers claim the same evidence once, stable after close/reopen', async t => {
  const x = boot(t);
  experience(x);
  const code = 'import {parentPort,workerData} from "node:worker_threads";'+
    'import {openArbiter} from "'+new URL('../arbiter.mjs', import.meta.url).href+'";'+
    'import {openHippocampus} from "'+new URL('../hippocampus.mjs', import.meta.url).href+'";'+
    'import {openContinuitySettings,QX_OWNER} from "'+new URL('../settings.mjs', import.meta.url).href+'";'+
    'const now=()=>workerData.at;const memory=openArbiter(workerData.root,QX_OWNER,{now});'+
    'const settings=openContinuitySettings(workerData.root);const h=openHippocampus(settings.db,QX_OWNER,{memory,now});'+
    'const result=h.run({manual:true});settings.close();memory.close();parentPort.postMessage(result);';
  const work = Array.from({length: 4}, async() => {
    const worker = new Worker(new URL('data:text/javascript,'+encodeURIComponent(code)), {workerData: {root: x.root, at: x.now()}});
    const output = once(worker, 'message'), exit = once(worker, 'exit');
    const [message] = await output; assert.equal((await exit)[0], 0); return message;
  });
  const results = await Promise.all(work);
  assert.equal(results.filter(x => x.status === 'ok').length, 1);
  assert.equal(x.hip.view().stats.versions, 1); assert.equal(x.hip.view().runs.length, 1);
  assert.equal(x.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.deepEqual(x.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('one approved pending batch, no fake user message, strict source slots and source recheck', async t => {
  const {hip, add, db, memory, writer, now, advance} = boot(t);
  const a = add('我喜欢闻栀子花。').source, b = add('我希望把西窗留给茶席。').source;
  let batch = [a, b], calls = 0;
  const budget = openCacheDashboard(db, QX_OWNER, {now}).budget({activity: 'memory', currency: 'CNY', maxCalls: 8, maxCost: .08, session});
  const provider = async req => {
    calls++;
    assert.ok(req.messages.every(m => m.role === 'system'));
    const {原话:sources} = JSON.parse(req.messages[1].content.split('\n').at(-1));
    return {finish_reason: 'stop', text: JSON.stringify({results: sources.map(({slot, text}) => ({slot, operations: [
      {...claim('preference', text), quote: text}
    ]}))}), usage: {prompt_tokens: 30, completion_tokens: 14, cost_currency: 'CNY', cost: .01}};
  };
  const opts = {budget, maxCost: .02, maxTokens: 220, authorize: true, provider,
    readSources: async old => (old ?? batch).filter(r => writer.openSource('web', session, r.nativeId, r.text))};
  assert.equal((await hip.plan({...opts, authorize: false})).status, 'disabled');
  assert.equal((await hip.plan({...opts, budget: {reserve: () => null, settle: () => false}})).status, 'budget');
  assert.equal(calls, 0); assert.equal(memory.records().length, 0);
  const results = await Promise.all([hip.plan(opts), hip.plan(opts)]);
  assert.equal(calls, 1);
  assert.ok(results.some(r => r.status === 'applied' && r.applied === 2));
  assert.ok(results.some(r => ['cached-or-limited', 'no-evidence'].includes(r.status)));
  assert.equal(memory.records().length, 2);
  assert.equal((await hip.plan(opts)).calls, 0);
  advance(1);
  const next = add('银色书签很好用我会常留着。').source; batch = [next];
  const invalid = await hip.plan({...opts, provider: async() => ({text: '{"results":[{"slot":129,"operations":[{"action":"noop"}]}]}'})});
  assert.equal(invalid.status, 'uncertain'); assert.equal(writer.semanticStatus().pending, 1);
  advance(1);
  const late = add('我把银书签换成青色的了。').source; batch = [next, late];
  const withheld = await hip.plan({...opts, provider: async req => {
    const reply = await provider(req);
    for (const src of batch)writer.retract('web', session, src.nativeId);
    return reply;
  }});
  assert.equal(withheld.status, 'pending');
  assert.equal(memory.records().length, 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM qx_cache_reservations WHERE settled=1').get().n, 4);
});

test('administrative fee uncertainty never applies a model proposal or retries it automatically', async t => {
  const {hip, add, memory, db, now} = boot(t);
  const source = add('我喜欢草莓。').source;
  const budget = openCacheDashboard(db, QX_OWNER, {now}).budget({activity: 'memory', currency: 'CNY', maxCalls: 1, maxCost: .08, session});
  let calls = 0;
  const opts = {budget, authorize: true, maxCost: .08, readSources: async() => [source], provider: async() => {
    calls++;
    return {text: JSON.stringify({results: [{slot: 0, operations: [{...claim('preference', source.text), quote: source.text}]}]})};
  }};
  db.exec("CREATE TRIGGER reserve_fault BEFORE INSERT ON qx_cache_reservations BEGIN SELECT RAISE(ABORT,'reserve failed'); END");
  await assert.rejects(hip.plan(opts), /reserve failed/u);
  assert.equal(calls, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM qx_hip_review').get().n, 0);
  db.exec("DROP TRIGGER reserve_fault; CREATE TRIGGER settle_fault BEFORE UPDATE ON qx_cache_reservations BEGIN SELECT RAISE(ABORT,'settle failed'); END");
  const result = await hip.plan(opts);
  assert.equal(result.status, 'uncertain'); assert.equal(result.stage, 'settlement');
  assert.equal(memory.records().length, 0);
  assert.equal(db.prepare('SELECT settled FROM qx_cache_reservations').get().settled, 0);
  assert.equal((await hip.plan(opts)).calls, 0); assert.equal(calls, 1);
});
test('semantic review gives thinking models real output room and records unusable replies', async t => {
  const { hip, add, db, now, advance } = boot(t);
  const budget = openCacheDashboard(db, QX_OWNER, { now }).budget({
    activity: 'memory',
    currency: 'CNY',
    maxCalls: 4,
    maxCost: 0.08,
    session,
  });
  const controller = new AbortController();
  let reply;
  let source;
  let calls = 0;
  const opts = {
    budget,
    authorize: true,
    maxCost: 0.02,
    signal: controller.signal,
    readSources: async () => [source],
    provider: async req => {
      calls++;
      assert.equal(req.max_tokens, 8192);
      assert.equal(req.signal, controller.signal);
      return Array.isArray(reply) ? reply.shift() : reply;
    },
  };
  const lastFailure = () => {
    const row = db.prepare('SELECT body FROM qx_hip_review ORDER BY at DESC LIMIT 1').get();
    return JSON.parse(row.body).failure;
  };

  source = add('我喜欢雨后青草的味道。').source;
  reply = { finish_reason: 'length', text: '', usage: { completion_tokens: 8192 } };
  assert.equal((await hip.plan(opts)).failure, 'output_budget_exhausted');
  assert.equal(lastFailure(), 'output_budget_exhausted');
  const diagnostic = hip.view().reviews[0];
  assert.equal(diagnostic.failure, 'output_budget_exhausted');
  assert.deepEqual(
    Object.keys(diagnostic).sort(),
    ['applied', 'at', 'calls', 'conflicts', 'failure', 'pending', 'stage', 'status'],
  );
  assert.doesNotMatch(JSON.stringify(hip.view()), /我喜欢雨后青草的味道/u);

  advance(1);
  source = add('今天下午去湖边走了走。').source;
  reply = { finish_reason: 'stop', text: '', usage: { completion_tokens: 97 } };
  assert.equal((await hip.plan(opts)).failure, 'empty_reply');
  assert.equal(lastFailure(), 'empty_reply');

  advance(1);
  source = add('我还是喜欢喝乌龙茶。').source;
  const badTarget = {
    results: [{
      slot: 0,
      operations: [{
        action: 'revise',
        target: 'slot0',
        quote: '我还是喜欢喝乌龙茶。',
        text: '喜欢喝乌龙茶',
        kind: 'preference',
        subject: 'owner',
        world: 'real',
        certainty: 'stated',
      }],
    }],
  };
  reply = {
    finish_reason: 'stop',
    text: JSON.stringify(badTarget),
    usage: { completion_tokens: 120 },
  };
  assert.equal((await hip.plan(opts)).failure, 'schema_rejected');
  assert.equal(lastFailure(), 'schema_rejected');
  assert.equal(calls, 5);
  assert.equal((await hip.plan(opts)).calls, 0);

  advance(1);
  source = add('我决定以后每天早晨喝一杯温水。').source;
  reply = [
    { finish_reason: 'stop', text: '', usage: { completion_tokens: 97 } },
    {
      finish_reason: 'stop',
      text: JSON.stringify({
        results: [{
          slot: 0,
          operations: [{ ...claim('preference', source.text), quote: source.text }],
        }],
      }),
      usage: { completion_tokens: 120 },
    },
  ];
  const recovered = await hip.plan(opts);
  assert.equal(recovered.status, 'applied');
  assert.equal(recovered.calls, 2);
  assert.equal(hip.view().reviews[0].status, 'applied');
  assert.equal(hip.view().reviews[0].failure, undefined);
  assert.equal(calls, 7);
});
test('an unconfirmed charge never resends its sources and does not hold up later unrelated experiences', async t => {
  const {hip, add, memory, db, now, advance} = boot(t);
  const lost = add('我本来想去冬青林看看。').source;
  const backlog = [lost];
  const budget = openCacheDashboard(db, QX_OWNER, {now}).budget({activity: 'memory', currency: 'CNY', maxCalls: 1, maxCost: .08, session});
  let calls = 0;
  const opts = {budget, authorize: true, maxCost: .08, readSources: async(recheck, excluded = []) => recheck ??
    backlog.filter(r => !excluded.includes(r.id)), provider: async req => {
    calls++;
    if (calls === 1)throw Error('unknown transport after submit');
    const {原话:sources} = JSON.parse(req.messages[1].content.split('\n').at(-1));
    assert.ok(!sources.some(r => r.text === lost.text));
    return {text: JSON.stringify({results: sources.map(({slot, text}) => ({slot, operations: [
      {...claim('event', text), quote: text}
    ]}))})};
  }};
  assert.equal((await hip.plan(opts)).status, 'uncertain');
  advance(1);
  assert.equal((await hip.plan(opts)).calls, 0);
  assert.equal(calls, 1);
  backlog.push(add('我在书房新贴了两片窗花。').source);
  assert.equal((await hip.plan(opts)).status, 'applied');
  assert.equal(calls, 2);
  assert.deepEqual(memory.records().map(r => r.text), ['我在书房新贴了两片窗花。']);
});

test('later dispute of one source does not create a new truth or erase independent memories', t => {
  const {hip, advance, add, submit, memory, writer} = boot(t);
  const first = add('我其实很喜欢花茶。', 'preference');
  advance(2);
  const mint = add('我喜欢培育绿色薄荷。', 'preference');
  const statement = make('花茶的事昨天是不是说错了？', 89, start+2*day);
  writer.approve(statement, {action: 'conflict', record: first.id});
  assert.equal(memory.current(first.id), null);
  assert.ok(memory.current(mint.id));
  assert.equal(memory.history(first.id).record.conflict, true);
  assert.ok(!hip.recall('我喜欢花茶吗？').some(row => row.id === first.id));
  writer.retract('web', statement.session, statement.id);
  assert.ok(memory.current(first.id));
  assert.ok(hip.recall('我喜欢花茶吗？').some(row => row.id === first.id));
});

test('an authentic fragment cannot turn a generated scene into a remembered event', t => {
  const { writer, memory, hip } = boot(t);
  const raw = '我以为钥匙落屋里了，找了半天，其实一直握着。';
  const source = writer.prepare(make(raw, 301)).source;
  const proposal = { ...claim('event', '千夏翻包找钥匙。'), quote: '找了半天' };
  assert.equal(writer.decide(source, [proposal]).status, 'applied');
  const [saved] = memory.records();
  assert.equal(saved.text, raw);
  assert.equal(saved.claim.verbatim, true);
  assert.equal(hip.recall('钥匙', { explicitTopic: true })[0].text, raw);
  assert.equal(writer.retract('web', source.scope, source.nativeId), true);
  assert.deepEqual(hip.recall('钥匙', { explicitTopic: true }), []);
});

for (const kind of ['preference', 'state', 'commitment']) {
  test(kind + ' preserves negation even with a misleading partial quote', t => {
    const { writer, memory } = boot(t);
    const raw = '我不喜欢香菜。';
    const source = writer.prepare(make(raw, 302)).source;
    const proposal = { ...claim(kind, '千夏喜欢香菜。'), quote: '喜欢香菜' };
    assert.equal(writer.decide(source, [proposal]).status, 'applied');
    assert.equal(memory.records()[0].text, raw);
  });
}

test('each quoted fact keeps the conditions in its sentence', t => {
  const { submit, memory } = boot(t);
  const parts = ['我不喜欢香菜。', '只有周末我才喝咖啡。'];
  const ops = ['喜欢香菜', '喝咖啡'].map(quote => ({ ...claim('preference', quote), quote }));
  assert.equal(submit(parts.join(''), ops).status, 'applied');
  assert.deepEqual(memory.records().map(r => r.text).sort(), parts.sort());
});

test('two independent experiences use their own excerpts', t => {
  const { submit, memory } = boot(t);
  const excerpts = ['我昨天修了车。', '我今天去了海边。'];
  const ops = excerpts.map(quote => ({ ...claim('history', '千夏在海边修车。'), quote }));
  assert.equal(submit(excerpts.join(''), ops).status, 'applied');
  assert.deepEqual(memory.records().map(row => row.text).sort(), excerpts.sort());
});

test('a revised event can be found by its former topic without returning the retired version', t => {
  const { writer, hip, add, advance } = boot(t);
  const first = add('上周去看了电影，散场手机没电。', 'event');
  advance(1);
  const correction = writer.prepare(make('其实跟阿岑一起去的。', 421, start + day)).source;
  const revision = { kind: 'event', subject: 'owner', world: 'real', certainty: 'stated', action: 'revise', record: first.id };
  assert.equal(writer.decide(correction, [revision], [first.id]).status, 'applied');
  const search = () => hip.recall('上次看电影和谁去的', { explicitTopic: true }).map(row => row.text);
  assert.deepEqual(search(), [correction.text]);
  assert.equal(writer.retract('web', session, 'event-0'), true);
  assert.deepEqual(search(), []);
});
