// Real hosted-process acceptance (no browser): synthetic loopback provider only.
// Covers natural chat -> follow-up local memory read, preference create -> revise,
// tool receipt role separation, host restart persistence, and a second window continuing the same session.
// Usage: node acceptance/real-host-memory-flow.mjs <absolute whalelife-owned checkout>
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
assert.ok(isAbsolute(upstreamRaw ?? ''), 'Usage: node acceptance/real-host-memory-flow.mjs <absolute upstream>');
const upstream = await realpath(upstreamRaw);
const project = fileURLToPath(new URL('..', import.meta.url));
const {WebSocket} = createRequire(join(upstream, 'package.json'))('ws');
const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));

const createAsk = '我平时喜欢蓝莓藤图案。';
const reviseAsk = '我现在改口味了，更喜欢草莓味吐司。';
const chatAsk = '今晚窗外的月亮怎么样？';
const followAsk = '现在呢？折腾了很久了，可以看了吗？';
const recallAsk = '你还记得我现在喜欢什么口味吗？';
const topicControlAsk = '你还记得我提过什么味道的吐司吗？';
const mixedTopicAsk = '刚提到的构建日志先放一旁，'+topicControlAsk;
const shortTopicAsk = '再查一下那个纸船的名字？';
const shortTopicRecord = '我们把桌上的纸船取名为早安。QX_SHORT_TOPIC';
const cloudAsk = '请查找记忆：拂晓的气息藏在哪儿？';
const cloudInput = cloudAsk.normalize('NFKC');
const cloudToolQuery = '晨风收在哪里 TOOL_ARGUMENT_NOT_OWNER_TEXT';
const cloudRecord = '灰陶铃铛收进蓝花缎匣。';
const cloudAck = '找到了，QX_CLOUD_ACK。';
const vectorRequests = [];
const plainChatReply = '千星的合成月亮回答 QX_MOON_REPLY：今晚的月亮像一枚被擦亮的银扣子，挂在槐树梢上。';
const createAck = '记下啦，QX_CREATE_ACK：千夏平时喜欢蓝莓藤图案。';
const readAck = '翻到了，QX_READ_ACK：千夏平时喜欢蓝莓藤图案。';
const reviseAck = '改好了，QX_REVISE_ACK：千夏现在更喜欢草莓味吐司。';
const recallAck = '记得呢，QX_RECALL_ACK：千夏现在更喜欢草莓味吐司。';
const shortTopicAck = '纸船叫早安。QX_SHORT_TOPIC_ACK';
const expectedFinalByAsk = new Map([
  [createAsk, createAck], [chatAsk, plainChatReply], [followAsk, readAck], [reviseAsk, reviseAck],
  [recallAsk, recallAck], [topicControlAsk, recallAck], [mixedTopicAsk, recallAck],
  [shortTopicAsk, shortTopicAck], [cloudAsk, cloudAck],
]);
const turnLabelByAsk = new Map([
  [createAsk, 'create'], [chatAsk, 'chat'], [followAsk, 'follow'], [reviseAsk, 'revise'],
  [recallAsk, 'recall-after-restart'], [topicControlAsk, 'topic-control'], [mixedTopicAsk, 'mixed-topic'],
  [shortTopicAsk, 'short-topic'], [cloudAsk, 'cloud-tool'],
]);
const normalize = value => {
  if (typeof value !== 'string')return value;
  const prefix = value.match(/^【历史来源 [^\n]*】\n/u);
  return prefix ? value.slice(prefix[0].length) : value;
};

