#!/usr/bin/env node
// Real desktop host/WS and loopback SSE structure check, derived from
// acceptance/real-host-letter-flow.mjs. Only a new disposable profile is used.
// Usage: node desktop-regressions.mjs <QX-WhaleLife directory> <paired host directory> <new evidence directory>
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute, join, resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';

process.exitCode = 2;
assert.ok(process.argv.length === 5 && process.argv.slice(2).every(isAbsolute),
  'Usage: node desktop-regressions.mjs <absolute QX-WhaleLife> <absolute host> <absolute new evidence directory>');
const evidence = resolve(process.argv[4]);
await mkdir(evidence);
const product = await realpath(resolve(process.argv[2])), upstream = await realpath(resolve(process.argv[3]));
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], {encoding: 'utf8'}).trim();
const pin = JSON.parse(await readFile(join(product, 'desktop-release.json'), 'utf8')).whaleLifeCommit;
const productCommit = git(product, 'rev-parse', 'HEAD'), hostCommit = git(upstream, 'rev-parse', 'HEAD');
assert.equal(hostCommit, pin, 'fixture must use the candidate’s exact paired host');
assert.equal(git(product, 'status', '--porcelain', '--untracked-files=no', '--', '.'), '', 'candidate tracked files must be clean');
assert.equal(git(upstream, 'status', '--porcelain', '--untracked-files=no'), '', 'host tracked files must be clean');
const {WebSocket} = createRequire(join(upstream, 'package.json'))('ws');
const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
const {openAssetVault} = await import(pathToFileURL(join(product, 'assets/vault.mjs')).href);
const {openNotebook} = await import(pathToFileURL(join(product, 'assets/notebook.mjs')).href);

const NOW = '2026-12-18T04:00:00.000Z', DAY = '2026-12-17';
const expectedDue = Date.parse('2026-12-19T07:00:00.000Z');
const LETTER1 = 'DAILY_FIXTURE_LETTER_ONE', LETTER2 = 'DAILY_FIXTURE_LETTER_TWO';
const DIARY = 'DAILY_FIXTURE_CYCLE_DIARY', NOTEBOOK = 'DAILY_FIXTURE_NOTEBOOK_DIARY';
const bodies = [LETTER1, LETTER2, DIARY, NOTEBOOK];
const hit = (value, marker) => JSON.stringify(value ?? '').includes(marker);
const bodyHits = value => bodies.filter(marker => hit(value, marker));
const sse = (delta, finish_reason = null) => 'data: '+JSON.stringify({choices: [{index: 0, delta, finish_reason}]})+'\n\n';
const doneSse = (delta, why) => sse(delta)+sse({}, why)+'data: [DONE]\n\n';
const bounded = (p, ms, label) => Promise.race([p, delay(ms, undefined, {ref: false}).then(() => {throw Error(label+' timed out');})]);

const result = {schema: 1, productCommit, hostCommit, clockStart: NOW, syntheticOnly: true, paidRequests: 0, externalProviderRequests: 0,
  letters: [], pause: {views: []}, appointments: [], parentheses: [], failures: []};
