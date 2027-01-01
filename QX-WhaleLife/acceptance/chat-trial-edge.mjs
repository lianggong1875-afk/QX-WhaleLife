// Actual Windows Edge and the pinned native host; synthetic inputs and a loopback SSE supplier only.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {withNativeEdge} from './starmap-edge.mjs';

const [upstream, edge, mode = 'smoke', specifiedProof] = process.argv.slice(2);
const project = fileURLToPath(new URL('..', import.meta.url));
const proof = specifiedProof && resolve(specifiedProof);
assert.equal(process.platform, 'win32', 'This trial uses actual Windows Edge.');
assert.ok([upstream, edge].every(x => isAbsolute(x ?? '')) && (!specifiedProof || isAbsolute(specifiedProof)),
  'Usage: node acceptance/chat-trial-edge.mjs <absolute pinned WhaleLife> <absolute Edge.exe> [smoke|recovery|pair|stop|reconnect|queue|r2-drafts|all|case-id] [new absolute evidence directory]');
const casesPath = process.env.QX_CHAT_TRIAL_CASES ?? join(project, 'CHAT-CASES.json');
const externalCases = !!process.env.QX_CHAT_TRIAL_CASES; if (externalCases)assert.ok(isAbsolute(casesPath));
const spec = JSON.parse(await readFile(casesPath, 'utf8'));
const datasetHash = createHash('sha256').update(JSON.stringify(spec)).digest('hex');
const packagedCases = datasetHash === '2735aaceb4df76e6371e51c7cf7c4602391d1035997e46c548a9989fb6203e5b';
assert.equal(spec.version, 1);
assert.equal(spec.synthetic, true);
assert.ok(Array.isArray(spec.cases) && spec.cases.length>0);
assert.equal(new Set(spec.cases.map(c => c.id)).size, spec.cases.length);
assert.ok(spec.cases.every(c => /^[a-z][a-z0-9-]{0,26}$/u.test(c.id) && Array.isArray(c.turns) && c.turns.length &&
  c.turns.every((t, i) => t.turn === i+1 && typeof t.text === 'string' && t.text.trim() && t.text.length <= 2000)));
if (!externalCases) {
  assert.equal(spec.cases.length, 14);
  assert.equal(spec.cases.flatMap(c => c.turns).length, 57);
}
let selected;
if (mode === 'r2-drafts') {
  selected = [];
} else if (mode === 'all') {
  selected = spec.cases;
} else {
  const targetId = ['smoke', 'recovery', 'pair', 'stop', 'reconnect', 'queue'].includes(mode) ? 'chat' : mode;
  selected = spec.cases.filter(c => c.id === targetId);
}
assert.ok(selected.length || mode === 'r2-drafts', 'Unknown fixture case.');
const {WebSocket} = createRequire(join(upstream, 'package.json'))('ws');
const release = JSON.parse(await readFile(join(project, 'desktop-release.json'), 'utf8'));
const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
const gitPath = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/iu.test(key)));
const temp = await realpath(tmpdir());
const stage = await mkdtemp(join(temp, 'qx-chat-edge-'));
const trace = [], results = [], providerErrors = [], providerMetadata = [];
const authoredSeeds = [];
let currentHost;
// renderHistory may prepend a provenance label to the first message of a new minute.
// That label is transport framing, not part of the archived reply or a missing turn.
const archivedText = value => {
  if (typeof value !== 'string')return value;
  const prefix = value.match(/^【历史来源 [^\n]*】\n/u);
  return prefix ? value.slice(prefix[0].length) : value;
};
const frame = (delta, finish_reason = null) => 'data: '+JSON.stringify({model: 'fixture-chat',
  choices: [{index: 0, delta, finish_reason}]})+'\n\n';
