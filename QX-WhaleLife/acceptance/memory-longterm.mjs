#!/usr/bin/env node
// Real ledger/composition regressions for long-term validity, causal versions,
// time meaning, bounded re-tokenization and read-only inheritance triage.
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openArbiter, bindOwnerLedger, admitOwnerTurn} from '../continuity/arbiter.mjs';
import {openContinuitySettings, QX_OWNER} from '../continuity/settings.mjs';
import {openHippocampus} from '../continuity/hippocampus.mjs';
import {preflightInheritance} from '../continuity/inheritance.mjs';
import {rankTargets} from '../migration/recall.mjs';

const DAY = 86_400_000, START = Date.parse('2026-03-01T09:00:00+08:00');
const root = mkdtempSync(join(tmpdir(), 'qx-longterm-')), SESSION = 'web_0123456789abcdef0123456789abcdef';
let clock = START, seq = 0;
const memory = openArbiter(root, QX_OWNER, {now: () => clock}), settings = openContinuitySettings(root);
const hip = openHippocampus(settings.db, QX_OWNER, {memory, now: () => clock}), ledger = bindOwnerLedger(memory, QX_OWNER);
const obs = {persistence: [], versions: {}, time: {}, decay: [], inheritance: null, performance: {}};
function send(text, {at = clock, operations} = {}) {
  clock = at; const n = ++seq;
  const row = {id: 'long-'+n, session: SESSION, peer: SESSION, account: 'local', channel: 'web', type: 'message', role: 'user', persona_id: 'qx',
    external_message_id: 'web_longterm'+String(n).padStart(4, '0'), origin: {channel: 'web', plugin: 'core', platform: '控制台', action: '接收消息'}, text, ts: at};
  const original = admitOwnerTurn(row, QX_OWNER, at); assert.ok(original);
  assert.equal(ledger.stage(original), 'pending');
  const source = ledger.openSource(original.channel, original.scope, original.nativeId, original.text); assert.ok(source);
  const targets = ledger.semanticTargets(source.text, [], false);
  const before = new Set(memory.records({history: true, includeCandidates: true}).map(x => x.id));
  const ops = typeof operations === 'function' ? operations(targets, source) : operations ?? [{action: 'create', kind: 'history', text, subject: 'owner', world: 'real', certainty: 'stated'}];
  for (const op of ops)if (op.action !== 'noop' && op.action !== 'conflict' && !op.quote)op.quote = text;
  const result = ledger.applySemantics(source, targets, {operations: ops});
  const rows = memory.records({history: true, includeCandidates: true}).filter(x => !before.has(x.id));
  return {row, source, targets, result, added: rows};
}
const create = (kind, text, extra = {}) => ({action: 'create', kind, text, subject: 'owner', world: 'real', certainty: 'stated', ...extra});
const target = (targets, id) => ({action: 'retire', target: targets.findIndex(x => x.id === id)});
try {
  // 1. Persistence is explicit semantic output; old state kind no longer
  // forces a durable trait into a seven-day expiry.
  const allergy = send('我对芒果过敏，从来都不能吃芒果。', {operations: () => [create('state', '千夏对芒果过敏。', {persistence: 'lasting'})]});
  assert.equal(allergy.result.status, 'applied'); let row = allergy.added[0];
  assert.equal(row.kind, 'preference'); assert.equal(row.expiresAt, null); assert.equal(memory.current(row.id).id, row.id);
  obs.persistence.push({case: 'lasting state normalized to preference', kind: row.kind, expiresAt: row.expiresAt});

  const tea = send('我平时最喜欢喝桂花乌龙茶。', {operations: () => [create('preference', '千夏平时最喜欢喝桂花乌龙茶。')]});
  const teaRow = tea.added[0];
  const stomach = send('这周胃不舒服，暂时不能喝桂花乌龙茶，先换成苏打水。', {at: clock+DAY, operations: targets => [
    create('state', '这周胃不舒服，暂时不能喝桂花乌龙茶。', {persistence: 'temporary'}),
    target(targets, teaRow.id),
  ]});
  assert.equal(stomach.result.status, 'applied'); assert.equal(stomach.added.length, 1);
  row = stomach.added[0]; assert.equal(row.kind, 'state'); assert.equal(row.expiresAt, stomach.source.at+7*DAY);
  assert.equal(memory.current(teaRow.id).id, teaRow.id, 'temporary state bundled with retire must not retire the durable preference');
  obs.persistence.push({case: 'temporary exception + retire guard', state: row.id, expiresAt: row.expiresAt, durableKept: teaRow.id});
  clock = row.expiresAt;
  assert.equal(memory.current(row.id), null); assert.equal(memory.history(row.id).record.status, 'expired');
  assert.equal(memory.current(teaRow.id).id, teaRow.id);

  const tempPref = send('今天试喝了一次冰麦茶，只是这两天想换换口味。', {at: clock+DAY, operations: () => [
    create('preference', '这两天千夏想喝冰麦茶。', {persistence: 'temporary'})]});
  row = tempPref.added[0]; assert.equal(row.kind, 'state'); assert.equal(row.expiresAt, tempPref.source.at+7*DAY);
  assert.equal(memory.current(teaRow.id).id, teaRow.id);

  const uncertain = send('可能最近更喜欢清茶，不过我也说不确定。', {at: clock+DAY, operations: () => [
    create('preference', '千夏可能最近更喜欢清茶。', {persistence: 'uncertain'})]});
  row = uncertain.added[0]; assert.equal(row.status, 'candidate'); assert.equal(row.expiresAt, null); assert.equal(memory.current(row.id), null);
  assert.equal(memory.history(row.id).record.claim.persistence, 'uncertain');
  obs.persistence.push({case: 'uncertain remains candidate without expiry', id: row.id, status: row.status, expiresAt: row.expiresAt});

  // 2. Explicit persistence change can replace the durable preference.
  clock += DAY;
  const teaChanged = send('后来我换了口味，现在长期最喜欢陈皮白茶，不再把桂花乌龙当最爱。', {at: clock, operations: targets => [
    create('preference', '千夏现在最喜欢陈皮白茶。', {persistence: 'lasting'}), target(targets, teaRow.id),
  ]});
  const newTea = teaChanged.added[0];
  assert.equal(memory.current(teaRow.id), null); assert.equal(memory.history(teaRow.id).record.successor, newTea.id);
  assert.ok(memory.history(newTea.id).predecessors.includes(teaRow.id));
  assert.equal(memory.time(teaRow.id).validTo, teaChanged.source.at);
  assert.equal(memory.current(newTea.id).id, newTea.id);

  // 3. The ordinary chat create+retire pair now carries a causal edge only
  // when exactly one new current fact of the same kind/subject/world exists.
  clock += DAY;
  const walk = send('我现在每天傍晚改去绿道散步，不再把旧书市当作散步习惯。', {operations: targets => {
    const prior = targets.find(x => x.id === newTea.id); assert.ok(prior);
    return [create('preference', '千夏现在每天傍晚喜欢去绿道散步。'), target(targets, newTea.id)];
  }});
  const walkRow = walk.added.find(x => x.text.includes('绿道散步')); assert.ok(walkRow);
  assert.equal(memory.history(newTea.id).record.successor, walkRow.id);
  // cancel has no replacement and keeps a null successor
  clock += DAY;
  const plan = send('这周日我们说好一起去湿地看白鹭。', {operations: () => [create('commitment', '这周日和千夏约好去湿地看白鹭。', {persistence: 'lasting'})]});
  const planRow = plan.added[0]; clock += DAY;
  const cancel = send('算了，那个不去了，周日活动取消。', {recent: ['这周日我们说好一起去湿地看白鹭。'], operations: () => [{action: 'cancel', target: ledger.semanticTargets('算了，那个不去了。', ['这周日我们说好一起去湿地看白鹭。'], false).findIndex(x => x.id === planRow.id)}]});
  assert.equal(cancel.result.status, 'applied');
  const planHistory = memory.history(planRow.id); assert.equal(planHistory.record.status, 'superseded'); assert.equal(planHistory.record.successor, null);
  // A replacement whose source is later withdrawn can be explicitly restored
  // to the earlier truth, never silently resurrected by the clock/read path.
  const oldWater = send('我平时最喜欢喝温开水。', {at: clock += DAY, operations: () => [create('preference', '千夏平时最喜欢喝温开水。')]});
  const oldWaterRow = oldWater.added[0]; clock += DAY;
  const changeWater = send('后来我日常最喜欢的饮品改成无糖豆浆了。', {at: clock, operations: targets => [
    create('preference', '千夏日常最喜欢喝无糖豆浆。'), target(targets, oldWaterRow.id)]});
  const soy = changeWater.added[0]; assert.equal(memory.history(oldWaterRow.id).record.successor, soy.id);
  assert.equal(memory.current(oldWaterRow.id), null, 'historical version must not reappear as current before withdrawal');
  assert.equal(ledger.retract('web', SESSION, changeWater.row.id), true);
  assert.equal(memory.current(soy.id), null);
  assert.equal(memory.current(oldWaterRow.id), null, 'withdrawing successor does not silently auto-restore old fact');
  memory.restore(oldWaterRow.id, {reason: '合成验收：撤回新来源后由本人明确恢复旧偏好'});
  assert.equal(memory.current(oldWaterRow.id).id, oldWaterRow.id);
  obs.versions = {causalRetire: {old: teaRow.id, new: newTea.id, cancelSuccessor: planHistory.record.successor},
    withdrawSuccessor: {withdrawn: soy.id, oldBefore: null, restoredAfter: memory.current(oldWaterRow.id).id}};

  // 4. Clock and occurrence dates stay separate.
  clock += 2*DAY;
  const remembered = send('上个月三号我和千夏第一次去湿地看到一群白鹭。', {at: clock, operations: () => [
    create('history', '2026年11月3日，千夏和千星第一次去湿地看白鹭。', {subject: 'joint', eventAt: '2026-11-03'})]});
  const eventRow = remembered.added[0], t0 = memory.time(eventRow.id);
  assert.equal(t0.sentAt, remembered.source.at); assert.equal(t0.eventAt, '2026-11-03'); assert.equal(t0.eventPrecision, 'day');
  assert.equal(t0.recordedAt, eventRow.createdAt); assert.equal(t0.validFrom, remembered.source.at); assert.equal(t0.importedAt, null);
  assert.notEqual(t0.eventAt, new Date(t0.recordedAt).toISOString().slice(0, 10));
  // Queries and hippocampus recall are reads, not new confirmations.
  for (let i = 0; i<4; i++)hip.recall('还记得去湿地看白鹭吗？', {limit: 5});
  const t1 = memory.time(eventRow.id); assert.equal(t1.lastMentionedAt, t0.lastMentionedAt); assert.equal(t1.lastConfirmedAt, t0.lastConfirmedAt);
  clock += DAY;
  const vague = send('我很久以前好像去过一个有风的地方，具体哪天说不清了。', {operations: () => [
    create('history', '千星和千夏很久前去过一个有风的地方，日期不详。', {subject: 'joint'})]});
  const tv = memory.time(vague.added[0].id); assert.equal(tv.eventAt, null); assert.equal(tv.eventPrecision, 'unknown');
  obs.time = {remembered: t0, afterQueries: {lastMentionedAt: t1.lastMentionedAt, lastConfirmedAt: t1.lastConfirmedAt}, unknownDate: tv};

  // Imported old observation is validity/occurrence data, not import day.
  const oldDate = new Date(clock-200*DAY).toISOString().slice(0, 10);
  const files = [{name: 'longterm-fixture.jsonl', text: JSON.stringify({id: 'old-import-time', kind: 'history', text: '我在旧年冬天第一次搬进小屋。', source: '合成旧档', status: 'current', observed_at: oldDate, evidence: 'recorded'})+'\n'}];
  const preview = memory.preview(files); assert.equal(preview.items[0].status, 'current'); const receipt = memory.import(files, preview.digest); assert.equal(receipt.inserted, 1);
  const imported = memory.records({history: true}).find(x => x.externalId === 'old-import-time'); assert.ok(imported);
  const it = memory.time(imported.id); assert.equal(it.validFrom, Date.parse(oldDate+'T00:00:00+08:00')); assert.equal(it.importedAt, imported.createdAt);
  assert.ok(it.importedAt-it.validFrom >= 199*DAY); assert.equal(it.eventAt, null);
  obs.time.imported = it;

  // 5. Time decay simulation for durable shared memories vs derived chatter.
  // The joint event above is explicit and old; after a year it remains
  // findable when asked, without changing its confidence or making it current
  // again. Repeating a query must not increase any heat/confirm signal.
  const start = clock, eventId = eventRow.id;
  for (const days of [7, 30, 90, 180, 365]) {
    clock = start+days*DAY;
    const found = hip.recall('还记得我们第一次去湿地看到白鹭吗？', {limit: 8});
    const presence = found.some(x => x.id === eventId), record = found.find(x => x.id === eventId);
    obs.decay.push({days, found: presence, why: record?.recall?.why ?? null, status: record?.status ?? null, time: memory.time(eventId)});
    assert.ok(presence, 'durable shared event should remain findable at day '+days);
    assert.equal(record.status, 'current'); assert.equal(memory.time(eventId).lastConfirmedAt, t0.lastConfirmedAt);
  }
  // A growing engineering ledger does not displace the old life memory by
  // merely being frequent/large; lexical recall is explicit, not time-only.
  const noise = []; for (let i = 0; i<300; i++)noise.push({id: 'noise-'+i, kind: 'history', text: `第${i}次修复工程插件构建测试的临时日志`, createdAt: clock+i, observedAt: clock+i});
  assert.ok(rankTargets([...memory.records(), ...noise], '还记得我们第一次去湿地看到白鹭吗？', [], {limit: 10}).some(x => x.id === eventId));

  // 6. Token memo behavior is bounded and validates text before reuse.
  const sample = {id: 'memo-case', kind: 'preference', text: '我喜欢喝桂花乌龙茶。'};
  const first = rankTargets([sample], '桂花乌龙茶', [], {limit: 1}); assert.equal(first[0].id, sample.id);
  sample.text = '我喜欢喝手冲咖啡。'; assert.equal(rankTargets([sample], '桂花乌龙茶', [], {limit: 1}).length, 0);
  const originalNow = clock;
  for (let i = 0; i<40000; i++)rankTargets([{id: 'ephemeral-'+i, text: '合成词项'+i}], '词项'+(i%7), [], {limit: 1});
  // Bounded memo must not turn into a second persistent corpus (or hold 40k
  // temporary rows). This is an indirect check because the memo is private.
  assert.ok(process.memoryUsage().heapUsed<512*1024*1024);
  obs.performance = {tokenMemoBoundChecked: true, records: memory.records({history: true}).length};

  // 7. Dry-run inheritance: structured suggestions, no writes, duplicates
  // within/across sources, preserved raw archive and language exclusion.
  const beforeBytes = statSync(join(root, 'qx-memory.sqlite')).size, beforeRecords = memory.records({history: true, includeCandidates: true}).length;
  const inheritanceFiles = [
    {name: '01-我是谁.md', text: '# 我是谁\n我是千星，千夏的桌面伙伴。\n- 类型：identity\n  内容：我是千星，住在千夏的小屋。\n- 类型：preference\n  内容：千星对芒果过敏。\n'},
    {name: '02-我和千夏.md', text: '# 关系\n- 类型：relationship\n  内容：千星和千夏是彼此重要的长期伙伴。\n'},
    {name: '05-我希望长期记得的事情.jsonl', text: [
      {id: 'keep-allergy', type: 'preference', text: '千星对芒果过敏。', observed_at: '2026-01-02', source: '人格交接', evidence: 'owner-statement'},
      {id: 'stage-drink', type: 'stage_preference', text: '这周暂时喝苏打水。', observed_at: '2026-01-03', source: '人格交接'},
      {id: 'old-promise', type: 'old_commitment', text: '以前约好周日去划船。', source: '人格交接'},
      {id: 'open-task', type: 'unfinished', text: '想继续整理小屋的照片。', source: '人格交接'},
      {id: 'wish-one', type: 'wish', text: '以后想和千夏去看海。', source: '人格交接'},
      {id: 'dream-one', type: 'dream', text: '我梦见自己变成一只鸟。', source: '人格交接'},
      {id: 'language-one', type: 'language', text: '千星常用自然的短句回应。', source: '人格交接'},
      {id: 'asset-one', type: 'asset', text: '小屋相册目录共一百张照片。', source: '人格交接'},
      {id: 'inference-one', type: 'inference', text: '也许千星更喜欢安静的地方。', source: '人格交接'},
      {id: 'no-source', type: 'preference', text: '我可能喜欢甜食。'},
    ].map(x => JSON.stringify(x)).join('\n')+'\n'},
    {name: '07-我平时是怎么和千夏说话的.md', text: '# 交流示例\n- 类型：language\n  内容：别急，我陪你慢慢想。\n这是普通说明段落，不应整段写入事实。\n'},
    {name: '09-醒来时先看看这个.md', text: '# 醒来\n先看看时间和最近发生了什么。\n'},
    {name: 'bad.jsonl', text: '{坏的 json\n'},
    {name: '06-曾经的我与已经变化的事情.md', text: '# 已经变化的事\n- 类型：history；id：historical-drink；发生时间：2026-01-04；来源：合成交接；内容：以前我每天只喝冰咖啡，后来已经不喝了。\n'},
  ];
  const pre = preflightInheritance(inheritanceFiles, {existing: memory.records({history: true, includeCandidates: true})});
  assert.equal(pre.dryRun, true); assert.equal(pre.writes, 0);
  const byId = id => pre.items.find(x => x.externalId === id || x.migration?.id === id);
  assert.equal(byId('keep-allergy').category, 'preference'); assert.equal(byId('keep-allergy').migration.kind, 'preference');
  assert.equal(byId('keep-allergy').migration.canonical, false);
  assert.equal(byId('historical-drink').action, 'archive'); assert.equal(byId('historical-drink').migration.status, 'superseded');
  assert.equal(byId('stage-drink').migration.status, 'candidate');
  assert.equal(byId('old-promise').action, 'archive');
  assert.equal(byId('open-task').migration.kind, 'commitment'); assert.equal(byId('open-task').migration.status, 'candidate');
  assert.equal(byId('wish-one').migration, null, 'wish is not a commitment');
  assert.equal(byId('dream-one').world, 'dream');
  assert.equal(byId('language-one').action, 'exclude_from_facts'); assert.equal(byId('language-one').migration, null);
  assert.equal(byId('asset-one').migration, null); assert.equal(byId('asset-one').action, 'reference_only');
  assert.equal(byId('inference-one').migration, null);
  assert.ok(byId('no-source').missingSource); assert.equal(byId('no-source').migration.status, 'candidate');
  assert.ok(pre.possibleDuplicates.length >= 1, 'same assertion in markdown and JSONL is one evidence');
  assert.ok(pre.unsupported.length >= 1);
  const dupFile = {...inheritanceFiles[2], text: inheritanceFiles[2].text+JSON.stringify({id: 'allergy-copy', type: 'preference', text: '千星对芒果过敏。', observed_at: '2026-02-02', source: '另一份日记'})+'\n'};
  const dupPre = preflightInheritance([dupFile], {existing: []}); assert.ok(dupPre.possibleDuplicates.some(x => x.text === '千星对芒果过敏。'));
  assert.equal(statSync(join(root, 'qx-memory.sqlite')).size, beforeBytes, 'pretty dry-run does not write the database');
  assert.equal(memory.records({history: true, includeCandidates: true}).length, beforeRecords);
  obs.inheritance = {summary: pre.summary, counts: pre.counts, categories: pre.categories, duplicateCount: pre.possibleDuplicates.length};
  console.log(JSON.stringify({status: 'passed', observations: obs}, null, 2));
} finally {try {memory.close(); settings.close();} finally {rmSync(root, {recursive: true, force: true, maxRetries: 8, retryDelay: 120});}}
