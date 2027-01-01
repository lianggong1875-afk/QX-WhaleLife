// Usage: node seven-day-host.mjs <absolute QX-WhaleLife> <absolute pinned host> <new absolute output dir>
// Local runtime proof only. 300 UI-protocol WS sends; no browser, real model or QQ.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {appendFileSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {crc32, deflateSync} from 'node:zlib';
import {setTimeout as delay} from 'node:timers/promises';
import {fixture, canaries, preference} from './seven-day-fixture.mjs';

const args = process.argv.slice(2);
assert.equal(args.length, 3, 'Usage: node seven-day-host.mjs <QX-WhaleLife> <host> <new output dir>');
assert.ok(args.every(x => isAbsolute(x)), 'all paths must be absolute');
const [project, upstream] = await Promise.all(args.slice(0, 2).map(p => realpath(p))), out = args[2];
const part = async p => import(pathToFileURL(join(project, p)));
const [{setTrialClock}, {summarizeRequest}, {openAssetVault}, {openNotebook}] = await Promise.all([
  part('acceptance/trial-sim-clock.mjs'), part('native-runtime/request-audit.mjs'),
  part('assets/vault.mjs'), part('assets/notebook.mjs'),
]);
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], {encoding: 'utf8'}).trim();
const release = JSON.parse(await readFile(join(project, 'desktop-release.json'), 'utf8'));
const product = git(project, 'rev-parse', 'HEAD'), host = git(upstream, 'rev-parse', 'HEAD');
assert.equal(host, release.whaleLifeCommit);
assert.equal(git(upstream, 'rev-parse', 'HEAD^{tree}'), release.whaleLifeTree);
assert.equal(git(upstream, 'status', '--porcelain', '--untracked-files=no'), '', 'host checkout must be clean');
assert.equal(git(project, 'status', '--porcelain', '--untracked-files=no', '--', '.'), '', 'product checkout must be clean');
const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
const {WebSocket} = createRequire(join(upstream, 'package.json'))('ws');
assert.equal(fixture.length, 300);
assert.equal(new Set(fixture.map(x => x.day)).size, 7);
assert.equal(new Set(fixture.map(x => x.n)).size, 300);
assert.ok(fixture.every((x, i) => !i || Date.parse(x.at)>Date.parse(fixture[i-1].at)));
await mkdir(out);
const stage = await mkdtemp(join(await realpath(tmpdir()), 'qx-seven-days-'));
const data = join(stage, 'data'), hostData = join(data, 'host'), clock = join(stage, 'clock.json'), clockTrace = join(stage, 'clock.ndjson');
const wiresFile = join(out, 'wire-local-only.ndjson'), turnsFile = join(out, 'turns.ndjson');
const elapsed = now => +(performance.now()-now).toFixed(2);
const bound = (promise, ms, name) => Promise.race([promise, delay(ms, undefined, {ref: false}).then(() => {throw Error(name+' timed out');})]);
const summary = {schema: 1, product, host, hostTree: release.whaleLifeTree, node: process.version, platform: process.platform, fixtureDays: 7, targetTurns: 300,
  syntheticOnly: true, actualGui: false, paidModels: 0, connectedRealQQ: false, checkpoints: {}, starts: [], stops: [], checks: {}, findings: [], providerErrors: []};