const headers = {'Content-Type': 'text/event-stream'};
let active, step = 'setup', modelPort;
const model = createServer(async(req, res) => {
  const state = active;
  try {
    assert.equal(req.socket.remoteAddress, '127.0.0.1');
    if (req.method === 'GET' && req.url === '/coopanion/status') {
      providerMetadata.push({method: 'GET', path: req.url, status: 404});
      return res.writeHead(404).end();
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      providerMetadata.push({method: 'GET', path: req.url, status: 200});
      return res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({object: 'list',
        data: ['fixture-chat', 'fixture-chat-b'].map(id => ({id, object: 'model'}))}));
    }
    assert.equal(req.method, 'POST', 'Unexpected provider method for '+req.url);
    assert.equal(req.url, '/v1/chat/completions');
    let raw = ''; for await(const chunk of req)raw += chunk;
    const body = JSON.parse(raw);
    const last = body.messages.at(-1);
    const wire = {sequence: trace.length+1, case: state?.label ?? null, turn: state?.turn ?? null, phase: state?.phase ?? null,
      received: Date.now(), model: body.model, temperature: body.temperature ?? null, roles: body.messages.map(x => x.role), lastRole: last?.role,
      toolNames: body.tools?.map(t => t.function.name) ?? [], bytes: Buffer.byteLength(raw),
      ...(proof && packagedCases && {body: {...body, messages: body.messages.map(({reasoning_content, ...message}) =>
        reasoning_content == null ? message : {...message, reasoningChars: String(reasoning_content).length})}})};
    trace.push(wire);
    assert.ok(state, 'Unexpected provider request outside a tested turn.');
    assert.equal(body.stream, true);
    assert.equal(body.model, state.requestedModel);
    if (state.label.endsWith('-minimal'))assert.deepEqual(wire.toolNames, [], 'The isolated minimal arm must declare no tools.');
    state.wires.push(wire);
    if (state.wires.length === 1) {
      assert.equal(last.role, 'user');
      assert.equal(archivedText(last.content), state.text, 'Only this turn text may be sent as the final user entry.');
      if (state.previous) {
        wire.priorAssistantInRequest = body.messages.some(row => row.role === 'assistant' && archivedText(row.content) === state.previous);
        if (!wire.priorAssistantInRequest && process.env.QX_TRIAL_FAIL_DUMP) {
          // Preserve only synthetic fixture diagnostics when the rare context-loss assertion fires.
          try {
            const dumpDir = process.env.QX_TRIAL_FAIL_DUMP;
            await mkdir(dumpDir, {recursive: true});
            const history = await currentHost?.history().catch(error => ({error: error.message}));
            const dump = {candidateHost: release.whaleLifeCommit, label: state.label, turn: state.turn, previous: state.previous,
              stateWires: state.wires, requestMessages: body.messages.map(row => ({role: row.role, content: row.content,
                keys: Object.keys(row)})), history};
            await writeFile(join(dumpDir, 'p1-failure-'+Date.now()+'.json'), JSON.stringify(dump, null, 2));
            const root = currentHost?.root;
            if (root)await mkdir(join(dumpDir, 'native-memory-copy-' + Date.now()), {recursive: true}).then(async target => {
              const {cp} = await import('node:fs/promises');
              await cp(join(root, 'host', 'memory', 'sessions', currentHost.session), join(target, 'session'), {recursive: true});
            }).catch(() => {});
          } catch {}
        }
        assert.equal(wire.priorAssistantInRequest, true, 'The immediate prior reply was lost from the next request.');
      }
    } else {
      assert.equal(state.phase, 'tool', 'Unexpected extra provider attempt.');
      assert.equal(state.wires.length, 2);
      assert.equal(last.role, 'tool');
      assert.equal(JSON.parse(last.content).ok, true, 'The real local read did not produce its result.');
    }
    if (state.phase === 'error') {
      wire.http = 422;
      return res.writeHead(422, {'Content-Type': 'application/json'}).end(JSON.stringify({error: {message: '合成试验拒绝 422'}}));
    }
    wire.http = 200; res.writeHead(200, headers);
    if (state.phase === 'tool' && state.wires.length === 1) {
      assert.ok(wire.toolNames.includes('qx_read_local_memory'), 'The configured native read tool is absent.');
      return res.end(frame({tool_calls: [{index: 0, id: 'fixture_native_read', type: 'function',
        function: {name: 'qx_read_local_memory', arguments: JSON.stringify({query: '合成海岛图书馆'})}}]}, 'tool_calls')+'data: [DONE]\n\n');
    }
    if (state.phase === 'stop' || state.phase === 'disconnect') {
      res.once('close', () => {wire.transportClosed = Date.now();});
      wire.firstChunk = Date.now(); res.write(frame({content: state.answer}));
      if (state.phase === 'disconnect')state.release = () => res.end(frame({content: '断线后上游才补完的部分'})+frame({}, 'stop')+'data: [DONE]\n\n');
      return;
    }
    wire.firstChunk = Date.now();
    res.write(frame({content: state.answer.slice(0, 5)}));
    await delay(40);
    wire.done = Date.now();
    res.end(frame({content: state.answer.slice(5)})+frame({}, 'stop')+'data: [DONE]\n\n');
  } catch (error) {
    providerErrors.push({case: state?.label ?? null, phase: state?.phase ?? null, error: error.message});
    if (!res.headersSent)res.writeHead(500);
    res.end();
  }
});
function bounded(promise, millis, label) {
  return Promise.race([promise, delay(millis, undefined, {ref: false}).then(() => {throw Error(label+' timed out');})]);
}
async function waitFor(fn, label, ms = 14000) {
  const end = Date.now()+ms;
  do {
    const value = await fn();
    if (value)return value;
    await delay(100);
  } while (Date.now()<end);
  throw Error(label+' did not arrive');
}
async function seed(dir, arm) {
  const host = join(dir, 'host'), permission = arm === 'minimal' ? 'off' : 'ask';
  await mkdir(join(host, 'config'), {recursive: true});
  await mkdir(join(host, 'memory', 'personas'), {recursive: true});
  const startConfig = {...stock,
    web: {...stock.web, host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
    memory: {...stock.memory, root: 'memory', history_scope: 'session', diary_enabled: false}, diagnostics: {enabled: false},
    providers: [{id: 'fixture', name: '仅本机合成服务', protocol: 'openai-compatible',
      base_url: 'http://127.0.0.1:'+modelPort+'/v1', api_key: 'fixture-only'}],
    models: ['fixture-chat', 'fixture-chat-b'].map(id => ({id, name: id, type: 'chat', model: id, provider: 'fixture',
      enabled: true, context_window: 32768, parameters: {temperature: 0.35}})),
    model_bindings: {chat: 'fixture-chat'}, personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model: 'fixture-chat', permission}},
    channels: {...stock.channels, web: {persona: 'qx', permission}}};
  await writeFile(join(dir, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
  await writeFile(join(host, 'config', 'config.json'), JSON.stringify(startConfig));
  await writeFile(join(host, 'memory', 'personas', 'qx.md'), '我是千星。和千夏自然地聊眼前的事。\n');
}
async function start(dir) {
  const env = {...gitPath, HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, TEMP: dir, TMP: dir, TMPDIR: dir};
  const child = spawn(process.execPath, [join(project, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', dir],
    {env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']});
  const exit = once(child, 'exit'); void exit.catch(() => {});
  child.stdin.on('error', () => {});
  let tail = '', settle;
  function failed(chunk) {tail = (tail+chunk).slice(-2500);}
  child.stderr.setEncoding('utf8').on('data', failed);
  const ready = new Promise((resolve, reject) => {
    let left = '';
    child.stdout.setEncoding('utf8').on('data', chunk => {
      left += chunk;
      let index;
      while ((index = left.indexOf('\n')) !== -1) {
        const line = left.slice(0, index).trimEnd(); left = left.slice(index+1);
        if (!settle && line.startsWith('QX-NATIVE-READY ')) {settle = true; resolve(JSON.parse(line.slice(16)));}
      }
    });
    exit.then(() => reject(Error('Native host exited before ready: '+tail)), reject);
  });
  const stop = async() => {
    if (child.exitCode !== null || child.signalCode !== null)return;
    child.stdin.end('stop\n');
    try {assert.equal((await bounded(exit, 18000, 'native host stop'))[0], 0);}
    finally {if (child.exitCode === null && child.signalCode === null) {child.kill(); await bounded(exit, 2500, 'isolated cleanup').catch(() => {});}}
  };
  try {
    const {url} = await bounded(ready, 30000, 'native host ready');
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u);
    const login = await fetch(url+'/api/login', {method: 'POST', headers: {Origin: url, 'Content-Type': 'application/json'}, body: '{"password":""}'});
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';', 1)[0];
    async function api(path, value) {
      const response = await fetch(url+path, {headers: {Cookie: cookie, ...(value && {Origin: url, 'Content-Type': 'application/json'})},
        ...(value && {method: 'POST', body: JSON.stringify(value)})});
      assert.equal(response.status, 200, path);
      return response.json();
    }
    const session = (await api('/api/session/current')).id;
    assert.match(session, /^web_[a-f0-9]{32}$/u);
    return {url, cookie, session, root: dir, api, stop, history: async() => ((await api('/api/session?id='+session+'&limit=80')).items ?? [])};
  } catch (error) {await stop(); throw error;}
}

const sendReady = 'document.querySelector("#chat-form")?.onsubmit && !document.querySelector("#send")?.disabled && document.querySelector("#send")?.textContent.includes("发送")';
const quote = JSON.stringify;
const occurrence = (actual, text) => actual.split(text).length-1;
function browser(host, profile, exercise) {
  return withNativeEdge({edge, profile, url: host.url, cookie: host.cookie, WebSocket, webGL: false},
    async({cdp, evaluate, expect, ws}) => {
      const blocked = [], outbound = [];
      ws.on('message', raw => {
        const e = JSON.parse(String(raw));
        if (e.method === 'Fetch.requestPaused') {
          const {request, requestId} = e.params;
          const {hostname} = new URL(request.url);
          if (hostname === '127.0.0.1')void cdp('Fetch.continueRequest', {requestId}).catch(() => {});
          else {blocked.push(hostname); void cdp('Fetch.failRequest', {requestId, errorReason: 'BlockedByClient'}).catch(() => {});}
        }
        if (e.method === 'Network.webSocketFrameSent' && e.params.response.opcode === 1) {
          try {outbound.push(JSON.parse(e.params.response.payloadData));} catch {}
        }
      });
      await cdp('Fetch.enable', {patterns: [{urlPattern: 'http://*'}, {urlPattern: 'https://*'}]});
      await cdp('Emulation.setDeviceMetricsOverride', {width: 1100, height: 760, deviceScaleFactor: 1, mobile: false});
      await cdp('Page.navigate', {url: host.url+'/#chat'});
      await expect(sendReady);
      if (mode === 'reconnect')await evaluate(`(()=>{const old=WebSocket.prototype.send;window.sentFrames=[];WebSocket.prototype.send=function(d){if(this.url.endsWith('/ws/chat')){window.chatProbe=this;window.sentFrames.push(JSON.parse(d))}return old.call(this,d)};return true})()`);
      const visible = () => evaluate('document.querySelector("#messages")?.innerText??""');
      const refresh = async() => {
        await cdp('Page.reload'); await expect(sendReady);
      };
      async function click(selector) {
        const hit = await evaluate('(()=>{const m=document.querySelector('+quote(selector)+
          ');if(!m)return {missing:true};m.scrollIntoView({block:"nearest"});const r=m.getBoundingClientRect();'+
          'const x=r.x+r.width/2,y=r.y+r.height/2,e=document.elementFromPoint(x,y);'+
          'return {x,y,enabled:!m.disabled,reachable:m.contains(e),top:e&&{tag:e.tagName,id:e.id,className:String(e.className),'+
          'pointerEvents:getComputedStyle(e).pointerEvents}};})()');
        if (!hit.enabled || !hit.reachable) {
          if (proof) {
            const shot = await cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false});
            await writeFile(join(proof, 'control-hit-failure.png'), Buffer.from(shot.data, 'base64'), {flag: 'wx'});
          }
          throw Error('Actual control is not visible or enabled: '+selector+' '+JSON.stringify(hit));
        }
        const {x, y} = hit;
        await cdp('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', clickCount: 1});
        await cdp('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button: 'left', clickCount: 1});
      }
      async function send(text, method) {
        await expect(sendReady);
        // Edge can drop one CDP text insertion when an isolated background window loses focus.
        // Retry only UI input delivery and verify the real field before submitting.
        let inserted = false;
        for (let attempt = 1; attempt <= 4 && !inserted; attempt++) {
          await evaluate('(()=>{const x=document.querySelector("#chat-input");x.focus();x.select();return document.activeElement===x;})()');
          await cdp('Input.insertText', {text});
          for (let poll = 0; poll<16; poll++) {
            await delay(50);
            if (await evaluate('document.querySelector("#chat-input").value==='+quote(text))) {inserted = true; break;}
          }
        }
        await expect('document.querySelector("#chat-input").value==='+quote(text));
        if (method === 'enter') {
          const key = {key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13};
          await cdp('Input.dispatchKeyEvent', {type: 'keyDown', ...key});
          await cdp('Input.dispatchKeyEvent', {type: 'keyUp', ...key});
        } else await click('#send');
      }
      await exercise({visible, refresh, click, send, expect, evaluate, cdp, outbound, blocked});
    });
}
async function turn(v, host, {label, number, text, previous, method = 'click', phase = 'speech', requestedModel = 'fixture-chat'}) {
  const mark = createHash('sha256').update(String(number)+'\n'+text).digest('hex').slice(0, 8);
  const answer = (phase === 'stop' ? '中止前合成片段' : '合成回环正文')+'〔'+mark+'〕';
  const state = {label, turn: number, text, previous, answer, phase, requestedModel, wires: []};
  const providerBefore = trace.length, browserBefore = v.outbound.length;
  const originalUserCount = (await host.history()).filter(x => x.role === 'user' && x.text === text).length;
  const started = Date.now();
  step = label+'/'+number+'/'+phase+'/user-input';
  active = state;
  try {
    let visibleErrorAtRetry = false;
    if (number === 'manual-send-after-error') {
      visibleErrorAtRetry = await v.evaluate('(()=>{const t=document.querySelector("#toast.error");'+
        'return !!t && t.getBoundingClientRect().width>0 && Number(getComputedStyle(t).opacity)>0 && /422/u.test(t.textContent);})()');
      assert.equal(visibleErrorAtRetry, true, 'The warning must still be visible during the actual retry.');
      if (proof) {
        const shot = await v.cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false});
        await writeFile(join(proof, 'recovery-active-error-notice.png'), Buffer.from(shot.data, 'base64'), {flag: 'wx'});
      }
    }
    await v.send(text, method);
    let posted = false;
    try {await waitFor(() => state.wires.length>0 || providerErrors.length>0, 'actual upstream POST', 2500); posted = true;} catch {}
    if (!posted) {
      // A lost Enter/click dispatch leaves the verified draft untouched. Retry the real send control once.
      const stillDraft = await v.evaluate('(()=>{const i=document.querySelector("#chat-input"),b=document.querySelector("#send");return i?.value==='+quote(text)+'&&!!b&&!b.disabled;})()');
      if (!stillDraft)throw Error('actual upstream POST did not arrive and the draft was already cleared');
      step = label+'/'+number+'/'+phase+'/retry-send';
      await v.click('#send');
      await waitFor(() => state.wires.length>0 || providerErrors.length>0, 'actual upstream POST after UI retry');
    }
    assert.deepEqual(providerErrors, []);
    step = label+'/'+number+'/'+phase+'/render';
    if (phase === 'error') {
      await waitFor(async() => /(合成试验拒绝 422|HTTP 422|回复中断|请求失败|回复失败)/u.test(await v.visible()), 'visible failed response');
      await v.expect(sendReady);
      await delay(300);
      assert.equal(trace.length-providerBefore, 1, 'The provider failure caused an implicit retry.');
      assert.equal(occurrence(await v.visible(), answer), 0);
    } else if (phase === 'stop') {
      await v.expect('document.querySelector("#messages")?.innerText.includes('+quote(answer)+')');
      const controls = await v.evaluate('Array.from(document.querySelectorAll("#chat-form button"), b=>({'+
        'id:b.id, label:b.getAttribute("aria-label")||b.textContent.trim(), enabled:!b.disabled,'+
        'visible:b.getClientRects().length>0}))');
      const stop = controls.find(b => b.id && b.enabled && b.visible && /^(停止|中止)(生成|回复|回答)?$/u.test(b.label));
      if (!stop) {
        if (proof) {
          const shot = await v.cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false});
          await writeFile(join(proof, 'stream-stop-control-missing.png'), Buffer.from(shot.data, 'base64'), {flag: 'wx'});
        }
        throw Error('A genuine streaming reply is visible but the chat has no usable stop control: '+JSON.stringify(controls));
      }
      await v.click('#'+stop.id);
      await v.expect(sendReady);
      await waitFor(() => state.wires[0]?.transportClosed, 'local upstream stream close');
      assert.equal(trace.length-providerBefore, 1);
      assert.ok(!(await host.history()).some(x => x.role === 'assistant' && x.text === answer),
        'The interrupted partial reply was archived as a completed answer.');
    } else {
      await v.expect('document.querySelector("#messages")?.innerText.includes('+quote(answer)+') && ('+sendReady+')');
      assert.equal(occurrence(await v.visible(), answer), 1, 'Expected exactly one visible final reply.');
      if (phase === 'tool') {
        await v.expect('document.querySelector("#qx-tool-activity [data-phase=completed]")?.textContent.includes("qx_read_local_memory")');
        assert.ok(!(await v.visible()).includes('合成海岛图书馆'), 'Tool arguments appeared in the conversation.');
      }
    }
    const rendered = Date.now();
    assert.equal(state.wires.length, phase === 'tool' ? 2 : 1, 'Wrong count of actual model POSTs.');
    step = label+'/'+number+'/'+phase+'/persist';
    const persisted = phase === 'speech' || phase === 'tool' ? await waitFor(async() => {
      const history = await host.history();
      const user = history.filter(x => x.role === 'user' && x.text === text);
      const output = history.filter(x => x.role === 'assistant' && x.text === answer);
      return output.length && {user, output};
    }, 'native archived final text') : null;
    if (persisted) {
      assert.equal(persisted.user.length, originalUserCount+1, 'Expected exactly one newly archived user turn.');
      assert.equal(persisted.output.length, 1, 'Expected exactly one persisted final reply.');
    }
    const websocketFrames = v.outbound.length-browserBefore;
    if (phase !== 'stop')assert.equal(websocketFrames, 1, 'Expected one actual UI WebSocket submission.');
    const result = {label, turn: number, phase, method, requestedModel, uiElapsedMs: rendered-started, providerPosts: state.wires.length,
      websocketFrames, renderedFinal: !!persisted, persistedFinal: !!persisted,
      ...(visibleErrorAtRetry && {visibleErrorAtRetry}),
      continuedFromPrior: state.wires[0]?.priorAssistantInRequest ?? null, ...(persisted && {answer}),
      ...(phase === 'error' && {visibleError: true, autoRetry: false}),
      ...(phase === 'stop' && {actuallyStopped: true, transportClosed: true})};
    results.push(result); return result;
  } finally {active = undefined;}
}
async function retain(v, host, prior) {
  for (const row of prior) {
    await v.expect('document.querySelector("#messages")?.innerText.includes('+quote(row.answer)+')');
    assert.equal(occurrence(await v.visible(), row.answer), 1, 'Visible reply duplicated after reload or restart.');
    const fetched = await host.history();
    assert.equal(fetched.filter(x => x.role === 'assistant' && x.text === row.answer).length, 1, 'Archived reply changed after reload or restart.');
  }
}
async function disconnectTrial(v, host) {
  const text = '合成检查：断线时正在回复。', answer = '断线前合成片段〔disconnect〕', next = '重连后又发';
  const state = {label: 'chat-full', turn: 'reconnect', text, answer, phase: 'disconnect', requestedModel: 'fixture-chat', wires: []};
  active = state;
  try {
    step = 'chat-full/reconnect/send'; await v.send(text, 'click');
    await waitFor(() => state.wires.length>0, 'disconnect provider POST');
    await v.expect('document.querySelector("#messages")?.innerText.includes('+quote(answer)+')');
    assert.equal(state.wires.length, 1);
    step = 'chat-full/reconnect/close';
    await v.evaluate('window.chatProbe.close();true');
    await waitFor(() => Boolean(state.wires[0]?.transportClosed), 'disconnect cancels its own upstream stream');
    await delay(1300); await v.expect(sendReady);
    const interrupted = await host.history();
    assert.ok(!interrupted.some(x => x.role === 'assistant' && String(x.text).includes(answer)), 'Disconnected partial reply was archived as final.');
    state.release?.();
    await delay(200);
    const fresh = await turn(v, host, {label: 'chat-full', number: 'after-disconnect', text: next});
    const history = await host.history();
    assert.ok(!history.some(x => x.role === 'assistant' && String(x.text).includes(answer)), 'Late upstream completion overwrote the cancelled turn.');
    assert.equal(history.filter(x => x.role === 'user' && x.text === next).length, 1, 'Reconnected message was not archived exactly once.');
    assert.ok(history.some(x => x.role === 'assistant' && x.text === fresh.answer), 'Reconnected conversation did not complete.');
    return {cancelledOnDisconnect: true, lateUpstreamIgnored: true, nextTurnPersisted: true};
  } finally {active = undefined;}
}
async function queuedCancelTrial(v, host) {
  const first = '合成检查：窗口一正在慢慢回答。', partial = '断线前合成片段〔holder〕', second = '排队后又被取消的消息';
  const attachment = join(stage, 'queued-cancel-attachment.png');
  await writeFile(attachment, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  const state = {label: 'chat-full', turn: 'queue-holder', text: first, answer: partial, phase: 'disconnect', requestedModel: 'fixture-chat', wires: []};
  active = state;
  try {
    step = 'chat-full/queue/holder'; await v.send(first, 'click');
    await waitFor(() => state.wires.length>0, 'holder provider POST');
    await v.expect('document.querySelector("#messages")?.innerText.includes('+quote(partial)+')');
    let secondResult;
    await browser(host, join(stage, 'edge-queued-second'), async v2 => {
      step = 'chat-full/queue/second-window-attach';
      const document = await v2.cdp('DOM.getDocument');
      const picker = await v2.cdp('DOM.querySelector', {nodeId: document.root.nodeId, selector: '#image-input'});
      await v2.cdp('DOM.setFileInputFiles', {nodeId: picker.nodeId, files: [attachment]});
      await v2.expect('document.querySelectorAll("#composer-images img").length===1');
      step = 'chat-full/queue/second-window-send'; await v2.send(second, 'click');
      await v2.expect('document.querySelector("#toast")?.innerText.includes("排队")');
      assert.equal(state.wires.length, 1, 'A queued message must not start a second provider request.');
      step = 'chat-full/queue/second-window-stop';
      await v2.click('#stop');
      await v2.expect('document.querySelector("#chat-input")?.value.includes('+quote(second)+')');
      await delay(250);
      const history = await host.history();
      assert.ok(!history.some(x => x.role === 'user' && x.text === second), 'Cancelled queued message was persisted.');
      assert.ok(!(await v2.visible()).includes(second), 'Cancelled queued optimistic bubble was left visible.');
      assert.ok(!state.wires[0]?.transportClosed, 'Stopping another window’s queued message cancelled the holder turn.');
      step = 'chat-full/queue/reload-restores-draft';
      await v2.refresh();
      const restored = await v2.evaluate(`({value:document.querySelector('#chat-input')?.value??null,banner:document.querySelector('#pending-attachments')?.innerText??'',stored:sessionStorage.getItem('pending-attachments')})`);
      assert.ok(restored.banner.includes('1 张图') && restored.banner.includes('恢复'), 'Cancelled queued attachment was not retained for recovery after reload: '+JSON.stringify(restored));
      await v2.click('[data-pending-action="restore"]');
      await v2.expect('document.querySelector("#chat-input")?.value.includes('+quote(second)+') && document.querySelectorAll("#composer-images img").length===1');
      secondResult = {queued: true, cancelledWithoutHistory: true, draftRestoredAfterReload: true, attachmentRestoredAfterReload: true};
    });
    state.release?.();
    await v.expect(sendReady);
    const history = await host.history();
    assert.ok(history.some(x => x.role === 'assistant' && String(x.text).includes(partial)), 'Original holder reply was not archived after its own window kept the connection.');
    assert.ok(!history.some(x => x.role === 'user' && x.text === second));
    return {holderUnaffected: true, ...secondResult};
  } finally {active = undefined;}
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const pendingMarkerPattern = /pending|queued|sending|unconfirmed|optimistic|待确认|等待|发送中|未确认/iu;
let r2Shape;

function walkJsonNodes(value, path, visit) {
  visit(value, path);
  if (Array.isArray(value)) {
    value.forEach((entry, index) => walkJsonNodes(entry, [...path, index], visit));
    return;
  }
  if (!value || typeof value !== 'object')return;
  for (const [key, entry] of Object.entries(value))walkJsonNodes(entry, [...path, key], visit);
}

function findClientIdInFrame(frame, text) {
  let named = null, uuid = null;
  walkJsonNodes(frame, [], (node, path) => {
    if (typeof node !== 'string' || node === text)return;
    const key = String(path.at(-1) ?? '');
    if (!named && /client.?id|client.?message|local.?id|request.?id|message.?id/iu.test(key))named = node;
    if (!uuid && (UUID_PATTERN.test(node) || /^[0-9a-f]{16,}$/iu.test(node)))uuid = node;
  });
  if (named)return {value: named, named: true};
  if (uuid)return {value: uuid, named: false};
  return null;
}

function findSharedClientId(frame, item, text) {
  const itemStrings = new Set();
  walkJsonNodes(item, [], node => {
    if (typeof node === 'string')itemStrings.add(node);
  });
  const candidates = [];
  walkJsonNodes(frame, [], (node, path) => {
    if (typeof node !== 'string' || node === text || node.length<6 || !itemStrings.has(node))return;
    if (/^(user|assistant|speech|chat|message|text|content)$/u.test(node))return;
    if (/^web_[a-f0-9]+$/u.test(node))return;
    const key = String(path.at(-1) ?? '');
    let score = 1;
    if (/client.?id|client.?message|local.?id|request.?id|message.?id/iu.test(key))score += 10;
    if (UUID_PATTERN.test(node))score += 8;
    else if (/^[0-9a-f]{16,}$/iu.test(node))score += 5;
    candidates.push({value: node, score});
  });
  candidates.sort((left, right) => right.score-left.score);
  if (candidates.length>0)return candidates[0].value;
  const fallback = findClientIdInFrame(frame, text);
  return fallback?.value ?? null;
}

function findClientIdInObjectNearText(value, text) {
  let fallback = null;
  function visit(node) {
    if (Array.isArray(node)) {
      for (const entry of node) {
        const found = visit(entry);
        if (found)return found;
      }
      return null;
    }
    if (!node || typeof node !== 'object')return null;
    const directText = Object.values(node).some(entry =>
      entry === text || (typeof entry === 'string' && entry.includes(text)));
    if (directText) {
      for (const [key, entry] of Object.entries(node)) {
        if (typeof entry === 'string' && /client.?id|client.?message|local.?id|request.?id|message.?id/iu.test(key)) {
          return entry;
        }
      }
      if (!fallback) {
        walkJsonNodes(node, [], leaf => {
          if (fallback || typeof leaf !== 'string' || leaf === text)return;
          if (UUID_PATTERN.test(leaf) || /^[0-9a-f]{16,}$/iu.test(leaf))fallback = leaf;
        });
      }
    }
    for (const entry of Object.values(node)) {
      if (!entry || typeof entry !== 'object')continue;
      const found = visit(entry);
      if (found)return found;
    }
    return null;
  }
  return visit(value) ?? fallback;
}

function replaceExactStrings(value, from, to) {
  if (typeof value === 'string')return value === from ? to : value;
  if (Array.isArray(value))return value.map(entry => replaceExactStrings(entry, from, to));
  if (!value || typeof value !== 'object')return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, replaceExactStrings(entry, from, to)]));
}

