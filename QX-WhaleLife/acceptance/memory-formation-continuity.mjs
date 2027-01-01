#!/usr/bin/env node
// Offline regression for candidate visibility, deterministic operations and
// versioned recall. No model/JEV/network call: the test supplies each decision
// after seeing only the candidate slots that the real product offered.
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openArbiter, bindOwnerLedger, admitOwnerTurn} from '../continuity/arbiter.mjs';
import {openContinuitySettings, QX_OWNER} from '../continuity/settings.mjs';
import {openHippocampus} from '../continuity/hippocampus.mjs';
import {recallValue} from '../memory/cloud.mjs';
import {meaningFrame} from '../continuity/semantic-memory.mjs';

const DAY = 86_400_000, start = Date.parse('2026-02-01T09:00:00+08:00');
const root = mkdtempSync(join(tmpdir(), 'qx-memory-continuity-'));
let clock = start, seq = 0;
const memory = openArbiter(root, QX_OWNER, {now: () => clock});
const settings = openContinuitySettings(root);
const hip = openHippocampus(settings.db, QX_OWNER, {memory, now: () => clock});
const ledger = bindOwnerLedger(memory, QX_OWNER);
const diagnostics = [], observations = {};
function send(text, {at = clock, recent = [], sharing = false, decide} = {}) {
  clock = at; seq++;
  const session = 'web_'+String(seq).padStart(32, '0').replace(/[^a-f0-9]/g, 'a');
  const row = {id: 'case-'+seq, session, peer: session, account: 'local', channel: 'web',
    type: 'message', role: 'user', persona_id: 'qx', external_message_id: 'web_case-'+String(seq).padStart(4, '0'),
    origin: {channel: 'web', plugin: 'core', platform: '控制台', action: '接收消息'}, text, ts: at};
  const original = admitOwnerTurn(row, QX_OWNER, at); assert.ok(original, 'fixture must be an admitted owner turn');
  assert.equal(ledger.stage(original), 'pending');
  const source = ledger.openSource(original.channel, original.scope, original.nativeId, original.text); assert.ok(source);
  const before = memory.records({history: true, includeCandidates: true});
  const targets = ledger.semanticTargets(source.text, recent, sharing);
  const args = decide ? decide(text, targets) : {operations: [{action: 'noop'}]};
  for (const op of args.operations)if (op.action !== 'noop' && op.action !== 'conflict' && !op.quote)op.quote = text;
  const result = ledger.applySemantics(source, targets, args);
  const after = memory.records({history: true, includeCandidates: true});
  const added = after.filter(row => !before.some(old => old.id === row.id));
  const changed = before.filter(old => {const now = memory.history(old.id)?.record; return now && ['current', 'superseded', 'expired'].indexOf(now.status) !== ['current', 'superseded', 'expired'].indexOf(old.status)})
    .map(old => ({id: old.id, before: old.status, after: memory.history(old.id).record.status}));
  const ops = args.operations.map(({action, target, kind, subject, world}) => ({action, kind, subject, world,
    ...(target === undefined ? {} : {target: targets[target]?.id, targetText: targets[target]?.text})}));
  const entry = {seq, at, text, admitted: true, targetCount: targets.length, targetIds: targets.map(row => row.id),
    targetTexts: targets.map(row => row.text), operations: ops, status: result.status, changed: result.changed,
    addedIds: added.map(row => row.id), oldStatusChanges: changed};
  diagnostics.push(entry);
  if (process.env.QX_TRACE)console.error(seq, result, JSON.stringify(args.operations), added.map(row => [row.id, row.status, row.kind]));
  return {...entry, source, targets, result, added};
}
const create = (kind, text, {subject = 'owner', world = 'real', certainty = 'stated'} = {}) => `[create]${kind}[${subject}][${world}][${certainty}]`;
const operation = (target, action, text, extra = {}) => ({action, target, quote: text, ...extra});
const createOp = (text, kind = 'preference', extra = {}) => ({action: 'create', text, quote: text, kind, subject: 'owner', world: 'real', certainty: 'stated', ...extra});
const currentCount = () => memory.records({history: true}).filter(row => row.status === 'current').length;