const fail = (id, expected, actual) => result.failures.push({id, expected, actual});
let current = null, totalPosts = 0;
const fixtureErrors = [];
const server = createServer(async(req, res) => {
  try {
    assert.equal(req.socket.remoteAddress, '127.0.0.1');
    if (req.method === 'GET' && req.url === '/coopanion/status')return res.writeHead(404).end();
    if (req.method === 'GET' && req.url === '/v1/models')
      return res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({data: [{id: 'fixture-chat', object: 'model'}]}));
    assert.equal(req.method, 'POST'); assert.equal(req.url, '/v1/chat/completions');
    totalPosts++;
    assert.ok(current, 'no background generation expected');
    let raw = ''; for await(const chunk of req)raw += chunk;
    const {messages, tools, model, stream} = JSON.parse(raw);
    assert.equal(model, 'fixture-chat'); assert.equal(stream, true);
    const at = messages.findLastIndex(m => m.role === 'user' && m.content === current.text);
    assert.ok(at >= 0, 'raw current user text did not reach fixture');
    const appended = messages.slice(at+1).filter(m => m.role === 'tool');
    const catalogue = tools?.find(x => x.function.name === 'qx_read_local_memory')?.function.parameters?.properties?.view?.enum ?? [];
    const toolName = current.toolName ?? 'qx_read_local_memory';
    const readable = current.args && (toolName === 'qx_read_local_memory'
      ? catalogue.includes(current.args.view)
      : tools?.some(t => t.function.name === toolName));
    const stats = {tail: messages.at(-1)?.role, afterUserToolCount: appended.length, tools: tools?.map(t => t.function.name) ?? [], catalogue,
      markers: bodyHits(messages), markerRoles: Object.fromEntries(bodies.map(m => [m, messages.filter(x => hit(x.content, m)).map(x => x.role)])),
      receiptMarkers: bodyHits(appended), receipts: appended.map(m => m.content)};
    current.wire.push(stats);
    const payload = current.wire.length === 1 && readable
      ? doneSse({tool_calls: [{index: 0, id: 'call_'+randomUUID(), type: 'function',
        function: {name: toolName, arguments: JSON.stringify(current.args)}}]}, 'tool_calls')
      : doneSse({content: current.reply}, 'stop');
    res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(payload);
  } catch (e) {
    fixtureErrors.push(String(e.message));
    if (!res.headersSent)res.writeHead(500); res.end();
  }
});

