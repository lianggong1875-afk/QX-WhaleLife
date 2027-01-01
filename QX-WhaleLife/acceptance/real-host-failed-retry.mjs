// Real hosted-process acceptance (no browser): synthetic loopback provider only.
// Covers a real qx_organize_memory create followed by a failed assistant continuation (HTTP 500),
// then a manual resend of the same owner message. The organizer must not duplicate the preference:
// the retry sees the existing slot, reapplies idempotently, and SQLite has exactly one current row.
// Usage: node acceptance/real-host-failed-retry.mjs <absolute whalelife-owned checkout>
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const upstreamRaw = process.argv[2] ?? process.env.WHALELIFE_ROOT;
assert.ok(isAbsolute(upstreamRaw ?? ''), 'Usage: node acceptance/real-host-failed-retry.mjs <absolute upstream>');
const upstream = await realpath(upstreamRaw);
const project = fileURLToPath(new URL('..', import.meta.url));
const {WebSocket} = createRequire(join(upstream, 'package.json'))('ws');
const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));

const createAsk = '我平时喜欢蓝莓藤图案。';
const createAck = '记下啦，QX_CREATE_ACK：千夏平时喜欢蓝莓藤图案。';
const unconfirmedAck = '这一回没能确认是否存下。';

let modelPort;
let activeTurn = null;
const trace = [];
const toolReceipts = [];
const failures = [];
const sse = (delta, finish_reason = null) => 'data: '+JSON.stringify({choices: [{index: 0, delta, finish_reason}]})+'\n\n';
const answerFrame = content => sse({content})+sse({}, 'stop')+'data: [DONE]\n\n';
const toolFrame = (name, args) => sse({tool_calls: [{index: 0, id: 'call_'+randomUUID(), type: 'function', function: {name, arguments: JSON.stringify(args)}}]})+sse({}, 'tool_calls')+'data: [DONE]\n\n';
function semanticFrame(messages) {
  const frame = messages.find(m => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('【当轮记忆整理】'));
  if (!frame)return null;
  const line = frame.content.trim().split('\n').at(-1);
  try {return JSON.parse(line);} catch {return null;}
}
const server = createServer(async(req, res) => {
  let phase = 'route';
  try {
    assert.equal(req.socket.remoteAddress, '127.0.0.1');
    if (req.method === 'GET' && req.url === '/v1/models') {
      return res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({object: 'list', data: [{id: 'fixture-chat', object: 'model'}]}));
    }
    assert.equal(req.method, 'POST', 'unexpected request '+req.method+' '+req.url.split('?')[0]);
    assert.equal(req.url, '/v1/chat/completions');
    phase = 'body';
    let raw = ''; for await(const chunk of req)raw += chunk;
    const body = JSON.parse(raw);
    assert.equal(body.stream, true);
    assert.equal(body.model, 'fixture-chat');
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const latest = messages.at(-1);
    const latestUser = [...messages].reverse().find(m => m.role === 'user')?.content;
    assert.equal(latestUser, createAsk, 'unexpected synthetic turn');
    assert.ok(activeTurn, 'provider request outside an active WS turn');
    const firstForTurn = latest?.role === 'user';
    const toolNames = body.tools?.map(t => t.function.name) ?? [];
    const entry = {sequence: trace.length+1, turn: activeTurn.label, role: latest?.role, firstForTurn, model: body.model,
      toolNames, latestUser, wireMessages: messages.map(m => ({role: m.role, content: m.content})), tools: body.tools};
    trace.push(entry);
    if (firstForTurn) {
      assert.ok(toolNames.includes('qx_read_local_memory'), 'local memory read tool missing on first request');
      assert.ok(toolNames.includes('qx_organize_memory'), 'memory organizer tool missing on first request');
      if (['storage-failure', 'create', 'retry-create'].includes(activeTurn.label)) {
        const frame = semanticFrame(messages);
        assert.ok(frame, 'semantic organizer frame missing from first request');
        assert.equal(frame.原话?.来源, '最后一条用户消息');
        entry.existingSlots = (frame.可改对象 ?? []).map(x => x.text).filter(Boolean);
        const args = {operations: [{action: 'create', quote: '我平时喜欢蓝莓藤图案', text: '千夏平时喜欢蓝莓藤图案。', kind: 'preference', subject: 'owner', world: 'real', certainty: 'stated', persistence: 'lasting'}]};
        return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(toolFrame('qx_organize_memory', args));
      }
      assert.fail('unexpected first-request turn '+activeTurn.label);
    }
    assert.equal(latest?.role, 'tool', 'Only a tool result continuation is expected here');
    const receipt = typeof latest.content === 'string' ? latest.content : JSON.stringify(latest.content);
    toolReceipts.push({turn: activeTurn.label, receipt});
    entry.toolReceipt = receipt;
    if (activeTurn.label === 'storage-failure') {
      const {result} = JSON.parse(receipt);
      assert.equal(result.status, 'unconfirmed');
      assert.ok(!toolNames.includes('qx_organize_memory'), 'unknown write outcome must not offer the organizer again');
      assert.equal(Object.hasOwn(result, 'changed'), false, 'unknown outcome is not an assertion of no change');
      return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(answerFrame(unconfirmedAck));
    }
    if (activeTurn.label === 'create') {
      assert.ok(/"changed"\s*:\s*true/u.test(receipt) || receipt.includes('applied'), 'create did not change semantic memory: '+receipt.slice(0, 500));
      summary.providerInjectedFailure = true;
      res.writeHead(500, {'Content-Type': 'application/json'});
      return res.end('{"error":{"message":"synthetic upstream failure after organizer executed"}}');
    }
    if (activeTurn.label === 'retry-create') {
      entry.retryReceiptSummary = {chars: receipt.length, mentionsChanged: receipt.includes('changed'), mentionsDuplicate: receipt.includes('duplicate'), mentionsExisting: receipt.includes('existing')};
      return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(answerFrame(createAck));
    }
    assert.fail('unexpected tool continuation '+activeTurn.label);
  } catch (error) {
    failures.push({phase, active: activeTurn?.label ?? null, error: String(error?.message ?? error)});
    process.stderr.write('FIXTURE_FAILURE '+phase+' '+(error?.message ?? error)+'\n');
    if (!res.headersSent)res.writeHead(500);
    res.end();
  }
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
modelPort = server.address().port;

const stage = await mkdtemp(join(await realpath(tmpdir()), 'qx-real-host-memory-'));
const data = join(stage, 'data'), hostDir = join(data, 'host');
async function seed() {
  await mkdir(join(hostDir, 'config'), {recursive: true});
  await mkdir(join(hostDir, 'memory', 'personas'), {recursive: true});
  const startConfig = {...stock,
    web: {...stock.web, host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
    memory: {...stock.memory, root: 'memory', history_scope: 'session', diary_enabled: false},
    diagnostics: {enabled: false},
    providers: [{id: 'fixture', name: '仅本机合成服务', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+modelPort+'/v1', api_key: 'fixture-only'}],
    models: [{id: 'fixture-chat', name: 'fixture-chat', type: 'chat', model: 'fixture-chat', provider: 'fixture', enabled: true, context_window: 32768, parameters: {temperature: 0}}],
    model_bindings: {chat: 'fixture-chat'}, personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model: 'fixture-chat', permission: 'ask'}},
    channels: {...stock.channels, web: {persona: 'qx', permission: 'ask'}}};
  await writeFile(join(data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
  await writeFile(join(hostDir, 'config', 'config.json'), JSON.stringify(startConfig));
  await writeFile(join(hostDir, 'memory', 'personas', 'qx.md'), '我是千星。和千夏自然地聊眼前的事。\n');
}
await seed();
const gitPath = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC)$/iu.test(key)));
function bounded(promise, ms, label) {return Promise.race([promise, delay(ms, undefined, {ref: false}).then(() => {throw Error(label+' timed out');})]);}
let child, exitPromise, url, cookie, session;

