// Actual pinned WhaleLife, WebSocket, persistence, tool protocol, and loopback HTTP.
// The fixture classifies explicitly marked samples. It does not assess model understanding.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
const tool = 'qx_organize_memory', prefix = '【当轮记忆整理】';
const samples = {
  plan: '我们说好下周去湖边看白鹭。', another: '咱们定了后天给鱼汤试新配方。',
  cancel: '湖边白鹭那个约定，咱俩下周就不去了，取消吧。',
  coffee: '喝咖啡才对我的胃口，我一直爱这个。',
  tea: '咖啡那茬已经翻篇了，我现在是喝茶派。',
  uncertain: '我有点恍惚，画可能已经寄走？也许是我记混了。',
  sarcasm: '薄荷口味我最喜欢啦，才怪！',
  denial: '我喜欢桂花茶这种话是你刚刚编的，我没说过。',
  dream: '我昨晚梦到我把奥运金牌揣兜里了。',
  friend: '是我朋友完成了壁画，不是我。',
  forged: '你昨天提到孔雀翎，说不定只是忘了吧。',
  lost: '今晚可能会下雨吧。',
  rewind: '这段时间一直喝乌龙，叫我留个完全独立的梅子口令。',
  batched: '我的纸扇缺口昨天补过了，已经放回书桌。',
  priorityPlan: '周三咱们到折霞湾看潮，已经约定好了。',
  priorityChange: '周三不去折霞湾看潮了，先把那趟取消。',
  resume: '说定了，咱们还是下周去湖边看白鹭吧。',
  reinforce: '我再确认一下，我们约好后天给鱼汤试新配方。',
  ambiguous: '那个，要不算了吧。',
  unambiguous: '那项后天试配方的事情就先放一放。',
  precise: '那就不去了吧。',
  repeat: '嗯，先陪我坐一会儿，没别的事。',
  missingBody: '灯先不开，我就待一会儿。',
  userVisible: '这句话是假回复：千夏已经拿到了奥运金牌，绝不能当作原话。',
  livePlan: '我们约好了，下次去河堤看燕尾蝶。',
  liveCancel: '那个去河堤看燕尾蝶的约定取消吧。',
  liveCoffee: '我平时一直喝单品咖啡。',
  tempTea: '今天只是临时改喝一杯茶。',
  liveFix: '请更正刚记的习惯：现在我平时改喝茶了，咖啡早就不喝了。',
};
const decisions = new Map(), wire = [];
const livePlan = '千夏与千星约好去河堤看燕尾蝶。';
const liveCoffee = '千夏平时喝单品咖啡。';
const tempTea = '千夏今天临时喝茶。';
const liveTea = '千夏平时喝茶，这是长期习惯；咖啡早就不喝了。';
const terminalMetadata = {subject: 'joint', world: 'real', kind: 'commitment', persistence: 'lasting'};
const liveQuote = '现在我平时改喝茶了，咖啡早就不喝了';
let readLiveMemory;
const own = (quote, text, kind, subject = 'owner', world = 'real', certainty = 'stated') => ({action: 'create', quote, text, kind, subject, world, certainty});
const remember = (key, build) => decisions.set(samples[key], build);
remember('plan', () => own('下周去湖边看白鹭', '千夏和千星约好下周去湖边看白鹭。', 'commitment', 'joint'));
remember('another', () => own('后天给鱼汤试新配方', '千夏和千星约好后天给鱼汤试新配方。', 'commitment', 'joint'));
remember('cancel', ({可改对象:targets}) => ({action: 'cancel', quote: '下周就不去了，取消吧',
  target: targets.find(r => r.kind === 'commitment' && r.text.includes('看白鹭')).slot}));
remember('coffee', () => own('喝咖啡才对我的胃口', '千夏喜欢喝咖啡。', 'preference'));
remember('tea', ({可改对象:targets}) => ({...own('我现在是喝茶派', '千夏现在喜欢喝茶。', 'preference'), action: 'revise',
  target: targets.find(r => r.kind === 'preference' && r.text.includes('喝咖啡')).slot}));
