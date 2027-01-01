// Locally driven Edge trial for the existing WB route. Synthetic dialogue and persona only.
// LIVE mode is the only mode allowed to forward a chat generation. DRY never opens a WB request.
// Real-provider, isolated acceptance driver for canonical cases and simulated days.
// Exact client payloads go to the existing local WB pinned-account route only.
// Daily-use paths are read for transport settings, never modified or used as data roots.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createServer, request as httpRequest} from 'node:http';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join, resolve} from 'node:path';
import {StringDecoder} from 'node:string_decoder';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {withNativeEdge} from './starmap-edge.mjs';
import {setTrialClock} from './trial-sim-clock.mjs';

const [upstream, edge, specifiedProof, planFile] = process.argv.slice(2);
const project = fileURLToPath(new URL('..', import.meta.url));
const proof = resolve(specifiedProof ?? '');
const dry = false;
const LIVE_USAGE = process.env.QX_LIVE_USAGE || '';
const LIVE_CONFIG = process.env.QX_LIVE_CONFIG || '';
const LIVE_MODEL = 'deepseek-v4.1-flash';
const MODEL_ID = 'wb-deepseek-v4.1-flash';
assert.equal(process.platform, 'win32');
assert.ok([upstream, edge, specifiedProof, planFile].every(x => isAbsolute(x ?? '')),
  'Usage: node acceptance/chat-trial-real-day.mjs <absolute candidate WhaleLife> <absolute Edge.exe> <new absolute evidence dir> <plan JSON> --live');
assert.ok(process.argv.includes('--live'), 'Specify --live explicitly; there is no synthetic-provider mode.');
assert.ok(upstream && edge);
const plan = JSON.parse(await readFile(planFile, 'utf8'));
assert.ok(['minimal', 'full', 'memory'].includes(plan.arm), 'plan.arm must be minimal, full or memory');
assert.ok(Array.isArray(plan.phases) && plan.phases.length>0, 'plan.phases is required');
assert.ok(Number.isSafeInteger(plan.maxForwardedPosts) && plan.maxForwardedPosts>0 && plan.maxForwardedPosts <= 1200, 'bounded maxForwardedPosts required');
for (const phase of plan.phases) {
  assert.equal(typeof phase.id, 'string'); assert.ok(Number.isFinite(Date.parse(phase.at)), 'phase.at must be ISO time');
  assert.ok(Array.isArray(phase.turns) && phase.turns.every(t => typeof t === 'string' && t.trim()));
}
// --live is mandatory. The arm chooses plugin permissions, not the transport:
// minimal chats through the same real WB route as full and memory.
const real = true;

const release = JSON.parse(await readFile(join(project, 'desktop-release.json'), 'utf8'));
const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
const gitPath = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/iu.test(key)));
const temp = await realpath(tmpdir());
await mkdir(proof, {recursive: false});
const stage = await mkdtemp(join(temp, 'qx-chat-live-'));
const folderMap = new Map();

// Read the credential in-process only. It is never placed in evidence, stdout or the host config.
let realKey, pinnedAccount, upstreamModel;
if (real) {
  assert.ok(isAbsolute(LIVE_CONFIG), 'Set QX_LIVE_CONFIG to the absolute host config.json used for this live trial.');
  assert.ok(isAbsolute(LIVE_USAGE), 'Set QX_LIVE_USAGE to the absolute WB usage.jsonl used for this live trial.');
  const daily = JSON.parse(await readFile(LIVE_CONFIG, 'utf8'));
  const provider = daily.providers?.find(p => p.id === 'wb-local');
  const model = daily.models?.find(m => m.id === MODEL_ID);
  assert.ok(provider && typeof provider.api_key === 'string' && provider.api_key.length>0, 'Isolated WB provider credential missing.');
  assert.equal(provider.base_url.replace(/\/$/u, ''), 'http://127.0.0.1:8788/v1');
  assert.equal(model?.model, LIVE_MODEL);
  upstreamModel = model.model; realKey = provider.api_key;
  const usage = await readFile(LIVE_USAGE, 'utf8');
  const now = Date.now(), stats = new Map();
  for (const line of usage.split('\n')) {
    if (!line.trim())continue; let r; try {r = JSON.parse(line);} catch {continue;}
    if (r.kind !== 'chat' || r.model !== LIVE_MODEL || r.outcome !== 'completed' || typeof r.account !== 'string')continue;
    const at = typeof r.at === 'number' ? r.at*(r.at<1e12 ? 1000 : 1) : Date.parse(r.iso);
    if (!Number.isFinite(at))continue;
    let s = stats.get(r.account); if (!s) {s = {last: 0, recent: 0}; stats.set(r.account, s);}
    s.last = Math.max(s.last, at); if (now-at<180000)s.recent++;
  }
  const healthy = [...stats].filter(([account, s]) => now-s.last<(plan.accountMaxAgeMs ?? 120000) && (!plan.accountPrefix || account.startsWith(plan.accountPrefix))).sort((a, b) => a[1].recent-b[1].recent);
  assert.ok(healthy.length, 'No recently completing WB account for the pinned route.');
  pinnedAccount = healthy[0][0];
  console.log(JSON.stringify({pinnedAccountPrefix: pinnedAccount.slice(0, 8), recentCompletions180s: healthy[0][1].recent}));
}

