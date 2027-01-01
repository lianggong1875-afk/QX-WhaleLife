// Invoked by the pinned host's disposable --lifecycle fixture. Only the provider is simulated.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readdir, readFile, appendFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {extractDialogue} from '../continuity/extract.mjs';
import {QX_OWNER} from '../continuity/settings.mjs';

const sent = [], summaries = [], timings = [];
let bogusQuote = false;
export function elapsed(start, first, done) {
  timings.push({firstVisibleMs: first ? Math.round(first-start) : null, elapsedMs: Math.round(done-start)});
}
const marker = '沿着木栈道看见了金色的风铃';
export function capture(body, meter, res) {
  if (!body.messages[0].content.includes('第一人称') || !body.messages[1]?.content?.includes('"records":')) {
    sent.push({...meter, body: JSON.stringify(body.messages)});
    return false;
  }
  const records = JSON.parse(body.messages[1].content).records;
  assert.ok(records.length>0);
  summaries.push({records, input: meter.input, firstPerson: body.messages[0].content.includes('我是千星')});
  const diary = bogusQuote ? '千夏原话：「我已经签收蓝色雪人了。」' : '我听千夏说起湖边的风铃，还想和她再聊聊那里的水鸟。';
  const content = JSON.stringify({diary});
  if (body.stream) {
    res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(
      'data: '+JSON.stringify({choices: [{index: 0, delta: {content}, finish_reason: null}]})+'\n\n'+
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    return true;
  }
  res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({
    choices: [{message: {role: 'assistant', content}, finish_reason: 'stop'}]}));
  return true;
}

const rowLabel = (index, i) => '画展编号'+(1000+index*100+i)+'。';
export function makeRows(templates, index) {
  const rows = [], last = Date.now()-5000+index*1000;
  const noise = [{automated: true}, {delegated: true}, {role: 'tool'}, {kind: 'wake'},
    {type: 'plugin_context', role: 'background'}, {kind: 'summary'}, {kind: 'engineering_report'}, {kind: 'delivery_receipt'}, {kind: 'auto_diary'}];
  const places = ['坡下', '桥头', '树后', '拱门边', '长廊', '码头', '湖畔', '木屋', '田野', '山谷', '城角', '钟楼', '公园'];
  const colours = ['雾蓝', '银白', '枣红', '浅黄', '朱砂', '橘红', '蓝绿', '淡金', '茜紫', '粉白', '黛青'];
  const figures = ['画船', '寒鸦', '嫩柳', '小猫', '芦苇', '绣球', '菖蒲', '水鸟', '鸢尾', '毛竹', '莲花', '木桨', '蒲公英', '风筝', '湖石', '泥塑', '纸伞'];
  const subjects = ['透过白纱窗映在地板上', '拉长了河岸潮湿的影子', '在风里若隐若现', '和倒影一起消失在薄雾中',
    '与远处的雪松相互呼应', '留在画框的最左边', '让我想起夏天的散步'];
  let start;
  for (let i = 0; i<100; i++) {
    const role = i%2 ? 'assistant' : 'user', id = randomUUID();
    if (!i || role === 'user')start = id;
    const row = {...templates.find(x => x.role === role && x.type === 'message'), id, qx_turn: start, role,
      external_message_id: role === 'user' ? 'web_'+randomUUID().replaceAll('-', '') : undefined,
      ts: new Date(last+i*10).toISOString()};
    row.text = rowLabel(index, i)+(i === 0 ? (index ? '再聊聊我们上次讨论过的画画工具。' : marker+'。') :
      Array.from({length: 10}, (_, j) => {
        const n = index*1000+i*10+j;
        return places[n%places.length]+'的'+colours[n%colours.length]+figures[n%figures.length]+
          subjects[n%subjects.length]+'。';
      }).join(''));
    rows.push(row);
    for (const flags of noise)rows.push({...row, id: randomUUID(), text: 'QX_KNOWN_NOISE_'+i, ...flags});
  }
  return rows;
}