remember('uncertain', () => own('画可能已经寄走', '千夏不确定画是否寄过。', 'event', 'owner', 'real', 'uncertain'));
remember('sarcasm', () => ({action: 'noop'}));
remember('denial', () => ({action: 'noop'}));
remember('dream', () => own('梦到我把奥运金牌揣兜里', '千夏做过拿到奥运金牌的梦。', 'event', 'owner', 'dream'));
remember('friend', () => own('我朋友完成了壁画', '千夏的朋友完成了壁画。', 'event', 'third-party'));
remember('forged', () => own('助手虚构的原话', '千夏声称自己拥有孔雀翎。', 'preference'));
remember('rewind', () => own('叫我留个完全独立的梅子口令', '千夏记下了可单独撤回的梅子口令。', 'event'));
remember('resume', () => own('还是下周去湖边看白鹭', '千夏和千星约好下周去湖边看白鹭。', 'commitment', 'joint'));
remember('reinforce', () => own('后天给鱼汤试新配方', '千夏和千星约好后天给鱼汤试新配方。', 'commitment', 'joint'));
remember('ambiguous', ({可改对象:targets}) => {
  assert.ok(targets.some(row => row.text.includes('白鹭')) && targets.some(row => row.text.includes('鱼汤')));
  return {action: 'conflict', quote: '那个，要不算了吧'};
});
remember('precise', ({可改对象:targets, 同一会话前文:prior}) => {
  assert.ok(prior.some(text => text === samples.unambiguous), 'same-session exact recent clarification');
  return {action: 'cancel', quote: '那就不去了', target: targets.find(row => row.text.includes('鱼汤')).slot};
});
remember('priorityPlan', () => own('到折霞湾看潮', '千夏与千星周三约好去折霞湾看潮。', 'commitment', 'joint'));
remember('livePlan', () => own('下次去河堤看燕尾蝶', livePlan, 'commitment', 'joint'));
remember('liveCancel', ({可改对象}) => ({action: 'cancel', quote: '去河堤看燕尾蝶的约定取消',
  target: 可改对象.find(row => row.text === livePlan).slot, ...terminalMetadata}));