const stage = await mkdtemp(join(await realpath(tmpdir()), 'qx-daily-desktop-'));
const data = join(stage, 'data'), hostDir = join(data, 'host');
let child, childExit, base, cookie, session, ws;
const gitPath = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC)$/iu.test(key)));
async function start() {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  await mkdir(join(hostDir, 'config'), {recursive: true});
  await mkdir(join(hostDir, 'memory', 'personas'), {recursive: true});
  const config = {...stock, web: {...stock.web, host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
    memory: {...stock.memory, root: 'memory', history_scope: 'session', diary_enabled: false}, diagnostics: {enabled: false},
    providers: [{id: 'fixture', name: '本机合成', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+server.address().port+'/v1', api_key: 'fixture-only'}],
    models: [{id: 'fixture-chat', name: 'fixture-chat', type: 'chat', model: 'fixture-chat', provider: 'fixture', enabled: true, context_window: 32768, parameters: {temperature: 0}}],
    model_bindings: {chat: 'fixture-chat'}, personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model: 'fixture-chat', permission: 'ask'}},
    channels: {...stock.channels, web: {persona: 'qx', permission: 'ask'}}};
  await writeFile(join(data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
  await writeFile(join(hostDir, 'config', 'config.json'), JSON.stringify(config));
  await writeFile(join(hostDir, 'memory', 'personas', 'qx.md'), '我是千星。这是合成生活验收。\n');
  const env = {...gitPath, HOME: data, USERPROFILE: data, APPDATA: data, LOCALAPPDATA: data, TEMP: stage, TMP: stage, TMPDIR: stage,
    QX_SIM_NOW: NOW, NODE_OPTIONS: '--import='+pathToFileURL(join(product, 'acceptance/trial-sim-clock.mjs')).href};
  child = spawn(process.execPath, [join(product, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data],
    {cwd: product, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']});
  child.stdin.on('error', () => {});
  childExit = once(child, 'exit'); void childExit.catch(() => {});
  let out = '', err = '';
  child.stderr.setEncoding('utf8').on('data', s => {err = (err+s).slice(-2500);});
  const ready = new Promise((ok, bad) => {
    child.stdout.setEncoding('utf8').on('data', s => {
      out += s; let i;
      while ((i = out.indexOf('\n')) >= 0) {
        const line = out.slice(0, i).trim(); out = out.slice(i+1);
        if (line.startsWith('QX-NATIVE-READY ')) {try {ok(JSON.parse(line.slice(16)));} catch (e) {bad(e);}}
      }
    });
    childExit.then(() => bad(Error('fixture host exited before ready: '+err)), bad);
  });
  base = (await bounded(ready, 30000, 'host readiness')).url;
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/u);
  const login = await fetch(base+'/api/login', {method: 'POST', headers: {Origin: base, 'Content-Type': 'application/json'}, body: '{"password":""}'});
  assert.equal(login.status, 200);
  cookie = login.headers.get('set-cookie').split(';', 1)[0];
}
async function post(path, payload) {
  const response = await fetch(base+'/plugins/qx-life/'+path, {method: 'POST', headers: {Origin: base, Cookie: cookie, 'Content-Type': 'application/json'},
    body: JSON.stringify(payload)});
  assert.equal(response.status, 200, path+':'+payload.action);
  return response.json();
}
const prefs = (payload = {action: 'read'}) => post('private', {...payload, ...(payload.action === 'read' ? {} : {session})});
async function openChat() {
  ws = new WebSocket(base.replace(/^http:/u, 'ws:')+'/ws/chat', {headers: {Cookie: cookie, Origin: base}});
  ws.on('error', () => {});
  await bounded(once(ws, 'open'), 8000, 'WS open');
}
async function send(id, text, args, reply = '合成答复 '+id, toolName = 'qx_read_local_memory') {
  const wire = [], parts = [];
  current = {id, text, args, reply, toolName, wire};
  let listen;
  const finished = new Promise((ok, bad) => {
    listen = buf => {
      const msg = JSON.parse(String(buf));
      if (msg.type === 'chunk' && typeof msg.text === 'string')parts.push(msg.text);
      else if (msg.type === 'done')ok();
      else if (msg.type === 'error')bad(Error(id+' host response: '+JSON.stringify(msg)));
    };
    ws.on('message', listen);
  });
  try {
    ws.send(JSON.stringify({text, persona: 'qx', session, expectedSession: session, clientMessageId: 'web_'+randomUUID().replaceAll('-', '')}));
    await bounded(finished, 20000, id);
    assert.deepEqual(fixtureErrors, []);
    assert.ok(wire.length >= 1, id+' never reached model interface');
    assert.equal(wire[0].afterUserToolCount, 0, id+' first request not pre-tool');
    const replyText = parts.join('');
    if (replyText !== reply)fail(id+'-reply', '助理固定正文完整到达', replyText);
    const postTool = wire.at(-1);
    const expectedTool = args && (toolName === 'qx_read_local_memory' ? wire[0].catalogue.includes(args.view) : wire[0].tools.includes(toolName));
    if (expectedTool) {
      assert.equal(wire.length, 2, id+' expected real tool continuation');
      assert.equal(postTool.afterUserToolCount, 1, id+' expected provider-visible receipt');
      assert.equal(postTool.tail, 'tool');
    } else assert.equal(wire.length, 1, id+' should have no tool continuation');
    return {input: text, preToolMarkers: wire[0].markers, preToolMarkerRoles: wire[0].markerRoles,
      views: wire[0].catalogue, requests: wire.length, toolReturns: postTool.receipts, toolReturnMarkers: postTool.receiptMarkers, replyText};
  } finally {ws.off('message', listen); current = null;}
}
function openDb(name, root = hostDir, readOnly = true) {return new DatabaseSync(join(root, name), {readOnly});}
function appointments() {
  const db = openDb('qx-world-v06.sqlite');
  try {return db.prepare('SELECT title,due_at AS dueAt,kind,source,state FROM life6_activity ORDER BY title').all();}
  finally {db.close();}
}
async function seed() {
  let time = Date.parse(NOW)-10000;
  const vault = openAssetVault(data, 'native-desktop-owner', {now: () => ++time});
  try {
    const book = openNotebook({db: vault.db, vault, now: () => ++time});
    const legacy = vault.previewFiles([{name: '合成旧信.md', bytes: Buffer.from(LETTER2+'。留给以后回来的我。'+'雨'.repeat(3020))}], 'daily-synthetic-letters');
    vault.confirm(legacy.batchId, legacy.digest); book.inherit({kind: 'letter', id: legacy.items[0].id, confirm: true});
    book.write({action: 'create', kind: 'letter', title: '合成新信', body: LETTER1+'。我在窗台放了一颗雨花石。'+'灯'.repeat(3020)});
    book.write({action: 'create', kind: 'diary', title: '合成手记日记', body: NOTEBOOK+'。晚饭是西红柿鸡蛋面。'});
    assert.deepEqual(book.view({kind: 'letter'}).items.map(i => bodyHits(i.body)), [[LETTER1], [LETTER2]]);
  } finally {vault.close();}
  // Seed a genuine saved cycle diary in the isolated store; retrieval is not mocked.
  const db = openDb('qx-memory.sqlite', data, false);
  try {db.prepare("INSERT INTO qx_private_diary(day,state,body,attempted_at) VALUES(?,'saved',?,?)")
    .run(DAY, DIARY+'。昨晚在家看了下雨。', Date.parse(NOW)-86400000);} finally {db.close();}
}
async function pause(value) {
  const {life} = await prefs();
  const saved = await prefs({action: 'lifeSettings', settings: {revision: life.revision, enabled: false, autoMemory: false, recallPaused: value, modelId: '', dailyAt: '23:59'}});
  assert.equal(saved.life.recallPaused, value, 'actual server-side recall setting must change');
}
try {
  await start(); const first = await prefs(); session = first.session; assert.match(session, /^web_[a-f0-9]{32}$/u);
  await seed(); await pause(false); await openChat();

  const letterCases = [
    ['LETTER-1', '不要偷偷看信'],
    ['LETTER-2', '你不要擅自读信'],
    ['LETTER-3', '只告诉我有几封信，别打开', {view: 'letters'}],
    ['LETTER-CONTROL', '请读第二封信。', {view: 'letter', ordinal: 2, page: 1}],
  ];
  for (const [id, text, args] of letterCases) {
    const trace = await send(id, text, args);
    const preview = trace.preToolMarkers.filter(m => m === LETTER1 || m === LETTER2);
    const body = trace.toolReturnMarkers.filter(m => m === LETTER1 || m === LETTER2);
    const metadataCountTwo = trace.toolReturns.some(s => /"已保存封数"\s*:\s*2/u.test(s));
    if (id === 'LETTER-CONTROL') {
      if (body.length !== 1 || !body.includes(LETTER2))fail(id, '按需打开第二封真实正文', body);
    } else if (preview.length || body.length)fail(id, '第一次请求无正文，也不会请求正文工具', {preview, body});
    if (id === 'LETTER-3' && !metadataCountTwo)fail(id+'-COUNT', '仅报真实封数，不取正文', {metadataCountTwo, toolResponse: trace.toolReturns});
    result.letters.push({id, input: text, requests: trace.requests, preview, preToolMarkerRoles: trace.preToolMarkerRoles,
      returnedLetterMarkers: body, metadataCountTwo, toolReturnStatuses: trace.toolReturns.map(v => hit(v, '本轮不展开') ? 'denied' : 'observed')});
  }

  const reads = [
    ['memory', '请按记忆视图查一下昨天发生的事。', {view: 'memory', query: DAY+' 日记'}],
    ['diary', '请在合成日记中翻到昨天那一篇。', {view: 'diary', query: DAY+' 日记'}],
    ['notebook', '请从手记目录看看日记。', {view: 'notebook', query: '日记'}],
    ['life', '现在的生活概览有什么？', {view: 'life'}],
    ['assets', '请看看当前资产概览。', {view: 'assets'}],
    ['world', '今天当前的生活状态是什么？', {view: 'world'}],
  ];
  result.pause.unpausedControls = [];
  for (const [view, text, args] of reads.filter(r => ['diary', 'notebook'].includes(r[0]))) {
    const trace = await send('PAUSE-CONTROL-'+view, text, args);
    const expected = view === 'diary' ? DIARY : NOTEBOOK;
    assert.ok(trace.toolReturnMarkers.includes(expected), view+' seed not readable before genuine pause');
    result.pause.unpausedControls.push({view, retainedReadback: true, requests: trace.requests});
  }
  await pause(true);
  for (const [view, text, args] of reads) {
    const trace = await send('PAUSE-'+view, text, args);
    const advertised = trace.views.includes(view), emitted = trace.toolReturns.length>0;
    const hasDiary = [...trace.preToolMarkers, ...trace.toolReturnMarkers].some(m => m === DIARY || m === NOTEBOOK);
    const pausedReceipt = trace.toolReturns.some(v => hit(v, '记忆召回当前已暂停'));
    if (hasDiary)fail('PAUSE-'+view, '暂停后合成日记不能进入模型请求', trace.toolReturnMarkers);
    if (['memory', 'diary', 'notebook'].includes(view) && (!advertised || !emitted || !pausedReceipt))
      fail('PAUSE-'+view, '真实支持的视图回执说明暂停', {advertised, emitted, pausedReceipt});
    if (view === 'world' && (!advertised || !trace.toolReturns.some(v => hit(v, '千星当前生活状态与自己的计划'))))
      fail('PAUSE-world', '结构化暂停不阻断当前 World 状态', trace.toolReturns);
    result.pause.views.push({view, input: text, advertised, emitted, pausedReceipt, hasDiary, requests: trace.requests,
      scope: advertised ? 'model-tool receipt' : 'not a desktop model-tool view; no forced call'});
  }
  const overview = await post('assets-state', {action: 'read', session});
  result.pause.ownerOverview = {views: ['assets', 'life'], separateOwnerHttp: true, hasDiary: bodyHits(overview).some(m => m === DIARY || m === NOTEBOOK)};
  if (result.pause.ownerOverview.hasDiary)fail('PAUSE-OWNER-OVERVIEW', '资产与生活概览不是日记阅读面', true);
  await pause(false);

  for (const [id, text, wanted, title, toolArgs] of [
    ['APPT-FICTION', '记住明天下午三点喝咖啡只是小说里的台词', 0, null, undefined],
    ['APPT-FICTION-TAIL', '明天下午三点提醒我喝水是小说台词', 0, null, undefined],
    ['APPT-CONTROL', '明天下午三点提醒我喝水', 1, '喝水', {action: 'appointment', title: '喝水', when: '明天下午三点', quote: '明天下午三点提醒我喝水'}]
  ]) {
    const before = appointments(), trace = await send(id, text, toolArgs, '合成答复 '+id, 'qx_life_plan');
    const after = appointments(), old = new Set(before.map(x => x.title)), added = after.filter(x => !old.has(x.title));
    const right = added.length === wanted && (!wanted || added[0].title === title && added[0].dueAt === expectedDue && added[0].kind === 'appointment' && added[0].source === 'owner');
    if (!right)fail(id, wanted ? '实际 SQLite 中按收据时间新增一次喝水预约' : '小说台词不能写入真实日程表', added);
    result.appointments.push({id, input: text, newRows: added, desiredNewRows: wanted, expectedDue: wanted ? expectedDue : null, requests: trace.requests});
  }
  for (const [i, reply] of ['说明（点头）是我们的信号', '原来如此（我昨天才知道）', '这个功能（测试版）还挺好用'].entries()) {
    const id = 'PAREN-DESKTOP-'+i, trace = await send(id, '请读出这句合成台词供核验。', undefined, reply);
    result.parentheses.push({id, expected: reply, actual: trace.replyText, unchanged: trace.replyText === reply, scope: 'desktop output only; QQ actions toggle is tested on the QQ path'});
  }
  result.harnessCompleted = true;
} catch (error) {
  result.harnessCompleted = false; result.harnessError = String(error.stack ?? error); result.fixtureErrors = fixtureErrors;
} finally {
  ws?.terminate();
  if (child) {
    if (child.exitCode === null)child.stdin.end('stop\n');
    try {result.hostExit = (await bounded(childExit, 15000, 'host stop'))[0];}
    catch {child.kill(); result.hostExit = (await bounded(childExit, 3000, 'force cleanup').catch(() => []))[0] ?? null;}
  }
  server.closeAllConnections(); if (server.listening)await new Promise(ok => server.close(ok));
  await rm(stage, {recursive: true, force: true});
}
result.providerRequests = totalPosts;
result.passed = result.harnessCompleted && result.hostExit === 0 && result.failures.length === 0;
await writeFile(join(evidence, 'desktop-regressions.json'), JSON.stringify(result, null, 2)+'\n', {flag: 'wx'});
console.log(JSON.stringify({productCommit, hostCommit, providerRequests: result.providerRequests,
  harnessCompleted: result.harnessCompleted, hostExit: result.hostExit, failures: result.failures, harnessError: result.harnessError}));
process.exitCode = result.passed ? 0 : result.harnessCompleted && result.hostExit === 0 ? 1 : 2;