let active = null, child = null, exit = null, ws = null, url, cookie, session, previous = null, wires = 0, ordinary = 0, continuations = 0, compression = 0, lifeDiary = 0;
const sentRows = [];
const traces = [];
const mergeText = (x) => typeof x?.content === 'string' ? x.content : Array.isArray(x?.content) ? x.content.map(p => p?.text ?? '').join(' ') : '';
const norm = value => String(value ?? '').replace(/^(?:(?:【历史来源 [^\n]*】|【本条用户发言人】[^\n]*)\n)+/u, '');
const wireMark = x => 'QL_TURN_'+String(x).padStart(3, '0');
const event = (kind, where, detail) => summary.findings.push({kind, turn: where?.n ?? null, ...detail});
const frame = (delta, finish_reason = null, model) => 'data: '+JSON.stringify({...(model ? {model} : {}), choices: [{index: 0, delta, finish_reason}]})+'\n\n';
const resp = (res, content, model) => res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(frame({content}, 'stop', model)+'data: [DONE]\n\n');
const call = (res, name, args, model) => res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(frame({tool_calls: [{index: 0, id: 'call_'+randomUUID(), type: 'function', function: {name, arguments: JSON.stringify(args)}}]}, 'tool_calls', model)+'data: [DONE]\n\n');
function toolFor(row, messages) {
  const reader = (args) => ['qx_read_local_memory', args];
  if (row.mode === 'appointment')return ['qx_life_plan', {action: 'appointment', title: '给木盒上蜡', when: '明天下午三点', quote: row.text}];
  if (row.mode === 'letter')return reader({view: 'letter', ordinal: 1, page: row.n === 24 ? 1 : 2});
  if (row.mode === 'notebook')return reader({view: 'notebook', query: '日记', limit: 2});
  if (row.mode === 'gallery')return reader({view: 'gallery', query: canaries.gallery, limit: 2});
  if (row.mode === 'models')return reader({view: 'models'});
  if (row.mode === 'memory-recall')return reader({view: 'memory', query: '青鸟羽纹', limit: 3});
  if (!['memory-create', 'memory-revise'].includes(row.mode))return null;
  const instruction = messages.find(m => m.role === 'system' && mergeText(m).startsWith('【当轮记忆整理】'));
  if (!instruction) {event('organizer-frame-missing', row, {}); return null;}
  const isNew = row.mode === 'memory-create', p = isNew ? preference.first : preference.next;
  const f = JSON.parse(instruction.content.trim().split('\n').at(-1)), target = (f.可改对象 ?? []).find(x => x.text?.includes('蓝莓藤图案'));
  if (!isNew && !target) {event('organizer-revision-target-missing', row, {}); return null;}
  return ['qx_organize_memory', {operations: [{action: isNew ? 'create' : 'revise', quote: p.quote, text: p.text,
    ...(!isNew ? {target: target.slot} : {}), kind: 'preference', subject: 'owner', world: 'real', certainty: 'stated', persistence: 'lasting'}]}];
}
const hasMarker = (messages, mark, predicate = () => true) => messages.some(m => predicate(m) && mergeText(m).includes(mark));
const requestNotes = {};
function measure(body, raw, now) {
  const x = summarizeRequest(body);
  return {at: now, model: body.model, maxTokens: body.max_tokens ?? null, bytes: Buffer.byteLength(raw), messageCount: x.messageCount,
    approxInputTokens: Object.values(x.buckets).reduce((n, e) => n+e.estimatedTokens, 0), toolDefinitionBytes: Buffer.byteLength(JSON.stringify(body.tools ?? [])),
    historyEstimate: x.buckets.history.estimatedTokens, pluginReferenceEstimate: x.buckets.pluginReference.estimatedTokens,
    autoRecallEstimate: null, summaryEstimate: x.buckets.summary.estimatedTokens, longTermEstimate: x.buckets.longTermMemory.estimatedTokens,
    inputEstimate: x.buckets.input.estimatedTokens, toolDefinitions: x.toolCount};
}
let modelPort;
const provider = createServer(async(req, res) => {
  try {
    assert.equal(req.socket.remoteAddress, '127.0.0.1');
    if (req.method === 'GET' && req.url === '/coopanion/status')return res.writeHead(404).end();
    if (req.method === 'GET' && req.url === '/v1/models')return res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({object: 'list', data: ['long-route-a', 'long-route-b'].map(id => ({id, object: 'model'}))}));
    assert.equal(req.method, 'POST'); assert.equal(req.url, '/v1/chat/completions');
    let raw = ''; req.setEncoding('utf8'); for await(const chunk of req)raw += chunk;
    const body = JSON.parse(raw), messages = body.messages ?? [], now = performance.now();
    assert.ok(['long-route-a', 'long-route-b'].includes(body.model), 'unexpected model');
    const last = messages.at(-1), status = body.model === 'long-route-a' ? 'synth-report-a' : 'synth-report-b';
    const header = mergeText(messages[0]);
    const maintenance = header.includes('第一人称') && mergeText(messages[1]).includes('"records"');
    const daily = !maintenance && header.includes('日记') && mergeText(messages[1]).includes('生活事件凭据');
    let type = 'chat';
    if (maintenance) type = 'compression';
    else if (daily) type = 'life-diary';
    else if (last?.role === 'tool') type = 'tool-continuation';
    appendFileSync(wiresFile, JSON.stringify({wire: ++wires, turn: active?.n ?? null, type, raw})+'\n');
    if (maintenance) {
      compression++;
      const {records} = JSON.parse(messages[1].content); assert.ok(Array.isArray(records) && records.length);
      const old = records.find(x => x.role === 'user' && typeof x.text === 'string');
      const safe = old?.text?.slice(0, 45) ?? '这段聊天包含早间闲谈。';
      if (active)active.compressions = (active.compressions ?? 0)+1;
      return resp(res, JSON.stringify({diary: '我承接上面的聊天。千夏提到：'+safe+'。仍保留当时聊天和眼前选择的区别。'}), status);
    }
    if (daily) {lifeDiary++; return resp(res, '我在合成资料里记下今天的生活事件。', status);}
    if (!active) {
      event('unpaired-provider-request', null, {type, model: body.model, lastRole: last?.role ?? null});
      return res.writeHead(400, {'Content-Type': 'application/json'}).end('{"error":{"message":"synthetic harness: no active turn"}}');
    }
    const row = active, curr = measure(body, raw, now);
    row.requests.push({type, ...curr});
    if (last?.role === 'tool') {
      continuations++;
      const toolText = mergeText(last);
      if (row.toolNoticeAt !== undefined)row.toolRoundTripMs = +(now-row.toolNoticeAt).toFixed(2);
      const expectedByMode = {letter: row.n === 24 ? canaries.letterHead : canaries.letterTail, notebook: canaries.journal,
        gallery: canaries.gallery, models: '历史模型', 'memory-recall': '青鸟羽纹'};
      const e = expectedByMode[row.mode];
      if (e && !toolText.includes(e))event('tool-result-missing-marker', row, {mode: row.mode, expectedMarker: e, preview: toolText.slice(0, 320)});
      if (e)requestNotes[row.n] = {mode: row.mode, markerSeen: toolText.includes(e)};
      if (row.mode.startsWith('memory-') && ['memory-create', 'memory-revise'].includes(row.mode)) {
        row.applied = /"changed"\s*:\s*true|applied/u.test(toolText);
        if (!row.applied)event('organizer-not-applied', row, {preview: toolText.slice(0, 320)});
      }
      return resp(res, '本地联测回包 '+wireMark(row.n)+'：对应工具回执已收到。', status);
    }
    ordinary++;
    if (row.requests.filter(x => x.type === 'chat').length !== 1)event('duplicate-initial-request', row, {count: row.requests.length});
    if (last?.role !== 'user' || norm(mergeText(last)) !== row.text)event('sent-user-text-mismatch', row,
      {lastRole: last?.role ?? null, lastText: mergeText(last).slice(0, 160), expected: row.text.slice(0, 160)});
    const prior = messages.slice(0, -1);
    row.prior = previous ? {
      user: prior.some(message => {
        if (message.role !== 'user' && message.role !== 'system') return false;
        const text = norm(mergeText(message));
        return text.split('\n').some(line => line === previous.text ||
          line.endsWith('千夏曾说：' + JSON.stringify(previous.text)));
      }),
      assistant: hasMarker(prior, wireMark(previous.n)),
      source: 'actual HTTP request; text observations only',
    } : null;
    const sys = m => m.role === 'system';
    row.persona = hasMarker(messages, canaries.persona, sys); row.relationship = hasMarker(messages, canaries.relationship, sys);
    row.runtimeModelFact = messages.some(m => m.role === 'system' && mergeText(m).startsWith('【本次对话运行事实】'));
    row.receiptAsDialogue = prior.some(m => (m.role === 'assistant' || m.role === 'user') &&
      !mergeText(m).startsWith('【本轮插件参考资料】') && /"(?:memoryMatches|letterPages|diaryMatches)"\s*:/u.test(mergeText(m)));
    row.backgroundAsUser = hasMarker(messages, canaries.background, m => m.role === 'user' && !mergeText(m).startsWith('【本轮插件参考资料】'));
    if (row.receiptAsDialogue)event('tool-receipt-appears-as-dialogue', row, {});
    if (row.backgroundAsUser)event('background-marker-appears-as-owner', row, {});
    const t = toolFor(row, messages);
    if (t) {
      if (!body.tools?.some(t0 => t0.function?.name === t[0]))event('tool-not-declared', row, {tool: t[0]});
      else {row.expectedTool = t[0]; row.toolNoticeAt = performance.now(); return call(res, t[0], t[1], status);}
    }
    return resp(res, '本地联测回包 '+wireMark(row.n)+'：收到这一轮。', status);
  } catch (err) {
    summary.providerErrors.push({turn: active?.n ?? null, error: String(err?.message ?? err)});
    if (!res.headersSent)res.writeHead(500);
    res.end();
  }
});

