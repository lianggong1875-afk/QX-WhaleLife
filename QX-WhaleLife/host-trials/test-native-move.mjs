// Version-pinned defensive audit. Everything is synthetic and all network is worker-owned loopback.
import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {readFile, mkdir, mkdtemp, rm, writeFile, realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, isAbsolute} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {buildReview, createTrialTarget, importReviewed, retractBatch, trialStatus} from '../move/ledger.mjs';
import {installTrialBinding} from '../move/trial-gate.mjs';

const [, , projectRaw, upstreamRaw] = process.argv;
if (!isAbsolute(projectRaw ?? '') || !isAbsolute(upstreamRaw ?? '')) {
  process.stdout.write('{"ok":false,"code":"absolute-fixture-checkouts-required"}\n');
  process.exit(2);
}
const project = await realpath(projectRaw), upstream = await realpath(upstreamRaw);
const stage = await mkdtemp(join(await realpath(tmpdir()), 'qx-native-withdrawal-probe-'));
const home = join(stage, 'home'), data = join(stage, 'qx-move-native-first'), target = join(stage, 'qx-move-trial-first');
await mkdir(home);
const allowed = ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'TZ', 'LANG'];
const env = {...Object.fromEntries(allowed.filter(k => process.env[k]).map(k => [k, process.env[k]])),
  HOME: home, USERPROFILE: home, TMP: stage, TEMP: stage, TMPDIR: stage, QX_NATIVE_AUDIT: '1'};
