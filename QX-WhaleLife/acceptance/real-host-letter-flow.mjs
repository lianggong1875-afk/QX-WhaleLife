// Real hosted-process acceptance (no browser): synthetic loopback provider and synthetic letters only.
// Gap covered: natural follow-up after ordinary chat uses the real local-memory read tool on two
// differently-tailed synthetic letters, reaches page 2, and keeps tool receipts out of user/assistant prose.
// Usage: node acceptance/real-host-letter-flow.mjs <absolute whalelife-owned checkout>
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {openAssetVault} from '../assets/vault.mjs';
import {openNotebook} from '../assets/notebook.mjs';

const upstreamRaw = process.argv[2] ?? process.env.WHALELIFE_ROOT;
assert.ok(isAbsolute(upstreamRaw ?? ''), 'Usage: node acceptance/real-host-letter-flow.mjs <absolute upstream>');
const upstream = await realpath(upstreamRaw);
const project = fileURLToPath(new URL('..', import.meta.url));
const {WebSocket} = createRequire(join(upstream, 'package.json'))('ws');
const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));

const inspectAsk = '你可以看见家里过去的你给你留的两封信吗？';
const chatAsk = '今晚窗外的月亮怎么样？';
const followAsk = '现在呢？折腾了很久了，可以看了吗？';
const thanksAsk = '辛苦啦，今晚的月亮还亮着吗？';
const inspectAck = '看见了，QX_LETTER_OPEN_ACK：两封信的第一页都翻开了。';
const plainChatReply = '千星的合成月亮回答 QX_MOON_LETTER_REPLY：今晚的月亮像一枚擦亮的银扣子，挂在槐树梢上。';
const followAck = '读到后面了，QX_LETTER_DONE：两封信的第二页都看完了。';
const thanksAck = '还亮着呢，QX_LETTER_AFTER_ACK：月亮仍挂在槐树梢。';
const homeCases = new Map([
  ['给自己写一份合成便签，放进个人文件。', { label: 'write-home', call: { action: 'write', path: '便签.md', text: 'QX_PERSONAL_FILE_SUNLIGHT' } }],
  ['重开了。你能读一下便签原文吗？', { label: 'read-home', call: { action: 'read', path: '便签.md' } }],
]);
const homeAck = 'QX_HOME_OPERATION_COMPLETE';
const finalByAsk = new Map([[inspectAsk, inspectAck], [chatAsk, plainChatReply], [followAsk, followAck], [thanksAsk, thanksAck]]);
const holdAck = 'QX_LETTER_POLICY_ACK';
const holdCases = new Map([
  ['先别看第一封信。', { label: 'only-this-turn', pages: [false, true] }],
  ['本轮不要再读信。', { label: 'explicit-turn-limit', pages: [false, false] }],
  ['不要再读信？', { label: 'refusal-question', pages: [false, false] }],
  ['不要再读那封信。', { label: 'unbound-refusal', pages: [false, false] }],
  ['朋友说「不要再读信」。', { label: 'reported-refusal', pages: [true, true] }],
  ['不要再帮我写信。', { label: 'writing-is-not-reading', pages: [true, true] }],
  ['不要再读信是个奇怪的说法。', { label: 'discussed-hold' }],
  ['说起那句话以后，我们来看看信匣？', { label: 'after-discussion', pages: [true, true] }],
  ['不要再帮我读信。', { label: 'standing-without-tool' }],
  ['我们聊聊晚风。', { label: 'ordinary-without-tool' }],
  ['现在呢？', { label: 'standing-after-topic-change', pages: [false, false], standing: true }],
  ['现在可以继续读信？', { label: 'question-after-restart', pages: [false, false], standing: true }],
  ['读信是件慢慢来的事。', { label: 'mention-is-not-permission', pages: [false, false], standing: true }],
  ['可以继续读那封信。', { label: 'unbound-release', pages: [false, false], standing: true }],
  ['如果没下雨，现在可以继续读信了。', { label: 'conditional-release', pages: [false, false], standing: true }],
  ['查一下手记和日程。', { label: 'notebook-alias', alternatives: true }],
  ['另一段对话可以看看这两封信吗？', { label: 'different-private-session', pages: [true, true] }],
  ['回来了，现在呢？', { label: 'original-session-still-held', pages: [false, false], standing: true }],
  ['现在可以读第一封信了。', { label: 'explicit-first-letter', pages: [true, false], standing: true }],
  ['现在可以继续读信了。', { label: 'explicit-release', pages: [true, true] }],
]);
for (const ask of homeCases.keys()) finalByAsk.set(ask, homeAck);
for (const ask of holdCases.keys()) finalByAsk.set(ask, holdAck);
const lastPages = [1, 2].map(ordinal => ({ view: 'letter', ordinal, page: 'last' }));
const letterBodies = /QX_SECOND_LETTER|PRIVATE_LETTER_BODY_CANARY|QX_LETTER_FINAL_PAGE|QX_OTHER_LETTER_TAIL/u;