await new Promise((resolve, reject) => provider.once('error', reject).listen(0, '127.0.0.1', resolve));
modelPort = provider.address().port;
const configDir = join(hostData, 'config'), personas = join(hostData, 'memory', 'personas');
async function seed() {
  await Promise.all([mkdir(configDir, {recursive: true}), mkdir(personas, {recursive: true})]);
  const cfg = {...stock, web: {...stock.web, host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false, password: ''}, diagnostics: {enabled: false},
    memory: {...stock.memory, root: 'memory', history_scope: 'session', history_enabled: true, diary_enabled: true, compression_trigger_percent: 59, compression_target_percent: 43},
    providers: [{id: 'long-local', name: '回环合成', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+modelPort+'/v1', api_key: 'synthetic-fixture-only'}],
    models: ['a', 'b'].map((x, i) => ({id: 'long-'+x, name: '合成线路 '+x, type: 'chat', model: 'long-route-'+x, provider: 'long-local',
      enabled: true, context_window: i === 0 ? 16384 : 12288, parameters: {temperature: 0, max_tokens: 1536}})),
    model_bindings: {chat: 'long-a'}, personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model: 'long-a', permission: 'ask'}},
    channels: {web: {persona: 'qx', permission: 'ask'}}};
  await writeFile(join(data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
  await writeFile(join(configDir, 'config.json'), JSON.stringify(cfg));
  await writeFile(join(personas, 'qx.md'), '我是千星。身份标记 '+canaries.persona+'。\n千夏是约定一起聊生活的人，关系标记 '+canaries.relationship+'。这些是虚构夹具。\n');
  const vault = openAssetVault(data, 'native-desktop-owner');
  try {
    const book = openNotebook({db: vault.db, vault});
    const letter = book.write({action: 'create', kind: 'letter', title: '一份合成旧信', body: canaries.letterHead+' '+('杉'.repeat(3070))+canaries.letterTail}).item;
    const note = book.write({action: 'create', kind: 'diary', title: '灯火日记', body: '窗边灯火亮过一次。'+canaries.journal}).item;
    const chunk = (name, payload) => {
      const body = Buffer.concat([Buffer.from(name), payload]), size = Buffer.alloc(4), check = Buffer.alloc(4);
      size.writeUInt32BE(payload.length); check.writeUInt32BE(crc32(body));
      return Buffer.concat([size, body, check]);
    };
    const header = Buffer.alloc(13); header.writeUInt32BE(24, 0); header.writeUInt32BE(18, 4); header[8] = 8; header[9] = 2;
    const pixels = Buffer.alloc((3*24+1)*18, 126); for (let i = 0; i<18; i++)pixels[i*(3*24+1)] = 0;
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
    const batch = vault.previewFiles([{name: '画作/'+canaries.gallery+'.png', bytes: png}], 'long-life-synthetic-gallery');
    assert.equal(batch.items.length, 1, 'album source preview found no accepted PNG');
    const receipt = vault.confirm(batch.batchId, batch.digest, [batch.items[0].id]);
    assert.ok(note?.id && letter?.id && receipt?.count === 1, 'synthetic fixture assets were not written');
    summary.checks.seededAssets = {letter: 1, notebookDiary: 1, galleryImage: 1};
  } finally {vault.close();}
}

const envPaths = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC)$/iu.test(k)));
const fileURL = pathToFileURL(join(project, 'acceptance', 'trial-sim-clock.mjs')).href;
const diagnostic = process.env.QX_DAILY_DIAGNOSTIC ?? '';
const clockControl = diagnostic === 'unshimmed-watchdog', inspectDiary = diagnostic === 'first-diary-stall';
assert.ok(!diagnostic || clockControl || inspectDiary, 'unknown isolated diagnostic mode');
const preload = clockControl ? fileURL : new URL('./seven-day-clock.mjs', import.meta.url).href;
summary.testClock = {business: 'simulated; existing trial-sim-clock.mjs', watchdogAndSyncRpc: clockControl ? 'unaltered simulation control' : 'real Date.now in two exact pinned host modules', diagnostic: diagnostic || null};
summary.targetTurns = clockControl ? 14 : inspectDiary ? 118 : fixture.length;
let tail = '';
async function start(at) {
  setTrialClock(clock, at);
  tail = '';
  const started = performance.now();
  child = spawn(process.execPath, [join(project, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data], {
    cwd: project, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: {...envPaths, HOME: data, USERPROFILE: data, APPDATA: data, LOCALAPPDATA: data,
      TEMP: stage, TMP: stage, TMPDIR: stage, TZ: 'Asia/Shanghai', NODE_OPTIONS: '--import='+preload, QX_DAILY_CLOCK_MODULE: fileURL, QX_SIM_NOW: at, QX_SIM_CLOCK: clock, QX_SIM_TRACE: clockTrace},
  });
  exit = once(child, 'exit'); void exit.catch(() => {});
  child.stdin.on('error', () => {});
  child.stderr.setEncoding('utf8').on('data', s => {tail = (tail+s).slice(-6000);});
  const ready = new Promise((good, bad) => {
    let acc = '';
    child.stdout.setEncoding('utf8').on('data', s => {
      acc += s; let n;
      while ((n = acc.indexOf('\n')) >= 0) {
        const text = acc.slice(0, n).trimEnd(); acc = acc.slice(n+1);
        if (/插件执行无响应|插件接口等待超时|插件已失效|插件失效|Plugin.*failed/u.test(text))
          (summary.hostDiagnostics ??= []).push(text.slice(0, 600));
        if (text.startsWith('QX-NATIVE-READY '))try {good(JSON.parse(text.slice(16)));} catch (e) {bad(e);}
      }
    });
    exit.then(() => bad(Error('Native host exited before ready: '+tail)), bad);
  });
  const info = await bound(ready, 30000, 'ready'); url = info.url; assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u);
  const thisStart = {ordinal: summary.starts.length+1, pid: child.pid, at, readyMs: elapsed(started)};
  summary.starts.push(thisStart);
  const login = await fetch(url+'/api/login', {method: 'POST', headers: {Origin: url, 'Content-Type': 'application/json'}, body: '{"password":""}'});
  assert.equal(login.status, 200);
  cookie = login.headers.get('set-cookie').split(';', 1)[0];
  const authAt = performance.now();
  const first = await plugin('private', {action: 'read'});
  thisStart.firstPrivatePageMs = elapsed(authAt);
  if (session)assert.equal(first.session, session, 'same owner window after restart');
  else session = first.session;
  assert.match(session, /^web_[a-f0-9]{32}$/u);
  ws = new WebSocket(url.replace(/^http:/u, 'ws:')+'/ws/chat', {headers: {Cookie: cookie, Origin: url}}); ws.on('error', () => {});
  await bound(once(ws, 'open'), 9000, 'chat WS');
  thisStart.firstUsableWindowMs = elapsed(started);
  return first;
}
async function stop() {
  if (ws) {ws.terminate(); ws = null;}
  if (!child)return;
  const processRef = child, t = performance.now();
  if (child.exitCode === null && child.signalCode === null)child.stdin.end('stop\n');
  let result;
  try {
    result = await bound(exit, 18000, 'graceful host stop');
    summary.stops.push({pid: child.pid, code: result[0], signal: result[1], ms: elapsed(t)});
    assert.equal(result[0], 0, 'host stop failed');
  } finally {
    if (processRef.exitCode === null && processRef.signalCode === null) {processRef.kill(); await bound(exit, 3500, 'forced cleanup').catch(() => {});}
    child = null;
  }
}
async function api(route, body) {
  const init = {headers: {Cookie: cookie, Origin: url}, signal: AbortSignal.timeout(20000)};
  if (body !== undefined) {init.method = 'POST'; init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body);}
  const res = await fetch(url+route, init);
  const js = await res.json();
  assert.equal(res.status, 200, route+' HTTP '+res.status+' '+JSON.stringify(js).slice(0, 180));
  return js;
}
const plugin = (path, body) => api('/plugins/qx-life/'+path, body);
const context = () => api('/api/session/context?id='+encodeURIComponent(session));
async function setContext() {
  const {policy} = await context();
  await api('/api/session/context', {id: session, context: {...policy, diary_enabled: true, history_enabled: true, budget_tokens: 10000,
    compression_trigger_percent: 59, compression_target_percent: 43}});
}
async function choose(id) {
  const {revision, timezone, providers, models, bindings, personas} = await api('/api/model-config');
  const personaModels = Object.fromEntries(personas.map(x => [x.id, x.model ?? null])); personaModels.qx = 'long-'+id;
  await api('/api/model-config', {revision, timezone, providers, models, bindings, personaModels});
}
async function send(unit) {
  const row = active = {...unit, requests: []}, started = performance.now(), clientMessageId = 'web_'+randomUUID().replaceAll('-', '');
  row.clientMessageId = clientMessageId;
  const socket = ws; let text = '', doneFrames = 0, firstChunk = null;
  const p = Promise.withResolvers();
  const handler = raw => {
    try {
      const f = JSON.parse(String(raw));
      if (f.type === 'chunk' && typeof f.text === 'string') {firstChunk ??= elapsed(started); text += f.text;}
      if (f.type === 'done') {doneFrames++; p.resolve();}
      if (f.type === 'error')p.reject(Error(String(f.message ?? f.error ?? JSON.stringify(f))));
    } catch (e) {p.reject(e);}
  };
  const ended = () => p.reject(Error('WebSocket closed while awaiting turn'));
  socket.on('message', handler); socket.once('close', ended);
  try {
    socket.send(JSON.stringify({text: unit.text, session, expectedSession: session, persona: 'qx', clientMessageId}));
    await bound(p.promise, 25000, 'turn '+unit.n);
  } catch (err) {
    row.error = String(err.message ?? err);
    event('turn-error', unit, {error: row.error});
    if (/timed out|closed while awaiting/u.test(row.error))throw err;
  } finally {
    socket.off('message', handler); socket.off('close', ended); active = null;
    const first = row.requests.find(r => r.type === 'chat'), {requests, n, at, day, mode} = row;
    const receipt = {n, day, at, mode, e2eMs: elapsed(started), preProviderMs: first ? +(first.at-started).toFixed(2) : null, firstChunkMs: firstChunk,
      empty: !text.trim(), localProbeMarker: text.includes(wireMark(n)), doneFrames, providerCalls: requests.length,
      continuationCalls: requests.filter(r => r.type === 'tool-continuation').length, compressions: row.compressions ?? 0,
      prior: row.prior ?? null, persona: row.persona ?? null, relationship: row.relationship ?? null, runtimeModelFact: row.runtimeModelFact ?? null,
      memoryWriteUpperBoundMs: row.expectedTool === 'qx_organize_memory' ? (row.toolRoundTripMs ?? null) : null,
      toolRoundTripMs: row.toolRoundTripMs ?? null, applied: row.applied ?? null, request: first ?? null, error: row.error ?? null};
    traces.push(receipt); sentRows.push({n, clientMessageId, text: unit.text, answer: text});
    appendFileSync(turnsFile, JSON.stringify(receipt)+'\n');
    if (!row.error && receipt.empty)event('empty-chat-response', unit, {});
    if (text.trim() && !receipt.localProbeMarker)event('different-from-local-provider-marker', unit, {preview: text.slice(0, 160)});
  }
}
async function filesUnder(dir) {
  const paths = [];
  for (const e of await readdir(dir, {withFileTypes: true})) {
    const p = join(dir, e.name);
    if (e.isDirectory())paths.push(...await filesUnder(p));
    else if (e.isFile())paths.push(p);
  }
  return paths;
}
const statBytes = async files => (await Promise.all(files.map(p => stat(p).then(x => x.size).catch(e => {if (e.code === 'ENOENT')return 0; throw e;})))).reduce((a, b) => a+b, 0);
function rss() {
  if (process.platform === 'win32')return null;
  try {const n = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(child.pid)], {encoding: 'utf8'}).trim()); return n>0 ? n*1024 : null;} catch {return null;}
}
async function sample(turn) {
  const files = await filesUnder(data), p = await context();
  const qx = p.qx_context;
  return {...traces.at(-1), localHostPid: child.pid, rssBytes: rss(), sqliteMainBytes: await statBytes(files.filter(x => /\.(?:sqlite|db)$/u.test(x))),
    sqliteWalBytes: await statBytes(files.filter(x => /\.(?:sqlite|db)-wal$/u.test(x))),
    archivedEpisodeBytes: await statBytes(files.filter(x => /[\\/]episodes[\\/].+\.jsonl$/u.test(x))),
    nativeDaily: qx?.daily ? {status: qx.daily.result, covered: qx.daily.covered ?? null} : null,
    actualModelWindow: p.model?.context_window ?? null, compressionRequestsSoFar: compression, providerCallsSoFar: wires,
    contextCompositionPreview: qx?.breakdown?.tokens ?? null, turn: summarizeMetricsTurn(turn)};
}
function summarizeMetricsTurn(turn) {return {n: turn.n, day: turn.day, mode: turn.mode};}
function stats(rows, key) {
  const s = rows.map(x => x[key]).filter(Number.isFinite).sort((a, b) => a-b);
  return s.length ? {p50: s[Math.floor((s.length-1)*.5)], p95: s[Math.floor((s.length-1)*.95)], max: s.at(-1), observations: s.length} : null;
}