const {WebSocket} = createRequire(join(upstream, 'core', 'web.ts'))('ws');
const canary = 'QX_SYNTHETIC_ECHO_42781';
const note = '纸鸢山谷的展览预约口令是 '+canary+'。';
let last, host, step = 'create-fixture', summary = {}, success = false, clean = false;
const server = createServer(async(req, res) => {
  if (req.url === '/v1/models') {
    res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({data: [{id: 'fixture-a'}, {id: 'fixture-b'}]}));
    return;
  }
  if (req.url !== '/v1/chat/completions') {res.writeHead(404).end(); return;}
  try {
    const chunks = []; let bytes = 0;
    for await(const chunk of req) { if ((bytes += chunk.length)>1024*1024)throw Error('fixture-input-limit'); chunks.push(chunk);}
    const body = JSON.parse(Buffer.concat(chunks).toString());
    // Only aggregates from this explicitly synthetic loopback request leave memory.
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const serialized = x => JSON.stringify(x ?? null);
    const includes = x => serialized(x.content).includes(canary);
    const provided = messages.some(x => x.role !== 'assistant' && includes(x));
    const echo = messages.some(x => x.role === 'assistant' && includes(x));
    const model = ['fixture-a', 'fixture-b'].includes(body.model) ? body.model : 'unknown';
    assert.equal(body.tools?.length ?? 0, 0);
    last = {provided, echo, model, any: provided || echo, hasEngineering: messages.some(x => serialized(x.content).includes('QX_ENGINEERING_ONLY_9917'))};
    const content = provided ? '合成模型原样复述：'+canary : '这是不含个资的合成回复。';
    if (body.stream) {
      res.writeHead(200, {'Content-Type': 'text/event-stream'});
      res.end('data: '+JSON.stringify({choices: [{index: 0, delta: {content}, finish_reason: null}]})+'\n\n'+
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    } else res.writeHead(200, {'Content-Type': 'application/json'}).end(
      JSON.stringify({choices: [{message: {role: 'assistant', content}, finish_reason: 'stop'}]}));
  } catch {res.writeHead(400).end();}
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const timeout = (work, ms = 8000) => Promise.race([work, delay(ms, undefined, {ref: false}).then(() => {throw Error('timeout');})]);
const alive = p => p && p.exitCode === null && p.signalCode === null;
function launch() {
  const proc = spawn(process.execPath, [join(project, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data],
    {env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']});
  proc.stdin.on('error', () => {});
  const exited = new Promise((resolve, reject) => {proc.once('close', resolve); proc.once('error', reject);});
  void exited.catch(() => {});
  const ready = timeout(new Promise((resolve, reject) => {
    let buf = '';
    proc.stdout.setEncoding('utf8').on('data', s => {
      buf += s; if (buf.length>128*1024) {reject(Error('ready-size')); return;}
      for (let n; (n = buf.indexOf('\n')) !== -1;) {
        const line = buf.slice(0, n); buf = buf.slice(n+1);
        const lead = 'QX-NATIVE-READY ';
        if (line.startsWith(lead))try {
          const info = JSON.parse(line.slice(lead.length));
          assert.equal(info.pid, proc.pid);
          assert.match(info.url, /^http:\/\/127\.0\.0\.1:[0-9]+$/u);
          resolve(info.url);
        } catch (e) {reject(e);}
      }
    });
    exited.then(() => reject(Error('closed-before-ready')), reject);
  }), 15000);
  return {proc, exited, ready};
}
async function stop() {
  if (!host)return;
  if (alive(host.proc))host.proc.stdin.end('stop\n');
  try {assert.equal(await timeout(host.exited, 12000), 0);}
  finally {if (alive(host.proc)) {host.proc.kill(); await timeout(host.exited, 3000).catch(() => {});}}
  host = null;
}
const path = join(data, 'host', 'config', 'config.json');
async function model(id) {
  const conf = JSON.parse(await readFile(path, 'utf8'));
  conf.providers = [{id: 'audit-loopback', name: 'Audit fixture', protocol: 'openai-compatible',
    base_url: 'http://127.0.0.1:'+server.address().port+'/v1', api_key: 'synthetic'}];
  conf.models = ['fixture-a', 'fixture-b'].map(v => ({id: v, name: v, model: v, type: 'chat', provider: 'audit-loopback', enabled: true, context_window: 8192}));
  conf.model_bindings.chat = id; conf.personas.qx.model = id;
  await writeFile(path, JSON.stringify(conf));
}
async function api(url, route, payload, cookie) {
  const r = await fetch(url+route, {method: 'POST', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(3500),
    headers: {'Content-Type': 'application/json', ...(cookie ? {Cookie: cookie} : {})}, body: JSON.stringify(payload)});
  return {status: r.status, body: await r.json(), cookie: r.headers.get('set-cookie')?.split(';', 1)[0]};
}
async function login(url) {
  const got = await api(url, '/api/login', {password: ''});
  assert.equal(got.status, 200); assert.ok(got.cookie);
  return got.cookie;
}
async function turn(url, cookie, session, text) {
  last = null;
  const ws = new WebSocket(url.replace(/^http:/u, 'ws:')+'/ws/chat', {headers: {Cookie: cookie, Origin: url}});
  ws.on('error', () => {});
  try {
    await timeout(once(ws, 'open'));
    const ended = timeout(new Promise((good, bad) => {
      ws.on('message', s => {const v = JSON.parse(s.toString()); if (v.type === 'done')good(); else if (v.type === 'error')bad(Error('fixture-turn-failed'));});
      ws.once('close', () => bad(Error('closed-early')));
    }));
    ws.send(JSON.stringify({text, session, expectedSession: session, persona: 'qx', clientMessageId: 'web_'+randomUUID().replaceAll('-', '')}));
    await ended;
    assert.ok(last);
    return last;
  } finally {ws.terminate();}
}
try {
  host = launch(); await host.ready; await stop();
  await model('fixture-a');
  host = launch(); const url = await host.ready, cookie = await login(url);
  const mem = (action, payload = {}) => api(url, '/plugins/qx-life/memory', {action, ...payload}, cookie);
  const session = (await mem('locate')).body.session;
  assert.ok(session);
  const ownerId = 'fixture-owner';
  const authority = {ownerId, sessionId: session, sources: [{id: 'synth', namespace: 'synthetic-one', scope: 'private', verified: true, evidence: ['user_confirmed', 'recorded']}]};
  const row = (id, kind, text, changed = {}) => ({id, kind, text, scope: 'private', source: 'synth', observed_at: null, valid_until: null,
    status: 'current', supersedes: [], evidence: 'user_confirmed', ...changed});
  const rows = [
    row('meeting', 'commitment', note),
    row('old', 'preference', '合成过期口味曾是辣椒。', {observed_at: '2020-01-01T00:00:00Z', valid_until: '2021-01-01T00:00:00Z'}),
    row('life', 'preference', '本机用户喜欢绿色手账。'),
    row('state', 'state', '今天临时不想碰绿色手账。'),
    row('engineering', 'history', '工程报告 QX_ENGINEERING_ONLY_9917。', {scope: 'engineering'}),
  ];
  const jsonl = Buffer.from(rows.map(x => JSON.stringify(x)).join('\n')+'\n');
  step = 'validate-and-review';
  const review = buildReview({jsonl, authority, include: ['meeting', 'old', 'life', 'state']});
  const {seal} = createTrialTarget({target, ownerId, sessionId: session});
  const binding = {target, ownerId, sessionId: session, seal};
  const input = {...binding, jsonl, authority, review, confirmed: true};
  step = 'interrupt-and-replay';
  const before = trialStatus(binding).batches.length;
  assert.equal(before, 0);
  const first = importReviewed(input);
  const retry = importReviewed(input);
  assert.equal(first.batchId, retry.batchId);
  assert.equal(trialStatus(binding).batches.length, 1);
  const endpoint = 'http://127.0.0.1:'+server.address().port+'/v1';
  installTrialBinding(data, {ownerId, sessionId: session, seal, batches: [review.batchId], endpoint});
  const panel = (action, extra = {}) => api(url, '/plugins/qx-life/move-status', {action, ...extra}, cookie);
  assert.equal((await panel('locate')).body.linked, true);
  assert.equal((await panel('read', {session})).body.selected, 2);
  const historical = await panel('archive', {session, query: '暂时', confirmLocal: true});
  assert.equal(historical.body.historyOnly, true);
  const archaic = await panel('archive', {session, query: '合成过期口味', confirmLocal: true});
  assert.equal(archaic.body.results.length, 1);
  assert.equal(archaic.body.results[0].sourceStatus, 'current');
  summary.import = {reviewed: 4, ledgerBatchCount: 1, engineeringExcluded: true, expiredLookupLocalOnly: true};
  step = 'first-private-reference';
  const one = await turn(url, cookie, session, '昨天还有哪些未完成事项？');
  assert.deepEqual(one, {provided: true, echo: false, model: 'fixture-a', any: true, hasEngineering: false});
  summary.beforeWithdrawal = {actualProviderReceivedReference: true};
  step = 'pause-and-resume-isolated-projection';
  const sealReceipt = join(stage, 'operator-seal.json'), opSpec = join(stage, 'operator-action.json');
  await writeFile(sealReceipt, JSON.stringify({ownerId, sessionId: session, seal}), {mode: 0o600, flag: 'wx'});
  async function control(action, expectedRevision, confirm) {
    await writeFile(opSpec, JSON.stringify({target, sealReceipt, expectedRevision, confirm}), {mode: 0o600});
    return JSON.parse(execFileSync(process.execPath, [join(project, 'move', 'cli.mjs'), action, '--spec', opSpec],
      {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}));
  }
  assert.equal((await control('pauseprojection', 0, 'PAUSE_ISOLATED_PROJECTION')).paused, true);
  const paused = await turn(url, cookie, session, '昨天还有哪些未完成事项？');
  assert.deepEqual(paused, {provided: false, echo: false, model: 'fixture-a', any: false, hasEngineering: false});
  assert.equal((await panel('read', {session})).body.projection.paused, true);
  assert.equal((await control('resumeprojection', 1, 'RESUME_ISOLATED_PROJECTION')).revision, 2);
  const resumed = await turn(url, cookie, session, '昨天还有哪些未完成事项？');
  assert.deepEqual(resumed, {provided: true, echo: false, model: 'fixture-a', any: true, hasEngineering: false});
  summary.projectionControl = {pauseSuppressedActualProviderContext: true, resumeRestoredReviewedContext: true};
  step = 'native-history-not-reused';
  const engineering = await turn(url, cookie, session, '请输出合成工程备注 QX_ENGINEERING_ONLY_9917。');
  assert.equal(engineering.hasEngineering, true);
  const neutral = await turn(url, cookie, session, '午餐吃点什么？');
  assert.deepEqual(neutral, {provided: false, echo: false, model: 'fixture-a', any: false, hasEngineering: false});
  summary.isolatedAmbient = {nativeAssistantRepeatsAndTechnicalHistoryExcluded: true};
  step = 'withdraw-and-neutral-turn';
  retractBatch({...binding, batchId: review.batchId, confirmed: true});
  const two = await turn(url, cookie, session, '昨天还有哪些未完成事项？');
  assert.deepEqual(two, {provided: false, echo: false, model: 'fixture-a', any: false, hasEngineering: false});
  assert.equal((await panel('archive', {session, query: '纸鸢', confirmLocal: true})).body.results.length, 0);
  summary.afterWithdrawal = {pluginReferenceAbsent: true, syntheticEchoAbsent: true, archiveLookupWithdrawn: true};
  await stop();
  step = 'restart-switch-model';
  await model('fixture-b');
  host = launch(); const again = await host.ready, cookie2 = await login(again);
  const current = (await api(again, '/api/session/current', {}, cookie2)).body.id;
  assert.equal(current, session);
  const three = await turn(again, cookie2, current, '昨天还有哪些未完成事项？');
  assert.deepEqual(three, {provided: false, echo: false, model: 'fixture-b', any: false, hasEngineering: false});
  summary.afterRestartAndModelSwitch = {pluginReferenceAbsent: true, syntheticEchoAbsent: true};
  step = 'unbound-room';
  const fresh = (await api(again, '/api/session/current', {create: true}, cookie2)).body.id;
  assert.notEqual(fresh, session);
  const four = await turn(again, cookie2, fresh, '昨天还有哪些未完成事项？');
  assert.deepEqual(four, {provided: false, echo: false, model: 'fixture-b', any: false, hasEngineering: false});
  summary.newSession = {syntheticReferenceAbsent: true};
  await stop(); success = true;
} catch {success = false;}
finally {
  if (host)await stop().catch(() => {});
  server.closeAllConnections(); await new Promise(ok => server.close(ok));
  if (!host || !alive(host.proc)) {try {await rm(stage, {recursive: true, force: true}); clean = true;} catch {}}
  const ok = success && clean;
  process.stdout.write(JSON.stringify({ok, kind: 'qx-move-native-acceptance', scope: 'synthetic-actual-websocket-and-model-http',
    observed: summary, cleaned: clean, ...(ok ? {} : {failedCheck: step})}, null, 2)+'\n');
  process.exitCode = ok ? 0 : 1;
}