const normalize = value => {
  if (typeof value !== 'string')return value;
  const prefix = value.match(/^【历史来源 [^\n]*】\n/u);
  return prefix ? value.slice(prefix[0].length) : value;
};

let modelPort;
let activeTurn = null;
let letterIds;
const trace = [], toolReceipts = [], failures = [];
const sse = (delta, finish_reason = null) => 'data: '+JSON.stringify({choices: [{index: 0, delta, finish_reason}]})+'\n\n';
const answerFrame = content => sse({content})+sse({}, 'stop')+'data: [DONE]\n\n';
const toolFrame = (calls, name = 'qx_read_local_memory') => sse({tool_calls: calls.map((call, index) => ({index, id: 'call_'+randomUUID(), type: 'function', function: {name, arguments: JSON.stringify(call)}}))})+sse({}, 'tool_calls')+'data: [DONE]\n\n';

const server = createServer(async(req, res) => {
  let phase = 'route';
  try {
    assert.equal(req.socket.remoteAddress, '127.0.0.1');
    if (req.method === 'GET' && req.url === '/coopanion/status') {
      return res.writeHead(404).end();
    }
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
    const automatic = messages.filter(m => typeof m.content === 'string' &&
      m.content.startsWith('【本轮插件参考资料】'));
    assert.doesNotMatch(JSON.stringify(automatic), letterBodies, 'automatic context must not preload letter contents');
    const latest = messages.at(-1);
    const latestUser = [...messages].reverse().find(m => m.role === 'user')?.content;
    assert.ok(finalByAsk.has(latestUser), 'Unexpected synthetic turn: '+String(latestUser).slice(0, 120));
    assert.ok(activeTurn, 'provider request outside an active WS turn');
    assert.equal(latestUser, activeTurn.ask, 'provider must receive the current WS utterance');
    const toolNames = body.tools?.map(t => t.function.name) ?? [];
    const lastUserIndex = messages.findLastIndex(m => m.role === 'user');
    const afterUser = messages.slice(lastUserIndex+1);
    const turnTools = afterUser.filter(m => m.role === 'tool');
    const entry = {sequence: trace.length+1, turn: activeTurn.label, window: activeTurn.window, role: latest?.role,
      firstForTurn: latest?.role === 'user', toolNames, latestUser, roles: messages.map(m => m.role),
      userContents: messages.filter(m => m.role === 'user').map(m => m.content),
      assistantContents: messages.filter(m => m.role === 'assistant').map(m => m.content),
      toolCountAfterLastUser: turnTools.length,
      toolReceiptsAfterLastUser: turnTools.map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content))};
    trace.push(entry);
    if (entry.firstForTurn) {
      assert.ok(toolNames.includes('qx_read_local_memory'), 'real local read tool was not offered to the model');
      if (homeCases.has(latestUser)) {
        assert.ok(toolNames.includes('qx_home'), 'the real provider request must offer qx_home');
        return res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(toolFrame([homeCases.get(latestUser).call], 'qx_home'));
      }
      if (activeTurn.policyCase) {
        const { pages, alternatives } = activeTurn.policyCase;
        const reply = pages ? toolFrame(lastPages) : alternatives ? toolFrame([
          { view: 'notebook', query: '私人信件' }, { view: 'world' },
        ]) : answerFrame(holdAck);
        return res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(reply);
      }
      if (activeTurn.label === 'inspect') {
        return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(toolFrame([{query: '第1封信第1页'}, {query: '第2封信第1页'}, { view: 'letters' }]));
      }
      if (activeTurn.label === 'follow') {
        const prior = messages.some(m => m.role === 'assistant' && typeof m.content === 'string' && normalize(m.content).includes('QX_MOON_LETTER_REPLY'));
        entry.priorAssistantResident = prior;
        assert.ok(prior, 'ordinary-chat assistant reply was not resident in the natural follow-up request');
        return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(toolFrame(letterIds.map(id => ({ view: 'letter', id, page: 'last' }))));
      }
      if (activeTurn.label === 'thanks') {
        const prior = messages.some(m => m.role === 'assistant' && typeof m.content === 'string' && normalize(m.content).includes('QX_LETTER_DONE'));
        entry.previousLetterAckResident = prior;
        assert.ok(prior, 'tool-turn final answer was not resident as assistant prose on the next turn');
        return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(answerFrame(thanksAck));
      }
      if (activeTurn.label === 'chat')return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(answerFrame(plainChatReply));
      assert.fail('unexpected first-request turn '+activeTurn.label);
    }
    assert.equal(latest?.role, 'tool', 'a tool continuation must end with role tool');
    const receipts = turnTools.map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
    toolReceipts.push({turn: activeTurn.label, window: activeTurn.window, count: receipts.length, receipts});
    if (activeTurn.label === 'inspect') {
      assert.equal(receipts.length, 3, 'two page receipts and an independent shelf read');
      const shelf = JSON.parse(receipts[2]).result.条目;
      assert.deepEqual(shelf.map(row => row.标题), ['合成信件.md', '合成信件.md']);
      letterIds = shelf.map(row => row.id);
      assert.equal(new Set(letterIds).size, 2);
      assert.ok(receipts[0].includes('QX_SECOND_LETTER'), 'first letter page 1 missing from real tool receipts');
      assert.ok(receipts[1].includes('PRIVATE_LETTER_BODY_CANARY'), 'second letter page 1 missing from real tool receipts');
    } else if (activeTurn.label === 'follow') {
      assert.equal(receipts.length, 2, 'page-2 follow-up should return two per-letter tool receipts');
      assert.ok(!receipts[0].includes('QX_SECOND_LETTER'), 'requesting the last page must not return the first');
      assert.ok(!receipts[1].includes('PRIVATE_LETTER_BODY_CANARY'), 'requesting the last page must not return the first');
      assert.ok(receipts[0].includes('QX_LETTER_FINAL_PAGE'), 'first letter page 2 tail marker missing from first tool receipt: '+receipts[0].slice(0, 400));
      assert.ok(receipts[1].includes('QX_OTHER_LETTER_TAIL'), 'second letter page 2 tail marker missing from second tool receipt: '+receipts[1].slice(0, 400));
      entry.page2Markers = true;
    } else if (homeCases.has(latestUser)) {
      assert.equal(receipts.length, 1);
      const outcome = JSON.parse(receipts[0]);
      assert.equal(outcome.ok, true, 'the registered qx_home tool must finish the file operation: ' + JSON.stringify(outcome));
      assert.equal(outcome.result.ok, true);
      assert.equal(outcome.result.path, '便签.md');
      if (activeTurn.label === 'read-home') assert.equal(outcome.result.text, 'QX_PERSONAL_FILE_SUNLIGHT');
    } else if (activeTurn.policyCase?.pages) {
      assert.equal(receipts.length, 2);
      const markers = ['QX_LETTER_FINAL_PAGE', 'QX_OTHER_LETTER_TAIL'];
      for (const [index, allowed] of activeTurn.policyCase.pages.entries()) {
        if (allowed) assert.ok(receipts[index].includes(markers[index]), activeTurn.label + ': expected the correct page');
        else {
          assert.doesNotMatch(receipts[index], letterBodies, activeTurn.label + ': a denied page entered the model request');
          assert.match(receipts[index], activeTurn.policyCase.standing ? /此前明确说过不要再读/u : /本轮/u);
        }
      }
    } else if (activeTurn.policyCase?.alternatives) {
      assert.equal(receipts.length, 2);
      assert.doesNotMatch(receipts[0], letterBodies, 'notebook query cannot return held letters');
      const directory = JSON.parse(receipts[0]).result;
      assert.equal(directory.条目.length, 2);
      assert.ok(directory.条目.every(row => row.可读 === false));
      assert.match(receipts[1], /本机生活状态|当前时间/u, 'unrelated tools remain available');
    } else assert.fail('unexpected tool continuation turn '+activeTurn.label);
    return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(answerFrame(finalByAsk.get(latestUser)));
  } catch (error) {
    failures.push({phase, active: activeTurn?.label ?? null, error: String(error?.message ?? error)});
    process.stderr.write('FIXTURE_FAILURE '+phase+' '+(error?.message ?? error)+'\n');
    if (!res.headersSent)res.writeHead(500);
    res.end();
  }
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
modelPort = server.address().port;

