// Node 24: node continuity/tests/handoff-native.probe.mjs /absolute/whalelife
// The real pinned Sessions, Memory, MemoryEngine and writeDiary run against
// an ephemeral archive. Only the provider is a deterministic in-process fixture.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {openHandoffs} from '../handoff.mjs';
import {createHandoffDecorator} from '../handoff-host.mjs';
import {installPrivateTurnGate} from '../turn-scope.mjs';
import {QX_OWNER} from '../settings.mjs';

const upstream = process.argv[2];
assert.ok(isAbsolute(upstream ?? ''), 'Pass the absolute path of the owned WhaleLife checkout');
const path = name => join(upstream, 'core', name+'.ts');
process.env.QX_RUNTIME_ROOT ??= resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const load = name => import(pathToFileURL(path(name)).href);
const {Memory} = await load('memory');
const {MemoryEngine, estimateTokens} = await load('memory-engine');
const {Sessions} = await load('session');
const {contextPolicy} = await load('session-context');
const {writeDiary, diaryContext} = await load('memory-diary');
const {diarySourceRevision} = await load('memory-diary-state');
const {collectTimes} = await load('time');

const session = 'web_'+'7'.repeat(32);
const origin = {channel: 'web', platform: '控制台', plugin: 'core'};
const route = {channel: 'web', account: 'local', peer: session, persona: 'qx', permission: 'off', origin};
const root = await mkdtemp(join(tmpdir(), 'qx-aixi-diary-'));
const notices = [], requests = [], answers = [], excluded = new Set();
const state = {mode: 'guarded', revision: 1, budget: 230};
const read = () => ({...state, exclude: rows => rows.filter(r => excluded.has(r.ref.rowId)).map(r => ({id: r.id}))});
const talk = (i, role, text) => ({id: 'fictional_'+i, type: 'message', role, text, session, channel: 'web', account: 'local', peer: session,
  persona_id: 'qx', persona_revision: 'demo', origin: {...origin, action: role === 'user' ? '接收消息' : '生成回复'},
  ts: new Date(1730000000000+i*1000).toISOString()});
const dshEcho = '那只云雀的银色铃铛卡在第十七格啦。';
const dsh = [talk(900, 'user', '看看那边有消息了吗？'),
  {id: 'ticket', ts: '2024-10-27T03:48:20.500Z', type: 'tool', name: 'qx_dsh_handoff', origin: {plugin: 'qx-life'}, session, peer: session, account: 'local',
    channel: 'web', persona_id: 'qx', ok: true, result: {id: 'synthetic', status: 'succeeded'}, transient: true},
  talk(901, 'assistant', dshEcho)];
