// Windows Edge + pinned WhaleLife + real Tools runtime. All model, tool
// data and the filesystem release gate below are local synthetic fixtures.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {withNativeEdge} from './starmap-edge.mjs';

const [upstream, edge, baseline] = process.argv.slice(2), proof = process.env.QX_TOOL_PROOF_DIR;
assert.ok([upstream, edge].every(x => isAbsolute(x ?? '')) && (!baseline || isAbsolute(baseline)) && (!proof || isAbsolute(proof)));
const project = baseline ?? fileURLToPath(new URL('..', import.meta.url));
const temp = await realpath(tmpdir()), stage = await mkdtemp(join(temp, 'qx-tool-edge-'));
const host = join(stage, 'host-data'), base = join(host, 'host'), permit = join(stage, 'allow-fixture');
const configDir = join(base, 'config'), personaDir = join(base, 'memory', 'personas'), plugin = join(base, 'plugins', 'tool-activity-fixture');
const stopId = 'tool-activity-cancel-fixture', stopPlugin = join(base, 'plugins', stopId);
const secretArg = 'SYNTHETIC_TOOL_ARG_N647', secretResult = 'SYNTHETIC_TOOL_RESULT_H164', secretError = 'SYNTHETIC_TOOL_ERROR_P681';
const fakeTool = 'unknown_name_B6H5', good = 'fixture_read_delayed', bad = 'fixture_unavailable', stoppable = 'fixture_delayed_cancel';
const sendTool = '检查工具可见性', nativeRead = '检查本机图书馆旧记录', plain = '普通问候不调用工具', answer = '验收答复仅显示工具状态';
const stopTool = '测试实际停用工具', dropTool = '测试工具过程中断开连接';
const outgoing = [], messages = [];
let child, exited, url, cookie, silent, step = 'fixture-setup';
const using = (p, ms) => Promise.race([p, delay(ms, undefined, {ref: false}).then(() => {throw Error('Timed out: '+step);})]);
const model = createServer(async(req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions')return res.writeHead(404).end();
  try {
    let raw = ''; for await(const chunk of req)raw += chunk;
    const body = JSON.parse(raw); messages.push(body.messages);
    const last = body.messages.at(-1);
    function sse(delta, finish_reason) {
      return 'data: '+JSON.stringify({choices: [{index: 0, delta, finish_reason}]})+'\n\n';
    }
    const text = last.role === 'user' ? String(last.content) : '';
    let names = [];
    if (text.includes(sendTool)) names = [good, good, bad, fakeTool];
    else if (text.includes(nativeRead)) names = ['qx_read_local_memory'];
    else if (text.includes(stopTool) || text.includes(dropTool)) names = [stoppable];
    if (names.length) {
      assert.ok(names.every(name => name === fakeTool || body.tools.some(x => x.function.name === name)));
      // The pinned host unloads a plugin whose callback throws. Exercise same-name
      // dedup before that actual failure, and never advertise an unregistered name.
      const calls = names.map((name, index) => ({index, id: 'synthetic_fixture_'+index, type: 'function',
        function: {name, arguments: JSON.stringify(name === 'qx_read_local_memory' ? {query: '合成海岛图书馆'} : {question: secretArg})}}));
      return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(sse({tool_calls: calls}, null)+sse({}, 'tool_calls')+'data: [DONE]\n\n');
    }
    return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(sse({content: answer}, null)+sse({}, 'stop')+'data: [DONE]\n\n');
  } catch (error) {res.writeHead(500).end(error.message);}
});
async function until(pred) {for (let i = 0; i<90; i++) {if (await pred())return; await delay(100);}throw Error('Timed out: '+step);}
async function stop() {
  if (!child || child.exitCode !== null)return;
  child.stdin.end('stop\n');
  try {assert.equal((await using(exited, 18000))[0], 0);}
  finally {if (child.exitCode === null) {child.kill(); await using(exited, 2500).catch(() => {});}}
}
try {
  if (proof)await mkdir(proof, {recursive: true});
  await Promise.all([configDir, personaDir, plugin, stopPlugin].map(dir => mkdir(dir, {recursive: true})));
  await writeFile(join(host, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
  model.listen(0, '127.0.0.1'); await once(model, 'listening');
  const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
  const config = {...stock,
    web: {...stock.web, host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
    diagnostics: {enabled: false}, memory: {...stock.memory, root: 'memory', history_scope: 'session', diary_enabled: false},
    providers: [{id: 'fixture', name: '桌面本机合成验收', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+model.address().port+'/v1', api_key: 'fixture'}],
    models: [{id: 'chat', name: '合成验证', type: 'chat', model: 'fixture', provider: 'fixture', enabled: true, context_window: 32768}],
    model_bindings: {chat: 'chat'}, personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model: 'chat', permission: 'ask'}},
    channels: {...stock.channels, web: {persona: 'qx', permission: 'ask'}}};
  await writeFile(join(configDir, 'config.json'), JSON.stringify(config));
  await writeFile(join(personaDir, 'qx.md'), '# 千星\n此数据目录仅含隔离合成验收资料。\n');
  await writeFile(join(plugin, 'plugin.yaml'), 'id: tool-activity-fixture\nname: 合成工具状态测试\nversion: 1.0.0\ndescription: 仅本机用户路径状态测试\napiVersion: "1"\n');
  const reg = 'ctx.tools.register({ name: ';
  await writeFile(join(plugin, 'index.ts'), [
    'import {readFile,writeFile} from "node:fs/promises";',
    'import {setTimeout as delay} from "node:timers/promises";',
    'export function apply(ctx) {',
    reg+JSON.stringify(good)+', description: "仅本机合成工具", schema: {question:{type:"string"}}, danger: "safe", async run() {',
    'await writeFile('+JSON.stringify(permit+'.running')+',"running");',
    'for (let i=0;i<220;i++) { if (await readFile('+JSON.stringify(permit)+',"utf8").catch(()=>null)) return '+JSON.stringify(secretResult)+'; await delay(100); }',
    'throw Error("local test gate was never opened"); }});',
    reg+JSON.stringify(bad)+', description:"合成失败工具",schema:{question:{type:"string"}},danger:"safe",run(){throw Error('+JSON.stringify(secretError)+');}});',
    '}',
  ].join('\n'));
  await writeFile(join(stopPlugin, 'plugin.yaml'), 'id: '+stopId+'\nname: 合成中断测试\nversion: 1.0.0\ndescription: 全本机隔离验收\napiVersion: "1"\n');
  await writeFile(join(stopPlugin, 'index.ts'), [
    'import {setTimeout as delay} from "node:timers/promises";',
    'export function apply(ctx) { ctx.tools.register({',
    'name: '+JSON.stringify(stoppable)+', description: "本机隔离中断验证", schema: {question:{type:"string"}}, danger:"safe",',
    'async run(args,session) { await delay(60000, undefined, {signal:session.signal}); return "unexpected long fixture completion"; }',
    '}); }',
  ].join('\n'));
  const system = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/iu.test(k)));
  child = spawn(process.execPath, [join(project, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', host],
    {windowsHide: true, env: {...system, HOME: stage, USERPROFILE: stage, TEMP: stage, TMP: stage, TMPDIR: stage}, stdio: ['pipe', 'pipe', 'inherit']});
  child.stdin.on('error', () => {}); exited = once(child, 'exit'); void exited.catch(() => {});
  step = 'host-start';
  ({url} = await using(new Promise((resolve, reject) => {
    let out = ''; child.stdout.setEncoding('utf8').on('data', chunk => {
      out += chunk;
      const ready = out.split('\n').find(line => line.startsWith('QX-NATIVE-READY '));
      if (ready)resolve(JSON.parse(ready.slice(16)));
    });
    exited.then(() => reject(Error('Native host stopped before ready')), reject);
  }), 30000));
  const login = await fetch(url+'/api/login', {method: 'POST', headers: {Origin: url, 'Content-Type': 'application/json'}, body: '{"password":""}'});
  assert.equal(login.status, 200); cookie = login.headers.get('set-cookie').split(';', 1)[0];
  const api = async(path, input) => {
    const r = await fetch(url+path, {headers: {Cookie: cookie, ...(input && {Origin: url, 'Content-Type': 'application/json'})},
      ...(input && {method: 'POST', body: JSON.stringify(input)})});
    assert.equal(r.status, 200, path); return r.json();
  };
  const original = (await api('/api/session/current')).id;
  const {WebSocket} = createRequire(join(upstream, 'package.json'))('ws');
  silent = new WebSocket(url.replace('http:', 'ws:')+'/ws/chat', {headers: {Cookie: cookie, Origin: url}});
  const unsolicited = []; silent.on('message', data => unsolicited.push(JSON.parse(String(data))));
  await once(silent, 'open');
  await withNativeEdge({edge, profile: join(stage, 'edge'), url, cookie, WebSocket, webGL: false}, async({cdp, evaluate, expect, ws}) => {
    ws.on('message', raw => {
      const event = JSON.parse(String(raw));
      if (event.method !== 'Network.webSocketFrameReceived' || event.params.response.opcode !== 1)return;
      const parsed = JSON.parse(event.params.response.payloadData);
      if (parsed.type === 'qx-tool-activity')outgoing.push(parsed);
    });
    const resize = (width, height) => cdp('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
    const bar = 'document.querySelector("#qx-tool-activity")';
    const when = (phase) => bar+'?.querySelector("[data-phase='+phase+']")';
    const sending = 'document.querySelector("#chat-form")?.onsubmit && !document.querySelector("#send")?.disabled && document.querySelector("#send")?.textContent.includes("发送")';
    const send = async message => {
      await expect(sending);
      await evaluate('document.querySelector("#chat-input").value='+JSON.stringify(message)+
        ';document.querySelector("#chat-input").dispatchEvent(new Event("input",{bubbles:true}));document.querySelector("#chat-form").requestSubmit();true');
    };
    const done = () => expect('document.querySelector("#messages")?.textContent.includes('+JSON.stringify(answer)+') && '+sending);
    const shot = async name => {
      if (!proof)return;
      const {data} = await cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false});
      await writeFile(join(proof, name+'.png'), Buffer.from(data, 'base64'));
    };
    const fit = () => evaluate('(function(){const doc=document.scrollingElement;'+
      'const visible=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1&&e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};'+
      'return doc.scrollWidth===doc.clientWidth&&doc.scrollHeight===doc.clientHeight&&["#chat-input","#send","[data-qx-doc-pick]",".composer .attach"].every(s=>visible(document.querySelector(s)));})()');
    await cdp('Network.setBlockedURLs', {urls: ['https://*']});
    await cdp('Page.navigate', {url: url+'/#chat'}); await expect(sending);
    // Capture the real browser socket when the unmodified application sends on it.
    await evaluate('(()=>{const originalSend=WebSocket.prototype.send;WebSocket.prototype.send=function(value){'+
      'if(new URL(this.url).pathname==="/ws/chat")globalThis.qxTestSocket=this;return originalSend.call(this,value);};return true;})()');
    assert.equal(await evaluate('!!'+bar), false);
    step = 'actual-running';
    await resize(640, 520); await send(sendTool);
    await until(() => readFile(permit+'.running', 'utf8').then(Boolean, () => false));
    if (baseline) {
      assert.equal(await evaluate('!!'+bar), false);
      assert.equal(outgoing.length, 0);
      await writeFile(permit, 'ok'); await done();
      assert.ok(messages.at(-1).some(x => x.role === 'tool' && x.content.includes(secretResult)));
      console.log(JSON.stringify({baseline: true, fixedNative: true, realEdge: true, toolRan: true, toolStatusMissing: true}));
      return;
    }
    await expect(when('running')+'?.textContent.includes('+JSON.stringify(good)+')');
    assert.deepEqual(outgoing.map(x => [x.name, x.phase, x.sequence]), [[good, 'running', 1]]);
    assert.ok(await fit(), 'composer remains fully usable during the tool at 640×520');
    await shot('tool-status-running-640');
    await resize(320, 600); await expect('innerWidth===320');
    assert.ok(await fit(), 'composer remains usable and document does not horizontally scroll at 320×600');
    await evaluate(bar+'.querySelector("ul").focus();true');
    assert.ok(await evaluate('document.activeElement=== '+bar+'.querySelector("ul")'));
    await shot('tool-status-running-320');
    step = 'actual-outcomes';
    await writeFile(permit, 'ok'); await done(); await expect(when('failed')+'?.textContent.includes('+JSON.stringify(bad)+')');
    assert.deepEqual(outgoing.map(x => [x.name, x.phase, x.sequence]), [
      [good, 'running', 1], [good, 'completed', 1], [good, 'running', 2], [good, 'completed', 2], [bad, 'running', 3], [bad, 'failed', 3]]);
    assert.ok(outgoing.every(x => Object.keys(x).sort().join(',') === 'name,phase,sequence,turn,type'));
    assert.equal(new Set(outgoing.map(x => x.turn)).size, 1);
    const text = await evaluate(bar+'.textContent');
    for (const value of [secretArg, secretResult, secretError, fakeTool, stage])assert.ok(!text.includes(value) && !JSON.stringify(outgoing).includes(value));
    assert.deepEqual(await evaluate('Array.from('+bar+'.querySelectorAll("li"),x=>x.dataset.phase)'), ['failed', 'completed']);
    assert.ok(messages.at(-1).some(x => x.role === 'tool' && x.content.includes(secretResult)));
    assert.ok(messages.at(-1).some(x => x.role === 'tool' && x.content.includes(secretError)));
    assert.equal(unsolicited.length, 0, 'an authenticated, idle second socket was not sent any tool activity');
    assert.ok(await fit());
    await resize(1280, 720); await expect("innerWidth===1280 && Math.abs(parseFloat(getComputedStyle(document.querySelector('.workspace')).marginLeft)-document.querySelector('#sidebar').getBoundingClientRect().width)<0.5");
    assert.ok(await fit()); await shot('tool-status-finished-1280');
    step = 'new-turn-clears';
    await send(plain); await done(); assert.equal(await evaluate('!!'+bar), false);
    assert.equal(outgoing.length, 6);
    step = 'real-qx-private-memory-tool';
    await send(nativeRead); await done();
    await expect(when('completed')+'?.textContent.includes("qx_read_local_memory")');
    assert.deepEqual(outgoing.slice(6).map(x => [x.name, x.phase, x.sequence]), [
      ['qx_read_local_memory', 'running', 1], ['qx_read_local_memory', 'completed', 1]]);
    assert.ok(messages.at(-1).some(row => row.role === 'tool' && JSON.parse(row.content).ok === true));
    assert.equal(unsolicited.length, 0);
    step = 'genuine-tool-cancel';
    await send(stopTool);
    await expect(when('running')+'?.textContent.includes('+JSON.stringify(stoppable)+')');
    await api('/api/plugin', {id: stopId, action: 'stop'}); await done();
    await expect(bar+'?.querySelector("[data-phase=failed],[data-phase=interrupted]")?.textContent.includes('+JSON.stringify(stoppable)+')');
    assert.deepEqual(outgoing.at(-2) && [outgoing.at(-2).name, outgoing.at(-2).phase, outgoing.at(-2).sequence], [stoppable, 'running', 1]);
    assert.equal(outgoing.at(-1).name, stoppable); assert.equal(outgoing.at(-1).sequence, 1);
    assert.match(outgoing.at(-1).phase, /^(?:failed|interrupted)$/u);
    assert.ok(messages.at(-1).some(row => row.role === 'tool' && JSON.parse(row.content).ok === false));
    step = 'actual-disconnect-does-not-invent-result';
    await api('/api/plugin', {id: stopId, action: 'start'});
    await send(dropTool);
    await expect(when('running')+'?.textContent.includes('+JSON.stringify(stoppable)+')');
    const framesBeforeClose = outgoing.length;
    await evaluate('globalThis.qxTestSocket.close(1000,"fixture disconnect");true');
    await expect(when('unknown')+'?.textContent.includes("状态未确认")');
    await api('/api/plugin', {id: stopId, action: 'stop'});
    await expect(sending);
    assert.equal(outgoing.length, framesBeforeClose, 'late tool status cannot be delivered to a reconnected client');
    assert.equal(unsolicited.length, 0);
    step = 'new-session-clears';
    const newSession = await api('/api/session/current', {create: true}); assert.notEqual(newSession.id, original);
    await evaluate('window.dispatchEvent(new Event("focus"));true');
    await expect('document.querySelector("#messages .chat-empty") && !'+bar);
    await cdp('Page.reload'); await expect(sending); assert.equal(await evaluate('!!'+bar), false);
    // Archive still contains real rows; the progress view is not another writer.
    const archived = await api('/api/memory/session?id='+original);
    assert.ok(archived.items.some(row => row.type === 'tool' && row.name === good && row.ok === true));
    assert.ok(archived.items.some(row => row.type === 'tool' && row.name === bad && row.ok === false));
  });
  if (!baseline)console.log(JSON.stringify({ok: true, actualWindowsEdge: true, fixedNative: true, toolEvents: outgoing.length,
    ranRealToolProcess: true, realQxMemoryTool: true, running: true, success: true, failure: true, noUnknownToolNames: true, repeatedNameOneChip: true,
    wireHasNoArgumentsResultsOrErrors: true, secondSocketIsolated: true, composerWidths: [320, 640, 1280], keyboardReachable: true, scopeReset: true,
    actualToolStop: true, disconnectUnknown: true, externalProviderCalls: 0}));
} catch (error) {console.error('tool activity Edge stage: '+step); throw error;}
finally {
  await writeFile(permit, 'cleanup').catch(() => {});
  silent?.terminate();
  try {await stop();}
  finally {
    await new Promise(resolve => model.close(resolve));
    const real = await realpath(stage); assert.equal(dirname(real), temp); assert.ok(basename(real).startsWith('qx-tool-edge-'));
    await rm(real, {recursive: true, force: true, maxRetries: 14, retryDelay: 150});
  }
}