async function startHost() {
  const env = {...gitPath, HOME: data, USERPROFILE: data, APPDATA: data, LOCALAPPDATA: data, TEMP: stage, TMP: stage, TMPDIR: stage};
  child = spawn(process.execPath, [join(project, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data],
    {cwd: project, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']});
  exitPromise = once(child, 'exit'); void exitPromise.catch(() => {});
  child.stdin.on('error', () => {});
  let tail = ''; child.stderr.setEncoding('utf8').on('data', chunk => {tail = (tail+chunk).slice(-4000);});
  const ready = new Promise((resolve, reject) => {
    let left = ''; let settled = false;
    child.stdout.setEncoding('utf8').on('data', chunk => {
      left += chunk; let index;
      while ((index = left.indexOf('\n')) !== -1) {
        const line = left.slice(0, index).trimEnd(); left = left.slice(index+1);
        if (!settled && line.startsWith('QX-NATIVE-READY ')) {settled = true; try {resolve(JSON.parse(line.slice(16)));} catch (e) {reject(e);}}
      }
    });
    exitPromise.then(() => reject(Error('host exited before ready: '+tail)), reject);
  });
  const info = await bounded(ready, 30000, 'native host ready');
  url = info.url; assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u);
  const login = await fetch(url+'/api/login', {method: 'POST', headers: {Origin: url, 'Content-Type': 'application/json'}, body: '{"password":""}'});
  assert.equal(login.status, 200);
  cookie = login.headers.get('set-cookie').split(';', 1)[0];
}
async function stopHost() {
  if (!child)return;
  if (child.exitCode === null && child.signalCode === null)child.stdin.end('stop\n');
  try {assert.equal((await bounded(exitPromise, 18000, 'native host stop'))[0], 0);}
  finally {if (child.exitCode === null && child.signalCode === null) {child.kill(); await bounded(exitPromise, 3000, 'force').catch(() => {});}child = null;}
}
async function api(route, payload) {
  const response = await fetch(url+route, {method: 'POST', headers: {'Content-Type': 'application/json', Cookie: cookie, ...(payload?.action === 'workspace' ? {Origin: url} : {})}, body: JSON.stringify(payload)});
  assert.equal(response.status, 200, route+' -> '+response.status);
  return response.json();
}
const q = (action, more = {}) => api('/plugins/qx-life/private', {action, ...(action === 'read' ? {} : {session}), ...more});

// Persistent connection for one UI window. Each window has its own clientMessageId sequence.
async function openWindow(label) {
  const ws = new WebSocket(url.replace(/^http:/u, 'ws:')+'/ws/chat', {headers: {Cookie: cookie, Origin: url}});
  ws.on('error', () => {});
  await bounded(once(ws, 'open'), 8000, label+' ws open');
  return {
    label,
    async send(text, labelOverride, expected = createAck) {
      activeTurn = {label: labelOverride, window: label};
      assert.ok(activeTurn.label, 'unknown synthetic ask');
      const chunks = [], organizerPhases = [];
      const done = new Promise((good, bad) => {
        const onMessage = raw => {
          const frame = JSON.parse(String(raw));
          if (frame.type === 'qx-tool-activity' && frame.name === 'qx_organize_memory') organizerPhases.push(frame.phase);
          else if (frame.type === 'chunk' && typeof frame.text === 'string') chunks.push(frame.text);
          else if (frame.type === 'done') {ws.off('message', onMessage); good();}
          else if (frame.type === 'error') {ws.off('message', onMessage); bad(Error('turn error: '+String(frame.message ?? frame.error ?? JSON.stringify(frame))));}
        };
        ws.on('message', onMessage);
        ws.once('close', () => bad(Error(label+' closed before done')));
      });
      try {
        ws.send(JSON.stringify({text, session, expectedSession: session, persona: 'qx', clientMessageId: 'web_'+randomUUID().replaceAll('-', '')}));
        await bounded(done, 20000, label+' turn done');
        assert.ok(failures.length === 0, 'upstream fixture saw an assertion failure: '+JSON.stringify(failures));
        const answer = chunks.join('');
        assert.ok(answer.includes(expected), label+' final answer missing expected synthetic marker: '+answer.slice(0, 200));
        return { answer, organizerPhases };
      } finally {activeTurn = null;}
    },
    async fail(text, labelOverride) {
      activeTurn = {label: labelOverride, window: label};
      const frames = [];
      const ended = new Promise((good, bad) => {
        const onMessage = raw => {
          const frame = JSON.parse(String(raw));
          frames.push(frame.type);
          if (frame.type === 'error') {ws.off('message', onMessage); good(frame);}
          else if (frame.type === 'done') {ws.off('message', onMessage); bad(Error('expected failure but turn completed'));}
        };
        ws.on('message', onMessage);
        ws.once('close', () => bad(Error(label+' closed before error')));
      });
      try {
        ws.send(JSON.stringify({text, session, expectedSession: session, persona: 'qx', clientMessageId: 'web_'+randomUUID().replaceAll('-', '')}));
        const frame = await bounded(ended, 20000, label+' failure frame');
        assert.ok(failures.length === 0, 'upstream fixture saw an assertion failure: '+JSON.stringify(failures));
        return {...frame, frames};
      } finally {activeTurn = null;}
    },
    close() {try {ws.terminate();} catch {}}
  };
}

let passed = false;
const summary = {candidateHost: null, syntheticOnly: true, paidCalls: 0, external: 0, realQQ: false};
try {
  const release = JSON.parse(await readFile(join(project, 'desktop-release.json'), 'utf8'));
  summary.candidateHost = release.whaleLifeCommit;
  await startHost();
  const initial = await q('read');
  session = initial.session; assert.match(session, /^web_[a-f0-9]{32}$/u);
  summary.session = session;
  // Enable private-memory capture (autoMemory) so the real qx_organize_memory tool is registered.
  assert.ok(initial.life, 'initial private read did not include life settings');
  const enabled = await q('lifeSettings', {settings: {revision: initial.life.revision, enabled: false, autoMemory: true, recallPaused: false, modelId: 'fixture-chat', dailyAt: '23:59'}});
  assert.equal(enabled.life.autoMemory, true, 'autoMemory did not turn on');
  assert.equal(enabled.life.recallPaused, false);
  const windowA = await openWindow('window-A');
  const dbFault = new DatabaseSync(join(data, 'qx-memory.sqlite'));
  try {
    dbFault.exec("CREATE TRIGGER fixture_write_failure BEFORE INSERT ON qx_semantic_claims BEGIN SELECT RAISE(ABORT,'fixture'); END");
    const failedWrite = await windowA.send(createAsk, 'storage-failure', unconfirmedAck);
    assert.equal(failedWrite.answer, unconfirmedAck);
    summary.failedWritePhases = failedWrite.organizerPhases;
    assert.deepEqual(failedWrite.organizerPhases, ['running', 'failed'], 'unconfirmed write must not appear complete');
    assert.equal(dbFault.prepare('SELECT count(*) n FROM qx_memories').get().n, 0, 'failed transaction published a memory');
    assert.equal(trace.filter(x => x.turn === 'storage-failure').length, 2, 'unknown storage outcome must not automatically retry');
    dbFault.exec('DROP TRIGGER fixture_write_failure');
  } finally {dbFault.close();}
  const failed = await windowA.fail(createAsk, 'create');
  summary.firstAttempt = {type: failed.type, entered: failed.entered, frames: failed.frames, errorPrefix: String(failed.error ?? '').slice(0, 180)};
  assert.equal(failed.entered, true, 'failed turn should report entered:true after the real organizer applied');
  assert.match(String(failed.error), /回复中断/u);
  assert.equal(trace.filter(x => x.turn === 'create').length, 2, 'first attempt should be create request + failed tool continuation');
  assert.equal(failures.length, 0, 'provider fixture saw unexpected error: '+JSON.stringify(failures));
  await delay(120);
  const reply = await windowA.send(createAsk, 'retry-create');
  assert.equal(reply.answer, createAck);
  summary.retryWritePhases = reply.organizerPhases;
  assert.deepEqual(reply.organizerPhases, ['running', 'completed']);
  summary.retryRequests = trace.filter(x => x.turn === 'retry-create').map(x => ({role: x.role, firstForTurn: x.firstForTurn, existingSlots: x.existingSlots, retryReceiptSummary: x.retryReceiptSummary}));
  assert.equal(trace.filter(x => x.turn === 'retry-create').length, 2);
  summary.toolReceipts = toolReceipts.map(x => ({turn: x.turn, chars: x.receipt.length, content: x.receipt.slice(0, 700)}));
  const page = await q('read', {view: 'memory'});
  summary.activePreferences = (page.records?.items ?? []).filter(x => x.kind === 'preference').map(x => x.text);
  assert.deepEqual(summary.activePreferences, [createAsk], 'active preference page should list exactly one current copy after retry');
  const archRes = await fetch(url+'/api/session?id='+session+'&limit=120', {headers: {Cookie: cookie}});
  assert.equal(archRes.status, 200);
  const arch = await archRes.json();
  const archived = arch.items ?? [];
  summary.archive = {userAsks: archived.filter(x => x.role === 'user').map(x => x.text), assistantReplies: archived.filter(x => x.role === 'assistant').map(x => x.text)};
  assert.ok(summary.archive.userAsks.includes(createAsk), 'manual retry ask missing from session archive');
  assert.ok(summary.archive.assistantReplies.some(text => String(text).includes(createAck)), 'final assistant reply missing from session archive');
  windowA.close();
  await stopHost();
  const files = [];
  async function walk(dir) {
    for (const e of await readdir(dir, {withFileTypes: true})) {
      const p = join(dir, e.name);
      if (e.isDirectory())await walk(p); else if (e.isFile())files.push(p);
    }
  }
  await walk(data);
  const dbPath = files.find(p => p.endsWith('qx-memory.sqlite'));
  assert.ok(dbPath, 'qx-memory.sqlite not found');
  const db = new DatabaseSync(dbPath, {readOnly: true});
  let rows;
  try {rows = db.prepare("SELECT text,status FROM qx_memories WHERE kind='preference' ORDER BY rowid").all();} finally {db.close();}
  summary.sqlitePreferences = rows.map(r => ({text: r.text, status: r.status}));
  const copies = rows.filter(r => r.text === createAsk);
  summary.sameTextRows = copies.length;
  assert.equal(copies.length, 1, 'organizer duplicate after failed continuation + manual resend: expected 1 row, saw '+copies.length+' '+JSON.stringify(rows));
  assert.equal(copies[0].status, 'current');
  summary.ok = true; passed = true;
} catch (error) {
  summary.ok = false;
  summary.error = String(error?.stack ?? error);
  summary.providerFailures = failures;
  process.stderr.write(String(error?.stack ?? error)+'\n');
} finally {
  try {await stopHost();} catch (error) {summary.cleanupError = String(error?.message ?? error);}
  try {await rm(stage, {recursive: true, force: true});} catch (error) {summary.tempRemovalError = String(error?.message ?? error);}
  await new Promise(resolve => server.close(resolve)).catch(() => {});
}
process.stdout.write(JSON.stringify(summary)+'\n');
process.exit(passed ? 0 : 1);