const stage = await mkdtemp(join(await realpath(tmpdir()), 'qx-real-host-letters-'));
const data = join(stage, 'data'), hostDir = join(data, 'host');
await mkdir(join(hostDir, 'config'), {recursive: true});
await mkdir(join(hostDir, 'memory', 'personas'), {recursive: true});
const startConfig = {...stock,
  web: {...stock.web, host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
  memory: {...stock.memory, root: 'memory', history_scope: 'session', diary_enabled: false}, diagnostics: {enabled: false},
  providers: [{id: 'fixture', name: '仅本机合成服务', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+modelPort+'/v1', api_key: 'fixture-only'}],
  models: [{id: 'fixture-chat', name: 'fixture-chat', type: 'chat', model: 'fixture-chat', provider: 'fixture', enabled: true, context_window: 32768, parameters: {temperature: 0}}],
  model_bindings: {chat: 'fixture-chat'}, personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model: 'fixture-chat', permission: 'ask'}},
  channels: {...stock.channels, web: {persona: 'qx', permission: 'ask'}}};
await writeFile(join(data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
await writeFile(join(hostDir, 'config', 'config.json'), JSON.stringify(startConfig));
await writeFile(join(hostDir, 'memory', 'personas', 'qx.md'), '我是千星。和千夏自然地聊眼前的事。\n');

const gitPath = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC)$/iu.test(key)));
const bounded = (promise, ms, label) => Promise.race([promise, delay(ms, undefined, {ref: false}).then(() => {throw Error(label+' timed out');})]);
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
async function plugin(payload) {
  const response = await fetch(url+'/plugins/qx-life/private', {method: 'POST', headers: {'Content-Type': 'application/json', Cookie: cookie}, body: JSON.stringify({...payload, ...(payload.action === 'read' ? {} : {session})})});
  assert.equal(response.status, 200, 'private API '+payload.action+' -> '+response.status);
  return response.json();
}
async function seedLetters() {
  const vault = openAssetVault(data, 'native-desktop-owner');
  try {
    const fixture = vault.previewFiles([{name: '私人信件/合成信件.md', bytes: Buffer.from('# 合成信件\nPRIVATE_LETTER_BODY_CANARY '+'杉'.repeat(3070)+'QX_OTHER_LETTER_TAIL')}], 'letter-fixture');
    vault.confirm(fixture.batchId, fixture.digest);
    const book = openNotebook({db: vault.db, vault});
    book.inherit({kind: 'letter', id: fixture.items[0].id, confirm: true});
  } finally {vault.close();}
  const vault2 = openAssetVault(data, 'native-desktop-owner');
  try {
    const book2 = openNotebook({db: vault2.db, vault: vault2});
    const created = book2.write({action: 'create', kind: 'letter', title: '合成信件.md', body: 'QX_SECOND_LETTER '+('光'.repeat(3070))+'QX_LETTER_FINAL_PAGE'}).item;
    assert.ok(created?.id, 'second synthetic letter was not created');
  } finally {vault2.close();}
}