const lines = ['我记得千夏看到了桂花树。', '我提议带蓝伞，千夏还没决定，想晚上出去走走。', '我听千夏讲起白鹭。'];
let failing = false, lateWithdraw = false, fixture;
async function boot(store = 'mem', policy = {diary_enabled: true, compression_trigger_percent: 65, compression_target_percent: 35}) {
  const db = new DatabaseSync(join(root, store+'.sqlite'));
  const ledger = openHandoffs(db, QX_OWNER);
  const logger = {info() {}, warn() {}, error() {}};
  const memory = new Memory(join(root, store), logger);
  await memory.init();
  await memory.saveSessionMeta(session, {name: 'Synthetic'});
  await memory.currentSession({id: session});
  const engine = new MemoryEngine(memory);
  await engine.settings(session, {...(await engine.state(session)).settings, daily_memory_tokens: 300000}, []);
  const config = {
    providers: [{id: 'local', protocol: 'openai-compatible', base_url: 'https://unused.invalid/v1'}],
    models: [{id: 'offline', provider: 'local', model: 'fixture', type: 'chat', enabled: true, context_window: 13500, parameters: {max_tokens: 512}}],
    model_bindings: {chat: 'offline'}, personas: {qx: {name: '千星', file: 'persona.md', provider: 'local'}},
    channels: {web: {persona: 'qx', permission: 'off'}},
    memory: {root: store, ...policy},
  };
  const services = {memory, memoryEngine: engine, tools: {list: () => []}, logger, toolOrder: {},
    llm: {async chat(request, order) {
      const diary = !order;
      const result = {finish_reason: 'stop', toolCalls: [], usage: {prompt_tokens: 100, completion_tokens: 15}};
      if (!diary) {
        assert.equal(order, services.toolOrder);
        answers.push(structuredClone(request.messages));
        return {...result, text: '在呢。'};
      }
      requests.push(structuredClone(request.messages));
      if (lateWithdraw)excluded.add('fictional_200');
      return {...result, text: JSON.stringify({diary: failing ? '运行 node pickup.js 并读取最近40句。' : lines[Math.min(requests.length-1, 2)]})};
    }}};
  const sessions = new Sessions(root, config, services);
  const decorateSession = createHandoffDecorator({read, record: r => notices.push(r), ...ledger});
  const stop = installPrivateTurnGate({sessions, llm: services.llm, toolOrder: services.toolOrder},
    {enabled: () => true, decorateSession, contextPolicy});
  const enter = () => {const turn = {sessionId: session, referenceAllowed: true, policy: contextPolicy(config.memory),
    signal: new AbortController().signal};
    const scoped = decorateSession(sessions, turn).services;
    assert.equal(scoped.llm, services.llm, 'normal conversation must never acquire the diary facade');
    return {scoped, turn};
  };
  return {memory, engine, ledger, enter, chat: text => sessions.chat(session, text, () => {}, undefined, 'qx', route),
    async close() {stop(); await sessions.close(); await memory.queue; db.close();}};
}
async function seed(offset) {
  const rows = [];
  for (let i = 0; i<16; i++) {
    if (i === 4 && !offset)for (const record of dsh) {rows.push(record); await fixture.memory.appendEvent(record);}
    const role = i%2 ? 'assistant' : 'user';
    let text = role === 'user' ? '河堤边新栽的桂花树开了花，晚风里有一点甜味。'.repeat(19) :
      '往回走的时候，还可以看看桥边那几棵老树。'.repeat(19);
    if (i === 0 && offset === 0)text = '先运行 node pickup.js，再读最近 40 句。PICKUP_LEAK';
    if (i === 1 && offset === 0)text = '这是工程报告：ENGINEERING_LEAK';
    if (i === 2 && offset === 0)text = '这一条已被撤回。RETIRED_LEAK';
    if (i === 3 && offset === 0)text = 'TOOL_LEAK';
    if (i === 4 && offset === 0)text = '我只提了那排桂花，没有说自己已经看见。';
    if (i === 0 && offset === 100)text = '今晚想去钟楼。';
    if (i === 1 && offset === 100)text = '我建议山上看星星。';
    if (i === 2 && offset === 100)text = '先前的计划取消。'+('沿河的风凉了。'.repeat(45))+'但我还没同意去钟楼，今晚不去。';
    if (i === 3 && offset === 100)text = '我建议带蓝伞。';
    if (i === 4 && offset === 100)text = '明天再弄吧，今晚想出去走走。';
    const row = talk(offset+i, role, text);
    if (i === 3 && offset === 0)Object.assign(row, {type: 'message', role: 'tool', result: {text: 'OPAQUE_TOOL_LEAK'}});
    rows.push(row); await fixture.memory.appendEvent(row);
  }
  return rows;
}
const data = request => JSON.parse(request[1].content).records;
const joined = records => records.map(row => row.text).join('');
const checkpointFrame = messages => messages.find(m => m.role === 'system' && m.content.includes('【长期日记'))?.content
  .split('【长期日记')[1].split(/【当前会话独立事实|【主干时间】/u)[0];
