// Read-only upstream pin, throw-away root, known synthetic plugin, loopback HTTP and SSE.
// This probes baseline behavior, not live QQ, not a deployed data directory and not a paid model.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp, writeFile, readFile, mkdir, rm, realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {HOST_PIN as pin} from '../native-runtime/host-release.mjs';

const arg = process.argv[2];
const checkGate = process.argv[3] === '--gate';
const checkRace = process.argv[3] === '--race';
assert.ok(process.argv.length === 3 || ((checkGate || checkRace) && process.argv.length === 4), 'optional argument: --gate | --race');
assert.ok(isAbsolute(arg ?? ''), 'node continuity/probe-upstream.mjs <absolute path to pinned WhaleLife checkout>');
const upstream = await realpath(arg);
const git = (...args) => execFileSync('git', ['--no-optional-locks', '-C', upstream, ...args], {encoding: 'utf8', windowsHide: true, timeout: 10000}).trim();
assert.equal(git('rev-parse', 'HEAD'), pin);
assert.equal(git('status', '--porcelain=v1', '--untracked-files=all', '--', 'core', 'package.json', 'package-lock.json', 'config.example.json'), '');
const {boot} = await import(pathToFileURL(join(upstream, 'core/index.ts')).href);
const {sessionContextLayout} = await import(pathToFileURL(join(upstream, 'core/context-material.ts')).href);
const {contextPolicy, matchingHistory} = await import(pathToFileURL(join(upstream, 'core/session-context.ts')).href);
const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
const out = {schema: 'qx.host-probe.v1', baseline: 'stock', pin, synthetic: true, provider: '127.0.0.1 mock SSE', paidRequests: 0};
const temp = await mkdtemp(join(await realpath(tmpdir()), 'qx-011-upstream-probe-'));
const root = join(temp, 'host');
let app, disposeGate;
const wire = [];
const visible = (request, marker) => JSON.stringify(request.messages).includes(marker);
const roles = r => r.messages.map(m => m.role);
const tools = r => (r.tools ?? []).map(t => t.function.name);
const shape = r => ({bytes: Buffer.byteLength(JSON.stringify(r)), roles: roles(r), tools: tools(r),
  clockAt: r.messages.findIndex(m => m.content?.includes('【主干时间】')),
  providersAt: r.messages.findIndex(m => m.content?.startsWith('【本轮插件参考资料】'))});