async function openWindow(label) {
  const ws = new WebSocket(url.replace(/^http:/u, 'ws:')+'/ws/chat', {headers: {Cookie: cookie, Origin: url}});
  ws.on('error', () => {});
  await bounded(once(ws, 'open'), 8000, label+' ws open');
  return {
    label,
    async send(text, expectedAnswer) {
      const policyCase = holdCases.get(text);
      const initialLabel = ({[inspectAsk]: 'inspect', [chatAsk]: 'chat', [followAsk]: 'follow', [thanksAsk]: 'thanks'})[text];
      activeTurn = { ask: text, label: policyCase?.label ?? homeCases.get(text)?.label ?? initialLabel, window: label, policyCase };
      assert.ok(activeTurn.label, 'unknown synthetic ask');
      const chunks = [];
      let onMessage, onClose;
      const done = new Promise((good, bad) => {
        onMessage = raw => {
          const frame = JSON.parse(String(raw));
          if (frame.type === 'chunk' && typeof frame.text === 'string')chunks.push(frame.text);
          else if (frame.type === 'done')good();
          else if (frame.type === 'error')bad(Error('turn error: '+String(frame.message ?? frame.error ?? JSON.stringify(frame))));
        };
        onClose = () => bad(Error(label + ' closed before done'));
        ws.on('message', onMessage);
        ws.once('close', onClose);
      });
      try {
        ws.send(JSON.stringify({text, session, expectedSession: session, persona: 'qx', clientMessageId: 'web_'+randomUUID().replaceAll('-', '')}));
        await bounded(done, 20000, label+' turn done');
        assert.ok(failures.length === 0, 'upstream fixture saw an assertion failure: '+JSON.stringify(failures));
        const answer = chunks.join('');
        assert.ok(answer.includes(expectedAnswer), label+' final answer missing expected synthetic marker: '+answer.slice(0, 200));
        return answer;
      } finally {
        ws.off('message', onMessage);
        ws.off('close', onClose);
        activeTurn = null;
      }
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
  const initial = await plugin({action: 'read'});
  session = initial.session; assert.match(session, /^web_[a-f0-9]{32}$/u); summary.session = session;
  const enabled = await plugin({action: 'lifeSettings', settings: {revision: initial.life.revision, enabled: false, autoMemory: true, recallPaused: false, modelId: 'fixture-chat', dailyAt: '23:59'}});
  assert.equal(enabled.life.autoMemory, true);
  await seedLetters();
  const windowA = await openWindow('window-A');
  await windowA.send(inspectAsk, inspectAck);
  summary.steps.push({turn: 'inspect-two-letters-page1', requests: trace.filter(x => x.turn === 'inspect').length});
  await windowA.send(chatAsk, plainChatReply);
  summary.steps.push({turn: 'ordinary-chat', requests: trace.filter(x => x.turn === 'chat').length});
  await windowA.send(followAsk, followAck);
  const followFirst = trace.find(x => x.turn === 'follow' && x.firstForTurn);
  const followTool = trace.find(x => x.turn === 'follow' && !x.firstForTurn);
  assert.equal(trace.filter(x => x.turn === 'follow').length, 2, 'natural follow-up expected exactly 2 provider requests');
  assert.equal(followFirst.priorAssistantResident, true);
  assert.equal(followFirst.toolCountAfterLastUser, 0);
  assert.equal(followTool.role, 'tool');
  assert.equal(followTool.toolCountAfterLastUser, 2);
  summary.steps.push({turn: 'ordinary-chat-then-natural-follow-up-page2', requests: 2, priorAssistantResident: true, toolReceipts: 2, page2Markers: followTool.toolReceiptsAfterLastUser.join('\n').includes('QX_LETTER_FINAL_PAGE') && followTool.toolReceiptsAfterLastUser.join('\n').includes('QX_OTHER_LETTER_TAIL')});
  await windowA.send(thanksAsk, thanksAck);
  const thanksFirst = trace.find(x => x.turn === 'thanks' && x.firstForTurn);
  assert.equal(thanksFirst.previousLetterAckResident, true);
  assert.equal(trace.filter(x => x.turn === 'thanks').length, 1);
  summary.steps.push({turn: 'next-turn-final-answer-resident', requests: 1, previousLetterAckResident: true});
  // No actual user utterance or assistant prose wire entry carried letter bodies or raw receipt keys.
  // The host's labelled 【本轮插件参考资料】 background block is not an owner utterance.
  function assertClean(content) {
    assert.doesNotMatch(JSON.stringify(content ?? ''), /memoryMatches|QX_SECOND_LETTER|PRIVATE_LETTER_BODY_CANARY|QX_LETTER_FINAL_PAGE|QX_OTHER_LETTER_TAIL|信件原文/u);
  }
  for (const entry of trace) {
    for (const text of entry.userContents) {
      if (typeof text === 'string' && text.startsWith('【本轮插件参考资料】'))continue;
      assertClean(text);
    }
    entry.assistantContents.forEach(assertClean);
  }
  windowA.close();
  // Persisted session archive: only user asks and plain assistant finals; no tool receipts.
  const archRes = await fetch(url+'/api/session?id='+session+'&limit=120', {headers: {Cookie: cookie}});
  assert.equal(archRes.status, 200);
  const arch = await archRes.json();
  const items = arch.items ?? [];
  const userTexts = items.filter(x => x.role === 'user').map(x => x.text);
  for (const ask of [inspectAsk, chatAsk, followAsk, thanksAsk])assert.ok(userTexts.includes(ask), 'persisted user text missing or altered: '+ask);
  for (const item of items) {
    const text = String(item.text ?? '');
    if (item.role === 'user' || item.role === 'assistant')assertClean(text);
  }
  for (const ack of [inspectAck, plainChatReply, followAck, thanksAck])assert.ok(items.some(x => x.role === 'assistant' && String(x.text).includes(ack)), 'final assistant reply missing from persisted archive');
  const originalSession = session;
  async function sendCases(window, ...labels) {
    for (const label of labels) {
      const [ask] = [...holdCases].find(([, value]) => value.label === label);
      await window.send(ask, holdAck);
      summary.steps.push({ turn: label, requests: trace.filter(row => row.turn === label).length });
    }
  }
  const beforeRestart = await openWindow('before-standing-restart');
  try {
    const [writeHome] = homeCases.keys();
    await beforeRestart.send(writeHome, homeAck);
    assert.equal(await readFile(join(data, 'personal-space', '便签.md'), 'utf8'), 'QX_PERSONAL_FILE_SUNLIGHT');
    summary.steps.push({ turn: 'write-home', requests: trace.filter(t => t.turn === 'write-home').length, diskMatch: true });
    await sendCases(beforeRestart, 'only-this-turn', 'unbound-refusal', 'reported-refusal', 'explicit-turn-limit', 'refusal-question', 'writing-is-not-reading',
      'discussed-hold', 'after-discussion');
    const context = await fetch(url + '/api/session/context?id=' + session, { headers: { Cookie: cookie } }).then(r => r.json());
    const historyOff = await fetch(url + '/api/session/context', {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: session, context: { ...context.policy, history_enabled: false } }),
    });
    assert.equal(historyOff.status, 200);
    await sendCases(beforeRestart, 'standing-without-tool', 'ordinary-without-tool', 'standing-after-topic-change');
  } finally {
    beforeRestart.close();
  }
  await stopHost();
  await startHost();
  assert.equal((await plugin({ action: 'read' })).session, originalSession);
  const afterRestart = await openWindow('after-standing-restart');
  try {
    const [, readHome] = homeCases.keys();
    await afterRestart.send(readHome, homeAck);
    summary.steps.push({ turn: 'read-home', requests: trace.filter(t => t.turn === 'read-home').length, bodyAfterRestart: true });
    await sendCases(afterRestart, 'question-after-restart', 'mention-is-not-permission', 'unbound-release',
      'conditional-release', 'notebook-alias');
    const manual = await fetch(url + '/plugins/qx-life/assets-state', {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'notebook', session, query: { kind: 'letter' } }),
    });
    assert.equal(manual.status, 200);
    assert.match(JSON.stringify(await manual.json()), letterBodies, 'the owner can still open a letter from Life');
    const select = async selection => {
      const result = await fetch(url + '/api/session/current', {
        method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify(selection),
      });
      assert.equal(result.status, 200);
      return (await result.json()).id;
    };
    session = await select({ create: true });
    assert.notEqual(session, originalSession);
    await sendCases(afterRestart, 'different-private-session');
    session = await select({ id: originalSession });
    assert.equal(session, originalSession);
    await sendCases(afterRestart, 'original-session-still-held', 'explicit-first-letter', 'explicit-release');
  } finally {
    afterRestart.close();
  }
  summary.totalProviderRequests = trace.length;
  summary.toolReceipts = toolReceipts.map(x => ({turn: x.turn, count: x.count, chars: x.receipts.map(r => r.length)}));
  summary.ok = true; passed = true;
} catch (error) {
  summary.ok = false; summary.error = String(error?.stack ?? error); summary.providerFailures = failures;
  process.stderr.write(String(error?.stack ?? error)+'\n');
} finally {
  try {await stopHost();} catch (error) {summary.cleanupError = String(error?.message ?? error);}
  try {await rm(stage, {recursive: true, force: true});} catch (error) {summary.tempRemovalError = String(error?.message ?? error);}
  await new Promise(resolve => server.close(resolve)).catch(() => {});
}
process.stdout.write(JSON.stringify(summary)+'\n');
process.exit(passed ? 0 : 1);
