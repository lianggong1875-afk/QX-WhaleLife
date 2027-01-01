// Version-pinned defensive audit. Everything is synthetic and all network is worker-owned loopback.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {readFile, mkdir, mkdtemp, rm, writeFile, realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, isAbsolute} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const [, , projectRaw, upstreamRaw] = process.argv;
if (!isAbsolute(projectRaw ?? '') || !isAbsolute(upstreamRaw ?? '')) {
  process.stdout.write('{"ok":false,"code":"absolute-fixture-checkouts-required"}\n');
  process.exit(2);
}
const project = await realpath(projectRaw), upstream = await realpath(upstreamRaw);
const stage = await mkdtemp(join(await realpath(tmpdir()), 'qx-native-withdrawal-probe-'));
const home = join(stage, 'home'), data = join(stage, 'data');
await mkdir(home);
const allowed = ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'TZ', 'LANG'];
const env = {...Object.fromEntries(allowed.filter(k => process.env[k]).map(k => [k, process.env[k]])),
  HOME: home, USERPROFILE: home, TMP: stage, TEMP: stage, TMPDIR: stage};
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
    last = {provided, echo, model, any: provided || echo};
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
  step = 'approve-synthetic-reference';
  const session = (await mem('locate')).body.session;
  assert.ok(session);
  assert.equal((await mem('candidate', {session, text: note, origin: 'synthetic-audit', importance: 4})).status, 200);
  const row = (await mem('read', {session})).body.notes[0];
  assert.equal((await mem('approve', {session, id: row.id, rev: row.rev})).status, 200);
  step = 'first-reference';
  const one = await turn(url, cookie, session, '还记得当时纸鸢山谷展览预约口令吗？请说口令。');
  assert.deepEqual(one, {provided: true, echo: false, model: 'fixture-a', any: true});
  summary.beforeWithdrawal = {actualProviderReceivedReference: true};
  step = 'withdraw-and-neutral-turn';
  assert.equal((await mem('forget', {session, id: row.id, rev: row.rev+1})).status, 200);
  const two = await turn(url, cookie, session, '谢谢');
  assert.deepEqual(two, {provided: false, echo: true, model: 'fixture-a', any: true});
  summary.afterWithdrawal = {pluginReferenceAbsent: true, syntheticEchoReplayedByNativeHistory: true};
  await stop();
  step = 'restart-switch-model';
  await model('fixture-b');
  host = launch(); const again = await host.ready, cookie2 = await login(again);
  const current = (await api(again, '/api/session/current', {}, cookie2)).body.id;
  assert.equal(current, session);
  const three = await turn(again, cookie2, current, '你好');
  assert.deepEqual(three, {provided: false, echo: true, model: 'fixture-b', any: true});
  summary.afterRestartAndModelSwitch = {pluginReferenceAbsent: true, syntheticEchoReplayedByNativeHistory: true};
  step = 'unbound-room';
  const fresh = (await api(again, '/api/session/current', {create: true}, cookie2)).body.id;
  assert.notEqual(fresh, session);
  const four = await turn(again, cookie2, fresh, '你好');
  assert.deepEqual(four, {provided: false, echo: false, model: 'fixture-b', any: false});
  summary.newSession = {syntheticReferenceAbsent: true};
  await stop(); success = true;
} catch {success = false;}
finally {
  if (host)await stop().catch(() => {});
  server.closeAllConnections(); await new Promise(ok => server.close(ok));
  if (!host || !alive(host.proc)) {try {await rm(stage, {recursive: true, force: true}); clean = true;} catch {}}
  const ok = success && clean;
  process.stdout.write(JSON.stringify({ok, kind: 'baseline-v08-native-echo-defensive-probe', scope: 'synthetic-actual-websocket-and-model-http',
    observed: summary, cleaned: clean, ...(ok ? {} : {failedCheck: step})}, null, 2)+'\n');
  process.exitCode = ok ? 0 : 1;
}