const trace = [], results = [], hostTransitions = [], hostSnapshots = [];
let active, relay, relayPort, relayToken = 'dry-relay-only', pendingAccounting = Promise.resolve();
let forwarded = 0, conservativeActual = 0, accountedRows = 0, rejected = 0;
let currentPhase = null, hostOrdinal = 0;
const relayStartedAt = Date.now();

function safeMessages(body) {
  return (body.messages ?? []).map(m => {
    const n = {role: m.role};
    if (typeof m.content === 'string')n.content = m.content;
    else if (Array.isArray(m.content))n.content = m.content;
    if (m.name)n.name = m.name; if (m.tool_call_id)n.tool_call_id = m.tool_call_id;
    if (Array.isArray(m.tool_calls))n.tool_calls = m.tool_calls;
    if (m.reasoning_content != null)n.reasoningChars = String(m.reasoning_content).length;
    if (m.reasoning != null)n.reasoningChars = String(m.reasoning).length;
    return n;
  });
}
function sseFrame(obj) {return 'data: '+JSON.stringify(obj)+'\n\n';}
function makeParser(rec) {
  const decoder = new StringDecoder('utf8'); let pending = '', content = '', reasoning = '', args = '', plain = '';
  const calls = [];
  function consume(line, now) {
    line = line.replace(/\r$/u, ''); if (!line.startsWith('data:'))return;
    const raw = line.slice(5).trim(); if (!raw)return;
    if (raw === '[DONE]') {rec.doneAt ??= now; return;}
    let obj; try {obj = JSON.parse(raw);} catch {return;}
    if (obj.error) {rec.responseError = obj.error; return;}
    if (obj.usage && typeof obj.usage === 'object')rec.usage = obj.usage;
    const d = obj.choices?.[0]?.delta ?? obj.choices?.[0]?.message; if (!d)return;
    const rr = typeof d.reasoning_content === 'string' ? d.reasoning_content : (typeof d.reasoning === 'string' ? d.reasoning : '');
    const cc = typeof d.content === 'string' ? d.content : '';
    if (rr) {reasoning += rr; rec.reasoningChars = reasoning.length; rec.firstDeltaAt ??= now; rec.firstReasoningAt ??= now;}
    if (cc) {content += cc; rec.firstDeltaAt ??= now; rec.firstContentAt ??= now;}
    if (Array.isArray(d.tool_calls)) {
      for (const part of d.tool_calls) {
        const i = Number.isInteger(part.index) ? part.index : calls.length;
        calls[i] ??= {name: '', arguments: ''}; if (part.id)calls[i].id = part.id;
        if (part.function?.name)calls[i].name += part.function.name;
        if (part.function?.arguments)calls[i].arguments += part.function.arguments;
        args += part.function?.arguments ?? ''; rec.firstDeltaAt ??= now;
      }
    }
    if (obj.choices?.[0]?.finish_reason)rec.finishReasons.push(obj.choices[0].finish_reason);
  }
  return {
    feed(chunk, now) {const text = decoder.write(chunk); pending += text; let i; while ((i = pending.indexOf('\n')) >= 0) {consume(pending.slice(0, i), now); pending = pending.slice(i+1);}},
    end(now) {pending += decoder.end(); if (pending)consume(pending, now);
      rec.outputText = content; rec.toolCalls = calls.filter(Boolean);},
    plain() {return plain;}
  };
}

