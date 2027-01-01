// Real pinned WhaleLife boot, disposable data, synthetic observations only.
// Nothing reads the user's profile; all provider traffic must go to our loopback.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as sleep} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {installPrivateCache} from './cache.mjs';
import {openCacheDashboard} from './cache-dashboard.mjs';
import {installRequestAudit} from '../native-runtime/request-audit.mjs';
import {HOST_PIN as pin} from '../native-runtime/host-release.mjs';

assert.ok(isAbsolute(process.argv[2] ?? ''), 'node continuity/cache-probe.mjs <absolute pinned checkout>');
const upstream = await realpath(process.argv[2]);
const git = (...args) => execFileSync('git', ['--no-optional-locks', '-C', upstream, ...args],
  {encoding: 'utf8', windowsHide: true, timeout: 10000}).trim();
assert.equal(git('rev-parse', 'HEAD'), pin);
assert.equal(git('status', '--porcelain=v1', '--untracked-files=all', '--', 'core', 'package.json', 'package-lock.json', 'config.example.json'), '');
const load = name => import(pathToFileURL(join(upstream, 'core', name+'.ts')).href);
const {boot} = await load('index');
const {contextPolicy} = await load('session-context');
const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
const requests = [], rows = [], called = [], errors = [];
const id = 'cache_synth_1', toolName = 'cache_probe_safe';
const frame = (delta, reason = null, usage = null) => 'data: '+JSON.stringify({
  model: 'SYNTHETIC_UNEXPOSED_RESPONSE_MODEL',
  choices: [{index: 0, finish_reason: reason, delta}], usage
})+'\n\n';
const requestArgs = '{ "beta": "b", "alpha":"a" }';
const server = createServer(async(req, res) => {
  try {
    assert.equal(req.method, 'POST'); assert.equal(req.url, '/v1/chat/completions');
    const chunks = []; for await(const chunk of req)chunks.push(chunk);
    const request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests.push(request);
    assert.equal(request.stream, true);
    assert.equal(request.stream_options.include_usage, true);
    const last = request.messages.at(-1);
    if (last.content === 'SYNTHETIC_INTERRUPTION') {
      assert.equal(request.model, 'fixture');
      res.writeHead(200, {'Content-Type': 'text/event-stream'});
      res.end(frame({content: '合成中断'})); // A provider model field is present, but the stream never finishes.
      return;
    }
    const tool = last.role === 'user' && last.content === 'SYNTHETIC_TOOL_ONLY';
    let code = 4;
    if (tool) code = 1;
    else if (last.role === 'tool') code = 2;
    else if (last.content === 'SYNTHETIC_SECOND') code = 3;
    if (code === 2) {
      assert.equal(last.tool_call_id, id);
      assert.equal(JSON.parse(last.content).result, 'SYNTHETIC_READ');
      assert.equal(request.messages.at(-2).tool_calls[0].function.arguments, requestArgs);
    }
    res.writeHead(200, {'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store'});
    res.write(frame({role: 'assistant', content: ''}));
    await sleep(code === 3 ? 16 : 2);
    res.write(frame(tool ? {tool_calls: [{index: 0, id, type: 'function', function: {name: toolName, arguments: requestArgs}}]} :
      {content: '合成回答。'}));
    await sleep(3);
    // Official-style: usage on finish chunk with one empty delta, not choices=[].
    const usage = {prompt_tokens: 100+code, prompt_cache_hit_tokens: code, prompt_cache_miss_tokens: 100,
      completion_tokens: 5, total_tokens: 105+code, prompt_tokens_details: {cached_tokens: code}, unknown: 'SYNTHETIC_PRIVATE'};
    res.end(frame({}, tool ? 'tool_calls' : 'stop', usage)+'data: [DONE]\n\n');
  } catch (error) {errors.push(error); res.end();}
});
const root = await mkdtemp(join(await realpath(tmpdir()), 'qx-cache-probe-'));
const store = new DatabaseSync(join(root, 'qx-memory.sqlite'));
const dashboard = openCacheDashboard(store, 'probe');
const fetch = globalThis.fetch;
let app, detach, restore, external = 0, disposer;
try {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const url = 'http://127.0.0.1:'+server.address().port+'/v1';
  globalThis.fetch = (input, opts) => {
    if (String(input) !== url+'/chat/completions') {external++; throw Error('external target refused');}
    return fetch(input, {...opts, redirect: 'error'});
  };
  await mkdir(join(root, 'config'));
  await writeFile(join(root, 'qx.md'), '千星。SYNTHETIC_PERSONA。');
  const conf = {...stock, timezone: 'Asia/Shanghai', log: {...stock.log, level: 'error'},
    web: {...stock.web, port: 0, host: '127.0.0.1', lan_enabled: false, open_browser_on_start: false},
    diagnostics: {enabled: false}, providers: [{id: 'loopback', name: 'Synthetic', base_url: url,
      protocol: 'openai-compatible', api_key: 'SYNTHETIC_KEY'}],
    models: [['mock', 'fixture'], ['mock-next', 'fixture-next']].map(([id, model]) => ({
      id, name: 'Synthetic', provider: 'loopback', type: 'chat', model, enabled: true, context_window: 16384, parameters: {max_tokens: 512},
    })),
    model_bindings: {chat: 'mock'}, personas: {qx: {name: '千星', file: 'qx.md', model: 'mock', permission: 'ask'}},
    channels: {web: {persona: 'qx', permission: 'ask'}}};
  await writeFile(join(root, 'config/config.json'), JSON.stringify(conf));
  app = await boot(root);
  const register = reverse => {
    const properties = Object.fromEntries((reverse ? ['alpha', 'beta'] : ['beta', 'alpha']).map(k => [k, {type: 'string'}]));
    return app.tools.register({name: toolName, danger: 'safe', description: 'Synthetic read only',
      schema: {type: 'object', properties, required: ['beta', 'alpha']},
      run(args, session) {called.push([args, session.permission]); return 'SYNTHETIC_READ';}});
  };
  disposer = register(false);
  const a = await app.sessions.current(), b = await app.sessions.current({create: true});
  const emit = row => {rows.push(row); if (row.stage === 'private-turn')dashboard.finish(row);};
  restore = installRequestAudit(app.llm, emit, {wire: true, dashboard,
    activePlugins: () => app.runtime.list().filter(x => x.status === 'active').map(x => x.id)});
  detach = installPrivateCache(app, {enabled: () => true, cacheEnabled: () => true, contextPolicy, publish: emit,
    prepare(req, turn) {
      assert.equal(turn.requestBudget, 15872); assert.equal(turn.referenceAllowed, true);
      return req;
    }});
  const send = (session, text) => app.channels.web(session, text, () => {});
  await Promise.all([send(a, 'SYNTHETIC_TOOL_ONLY'), send(b, 'SYNTHETIC_SECOND')]);
  disposer(); disposer = register(true);
  await send(a, 'SYNTHETIC_THIRD');
  if (errors.length)throw errors[0];
  assert.equal(external, 0); assert.equal(requests.length, 4);
  assert.deepEqual(called, [[{beta: 'b', alpha: 'a'}, 'ask']]);
  const toolBytes = requests.map(r => JSON.stringify(r.tools));
  assert.equal(new Set(toolBytes).size, 1);
  assert.ok(requests.every(r => r.tools.some(t => t.function.name === toolName)));
  const events = name => rows.filter(r => r.stage === name);
  const usage = events('provider-usage'), outgoing = events('provider-http-json'), totals = events('private-turn');
  assert.equal(usage.length, 4); assert.equal(outgoing.length, 4); assert.equal(totals.length, 3);
  assert.deepEqual(totals.map(x => x.rounds).sort(), [1, 1, 2]);
  assert.equal(outgoing.filter(x => !x.compared).length, 2);
  assert.ok(outgoing.filter(x => x.compared).every(x => x.common_prefix_bytes>0));
  const unique = new Set();
  for (const metric of usage) {
    const sent = outgoing.find(x => x.seq === metric.seq);
    assert.ok(metric.ok && metric.ttft_ms !== null && metric.ttft_ms>0 && metric.total_ms >= metric.ttft_ms);
    assert.ok(metric.generated_tokens_per_second>0);
    assert.equal(metric.cache_basis, 'reported'); assert.equal(metric.prompt_cache_miss_tokens, 100);
    assert.equal(metric.reference_cost, null); assert.equal(metric.reported_cost, null);
    assert.equal(metric.turn, sent.turn); assert.equal(metric.round, sent.round);
    unique.add(metric.prompt_cache_hit_tokens);
  }
  assert.equal(unique.size, 4);
  const byCode = n => usage.find(x => x.prompt_cache_hit_tokens === n);
  assert.equal(byCode(1).turn, byCode(2).turn); assert.equal(byCode(2).round, 2);
  assert.notEqual(byCode(1).turn, byCode(3).turn); assert.equal(byCode(1).first_delta_kind, 'tool');
  assert.equal(byCode(1).first_visible_ms, null); assert.ok(byCode(3).first_visible_ms>0);
  const persisted = openCacheDashboard(store, 'probe');
  const observed = persisted.view({period: '30d'});
  assert.equal(observed.summary.requests, 4); assert.equal(observed.summary.prompt_tokens, 410);
  assert.equal(observed.summary.cache_hit_ratio, 10/410);
  assert.equal(observed.sessions.length, 2);
  assert.equal(observed.byPlugins.length, 1); assert.notEqual(observed.byPlugins[0].label, '未知');
  assert.ok(observed.rows.every(r => r.turn_ms >= r.total_ms && r.local_token_estimate>0 && r.serializedBytes>0));
  assert.equal(observed.rows.filter(r => r.first_changed_message).length, 2);
  assert.equal(persisted.view({period: 'turn', nativeSessionId: a}).summary.requests, 1);
  assert.equal(persisted.view({period: 'session', nativeSessionId: a}).summary.requests, 3);
  assert.equal(persisted.view({period: 'session', nativeSessionId: b}).summary.requests, 1);
  assert.doesNotMatch(JSON.stringify([rows, observed]), /SYNTHETIC_|web_|127\.0\.0\.1|fixture|cache_probe_safe|合成回答|[a-f0-9]{64}/u);
  const readModel = session => persisted.view({period: 'today', nativeSessionId: session}).modelState;
  const firstModel = readModel(a), otherModel = readModel(b);
  assert.match(firstModel.requestedModel, /^模型 [1-9]/u);
  assert.equal(firstModel.responseModel, null);
  assert.equal(firstModel.responseBasis, 'host-metadata-unavailable');
  assert.deepEqual(firstModel, otherModel);
  assert.equal(readModel('web_'+'f'.repeat(32)).requestedModel, null);
  app.config.personas.qx.model = 'mock-next';
  await send(a, 'SYNTHETIC_SWITCH');
  const switched = readModel(a);
  assert.equal(requests.at(-1).model, 'fixture-next');
  assert.ok(requests.at(-1).messages[0].content.includes('SYNTHETIC_PERSONA'));
  assert.match(switched.requestedModel, /^模型 [1-9]/u);
  assert.notEqual(switched.requestedModel, firstModel.requestedModel);
  assert.equal(switched.responseModel, null);
  assert.deepEqual(readModel(b), otherModel);
  app.config.personas.qx.model = 'mock';
  await assert.rejects(send(a, 'SYNTHETIC_INTERRUPTION'), /模型流意外中断/u);
  assert.deepEqual(readModel(a), switched);
  assert.equal(external, 0); assert.equal(requests.length, 6);
  if (errors.length)throw errors[0];
  assert.doesNotMatch(JSON.stringify([rows, switched, readModel(a)]), /SYNTHETIC_|web_|127\.0\.0\.1|fixture|[a-f0-9]{64}/u);
  process.stdout.write(JSON.stringify({schema: 'qx.cache-host.v1', pin, synthetic: true,
    transport: '127.0.0.1 SSE fixture', actualVendorCalls: 0, providerMetricsAreSynthetic: true,
    realNativeTurns: events('private-turn').length, realHttpCalls: requests.length, toolsExecuted: called.length,
    stableToolBytesAfterReregistration: true, concurrentSessions: 2, baselineScopeFirsts: outgoing.filter(x => !x.compared).length,
    dashboard: {requests: observed.summary.requests, sessions: observed.sessions.length,
      changedMessages: observed.rows.filter(r => r.first_changed_message).length, usageWeighted: true},
    streamUsageAndDeltaMatched: true, modelStateScoped: true, interruptedSwitchPreserved: true, responseModelUnavailable: true, redactionCanaries: 0, turns: events('private-turn'), wire: events('provider-http-json').map(r => ({
      seq: r.seq, turn: r.turn, round: r.round, serializedBytes: r.serializedBytes, common_prefix_bytes: r.common_prefix_bytes})),
    metrics: events('provider-usage'), ok: true})+'\n');
} finally {
  disposer?.(); detach?.(); restore?.(); store.close();
  await app?.close(); globalThis.fetch = fetch;
  server.closeAllConnections(); server.close();
  await rm(root, {force: true, recursive: true});
}