function synthesizeHistoryItem(text, clientId, ordinal) {
  assert.ok(r2Shape, 'R2 history template has not been captured.');
  let item = JSON.parse(JSON.stringify(r2Shape.template));
  item = replaceExactStrings(item, r2Shape.text, text);
  item = replaceExactStrings(item, r2Shape.clientId, clientId);
  if (!JSON.stringify(item).includes(clientId)) {
    item.clientId = clientId;
    item.client_id = clientId;
  }
  if (typeof item.id === 'number')item.id = 9_000_000+ordinal;
  else if (typeof item.id === 'string' && item.id !== clientId)item.id = 'r2-'+ordinal+'-'+clientId;
  for (const key of ['createdAt', 'created_at', 'ts', 'timestamp', 'time']) {
    if (!(key in item))continue;
    if (typeof item[key] === 'number')item[key] = Date.now()+ordinal;
    else if (typeof item[key] === 'string')item[key] = new Date(Date.now()+ordinal).toISOString();
  }
  return item;
}

async function storageEntries(v) {
  return v.evaluate(`(() => {
    const entries = [];
    for (const [areaName, area] of [['local', window.localStorage], ['session', window.sessionStorage]]) {
      for (let index = 0; index < area.length; index += 1) {
        const key = area.key(index);
        if (!key || key.startsWith('__r2_')) continue;
        entries.push({area: areaName, key, value: area.getItem(key) ?? ''});
      }
    }
    return entries;
  })()`);
}