function usageEpoch(r) {return typeof r.at === 'number' ? r.at*(r.at<1e12 ? 1000 : 1) : Date.parse(r.iso);}
function sanitizeUsage(r) {
  return {iso: r.iso, model: r.model, requested_model: r.requested_model ?? null, stream: r.stream, outcome: r.outcome, kind: r.kind,
    elapsed_ms: r.elapsed_ms, ttft_ms: r.ttft_ms, gen_ms: r.gen_ms, prompt_tokens: r.prompt_tokens ?? null,
    completion_tokens: r.completion_tokens ?? null, reasoning_tokens: r.reasoning_tokens ?? null, cached_tokens: r.cached_tokens ?? null,
    total_tokens: r.total_tokens ?? null, credit: r.credit ?? null, msgs_sha: r.msgs_sha ?? null, n_msgs: r.n_msgs ?? null,
    usage_missing: r.usage_missing ?? false, fallback_from: r.fallback_from ?? null, status: r.status ?? null,
    accountPrefix: typeof r.account === 'string' ? r.account.slice(0, 8) : null};
}
async function reconcile(rec) {
  if (dry) {rec.accounting = 'dry-no-WB'; return;}
  // WB writes one terminal usage row for each upstream attempt. A same-account
  // transparent reopen can produce two rows for one relay POST. Count every matching row.
  // The pinned account also carries ordinary traffic. When usage was observed, demand
  // identical prompt/completion totals; for failures without usage, accept a terminal
  // non-completed row or an explicit usage_missing marker in the same window.
  const matches = r => r.kind === 'chat' && r.account === pinnedAccount && usageEpoch(r) >= rec.receivedAt-1500 &&
    (rec.usage && Number.isFinite(rec.usage.prompt_tokens)
      ? r.prompt_tokens === rec.usage.prompt_tokens && r.completion_tokens === rec.usage.completion_tokens
      : r.outcome !== 'completed' || r.usage_missing === true);
  const until = Date.now()+6000; let rows = [];
  while (Date.now()<until) {
    let all = ''; try {all = await readFile(LIVE_USAGE, 'utf8');} catch {}
    rows = all.split('\n').flatMap(line => {try {return line.trim() ? [JSON.parse(line)] : [];} catch {return [];}}).filter(matches);
    if (rows.length)break; await delay(120);
  }
  if (rows.length)await delay(250);
  if (rows.length) {const all = await readFile(LIVE_USAGE, 'utf8'); rows = all.split('\n').flatMap(line => {try {return line.trim() ? [JSON.parse(line)] : [];} catch {return [];}}).filter(matches);}
  rec.wbUsageRows = rows.map(sanitizeUsage); rec.wbUsageRowCount = rows.length;
  if (!rows.length) {
    // Transport/accounting uncertainty is charged as two upstream attempts.
    conservativeActual++; rec.accounting = 'no-row: charged two attempts total for this relay POST';
  } else {
    accountedRows += rows.length; conservativeActual += rows.length-1;
    rec.accounting = 'WB usage rows counted';
  }
}
function reserve(state, rec) {
  if (forwarded >= plan.maxForwardedPosts || state.wires.length>(plan.maxPostsPerTurn ?? 12)) {
    rec.outcome = 'notForwarded'; rec.rejection = 'local acceptance post ceiling (not a vendor-attempt guarantee)'; rejected++; state.rejected = true; return false;
  }
  forwarded++; return true;
}
async function dryRespond(rec, res) {
  rec.outcome = 'dry-synthetic'; rec.http = 200;
  const answer = '本地干跑回包，没有请求模型。'; rec.outputText = answer; rec.usage = {prompt_tokens: 1, completion_tokens: 1, total_tokens: 2};
  res.writeHead(200, {'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache'}); rec.headersAt = Date.now();
  await delay(100); rec.firstByteAt = rec.firstDeltaAt = rec.firstContentAt = Date.now();
  res.write(sseFrame({model: upstreamModel, choices: [{index: 0, delta: {content: answer.slice(0, 8)}}]}));
  await delay(60); res.write(sseFrame({model: upstreamModel, choices: [{index: 0, delta: {content: answer.slice(8)}, finish_reason: 'stop'}]}));
  res.end(sseFrame({usage: rec.usage})+ 'data: [DONE]\n\n'); rec.endedAt = rec.doneAt = Date.now();
}
async function forward(rec, raw, state, res) {
  // Keep exact client payload; only transport credentials/base URL change at the relay boundary.
  return await new Promise(resolveForward => {
    let settled = false, parser;
    const finish = () => {if (settled)return; settled = true; resolveForward();};
    const req = httpRequest({hostname: '127.0.0.1', port: 8788, path: '/u/'+encodeURIComponent(pinnedAccount)+'/v1/chat/completions',
      method: 'POST', headers: {'content-type': 'application/json', 'accept': 'text/event-stream', 'authorization': 'Bearer '+realKey,
        'content-length': Buffer.byteLength(raw)}});
    rec.proxyRequestAt = Date.now();
    req.setTimeout(180000, () => req.destroy(new Error('live relay upstream timeout')));
    req.on('error', error => {
      rec.transportError = error.message; if (!rec.http && !res.headersSent)res.writeHead(502, {'Content-Type': 'application/json'});
      if (!res.writableEnded)res.end(JSON.stringify({error: {message: 'relay upstream transport error'}}));
      rec.endedAt = Date.now(); finish();
    });
    req.on('response', pRes => {
      rec.headersAt = Date.now(); rec.http = pRes.statusCode;
      const isSSE = String(pRes.headers['content-type'] ?? '').includes('text/event-stream');
      if (isSSE) {
        parser = makeParser(rec); res.writeHead(pRes.statusCode, {'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache'});
      } else {
        res.writeHead(pRes.statusCode, {'Content-Type': pRes.headers['content-type'] ?? 'application/json'}); rec.responseChunks = [];
      }
      pRes.on('data', chunk => {
        const now = Date.now(); rec.firstByteAt ??= now;
        if (isSSE)parser.feed(chunk, now); else if (rec.responseChunks.join('').length<8000)rec.responseChunks.push(chunk.toString('utf8'));
        if (!res.writableEnded)res.write(chunk);
      });
      pRes.on('end', () => {
        const now = Date.now(); rec.endedAt = now;
        if (parser)parser.end(now); else if (rec.responseChunks)rec.responseText = rec.responseChunks.join('').slice(0, 8000);
        rec.proxyElapsedMs = now-rec.proxyRequestAt;
        if (!res.writableEnded)res.end(); finish();
      });
      pRes.on('error', error => {rec.responseError = error.message; if (!res.writableEnded)res.end(); finish();});
    });
    req.end(raw);
  });
}