async function readView() {
  const {scoped, turn} = fixture.enter();
  const rows = await scoped.memoryEngine.contextRows(session);
  const context = await diaryContext(scoped.memoryEngine, session, 'session', rows);
  return {context, turn};
}
try {
  await writeFile(join(root, 'persona.md'), '我是千星，这是合成测试。', {flag: 'wx'});
  fixture = await boot();
  excluded.add('fictional_2');
  const seeded = await seed(0);
  const prior = dsh.filter(r => r.type === 'message');
  const staleDiary = {version: 1, id: 'unscoped_dsh', session, scope: 'session',
    text: '旧日记也提过这枚小铃铛。', source_ids: prior.map(r => r.id), source_revision: diarySourceRevision(prior),
    created_at: new Date().toISOString(), time_range: collectTimes(undefined, prior).time_range};
  await assert.rejects(fixture.engine.commitDiary(session, staleDiary), /日记来源/u);
  await fixture.chat('聊聊岸边的树吧。');
  if (!requests.length)console.log({diary: (await fixture.engine.state(session)).diary_failures, notice: notices, historyLength: JSON.stringify(answers).length, answers: answers.length});
  assert.equal(requests.length, 1, 'host occupation should trigger the first real diary call');
  assert.equal(answers.length, 1);
  assert.equal(notices.length, 1);
  assert.ok(notices[0].receipt);
  assert.ok(notices[0].selected>notices[0].approved);
  assert.doesNotMatch(JSON.stringify(requests[0]), /LEAK|pickup\.js|tool_calls/iu);
  assert.ok(data(requests[0]).every(x => x.channel === 'desktop' && ['user', 'assistant'].includes(x.role)));
  assert.match(JSON.stringify(answers[0]), /我只提了那排桂花，没有说自己已经看见/);
  assert.ok(!JSON.stringify(answers[0]).includes(lines[0]));
  const firstState = await fixture.engine.state(session);
  const first = firstState.diaries[0];
  assert.equal(first.text, lines[0]);
  assert.equal(firstState.daily.diary, estimateTokens(lines[0]));
  assert.equal(firstState.daily.reserved, 0);
  assert(!dsh.some(r => first.source_ids.includes(r.id)));
  assert(!JSON.stringify(requests[0]).includes(dshEcho));
  assert.ok(first.source_ids.includes('fictional_0'), 'original user turn retained as covered evidence');
  assert.ok(!first.source_ids.includes('fictional_3'), 'a tool message stays in the original file, outside the diary source graph');
  assert.deepEqual((await fixture.memory.readSession(session)).slice(0, seeded.length), seeded);
  await fixture.close(); fixture = null;
  fixture = await boot();
  const secondSeed = await seed(100);
  await fixture.chat('歇会儿，继续刚才的话题。');
  if (requests.length !== 2)console.log({diary: (await fixture.engine.state(session)).diary_failures, notice: notices, historyLength: JSON.stringify(answers).length, answers: answers.length});
  assert.equal(requests.length, 2, 'one real writer call per occupied cycle, no recursive compactor');
  assert.equal(answers.length, 2);
  assert.equal(notices.length, 2);
  const second = data(requests[1]);
  assert.doesNotMatch(joined(second), /今晚想去钟楼|PICKUP_LEAK|千夏看到了桂花树/);
  assert.ok(second.some(r => r.id === 'fictional_102' && r.text === secondSeed[2].text), 'long reversal must be intact');
  assert.ok(second.some(r => r.id === 'fictional_104' && r.text === secondSeed[4].text));
  const after = await fixture.engine.state(session);
  assert.equal(after.diaries.length, 2);
  assert.deepEqual(after.diaries[0], first);
  assert.equal(after.diaries[1].text, lines[1]);
  assert.ok(after.diaries[1].source_ids.every(id => !first.source_ids.includes(id)));
  assert.equal(fixture.ledger.list({session}).length, 2);
  await fixture.close(); fixture = null;
  fixture = await boot();
  const {context, turn} = await readView();
  assert.equal(context.entries.length, 2);
  assert.match(context.entries[1].text, /今晚想出去走走/);
  assert.ok(turn.handoff.valid());
  const sealed = checkpointFrame(answers[1]);
  assert.ok(sealed?.includes("没有说自己已经看见") && sealed.includes("今晚想出去走走"));
  assert.ok(!sealed.includes(lines[0]) && !sealed.includes(lines[1]));
  for (const text of ['先取消蓝鲸基地的合成排期。', '我取消之前带蓝伞的打算，今晚改带绿伞。']) {
    await fixture.chat(text);
    const wire = answers.at(-1);
    assert.equal(checkpointFrame(wire), sealed, 'new user remarks are not a revision of already covered originals');
    assert.ok(wire.at(-1).role === 'user' && wire.at(-1).content.includes(text), 'current correction stays verbatim');
    assert.doesNotMatch(JSON.stringify(wire), /RETIRED_LEAK|PICKUP_LEAK/u);
    assert.ok(!wire.some(message => message.content === secondSeed[2].text), 'covered original is not restored to automatic context');
    assert.equal(requests.length, 2, 'ordinary old-topic follow-ups must not call another writer');
  }
  await fixture.close(); fixture = null;
  fixture = await boot();
  const persisted = (await readView()).context.entries;
  assert.equal(persisted.length, 2);
  assert.deepEqual(persisted.map(d => d.source_revision), [first.source_revision, after.diaries[1].source_revision]);
  assert.match(persisted[1].text, /今晚想出去走走/);
  const receipt = fixture.ledger.list({session})[0];
  const checked = (await readView()).turn;
  assert.ok(receipt.refs.some(r => r.ref.rowId === 'fictional_104' && r.role === 'user' && r.channel === 'desktop'));
  assert.doesNotMatch(JSON.stringify(receipt), /走走|蓝伞|桂花树/);
  fixture.ledger.revoke(receipt.id);
  assert.equal(checked.handoff.valid(), false);
  assert.doesNotMatch((await readView()).context.entries[1].text, /出去走走|蓝伞/);
  await fixture.chat('接着聊眼下的天气。');
  const revokedWire = answers.at(-1);
  assert.doesNotMatch(checkpointFrame(revokedWire), /出去走走|蓝伞/);
  assert.ok(!revokedWire.some(message => message.content === secondSeed[2].text), 'revoked projection must not reclaim covered originals');
  fixture.ledger.restore(receipt.id);
  assert.equal(checked.handoff.valid(), true);
  excluded.add('fictional_104');
  assert.equal(checked.handoff.valid(), false);
  assert.doesNotMatch((await readView()).context.entries[1].text, /出去走走|蓝伞/);
  excluded.delete('fictional_104');
  const rows = [talk(200, 'user', '这次提起的是白鹭。'.repeat(28)), talk(201, 'assistant', '我听见了。'.repeat(22))];
  for (const row of rows)await fixture.memory.appendEvent(row);
  const write = async() => {
    const {scoped, turn} = fixture.enter();
    return writeDiary({services: scoped, id: session, scope: 'session', rows, provider: {model: 'offline'}, outputTokens: 512,
      limit: 13500, signal: turn.signal});
  };
  failing = true;
  assert.equal((await write()).status, 'failed');
  assert.equal((await write()).status, 'paused');
  assert.equal(fixture.ledger.list({session}).length, 2);
  await fixture.engine.retryDiary(session, 'session'); failing = false; lateWithdraw = true;
  assert.equal((await write()).status, 'failed');
  assert.equal(fixture.ledger.list({session}).length, 2);
  lateWithdraw = false; excluded.delete('fictional_200');
  await fixture.engine.retryDiary(session, 'session');
  assert.equal((await write()).status, 'written');
  assert.equal((await fixture.engine.state(session)).diaries.length, 3);
  assert.equal(fixture.ledger.list({session}).length, 3);
  assert.equal((await write()).status, 'failed');
  assert.equal(requests.length, 5, 'duplicate attempt must not call the provider again');
  assert.equal(fixture.ledger.list({session}).length, 3);
  assert.equal((await fixture.engine.state(session)).diaries.length, 3);
  // An older host could also summarize a work reply and a real life event together.
  const adjacent = talk(999, 'user', '周五要去茶馆听评书。');
  await fixture.memory.appendEvent(adjacent);
  const mixed = [...prior, adjacent];
  const legacy = {...staleDiary, source_ids: mixed.map(r => r.id), source_revision: diarySourceRevision(mixed),
    time_range: collectTimes(undefined, mixed).time_range};
  const stock = await import(pathToFileURL(path('memory-engine')).href+'?stock-dsh-fixture');
  // Seed a pre-upgrade state directly: the current writer rightly rejects mixed sources.
  const legacyState = await fixture.engine.state(session);
  legacyState.diaries.push(legacy);
  await writeFile(join(fixture.memory.root, 'sessions', session, 'knowledge', 'state.json'), JSON.stringify(legacyState));
  const original = await fixture.memory.readSession(session);
  await fixture.close(); fixture = null;
  fixture = await boot();
  const reviewed = await readView();
  assert.equal(reviewed.context.invalid, 1);
  assert.equal(reviewed.context.entries.length, 3);
  assert.deepEqual((await fixture.engine.state(session)).diaries.at(-1), legacy);
  assert.deepEqual(await fixture.memory.readSession(session), original);
  assert.ok(reviewed.context.remaining.some(r => r.id === adjacent.id));
  await fixture.chat('刚才说到哪儿了？');
  assert.ok(JSON.stringify(answers.at(-1)).includes(adjacent.text));
  assert(!JSON.stringify([...requests, ...answers]).includes(legacy.text));
  assert(!JSON.stringify([...requests, ...answers]).includes(dshEcho));
  assert(!JSON.stringify([...requests, ...answers]).includes('看看那边有消息了吗？'));
  assert.ok((await fixture.memory.readSession(session)).some(r => r.text === dshEcho));

  // Exercise existing legacy short checkpoint consumption, on a separate native archive.
  const oldPolicy = {memory_mode: 'legacy', history_scope: 'session', include_summary: true, long_term_enabled: false, budget_tokens: 8000};
  await fixture.close(); fixture = null;
  fixture = await boot('legacy', oldPolicy);
  const before = talk(899, 'user', '早起喝茶时，我把窗户留了一条缝。');
  const half = '听见陶瓷碟响了一下，', suffix = '门口那棵杏树的花差不多开了。';
  const afterDsh = talk(902, 'assistant', half+suffix);
  const raw = [before, ...dsh, afterDsh];
  for (const row of raw)await fixture.memory.appendEvent(row);
  const key = 'p_'+createHash('sha256').update(session+':session').digest('hex').slice(0, 40);
  const shortKey = 's_'+key.slice(2);
  const oldShort = '原来那个小东西停在十七号格子。';
  const oldLong = '另一份旧存档提到去十七号格找小铃。';
  const basis = {covered: 4, last_id: afterDsh.id, last_offset: 0};
  const previous = new stock.MemoryEngine(fixture.memory);
  await previous.commitSummary(session, shortKey, {...basis, mode: 'short', start_id: before.id, text: oldShort});
  await previous.commitSummary(session, key, {...basis, mode: 'long', text: oldLong});
  await fixture.memory.writeSummary(shortKey, oldShort, session);
  assert.equal(await previous.readSummary(session, shortKey), oldShort);
  await fixture.close(); fixture = null;
  fixture = await boot('legacy', oldPolicy);
  await fixture.engine.recoverSummaries();
  assert.deepEqual(await fixture.memory.readSession(session), raw);
  assert.equal(await fixture.engine.readSummary(session, shortKey), oldShort, 'raw short checkpoint is still readable');
  assert.equal(await fixture.engine.readSummary(session, key), oldLong, 'raw long checkpoint is still readable');
  await fixture.chat('早上好。');
  let wire = JSON.stringify(answers.at(-1));
  assert.ok(!wire.includes(oldLong) && !wire.includes(dshEcho));
  assert.ok(!wire.includes(oldShort), 'old short checkpoint covered excluded DSH rows, despite unchanged endpoints');
  assert.ok(wire.includes(before.text) && wire.includes(afterDsh.text), 'ordinary life source remains available');
  const cleanBefore = '早饭时，我记得窗子开了一小条缝。';
  await fixture.engine.commitSummary(session, shortKey, {mode: 'short', start_id: before.id, last_id: before.id, last_offset: 0, covered: 1, text: cleanBefore});
  await fixture.chat('你在听吗？');
  assert.ok(JSON.stringify(answers.at(-1)).includes(before.text), 'covered original stays grounded');
  assert.ok(!JSON.stringify(answers.at(-1)).includes(cleanBefore));
  assert.equal((await fixture.engine.state(session)).summaries[shortKey].text, cleanBefore, 'old generated checkpoint remains readable');
  const cleanAcross = '我闻到了清早窗外的杏花。';
  await fixture.engine.commitSummary(session, shortKey, {...basis, mode: 'short', start_id: before.id,
    last_offset: [...half].length, covered: 1, text: cleanAcross});
  await fixture.close(); fixture = null;
  fixture = await boot('legacy', oldPolicy);
  await fixture.chat('讲讲今早吧。');
  wire = JSON.stringify(answers.at(-1));
  assert.ok(wire.includes(before.text) && wire.includes(afterDsh.text) && !wire.includes(cleanAcross), 'matching partial checkpoint keeps original text whole');
  assert.equal((await fixture.engine.state(session)).summaries[shortKey].text, cleanAcross);
  assert.ok(!wire.includes(oldShort) && !wire.includes(oldLong) && !wire.includes(dshEcho));

  console.log(JSON.stringify({ok: true, upstream: '1e68207', nativeCycles: 2, reopens: 4, legacyReopens: 2, stableCheckpoint: true,
    dshAssistantExcluded: true, staleDshDiaryRejected: true, originalDshArchivePreserved: true,
    staleLegacySummaryExcluded: true, cleanLegacyCheckpointsPreserved: true,
    recentCorrectionVerbatim: true, explicitRevocationNoRawReclaim: true, originalCoverage: true,
    inputFiltered: true, lateRevokeBlocked: true, faultRetries: true, provider: 'synthetic', external: 0}));
} finally {
  await fixture?.close();
  await rm(root, {recursive: true, force: true});
}