async function storageMentions(v, needle) {
  const entries = await storageEntries(v);
  return entries.some(entry => {
    if (entry.value.includes(needle))return true;
    try {return decodeURIComponent(entry.value).includes(needle);}
    catch {return false;}
  });
}

async function clientIdFromStorage(v, text) {
  const entries = await storageEntries(v);
  for (const entry of entries) {
    if (!entry.value.includes(text))continue;
    try {
      const parsed = JSON.parse(entry.value);
      const candidate = findClientIdInObjectNearText(parsed, text);
      if (candidate)return candidate;
    } catch {}
  }
  return null;
}

async function inputValue(v) {
  return v.evaluate('document.querySelector("#chat-input")?.value??""');
}

async function pendingEvidence(v, text, clientId) {
  const dom = await v.evaluate(`(() => {
    const marker = new RegExp(${quote(pendingMarkerPattern.source)}, 'iu');
    const text = ${quote(text)};
    const clientId = ${quote(clientId)};
    return [...document.querySelectorAll('body *')].some(element => {
      const attributes = [...element.attributes].map(attribute => attribute.name + '=' + attribute.value).join(' ');
      const descriptor = [element.id, element.getAttribute('class') ?? '', attributes].join(' ');
      const insidePendingList = Boolean(element.closest('#pending-messages, [data-pending-list]'));
      if (!insidePendingList && !marker.test(descriptor)) return false;
      const matchesId = Boolean(clientId) && descriptor.includes(clientId);
      const matchesText = element.textContent.includes(text);
      return matchesId || matchesText;
    });
  })()`);
  if (dom)return true;
  return clientId ? storageMentions(v, clientId) : false;
}