relay = createServer(async(req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/v1/models') {
      hostTransitions.push({at: Date.now(), kind: 'metadata', path: '/v1/models'}); return res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({object: 'list', data: [{id: MODEL_ID, object: 'model'}]}));
    }
    if (req.headers.authorization !== 'Bearer '+relayToken)return res.writeHead(401, {'Content-Type': 'application/json'}).end('{"error":{"message":"relay auth"}}');
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      hostTransitions.push({at: Date.now(), kind: 'nonChatRequestNotForwarded', method: req.method, path: req.url});
      return res.writeHead(403, {'Content-Type': 'application/json'}).end('{"error":{"message":"only chat completions are allowed in this trial"}}');
    }
    let raw = ''; for await(const chunk of req)raw += chunk; let body; try {body = JSON.parse(raw);} catch {return res.writeHead(400).end('{invalid json}');}
    await pendingAccounting.catch(() => {});
    const state = active;
    const rec = {id: trace.length+1, arm: state?.arm ?? null, phase: state?.phase ?? null, turnOrdinal: state?.ordinal ?? null, inputText: state?.text ?? null,
      attemptKind: state?.wires?.length ? 'continuation' : 'initial', receivedAt: Date.now(), requestedModel: body.model ?? null,
      stream: body.stream ?? null, temperature: body.temperature ?? null, maxTokens: body.max_tokens ?? null,
      roles: (body.messages ?? []).map(m => m.role), toolNames: (body.tools ?? []).map(t => t.function?.name ?? t.name ?? null),
      toolsDeclared: (body.tools ?? []).length, bytes: Buffer.byteLength(raw), clientMessages: safeMessages(body), finishReasons: []};
    trace.push(rec);
    if (!state) {rec.outcome = 'notForwarded'; rec.rejection = 'no active synthetic turn'; rejected++; return res.writeHead(429, {'Content-Type': 'application/json'}).end(JSON.stringify({error: {message: rec.rejection}}));}
    state.wires.push(rec);
    if (!reserve(state, rec))return res.writeHead(429, {'Content-Type': 'application/json'}).end(JSON.stringify({error: {message: 'local trial upstream-attempt guard; no request was forwarded'}}));
    if (dry) {await dryRespond(rec, res); return;}
    await forward(rec, raw, state, res);
    pendingAccounting = reconcile(rec).catch(error => {rec.accounting = 'reconcile error: '+error.message; conservativeActual++;});
    await pendingAccounting;
  } catch (error) {
    trace.push({receivedAt: Date.now(), outcome: 'relay-handler-error', message: error.message});
    if (!res.headersSent)res.writeHead(500, {'Content-Type': 'application/json'}); if (!res.writableEnded)res.end('{"error":{"message":"relay handler error"}}');
  }
});
relay.listen(0, '127.0.0.1'); await once(relay, 'listening'); relayPort = relay.address().port;
relayToken = randomBytes(24).toString('hex');