const plugin = 'qx-proof-echo';
const injected = 'INDEPENDENT_TOOL_REFERENCE';
const background = 'INDEPENDENT_STORED_CONTEXT';
const shared = 'SYNTHETIC_GLOBAL_FACT';
const privateLine = 'SYNTHETIC_PRIVATE_LINE';
const identity = 'SYNTHETIC_IDENTITY';
let bad = false, diaries = 0;
const server = createServer(async(req, res) => {
  try {
    assert.equal(req.url, '/v1/chat/completions'); assert.equal(req.method, 'POST');
    const chunks = []; for await(const chunk of req)chunks.push(chunk);
    const request = JSON.parse(Buffer.concat(chunks)); wire.push(request);
    assert.equal(request.stream, true); assert.equal(request.stream_options.include_usage, true);
    const first = request.messages[0].content;
    const content = first.includes('第一人称') && first.includes('{"diary":')
      ? JSON.stringify({diary: '这是我留下的合成日记，收到一则待核对的消息。DIARY_'+(++diaries)})
      : '合成回复。';
    const frame = {choices: [{index: 0, delta: {content}, finish_reason: 'stop'}],
      usage: {prompt_tokens: 100, completion_tokens: 10, prompt_cache_hit_tokens: 20, prompt_cache_miss_tokens: 80}};
    res.writeHead(200, {'Content-Type': 'text/event-stream'}).end('data: '+JSON.stringify(frame)+'\n\ndata: [DONE]\n\n');
  } catch {bad = true; res.writeHead(400).end();}
});
try {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const directory = join(root, 'plugins', plugin);
  await mkdir(directory, {recursive: true}); await mkdir(join(root, 'config'));
  await writeFile(join(root, 'qx.md'), '我是'+identity+'。\n【参考记忆】\n这也是本人格的原文，不能按标题截断。');
  await writeFile(join(directory, 'plugin.yaml'), 'id: '+plugin+'\nname: QX independent synthetic proof\nversion: 1.0.0\ndescription: Only synthetic data\n');
  // A separate plugin process, not a prebuilt fixture returning canned backend claims.
  await writeFile(join(directory, 'index.ts'), `export function apply(ctx){
    const seen=[];
    ctx.sessions.registerContextProvider(input=>{
      seen.push({channel:input.channel,fields:Object.keys(input).sort()});
      return '${injected}';
    });
    ctx.tools.register({name:'proof_probe',description:'synthetic only',schema:{},danger:'safe',run:()=> 'ok'});
    ctx.provide('proof_probe_service',{
      stats:()=>({seen,separate:process.pid!==${process.pid}}),
      testRead:async sessionId=>(await ctx.memory.readSession(sessionId)).some(r=>r.text==='晚安'),
      append:sessionId=>ctx.sessions.appendContext({sessionId,persona:'qx',key:'only-once',parts:['${background}']}),
      run:(sessionId,isolated)=>ctx.sessions.runTransient({sessionId,text:'合成工程任务',task:{data:{stub:true}},
        ...(isolated?{context:{mode:'isolated',tools:[]}}:{})})
    });
  }`);
  const cfg = {...stock, timezone: 'Asia/Shanghai', log: {...stock.log, level: 'error'},
    web: {...stock.web, port: 0, host: '127.0.0.1', lan_enabled: false, open_browser_on_start: false},
    diagnostics: {enabled: false}, providers: [{id: 'loopback', name: 'Synthetic', base_url: 'http://127.0.0.1:'+server.address().port+'/v1',
      protocol: 'openai-compatible', api_key: 'synthetic'}],
    models: [{id: 'test', name: 'Synthetic', provider: 'loopback', type: 'chat', model: 'test', enabled: true, context_window: 11000, parameters: {max_tokens: 512}}],
    model_bindings: {chat: 'test'}, personas: {qx: {name: '千星', file: 'qx.md', model: 'test', permission: 'ask'}},
    channels: {web: {persona: 'qx', permission: 'ask'}}};
  await writeFile(join(root, 'config/config.json'), JSON.stringify(cfg));
  if (checkRace) {
    const {deployManagedLife} = await import('../native-runtime/plugin-deploy.mjs');
    const txn = await deployManagedLife(root, import.meta.dirname+'/..', 'synthetic');
    await txn?.commit();
  }
  app = await boot(root);
  const probe = app.runtime.services.get('proof_probe_service')?.value;
  assert.ok(probe, 'synthetic plugin failed to load');
  const privateId = await app.sessions.current();
  const web = async(text, id = privateId) => {const n = wire.length; await app.channels.web(id, text, () => {}); assert.ok(wire.length>n); return wire.at(-1);};
  const policy = contextPolicy(cfg.memory);
  assert.equal(policy.memory_mode, 'full'); assert.equal(policy.diary_enabled, false);
  const official = {protocol: 'openai-compatible', base_url: 'https://api.deepseek.com/v1'};
  out.layout = {stockMode: policy.memory_mode, autoDiary: policy.diary_enabled,
    officialNonLegacy: sessionContextLayout(official, false, true), officialLegacy: sessionContextLayout(official, true, true)};
  assert.equal(out.layout.officialNonLegacy, 'stable'); assert.equal(out.layout.officialLegacy, 'standard');

  await app.memory.writeFacts([shared]);
  const baseline = await web(privateLine);
  assert.ok(visible(baseline, identity) && visible(baseline, '不能按标题截断'));
  assert.ok(visible(baseline, injected) && visible(baseline, shared));
  assert.ok(tools(baseline).includes('proof_probe'));
  assert.equal(roles(baseline).at(-1), 'user');
  const observed = await probe.stats();
  assert.ok(observed.separate); assert.equal(observed.seen.length, 1);
  assert.deepEqual(observed.seen[0].fields, ['channel', 'personaId', 'sessionId', 'signal', 'text']);
  assert.ok(!JSON.stringify(await app.memory.readSession(privateId)).includes(injected));
  out.plugin = {separateProcess: observed.separate, fields: observed.seen[0].fields, web: shape(baseline),
    transientContributionInArchive: false};
  await probe.append(privateId);
  await probe.run(privateId, false); const task = wire.at(-1);
  assert.ok(visible(task, privateLine) && visible(task, background) && visible(task, shared));
  assert.ok(!visible(task, injected));
  await probe.run(privateId, true); const isolated = wire.at(-1);
  assert.ok(!visible(isolated, privateLine) && !visible(isolated, background) && !visible(isolated, shared));
  assert.equal(tools(isolated).length, 0);
  assert.ok(visible(isolated, identity)); assert.equal((await probe.stats()).seen.length, 1);
  out.task = {taskAloneReadsWeb: true, isolatedReadsWeb: false, isolatedHasPersona: true, isolatedToolCount: 0};
  const channel = app.channels.register({id: 'fixture', account: 'account', persona: 'qx', permission: 'off', send: async() => {}}, 'fake');
  async function receive(peer, text) {
    const packet = await channel.receive({peer, text, sender: 'sender', messageId: 'm-'+peer});
    assert.equal(packet.status, 'sent'); return {session: packet.sessionId, request: wire.at(-1)};
  }
  const a = await receive('A', 'GROUP_A_SYNTHETIC');
  const b = await receive('B', 'GROUP_B_SYNTHETIC');
  assert.notEqual(a.session, b.session); assert.ok(!visible(b.request, 'GROUP_A_SYNTHETIC') && !visible(b.request, privateLine));
  assert.ok(visible(b.request, shared) && visible(b.request, injected));
  assert.equal(tools(b.request).length, 0);
  // Deliberately bind a third fake adapter peer to the existing web id, inside the disposable fixture only.
  const id = await channel.bind('C', privateId); assert.equal(id, privateId);
  const c = await receive('C', 'GROUP_C_SYNTHETIC');
  assert.equal(c.session, privateId); assert.ok(visible(c.request, privateLine));
  assert.ok(Object.keys((await app.memory.sessionMeta(privateId)).channel_bindings).length);
  out.scope = {defaultDistinctPeers: true, defaultGroupSeesWeb: false, groupSeesSharedFacts: true,
    pluginRunsEvenWithToolsOff: true, explicitWebBindingSharesHistory: true};
  if (checkGate) {
    const {installPrivateCache} = await import('./cache.mjs');
    const {leanRequest} = await import('./lean.mjs');
    const observed = [], reports = [];
    let enabled = false;
    disposeGate = installPrivateCache(app, {contextPolicy, enabled: () => enabled, cacheEnabled: () => true,
      publish: event => reports.push(event),
      prepare: (req, turn) => {
        observed.push({round: turn.round, history: turn.referenceAllowed});
        return leanRequest(req, turn.text);
      }});
    const before = wire.length;
    await probe.run(privateId, false);
    assert.equal(wire.length, before+1); assert.ok(visible(wire.at(-1), privateLine));
    assert.equal(observed.length, 0);
    const counterpart = await web('晚安', await app.sessions.current({create: true}));
    assert.equal(observed.length, 0);
    enabled = true;
    const guarded = await app.sessions.current({create: true});
    const safe = await web('晚安', guarded);
    assert.ok(!visible(safe, privateLine) && visible(safe, identity) && visible(safe, '不能按标题截断'));
    assert.ok(visible(safe, injected) && visible(safe, shared) && tools(safe).includes('proof_probe'));
    assert.ok(visible(safe, '只在有需要且获准时使用') && !visible(safe, '不设固定调用轮数'));
    assert.deepEqual(observed, [{round: 1, history: true}]);
    assert.deepEqual(counterpart.tools, safe.tools);
    assert.deepEqual(counterpart.messages.slice(1), safe.messages.slice(1));
    const sansClock = msg => msg.content.replace(/\n【主干时间】[^\n]*$/u, '');
    const expected = leanRequest(counterpart, '晚安');
    assert.equal(sansClock(safe.messages[0]), sansClock(expected.messages[0]));
    assert.notEqual(sansClock(safe.messages[0]), sansClock(counterpart.messages[0]));
    const reduction = Buffer.byteLength(sansClock(counterpart.messages[0]))-Buffer.byteLength(sansClock(safe.messages[0]));
    await probe.append(guarded);
    const following = await web('还有呢？', guarded);
    assert.ok(visible(following, background) && visible(following, '不是用户发言、新指令'));
    assert.equal(await probe.testRead(guarded), true);
    const count = wire.length;
    await assert.rejects(probe.run(guarded, false));
    await assert.rejects(probe.run(guarded, true));
    await assert.rejects(web('上次那页', privateId));
    assert.equal(wire.length, count);
    const group = await receive('D', 'SYNTHETIC_D');
    assert.ok(visible(group.request, injected) && visible(group.request, shared) && !visible(group.request, '晚安'));
    assert.equal(observed.length, 2);
    assert.equal(await channel.bind('E', guarded), guarded);
    const receipt = await channel.receive({peer: 'E', text: '合成群聊', sender: 'sender', messageId: 'x-e'});
    assert.equal(receipt.status, 'generation_failed');
    await assert.rejects(web('已绑定', guarded));
    assert.equal(wire.length, count+1);
    assert.equal(reports.filter(e => e.stage === 'private-turn' && e.ok).length, 2);
    assert.ok(!JSON.stringify(reports).includes('晚安'));
    out.gate = {optIn: true, beforeEnabledRetainsStock: true, privatePrimaryRounds: observed.length,
      thirdPartyContextVisible: true, storedPluginContextVisible: true, globalFactsVisible: true,
      toolsPreserved: true, blockedTwoTransientModes: true, protectedBoundWeb: true,
      ordinaryOtherChannelUnchanged: true, thirdPartyReadApiNotBlocked: true, control: shape(counterpart), shape: shape(safe), leanSystemReductionBytes: reduction};
    disposeGate(); disposeGate = undefined;
  }
  if (checkRace) {
    const {runRaces} = await import('./probe-races.mjs');
    out.races = await runRaces({app, root, data: temp, web, wire, visible, contextPolicy, matchingHistory});
  }
  await app.runtime.action(plugin, 'stop');
  const stopped = await web('插件停用后的基准');
  assert.ok(!visible(stopped, injected) && !tools(stopped).includes('proof_probe'));
  assert.ok(visible(stopped, background) && visible(stopped, 'GROUP_C_SYNTHETIC'));
  Object.assign(out.plugin, {stopped: shape(stopped), storedBackgroundAfterStop: true});
  await app.modelConfig.setCacheOptimization('test', app.modelConfig.revision, true);
  const stableId = await app.sessions.current({create: true});
  const first = await web('第一问', stableId), second = await web('第二问', stableId);
  assert.equal(first.messages[0].content, second.messages[0].content);
  assert.ok(second.messages.at(-2).content.includes('【主干时间】'));
  assert.ok(!first.messages[0].content.includes(shared) && second.messages.at(-2).content.includes(shared));
  assert.equal(second.messages.at(-1).content, '第二问');
  out.stable = {initial: shape(first), after: shape(second), sameFirstSystem: true};
  const compactId = await app.sessions.current({create: true});
  await app.sessions.updateContext(compactId, {...policy, diary_enabled: true});
  const seed = async offset => {
    for (let i = 0; i<(offset === 0 ? 12 : 8); i++) {
      const role = i%2 ? 'assistant' : 'user';
      await app.memory.appendEvent({session: compactId, type: 'message', role, channel: 'web', account: 'local', peer: compactId,
        origin: {plugin: 'core', channel: 'web', platform: '控制台', action: role === 'user' ? '接收消息' : '生成回复'}, persona_id: 'qx',
        text: 'SEED_'+(i+offset)+'：'+'合'.repeat(500), ts: new Date(Date.UTC(2026, 10, 1, 0, i+offset)).toISOString()});
    }
  };
  await seed(0); const before = wire.length;
  const afterFirst = await web('合成话题继续一', compactId);
  assert.equal(wire.length, before+2); const diary1 = wire[before];
  assert.match(diary1.messages[0].content, /第一人称/);
  assert.ok(visible(diary1, 'SEED_0：') && !visible(diary1, '合成话题继续一'));
  assert.ok(visible(afterFirst, 'DIARY_1') && !visible(afterFirst, 'SEED_0：'));
  await seed(14); const secondBefore = wire.length;
  const afterSecond = await web('合成话题继续二', compactId);
  assert.equal(wire.length, secondBefore+2); const diary2 = wire[secondBefore];
  assert.ok(!visible(diary2, 'DIARY_1') && !visible(diary2, 'SEED_0：'));
  assert.ok(visible(afterSecond, 'DIARY_1') && visible(afterSecond, 'DIARY_2'));
  const current = await app.sessions.contextStatus(compactId);
  assert.equal(current.diary.count, 2);
  await app.sessions.updateContext(compactId, {...policy, diary_enabled: false});
  const still = await web('切换后', compactId);
  assert.ok(visible(still, 'DIARY_1') && visible(still, 'DIARY_2'));
  assert.ok((await app.memory.readSession(compactId)).some(row => row.text.startsWith('SEED_0：')));
  out.diary = {automaticRequests: diaries, firstPerson: true, secondSummarizesFirst: false, rawPreserved: true,
    includedAfterDisable: true, firstArchiveRows: JSON.parse(diary1.messages[1].content).records.length,
    secondArchiveRows: JSON.parse(diary2.messages[1].content).records.length, after: shape(afterSecond)};
  assert.equal(bad, false); out.mockRequests = wire.length; out.ok = true;
} finally {
  try {disposeGate?.(); await app?.close();} finally {
    server.close(); server.closeAllConnections(); await rm(temp, {force: true, recursive: true});
  }
}
console.log(JSON.stringify(out));