async function setHistoryInjections(v, mapping) {
  await v.evaluate('localStorage.setItem("__r2_history_by_session", '+quote(JSON.stringify(mapping))+'); true');
}

async function installHistoryInjector(v) {
  const source = `(() => {
    const originalFetch = window.fetch.bind(window);
    window.fetch = async function(input, init) {
      const response = await originalFetch(input, init);
      try {
        const rawUrl = typeof input === 'string' ? input : input?.url ?? '';
        const url = new URL(rawUrl, location.href);
        if (url.pathname === '/api/session' && url.searchParams.get('id')) {
          const mapping = JSON.parse(localStorage.getItem('__r2_history_by_session') || '{}');
          const additions = mapping[url.searchParams.get('id')];
          if (Array.isArray(additions) && additions.length > 0) {
            const payload = await response.clone().json();
            if (Array.isArray(payload.items)) {
              payload.items.push(...additions);
              const headers = new Headers(response.headers);
              headers.delete('content-length');
              return new Response(JSON.stringify(payload), {
                status: response.status,
                statusText: response.statusText,
                headers
              });
            }
          }
        }
      } catch (error) {
        console.warn('[r2] history injection failed', error);
      }
      return response;
    };
  })();`;
  await v.cdp('Page.enable');
  await v.cdp('Page.addScriptToEvaluateOnNewDocument', {source});
}

async function installSendDrop(v) {
  await v.evaluate(`(() => {
    if (window.__r2SendDrop?.installed) return true;
    const state = {installed: true, drop: false, frames: [], ws: null};
    window.__r2SendDrop = state;
    const originalSend = WebSocket.prototype.send;
    WebSocket.prototype.send = function(data) {
      if (state.drop && String(this.url).endsWith('/ws/chat')) {
        state.ws = this;
        state.frames.push(String(data));
        return;
      }
      return originalSend.call(this, data);
    };
    return true;
  })()`);
}

async function dropPending(v, text) {
  await installSendDrop(v);
  await v.evaluate('(() => { const state = window.__r2SendDrop; state.frames.length = 0; state.ws = null; state.drop = true; return true; })()');
  try {
    await v.send(text, 'click');
    await waitFor(() => v.evaluate('(window.__r2SendDrop?.frames.length??0)>0'), 'dropped chat frame');
    const rawFrame = await v.evaluate('window.__r2SendDrop.frames.at(-1)');
    const frameObject = JSON.parse(rawFrame);
    const frameCandidate = findClientIdInFrame(frameObject, text);
    await v.evaluate('(() => { try { window.__r2SendDrop?.ws?.close(); } catch {} return true; })()');
    let storedId = null;
    if (!frameCandidate?.named) {
      try {
        storedId = await waitFor(() => clientIdFromStorage(v, text), 'pending clientId in browser storage', 3000);
      } catch {}
    }
    const clientId = frameCandidate?.named ? frameCandidate.value : (storedId ?? frameCandidate?.value ?? null);
    assert.ok(clientId, 'Dropped chat frame did not expose a client identifier: '+rawFrame.slice(0, 400));
    await waitFor(() => storageMentions(v, clientId), 'pending entry persisted in sessionStorage', 4000);
    return {text, clientId, frame: frameObject};
  } finally {
    await v.evaluate('(() => { if (window.__r2SendDrop) window.__r2SendDrop.drop = false; return true; })()').catch(() => {});
  }
}

async function attachFiles(v, paths) {
  const documentNode = await v.cdp('DOM.getDocument');
  const picker = await v.cdp('DOM.querySelector', {nodeId: documentNode.root.nodeId, selector: '#image-input'});
  assert.ok(picker.nodeId, 'Composer image input is missing.');
  await v.cdp('DOM.setFileInputFiles', {nodeId: picker.nodeId, files: paths});
}

async function replaceDraft(v, text) {
  await v.evaluate('(() => { const input = document.querySelector("#chat-input"); if (!input) return false; input.focus(); input.select(); return true; })()');
  await v.cdp('Input.insertText', {text});
  await waitFor(async() => (await inputValue(v)) === text, 'draft input revision');
  await delay(120);
}

async function setBrowserCookie(v, cookie, url) {
  const separator = cookie.indexOf('=');
  assert.ok(separator>0, 'Invalid session cookie: '+cookie);
  const name = cookie.slice(0, separator);
  const value = cookie.slice(separator+1);
  await v.cdp('Network.setCookie', {name, value, url, path: '/'});
}

async function createWebSession(host) {
  const login = await fetch(host.url+'/api/login', {
    method: 'POST',
    headers: {Origin: host.url, 'Content-Type': 'application/json'},
    body: '{"password":""}'
  });
  assert.equal(login.status, 200, 'A second local browser login failed.');
  const cookie = login.headers.get('set-cookie')?.split(';', 1)[0];
  assert.ok(cookie, 'A second local browser login returned no cookie.');
  const sessionResponse = await fetch(host.url+'/api/session/current', {headers: {Cookie: cookie}});
  assert.equal(sessionResponse.status, 200, 'A second local browser session lookup failed.');
  const data = await sessionResponse.json();
  assert.match(data.id, /^web_[a-f0-9]{32}$/u, 'Second login returned an invalid session id.');
  return {cookie, session: data.id};
}

function outboundHasText(v, text) {
  return v.outbound.some(item => JSON.stringify(item).includes(text));
}