async function seed(dir, arm) {
  const hostDir = join(dir, 'host'), permission = arm === 'minimal' ? 'off' : 'ask';
  await mkdir(join(hostDir, 'config'), {recursive: true}); await mkdir(join(hostDir, 'memory', 'personas'), {recursive: true});
  let providers, models, upstreamModelId;
  if (dry) {
    upstreamModel = 'fixture-chat'; upstreamModelId = 'fixture-chat';
    providers = [{id: 'fixture', name: '仅本机干跑，不发外部请求', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+relayPort+'/v1', api_key: relayToken}];
    models = [{id: 'fixture-chat', name: 'fixture-chat', type: 'chat', model: 'fixture-chat', provider: 'fixture', enabled: true, context_window: 32768, parameters: {temperature: 0.35}}];
  } else {
    const daily = JSON.parse(await readFile(LIVE_CONFIG, 'utf8'));
    const p = daily.providers.find(x => x.id === 'wb-local'), m = daily.models.find(x => x.id === MODEL_ID);
    upstreamModel = m.model; upstreamModelId = m.id;
    providers = [{...p, base_url: 'http://127.0.0.1:'+relayPort+'/v1', api_key: relayToken}];
    models = [{...m}];
  }
  const config = {...stock,
    web: {...stock.web, host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
    memory: {...stock.memory, root: 'memory', history_scope: 'session', diary_enabled: false}, diagnostics: {...stock.diagnostics, enabled: false},
    providers, models, model_bindings: {chat: upstreamModelId}, personas: {...stock.personas, qx: {name: '千星', file: 'memory/personas/qx.md', model: upstreamModelId, permission}},
    channels: {...stock.channels, web: {persona: 'qx', permission}}};
  await writeFile(join(dir, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
  await writeFile(join(hostDir, 'config', 'config.json'), JSON.stringify(config));
  await writeFile(join(hostDir, 'memory', 'personas', 'qx.md'), '我是千星。和千夏自然地聊眼前的事。\n');
}
function bounded(promise, millis, label) {return Promise.race([promise, delay(millis, undefined, {ref: false}).then(() => {throw Error(label+' timed out');})]);}
async function startHost(dir, simNow) {
  const clock = pathToFileURL(fileURLToPath(new URL('./trial-sim-clock.mjs', import.meta.url))).href;
  const control = join(dir, 'trial-clock.json');
  setTrialClock(control, simNow);
  const options = [process.env.NODE_OPTIONS, `--import=${clock}`].filter(Boolean).join(' ');
  const env = {...gitPath, HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, TEMP: dir, TMP: dir, TMPDIR: dir, QX_SIM_NOW: simNow,
    QX_SIM_CLOCK: control, QX_SIM_TRACE: join(dir, 'trial-clock-trace.ndjson'), NODE_OPTIONS: options};
  const child = spawn(process.execPath, [join(project, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', dir], {env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']});
  const exit = once(child, 'exit'); void exit.catch(() => {}); child.stdin.on('error', () => {}); let tail = '', settled = false;
  child.stderr.setEncoding('utf8').on('data', chunk => {tail = (tail+chunk).slice(-2200);}); child.stdout.setEncoding('utf8').on('data', chunk => {tail = (tail+chunk).slice(-2200);});
  const ready = new Promise((resolveReady, rejectReady) => {
    let left = ''; child.stdout.on('data', chunk => {left += chunk; let i; while ((i = left.indexOf('\n')) !== -1) {const line = left.slice(0, i).trimEnd(); left = left.slice(i+1);
      if (!settled && line.startsWith('QX-NATIVE-READY ')) {settled = true; try {resolveReady(JSON.parse(line.slice(16)));} catch (e) {rejectReady(e);}}}});
    exit.then(() => rejectReady(Error('native host exited before ready; tail='+tail.replace(/Bearer\s+\S+/giu, 'Bearer [redacted]'))), rejectReady);
  });
  const stop = async() => {if (child.exitCode !== null || child.signalCode !== null)return; child.stdin.end('stop\n'); try {assert.equal((await bounded(exit, 18000, 'native host stop'))[0], 0);} finally {if (child.exitCode === null && child.signalCode === null) {child.kill(); await bounded(exit, 2500, 'isolated cleanup').catch(() => {});}}};
  try {
    const {url} = await bounded(ready, 30000, 'native host ready'); assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u);
    const login = await fetch(url+'/api/login', {method: 'POST', headers: {Origin: url, 'Content-Type': 'application/json'}, body: '{"password":""}'});
    assert.equal(login.status, 200); const cookie = login.headers.get('set-cookie').split(';', 1)[0];
    async function api(path, value) {const r = await fetch(url+path, {headers: {Cookie: cookie, ...(value && {Origin: url, 'Content-Type': 'application/json'})}, ...(value && {method: 'POST', body: JSON.stringify(value)})}); assert.equal(r.status, 200, path); return r.json();}
    const session = (await api('/api/session/current')).id; assert.match(session, /^web_[a-f0-9]{32}$/u);
    return {url, cookie, session, root: dir, api, stop, getTail: () => tail, history: async() => ((await api('/api/session?id='+session+'&limit=500')).items ?? [])};
  } catch (error) {await stop(); throw error;}
}
const sendReady = 'document.querySelector("#chat-form")?.onsubmit && !document.querySelector("#send")?.disabled && document.querySelector("#send")?.textContent.includes("发送")';
const quote = JSON.stringify;
async function waitFor(fn, label, ms = 14000) {const end = Date.now()+ms; do {const v = await fn(); if (v)return v; await delay(70);} while (Date.now()<end); throw Error(label+' did not arrive');}
function browser(host, profile, exercise) {
  return withNativeEdge({edge, profile, url: host.url, cookie: host.cookie, WebSocket: createRequire(join(upstream, 'package.json'))('ws'), webGL: false},
    async({cdp, evaluate, expect, ws}) => {
      const blocked = [], outbound = [], localPorts = new Set([String(relayPort), new URL(host.url).port]);
      ws.on('message', raw => {const e = JSON.parse(String(raw));
        if (e.method === 'Fetch.requestPaused') {const {request, requestId} = e.params; const {hostname, port} = new URL(request.url);
          if (hostname === '127.0.0.1' && localPorts.has(String(port)))void cdp('Fetch.continueRequest', {requestId}).catch(() => {});
          else {blocked.push(hostname+':'+port); void cdp('Fetch.failRequest', {requestId, errorReason: 'BlockedByClient'}).catch(() => {});}}
        if (e.method === 'Network.webSocketFrameSent' && e.params.response.opcode === 1) {try {outbound.push(JSON.parse(e.params.response.payloadData));} catch {}}});
      await cdp('Fetch.enable', {patterns: [{urlPattern: 'http://*'}, {urlPattern: 'https://*'}]});
      await cdp('Emulation.setDeviceMetricsOverride', {width: 1100, height: 760, deviceScaleFactor: 1, mobile: false});
      await cdp('Page.navigate', {url: host.url+'/#chat'});
      try {await expect(sendReady);} catch (error) {
        const diag = await evaluate(`({href:location.href,title:document.title,text:(document.body?.innerText??'').slice(0,3000),send:document.querySelector('#send')?.outerHTML?.slice(0,500)??null})`);
        const shot = await cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false});
        await writeFile(join(proof, 'ui-not-ready-'+Date.now()+'.png'), Buffer.from(shot.data, 'base64'));
        await writeFile(join(proof, 'ui-not-ready-'+Date.now()+'.json'), JSON.stringify({diag, hostTail: host.getTail?.() ?? null}, null, 2));
        throw error;
      }
      const visible = () => evaluate('document.querySelector("#messages")?.innerText??""');
      async function click(selector) {
        const hit = await evaluate('(()=>{const m=document.querySelector('+quote(selector)+');if(!m)return {missing:true};m.scrollIntoView({block:"nearest"});const r=m.getBoundingClientRect();const x=r.x+r.width/2,y=r.y+r.height/2,e=document.elementFromPoint(x,y);return {x,y,enabled:!m.disabled,reachable:m.contains(e)};})()');
        if (!hit.enabled || !hit.reachable)throw Error('Actual control not reachable: '+selector+' '+JSON.stringify(hit));
        await cdp('Input.dispatchMouseEvent', {type: 'mousePressed', x: hit.x, y: hit.y, button: 'left', clickCount: 1});
        await cdp('Input.dispatchMouseEvent', {type: 'mouseReleased', x: hit.x, y: hit.y, button: 'left', clickCount: 1});
      }
      async function send(text, method) {
        await expect(sendReady); let inserted = false;
        for (let attempt = 1; attempt <= 4 && !inserted; attempt++) {
          await evaluate('(()=>{const x=document.querySelector("#chat-input");x.focus();x.select();return document.activeElement===x;})()');
          await cdp('Input.insertText', {text}); for (let poll = 0; poll<16; poll++) {await delay(45); if (await evaluate('document.querySelector("#chat-input").value==='+quote(text))) {inserted = true; break;}}
        }
        await expect('document.querySelector("#chat-input").value==='+quote(text));
        if (method === 'enter') {const key = {key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13}; await cdp('Input.dispatchKeyEvent', {type: 'keyDown', ...key}); await cdp('Input.dispatchKeyEvent', {type: 'keyUp', ...key});}
        else await click('#send');
      }
      await exercise({cdp, evaluate, expect, visible, click, send, outbound, blocked});
    });
}