try {
  // 1. Original failure shape: more than ten live facts, six newer changed
  // preferences, then an older same-topic fact. The old ranker chose newest
  // preferences (including unrelated allergy/book-fair truths) and dropped it.
  const oldPerfume = send('我以前很喜欢用柑橘香水，出门前总喷两下。', {decide: text => ({operations: [createOp(text)]})});
  const oldBeer = send('我以前很喜欢喝冰镇啤酒，看球时必开一罐。', {decide: text => ({operations: [createOp(text)]})});
  for (const text of ['我以前很喜欢喝手冲咖啡，每天早上都要来一杯。', '我以前很喜欢吃奶油蛋糕，下午茶总要吃一块。', '我以前很喜欢晨跑，每天六点绕公园跑三公里。', '我以前很喜欢听重金属摇滚，通勤时总戴着耳机。', '我以前很喜欢看悬疑小说，睡前总要读几章。', '我以前很喜欢玩竞技射击游戏，周末一打就是一下午。'])
    send(text, {at: clock += DAY, decide: text => ({operations: [createOp(text)]})});
  for (const [fresh, old] of [
    ['后来因为睡眠出了问题，我戒掉了咖啡，现在主要喝桂花乌龙茶。', '手冲咖啡'],
    ['后来体检查出血糖偏高，我少吃甜食了，现在下午茶主要吃原味坚果。', '奶油蛋糕'],
    ['后来膝盖不舒服，我停了晨跑，现在改游泳了。', '晨跑'],
    ['后来耳朵容易疲劳，我很少听摇滚了，现在主要听古琴曲。', '重金属摇滚'],
    ['后来夜里容易紧张失眠，我不太看悬疑了，现在主要读游记。', '悬疑小说'],
    ['后来觉得太耗精力，我很少玩射击游戏了，现在主要下围棋。', '射击游戏'],
  ])send(fresh, {at: clock += DAY, decide: (text, targets) => {
    const oldRow = targets.find(row => row.kind === 'preference' && row.text.includes(old)); assert.ok(oldRow, 'new rank must expose '+old+' in '+JSON.stringify(targets.map(row => row.text)));
    return {operations: [createOp(text), operation(targets.indexOf(oldRow), 'retire', text)]};
  }});
  send('我平时最喜欢喝的是陈皮白茶，几乎不碰咖啡。', {at: clock += DAY, decide: text => ({operations: [createOp(text)]})});
  send('我对芒果过敏，从来不吃芒果。', {at: clock += DAY, decide: text => ({operations: [createOp(text)]})});
  send('我周末最常去的是城西旧书市，不是篮球场。', {at: clock += DAY, decide: text => ({operations: [createOp(text)]})});
  send('我打算下个月去学滑雪。', {at: clock += DAY, decide: text => ({operations: [createOp(text, 'commitment')]})});
  const perfumeChange = send('后来皮肤对香精敏感，我不用香水了，现在只用无香润肤乳。', {at: clock += DAY, recent: ['昨晚皮肤有点痒。', '今天换了新的护肤品。'], decide: (text, targets) => {
    const oldRow = targets.find(row => row.kind === 'preference' && row.text.includes('香水')); assert.ok(oldRow, 'old perfume must remain visible with recent chatter');
    return {operations: [createOp(text), operation(targets.indexOf(oldRow), 'retire', text)]};
  }});
  const beerChange = send('后来尿酸偏高，我戒了啤酒，现在主要喝无糖苏打水。', {at: clock += DAY, decide: (text, targets) => {
    const oldRow = targets.find(row => row.kind === 'preference' && row.text.includes('啤酒')); assert.ok(oldRow, 'old beer must remain visible');
    return {operations: [createOp(text), operation(targets.indexOf(oldRow), 'retire', text)]};
  }});
  assert.equal(perfumeChange.result.status, 'applied'); assert.equal(beerChange.result.status, 'applied');
  assert.equal(memory.current(oldPerfume.added[0].id), null); assert.equal(memory.current(oldBeer.added[0].id), null);
  assert.ok(memory.current(perfumeChange.added[0].id)); assert.ok(memory.current(beerChange.added[0].id));
  // Version provenance survives retirement; the new version owns only its own source.
  const retired = moment => memory.history(moment.added[0].id);
  assert.equal(retired(oldPerfume).record.status, 'superseded'); assert.equal(retired(oldPerfume).record.claim.evidenceIds[0], oldPerfume.source.lineId);
  assert.equal(retired(perfumeChange).record.claim.evidenceIds[0], perfumeChange.source.lineId);
  assert.notEqual(oldPerfume.source.lineId, perfumeChange.source.lineId);
  const recentForPerfume = ['昨晚皮肤有点痒。', '今天换了新的护肤品。'];
  let fitted = [...perfumeChange.targets];
  const framed = () => meaningFrame(perfumeChange.source, fitted, recentForPerfume);
  while (fitted.length && [...meaningFrame(perfumeChange.source, fitted, recentForPerfume).content].length>1000)fitted.pop();
  assert.ok(fitted.some(row => row.id === oldPerfume.added[0].id), 'old perfume must survive the real 1000-character frame trim');
  observations.longTermContext = {targetCountAtPerfumeChange: perfumeChange.targetCount,
    perfumeVisibleAtSlot: perfumeChange.targets.findIndex(row => row.id === oldPerfume.added[0].id),
    beerVisibleAtSlot: beerChange.targets.findIndex(row => row.id === oldBeer.added[0].id),
    offeredBeforeFrame: perfumeChange.targets.length, offeredAfterFrame: fitted.length,
    perfumeSlotAfterFrame: fitted.findIndex(row => row.id === oldPerfume.added[0].id),
    realFrameChars: [...framed().content].length};

  // 2. Similar but compatible facts: showing both is not permission to retire both.
  const juice = send('我喜欢喝橙汁。', {at: clock += DAY, decide: text => ({operations: [createOp(text)]})});
  const apple = send('我现在也喜欢喝苹果汁了，两种都常喝。', {at: clock += DAY, decide: text => ({operations: [createOp(text)]})});
  assert.ok(apple.targets.some(row => row.id === juice.added[0].id)); assert.ok(memory.current(juice.added[0].id));
  assert.equal(memory.records({history: true}).filter(row => row.status === 'current' && /橙汁|苹果汁/.test(row.text)).length, 2);

  // 3. Temporary inability masks neither preference nor honesty about expiry.
  const beerBefore = currentCount();
  const temporary = send('这周胃不舒服，暂时不能喝啤酒。', {at: clock += DAY, decide: text => ({operations: [createOp(text, 'state')]})});
  assert.ok(temporary.targets.some(row => row.id === beerChange.added[0].id)); assert.ok(memory.current(beerChange.added[0].id));
  assert.equal(temporary.added.length, 1); assert.equal(currentCount(), beerBefore+1);
  const until = clock+7*DAY; clock = until;
  assert.equal(memory.current(temporary.added[0].id), null); assert.equal(memory.history(temporary.added[0].id).record.status, 'expired');
  assert.ok(memory.current(beerChange.added[0].id)); clock -= 7*DAY;

  // 4. Attribution/world/hypothetical/negated report must not become retirement.
  const beforeIsolation = currentCount();
  for (const [text, kind, subject, world] of [
    ['阿澈很喜欢喝啤酒。', 'history', 'third-party', 'real'],
    ['我梦见自己喝了冰镇啤酒。', 'history', 'owner', 'dream'],
    ['如果以后不喝啤酒会怎么样？', 'preference', 'owner', 'real'],
    ['我没有说过自己不喜欢啤酒。', 'preference', 'owner', 'real'],
    ['我仍然喜欢啤酒，但因为身体原因不能喝。', 'preference', 'owner', 'real'],
    ['我现在只是不喝黑啤，其他种类的啤酒照常喜欢。', 'preference', 'owner', 'real'],
  ]) {
    const result = send(text, {at: clock += DAY, decide: text => ({operations: [text.startsWith('如果') || text.startsWith('我没有说过') ? {action: 'noop'} : {...createOp(text, 'preference'), kind, subject, world}]})});
    assert.ok(['applied', 'applied-noop'].includes(result.result.status), text+' '+JSON.stringify(result.result));
    assert.equal(result.oldStatusChanges.length, 0);
    assert.equal(memory.current(beerChange.added[0].id).id, beerChange.added[0].id);
  }
  assert.equal(currentCount(), beforeIsolation+4);
  const dreamRows = hip.recall('我梦见喝了冰镇啤酒。', {world: 'dream', limit: 5});
  assert.ok(dreamRows.some(row => row.claim?.world === 'dream'));
  assert.ok(!hip.recall('现实里我喝了冰镇啤酒。', {limit: 5}).some(row => row.claim?.world === 'dream'));
  const thirdRows = hip.recall('阿澈喜欢喝啤酒。', {subject: 'third-party', limit: 5});
  assert.ok(thirdRows.some(row => row.claim?.subject === 'third-party'));
  assert.ok(!hip.recall('阿澈喜欢喝啤酒。', {limit: 8}).some(row => row.claim?.subject === 'third-party'));

  // 5. Elliptical cancellation finds the preceding commitment from recent text.
  const trip = send('周六早上我们去湖边看白鹭。', {at: clock += DAY, decide: text => ({operations: [createOp(text, 'commitment', {subject: 'joint'})]})});
  const recent = ['周四晚上好。', '周六早上我们去湖边看白鹭。'];
  const qq = ledger.semanticTargets('算了，那个不去了。', recent, true);
  assert.ok(qq.length <= 4); assert.ok(qq.some(row => row.id === trip.added[0].id));
  const cancel = send('算了，那个不去了。', {at: clock += DAY, recent, decide: (text, targets) => {
    const row = targets.find(row => row.id === trip.added[0].id); assert.ok(row); return {operations: [operation(targets.indexOf(row), 'cancel', text)]};
  }});
  assert.equal(cancel.result.status, 'applied'); assert.equal(memory.current(trip.added[0].id), null);
  assert.equal(memory.history(trip.added[0].id).record.reason, '对话中取消');

  // 5b. Explicit revise records the predecessor/successor link. The earlier
  // changes used create+retire (two independent operations), so their only
  // evidence link is the shared source receipt; do not invent a revise edge.
  const chrys = send('我喜欢喝菊花茶。', {at: clock += DAY, decide: text => ({operations: [createOp(text)]})});
  const jasmine = send('我现在改喝茉莉花茶了，喜欢它的清香。', {at: clock += DAY, decide: (text, targets) => ({operations: [{action: 'revise', target: targets.findIndex(row => row.id === chrys.added[0].id), text, quote: text, kind: 'preference', subject: 'owner', world: 'real', certainty: 'stated'}]})});
  assert.equal(jasmine.result.status, 'applied'); assert.equal(memory.current(chrys.added[0].id), null);
  assert.equal(memory.history(chrys.added[0].id).record.successor, jasmine.added[0].id);
  assert.ok(memory.history(jasmine.added[0].id).predecessors.includes(chrys.added[0].id));
  observations.reviseLink = {predecessor: chrys.added[0].id, successor: jasmine.added[0].id};

  // 6. Current recall excludes old versions; explicit history exposes both old
  // version and still-current facts. Keep this as an observed semantic contract,
  // not a promise that listing history is "only past" or chronological.
  clock = until+30*DAY;
  const currentDrink = hip.recall('我现在还喜欢喝手冲咖啡吗？', {limit: 12});
  const oldCoffee = memory.history(memory.records({history: true}).find(row => row.text.includes('手冲咖啡')).id).record;
  assert.ok(!currentDrink.some(row => row.id === oldCoffee.id));
  assert.ok(hip.recall('桂花乌龙茶', {limit: 5}).some(row => row.id === memory.records({history: true}).find(row => row.text.includes('桂花乌龙茶')).id));
  const historical = hip.recall('我以前喜欢喝什么？', {limit: 12, period: 'history'});
  assert.ok(historical.some(row => row.id === oldCoffee.id && row.status === 'superseded'));
  assert.ok(historical.some(row => row.status === 'current'));
  assert.equal(historical[0].status, 'superseded');
  assert.ok(historical[0].recall.priorFirst);
  assert.deepEqual(historical.slice(0, 3).map(row => row.status), ['superseded', 'superseded', 'superseded']);
  assert.ok(historical.slice(0, 3).every(row => row.recall.priorFirst));
  assert.equal(historical.filter(row => row.status === 'superseded').length, 3);
  const changeView = hip.recall('我以前和现在喜欢喝什么，有什么变化？', {limit: 12, period: 'history'});
  assert.ok(changeView.some(row => row.status === 'current'));
  assert.ok(!changeView[0].recall.priorFirst);
  const agreements = hip.recall('上个月我们约定了什么？', {limit: 12, period: 'history'});
  assert.ok(agreements.some(row => row.kind === 'commitment' && row.status === 'current'));
  observations.time = {currentHasRetiredCoffee: false, historicalStatuses: [...new Set(historical.map(row => row.status))],
    historicalTexts: historical.map(row => ({status: row.status, text: row.text})),
    changeViewStatuses: [...new Set(changeView.map(row => row.status))],
    agreementStatuses: [...new Set(agreements.map(row => row.status))]};
  const teaCurrent = memory.current(perfumeChange.added[0].id);
  const shown = recallValue(teaCurrent);
  assert.equal(shown.状态, '截至这条记录仍保留'); assert.equal(shown.环境, '现实'); assert.equal(shown.主体, '千夏');
  assert.ok(shown.记录时间); assert.equal(shown.记录时间, new Date(teaCurrent.observedAt).toISOString());
  assert.ok(shown.原话引用 === undefined || Array.isArray(shown.原话引用));
  const shownOld = recallValue(oldCoffee);
  assert.equal(shownOld.类别, 'preference'); assert.equal(shownOld.状态, '已替代或失效'); assert.equal(shownOld.记录时间, new Date(oldCoffee.observedAt).toISOString());
  observations.time.recallValueCurrent = shown; observations.time.recallValueRetired = shownOld;
  observations.time.storedFields = Object.keys(teaCurrent).sort();
  observations.time.claimFields = Object.keys(teaCurrent.claim).sort();
  observations.time.eventTimeStored = Object.hasOwn(teaCurrent, 'eventAt') || Object.hasOwn(teaCurrent.claim, 'eventAt');
  observations.time.supersedeLinks = {oldSuccessor: memory.history(oldCoffee.id).record.successor, newPredecessors: memory.history(perfumeChange.added[0].id).predecessors};
  observations.time.independentUpdateHasReviseEdge = !!observations.time.supersedeLinks.oldSuccessor;

  const report = {checkedAt: new Date().toISOString(), networkCalls: 0, paidCalls: 0, status: 'passed', diagnostics, observations};
  if (process.env.QX_FIX_REPORT)writeFileSync(process.env.QX_FIX_REPORT, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({status: 'passed', messages: diagnostics.length, observations}, null, 2));
} finally {
  try {memory.close?.();} catch {}
  try {settings.close?.();} catch {}
  try {rmSync(root, {recursive: true, force: true, maxRetries: 3, retryDelay: 100});} catch {}
}