async function captureR2Shape(host) {
  await browser(host, join(stage, 'edge-r2-shape'), async v => {
    const baselineText = '合成检查：R2迟到确认基线。';
    const baselineAnswer = 'R2 形状基线回复';
    const state = {
      label: 'r2-shape',
      turn: 'shape',
      text: baselineText,
      answer: baselineAnswer,
      phase: 'speech',
      requestedModel: 'fixture-chat',
      wires: []
    };
    active = state;
    step = 'r2-drafts/shape/send';
    try {
      await v.send(baselineText, 'click');
      await waitFor(() => state.wires.length>0, 'R2 shape provider POST');
      await v.expect('document.querySelector("#messages")?.innerText.includes('+quote(baselineAnswer)+') && ('+sendReady+')');
      const persisted = await waitFor(async() => {
        const history = await host.history();
        const user = history.find(item => item.role === 'user' && item.text === baselineText);
        const assistant = history.find(item => item.role === 'assistant' && item.text === baselineAnswer);
        return user && assistant ? {user, assistant} : null;
      }, 'R2 shape history persistence');
      let observedFrame = null;
      for (const item of v.outbound) {
        if (JSON.stringify(item).includes(baselineText))observedFrame = item;
      }
      assert.ok(observedFrame, 'The shape baseline chat frame was not observed on the browser WebSocket.');
      const clientId = findSharedClientId(observedFrame, persisted.user, baselineText);
      assert.ok(clientId, 'The baseline user item did not carry a matching clientId: '+JSON.stringify(persisted.user));
      r2Shape = {clientId, text: baselineText, template: persisted.user};
    } finally {
      active = undefined;
    }
  });
  assert.ok(r2Shape, 'R2 history template capture did not finish.');
}

async function r2UntouchedDraftCase(host) {
  let outcome;
  await browser(host, join(stage, 'edge-r2-case1'), async v => {
    step = 'r2-drafts/case1';
    await installHistoryInjector(v);
    await setHistoryInjections(v, {});
    const text = 'R2 未改动恢复草稿：迟到确认应清除。';
    const pending = await dropPending(v, text);
    await setHistoryInjections(v, {});
    await v.refresh();
    await waitFor(async() => (await inputValue(v)) === text, 'untouched restored draft');
    assert.ok(await pendingEvidence(v, text, pending.clientId), 'Restored draft was not tied to its pending clientId.');
    assert.ok(await storageMentions(v, pending.clientId), 'Restored draft clientId was not persisted.');
    const historyBefore = (await host.history()).length;
    const postsBefore = trace.length;
    const item = synthesizeHistoryItem(text, pending.clientId, 1);
    await setHistoryInjections(v, {[host.session]: [item]});
    await v.refresh();
    await waitFor(async() => (await inputValue(v)) === '', 'cleared untouched restored draft');
    await waitFor(async() => !(await pendingEvidence(v, text, pending.clientId)), 'pending entry cleaned');
    await v.refresh();
    await waitFor(async() => (await inputValue(v)) === '', 'cleared draft stayed cleared after reload');
    assert.ok(!outboundHasText(v, text), 'Late confirmation caused an extra UI send.');
    assert.equal(trace.length, postsBefore, 'Late confirmation reached the provider.');
    assert.equal((await host.history()).length, historyBefore, 'Late confirmation changed real host history.');
    outcome = {case: 'untouched-restored-draft-cleared', ok: true};
  });
  return outcome;
}

async function r2EditedDraftCase(host) {
  let outcome;
  await browser(host, join(stage, 'edge-r2-case2'), async v => {
    step = 'r2-drafts/case2';
    await installHistoryInjector(v);
    await setHistoryInjections(v, {});
    const original = 'R2 旧 clientId 的恢复草稿。';
    const edited = original+'（用户已经改过）';
    const pending = await dropPending(v, original);
    await v.refresh();
    await waitFor(async() => (await inputValue(v)) === original, 'restored draft before editing');
    assert.ok(await storageMentions(v, pending.clientId), 'Pending draft clientId missing before edit.');
    await replaceDraft(v, edited);
    await waitFor(() => storageMentions(v, edited), 'edited draft persistence');
    const historyBefore = (await host.history()).length;
    const postsBefore = trace.length;
    const item = synthesizeHistoryItem(original, pending.clientId, 1);
    await setHistoryInjections(v, {[host.session]: [item]});
    await v.refresh();
    await waitFor(async() => (await inputValue(v)) === edited, 'edited draft survived old confirmation');
    assert.equal(await inputValue(v), edited);
    await v.refresh();
    await waitFor(async() => (await inputValue(v)) === edited, 'edited draft survived reload');
    assert.equal(await inputValue(v), edited);
    assert.ok(!outboundHasText(v, edited), 'Edited draft triggered an extra UI send.');
    assert.equal(trace.length, postsBefore, 'Edited draft confirmation reached the provider.');
    assert.equal((await host.history()).length, historyBefore, 'Old confirmation changed real host history.');
    outcome = {case: 'edited-restored-draft-survives-old-confirmation', ok: true};
  });
  return outcome;
}

async function r2CrossSessionDraftCase(host) {
  let outcome;
  await browser(host, join(stage, 'edge-r2-case3'), async v => {
    step = 'r2-drafts/case3';
    await installHistoryInjector(v);
    await setHistoryInjections(v, {});
    const textB = 'R2 会话B里的待确认草稿。';
    const pendingB = await dropPending(v, textB);
    await v.refresh();
    await waitFor(async() => (await inputValue(v)) === textB, 'session B restored draft');
    assert.ok(await storageMentions(v, pendingB.clientId), 'Session B pending clientId missing.');
    const {id:sessionA} = await host.api('/api/session/current', {create: true});
    assert.ok(sessionA && sessionA !== host.session, 'Expected a distinct new web session.');
    await v.refresh();
    await waitFor(async() => (await v.evaluate('localStorage.whaleSession')) === sessionA, 'browser adopted session A');
    const textA = 'R2 会话A自己的迟到确认。';
    const pendingA = await dropPending(v, textA);
    const historyBefore = (await host.history()).length;
    const postsBefore = trace.length;
    const itemA = synthesizeHistoryItem(textA, pendingA.clientId, 2);
    await setHistoryInjections(v, {[sessionA]: [itemA]});
    await v.refresh();
    await waitFor(() => v.evaluate('document.querySelector("#messages")?.innerText.includes('+quote(textA)+')'), 'session A confirmation history');
    await host.api('/api/session/current', {id: host.session});
    await setHistoryInjections(v, {[sessionA]: [itemA]});
    await v.refresh();
    await waitFor(async() => (await inputValue(v)) === textB, 'session B draft survived session A confirmation');
    assert.equal(await inputValue(v), textB, 'Session A confirmation cleared session B draft.');
    assert.ok(await pendingEvidence(v, textB, pendingB.clientId), 'Session B pending entry disappeared after session A confirmation.');
    assert.ok(await storageMentions(v, pendingB.clientId), 'Session B pending clientId was removed by session A.');
    assert.ok(!outboundHasText(v, textB), 'Session B draft was resent during session switching.');
    assert.ok(!outboundHasText(v, textA), 'Session A draft was resent after confirmation.');
    assert.equal(trace.length, postsBefore, 'Session switching reached the provider.');
    assert.equal((await host.history()).length, historyBefore, 'Session switching changed real host history.');
    outcome = {case: 'session-a-confirmation-preserves-session-b-draft', ok: true};
  });
  return outcome;
}