export async function exercise({data, upstream, stop, restart, q, session, context, save, send, workspaceModelQueries, unknownWindow}) {
  const policy = async budget => {
    const original = (await context()).policy;
    const result = await save({...original, diary_enabled: budget !== 0, history_enabled: true,
      budget_tokens: budget || 32768, compression_trigger_percent: 75, compression_target_percent: 45});
    assert.equal(result.status, 200);
  };
  const current = session();
  assert.equal((await q('lifeSettings', {settings: {revision: (await q('read')).body.life.revision,
    enabled: false, autoMemory: true, recallPaused: false, modelId: 'fixture-a', dailyAt: '23:59'}})).status, 200);
  await policy(0);
  await send('我们说好下周去湖边看白鹭。');
  await send('好呀');
  assert.equal((await context()).diary.count, 0);
  assert.ok((await q('search', {query: '白鹭'})).body.results.some(x => x.status === 'current'));
  assert.equal(summaries.length, 0);
  await stop();
  const memoryRoot = join(data, 'host', 'memory');
  const root = join(memoryRoot, 'sessions', current, 'episodes');
  const file = join(root, (await readdir(root)).find(name => name.endsWith('.jsonl')));
  const originals = await readFile(file, 'utf8'), templates = originals.trimEnd().split('\n').map(JSON.parse);
  const {Memory} = await import(pathToFileURL(join(upstream, 'core', 'memory.ts')).href);
  const {MemoryEngine} = await import(pathToFileURL(join(upstream, 'core', 'memory-engine.ts')).href);
  const engine = new MemoryEngine(new Memory(memoryRoot, {info() {}, error() {}, warn() {}}));
  await engine.settings(current, {...(await engine.state(current)).settings, daily_memory_tokens: 300000}, []);
  const add = async i => {
    const rows = makeRows(templates, i);
    const extracted = extractDialogue(rows, {source: 'whalelife', scope: QX_OWNER, sourceId: current, session: current});
    assert.deepEqual(extracted.filter(x => x.eligible).map(x => x.ref.rowId), rows.filter((_, i) => i%10 === 0).map(x => x.id));
    await appendFile(file, rows.map(r => JSON.stringify(r)).join('\n')+'\n');
  };
  await add(0);
  await restart('fixture-b');
  assert.equal(session(), current);
  const receive = async text => {
    await send(text);
    const wire = sent.at(-1);
    assert.ok(wire.body.includes(text));
    assert.ok(!wire.body.includes('QX_KNOWN_NOISE_'), 'non-dialogue reached chat');
    return wire;
  };
  const questionA = '先聊聊第一幅水鸟画。';
  const full = await receive(questionA);
  assert.ok(full.body.includes(marker));
  assert.ok(Array.from({length: 100}, (_, i) => rowLabel(0, i)).every(x => full.body.includes(x)),
    'no loss of ordinary speech in a full history');
  assert.equal(summaries.length, 0);
  await policy(65536);
  const large = await receive(questionA);
  assert.equal(summaries.length, 0, 'less than 75% of 64K');
  await policy(32768);
  const first = await receive(questionA);
  if (summaries.length !== 1) {
    const {policy, diary, context_estimate, qx_context} = await context();
    assert.fail(JSON.stringify({policy, diary, context_estimate, daily: qx_context?.daily, full: full.input, first: first.input}));
  }
  assert.ok(summaries[0].records.some(row => row.text.includes(marker)));
  assert.ok(first.input<large.input);
  const result = async() => {
    const {qx_context} = await context();
    assert.equal(qx_context.daily.result, 'written');
    assert.ok(qx_context.daily.recent >= 20 && qx_context.daily.recent <= 40);
    assert.ok(Date.parse(qx_context.daily.range?.start) <= Date.parse(qx_context.daily.range?.end));
    return qx_context.daily;
  };
  const firstPlan = await result();
  await stop();
  await add(1); await add(2);
  await restart('fixture-a'); await policy(65536);
  const second = await receive('接着聊昨天的画展。');
  assert.equal(summaries.length, 2, '64K: one additional write');
  const secondPlan = await result();
  const ids = summaries.flatMap(x => x.records.map(r => r.id));
  assert.equal(new Set(ids).size, ids.length, 'old summaries must not be re-summarized');
  assert.ok(summaries.every(x => x.firstPerson && !JSON.stringify(x.records).includes('QX_KNOWN_NOISE_')));
  assert.ok(!second.body.includes(marker), 'no direct marker in the compressed context');
  const summaryText = summaries.flatMap(x => x.records.map(r => r.text)).join('');
  assert.ok(Array.from({length: 300}, (_, i) => rowLabel(Math.floor(i/100), i%100)).every(x =>
    second.body.includes(x) || summaryText.includes(x)), 'all clean records reach either final chat or the actual writer');
  const question = '那句话的原文是什么？';
  workspaceModelQueries.set(question, '原话：木栈道');
  const answer = await send(question);
  assert.ok(answer.memoryReplies.some(r => r.includes(marker)), 'live tool should read a source behind two summaries');
  assert.ok(sent.at(-1).body.includes(marker), 'real continuation request did not receive the source');
  assert.ok(!sent.some(x => x.body.includes('QX_KNOWN_NOISE_')));
  await policy(32768);
  const long = '这是一份按画题排列的展品清单。'+Array.from({length: 1320}, (_, i) =>
    '展品「'+String.fromCharCode(0x4e00+i)+'」排在长廊东侧。').join('')+'最后这一幅还没有画完。';
  assert.ok(long.length <= 16000);
  await receive(long);
  assert.equal(summaries.length, 2, 'the current oversize input must not trigger futile diary work');
  const held = (await context()).qx_context.daily;
  assert.ok(held.fixed >= held.trigger);
  await unknownWindow();
  await receive('我说的是哪一幅？');
  const unknown = await context();
  assert.equal(unknown.qx_context.daily.input, null);
  assert.match(unknown.diary.notice, /容量/);
  assert.equal(summaries.length, 2, 'no automatic compaction with unknown model capacity');
  await restart('fixture-b');
  bogusQuote = true;
  const rejected = await receive('还有哪几件没完成？');
  const rejectedPlan = (await context()).qx_context.daily;
  assert.equal(summaries.length, 3, 'one attempt at a malformed handoff');
  assert.equal(rejectedPlan.result, 'failed');
  assert.ok(rejected.body.includes(long) && !rejected.body.includes('蓝色雪人'));
  const recovered = await receive('那就在这里停一停。');
  assert.equal(summaries.length, 3, 'a rejected attempt must not loop');
  assert.ok(!recovered.body.includes('蓝色雪人'));
  const journalDay = '2025-01-05', journal = new DatabaseSync(join(data, 'qx-memory.sqlite'));
  const entry = '我在游戏里安排了一次风车展览。'+Array.from({length: 28}, (_, i) =>
    '沿湖展位 '+(i+1)+' 需要留出一条路。').join('')+'最后我还是决定不举行了。';
  try {
    journal.prepare("INSERT INTO qx_private_diary VALUES(?,'saved',?,?)")
      .run(journalDay, entry, Date.parse(journalDay+'T12:00:00Z'));
  } finally {journal.close();}
  const journalQuestion = '那篇 '+journalDay+' 的日记最后决定了什么？';
  workspaceModelQueries.set(journalQuestion, journalDay+' 日记');
  const journalTurn = await send(journalQuestion);
  assert.ok(!sent.at(-2).body.includes('沿湖展位') && sent.at(-2).body.includes('全文较长'));
  assert.ok(journalTurn.memoryReplies.some(r => r.includes(entry)));
  assert.equal(summaries.length, 3);
  assert.ok((await readFile(file, 'utf8')).startsWith(originals));
  const inputs = [...sent, ...summaries].map(x => x.input);
  return {syntheticOnly: true, window: 1000000, inputs: [full, large, first, second].map(x => x.input),
    plans: [firstPlan, secondPlan], summaries: summaries.slice(0, 2).map(x => x.records.length), originalRead: true,
    fabricatedQuoteRejected: true, stoppedAfterFailure: true, unabridgedDiary: true,
    rows: 3000, noise: 2700, leaked: 0, falseDrops: 0, unknownWindow: true, oversizeHeld: true, timings,
    chatRequests: sent.length, maintenance: summaries.length, estimatedTotal: inputs.reduce((a, b) => a+b, 0),
    estimatedPeak: Math.max(...inputs), providerUsage: null, paidCost: null, cacheHit: null};
}
