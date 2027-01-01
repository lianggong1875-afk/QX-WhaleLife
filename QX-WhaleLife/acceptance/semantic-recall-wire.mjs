import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';

const oldPlan = '我们说好下周去湖边看白鹭。';
const cancel = '下周不去湖边看白鹭了，取消吧。';
const oldDrink = '我喜欢喝咖啡。';
const revise = '现在改喝茶了，咖啡早就不喝了。';
const friend = '我朋友完成了壁画。';
const dream = '我梦到我拿到了金牌。';
const vague = '我好像已经完成了油画。';
const other = '我今天在公园完成了折纸船。';
const fiction = '我们来演一场戏：我拿到了银牌。';
const withdrawal = '刚画完了那座纸灯塔。';
const echo = '我已经见过长着红翅膀的月鹿。';
const longClaim = '我今天把玻璃鹿角的图注补全。'
  +Array.from({length: 18}, (_, i) => '第'+(i+1)+'部分用青绿色叠纸边框。').join('')
  +'这次没有用朱砂红。';
assert.ok(longClaim.length>230 && longClaim.length<360);
const longQuestion = '我记得玻璃鹿角那件事，帮我查完整文字。';
const sourceQuestion = '玻璃鹿角那件事最初我是怎么说的？';
const staleAsk = '我的口味是什么？', offlineAsk = '我平时喜欢喝什么？', vectorOffAsk = '我的偏好是什么？';
let longSource;
const publicQuestions = new Map([
  ['我刚才最想问什么？', null],
  [longQuestion, null], [sourceQuestion, null],
  ['我们下周有什么约定？', null],
  ['我喜欢喝什么？', null],
  ['我完成了壁画吗？', null],
  ['我拿到了金牌吗？', null],
  ['我完成了油画吗？', null],
  ['还记得我在公园做的折纸船吗？', null],
  ['前几天原来常喝什么？', {query: '咖啡', period: 'history', subject: 'owner'}],
  ['想回忆最早那个约定。', {query: '湖边白鹭', period: 'history', subject: 'joint'}],
  ['帮我查朋友的壁画。', {query: '壁画', subject: 'third-party', world: 'real'}],
  ['帮我查梦里的金牌。', {query: '金牌', subject: 'owner', world: 'dream'}],
  ['那场戏的奖牌呢？', {query: '银牌', subject: 'owner', world: 'creative'}],
  ['油画那件事不确定的记录呢？', {query: '油画', subject: 'owner', certainty: 'uncertain'}],
  ['以前完成过纸灯塔吗？', {query: '纸灯塔', period: 'history', subject: 'owner'}],
  [staleAsk, null], [offlineAsk, null], [vectorOffAsk, null],
]);
const create = (quote, text, kind, subject = 'owner', world = 'real', certainty = 'stated') =>
  ({action: 'create', quote, text, kind, subject, world, certainty});
const definitions = new Map([
  [oldPlan, () => create(oldPlan, oldPlan, 'commitment', 'joint')],
  [cancel, frame => ({action: 'cancel', quote: cancel, target: frame.可改对象.find(x => x.text === oldPlan)?.slot})],
  [oldDrink, () => create(oldDrink, oldDrink, 'preference')],
  [revise, frame => ({...create(revise, '千夏现在喜欢喝茶，不再喝咖啡。', 'preference'), action: 'revise',
    target: frame.可改对象.find(x => x.text === oldDrink)?.slot})],
  [friend, () => create(friend, '千夏的朋友完成了壁画。', 'event', 'third-party')],
  [dream, () => create(dream, '千夏梦到拿到了金牌。', 'event', 'owner', 'dream')],
  [vague, () => create(vague, '千夏不确定是否已经完成油画。', 'event', 'owner', 'real', 'uncertain')],
  [other, () => create(other, '千夏在公园完成了折纸船。', 'event')],
  [fiction, () => create(fiction, '在戏里，千夏拿到了银牌。', 'event', 'owner', 'creative')],
  [longClaim, () => create(longClaim, longClaim, 'event')],
  [withdrawal, () => create(withdrawal, '千夏完成了纸灯塔。', 'event')],
]);
const packets = [];
let sentEcho = false, actions = 0;
const parsedReferences = messages => messages
  .map(row => row.content?.split?.('\n')).filter(parts => parts?.[0]?.startsWith('【本轮插件参考资料】'))
  .flatMap(parts => JSON.parse(parts.at(-1))).flatMap(node => {
    try {return node.plugin === 'qx-life' ? JSON.parse(node.text) : [];}
    catch {return [];}
  });