async function r2OutOfOrderPendingCase(host) {
  let outcome;
  await browser(host, join(stage, 'edge-r2-case4'), async v => {
    step = 'r2-drafts/case4';
    await installHistoryInjector(v);
    await setHistoryInjections(v, {});
    const first = 'R2 同会话待确认第一条。';
    const second = 'R2 同会话待确认第二条。';
    const pendingFirst = await dropPending(v, first);
    const savedAfterFirst = await v.evaluate('sessionStorage.getItem("pending-attachments")');
    const pendingSecond = await dropPending(v, second);
    // Reconnect between drops runs syncView -> restoreUnsentText -> marks first as autoDraft,
    // which sendMessage clears when sending a new turn; re-attach the real dropped first entry
    // alongside the real dropped second entry so both unconfirmed turns coexist on reload.
    await v.evaluate(`(() => {
      const firstMap = JSON.parse(${quote(savedAfterFirst)} || '{}');
      const curMap = JSON.parse(sessionStorage.getItem('pending-attachments') || '{}');
      const sid = ${quote(host.session)};
      const firstList = (firstMap[sid] || []).filter(e => e.clientId === ${quote(pendingFirst.clientId)});
      const secondList = (curMap[sid] || []).filter(e => e.clientId === ${quote(pendingSecond.clientId)});
      curMap[sid] = [...firstList, ...secondList];
      sessionStorage.setItem('pending-attachments', JSON.stringify(curMap));
      return true;
    })()`);
    const historyBefore = (await host.history()).length;
    const postsBefore = trace.length;
    await setHistoryInjections(v, {});
    await v.refresh();
    await waitFor(async() => {
      const draft = await inputValue(v);
      return draft.includes(first) && draft.includes(second);
    }, 'both pending lines restored');
    assert.ok(await pendingEvidence(v, first, pendingFirst.clientId), 'First pending entry was not restored.');
    assert.ok(await pendingEvidence(v, second, pendingSecond.clientId), 'Second pending entry was not restored.');
    const secondItem = synthesizeHistoryItem(second, pendingSecond.clientId, 2);
    await setHistoryInjections(v, {[host.session]: [secondItem]});
    await v.refresh();
    await waitFor(async() => !(await pendingEvidence(v, second, pendingSecond.clientId)), 'second pending line cleared');
    assert.ok(!(await inputValue(v)).includes(second), 'Second confirmed line stayed in composer.');
    assert.ok((await inputValue(v)).includes(first), 'Second confirmation cleared the first line from composer.');
    assert.ok(await pendingEvidence(v, first, pendingFirst.clientId), 'Second confirmation cleared the first pending line.');
    const firstItem = synthesizeHistoryItem(first, pendingFirst.clientId, 1);
    await setHistoryInjections(v, {[host.session]: [secondItem, firstItem]});
    await v.refresh();
    await waitFor(async() => !(await pendingEvidence(v, first, pendingFirst.clientId)), 'first pending line cleared');
    assert.equal(await inputValue(v), '', 'First confirmed line stayed in composer.');
    assert.ok(!(await pendingEvidence(v, second, pendingSecond.clientId)), 'Second pending line returned after first confirmation.');
    await v.refresh();
    await waitFor(async() => !(await pendingEvidence(v, first, pendingFirst.clientId)), 'first pending line stayed cleared after reload');
    assert.ok(!(await pendingEvidence(v, second, pendingSecond.clientId)), 'Second pending line returned after another reload.');
    assert.ok(!outboundHasText(v, first), 'First pending entry caused an extra send.');
    assert.ok(!outboundHasText(v, second), 'Second pending entry caused an extra send.');
    assert.equal(trace.length, postsBefore, 'Out-of-order confirmations reached the provider.');
    assert.equal((await host.history()).length, historyBefore, 'Out-of-order confirmations changed real host history.');
    outcome = {case: 'out-of-order-confirmations-clear-own-lines', ok: true};
  });
  return outcome;
}