async function turn(v, host, arm, ordinal, text, method, meta = {}) {
  const beforeAssistant = (await host.history()).filter(x => x.role === 'assistant').length;
  const baseline = await v.visible(); const state = {arm, turn: armOrdinal(arm), ordinal, text, wires: [], rejected: false, phase: meta.phase ?? null}; active = state;
  const sentAt = Date.now();
  const ui = {startedAt: sentAt, firstStreamingAt: null, firstAnswerAt: null, lastObserved: null, observations: 0}; let watching = true;
  const watcher = (async() => {while (watching) {try {
    const snap = await v.evaluate(`(()=>{const xs=Array.from(document.querySelectorAll('#messages .message[data-streaming="1"]'));return xs.map(m=>({answer:(m.querySelector('.chat-answer')?.textContent??''),reasoning:(m.querySelector('.chat-reasoning-text')?.textContent??''),tool:(m.querySelector('[data-tool]')?.textContent??'')}));})()`);
    const now = Date.now(); ui.observations++; if (snap.length) {ui.lastObserved = snap; const any = snap.some(x => x.answer.trim() || x.reasoning.trim()); if (any)ui.firstStreamingAt ??= now; if (snap.some(x => x.answer.trim()))ui.firstAnswerAt ??= now;}
  } catch {}await delay(20);}})();
  try {
    await v.send(text, method); ui.sentAt = Date.now();
    await waitFor(() => state.wires.length>0 || state.rejected, 'relay received first attempted generation', 8000);
    // A deliberate local guard rejection is not retried. A normal response is awaited
    // until the native host publishes the next archived assistant message.
    let newMessages = []; let failure;
    for (let elapsed = 0; elapsed<180000; elapsed += 150) {
      try {
        const hist = await host.history(); newMessages = hist.filter(x => x.role === 'assistant').slice(beforeAssistant);
        const bad = state.wires.find(w => w.outcome === 'notForwarded' || w.transportError || w.responseError || (w.http && w.http >= 400));
        const last = state.wires.at(-1); const quiet = last && last.endedAt && Date.now()-last.endedAt>1800;
        if (newMessages.length>0 && !(await v.evaluate('!!document.querySelector(\'#messages .message[data-streaming="1"]\')')) && quiet)break;
        if ((bad || state.rejected) && quiet) {failure = bad?.rejection ?? bad?.transportError ?? (bad?.responseError?.message ? JSON.stringify(bad.responseError) : undefined) ?? (bad?.http && bad.http >= 400 ? 'upstream HTTP '+bad.http+' '+String(bad.responseText ?? '').slice(0, 500) : undefined) ?? 'relay rejected'; break;}
      } catch {}
      await delay(150);
    }
    watching = false;
    if (!newMessages.length || failure) {results.push({arm, phase: meta.phase ?? null, day: meta.day ?? null, turnInDay: meta.turnInDay ?? null, ordinal, text, sentAt, failed: true, reason: failure ?? 'no final archived assistant reply in the isolated host', relayWires: state.wires.map(w => ({id: w.id, http: w.http, outcome: w.outcome, usage: w.usage, toolCalls: w.toolCalls, outputText: w.outputText, responseError: w.responseError, transportError: w.transportError, wbUsageRows: w.wbUsageRows}))}); return null;}
    const lastVisible = await v.visible();
    const outboundCount = v.outbound.length;
    const out = {arm, phase: meta.phase ?? null, day: meta.day ?? null, turnInDay: meta.turnInDay ?? null, ordinal, text, sentAt, failed: false, uiElapsedMs: Date.now()-sentAt, firstStreamingAt: ui.firstStreamingAt, firstAnswerAt: ui.firstAnswerAt,
      firstStreamingFromSentMs: ui.firstStreamingAt ? ui.firstStreamingAt-ui.sentAt : null, firstAnswerFromSentMs: ui.firstAnswerAt ? ui.firstAnswerAt-ui.sentAt : null,
      domPollObservations: ui.observations, newArchived: newMessages.map(x => ({role: x.role, text: x.text, id: x.id ?? null})),
      relay: state.wires.map(w => ({id: w.id, attemptKind: w.attemptKind, http: w.http ?? null, outcome: w.outcome ?? null, usage: w.usage ?? null, proxyElapsedMs: w.proxyElapsedMs ?? null,
        receivedAt: w.receivedAt, headersAt: w.headersAt ?? null, firstDeltaAt: w.firstDeltaAt ?? null, firstContentAt: w.firstContentAt ?? null, endedAt: w.endedAt ?? null,
        ttftFromRelayMs: w.firstDeltaAt ? w.firstDeltaAt-w.receivedAt : null, firstContentMs: w.firstContentAt ? w.firstContentAt-w.receivedAt : null,
        outputText: w.outputText ?? null, toolCalls: w.toolCalls ?? [], finishReasons: w.finishReasons ?? [], reasoningChars: w.reasoningChars ?? null,
        responseError: w.responseError ?? null, transportError: w.transportError ?? null, wbUsageRows: w.wbUsageRows ?? [], accounting: w.accounting ?? null})),
      visibleTail: lastVisible.slice(-Math.min(lastVisible.length, 2400)), websocketFramesObserved: v.outbound.length,
      ...(failure && {failureNotice: failure})};
    results.push(out); return out;
  } finally {watching = false; await watcher.catch(() => {}); if (active === state)active = null;}
}
const armOrdinal = arm => arm === 'minimal' ? 1 : 2;

