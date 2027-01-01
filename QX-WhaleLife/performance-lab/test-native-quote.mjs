// Synthetic loopback using the pinned native host, not an external account.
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
const stage = await mkdtemp(join(await realpath(tmpdir()), 'qx-native-quote-probe-'));
const home = join(stage, 'home'), data = join(stage, 'data');
await mkdir(home);
const allowed = ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'TZ', 'LANG'];
const env = {...Object.fromEntries(allowed.filter(k => process.env[k]).map(k => [k, process.env[k]])),
  HOME: home, USERPROFILE: home, TMP: stage, TEMP: stage, TMPDIR: stage, QX_NATIVE_AUDIT: '1'};
const {WebSocket} = createRequire(join(upstream, 'core', 'web.ts'))('ws');
const initial = 'QX_EARLY_849771';
const fabricated = 'QX_UNTRUSTED_849772';
const actualSSEReply = '收到。这是有必要留作原文对照的合成千星回复，绝不把某种计划误当成真实发生的事情。'.repeat(5);
let last, wire = 0, host, step = 'create-fixture', summary = {}, success = false, clean = false;
const server = createServer(async(req, res) => {
  if (req.url === '/v1/models')return res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({data: [{id: 'fixture-a'}]}));
  if (req.url !== '/v1/chat/completions')return res.writeHead(404).end();
  try {
    const chunks = [];
    for await(const chunk of req)chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')); wire++;
    const text = JSON.stringify(body.messages);
    last = {text, tools: body.tools?.length ?? 0, roles: body.messages.map(r => r.role), bytes: Buffer.byteLength(text)};
    res.writeHead(200, {'Content-Type': 'text/event-stream'});
    const response = text.includes('recommendations') ? '{"recommendations":[{"action":"review","ids":[0]}]}' : actualSSEReply;
    res.end('data: '+JSON.stringify({choices: [{index: 0, delta: {content: response}, finish_reason: null}]})+'\n\n'+
      'data: '+JSON.stringify({choices: [{index: 0, delta: {}, finish_reason: 'stop'}]})+'\n\n'+
      'data: '+JSON.stringify({choices: [], usage: {prompt_tokens: 300, prompt_cache_hit_tokens: 64, prompt_cache_miss_tokens: 236, completion_tokens: 28}})+'\n\n'+
      'data: [DONE]\n\n');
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
let boundModel = 'fixture-a';
async function model(id) {
  const conf = JSON.parse(await readFile(path, 'utf8'));
  conf.providers = [{id: 'audit-loopback', name: 'Audit fixture', protocol: 'openai-compatible',
    base_url: 'http://127.0.0.1:'+server.address().port+'/v1', api_key: 'synthetic'}];
  conf.models = ['fixture-a', 'fixture-b'].map(v => ({id: v, name: v, model: v === 'fixture-a' ? boundModel : v, type: 'chat', provider: 'audit-loopback', enabled: true, context_window: 32768}));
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
async function turn(url, cookie, session, text, local = false) {
  const chunks = [];
  last = null;
  const ws = new WebSocket(url.replace(/^http:/u, 'ws:')+'/ws/chat', {headers: {Cookie: cookie, Origin: url}});
  ws.on('error', () => {});
  try {
    await timeout(once(ws, 'open'));
    const ended = timeout(new Promise((good, bad) => {
      ws.on('message', s => {const v = JSON.parse(s.toString()); if (v.type === 'chunk')chunks.push(v.text); if (v.type === 'done')good(); else if (v.type === 'error')bad(Error('fixture-turn-failed'));});
      ws.once('close', () => bad(Error('closed-early')));
    }));
    ws.send(JSON.stringify({text, session, expectedSession: session, persona: 'qx', clientMessageId: 'web_'+randomUUID().replaceAll('-', '')}));
    await ended;
    if (local) {assert.equal(last, null, 'local lookup had no model request'); return chunks.join('');}
    assert.ok(last); return last;
  } finally {ws.terminate();}
}
let url, cookie, session;
async function displayed(id) {
  const response = await fetch(url+'/api/session?id='+encodeURIComponent(id)+'&limit=40',
    {headers: {Cookie: cookie}, signal: AbortSignal.timeout(3500)});
  assert.equal(response.status, 200);
  return (await response.json()).items.filter(row => row.id?.startsWith('qx-quote-'));
}
const quote = (action, fields = {}) => api(url, '/plugins/qx-life/local-quote', {action, session, ...fields}, cookie);
const ordinary = (action, fields = {}) => api(url, '/plugins/qx-life/continuity', {action, ...(action === 'read' ? {} : {session}), ...fields}, cookie);
const restart = async() => {
  await stop(); await model('fixture-a'); host = launch(); url = await host.ready; cookie = await login(url);
  session = (await ordinary('read')).body.session; assert.ok(session);
};
const line = '先去拿茶杯，等雨停再走。\n这不是已经出去；最后一句：今天不去。';
let firstSession;
try {
  host = launch(); await host.ready; await restart();
  firstSession = session;
  step = 'real-console-source';
  await turn(url, cookie, session, line);
  const count = wire;
  step = 'chat-lookup-no-provider';
  const verbal = await turn(url, cookie, session, '查我含「茶杯」的原话', true);
  assert.equal(verbal, '你当时的原话是：\n'+line);
  assert.equal(wire, count);
  assert.deepEqual((await displayed(session)).map(row => row.text), [verbal]);
  step = 'volatile-lookup-cleared-on-selection-or-policy';
  const other = (await api(url, '/api/session/current', {create: true}, cookie)).body.id;
  assert.notEqual(other, session);
  assert.deepEqual(await displayed(session), []);
  assert.equal((await api(url, '/api/session/current', {id: session}, cookie)).body.id, session);
  assert.deepEqual(await displayed(session), []);
  assert.equal(await turn(url, cookie, session, '查我含「茶杯」的原话', true), verbal);
  assert.equal((await displayed(session)).length, 1);
  const history = history_enabled => api(url, '/api/session/context', {id: session, context: {
    diary_enabled: false, history_enabled, history_scope: 'session', include_facts: false}}, cookie);
  assert.equal((await history(false)).status, 200);
  assert.deepEqual(await displayed(session), []);
  assert.equal((await history(true)).status, 200);
  assert.deepEqual(await displayed(session), []);
  assert.equal(wire, count);
  step = 'owner-view-and-stable-id';
  const got = await quote('quote', {role: 'user', query: '茶杯'});
  assert.equal(got.status, 200);
  assert.equal(got.body.results.length, 1);
  const found = got.body.results[0];
  assert.equal(found.text, line);
  assert.equal(found.role, 'user');
  assert.match(found.id, /^line-[a-f0-9]{64}$/u);
  assert.notEqual((await api(url, '/plugins/qx-life/local-quote', {action: 'quote', session, role: 'user', query: '茶杯'})).status, 200);
  step = 'restart-and-private-revocation';
  await restart();
  assert.equal(session, firstSession);
  const restored = await quote('quote', {role: 'user', id: found.id});
  assert.equal(restored.status, 200);
  assert.equal(restored.body.results[0].text, line);
  const remove = await quote('revokeQuote', {id: found.id});
  assert.equal(remove.status, 200);
  assert.deepEqual((await quote('quote', {role: 'user', id: found.id})).body.results, []);
  const missing = await turn(url, cookie, session, '查我含「茶杯」的原话', true);
  assert.match(missing, /没在|没找到/u);
  assert.doesNotMatch(missing, /最后一句/u);
  const after = await turn(url, cookie, session, '聊点别的吧');
  assert.doesNotMatch(after.text, /最后一句：今天不去/u, 'revoked native quote must not re-enter outbound raw history');
  step = 'opt-in-model-review-synthetic-only';
  const enabled = await api(url, '/plugins/qx-life/private', {action: 'lifeSettings', session, settings: {revision: 0, enabled: false, autoMemory: true, recallPaused: false, modelId: '', dailyAt: '20:30'}}, cookie);
  assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
  step = 'explicit-prior-plan-completion';
  await turn(url, cookie, session, '我计划去公园。');
  const entry = (await ordinary('hipRead')).body.memory.active.find(x => x.kind === 'commitment' && x.text === '我计划去公园。');
  assert.ok(entry);
  await turn(url, cookie, session, '我完成了之前的计划：去公园。');
  const afterPlan = (await ordinary('hipRead')).body.memory;
  assert.ok(!afterPlan.active.some(x => x.id === entry.id));
  assert.ok(afterPlan.active.some(x => x.kind === 'event' && x.text === '我完成了之前的计划：去公园。'));
  assert.ok(afterPlan.history.some(x => x.id === entry.id));
  step = 'opt-in-model-review-synthetic-only';
  await turn(url, cookie, session, '我平时喜欢柚子茶。');
  const models = await ordinary('hipModels');
  assert.equal(models.status, 200, JSON.stringify(models.body));
  assert.ok(models.body.choices.some(x => x.id === 'fixture-a' && x.paid === false), JSON.stringify(models.body));
  step = 'same-id-model-rebound';
  const oldSelection = models.body.choices.find(x => x.id === 'fixture-a');
  boundModel = 'fixture-a-rebound';
  await restart();
  const beforePlan = wire;
  assert.equal((await ordinary('hipPlan', {modelId: oldSelection.id, revision: oldSelection.revision, confirmed: true})).status, 409);
  assert.equal(wire, beforePlan, 'stale model choice sent private evidence');
  const choice = (await ordinary('hipModels')).body.choices.find(x => x.id === 'fixture-a');
  assert.notEqual(choice.revision, oldSelection.revision);
  const selection = {modelId: choice.id, revision: choice.revision};
  assert.equal((await ordinary('hipPlan', {...selection, confirmed: false})).status, 400);
  const review = await ordinary('hipPlan', {...selection, confirmed: true});
  assert.equal(review.status, 200, JSON.stringify(review.body));
  assert.equal(review.body.result.status, 'candidate', JSON.stringify(review.body.result));
  assert.equal(wire, beforePlan+1);
  assert.equal((await ordinary('hipPlan', {...selection, confirmed: true})).body.result.calls, 0);
  assert.equal(wire, beforePlan+1, 'no paid retry after the same evidence');
  step = 'retired-fact-not-on-wire';
  const pref = (await ordinary('hipRead')).body.memory.active.find(x => x.text === '我平时喜欢柚子茶。');
  assert.ok(pref);
  assert.equal((await ordinary('retire', {id: pref.id, expectedVersion: pref.version})).status, 200);
  assert.match(await turn(url, cookie, session, '查我含「柚子茶」的原话', true), /没在|没找到/u);
  const later = await turn(url, cookie, session, '今天还有什么事？');
  assert.equal(later.text.includes('柚子茶'), false, 'retired fact surfaced in native model history');
  step = 'different-room-and-no-hidden-history-write';
  const another = await api(url, '/api/session/current', {create: true}, cookie);
  assert.equal(another.status, 200); session = another.body.id; assert.notEqual(session, firstSession);
  assert.deepEqual((await quote('quote', {role: 'user', id: found.id})).body.results, []);
  await stop();
  const audit = JSON.parse(await readFile(join(data, 'request-audit.json'), 'utf8'));
  assert.equal(audit.rows.filter(x => x.stage === 'local-verbatim').length, 1);
  assert.ok(!JSON.stringify(audit).includes('茶杯')); 
  success = true; summary = {native: true, originalByteForByte: true, localLookupNoProvider: true, volatileLocalRows: true, stableAfterRestart: true, revocation: true, privateScope: true, privateAudit: true, withdrawalBlocksRawWire: true, explicitReviewLocalOnly: true, priorPlanClosed: true, retiredFactOffWire: true, staleProviderBlocked: true};
} catch (error) {
  process.stderr.write(String(error.stack ?? error).slice(0, 4100)+'\n');
  summary = {step, error: String(error.message).slice(0, 220)};
} finally {
  await stop().catch(() => {success = false;});
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  await rm(stage, {recursive: true, force: true}); clean = true;
  process.stdout.write(JSON.stringify({ok: success && clean, ...summary})+'\n');
  if (!success || !clean)process.exitCode = 1;
}