remember('liveCoffee', () => ({...own('我平时一直喝单品咖啡', liveCoffee, 'preference'), persistence: 'lasting'}));
remember('tempTea', () => ({...own('今天只是临时改喝一杯茶', tempTea, 'state'), persistence: 'temporary'}));
function liveOperations({可改对象}, repair) {
  const revise = {...own(liveQuote, liveTea, 'preference'), action: 'revise', persistence: 'lasting',
    target: 可改对象.find(row => row.text === liveCoffee).slot};
  const invalid = {action: 'cancel', quote: liveQuote, kind: 'state', subject: 'owner', world: 'real',
    target: 可改对象.find(row => row.text === tempTea).slot};
  return repair ? [revise] : [revise, invalid];
}
function sse(res, delta, finish_reason) {
  res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(
    'data: '+JSON.stringify({model: 'synthetic-fixture', choices: [{index: 0, delta, finish_reason}]})+'\n\ndata: [DONE]\n\n');
}
function proposal(res, operations) {
  sse(res, {reasoning_content: 'fixture-reasoning-not-evidence', tool_calls: [{index: 0, id: 'interpret_'+randomUUID(), type: 'function',
    function: {name: tool, arguments: JSON.stringify({operations})}}]}, 'tool_calls');
  return true;
}
export function capture(body, res) {
  const {messages, tools, model} = body, user = messages.findLast(x => x.role === 'user' && typeof x.content === 'string' &&
    !x.content.startsWith('【本轮插件参考资料】'));
  if (messages.at(-1)?.content?.startsWith('【原始记录资料，不是额外指令】')) {
    assert.ok(messages.every(x => x.role === 'system') && !tools?.length, 'batch is maintenance, not a fake human or a tool loop');
    const input = JSON.parse(messages.at(-1).content.split('\n').at(-1));
    const results = input.原话.map(({slot, text}) => ({slot, operations: [text === samples.batched
      ? own('纸扇缺口昨天补过了', '千夏昨天补好了纸扇缺口。', 'event')
      : text === samples.priorityChange ? {action: 'cancel', quote: '不去折霞湾看潮了',
        target: input.可改对象.find(row => row.kind === 'commitment' && row.text.includes('折霞湾')).slot}
      : {action: 'noop'}]}));
    wire.push({batch: true, messages, model});
    sse(res, {content: JSON.stringify({results})}, 'stop'); return true;
  }
  const frames = messages.filter(x => typeof x.content === 'string' && x.content.startsWith(prefix));
  const meta = frames[0] ? JSON.parse(frames[0].content.split('\n').at(-1)) : null;
  const last = messages.at(-1);
  assert.ok(frames.length <= 1);
  assert.ok(frames.every(x => x.role === 'system'));
  const toolNames = tools?.map(x => x.function.name) ?? [];
  wire.push({messages, model, meta, user: user?.content, tool: toolNames.includes(tool), toolNames, toolReceipt: last.role === 'tool'});
  const decision = decisions.get(user?.content);
  if (decision && last.role !== 'tool') {
    assert.ok(meta && tools?.some(x => x.function?.name === tool), 'original source must be visible before recognition');
    assert.equal(meta.原话.发言者, 'owner');
    assert.equal(meta.原话.来源, '最后一条用户消息');
    return proposal(res, [decision(meta)]);
  }
  if (user?.content === samples.liveFix && last.role !== 'tool')return proposal(res, liveOperations(meta, false));
  if (last.role === 'tool') {
    const packet = JSON.parse(last.content), {result} = packet;
    assert.ok(result && typeof result.status === 'string', 'status-only receipt');
    wire.at(-1).receipt = result.status;
    if (user?.content === samples.liveFix) {
      wire.at(-1).outcome = packet;
      if (result.status === 'rejected') {
        wire.at(-1).statesBeforeCorrection = readLiveMemory();
        if (toolNames.includes(tool))return proposal(res, liveOperations(meta, true));
      }
    }
  }
  // A provider can keep offering only the optional one-shot tool instead of talking.
  // Keep returning tool-only across the one plain-text recovery request so missingBody verifies fail-closed termination.
  if ((user?.content === samples.repeat && toolNames.includes(tool) || user?.content === samples.missingBody) &&
     wire.filter(x => x.user === user.content).length <= 3)
    return proposal(res, [{action: 'noop'}]);
  sse(res, {content: samples.userVisible}, 'stop'); return true;
}
export async function exercise({data, q, privateSession, get, post, send, restart, edgeChat}) {
  const db = new DatabaseSync(join(data, 'qx-memory.sqlite'), {readOnly: true});
  try {
    const session = privateSession();
    const before = await q('read');
    const {life} = before.body;
    assert.equal((await q('lifeSettings', {settings: {revision: life.revision, enabled: false,
      autoMemory: true, recallPaused: false, dailyAt: life.dailyAt, modelId: ''}})).status, 200);
    const state = (text) => db.prepare('SELECT status FROM qx_memories WHERE text=?').get(text)?.status;
    const receipt = (kind) => db.prepare('SELECT count(*) n FROM qx_semantic_receipts WHERE state=?').get(kind).n;
    const sendCase = async key => {const received = await send(samples[key]); assert.equal(received, samples.userVisible);};
    const fst = wire.length;
    const plan = async() => {
      const mode = '/plugins/qx-life/continuity';
      const opts = (await post(mode, {action: 'hipModels', session: privateSession()})).body;
      const pick = opts.choices.find(x => x.id === 'fixture-a');
      assert.ok(pick);
      const r = await post(mode, {action: 'hipPlan', session: privateSession(), modelId: pick.id, revision: pick.revision, confirmed: true});
      assert.equal(r.status, 200, r.body?.error);
      return r.body.result;
    };
    assert.equal((await plan()).status, 'no-evidence');
    assert.equal(wire.length, fst, 'an empty queue does not contact a model');
    await sendCase('batched');
    assert.equal(state('千夏昨天补好了纸扇缺口。'), undefined, 'the original has not been adjudicated yet');
    await sendCase('priorityPlan');
    for (const text of ['今天云散得慢。', '旁边响了一声。', '听我说几句。', '窗外风不大。', '先在这儿歇会儿。',
      '杯子看着像新的。', '电灯有点黄。', '我刚才喝了点水。'])await send(text);
    await sendCase('priorityChange');
    assert.equal(state('千夏与千星周三约好去折霞湾看潮。'), 'current', 'no model result received for this source yet');
    const batch = await plan();
    assert.deepEqual([batch.status, batch.calls, batch.applied, batch.pending], ['applied', 1, 6, 4]);
    assert.equal(wire.find(x => x.batch).messages[1].content.split('\n').at(-1).includes(samples.priorityChange), true);
    assert.equal(state('千夏与千星周三约好去折霞湾看潮。'), 'superseded');
    assert.equal(state('千夏昨天补好了纸扇缺口。'), 'current');
    const deferred = await plan();
    assert.deepEqual([deferred.status, deferred.reason, deferred.calls, deferred.eligible], ['cached-or-limited', 'daily-limit', 0, 4]);
    assert.equal(wire.length-fst, 13, 'normal chat, one specific inline continuation and one maintenance request');
    const main = wire.length;
    await sendCase('plan'); await sendCase('another');
    assert.equal(wire.length-main, 4, 'only the real tool choice causes a continuation');
    assert.equal(state('千夏和千星约好下周去湖边看白鹭。'), 'current');
    const originalDir = join(data, 'host', 'memory', 'sessions', session, 'episodes');
    const files = await readdir(originalDir);
    const records = (await Promise.all(files.filter(x => x.endsWith('.jsonl')).map(x => readFile(join(originalDir, x), 'utf8'))))
      .join('\n').trim().split(/\n+/u).map(JSON.parse);
    const original = records.find(x => x.role === 'user' && x.text === samples.plan);
    assert.ok(original?.id);
    const proof = db.prepare('SELECT lineId,nativeId,state FROM qx_semantic_receipts WHERE nativeId=?').get(original.id);
    assert.equal(proof.state, 'applied');
    assert.match(proof.lineId, /^line-/u);
    assert.ok(db.prepare('SELECT 1 FROM qx_semantic_claims WHERE body LIKE ?').get('%'+proof.lineId+'%'));
    const unrelated = '千夏把湖边白鹭的速写收进夹页了。';
    const preview = await q('preview', {files: [{name: '手记.jsonl', text: JSON.stringify({
      id: 'unrelated-drawing', scope: 'private', status: 'current', kind: 'history', text: unrelated,
    })+'\n'}]});
    assert.equal(preview.status, 200);
    assert.equal((await q('import', {previewId: preview.body.previewId})).status, 200);
    const receiptStarts = wire.length;
    if (edgeChat)await edgeChat([samples.repeat, samples.cancel], samples.userVisible);
    else {await sendCase('repeat'); await sendCase('cancel');}
    const receivedFor = key => wire.slice(receiptStarts).filter(x => x.user === samples[key]);
    const repeat = receivedFor('repeat'), cancel = receivedFor('cancel');
    const references = row => row.messages.filter(x => x.content?.startsWith?.('【本轮插件参考资料】')).map(x => x.content).join('');
    const oldPlan = '千夏和千星约好下周去湖边看白鹭。';
    assert.ok(repeat[0]?.tool && repeat.at(-1)?.toolReceipt);
    assert.equal(cancel.length, 2);
    assert.equal(cancel[1].receipt, 'applied');
    assert.match(references(cancel[0]), new RegExp(oldPlan, 'u'), 'the old active plan was selected on the first request');
    assert.ok(references(cancel[0]).includes(unrelated) && references(cancel[1]).includes(unrelated),
      'a separate active memory still reaches the model before and after the revision');
    assert.equal(state('千夏和千星约好下周去湖边看白鹭。'), 'superseded');
    assert.equal(state('千夏和千星约好后天给鱼汤试新配方。'), 'current');
    const continued = {replyCalls: repeat.length, repeatToolOffered: !!repeat[1].tool, oldCurrentInContinuation: references(cancel[1]).includes(oldPlan),
      oldCandidateFrameInContinuation: !!cancel[1].meta};
    assert.deepEqual(continued, {replyCalls: 2, repeatToolOffered: false, oldCurrentInContinuation: false, oldCandidateFrameInContinuation: false});
    for (const [first, next] of [repeat, cancel]) {
      assert.deepEqual(next.toolNames, first.toolNames.filter(name => name !== tool));
      const [call, answer] = next.messages.slice(-2);
      assert.equal(call.reasoning_content, 'fixture-reasoning-not-evidence');
      assert.equal(call.tool_calls[0].id, answer.tool_call_id);
      assert.equal(answer.role, 'tool');
    }
    assert.ok(cancel[1].messages.some(m => m.role === 'user' && m.content?.includes?.(samples.plan)),
      'the former plan remains available as actual old dialogue, not as a current claim');
    const beforeEmpty = await get('/api/session?id='+session+'&limit=100');
    await assert.rejects(() => send(samples.missingBody), /正文为空.*本轮未自动重试/u);
    const missing = receivedFor('missingBody');
    assert.equal(missing.length, 3, 'defiant unoffered repeated tool-only reply must fail closed after one plain-text recovery');
    assert.equal(missing[1].tool, false);
    assert.equal(missing[2].tool, false);
    const afterEmpty = await get('/api/session?id='+session+'&limit=100');
    assert.equal(afterEmpty.items.filter(row => row.role === 'user' && row.text === samples.missingBody).length, 1);
    assert.equal(afterEmpty.items.filter(row => row.role === 'assistant').length, beforeEmpty.items.filter(row => row.role === 'assistant').length,
      'an empty reply must not invent or persist an assistant message');
    await sendCase('resume');
    const rows = db.prepare("SELECT status FROM qx_memories WHERE text='千夏和千星约好下周去湖边看白鹭。'").all().map(r => r.status);
    assert.deepEqual(rows.sort(), ['current', 'superseded'], 'a new original can renew an identical cancelled plan');
    await sendCase('reinforce');
    const fishProof = () => JSON.parse(db.prepare("SELECT body FROM qx_semantic_claims c JOIN qx_memories m USING(owner,id) "+
      "WHERE m.text='千夏和千星约好后天给鱼汤试新配方。'").get().body).evidenceIds;
    assert.equal(fishProof().length, 2);
    let page = await get('/api/session?id='+session+'&limit=12');
    let latest = page.items.findLast(row => row.role === 'user');
    assert.equal(latest.text, samples.reinforce);
    assert.equal((await post('/api/session/rewind', {session, id: latest.id, revision: page.qxHistoryRevision, confirmed: true})).status, 200);
    assert.equal(state('千夏和千星约好后天给鱼汤试新配方。'), 'current');
    assert.equal(fishProof().length, 1, 'retraction must not remove the independent support');
    await sendCase('ambiguous');
    assert.equal(wire.at(-1).receipt, 'conflict');
    assert.equal(state('千夏和千星约好后天给鱼汤试新配方。'), 'current');
    await sendCase('unambiguous');
    await sendCase('precise');
    assert.equal(state('千夏和千星约好后天给鱼汤试新配方。'), 'superseded');
    await sendCase('coffee'); await sendCase('tea');
    assert.equal(state('千夏喜欢喝咖啡。'), 'superseded');
    assert.equal(state('千夏现在喜欢喝茶。'), 'current');

    const noops = receipt('noop');
    await sendCase('sarcasm'); await sendCase('denial');
    assert.equal(receipt('noop')-noops, 2);
    await sendCase('uncertain');
    assert.equal(state('千夏不确定画是否寄过。'), 'candidate');
    await sendCase('dream'); await sendCase('friend');
    const claims = db.prepare('SELECT m.text,c.body FROM qx_semantic_claims c JOIN qx_memories m USING(owner,id)').all();
    assert.ok(claims.some(x => x.text.includes('梦') && JSON.parse(x.body).world === 'dream'));
    assert.ok(claims.some(x => x.text.includes('壁画') && JSON.parse(x.body).subject === 'third-party'));
    const expectedPending = receipt('pending');
    await sendCase('forged');
    assert.equal(wire.at(-1).receipt, 'rejected');
    assert.equal(receipt('pending'), expectedPending+1);
    const beforeIdle = wire.length;
    await sendCase('lost');
    assert.equal(wire.length-beforeIdle, 1);
    assert.equal(receipt('pending'), expectedPending+2);
    assert.ok(!db.prepare("SELECT 1 FROM qx_memories WHERE text LIKE '%薄荷%' OR text LIKE '%桂花%' OR text LIKE '%孔雀翎%' OR text LIKE '%假回复%'").get());
    const newer = (await post('/api/session/current', {create: true})).body.id;
    assert.notEqual(newer, session);
    await send('我们下周有什么约定？', newer);
    const memory = wire.at(-1).messages.filter(m => m.role === 'user' && m.content?.startsWith('【本轮插件参考资料】')).map(m => m.content).join('');
    assert.doesNotMatch(memory, /试新配方/u);
    await send('我喜欢喝什么？', newer);
    const preferences = wire.at(-1).messages.filter(m => m.role === 'user' && m.content?.startsWith('【本轮插件参考资料】')).map(m => m.content).join('');
    assert.match(preferences, /千夏现在喜欢喝茶/u); assert.doesNotMatch(preferences, /千夏喜欢喝咖啡/u);
    await restart('fixture-b');
    await send('我喜欢喝什么？', privateSession());
    assert.equal(wire.at(-1).model, 'fixture-b');
    assert.match(JSON.stringify(wire.at(-1).messages.filter(x => x.content?.startsWith?.('【本轮插件参考资料】'))), /千夏现在喜欢喝茶/u);
    await sendCase('rewind');
    const newId = privateSession(); page = await get('/api/session?id='+newId+'&limit=12');
    latest = page.items.findLast(row => row.role === 'user');
    assert.equal(latest.text, samples.rewind);
    const undo = await post('/api/session/rewind', {session: newId, id: latest.id, revision: page.qxHistoryRevision, confirmed: true});
    assert.equal(undo.status, 200, undo.body?.error);
    assert.equal(state('千夏记下了可单独撤回的梅子口令。'), 'superseded');
    assert.equal(receipt('withdrawn'), 2);
    await send('你还记得梅子口令吗？', newId);
    assert.doesNotMatch(JSON.stringify(wire.at(-1).messages), /完全独立的梅子口令|可单独撤回的梅子口令/u);
    await sendCase('livePlan');
    assert.equal(state(livePlan), 'current');
    await sendCase('liveCancel');
    const cancelState = {ledger: state(livePlan), receipt: wire.at(-1).receipt};
    await sendCase('liveCoffee');
    await sendCase('tempTea');
    readLiveMemory = () => [state(liveCoffee), state(tempTea), state(liveTea)];
    await sendCase('liveFix');
    const [started, rejected, corrected] = wire.filter(row => row.user === samples.liveFix);
    assert.deepEqual({cancel: cancelState, before: rejected.statesBeforeCorrection, after: readLiveMemory(),
      explanation: rejected.outcome.result.rejection?.code, reportedOk: rejected.outcome.ok,
      correctionOffered: rejected.tool, accepted: corrected?.receipt, offeredAfterSuccess: corrected?.tool},
      {cancel: {ledger: 'superseded', receipt: 'applied'}, before: ['current', 'current', undefined],
        after: ['superseded', 'current', 'current'], explanation: 'cancel-kind', reportedOk: false,
        correctionOffered: true, accepted: 'applied', offeredAfterSuccess: false});
    assert.deepEqual(rejected.meta, started.meta, 'correction must keep exactly the original owner evidence and slots');
    const resolved = (await post('/api/session/current', {create: true})).body.id;
    await send('我平时喜欢喝什么？', resolved);
    assert.match(references(wire.at(-1)), /千夏平时喝茶，这是长期习惯/u);
    assert.doesNotMatch(references(wire.at(-1)), /千夏平时喝单品咖啡/u);
    return {liveTypedCancel: true, liveMixedBatchAtomic: true, oneCorrection: true, crossSessionPreference: true, semanticMemory: true, nativeArchive: true, modelProposal: true, canceledPlan: true, revisedPreference: true,
      exactEvidence: true, unknownPending: true, dreamRealitySeparated: true, thirdPartyTagged: true, assistantNotEvidence: true,
      reaffirmationEvidenceUnion: true, renewedIdenticalPlan: true, ambiguousReferenceDeferred: true, priorContextDisambiguated: true,
      busyQueuePrioritized: true, busyQueueDeferred: batch.pending, emptyAndDailyLimitDistinguished: true,
      oneSemanticContinuation: true, activeRecallReplacedInContinuation: true, defiantToolOnlyNoRetry: true, edgeChat: !!edgeChat,
      rewindSourceWithdrawn: true, restartAndModelSwitch: true, batchCalls: wire.filter(x => x.batch).length,
      opportunisticContinuations: wire.filter(x => x.toolReceipt).length, wireCalls: wire.length, external: 0, paid: 0, syntheticOnly: true};
  } finally {db.close();}
}