async function appointmentCheck(unit, expected) {
  const {world} = await plugin('world', {action: 'read'});
  const row = world.activities.find(x => x.title === '给木盒上蜡');
  summary.checks[expected === 'cancelled' ? 'appointmentCancelled' : 'appointmentCreated'] = {state: row?.state ?? null, dueAt: row?.dueAt ?? null};
  if (row?.state !== expected)event('appointment-state-differs', unit, {expected, observed: row?.state ?? null});
}
async function background(unit) {
  const at = Date.parse(unit.at);
  const r = await plugin('world', {action: 'plan', title: canaries.background+' 纸鹤阅览', dueAt: at-5000});
  const entry = r.world.activities.find(x => x.title.startsWith(canaries.background));
  assert.equal(entry?.state, 'due', 'synthetic world activity did not reach its due state');
  const done = await plugin('world', {action: 'complete', id: entry.id, rev: entry.rev, session});
  summary.checks.background = {created: true, triggerTurn: unit.n, initial: 'due', evidenceSaved: done.evidenceSaved ?? null,
    state: done.world.activities.find(x => x.id === entry.id)?.state ?? null,
    events: (done.world.events ?? []).filter(x => x.activityId === entry.id).map(x => ({type: x.type, class: x.class, source: x.source}))};
}
async function persisted() {
  const files = await filesUnder(data);
  const episodes = files.filter(x => /[\\/]episodes[\\/][^\\/]+\.jsonl$/u.test(x) && x.split(/[\\/]/u).includes(session));
  const all = (await Promise.all(episodes.map(p => readFile(p, 'utf8')))).flatMap(t => t.trimEnd().split('\n').filter(Boolean).map(JSON.parse));
  const rows = all.filter(x => x.type === 'message');
  const asUser = rows.filter(x => x.role === 'user'), asAssistant = rows.filter(x => x.role === 'assistant');
  const text = x => typeof x.text === 'string' ? x.text : mergeText(x);
  const storedTexts = new Map();
  for (const x of asUser)storedTexts.set(text(x), (storedTexts.get(text(x)) ?? 0)+1);
  const expectedTexts = new Map();
  for (const x of sentRows)expectedTexts.set(x.text, (expectedTexts.get(x.text) ?? 0)+1);
  const textDiff = [...new Set([...storedTexts.keys(), ...expectedTexts.keys()])].filter(k => storedTexts.get(k) !== expectedTexts.get(k))
    .map(k => ({text: k.slice(0, 160), stored: storedTexts.get(k) ?? 0, expected: expectedTexts.get(k) ?? 0}));
  const countBy = new Map();
  for (const x of asAssistant)for (const m of text(x).matchAll(/QL_TURN_(\d{3})\b/gu))countBy.set(+m[1], (countBy.get(+m[1]) ?? 0)+1);
  const markerDiff = sentRows.filter(r => r.answer.includes(wireMark(r.n)) && countBy.get(r.n) !== 1)
    .map(r => ({turn: r.n, occurrences: countBy.get(r.n) ?? 0}));
  const memoryPath = files.find(x => x.endsWith('/qx-memory.sqlite') || x.endsWith('\\qx-memory.sqlite'));
  assert.ok(memoryPath, 'isolated memory ledger not found');
  const db = new DatabaseSync(memoryPath, {readOnly: true});
  let pref;
  try {pref = db.prepare('SELECT text,status FROM qx_memories WHERE text IN (?,?) ORDER BY rowid').all(canaries.memoryFirst, canaries.memoryNext);}
  finally {db.close();}
  const currentCount = asUser.filter(x => text(x).includes(canaries.background)).length;
  summary.checks.archive = {episodes: episodes.length, persistedUsers: asUser.length, persistedAssistants: asAssistant.length,
    usersDiff: textDiff, answersDiff: markerDiff, backgroundAsUserRows: currentCount};
  summary.checks.preferenceLedger = pref;
  if (textDiff.length || markerDiff.length)event('archive-not-exact', null, {userDifferences: textDiff.length, assistantDifferences: markerDiff.length});
  if (pref.filter(x => x.text === canaries.memoryFirst && x.status === 'superseded').length !== 1 ||
     pref.filter(x => x.text === canaries.memoryNext && x.status === 'current').length !== 1 || pref.length !== 2)
    event('preference-ledger-differs', null, {rows: pref});
}
let infraError = null;
try {
  await seed();
  const initial = await start(fixture[0].at);
  const gate = await plugin('private', {action: 'lifeSettings', session, settings: {revision: initial.life.revision, enabled: false,
    autoMemory: true, recallPaused: false, modelId: 'long-a', dailyAt: '23:59'}});
  assert.equal(gate.life.autoMemory, true);
  await setContext();
  for (const unit of fixture.slice(0, summary.targetTurns)) {
    setTrialClock(clock, unit.at);
    if (unit.n === 132 || unit.n === 226) {await stop(); await start(unit.at);}
    if (unit.n === 151)await choose('b');
    if (unit.n === 260)await choose('a');
    if (unit.n === 42) {
      try {await background(unit);}
      catch (e) {event('background-setup-not-exercised', unit, {error: e.message});}
    }
    await send(unit);
    if (['appointment-check', 'appointment-cancel-check'].includes(unit.mode)) {
      try {await appointmentCheck(unit, unit.mode === 'appointment-check' ? 'scheduled' : 'cancelled');}
      catch (e) {event('appointment-probe-unavailable', unit, {error: e.message});}
    }
    if (inspectDiary && [35, 36, 68, 69, 87, 88, 89, 90, 116, 117, 118].includes(unit.n)) {
      const p = join(hostData, 'memory', 'sessions', session, 'knowledge', 'state.json');
      const state = await readFile(p, 'utf8').then(JSON.parse).catch(e => ({readError: e.message}));
      (summary.diaryStateAt ??= {})[unit.n] = {paused: state.diary_failures ?? null, reason: state.readError ?? null,
        entries: (state.diaries ?? []).map(x => ({coverage: x.source_ids.length, created: x.created_at, range: x.time_range})),
        usageRequests: state.usage?.memory?.requests ?? null};
    }
    if ([1, 50, 100, 132, 151, 200, 226, 260, 300].includes(unit.n)) {
      summary.checkpoints[unit.n] = await sample(unit);
      process.stdout.write(JSON.stringify({checkpoint: unit.n, requests: wires, compression, rssBytes: summary.checkpoints[unit.n].rssBytes,
        archiveEpisodesBytes: summary.checkpoints[unit.n].archivedEpisodeBytes})+'\n');
    }
    previous = unit;
  }
  await stop();
  await persisted();
} catch (e) {
  infraError = String(e?.stack ?? e);
  process.stderr.write(infraError+'\n');
} finally {
  try {await stop();} catch (e) {summary.cleanupError = String(e?.message ?? e);}
  provider.closeAllConnections(); await new Promise(done => provider.close(done));
  const clockInit = await readFile(clockTrace, 'utf8').then(t => t.trim().split('\n').map(JSON.parse)).catch(() => []);
  summary.clockSamples = clockInit.map(({simulatedAt, threadId, isMainThread, timezoneOffsetMinutes}) => ({simulatedAt, threadId, isMainThread, timezoneOffsetMinutes}));
  await rm(stage, {recursive: true, force: true});
  summary.completed = traces.length;
  summary.turnErrors = traces.filter(x => x.error).map(x => ({n: x.n, error: x.error}));
  summary.emptyTurns = traces.filter(x => x.empty).map(x => x.n);
  summary.missingPriorObserved = {user: traces.filter(x => x.prior?.user === false).map(x => x.n), assistant: traces.filter(x => x.prior?.assistant === false).map(x => x.n),
    notes: 'Literal scan of prior request messages; repeat short text is not an independent unique anchor. Assistant markers are unique.'};
  summary.personaMissing = traces.filter(x => x.persona === false).map(x => x.n);
  summary.relationshipMissing = traces.filter(x => x.relationship === false).map(x => x.n);
  summary.requests = {all: wires, chatFirst: ordinary, toolContinuation: continuations, compression, lifeDiary,
    other: wires-ordinary-continuations-compression-lifeDiary};
  summary.timing = {localWsRoundTrip: stats(traces, 'e2eMs'), preProvider: stats(traces, 'preProviderMs'), firstVisibleChunk: stats(traces, 'firstChunkMs'),
    memoryWriteUpperBound: stats(traces, 'memoryWriteUpperBoundMs')};
  summary.wireSha256 = await readFile(wiresFile).then(buf => createHash('sha256').update(buf).digest('hex')).catch(() => null);
  summary.toolReceipts = requestNotes;
  summary.limits = [
    'Real desktop native host and WS protocol, not browser rendering, real QQ, production profile or human conversational quality.',
    'Trial clock preload changes business wall-clock reads in isolated processes; plugin watchdog/sync RPC Date.now and their timers stay real. No source edits and no liveness thresholds changed. Sleep and elapsed 7-day scheduler behavior are not proven.',
    'Per-turn monotonic time includes socket/loopback and test capture. Memory write timing is organizer tool round-trip upper bound; SQLite transaction time is not isolated.',
    'Context figures use product request-audit estimates on actual received JSON, not provider tokenizer/TPS. Plugin reference may mix sources; automatic recall sub-share is not independently attributed.',
    'RSS is host OS process RSS only when available: normal SQLite/cache/GC growth or restart resets are not proof of a leak.',
    'Scripted replies verify delivery, not naturalness, repeated questions or reasoning. No real provider/credentials configured and no QQ traffic initialized.',
    'Raw wire JSON and per-turn logs contain only synthetic content; outputs stay local, do not commit them.'
  ];
  if (infraError) {summary.infrastructureOrAssertionError = infraError; summary.lastHostStderr = tail;}
  summary.complete = !diagnostic && summary.completed === 300 && !infraError;
  summary.cleanTransport = summary.complete && !summary.turnErrors.length && !summary.emptyTurns.length && !summary.providerErrors.length && summary.findings.length === 0;
  await writeFile(join(out, 'summary.json'), JSON.stringify(summary, null, 2)+'\n');
  process.stdout.write(JSON.stringify({complete: summary.complete, cleanTransport: summary.cleanTransport, completed: summary.completed,
    requests: summary.requests, empty: summary.emptyTurns.length, findings: summary.findings.length, summary: 'summary.json'})+'\n');
  if (!summary.cleanTransport)process.exitCode = 1;
}