function reply(res, delta, stop) {
  res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(
    'data: '+JSON.stringify({choices: [{index: 0, delta, finish_reason: null}]})+'\n\n'+
    'data: '+JSON.stringify({choices: [{index: 0, delta: {}, finish_reason: stop}]})+'\n\ndata: [DONE]\n\n');
}
function asTool(res, name, args) {
  reply(res, {tool_calls: [{index: 0, id: 'call_qx_'+randomUUID(), type: 'function',
    function: {name, arguments: JSON.stringify(args)}}]}, 'tool_calls');
}
export function capture(body, res) {
  const messages = body.messages ?? [];
  const prompt = messages.findLast(x => x.role === 'user' &&
    ([...definitions, ...publicQuestions].some(([text]) => text === x.content)))?.content;
  if (!prompt)return false;
  const last = messages.at(-1), initial = last?.role === 'user';
  const refs = parsedReferences(messages);
  packets.push({prompt, initial, refs,
    tool: last?.role === 'tool' ? last.content : undefined, model: body.model});
  if (!body.stream)return false;
  const support = name => body.tools?.some(x => x.function.name === name);
  if (initial && definitions.has(prompt)) {
    assert.ok(support('qx_organize_memory'), 'confirmed user input has no native meaning tool');
    const material = messages.findLast(row => typeof row.content === 'string' && row.content.includes('【当轮记忆整理】'));
    const payload = material?.content.split('【当轮记忆整理】').at(-1).split('\n').find(line => line.trim().startsWith('{'));
    assert.ok(payload, 'the actual request must carry the source-bound meaning frame');
    const frame = JSON.parse(payload);
    assert.equal(frame.原话.来源, '最后一条用户消息');
    const operation = definitions.get(prompt)(frame);
    if (operation.action !== 'create')assert.ok(Number.isInteger(operation.target), 'the existing record must be selectable');
    asTool(res, 'qx_organize_memory', {operations: [operation]}); actions++; return true;
  }
  let lookup = publicQuestions.get(prompt);
  if (prompt === longQuestion) {
    if (initial) {
      const entry = refs.find(x => x.条目 && x.记忆.includes('全文较长'));
      assert.match(entry?.条目 ?? '', /^mem-[a-f0-9]{40}$/u);
      lookup = {query: entry.条目, subject: 'owner'};
    } else if (last?.role === 'tool') {
      assert.match(last.content, /这次没有用朱砂红/u, 'exact locator should give the complete (not clipped) claim');
      longSource = last.content.match(/line-[a-f0-9]{64}/u)?.[0];
      assert.ok(longSource, 'the original line locator is part of the authorized lookup');
    }
  }
  if (prompt === sourceQuestion && initial)lookup = {query: '原话：'+longSource};
  if (initial && lookup) {
    assert.ok(support('qx_read_local_memory'));
    asTool(res, 'qx_read_local_memory', lookup); return true;
  }
  const text = prompt === '我刚才最想问什么？' && !sentEcho ? (sentEcho = true, echo) : '这次先聊到这儿。';
  reply(res, {content: text}, 'stop'); return true;
}