let modelPort;
let activeTurn = null;
const trace = [];
const toolReceipts = [];
const failures = [];
const sse = (delta, finish_reason = null) => 'data: '+JSON.stringify({choices: [{index: 0, delta, finish_reason}]})+'\n\n';
const answerFrame = content => sse({content})+sse({}, 'stop')+'data: [DONE]\n\n';
const toolFrame = (name, ...args) => sse({tool_calls: args.map((value, index) => ({
  index, id: 'call_'+randomUUID(), type: 'function', function: {name, arguments: JSON.stringify(value)},
}))})+sse({}, 'tool_calls')+'data: [DONE]\n\n';
function semanticFrame(messages) {
  const frame = messages.find(m => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('【当轮记忆整理】'));
  if (!frame)return null;
  const line = frame.content.trim().split('\n').at(-1);
  try {return JSON.parse(line);} catch {return null;}
}
let sequence = 0;
const server = createServer(async(req, res) => {
  let phase = 'route';
  try {
    assert.equal(req.socket.remoteAddress, '127.0.0.1');
    // Local third-party desktop pets (e.g. Coopanion) probe localhost dynamic ports for GET /coopanion/status.
    if (req.method === 'GET' && req.url === '/coopanion/status') {
      return res.writeHead(404).end();
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      return res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({object: 'list', data: [{id: 'fixture-chat', object: 'model'}]}));
    }
    assert.equal(req.method, 'POST', 'unexpected request '+req.method+' '+req.url.split('?')[0]);
    phase = 'body';
    let raw = ''; for await(const chunk of req)raw += chunk;
    const body = JSON.parse(raw);
    if (req.url === '/v1/embeddings' || req.url === '/v1/rerank') {
      assert.equal(req.headers.authorization, 'Bearer synthetic-cloud-fixture');
      vectorRequests.push({route: req.url, body});
      let result;
      if (req.url === '/v1/embeddings') {
        assert.equal(body.model, 'Qwen/Qwen3-Embedding-8B');
        assert.equal(body.dimensions, 4096);
        assert.equal(body.encoding_format, 'float');
        if (body.input.includes(cloudInput))await delay(700);
        result = {data: body.input.map((text, index) => {
          const embedding = Array(4096).fill(0);
          embedding[text === cloudInput || text === cloudRecord ? 0 : 1] = 1;
          return {index, embedding};
        })};
      } else {
        assert.equal(body.model, 'Qwen/Qwen3-Reranker-8B');
        assert.equal(body.return_documents, false);
        assert.equal(body.top_n, body.documents.length);
        if (body.query === cloudInput)assert.deepEqual(body.documents, [cloudRecord]);
        result = {results: body.documents.map((text, index) => ({index, relevance_score: text === cloudRecord ? 0.96 : 0}))};
      }
      if (!res.destroyed)res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify(result));
      return;
    }
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(body.stream, true);
    assert.equal(body.model, 'fixture-chat');
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const latest = messages.at(-1);
    const latestUser = [...messages].reverse().find(m => m.role === 'user')?.content;
    assert.ok(expectedFinalByAsk.has(latestUser), 'Unexpected synthetic turn: '+String(latestUser).slice(0, 120));
    assert.ok(activeTurn, 'provider request outside an active WS turn');
    const firstForTurn = latest?.role === 'user';
    const toolNames = body.tools?.map(t => t.function.name) ?? [];
    const entry = {sequence: trace.length+1, turn: activeTurn.label, role: latest?.role, firstForTurn, model: body.model,
      toolNames, latestUser, wireMessages: messages.map(m => ({role: m.role, content: m.content})), tools: body.tools};
    trace.push(entry);
    if (firstForTurn) {
      assert.ok(toolNames.includes('qx_read_local_memory'), 'local memory read tool missing on first request');
      assert.ok(toolNames.includes('qx_organize_memory'), 'memory organizer tool missing on first request');
      if (activeTurn.label === 'follow') {
        const prior = messages.some(m => m.role === 'assistant' && typeof m.content === 'string' && normalize(m.content).includes('QX_MOON_REPLY'));
        entry.priorAssistantResident = prior;
        assert.ok(prior, 'the immediately prior ordinary-chat assistant reply was not resident in the follow-up request');
      }
      if (activeTurn.label === 'recall-after-restart') {
        const priorUser = messages.some(m => m.role === 'user' && typeof m.content === 'string' && m.content.includes('更喜欢草莓味吐司'));
        const priorAssistant = messages.some(m => m.role === 'assistant' && typeof m.content === 'string' && normalize(m.content).includes('QX_REVISE_ACK'));
        entry.priorUserResident = priorUser; entry.priorAssistantResident = priorAssistant;
      }
      if (activeTurn.label === 'create' || activeTurn.label === 'revise') {
        const frame = semanticFrame(messages);
        assert.ok(frame, 'semantic organizer frame missing from first request');
        assert.equal(frame.原话?.来源, '最后一条用户消息');
        if (activeTurn.label === 'create') {
          const args = {operations: [{action: 'create', quote: '我平时喜欢蓝莓藤图案', text: '千夏平时喜欢蓝莓藤图案。', kind: 'preference', subject: 'owner', world: 'real', certainty: 'stated', persistence: 'lasting'}]};
          return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(toolFrame('qx_organize_memory', args));
        }
        const slot = (frame.可改对象 ?? []).find(x => typeof x.text === 'string' && x.text.includes('蓝莓藤图案'));
        assert.ok(slot, 'current preference was not exposed as a selectable slot for revision');
        assert.equal(slot.kind, 'preference');
        const args = {operations: [{action: 'revise', quote: '我现在改口味了，更喜欢草莓味吐司', target: slot.slot, text: '千夏现在更喜欢草莓味吐司。', kind: 'preference', subject: 'owner', world: 'real', certainty: 'stated', persistence: 'lasting'}]};
        return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(toolFrame('qx_organize_memory', args));
      }
      if (activeTurn.label === 'follow' || activeTurn.label === 'recall-after-restart') {
        const query = activeTurn.label === 'follow' ? '蓝莓藤图案' : '草莓味吐司';
        return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(toolFrame('qx_read_local_memory', {query}));
      }
      if (['topic-control', 'mixed-topic'].includes(activeTurn.label)) {
        const reference = messages.find(m => String(m.content).startsWith('【本轮插件参考资料】'));
        assert.ok(reference?.content.includes(reviseAsk),
          activeTurn.label + ': the revised preference is missing from the actual model request');
        assert.ok(!reference.content.includes(createAsk), 'obsolete preference was reintroduced');
        return res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(answerFrame(recallAck));
      }
      if (activeTurn.label === 'short-topic') {
        return res.writeHead(200, { 'Content-Type': 'text/event-stream' })
          .end(toolFrame('qx_read_local_memory', { view: 'memory', query: '早安' }));
      }
      if (activeTurn.label === 'cloud-tool') {
        const references = messages.filter(m => String(m.content).startsWith('【本轮插件参考资料】'));
        assert.doesNotMatch(JSON.stringify(references), new RegExp(cloudRecord, 'u'), 'no initial semantic reference');
        return res.writeHead(200, {'Content-Type': 'text/event-stream'})
          .end(toolFrame('qx_read_local_memory', ...[1, 4].map(limit => ({
            view: 'memory', query: cloudToolQuery, period: 'current', limit,
          }))));
      }
      if (activeTurn.label === 'chat')return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(answerFrame(plainChatReply));
      assert.fail('unexpected first-request turn '+activeTurn.label);
    }
    assert.equal(latest?.role, 'tool', 'Only a tool result continuation is expected here');
    const receipt = typeof latest.content === 'string' ? latest.content : JSON.stringify(latest.content);
    toolReceipts.push({turn: activeTurn.label, receipt});
    entry.toolReceipt = receipt;
    const ack = expectedFinalByAsk.get(latestUser);
    if (activeTurn.label === 'create') {
      assert.ok(/"changed"\s*:\s*true/u.test(receipt) || receipt.includes('applied'), 'create did not change semantic memory: '+receipt.slice(0, 500));
    } else if (activeTurn.label === 'revise') {
      assert.ok(/"changed"\s*:\s*true/u.test(receipt) || receipt.includes('applied'), 'revise did not change semantic memory: '+receipt.slice(0, 500));
    } else if (activeTurn.label === 'follow') {
      assert.ok(receipt.includes('蓝莓藤图案'), 'local read receipt lacks the stored preference: '+receipt.slice(0, 500));
    } else if (activeTurn.label === 'recall-after-restart') {
      assert.ok(receipt.includes('草莓味吐司'), 'post-restart read receipt lacks the revised preference: '+receipt.slice(0, 500));
      assert.ok(!receipt.includes(createAsk), 'post-restart default recall still returned the superseded preference');
    } else if (activeTurn.label === 'short-topic') {
      assert.ok(receipt.includes(shortTopicRecord),
        'an exact short lookup term must not be discarded as a greeting');
    } else if (activeTurn.label === 'cloud-tool') {
      const receipts = messages.slice(-2);
      assert.ok(receipts.every(m => m.role === 'tool' && m.content.includes(cloudRecord)),
        'each actual desktop tool receipt must contain the embedding-only memory');
    }
    return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(answerFrame(ack));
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
  const response = await fetch(url+route, {method: 'POST', headers: {'Content-Type': 'application/json', Cookie: cookie, ...(['workspace', 'setWebLookup'].includes(payload?.action) ? {Origin: url} : {})}, body: JSON.stringify(payload)});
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
    async send(text) {
      activeTurn = {label: turnLabelByAsk.get(text), window: label};
      assert.ok(activeTurn.label, 'unknown synthetic ask');
      const chunks = [];
      const done = new Promise((good, bad) => {
        const onMessage = raw => {
          const frame = JSON.parse(String(raw));
          if (frame.type === 'chunk' && typeof frame.text === 'string')chunks.push(frame.text);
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
        assert.ok(answer.includes(expectedFinalByAsk.get(text)), label+' final answer missing expected synthetic marker: '+answer.slice(0, 200));
        return answer;
      } finally {activeTurn = null;}
    },
    close() {try {ws.terminate();} catch {}}
  };
}

let passed = false;
const summary = {candidateHost: null, syntheticOnly: true, paidCalls: 0, external: 0, realQQ: false, steps: []};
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
  const setWebLookup = enabled => api('/plugins/qx-life/registry', {action: 'setWebLookup', session, enabled});
  const lookupOnWire = turn => trace.find(entry => entry.turn === turn).toolNames.includes('qx_web_lookup');
  const windowA = await openWindow('window-A');
  // Turn 1: real organizer tool call -> create preference.
  let reply = await windowA.send(createAsk);
  assert.equal(reply, createAck);
  assert.equal(lookupOnWire('create'), true);
  assert.deepEqual(await setWebLookup(false), {enabled: false});
  summary.steps.push({turn: 'create', requests: trace.filter(x => x.turn === 'create').length, answer: reply});
  // Turn 2: ordinary chat, no tool calls expected from the synthetic model.
  reply = await windowA.send(chatAsk);
  assert.equal(reply, plainChatReply);
  assert.equal(lookupOnWire('chat'), false, 'disabled chat tool still offered');
  assert.equal(trace.filter(x => x.turn === 'chat').length, 1, 'ordinary chat should be exactly one provider request');
  summary.steps.push({turn: 'ordinary-chat', requests: 1, answer: reply});
  // Turn 3: natural follow-up after ordinary chat -> local read tool -> tool-role receipt -> final.
  reply = await windowA.send(followAsk);
  assert.equal(reply, readAck);
  assert.equal(trace.filter(x => x.turn === 'follow').length, 2, 'follow-up should be user request + one tool continuation');
  summary.steps.push({turn: 'ordinary-chat-follow-up-read', requests: 2, priorAssistantResident: trace.find(x => x.turn === 'follow').priorAssistantResident, answer: reply});
  // Another window, opened while A is still alive, revises the same session.
  const windowB = await openWindow('window-B');
  reply = await windowB.send(reviseAsk);
  assert.equal(reply, reviseAck);
  summary.steps.push({turn: 'revise-from-second-window', requests: trace.filter(x => x.turn === 'revise').length, answer: reply});
  // Verify no tool receipt leaked into a user-role wire entry on the next first request (or any request).
  for (const entry of trace) {
    for (const m of entry.wireMessages) {
      if (m.role === 'user')assert.ok(!String(m.content).includes('"changed"') && !String(m.content).includes('QX_READ_ACK') && !String(m.content).includes('qx_organize_memory'),
        'tool receipt leaked into a user-role message on turn '+entry.turn);
    }
  }
  // Tool receipt must only appear on a role:"tool" entry, never as assistant prose.
  for (const receipt of toolReceipts) {
    const entry = trace.find(x => x.turn === receipt.turn && x.role === 'tool');
    assert.ok(entry, 'tool continuation must carry role tool');
  }
  // Memory page before restart shows current only.
  const pageBefore = await q('read', {view: 'memory'});
  const itemsBefore = pageBefore.records?.items ?? [];
  assert.ok(itemsBefore.some(x => x.kind === 'preference' && x.text === reviseAsk), 'current preference missing before restart');
  assert.ok(!itemsBefore.some(x => x.kind === 'preference' && x.text === createAsk), 'superseded preference still listed as current before restart');
  windowA.close(); windowB.close();
  // Stop host, inspect durable SQLite directly (source of truth for supersede history).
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
  assert.ok(dbPath, 'qx-memory.sqlite not found under fresh data dir; saw: '+files.map(p => p.slice(stage.length+1).replaceAll('\\', '/')).slice(0, 40).join(', '));
  summary.sqliteRelative = dbPath.slice(stage.length+1).replaceAll('\\', '/');
  const db = new DatabaseSync(dbPath, {readOnly: true});
  let rows;
  try {rows = db.prepare("SELECT text,status FROM qx_memories WHERE kind='preference' ORDER BY rowid").all();}
  finally {db.close();}
  const oldRow = rows.find(r => r.text === createAsk), newRow = rows.find(r => r.text === reviseAsk);
  assert.ok(oldRow, 'revised-away preference was not retained in history');
  assert.equal(oldRow.status, 'superseded', 'old preference should be superseded, not deleted/overwritten');
  assert.ok(newRow, 'revised preference was not stored');
  assert.equal(newRow.status, 'current');
  summary.sqlitePreferences = rows.map(r => ({text: r.text, status: r.status}));
  // Restart against the same data directory.
  await startHost();
  const reopened = await q('read');
  assert.equal(reopened.session, session, 'same session must reopen after host restart');
  const pageAfter = await q('read', {view: 'memory'});
  const itemsAfter = pageAfter.records?.items ?? [];
  assert.ok(itemsAfter.some(x => x.kind === 'preference' && x.text === reviseAsk), 'current preference missing after restart');
  assert.ok(!itemsAfter.some(x => x.kind === 'preference' && x.text === createAsk), 'superseded preference returned as current after restart');
  const windowC = await openWindow('window-C');
  reply = await windowC.send(recallAsk);
  assert.equal(reply, recallAck);
  assert.equal(lookupOnWire('recall-after-restart'), false, 'chat web lookup reappeared on restart');
  assert.deepEqual(await setWebLookup(true), {enabled: true});
  const recallFirst = trace.find(x => x.turn === 'recall-after-restart');
  assert.equal(recallFirst.priorUserResident, true, 'previous user turn missing from restarted session context');
  assert.equal(recallFirst.priorAssistantResident, true, 'previous assistant reply missing from restarted session context');
  assert.equal(trace.filter(x => x.turn === 'recall-after-restart').length, 2, 'post-restart recall should be request + tool continuation');
  summary.steps.push({turn: 'restart-second-window-recall', requests: 2, priorUserResident: recallFirst.priorUserResident, priorAssistantResident: recallFirst.priorAssistantResident, answer: reply});
  for (const ask of [topicControlAsk, mixedTopicAsk]) {
    assert.equal(await windowC.send(ask), recallAck);
    const turn = turnLabelByAsk.get(ask);
    assert.equal(trace.filter(entry => entry.turn === turn).length, 1);
    summary.steps.push({ turn, requests: 1, currentPreferenceInReference: true });
  }
  const shortTopicPreview = await q('preview', { files: [{ name: '纸船.jsonl', text: JSON.stringify({
    id: 'short-topic-fixture', kind: 'event', status: 'current', text: shortTopicRecord,
  }) + '\n' }] });
  await q('import', { previewId: shortTopicPreview.previewId });
  assert.equal(await windowC.send(shortTopicAsk), shortTopicAck);
  summary.steps.push({ turn: 'short-topic', requests: 2, exactTermInToolReceipt: true });
  const preview = await q('preview', {files: [{name: '记忆合成.jsonl', text: JSON.stringify({
    id: 'cloud-fixture', kind: 'event', status: 'current', text: cloudRecord,
  })+'\n'}]});
  await q('import', {previewId: preview.previewId});
  const configured = await q('configure', {revision: (await q('read')).semantic.revision, settings: {
    enabled: true, baseUrl: 'http://127.0.0.1:'+modelPort+'/v1', apiKey: 'synthetic-cloud-fixture', autoSync: false, rerank: true,
  }});
  assert.equal((await q('sync', {revision: configured.semantic.revision})).semantic.remaining, 0);
  const continuity = (action, more = {}) => api('/plugins/qx-life/continuity', {action, session, ...more});
  const {cache} = await continuity('cacheView');
  const {policy} = await continuity('cachePolicy', {policy: {...cache.policy, mode: 'custom', recallCount: 0}});
  assert.equal(policy.recallCount, 0, 'explicit retrieval must not depend on the automatic recall count');
  const vectorStart = vectorRequests.length;
  assert.equal(await windowC.send(cloudAsk), cloudAck);
  assert.equal(lookupOnWire('cloud-tool'), true, 're-enabled chat tool missing from provider request');
  const cloudWire = vectorRequests.slice(vectorStart);
  assert.deepEqual(cloudWire.map(req => req.route), ['/v1/embeddings', '/v1/rerank']);
  assert.equal(cloudWire.at(-1).body.query, cloudInput);
  assert.ok(cloudWire.filter(req => req.route === '/v1/embeddings').every(req => req.body.input[0] === cloudInput),
    'only trusted owner wording can leave for semantic lookup');
  summary.cloud = {embedding: cloudWire.length-1, rerank: 1, privateToolReceipt: true};
  windowC.close();
  // Public session archive: no tool receipt stored as user/assistant dialogue.
  const archRes = await fetch(url+'/api/session?id='+session+'&limit=120', {headers: {Cookie: cookie}});
  assert.equal(archRes.status, 200);
  const arch = await archRes.json();
  const items = arch.items ?? [];
  const actualUserTexts = items.filter(x => x.role === 'user').map(x => x.text);
  for (const ask of [createAsk, chatAsk, followAsk, reviseAsk, recallAsk, topicControlAsk, mixedTopicAsk, shortTopicAsk])assert.ok(actualUserTexts.includes(ask), 'persisted user text missing or altered: '+ask);
  for (const item of items) {
    if (item.role === 'user')assert.ok(!String(item.text).includes('qx_organize_memory') && !String(item.text).includes('QX_READ_ACK') && !String(item.text).includes('"changed"'), 'tool receipt mixed into persisted user text');
  }
  assert.ok(items.some(x => x.role === 'assistant' && String(x.text).includes('QX_RECALL_ACK')), 'final assistant reply not persisted');
  summary.totalProviderRequests = trace.length;
  summary.toolReceiptsOnRoleTool = toolReceipts.map(x => ({turn: x.turn, chars: x.receipt.length}));
  summary.providerTurnSummary = Object.fromEntries([...expectedFinalByAsk.keys()].filter(a => a !== recallAsk).map(a => [a, trace.filter(x => x.latestUser === a).length]));
  summary.ok = true;
  passed = true;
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
