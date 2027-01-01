
// Exercise actual pinned WhaleLife -> HTTP request bytes across a changing clock.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const [upstream, programArg, mode] = process.argv.slice(2);
const project = programArg ?? fileURLToPath(new URL('..', import.meta.url));
assert.ok([upstream, project].every(x => isAbsolute(x ?? '')));
assert.ok(mode === undefined || ['--expect-rewrite', '--no-opt'].includes(mode));
const optIn = mode !== '--no-opt';
const expectRewrite = mode !== undefined;
const tmp = await realpath(tmpdir()), stage = await mkdtemp(join(tmp, 'qx-clock-round-'));
const data = join(stage, 'data'), host = join(data, 'host'), config = join(host, 'config');
const entry = join(stage, 'probe.mjs'), shift = join(stage, 'shift');
const posts = [];
let processChild, exited, socket;
const loop = createServer(async(req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions')return res.writeHead(404).end();
  try {
    const parts = [];
    for await(const data of req)parts.push(data);
    const body = JSON.parse(Buffer.concat(parts).toString());
    posts.push(body);
    assert.equal(body.model, 'deepseek-v4.1-flash');
    const reply = (delta, finish) => 'data: '+JSON.stringify({choices: [{index: 0, delta, finish_reason: finish}]})+'\n\n';
    res.writeHead(200, {'Content-Type': 'text/event-stream'});
    if (posts.length === 1) {
      const name = 'qx_read_local_memory';
      assert.ok(body.tools.some(x => x.function.name === name));
      await writeFile(shift, '120000', {flag: 'wx'});
      res.end(reply({reasoning_content: '合成测试推理。', tool_calls: [{index: 0, id: 'qx_clock_probe_tool_1', type: 'function',
        function: {name, arguments: '{"query":"纸舟灯"}'}}]}, null)+reply({}, 'tool_calls')+'data: [DONE]\n\n');
    } else {
      assert.equal(posts.length, 2);
      res.end(reply({content: '时钟夹具完成。'}, null)+reply({}, 'stop')+'data: [DONE]\n\n');
    }
  } catch (e) {res.destroy(e);}
});
try {
  loop.listen(0, '127.0.0.1'); await once(loop, 'listening');
  const initial = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
  const model = 'deepseek-v4.1-flash';
  const conf = {...initial, web: {...initial.web, password: '', host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
    diagnostics: {enabled: false}, memory: {...initial.memory, root: 'memory', history_scope: 'session', memory_mode: 'legacy'},
    providers: [{id: 'fixture', name: '环回测试', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+loop.address().port+'/v1', api_key: 'fixture'}],
    models: [{id: 'test', name: '环回测试', model, provider: 'fixture', type: 'chat', context_window: 32768, enabled: true}],
    model_bindings: {chat: 'test'}, personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model: 'test', permission: 'ask'}},
    channels: {...initial.channels, web: {persona: 'qx', permission: 'ask'}}};
  await mkdir(config, {recursive: true});
  await mkdir(join(host, 'memory', 'personas'), {recursive: true});
  await writeFile(join(data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
  await writeFile(join(host, 'memory', 'personas', 'qx.md'), '候选版时钟测试。');
  await writeFile(join(config, 'config.json'), JSON.stringify(conf));
  await writeFile(entry, [
    'import {readFileSync} from "node:fs";',
    'const now=Date.now.bind(Date);Date.now=()=>{let offset=0;try{offset=Number(readFileSync('+JSON.stringify(shift)+',"utf8"))}catch{}return now()+offset};',
    'await import('+JSON.stringify(pathToFileURL(join(project, 'native-runtime', 'start.mjs')).href)+');',
  ].join('\n'));
  const sys = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/iu.test(key)));
  processChild = spawn(process.execPath, [entry, '--upstream', upstream, '--data', data], {env: {...sys, HOME: stage, USERPROFILE: stage, TEMP: stage, TMP: stage}, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true});
  processChild.stdin.on('error', () => {});
  exited = once(processChild, 'close');
  const deadline = () => delay(18000, null, {ref: false}).then(() => {throw Error('native deadline');});
  const url = await Promise.race([new Promise((resolve, reject) => {
    let all = '';
    processChild.stdout.setEncoding('utf8').on('data', data => {
      all += data;
      for (let i; (i = all.indexOf('\n')) >= 0;) {
        const line = all.slice(0, i); all = all.slice(i+1);
        if (line.startsWith('QX-NATIVE-READY '))try {resolve(JSON.parse(line.slice(16)).url);} catch (e) {reject(e);}
      }
    });
  }), deadline()]);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u);
  const login = await fetch(url+'/api/login', {method: 'POST', headers: {'Content-Type': 'application/json', Origin: url}, body: '{"password":""}'});
  assert.equal(login.status, 200);
  const Cookie = login.headers.get('set-cookie').split(';')[0];
  const {id:session} = await (await fetch(url+'/api/session/current', {headers: {Cookie}})).json();
  const settings = await fetch(url+'/plugins/qx-life/continuity', {method: 'POST',
    headers: {Cookie, Origin: url, 'Content-Type': 'application/json'}, body: JSON.stringify({action: 'setup', session,
      policy: {revision: 0, mode: 'native', samples: false, cache: optIn, lean: false}})});
  assert.equal(settings.status, 200);
  assert.equal((await settings.json()).policy.cache, optIn);
  const {WebSocket} = createRequire(join(upstream, 'package.json'))('ws');
  socket = new WebSocket(url.replace(/^http/, 'ws')+'/ws/chat', {headers: {Cookie, Origin: url}});
  await Promise.race([once(socket, 'open'), deadline()]);
  const ended = new Promise((resolve, reject) => {
    socket.on('message', bytes => {
      const row = JSON.parse(bytes);
      if (row.type === 'done')resolve();
      if (row.type === 'error')reject(Error(String(row.message ?? row.error)));
    });
  });
  socket.send(JSON.stringify({text: '请查一下纸舟灯的旧记录。', session, expectedSession: session, persona: 'qx', clientMessageId: 'web_'+randomUUID().replaceAll('-', '')}));
  await Promise.race([ended, deadline()]);
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[0].tools, posts[1].tools);
  const before = posts[0].messages, after = posts[1].messages;
  assert.ok(after.some(x => x.role === 'tool'));
  assert.match(JSON.stringify(before), /主干时间/u);
  if (expectRewrite) {
    assert.notDeepEqual(before, after.slice(0, before.length), 'old source should rewrite the prompt before tool history');
  } else {
    assert.deepEqual(before, after.slice(0, before.length), 'the entire first request becomes a literal prefix');
    assert.match(after.at(-1).content, /WhaleLife 时间更新/u);
  }
  console.log(JSON.stringify({ok: true, actualPinnedHost: true, windows: process.platform === 'win32',
    cacheOptIn: optIn, clockRewrite: expectRewrite, firstMessages: before.length, afterToolMessages: after.length,
    cacheClaim: 'local-prefix-only', remoteCalls: 0}));
} finally {
  socket?.terminate();
  if (processChild?.exitCode === null) {processChild.stdin.end('stop\n'); await Promise.race([exited, delay(8000, null, {ref: false})]); if (processChild.exitCode === null)processChild.kill();}
  await new Promise(resolve => loop.close(resolve));
  const rooted = await realpath(stage);
  assert.equal(dirname(rooted), tmp); assert.match(basename(rooted), /^qx-clock-round-/);
  await rm(rooted, {recursive: true, force: true, maxRetries: 8, retryDelay: 120});
}