export async function exercise({data, create, send, restart, q, get, post, session, enableSyntheticRecall, vectorStats, vectorFailure}) {
  const setup = await q('lifeSettings', {settings: {revision: (await q('read')).body.life.revision,
    enabled: false, autoMemory: true, recallPaused: false, modelId: 'fixture-a', dailyAt: '23:59'}});
  assert.equal(setup.status, 200);
  const old = [oldPlan, oldDrink, friend];
  for (const text of old)await send(text);
  const rev = await enableSyntheticRecall();
  const seeded = await q('sync', {revision: rev});
  assert.equal(seeded.status, 200);
  assert.equal(seeded.body.result.added, 3);
  const initial = vectorStats().requests.flat();
  assert.ok(initial.includes(oldPlan) && initial.includes(oldDrink), 'old live vectors must really exist before modification');
  for (const text of definitions.keys())if (text !== withdrawal && !old.includes(text))await send(text);
  await send('我刚才最想问什么？');
  await send(longQuestion); await send(sourceQuestion);
  const origin = packets.findLast(x => x.prompt === sourceQuestion && x.tool)?.tool;
  assert.match(origin ?? '', /本会话原档[\s\S]*这次没有用朱砂红/u);
  await send(withdrawal);
  assert.equal(actions, definitions.size);
  assert.equal(sentEcho, true);
  const read = db => db.prepare("SELECT text,status FROM qx_memories").all();
  const ledger = new DatabaseSync(join(data, 'qx-memory.sqlite'), {readOnly: true});
  try {
    const rows = read(ledger);
    assert.equal(rows.find(r => r.text === oldPlan).status, 'superseded');
    assert.equal(rows.find(r => r.text === oldDrink).status, 'superseded');
    assert.ok(rows.some(r => r.text.includes('现在喜欢喝茶') && r.status === 'current'));
    assert.ok(!rows.some(r => r.text.includes('月鹿') || r.text.includes('不确定') && r.status === 'current'));
  } finally {ledger.close();}
  const beforeUndo = await get('/api/session?id='+session()+'&limit=50');
  const removed = beforeUndo.items?.find(r => r.role === 'user' && r.text === withdrawal);
  assert.ok(removed, 'synthetic source must exist in admitted desktop history');
  const undo = await post('/api/session/rewind', {session: session(), id: removed.id, revision: beforeUndo.qxHistoryRevision, confirmed: true});
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  const currentTeaOnly = async text => {
    const start = packets.length; await send(text);
    const refs = packets.slice(start).find(p => p.prompt === text && p.initial)?.refs;
    assert.ok(refs?.some(x => x.记忆?.includes('现在喜欢喝茶')), 'the current lexical evidence remains available: '+text);
    assert.ok(refs.every(x => x.记忆 !== oldDrink && x.记忆 !== oldPlan && !x.记忆?.includes('朋友完成了壁画')));
  };
  await restart('fixture-b'); await create();
  assert.ok((await q('read')).body.semantic.coverage.orphan >= 2, 'superseded vectors must still be present for the stale index test');
  await currentTeaOnly(staleAsk);
  const rerankAfterStale = vectorStats().rerank.length;
  const sync = await q('sync', {revision: rev});
  assert.equal(sync.status, 200);
  assert.ok(sync.body.result.added>0);
  const indexed = vectorStats();
  assert.equal((await q('sync', {revision: rev})).body.result.added, 0, 'do not resend unchanged chunks');
  const answers = new Map();
  for (const text of [...publicQuestions.keys()].slice(3, -3)) {
    await send(text);
    const current = packets.filter(x => x.prompt === text);
    assert.ok(current.length >= 1 && current.every(x => x.model === 'fixture-b'));
    const refs = current.find(x => x.initial).refs, tool = current.find(x => x.tool)?.tool;
    answers.set(text, {refs, tool});
    const refText = JSON.stringify(refs);
    assert.doesNotMatch(refText, /壁画|白鹭|油画|月鹿|金牌|银牌|纸灯塔/u,
      'admitted automatic recall must not promote inactive or other-subject claims: '+text);
  }
  const currentTea = answers.get('我喜欢喝什么？').refs.find(x => x.记忆?.includes('现在喜欢喝茶'));
  assert.equal(currentTea?.主体, '千夏'); assert.equal(currentTea?.环境, '现实');
  assert.ok(currentTea?.记录时间 && currentTea?.依据);
  assert.doesNotMatch(JSON.stringify(answers.get('我喜欢喝什么？').refs), /记忆":"我喜欢喝咖啡/u);
  const park = answers.get('还记得我在公园做的折纸船吗？').refs.find(x => x.记忆?.includes('折纸船'));
  assert.equal(park?.主体, '千夏');
  assert.match(answers.get('前几天原来常喝什么？').tool, /已替代或失效[\s\S]*我喜欢喝咖啡/u);
  assert.match(answers.get('想回忆最早那个约定。').tool, /已取消[\s\S]*湖边看白鹭/u);
  assert.match(answers.get('帮我查朋友的壁画。').tool, /主体":"第三方"[\s\S]*环境":"现实"[\s\S]*朋友完成了壁画/u);
  assert.match(answers.get('帮我查梦里的金牌。').tool, /环境":"梦境"[\s\S]*梦到拿到了金牌/u);
  assert.match(answers.get('那场戏的奖牌呢？').tool, /环境":"创作"[\s\S]*戏里/u);
  assert.match(answers.get('油画那件事不确定的记录呢？').tool, /待核对，不是事实[\s\S]*有原话但未确定/u);
  assert.doesNotMatch(answers.get('以前完成过纸灯塔吗？').tool ?? '', /千夏完成了纸灯塔/u);
  const vector = vectorStats();
  assert.ok(vector.query>indexed.query, 'real native profile used its existing synthetic vector service');
  assert.ok(vector.requests.some(row => row.some(text => text.includes('折纸船') || text.includes('现在喜欢喝茶'))));
  assert.ok(vector.rerank.length>0);
  const recentRerank = vector.rerank.slice(rerankAfterStale);
  assert.ok(recentRerank.every(row => row.every(text => !/(?:壁画|油画|白鹭|纸灯塔|金牌|银牌|月鹿)/u.test(text))),
    'other provenance and inactive claims must be excluded before rerank, not just before final chat');
  const beforeFailure = vectorStats();
  vectorFailure(true);
  try {await currentTeaOnly(offlineAsk);} finally {vectorFailure(false);}
  assert.equal(vectorStats().failures, beforeFailure.failures+1);
  const stopped = await q('configure', {revision: rev, settings: {enabled: false}});
  assert.equal(stopped.status, 200);
  const beforeDisabled = vectorStats().query;
  await currentTeaOnly(vectorOffAsk);
  assert.equal(vectorStats().query, beforeDisabled);
  return {syntheticOnly: true, paidCalls: 0, modelSwitch: true, topics: answers.size, actions, packets: packets.length,
    vectorModes: {stale: true, rebuild: true, offline503: true, disabled: true},
    typedQuote: true, fullClaimAndOriginal: true, scopeIsNew: true, recalledAfterRestart: true, retiredProofFiltered: true, vectorLoopback: vector.query>0};
}