async function pluginRead(host, view) {
  return host.api('/plugins/qx-life/private', {action: 'read', view, session: host.session});
}
async function enableSyntheticCapture(host) {
  assert.equal(plan.arm, 'memory');
  const opened = await pluginRead(host, 'preferences');
  assert.ok(opened.life, 'The isolated qx-life plugin must expose life settings.');
  const settings = {revision: opened.life.revision, enabled: true, autoMemory: true, recallPaused: false, modelId: MODEL_ID, dailyAt: '23:59'};
  const changed = await host.api('/plugins/qx-life/private', {action: 'lifeSettings', session: host.session, settings});
  if (!changed.life?.enabled || !changed.life?.autoMemory)throw Error('Could not enable isolated synthetic capture: '+JSON.stringify(changed));
  return changed;
}
async function hostSnapshot(host, label) {
  const out = {label, atReal: new Date().toISOString(), simulatedAt: currentPhase?.at ?? null, hostSession: host.session};
  if (plan.arm === 'minimal')return out;
  try {
    const pref = await pluginRead(host, 'preferences');
    out.life = pref.life; out.semantic = pref.semantic;
    const mem = await pluginRead(host, 'memory');
    out.memory = mem.memory; out.recallPaused = mem.recallPaused; out.hits = (mem.hits ?? []).map(x => ({id: x.id ?? null, text: x.text ?? null, source: x.source ?? null}));
    out.records = mem.records?.items ?? [];
  } catch (error) {out.readError = error.message;}
  return out;
}
function publish(traceItems, extra = {}) {
  return {...extra, relay: {trace: traceItems.map(({clientMessages, ...rest}) => ({...rest, clientMessages: (clientMessages ?? []).map(m => ({...m, content: typeof m.content === 'string' && m.content.length>16000 ? m.content.slice(0, 8000)+' …[truncated]… '+m.content.slice(-4000) : m.content}))}))}};
}
let currentHost, failure, finalHistory = [];
const startedAt = new Date().toISOString();
let ordinal = 0, mainSession = null, priorHistoryCount = null, dir;
try {
  dir = join(stage, 'arm-'+plan.arm);
  for (let phaseIndex = 0; phaseIndex<plan.phases.length; phaseIndex++) {
    const phase = plan.phases[phaseIndex]; currentPhase = phase; hostOrdinal++;
    try {
      if (!currentHost) {
        await seed(dir, plan.arm); currentHost = await startHost(dir, phase.at);
      } else {
        await currentHost.stop(); currentHost = await startHost(dir, phase.at);
      }
      const host = currentHost;
      if (plan.arm === 'minimal')await host.api('/api/plugin', {id: 'qx-life', action: 'stop'});
      if (plan.arm === 'memory') {
        const pref = await pluginRead(host, 'preferences');
        if (!pref.life?.enabled || !pref.life?.autoMemory)await enableSyntheticCapture(host);
        else assert.equal(pref.life.modelId, MODEL_ID);
      }
      if (mainSession)assert.equal(host.session, mainSession, 'The same owner conversation must survive isolated host restart.');
      else mainSession = host.session;
      const before = await host.history();
      const roleCounts = h => Object.fromEntries(['user', 'assistant'].map(role => [role, h.filter(x => x.role === role).length]));
      const counts = roleCounts(before);
      hostTransitions.push({atReal: Date.now(), kind: 'host-started', phase: phase.id, simulatedAt: phase.at, hostOrdinal, roleCounts: counts, session: host.session});
      if (priorHistoryCount)assert.deepEqual(counts, priorHistoryCount, 'Archived messages must survive isolated host restart.');
      hostSnapshots.push(await hostSnapshot(host, phase.id+'/before'));
      try {
        await browser(host, join(stage, 'edge-'+phaseIndex), async v => {
          for (let i = 0; i<phase.turns.length; i++) {
            ordinal++; const text = phase.turns[i]; const meta = {phase: phase.id, day: phaseIndex+1, turnInDay: i+1};
            try {
              const out = await turn(v, host, plan.arm, ordinal, text, ordinal === 1 ? 'enter' : 'click', meta);
              if (!out || out.failed)break;
            } catch (error) {
              results.push({arm: plan.arm, ...meta, ordinal, text, sentAt: Date.now(), failed: true, reason: 'Edge/turn automation: '+error.message}); break;
            }
          }
        });
      } catch (error) {
        results.push({arm: plan.arm, phase: phase.id, ordinal: ordinal+1, failed: true, reason: 'Native Edge phase setup: '+error.message}); ordinal++;
      }
      const afterHistory = await host.history();
      finalHistory = afterHistory.map(x => ({role: x.role, text: x.text, id: x.id ?? null}));
      priorHistoryCount = roleCounts(afterHistory);
      hostTransitions.push({atReal: Date.now(), kind: 'phase-finished', phase: phase.id, simulatedAt: phase.at, roleCounts: priorHistoryCount});
      hostSnapshots.push(await hostSnapshot(host, phase.id+'/after'));
    } catch (error) {
      failure = {phase: phase.id, message: error.message, stack: error.stack}; process.exitCode = 1; break;
    }
  }
} catch (error) {failure = {message: error.message, stack: error.stack}; process.exitCode = 1;}
finally {
  await pendingAccounting.catch(() => {});
  if (currentHost)try {await currentHost.stop();} catch (error) {hostTransitions.push({atReal: Date.now(), kind: 'host-stop-error', message: error.message});}
  if (relay.listening)await new Promise(done => relay.close(done));
  const plannedTurns = plan.phases.reduce((n, p) => n+p.turns.length, 0);
  const summary = {kind: 'live-existing-wb-route', experiment: plan.name, arm: plan.arm, ok: !failure && results.length === plannedTurns && results.every(r => !r.failed),
    startedAt, finishedAt: new Date().toISOString(), candidateHost: release.whaleLifeCommit, qxCandidate: release.version, edge: true, pinnedNative: true,
    syntheticPersonaAndDocumentsOnly: true, realQq: false, plannedUserTurns: plannedTurns, modelBinding: MODEL_ID, upstreamModel,
    relayForwardedPosts: forwarded, wbUsageRowsMatched: accountedRows, missingUsageRowRequests: rejected+conservativeActual, rejectedWithoutForwarding: rejected,
    guard: 'Local acceptance ceiling only: maxForwardedPosts='+plan.maxForwardedPosts+', maxPostsPerTurn='+(plan.maxPostsPerTurn ?? 12)+'. Pinned WB route may reopen/fallback; matched rows are observed evidence, not a guaranteed vendor-attempt upper bound.',
    pinnedAccountPrefix: pinnedAccount ? pinnedAccount.slice(0, 8) : null, relay: {trace, hostTransitions}, hostSnapshots, results,
    usageSummary: trace.flatMap(r => (r.wbUsageRows ?? []).map(w => ({wireId: r.id, phase: r.phase, turn: r.turnOrdinal, ...w}))), ...(failure && {failure})};
  const published = publish(trace, summary);
  await writeFile(join(proof, 'real-day.json'), JSON.stringify(published, null, 2), {flag: 'wx'});
  await writeFile(join(proof, 'final-history.json'), JSON.stringify(finalHistory, null, 2), {flag: 'wx'});
  console.log(JSON.stringify({ok: published.ok, experiment: plan.name, arm: plan.arm, proof, plannedTurns, completed: results.filter(r => !r.failed).length, forwarded, wbRows: accountedRows, rejected, usageSummary: published.usageSummary.reduce((a, r) => {for (const k of ['prompt_tokens', 'completion_tokens', 'reasoning_tokens', 'cached_tokens', 'total_tokens'])a[k] = (a[k] ?? 0)+(r[k] ?? 0); if (typeof r.credit === 'number')a.credit = (a.credit ?? 0)+r.credit; return a;}, {}), results: results.map(r => ({phase: r.phase, turn: r.turnInDay, failed: r.failed, ms: r.uiElapsedMs, wires: (r.relay ?? []).map(w => ({http: w.http, outcome: w.outcome, ttft: w.ttftFromRelayMs, tools: (w.toolCalls ?? []).map(t => t.name), pt: w.usage?.prompt_tokens, ct: w.usage?.completion_tokens}))})), ...(plan.keepStage && {diagnosticStage: stage}), ...(failure && {failure})}));
  if (plan.keepStage)console.error('Kept isolated diagnostic stage: '+stage);
  else try {
      const realStage = await realpath(stage); assert.equal(dirname(realStage), temp); assert.ok(basename(realStage).startsWith('qx-chat-live-'));
      await rm(realStage, {recursive: true, force: true, maxRetries: 14, retryDelay: 150});
    } catch (error) {console.error('stage cleanup: '+error.message);}
}