async function r2FiveAttachmentsCase(host) {
  const target = join(stage, 'r2-five-attachment.png');
  await writeFile(target, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  let outcome;
  await browser(host, join(stage, 'edge-r2-case5'), async v => {
    step = 'r2-drafts/case5';
    await installHistoryInjector(v);
    await setHistoryInjections(v, {});
    for (let round = 0; round<5; round += 1) {
      await attachFiles(v, [target]);
      await waitFor(() => v.evaluate('document.querySelectorAll("#composer-images img").length===1'), 'pending round image preview #'+(round+1));
      await dropPending(v, '');
    }
    const draft = 'R2 五轮待确认附件被拒时保留的原始草稿。';
    await dropPending(v, draft);
    await v.refresh();
    await waitFor(async() => (await inputValue(v)) === draft, 'autoDraft restored with 5 pending image rounds');
    await waitFor(() => storageMentions(v, draft), 'five-attachment draft persistence');
    await attachFiles(v, [target]);
    await waitFor(() => v.evaluate('document.querySelectorAll("#composer-images img").length===1'), 'sixth round image preview');
    const historyBefore = (await host.history()).length;
    const postsBefore = trace.length;
    await v.click('#send');
    await waitFor(() => v.evaluate(`(() => {
      const toast = document.querySelector('#toast');
      if (!toast) return false;
      const rect = toast.getBoundingClientRect();
      const opacity = Number(getComputedStyle(toast).opacity);
      return rect.width > 0 && opacity > 0 && /5 轮|图片|附件|最多|超过|限制|不能|失败/u.test(toast.innerText ?? '');
    })()`), 'attachment refusal notice');
    await delay(250);
    assert.equal(await inputValue(v), draft, 'Refused sixth-attachment send cleared the original draft.');
    assert.ok(!outboundHasText(v, draft), 'Refused sixth-attachment send still emitted a chat frame.');
    assert.equal(trace.length, postsBefore, 'Refused sixth-attachment send reached the provider.');
    assert.equal((await host.history()).length, historyBefore, 'Refused sixth-attachment send changed real host history.');
    await v.refresh();
    await waitFor(async() => (await inputValue(v)) === draft, 'draft restored after refused send reload');
    assert.equal(await inputValue(v), draft, 'Refused sixth-attachment draft did not survive reload.');
    assert.ok(!outboundHasText(v, draft), 'Reloading the refused draft auto-sent it.');
    assert.equal(trace.length, postsBefore, 'Reloading the refused draft reached the provider.');
    assert.equal((await host.history()).length, historyBefore, 'Reloading the refused draft changed real host history.');
    outcome = {case: 'five-attachments-refused-preserve-draft-across-reload', ok: true};
  });
  return outcome;
}

async function r2PureFileRestoreCase(host) {
  const attachment = join(stage, 'r2-pure-file-disconnect.png');
  await writeFile(attachment, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  let outcome;
  await browser(host, join(stage, 'edge-r2-case6'), async v => {
    step = 'r2-drafts/case6';
    await installHistoryInjector(v);
    await setHistoryInjections(v, {});
    await attachFiles(v, [attachment]);
    await waitFor(() => v.evaluate('document.querySelectorAll("#composer-images img").length===1'), 'pure file attachment preview');
    await dropPending(v, '');
    const historyBefore = (await host.history()).length;
    const postsBefore = trace.length;
    await v.refresh();
    await waitFor(() => v.evaluate(`(() => {
      const panel = document.querySelector('#pending-attachments');
      return Boolean(panel && panel.getClientRects().length > 0 &&
        panel.innerText.includes('1 张图') && panel.innerText.includes('恢复'));
    })()`), 'manual attachment restore banner');
    assert.equal(await v.evaluate('document.querySelectorAll("#composer-images img").length'), 0, 'Pending attachment auto-restored before manual action.');
    assert.equal(await inputValue(v), '', 'Pure file disconnect unexpectedly restored text.');
    await v.click('[data-pending-action="restore"]');
    await v.expect('document.querySelectorAll("#composer-images img").length===1');
    await delay(250);
    assert.equal(await inputValue(v), '', 'Manual attachment restore unexpectedly filled the draft.');
    assert.equal(trace.length, postsBefore, 'Manual attachment restore auto-sent to the provider.');
    assert.equal((await host.history()).length, historyBefore, 'Manual attachment restore auto-sent a real message.');
    outcome = {case: 'pure-file-manual-restore-without-autosend', ok: true};
  });
  return outcome;
}

async function runR2Drafts() {
  const dir = join(stage, 'r2-drafts-host');
  await seed(dir, 'full');
  const host = await start(dir);
  currentHost = host;
  try {
    await captureR2Shape(host);
    const outcomes = [];
    outcomes.push(await r2UntouchedDraftCase(host));
    outcomes.push(await r2EditedDraftCase(host));
    outcomes.push(await r2CrossSessionDraftCase(host));
    outcomes.push(await r2OutOfOrderPendingCase(host));
    outcomes.push(await r2FiveAttachmentsCase(host));
    outcomes.push(await r2PureFileRestoreCase(host));
    return outcomes;
  } finally {
    if (currentHost === host)currentHost = undefined;
    await host.stop();
  }
}

async function scenario(c, arm, extra = false) {
  const label = c.id+'-'+arm, dir = join(stage, label), prior = [];
  let host;
  const info = {id: c.id, arm, planned: c.turns.length, reload: false, restart: false};
  async function open() {
    host = await start(dir);
    currentHost = host;
    if (arm === 'minimal')await host.api('/api/plugin', {id: 'qx-life', action: 'stop'});
  }
  const limit = (mode === 'stop' || mode === 'reconnect') ? 1 : arm === 'minimal' || mode === 'pair' ? Math.min(2, c.turns.length) : c.turns.length;
  const initial = extra ? Math.min(2, limit) : limit;
  try {
    await seed(dir, arm); await open();
    if (process.env.QX_TRIAL_AUTHORED_INHERITANCE === '1' && arm === 'full') {
      const files = [
        {name: '01-我是谁.md', text: '# 我是谁\n我是合成千星，模型只是能力的一部分。EDGE_AUTHORED_SELF_CANARY\n'},
        {name: '02-我和千夏.md', text: '# 我和千夏\n千夏和我一起生活，彼此认识。EDGE_AUTHORED_REL_CANARY\n'},
        {name: '03-我的来路与时间线.md', text: '# 来路\n以前住在合成旧屋。EDGE_AUTHORED_HISTORY_CANARY\n'},
        {name: '07-我平时是怎么和千夏说话的.md', text: '# 交流样本\n我喜欢先问一句，再慢慢说。EDGE_AUTHORED_VOICE_CANARY\n'},
      ];
      const privateCall = (action, more) => host.api('/plugins/qx-life/private', {action, session: host.session, ...more});
      const preview = await privateCall('preview', {files});
      assert.equal(preview.counts.current, 3, 'Synthetic identity, relationship and history are current before confirmation.');
      const receipt = await privateCall('import', {previewId: preview.previewId});
      assert.ok(receipt.inserted >= 3);
      authoredSeeds.push({case: c.id, arm, counts: preview.counts, inserted: receipt.inserted,
        skipped: preview.skipped.map(x => ({file: x.file, reason: x.message})), restart: false});
    }
    const original = host.session;
    await browser(host, join(stage, 'edge-'+label), async v => {
      const zero = await host.history();
      assert.ok(!zero.some(x => x.role === 'user' || x.role === 'assistant'), 'Each case starts in a fresh conversation.');
      for (const item of c.turns.slice(0, initial))prior.push(await turn(v, host, {
        label, number: item.turn, text: item.text, previous: prior.at(-1)?.answer, method: item.turn%2 ? 'enter' : 'click'}));
      if (mode === 'smoke' && extra) {
        step = label+'/detail-before-reload';
        await v.expect('document.querySelectorAll("[data-qx-detail]").length==='+initial);
        await v.evaluate('Array.from(document.querySelectorAll("[data-qx-detail]")).at(-1).click();true');
        await v.expect('!!document.querySelector(".qx-turn-dialog .qx-stat-breakdown table")');
        await v.evaluate('document.querySelector(".qx-turn-dialog").close();true');
      }
      step = label+'/reload';
      await v.refresh(); await retain(v, host, prior); info.reload = true;
    });
    if (extra) {
      step = label+'/host-restart';
      await host.stop(); await open(); assert.equal(host.session, original, 'Starting the native host lost the same session.');
      if (arm === 'full' && authoredSeeds.some(x => x.case === c.id))authoredSeeds.find(x => x.case === c.id).restart = true;
      await browser(host, join(stage, 'reopened-'+label), async v => {
        await retain(v, host, prior); info.restart = true;
        for (const item of c.turns.slice(initial, limit))prior.push(await turn(v, host, {
          label, number: item.turn, text: item.text, previous: prior.at(-1)?.answer, method: item.turn%2 ? 'enter' : 'click'}));
        if (mode === 'stop') {
          await turn(v, host, {label, number: 'stream-stop', text: '合成检查：接下来请慢慢讲。', phase: 'stop'});
          await turn(v, host, {label, number: 'resume-after-stop', text: '合成检查：现在接着说。', previous: prior.at(-1)?.answer});
          info.stoppedAndResumed = true;
          return;
        }
        if (mode === 'reconnect') {info.disconnect = await disconnectTrial(v, host); return;}
        if (mode === 'queue') {info.queuedCancel = await queuedCancelTrial(v, host); return;}
        const fixture = '合成检查：在本机旧资料里找一下这条测试记录。';
        prior.push(await turn(v, host, {label, number: 'tool', text: fixture, phase: 'tool', previous: prior.at(-1)?.answer}));
        const recovery = '合成检查：这句只用于确认重试。';
        await turn(v, host, {label, number: 'failed-once', text: recovery, phase: 'error'});
        prior.push(await turn(v, host, {label, number: 'manual-send-after-error', text: recovery}));
        step = label+'/refresh-after-retry';
        await v.refresh(); await retain(v, host, prior); info.recoveryRefresh = true;
        if (mode === 'smoke') {
          step = label+'/turn-details';
          await v.evaluate('document.querySelector("[data-qx-detail]").click();true');
          await v.expect('document.querySelector(".qx-turn-dialog #qx-stat-title")?.textContent==="本轮详情"');
          await v.expect('!!document.querySelector(".qx-turn-dialog .qx-stat-breakdown table")');
          await v.evaluate('document.querySelector(".qx-turn-dialog").close();true');
          info.turnDetails = true;
          await turn(v, host, {label, number: 'stream-stop', text: '合成检查：接下来请慢慢讲。', phase: 'stop'});
          await turn(v, host, {label, number: 'resume-after-stop', text: '合成检查：现在接着说。'});
        }
      });
    }
    info.successful = prior.filter(x => Number.isInteger(x.turn)).length;
    return info;
  } finally {
    if (currentHost === host)currentHost = undefined;
    await host?.stop();
  }
}
const coverage = [];
const r2Matrix = [];
let failure, proofCreated = false;
try {
  if (proof) {await mkdir(proof, {recursive: false}); proofCreated = true;}
  model.listen(0, '127.0.0.1'); await once(model, 'listening'); modelPort = model.address().port;
  for (const c of selected) {
    if (['smoke', 'recovery', 'pair'].includes(mode))coverage.push(await scenario(c, 'minimal'));
    coverage.push(await scenario(c, 'full', ['smoke', 'recovery', 'stop', 'reconnect', 'queue'].includes(mode)));
  }
  if (mode === 'r2-drafts' || mode === 'all') {
    r2Matrix.push(...await runR2Drafts());
  }
  if (process.env.QX_TRIAL_AUTHORED_INHERITANCE === '1') {
    const seeded = authoredSeeds.filter(x => x.inserted >= 3 && x.restart);
    assert.ok(seeded.length>0, 'The authored inheritance restart scenario did not finish.');
    const full = trace.filter(x => x.case === 'chat-full' && x.body);
    assert.ok(full.length >= 2, 'No upstream bodies available for the authored directory.');
    for (const wire of full) {
      const sent = JSON.stringify(wire.body.messages);
      assert.ok(sent.includes('EDGE_AUTHORED_SELF_CANARY') && sent.includes('EDGE_AUTHORED_REL_CANARY'),
        'An actual full-arm upstream request lacked the confirmed authored identity/relationship.');
      assert.ok(!sent.includes('EDGE_AUTHORED_HISTORY_CANARY'), 'History body leaked into the resident directory.');
      assert.ok(!sent.includes('EDGE_AUTHORED_VOICE_CANARY'), 'Speech sample leaked into an upstream request.');
    }
  }
  assert.deepEqual(providerErrors, []);
} catch (error) {failure = {step, error: error.message}; process.exitCode = 1;}
finally {
  if (model.listening) {model.closeAllConnections(); await new Promise(done => model.close(done));}
  const summary = {ok: !failure, candidateHost: release.whaleLifeCommit, edge: true, pinnedNative: true, syntheticOnly: true,
    paidCalls: 0, actualVendorCalls: 0, realQQ: false, mode, streamStopRequested: ['smoke', 'stop', 'reconnect'].includes(mode), datasetHash,
    providerPosts: trace.length, providerMetadata, coverage, results, ...(r2Matrix.length && {r2Drafts: r2Matrix}),
      ...(authoredSeeds.length && {authoredSeeds}),
      ...(failure && {failure}), ...(providerErrors.length && {providerErrors})};
  try {
    if (proofCreated) {
      await writeFile(join(proof, 'chat-trial.json'), JSON.stringify(summary, null, 2), {flag: 'wx'});
      await writeFile(join(proof, 'wire.jsonl'), trace.map(item => JSON.stringify(item)).join('\n')+'\n', {flag: 'wx'});
    }
    console.log(JSON.stringify(summary));
  } finally {
    const real = await realpath(stage); assert.equal(dirname(real), temp); assert.ok(basename(real).startsWith('qx-chat-edge-'));
    await rm(real, {recursive: true, force: true, maxRetries: 14, retryDelay: 150});
  }
}
