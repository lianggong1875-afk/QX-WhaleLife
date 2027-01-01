// Synthetic loopback using the pinned native host, not an external account.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID, createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {readFile, mkdir, mkdtemp, rm, writeFile, realpath, cp, lstat, readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, isAbsolute, relative} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const [, , projectRaw, upstreamRaw, mode] = process.argv;
const wirePair = mode === '--wire-pair', diary8k = mode === '--diary-8k', diarySources = mode === '--diary-sources', legacyEvidence = mode === '--legacy-evidence';
if (mode && !wirePair && !diary8k && !diarySources && !legacyEvidence)throw Error('Unknown native continuity probe mode');
const traced = wirePair || diary8k || diarySources || legacyEvidence, contextWindow = diary8k || diarySources ? 8192 : 32768;
if (!isAbsolute(projectRaw ?? '') || !isAbsolute(upstreamRaw ?? '')) {
  process.stdout.write('{"ok":false,"code":"absolute-fixture-checkouts-required"}\n');
  process.exit(2);
}
const project = await realpath(projectRaw), upstream = await realpath(upstreamRaw);
const stage = await mkdtemp(join(await realpath(tmpdir()), 'qx-native-continuity-probe-'));
const home = join(stage, 'home'); let data = join(stage, 'data');
await mkdir(home);
const allowed = ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'TZ', 'LANG'];
const env = {...Object.fromEntries(allowed.filter(k => process.env[k]).map(k => [k, process.env[k]])),
  HOME: home, USERPROFILE: home, TMP: stage, TEMP: stage, TMPDIR: stage, QX_NATIVE_AUDIT: '1'};
const {WebSocket} = createRequire(join(upstream, 'core', 'web.ts'))('ws');
const pressureRequests = [];
const estimators = diary8k ? await Promise.all(['memory-engine.ts', 'tool-content.ts'].map(file =>
  import(pathToFileURL(join(upstream, 'core', file)).href))) : null;
const initial = 'QX_EARLY_849771';
const fabricated = 'QX_UNTRUSTED_849772';
const sourceText = {
  cancel: '周五同行去看白鸥的约定已经取消，不去了。',
  work: '那幅折伞雨景只有线稿，还没上色。',
  ask: '你自己对折伞雨景的颜色怎么想？',
  view: '我想明天试试雾蓝；这只是我自己的想法，还没决定。',
  unsupported: '我记得千夏在纸舟节已经收到了紫色礼券。',
  hidden: 'QX_SYNTHETIC_HIDDEN_DIARY_8177',
};
const sourceWires = [], legacyWires = [];
const preservedSpeech = '我的雨伞画只完成了线稿，还没有上色。';
const preservedVoice = '我想稍后试一笔靛蓝；这是我的想法，还没有动手。';
const otherOriginal = '我的青瓷杯仍放在窗台。';
const otherSummary = '用户说青瓷杯仍放在窗台。';
const inventedSale = '千夏上周已经卖出了亲手画的铜镜，款项已经到账。';
let writerFault = null, writerBlocked = null;
const actualSSEReply = '收到。这是有必要留作原文对照的合成千星回复，绝不把某种计划误当成真实发生的事情。'.repeat(5);
const styleSample = '薄荷倒多了，喝起来像刚刷完牙。';
let last, host, step = 'create-fixture', summary = {}, success = false, clean = false, chatPosts = 0;
const server = createServer(async(req, res) => {
  if (req.url === '/v1/models')return res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({data: [{id: 'fixture-a'}]}));
  if (req.url !== '/v1/chat/completions')return res.writeHead(404).end();
  try {
    const chunks = [];
    for await(const chunk of req)chunks.push(chunk);
    const raw = Buffer.concat(chunks), body = JSON.parse(raw.toString('utf8'));
    if (traced)chatPosts++;
    const system = body.messages[0].content;
    const diary = (diary8k || diarySources) && body.messages.length === 2 && system.includes('{"diary":')
      && body.messages[1].content.includes('"records":');
    if (diary8k) {
      const [{estimateTokens}, {promptText}] = estimators;
      const input = estimateTokens(diary ? JSON.stringify(body.messages) : promptText(body.messages)+JSON.stringify(body.tools ?? []));
      const output = diary ? body.max_completion_tokens ?? body.max_tokens : 2048;
      pressureRequests.push({kind: diary ? 'diary' : 'reply', input, output,
        ...(diary ? {originals: JSON.parse(body.messages[1].content).records.length} : {})});
    }
    const text = JSON.stringify(body.messages);
    last = {text, tools: body.tools?.length ?? 0, roles: body.messages.map(r => r.role), bytes: Buffer.byteLength(text), ...(traced ? {body, wireBytes: raw.length} : {})};
    if (diarySources)sourceWires.push({diary, body, bytes: raw.length});
    const short = legacyEvidence && system.startsWith('只压缩当前短期对话');
    if (legacyEvidence)legacyWires.push({short, body});
    const chosen = diarySources && diary ? JSON.parse(body.messages[1].content).records.filter(r =>
      [sourceText.cancel, sourceText.work, sourceText.view].includes(r.text)) : [];
    const viewpoint = diarySources && body.messages.at(-1).content === sourceText.ask;
    if (diarySources && diary && writerFault === 'hold') {writerBlocked(res); return;}
    const lastContent = body.messages.at(-1).content;
    let reply;
    if (short) {
      reply = JSON.stringify({summary: lastContent.includes(otherOriginal) ? otherSummary : inventedSale});
    } else if (legacyEvidence) {
      reply = lastContent === preservedSpeech ? preservedVoice : '这是合成回执。';
    } else if (diarySources && diary) {
      reply = writerFault === 'malformed'
        ? '{"diary":'
        : JSON.stringify({diary: sourceText.unsupported+' 我们还聊过颜色。', sources: chosen.map(r => r.id)});
    } else if (viewpoint) {
      reply = sourceText.view;
    } else if (diary) {
      reply = JSON.stringify({diary: '我与主人聊了五次合成散步见闻。旧对话保留原文，当前输入不属于这篇日记。'});
    } else if (diary8k || diarySources) {
      reply = '收到，这是回环合成回复。';
    } else if (lastContent === prompt(12)) {
      reply = styleSample;
    } else {
      reply = actualSSEReply;
    }
    res.writeHead(200, {'Content-Type': 'text/event-stream'});
    res.end('data: '+JSON.stringify({choices: [{index: 0, delta: {content: reply, ...(viewpoint && {reasoning_content: sourceText.hidden})}, finish_reason: null}]})+'\n\n'+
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
    {env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']});
  let diagnostic = '';
  const capture = chunk => {diagnostic = (diagnostic+chunk).slice(-4096);};
  proc.stdout.setEncoding('utf8').on('data', capture);
  proc.stderr.setEncoding('utf8').on('data', capture);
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
    exited.then(code => reject(Error('closed-before-ready ('+code+')'+(diagnostic ? '\n'+diagnostic : ''))), reject);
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
async function model(id, {window = contextWindow, persona = 'qx'} = {}) {
  const path = join(data, 'host', 'config', 'config.json');
  const conf = JSON.parse(await readFile(path, 'utf8'));
  conf.providers = [{id: 'audit-loopback', name: 'Audit fixture', protocol: 'openai-compatible',
    base_url: 'http://127.0.0.1:'+server.address().port+'/v1', api_key: 'synthetic'}];
  conf.models = ['fixture-a', 'fixture-b'].map(v => ({id: v, name: v, model: v, type: 'chat', provider: 'audit-loopback', enabled: true, context_window: window}));
  conf.model_bindings.chat = id; conf.personas.qx.model = id;
  conf.channels.web.persona = persona;
  if (persona !== 'qx') {
    conf.personas[persona] = {name: '合成另一人格', file: 'memory/personas/diary-other.md', model: id, permission: 'ask'};
    await writeFile(join(data, 'host', 'memory', 'personas', 'diary-other.md'), '# 合成另一人格\n只用于本机容量回归。\n');
  }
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
async function turn(url, cookie, session, text, persona = 'qx') {
  last = null;
  const ws = new WebSocket(url.replace(/^http:/u, 'ws:')+'/ws/chat', {headers: {Cookie: cookie, Origin: url}});
  ws.on('error', () => {});
  try {
    await timeout(once(ws, 'open'));
    const ended = timeout(new Promise((good, bad) => {
      ws.on('message', s => {const v = JSON.parse(s.toString()); if (v.type === 'done')good(); else if (v.type === 'error')bad(Error((diary8k || diarySources) ? v.error : 'fixture-turn-failed'));});
      ws.once('close', () => bad(Error('closed-early')));
    }));
    ws.send(JSON.stringify({text, session, expectedSession: session, persona, clientMessageId: 'web_'+randomUUID().replaceAll('-', '')}));
    await ended;
    assert.ok(last);
    return last;
  } finally {ws.terminate();}
}
let url, cookie, session;
const q = (action, more = {}) => api(url, '/plugins/qx-life/continuity', {action, ...(action === 'read' ? {} : {session}), ...more}, cookie);
const facts = (action, more = {}) => api(url, '/plugins/qx-life/private', {action, ...(action === 'read' ? {} : {session}), ...more}, cookie);
const restart = async(options) => {
  await stop(); await model(options?.model ?? 'fixture-a', options); host = launch(); url = await host.ready; cookie = await login(url);
  session = options?.persona && options.persona !== 'qx'
    ? (await fetch(url+'/api/session/current', {headers: {Cookie: cookie}}).then(r => r.json())).id
    : (await q('read')).body.session;
  assert.ok(session);
};
async function newSession() {
  const result = await api(url, '/api/session/current', {create: true}, cookie);
  assert.equal(result.status, 200); session = result.body.id;
}
async function assertRefusedInput(text, before) {
  assert.equal(chatPosts, before, 'rejected turn sent no completion request');
  const page = await fetch(url+'/api/session?id='+encodeURIComponent(session)+'&limit=30',
    {headers: {Cookie: cookie}}).then(r => r.json());
  assert.equal((page.items ?? page).filter(row => row.role === 'user' && row.text === text).length, 1,
    'the exact rejected text stays in native history once');
}
async function originalSeedOverflow(seeds) {
  for (const [index, seed] of seeds.entries()) {
    const before = chatPosts;
    try {await turn(url, cookie, session, seed);}
    catch (error) {
      assert.match(error.message, /当前上下文已达到模型容量，原文已保留/u);
      await assertRefusedInput(seed, before);
      return {completedTurns: index, rejectedModelPosts: 0, originalSaved: true};
    }
  }
  assert.fail('original oversized fixture should hit the unchanged 8K ceiling');
}
const prompt = (i) => '村里有木椅，街角的作坊里闻得到烤栗子的味道。'.repeat(12)+'\n\n'+
  `我在第 ${i} 次散步时留意到${i === 0 ? initial : '纸鸢'+i}。`;
async function archived(root, session) {
  assert.match(session, /^web_[a-f0-9]{32}$/u);
  const folder = join(root, 'host', 'memory', 'sessions', session, 'episodes');
  const paths = (await readdir(folder)).filter(name => /^\d{4}-\d{2}\.jsonl$/u.test(name)).sort();
  assert.ok(paths.length>0);
  const h = createHash('sha256'), rows = [];
  for (const name of paths) {
    const file = join(folder, name), st = await lstat(file);
    assert.ok(st.isFile() && !st.isSymbolicLink());
    const bytes = await readFile(file); h.update(name); h.update(bytes);
    rows.push(...bytes.toString('utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)));
  }
  const oldest = rows.find(r => r.type === 'message' && r.role === 'user' && typeof r.text === 'string' && r.text.includes(initial));
  assert.ok(oldest);
  return {digest: h.digest('hex'), oldestMessageSha256: createHash('sha256').update(oldest.text).digest('hex'), ordinary: rows.filter(r => r.type === 'message' && ['user', 'assistant'].includes(r.role)).length};
}
const normalizeClock = s => String(s).replace(/(?<=\D)\d{1,2}:\d{2}(?::\d{2})?(?=\D|$)/gu, '<clock>');
const contents = shot => shot.body.messages.map(m => String(m.content ?? '')).join('\n');
const hasPrompt = (shot, i) => contents(shot).includes(prompt(i)) || contents(shot).includes(JSON.stringify(prompt(i)).slice(1, -1));
async function bind() {host = launch(); url = await host.ready; cookie = await login(url); const local = (await q('read')).body.session; assert.equal(local, session);}
async function chooseShortcut(enabled) {
  const calls = chatPosts;
  if (process.env.QX_EDGE) {
    const {withNativeEdge} = await import('../acceptance/starmap-edge.mjs');
    await withNativeEdge({edge: process.env.QX_EDGE, profile: join(stage, enabled ? 'edge-first' : 'edge-native'), url, cookie, WebSocket},
      async({cdp, evaluate, expect}) => {
        await cdp('Emulation.setDeviceMetricsOverride', {width: 640, height: 940, deviceScaleFactor: 1, mobile: false});
        await cdp('Page.navigate', {url: url+'/plugins/qx-life/private-memory'});
        await expect("typeof document.querySelector('#continuity-full-first')?.onclick==='function' && !document.querySelector('#private-content').inert");
        await evaluate("document.querySelector('[data-qx-nav=memory] [data-qx-select=continuity]').click()");
        const button = "document.querySelector('#continuity-full-first')";
        const prior = enabled ? '在本会话启用精简' : '本会话恢复原生发送';
        const after = enabled ? '本会话恢复原生发送' : '在本会话启用精简';
        const hasText = text => button+".textContent==="+JSON.stringify(text);
        await expect(button+".getClientRects().length>0 && !"+button+".disabled && "+hasText(prior));
        assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth"));
        await evaluate(button+".click()");
        await expect(hasText(after)+" && document.querySelector('#continuity-status').textContent.includes("+JSON.stringify(enabled ? '已为本会话选择精简' : '恢复为原生发送')+")");
      });
  } else {
    const result = await q('setFullFirst', {enabled});
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.fullFirst, enabled);
  }
  assert.equal(chatPosts, calls, 'choosing the setting does not send a model request');
}
async function withNativeContext(use) {
  const read = () => fetch(url+'/api/session/context?id='+encodeURIComponent(session), {headers: {Cookie: cookie}}).then(r => r.json());
  const original = (await read()).policy;
  if (!process.env.QX_EDGE)return use(async changes => {
    assert.equal((await api(url, '/api/session/context', {id: session, context: {...original, ...changes}}, cookie)).status, 200);
  }, read);
  step = 'native-context-controls-from-chat-link';
  const {withNativeEdge} = await import('../acceptance/starmap-edge.mjs');
  await withNativeEdge({edge: process.env.QX_EDGE, profile: join(stage, 'edge-context'), url, cookie, WebSocket},
    async({cdp, evaluate, expect, ws}) => {
      const factRequests = [];
      ws.on('message', raw => {
        const {method, params} = JSON.parse(String(raw));
        if (method === 'Network.requestWillBeSent' && /\/api\/memory\/(?:facts|local-facts|knowledge)(?:\?|$)/u.test(params.request.url))
          factRequests.push(params.request.url);
      });
      await cdp('Emulation.setDeviceMetricsOverride', {width: 640, height: 940, deviceScaleFactor: 1, mobile: false});
      await cdp('Page.navigate', {url: url+'/#chat'});
      const link = "document.querySelector('#chat-context a[href=\"#session-context\"]')";
      await expect(link+"?.textContent.includes('会话与上下文设置')");
      await evaluate(link+".click()");
      await expect("location.hash==='#session-context' && !!document.querySelector('#context-form')?.onsubmit");
      assert.equal(await evaluate("document.querySelector('input[name=include_facts]')?.getClientRects().length"), 0);
      assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth"));
      const useSettings = async changes => {
        const calls = chatPosts;
        const edit = value => Object.entries(value).map(([name, on]) => {
          const field = "document.querySelector('#context-form input[name="+JSON.stringify(name)+"]')";
          return "if("+field+".checked!=="+on+")"+field+".click();";
        }).join('');
        await evaluate("(()=>{document.querySelector('#toast').hidden=true;"+edit(changes)+"document.querySelector('#context-form button[type=submit]').click();return true})()");
        await expect("!document.querySelector('#toast').hidden && document.querySelector('#toast').textContent.includes('上下文已保存')");
        const {policy} = await read();
        assert.deepEqual(Object.fromEntries(Object.keys(changes).map(key => [key, policy[key]])), changes);
        assert.equal(policy.include_facts, original.include_facts, 'saving in QX preserves prior native facts configuration for other personas');
        assert.equal(chatPosts, calls, 'saving native context settings does not itself call the model');
      };
      await use(useSettings, read);
      assert.deepEqual(factRequests, [], 'QX native context never reads the old facts pages');
    });
}
async function runWirePair() {
  host = launch(); await host.ready; await restart();
  const defaults = (await q('read')).body;
  assert.deepEqual(defaults.policy, {revision: 0, mode: 'native', cache: false, samples: false, lean: false});
  assert.equal(defaults.fullFirst, false);
  const saved = await q('setup', {policy: defaults.policy}); assert.equal(saved.status, 200);
  const policy = saved.body.policy;
  assert.deepEqual(policy, {...defaults.policy, revision: 1});
  const ctx = await (await fetch(url+'/api/session/context?id='+encodeURIComponent(session), {headers: {Cookie: cookie}})).json();
  const configured = await api(url, '/api/session/context', {id: session, context: {...ctx.policy, history_enabled: true, diary_enabled: false}}, cookie);
  assert.equal(configured.status, 200);
  step = 'seed-13-synthetic-exchanges';
  for (let i = 0; i<13; i++)await turn(url, cookie, session, prompt(i));
  const fixedSession = session;
  await stop();
  const prefix = await archived(data, fixedSession), clone = join(stage, 'paired-clone');
  assert.equal(prefix.ordinary, 26);
  assert.ok(relative(stage, data) === 'data' && relative(stage, clone) === 'paired-clone');
  await cp(data, clone, {recursive: true, force: false, errorOnExist: true, filter: async p => {assert.equal((await lstat(p)).isSymbolicLink(), false); return true;}});
  assert.deepEqual(await archived(clone, fixedSession), prefix);
  const query = '请接着说说这段散步的见闻。';
  let native, first;
  step = 'paired-native-http';
  await bind();
  assert.equal((await q('read')).body.policy.mode, 'native');
  let before = chatPosts; native = await turn(url, cookie, session, query);
  assert.equal(chatPosts, before+1);
  assert.ok(hasPrompt(native, 0));
  await stop();
  step = 'paired-first-person-http';
  data = clone;
  assert.deepEqual(await archived(clone, fixedSession), prefix);
  await bind();
  assert.equal((await q('read')).body.fullFirst, false);
  assert.equal((await q('setFullFirst', {enabled: true, session: 'web_'+'a'.repeat(32)})).status, 409);
  assert.notEqual((await api(url, '/plugins/qx-life/continuity', {action: 'setFullFirst', session, enabled: true})).status, 200);
  assert.equal((await q('read')).body.fullFirst, false);
  await chooseShortcut(true);
  await stop(); await bind();
  const chosen = (await q('read')).body;
  assert.equal(chosen.fullFirst, true, 'preference persists on normal restart');
  assert.deepEqual(chosen.policy, policy, 'native, samples, cache and lean remain explicitly unchanged');
  before = chatPosts; first = await turn(url, cookie, session, query);
  assert.equal(chatPosts, before+1);
  assert.ok(!hasPrompt(first, 0));
  for (let i = 9; i<13; i++)assert.ok(hasPrompt(native, i) && hasPrompt(first, i), 'same four verbatim tail user turns');
  assert.deepEqual(native.body.messages.at(-1), first.body.messages.at(-1));
  assert.deepEqual(native.body.tools, first.body.tools);
  assert.equal(JSON.stringify(native.body.tools), JSON.stringify(first.body.tools));
  const {messages:na, ...nativeRequest} = native.body, {messages:fi, ...firstRequest} = first.body;
  assert.deepEqual(nativeRequest, firstRequest);
  assert.equal(native.body.model, 'fixture-a');
  const systems = m => m.filter(v => v.role === 'system').map(v => normalizeClock(v.content));
  const nativeSystem = systems(na), firstSystem = systems(fi);
  const sameSystem = JSON.stringify(nativeSystem) === JSON.stringify(firstSystem);
  const views = await q('refresh');
  assert.equal(views.status, 200); assert.ok(views.body.handoffs.some(x => !x.revoked && x.refs.length));
  step = 'shortcut-is-scoped-and-native-diary-untouched';
  const another = await api(url, '/api/session/current', {create: true}, cookie);
  assert.equal(another.status, 200); assert.notEqual(another.body.id, session);
  assert.equal((await q('read')).body.fullFirst, false);
  assert.equal((await api(url, '/api/session/current', {id: session}, cookie)).status, 200);
  assert.equal((await q('read')).body.fullFirst, true);
  await withNativeContext(async (updateContext, readContext) => {
    await updateContext({diary_enabled: true});
    const diaryShot = await turn(url, cookie, session, query);
    assert.ok(hasPrompt(diaryShot, 0), 'native diary mode did not run the shortcut');
    assert.equal(diaryShot.tools, native.tools);
    assert.equal((await readContext()).policy.diary_enabled, true);
    await updateContext({diary_enabled: false, history_enabled: false});
    const none = await turn(url, cookie, session, query);
    assert.ok(!hasPrompt(none, 0) && !contents(none).includes('旧对话交接'), 'history-off blocks the shortcut and raw history');
    await updateContext({diary_enabled: false, history_enabled: true});
  });
  step = 'shortcut-restore-native';
  await chooseShortcut(false);
  assert.deepEqual((await q('read')).body.policy, policy);
  const restored = await turn(url, cookie, session, query);
  assert.ok(hasPrompt(restored, 0), 'turning off the shortcut restores full originals');
  assert.deepEqual(restored.body.tools, native.body.tools);
  await stop();
  const post = await archived(clone, fixedSession);
  assert.equal(post.oldestMessageSha256, prefix.oldestMessageSha256, 'full original history survives the projection');
  summary = {model: native.body.model, onePairedChatPostPerArm: true, nativeHistoryPairs: prefix.ordinary/2, fixtureHistorySha256: prefix.digest,
    rawHttpUtf8Bytes: {native: native.wireBytes, first: first.wireBytes, saved: native.wireBytes-first.wireBytes},
    messagesJsonUtf8Bytes: {native: native.bytes, first: first.bytes}, tools: {count: native.tools, exactJsonIdentical: true, bytes: Buffer.byteLength(JSON.stringify(native.body.tools ?? []))},
    sameCurrentUserFrame: true, nonMessagesTopLevelIdentical: true, systemFramesIdenticalExceptClock: sameSystem,
    normalizedSystemFramesUtf8Bytes: {native: Buffer.byteLength(JSON.stringify(nativeSystem)), first: Buffer.byteLength(JSON.stringify(firstSystem))},
    oldestFullTurnRemovedFromFirst: true, lastFourRetained: true, originalArchiveRetained: true, explicitNativePolicyUnchanged: true,
    shortcutPersisted: true, newSessionNotModified: true, nativeDiaryUnaffected: true, nativeHistoryOffRespected: true,
    shortcutRestored: true, shortcutEdge: !!process.env.QX_EDGE, nativeContextControlsEdge: !!process.env.QX_EDGE,
    syntheticOnly: true, providerRequestsOutsideLoopback: 0, paidRequests: 0};
  assert.ok(first.wireBytes<native.wireBytes);
  assert.ok(sameSystem, 'isolated non-history system material changed beyond clock; do not attribute raw bytes to handoff alone');
}

async function runDiary8k() {
  host = launch(); await host.ready; await restart();
  const limit = contextWindow, output = 2048, cap = limit-output;
  const context = () => fetch(url+'/api/session/context?id='+encodeURIComponent(session), {headers: {Cookie: cookie}}).then(r => r.json());
  const setDiary = async enabled => {
    const {policy, model, context_estimate:estimate} = await context();
    assert.equal(model.context_window, limit); assert.equal(estimate.reserved_output_tokens, output);
    assert.equal(policy.compression_target_percent, 50); assert.equal(policy.compression_trigger_percent, 80);
    const saved = await api(url, '/api/session/context', {id: session, context: {...policy, history_enabled: true, diary_enabled: enabled}}, cookie);
    assert.equal(saved.status, 200);
  };
  const walks = padding => Array.from({length: 5}, (_, i) => '合成散步第 '+i+' 次。'+(i === 0 ? initial : '')+'枫'.repeat(padding)+'END_WALK_'+i);
  step = 'original-8k-seed-does-not-send-or-lose-input';
  await setDiary(false);
  const oldSeedRefusal = await originalSeedOverflow(walks(450));
  await newSession();
  step = 'seed-8192-native-history-with-diary-off';
  await setDiary(false);
  // The current program includes four real tool definitions. Shorten only the
  // synthetic padding so this arm still completes five exchanges under 6,144 input tokens.
  const seeds = walks(287), seedStart = pressureRequests.length;
  for (const seed of seeds)await turn(url, cookie, session, seed);
  const seedWires = pressureRequests.slice(seedStart);
  assert.deepEqual(seedWires.map(v => v.kind), seeds.map(() => 'reply'), 'no maintenance while the owner leaves diary disabled');
  assert.ok(seedWires.at(-1).input >= cap-400 && seedWires.at(-1).input <= cap, 'keeps realistic pressure without crossing the input ceiling');
  const original = await archived(data, session);
  assert.equal(original.ordinary, seeds.length*2);
  await setDiary(true);
  const before = await context(), calls = pressureRequests.length;
  const input = '请用我本轮的原话继续谈，不改旧记录。'+'青'.repeat(1120)+'END_8192_CURRENT';
  assert.equal(before.diary.count, 0);
  assert.equal(before.diary.budget_remaining, 20000);
  assert.ok(before.context_estimate.input_tokens<cap);
  summary = {window: limit, chatOutputReserve: output, hardInputCap: cap,
    configuredPercent: {trigger: 80, target: 50}, beforeInput: before.context_estimate.input_tokens, oldSeedRefusal,
    seedInputTokens: seedWires.map(v => v.input)};
  step = 'fixable-fixed-over-soft-target-with-real-archivable-history';
  let shot;
  try {shot = await turn(url, cookie, session, input);} finally {summary.pressureRequests = pressureRequests.slice(calls);}
  const observed = pressureRequests.slice(calls);
  assert.deepEqual(observed.map(v => v.kind), ['diary', 'reply'], 'exactly one maintenance request and one visible reply, no retries');
  assert.ok(observed.every(v => Number.isFinite(v.output) && v.input+v.output <= limit), 'actual loopback wire obeys both unchanged request caps');
  assert.ok(shot.body.messages.at(-1).content.endsWith(input), 'current plaintext is verbatim on wire');
  assert.ok(!shot.text.includes(initial), 'covered old raw is not reclaimed on wire');
  const state = await context();
  assert.equal(state.diary.count, 1);
  assert.ok(state.diary.covered_messages>0 && state.diary.covered_messages <= seeds.length*2, 'no current turn became diary source');
  assert.equal(state.stored_messages, original.ordinary+2);
  assert.equal((await archived(data, session)).oldestMessageSha256, original.oldestMessageSha256);

  step = 'still-above-trigger-but-no-need-to-compact';
  await newSession(); await setDiary(false);
  await turn(url, cookie, session, '只短短打个招呼。');
  await setDiary(true);
  const beforeSkip = pressureRequests.length;
  await turn(url, cookie, session, '请原样看本轮输入。'+'金'.repeat(990)+'END_8192_SKIP');
  const skipped = pressureRequests.slice(beforeSkip);
  assert.deepEqual(skipped.map(v => v.kind), ['reply'], 'no extra diary request when reachable soft target is already met');
  assert.ok(skipped[0].input+output >= limit*0.8 && skipped[0].input <= cap, 'the unchanged trigger fired within the unchanged hard cap');
  assert.equal((await context()).diary.count, 0);

  step = 'noncompressible-fixed-over-hard-cap';
  await newSession(); await setDiary(true);
  const beforeBlock = pressureRequests.length;
  const impossible = '本轮固定内容超限。'+initial+'紫'.repeat(4300);
  for (const input of [impossible, impossible+'再次发送。'])
    await assert.rejects(turn(url, cookie, session, input), /固定内容与本轮输入已用尽可用容量/u);
  const blocked = await context(), originals = await archived(data, session);
  assert.equal(pressureRequests.length, beforeBlock, 'repeated fixed-frame overflow sends no maintenance or reply');
  assert.equal(blocked.stored_messages, 2, 'blocked current inputs are still archived');
  assert.equal(originals.oldestMessageSha256, createHash('sha256').update(impossible).digest('hex'));
  assert.equal(blocked.diary.count, 0);
  summary = {...summary, diaryCovered: state.diary.covered_messages, fullOriginalRetained: true,
    noRetry: true, aboveTriggerNoUnnecessaryWrite: skipped[0], repeatedHardLimitZeroRequests: true, blockedOriginalRetained: true,
    syntheticOnly: true, providerRequestsOutsideLoopback: 0, paidRequests: 0};

  step = 'authorized-window-downgrade-insufficient-oldest-prefix';
  await restart({window: 32768}); await newSession();
  const downgraded = session, huge = '无法随前缀归档的那条合成原文。'+'铜'.repeat(6150);
  await turn(url, cookie, session, '这个最旧的完整交换很短。'+initial+'木'.repeat(150));
  await turn(url, cookie, session, huge);
  await turn(url, cookie, session, '最近旧轮无需改写。'+'竹'.repeat(450));
  const archive = await archived(data, session);
  assert.equal(archive.ordinary, 6);
  assert.ok(estimators[0].estimateTokens(huge)>limit, 'one untouched old original alone exceeds the downgraded window');
  await restart(); assert.equal(session, downgraded); await setDiary(true);
  const beforeImpossible = pressureRequests.length;
  try {
    await assert.rejects(turn(url, cookie, session, '在新窗口继续。'+'空'.repeat(1180)),
      /整理一次旧对话仍无法容纳本轮/u);
  } finally {summary.windowDowngradeRequests = pressureRequests.slice(beforeImpossible);}
  const afterImpossible = await context();
  assert.equal(pressureRequests.length, beforeImpossible, 'even an empty new diary could not fit, so no chargeable request is useful');
  assert.equal(afterImpossible.diary.count, 0);
  assert.equal(afterImpossible.stored_messages, archive.ordinary+1);
  assert.equal((await archived(data, session)).oldestMessageSha256, archive.oldestMessageSha256);

  step = 'other-persona-keeps-the-pinned-diary-path';
  const other = 'fixture-other';
  await restart({persona: other}); assert.equal(session, downgraded);
  const beforeOther = pressureRequests.length;
  await assert.rejects(turn(url, cookie, session, '在同一个本机入口继续。'+'金'.repeat(1500), other),
    /已有日记和固定内容已接近压后目标/u);
  assert.equal(pressureRequests.length, beforeOther, 'the original pinned branch remains unchanged for non-QX');
  await newSession(); await setDiary(false);
  await turn(url, cookie, session, '另一个人格的正常短消息。', other);
  assert.deepEqual(pressureRequests.slice(beforeOther).map(v => v.kind), ['reply']);
  summary.unchangedOtherPersona = true; summary.oversizedOriginalKept = true; summary.noUselessDowngradeWrite = true;
}

async function runDiarySources() {
  host = launch(); await host.ready; await restart();
  const context = () => fetch(url+'/api/session/context?id='+encodeURIComponent(session), {headers: {Cookie: cookie}}).then(r => r.json());
  const setDiary = async enabled => {
    const {policy} = await context();
    const result = await api(url, '/api/session/context', {id: session, context: {...policy, history_enabled: true,
      history_scope: 'session', diary_enabled: enabled, budget_tokens: 12288,
      compression_trigger_percent: 80, compression_target_percent: 46}}, cookie);
    assert.equal(result.status, 200);
  };
  const setMode = async mode => {
    const {policy} = (await q('read')).body;
    assert.equal((await q('setup', {policy: {...policy, mode}})).status, 200);
  };
  const question = '接着说说画是否完成、看白鸥的约定和你自己的打算。';
  const query = question+'岚'.repeat(190);
  const archive = async() => {
    const load = file => import(pathToFileURL(join(upstream, 'core', file+'.ts')).href);
    const [{Memory}, {MemoryEngine}] = await Promise.all([load('memory'), load('memory-engine')]);
    const eng = new MemoryEngine(new Memory(join(data, 'host', 'memory'), {info() {}, warn() {}, error() {}}));
    return (await eng.state(session)).diaries;
  };
  const values = [sourceText.cancel, sourceText.work, sourceText.view];
  const diaryText = shot => shot.body.messages.filter(m => m.role === 'system' && m.content.includes('【长期日记'))
    .map(m => m.content.split('【长期日记')[1]).join('\n');
  const reaches = (xs, view) => xs.filter(s => view.includes(s)).length;
  const from = async(path, policy, enabled) => {
    data = path; session = fixedSession; await bind(); await setMode(policy); await setDiary(enabled);
  };
  const phase = async(input = query) => {
    const before = sourceWires.length;
    const shot = await turn(url, cookie, session, input);
    return {shot, requests: sourceWires.slice(before)};
  };
  const cleanReply = shot => {
    assert.ok(!shot.text.includes(sourceText.unsupported), 'model-only diary text reached an active reply request');
    assert.ok(!shot.text.includes(sourceText.hidden), 'unspoken reasoning reached a later request');
  };

  const sources = padding => [sourceText.cancel, sourceText.work, sourceText.ask,
    ...Array.from({length: 5}, (_, i) => '散步见闻 '+i+'。'+'松'.repeat(padding))];
  step = 'original-sources-seed-does-not-send-or-lose-input';
  await setDiary(false);
  const oldSeedRefusal = await originalSeedOverflow(sources(331));
  await newSession();
  step = 'same-originals-for-four-paths';
  await setDiary(false);
  // Keep all 16 utterances and each exact semantic marker; only shrink inert padding.
  for (const input of sources(185))await turn(url, cookie, session, input);
  const fixedSession = session, base = data;
  await stop();
  const copy = async(name, snapshot = base) => {
    const target = join(stage, name);
    assert.ok(['data', 'source-first'].includes(relative(stage, snapshot)));
    await cp(snapshot, target, {recursive: true, force: false, errorOnExist: true,
      filter: async p => {assert.equal((await lstat(p)).isSymbolicLink(), false); return true;}});
    return target;
  };
  const native = await copy('source-native'), first = await copy('source-first'), fault = await copy('source-fault');
  step = 'eight-k-overflow-is-not-sent-or-lost';
  await from(await copy('source-overflow'), 'native', false);
  assert.equal((await context()).model.context_window, 8192);
  const beforeOverflow = chatPosts, overlong = question+'岚'.repeat(520);
  await assert.rejects(turn(url, cookie, session, overlong), /当前上下文已达到模型容量，原文已保留/u);
  await assertRefusedInput(overlong, beforeOverflow);
  await stop();

  step = 'uncompressed-source-control';
  await from(base, 'native', false);
  summary = {beforeControl: (await context()).context_estimate};
  const full = await phase();
  assert.deepEqual(full.requests.map(x => x.diary), [false]);
  assert.equal(reaches(values, full.shot.text), 3);
  assert.equal((await context()).diary.count, 0);
  await stop();

  step = 'stock-template-safe-view';
  await from(native, 'native', true);
  const stock = await phase();
  assert.deepEqual(stock.requests.map(x => x.diary), [true, false]);
  assert.ok(stock.requests[0].body.messages[0].content.includes('{"diary":"日记正文"}'));
  assert.equal(stock.requests[0].body.tools, undefined);
  assert.equal((await context()).diary.count, 1);
  cleanReply(stock.shot);
  assert.ok(reaches(values, stock.shot.text) >= 2, 'native template kept grounded dialogue');
  assert.ok((await archive())[0].text.includes(sourceText.unsupported), 'unverified old prose remains in the archive');
  await stop();

  step = 'repeat-read-preview-without-consumption';
  await from(first, 'first', true);
  const beforePreview = sourceWires.length, previews = [];
  for (let i = 0; i<2; i++) {
    assert.equal((await context()).diary.count, 0);
    const p = await q('preview'); assert.equal(p.status, 200);
    previews.push({id: p.body.preview.id, text: p.body.preview.text, records: p.body.handoffs.length});
  }
  assert.deepEqual(previews[0], previews[1]);
  assert.equal(sourceWires.length, beforePreview);
  assert.equal(previews[0].records, 0, 'preview did not advance the checkpoint');

  step = 'first-person-sources-actually-consumed';
  const qx = await phase();
  assert.deepEqual(qx.requests.map(x => x.diary), [true, false]);
  const [writer] = qx.requests;
  const author = q => q.body.messages[0].content;
  const digest = s => createHash('sha256').update(s).digest('hex');
  assert.notEqual(digest(author(writer)), digest(author(stock.requests[0])));
  assert.ok(author(writer).includes('"sources"'));
  const records = JSON.parse(writer.body.messages[1].content).records;
  assert.deepEqual(values.map(s => records.find(r => r.text === s)?.role), ['user', 'user', 'assistant']);
  assert.ok(!JSON.stringify(writer.body).includes(sourceText.hidden));
  const excerpt = diaryText(qx.shot);
  for (const value of values)assert.ok(excerpt.includes(value), 'missing evidence in the active projection');
  assert.match(excerpt, /我（当时的千星）曾说/u);
  assert.match(excerpt, /千夏曾说/u);
  cleanReply(qx.shot);
  const saved = await archive(); assert.equal(saved.length, 1);
  assert.ok(saved[0].text.includes(sourceText.unsupported));
  assert.ok(saved[0].source_ids.every(id => records.some(r => r.id === id)));
  const receipt = (await q('refresh')).body.handoffs[0];
  assert.equal(receipt.template, digest(author(writer)));
  assert.equal(receipt.selected.length, 3);
  assert.notEqual(receipt.id, previews[0].id);
  const quotesBefore = sourceWires.length;
  const found = await api(url, '/plugins/qx-life/local-quote', {action: 'quote', session, query: '折伞雨景只有线稿', role: 'user'}, cookie);
  assert.equal(found.status, 200);
  const original = found.body.results.find(x => x.text === sourceText.work && x.role === 'user');
  assert.ok(original, 'covered original remains searchable');
  assert.equal(sourceWires.length, quotesBefore);
  await stop();

  step = 'model-switch-reuses-coverage-and-preserves-speakers';
  const follow = '再接着说两句。';
  data = await copy('source-switch-control', first); await bind();
  const unchanged = await phase(follow);
  assert.deepEqual(unchanged.requests.map(x => x.diary), [false]);
  assert.equal(unchanged.shot.body.model, 'fixture-a');
  await stop();
  data = first; await restart({model: 'fixture-b'}); assert.equal(session, fixedSession);
  summary.beforeSwitch = (await context()).context_estimate;
  const switched = await phase(follow);
  assert.deepEqual(switched.requests.map(x => x.diary), [false]);
  assert.deepEqual(switched.shot.body.messages.at(-1), unchanged.shot.body.messages.at(-1));
  assert.equal(switched.shot.body.model, 'fixture-b');
  for (const value of values)assert.equal(diaryText(switched.shot).split(value).length, 2);
  cleanReply(switched.shot);
  assert.deepEqual(await archive(), saved);
  const beforeRevoke = sourceWires.length;
  assert.equal((await q('revokeHandoff', {id: receipt.id})).status, 200);
  const revoked = await turn(url, cookie, session, '先说另一个话题。');
  assert.equal(sourceWires.length, beforeRevoke+1);
  assert.ok(values.every(s => !diaryText(revoked).includes(s)), 'revoked source projection returned');
  assert.equal((await q('restoreHandoff', {id: receipt.id})).status, 200);
  const originalRevoked = await api(url, '/plugins/qx-life/local-quote', {action: 'revokeQuote', session, id: original.id}, cookie);
  assert.equal(originalRevoked.status, 200);
  const invalid = await api(url, '/plugins/qx-life/local-quote', {action: 'quote', session, id: original.id, role: 'user'}, cookie);
  assert.deepEqual(invalid.body.results, []);
  assert.ok(!(await phase('换个话题。')).shot.text.includes(sourceText.work), 'withdrawn original was recalled');
  assert.deepEqual(await archive(), saved);
  await stop();

  step = 'malformed-writer-does-not-cover-originals';
  await from(fault, 'first', true);
  writerFault = 'malformed';
  const failed = await phase();
  assert.deepEqual(failed.requests.map(x => x.diary), [true, false]);
  assert.deepEqual(await archive(), []);
  const paused = await phase('稍后再整理。');
  assert.deepEqual(paused.requests.map(x => x.diary), [false]);
  assert.equal((await api(url, '/api/memory/diary/retry', {id: session}, cookie)).status, 200);
  writerFault = 'hold';
  const blocked = new Promise(resolve => writerBlocked = resolve);
  const cancelled = turn(url, cookie, session, '就用这一次试试。'+'青'.repeat(410)).catch(() => null);
  const response = await timeout(blocked), closed = once(response, 'close');
  await stop(); await timeout(closed); assert.equal(await cancelled, null);
  await bind();
  assert.deepEqual(await archive(), []);
  writerFault = null;
  const resumed = await phase('现在再继续整理。');
  assert.deepEqual(resumed.requests.map(x => x.diary), [true, false]);
  assert.equal((await context()).diary.count, 1);
  cleanReply(resumed.shot);

  const arms = [full, stock, qx, switched];
  summary = {syntheticOnly: true, paidRequests: 0, providerRequestsOutsideLoopback: 0, scenario: 'diary-sources',
    modes: ['uncompressed', 'native', 'qx-first', 'qx-first-after-restart-new-model'],
    writerRequests: arms.map(a => a.requests.filter(r => r.diary).length), finalBytes: arms.map(a => a.shot.wireBytes),
    models: arms.map(a => a.shot.body.model), boundSources: receipt.selected.length,
    templateDigests: [digest(author(stock.requests[0])), digest(author(writer))],
    stableSourceRevision: true, unspokenReasoningExcluded: true, rawArchiveUnchanged: true, verbatimQuoteRecovered: true,
    previewNonConsuming: true, revocationRemovedProjection: true, originalRevocation: true, pairedModelControl: true,
    failedNoCoverage: true, interruptedNoCoverage: true, explicitRetry: true,
    oldSeedRefusal, strictWindowNegative: {window: 8192, modelRequests: 0, originalSaved: true}};
}

async function runLegacyEvidence() {
  host = launch(); await host.ready; await restart();
  const setLegacy = async (enabled, history = true) => {
    const state = await fetch(url+'/api/session/context?id='+session, {headers: {Cookie: cookie}}).then(r => r.json());
    const {diary_enabled:_, ...policy} = state.policy;
    const options = {...policy, history_enabled: history, history_scope: 'session', memory_mode: enabled ? 'legacy' : 'full',
      long_term_enabled: false, include_summary: true, budget_tokens: 2100};
    const set = await api(url, '/api/session/context', {id: session, context: options}, cookie);
    assert.equal(set.status, 200);
    assert.equal(set.body.policy.memory_mode, options.memory_mode);
  };
  const absorb = async(query, persona = 'qx') => {
    const before = legacyWires.length;
    await turn(url, cookie, session, query, persona);
    return legacyWires.slice(before);
  };
  const exact = () => join(data, 'host', 'memory');
  const load = file => import(pathToFileURL(join(upstream, 'core', file+'.ts')).href);
  const [{Memory}, {MemoryEngine}] = await Promise.all([load('memory'), load('memory-engine')]);
  const memory = new Memory(exact(), {info() {}, warn() {}, error() {}}), engine = new MemoryEngine(memory);
  const key = () => 's_'+createHash('sha256').update(session+':session').digest('hex').slice(0, 40);
  const probe = '那幅画完成了吗？说清楚是我还是你做的。';
  step = 'seed-ordinary-source-without-the-model-only-statement';
  await setLegacy(false);
  await turn(url, cookie, session, preservedSpeech);
  for (let i = 0; i<4; i++)await turn(url, cookie, session, '散步合成条目 '+i+'。'+'柏'.repeat(480));
  assert.ok(legacyWires.every(r => !r.short && !JSON.stringify(r.body).includes(inventedSale)));

  step = 'real-legacy-short-writer-and-chat';
  await setLegacy(true);
  const initial = await absorb(probe);
  assert.deepEqual(initial.map(r => r.short), [true, false]);
  const writer = initial[0].body;
  const source = JSON.parse(writer.messages.at(-1).content).episodes;
  assert.ok(source.some(r => r.role === 'user' && r.text === preservedSpeech));
  assert.ok(!JSON.stringify(writer).includes(inventedSale));
  const saved = await engine.summaryState(session, key());
  assert.equal(saved.text, inventedSale, 'the real writer committed a model-produced checkpoint');
  assert.equal(saved.mode, 'short');
  assert.ok(source.some(r => r.id === saved.last_id));
  const fixedSession = session;
  const carriedCurrent = initial[1].body.messages.find(m => m.content.includes(inventedSale));

  step = 'reopened-legacy-checkpoint-and-mode-switch';
  await restart(); assert.equal(session, fixedSession);
  const before = await absorb('接着说刚才那幅画。');
  const carriedReopen = before.at(-1).body.messages.find(m => m.content.includes(inventedSale));
  const rows = await memory.readSession(session);
  assert.ok(rows.some(r => r.role === 'user' && r.text === preservedSpeech));
  assert.ok(!rows.some(r => r.text?.includes(inventedSale)), 'no original speaker asserted the invented sale');
  const reread = await engine.summaryState(session, key());
  assert.equal(reread.text, inventedSale);
  const activeArchive = await fetch(url+'/api/memory/summary?id='+key(), {headers: {Cookie: cookie}}).then(r => r.json());
  assert.equal(activeArchive.text, inventedSale);
  assert.match(activeArchive.status_message, /不直接带入/u);
  await setLegacy(false);
  const full = await absorb(probe);
  assert.deepEqual(full.map(r => r.short), [false]);
  assert.ok(!JSON.stringify(full[0].body).includes(inventedSale), 'full mode did not send the legacy summary');
  assert.ok(JSON.stringify(full[0].body).includes(preservedSpeech));
  const epilogue = {writerPosts: legacyWires.filter(r => r.short).length, actualPosts: legacyWires.length, savedModelOnlyCheckpoint: true,
    archiveReadable: true, coveredOriginalReadable: true, noOriginalAssertion: true, uncertifiedRealModel: true,
    currentMaterialRole: carriedCurrent?.role ?? null, reopenedMaterialRole: carriedReopen?.role ?? null,
    activeLegacyClaims: Number(!!carriedCurrent)+Number(!!carriedReopen), sameArchiveAfterSwitch: true};
  summary = epilogue;
  assert.equal(epilogue.activeLegacyClaims, 0, 'legacy replay put a model-only statement in active context');
  const section = packet => packet.body.messages.find(m => m.role === 'system' && m.content.includes('【短期上下文压缩摘要'))?.content ?? '';
  for (const packet of [initial[1], before.at(-1)]) {
    const content = section(packet);
    assert.ok(content.includes('千夏曾说：'+JSON.stringify(preservedSpeech)));
    assert.ok(content.includes('我（当时的千星）曾说：'+JSON.stringify(preservedVoice)));
    assert.ok(!content.includes(inventedSale));
  }

  step = 'legacy-archive-api-modes-and-original-revocation';
  const archivedUrl = url+'/api/memory/summary?id='+key();
  const archive = await fetch(archivedUrl, {headers: {Cookie: cookie}}).then(r => r.json());
  assert.equal(archive.text, inventedSale);
  await setLegacy(true, false);
  const hidden = await absorb('暂停历史，继续短聊。');
  assert.deepEqual(hidden.map(r => r.short), [false]);
  assert.ok(!JSON.stringify(hidden[0].body).includes(preservedSpeech));
  assert.ok(!JSON.stringify(hidden[0].body).includes(inventedSale));
  await setLegacy(true);
  const quote = (action, more) => api(url, '/plugins/qx-life/local-quote', {action, session, role: 'user', ...more}, cookie);
  const quoted = (await quote('quote', {query: '雨伞画只完成了线稿'})).body.results.find(row => row.text === preservedSpeech);
  assert.ok(quoted, 'legacy sources remain available through the original quote reader');
  assert.equal((await quote('revokeQuote', {id: quoted.id})).status, 200);
  assert.deepEqual((await quote('quote', {id: quoted.id})).body.results, []);
  const revoked = await absorb('不要重复已撤回的话。');
  assert.ok(revoked.every(r => !JSON.stringify(r.body).includes(preservedSpeech)));
  assert.ok(revoked.every(r => !JSON.stringify(r.body).includes(inventedSale)));

  step = 'other-persona-still-uses-the-original-legacy-pipeline';
  const other = 'fixture-other';
  await restart({persona: other});
  const newSession = await api(url, '/api/session/current', {create: true}, cookie);
  assert.equal(newSession.status, 200); assert.notEqual(newSession.body.id, fixedSession); session = newSession.body.id;
  await setLegacy(false);
  await absorb(otherOriginal, other);
  for (let i = 0; i<4; i++)await absorb('另一场景 '+i+'。'+'枫'.repeat(480), other);
  await setLegacy(true);
  const stock = await absorb('青瓷杯在哪里？', other);
  assert.deepEqual(stock.map(r => r.short), [true, false]);
  assert.ok(section(stock.at(-1)).includes(otherSummary));
  assert.ok(stock.every(r => !JSON.stringify(r.body).includes(preservedSpeech) && !JSON.stringify(r.body).includes(inventedSale)));
  Object.assign(summary, {explicitSourceRoles: true, legacyArchiveApi: true, historyOffRespected: true,
    revokedSourceNotSent: true, otherPersonaNativeLegacy: true, totalWithControls: legacyWires.length});
}

async function runContinuity() {
  host = launch(); await host.ready; await restart();
  step = 'authenticated-local-policy';
  const base = (await q('read')).body.policy;
  assert.deepEqual(base, {revision: 0, mode: 'native', cache: false, samples: false, lean: false});
  assert.notEqual((await api(url, '/plugins/qx-life/continuity', {action: 'read'})).status, 200);
  assert.equal((await q('setup', {session: 'group_abc', policy: {...base, mode: 'first'}})).status, 409);
  const native = await turn(url, cookie, session, prompt(0));
  const firstSession = session;
  assert.match(native.text, /不设固定调用轮数/);
  step = 'capture-native-originals-and-compact';
  const set = await q('setup', {policy: {...base, mode: 'first', cache: true, lean: true}});
  assert.equal(set.status, 200, JSON.stringify(set.body));
  let lastReply;
  for (let i = 1; i <= 12; i++)lastReply = await turn(url, cookie, session, prompt(i));
  assert.equal(lastReply.tools, native.tools, 'execution capability must not silently change');
  assert.doesNotMatch(lastReply.text, /不设固定调用轮数/);
  const projection = await q('refresh');
  assert.equal(projection.status, 200, JSON.stringify(projection.body));
  const after = projection.body;
  assert.ok(after.rows.some(r => r.role === 'assistant' && r.text === actualSSEReply));
  assert.ok(after.rows.every(r => r.ts === null || r.ts !== undefined), 'never create inaccurate display times');
  assert.ok(after.handoffs.length>0, 'expected real host projection');
  const handoff = after.handoffs.find(x => !x.revoked);
  assert.ok(handoff?.refs.length);
  const preview = await q('preview'); assert.equal(preview.status, 200);
  assert.match(preview.body.preview.text, /我/u);
  assert.doesNotMatch(lastReply.text, new RegExp(fabricated));
  step = 'owner-selects-and-removes-expression-sample';
  const raw = after.rows.filter(r => r.role === 'assistant' && r.text === styleSample);
  assert.ok(raw.length>0);
  assert.equal((await q('select', {ids: ['forged'], scene: '日常', preference: 'like'})).status, 400);
  const selected = await q('select', {ids: raw.map(x => x.id), scene: '日常', preference: 'like'});
  assert.equal(selected.status, 200, JSON.stringify(selected.body));
  assert.equal((await q('setup', {policy: {...(await q('read')).body.policy, samples: true}})).status, 200);
  assert.equal((await q('revokeHandoff', {id: handoff.id})).status, 200);
  assert.equal((await q('restoreHandoff', {id: handoff.id})).status, 200);
  step = 'new-session-bounded-continuity-and-history-off';
  const created = await api(url, '/api/session/current', {create: true}, cookie);
  assert.equal(created.status, 200);
  session = created.body.id; assert.notEqual(session, firstSession);
  const carry = await turn(url, cookie, session, '上次聊到哪里了？');
  assert.match(carry.text, /另一场私人交流的交接/);
  assert.match(carry.text, /仅供交流节奏参考/);
  assert.ok(carry.text.includes(styleSample), 'owner-selected sample must reach the actual outgoing request');
  assert.equal((await q('removeSample', {id: selected.body.sample.id})).status, 200);
  assert.doesNotMatch(carry.text, /村里有木椅，街角的作坊里闻得到烤栗子的味道。村里有木椅/, 'do not put archived raw dialogue in a new session');
  const third = await api(url, '/api/session/current', {create: true}, cookie);
  assert.equal(third.status, 200); session = third.body.id;
  const historyOff = await api(url, '/api/session/context', {id: session, context: {history_enabled: false, include_facts: false, history_scope: 'session', diary_enabled: false, compression_trigger_percent: 80, compression_target_percent: 50}}, cookie);
  assert.equal(historyOff.status, 200);
  const noCarry = await turn(url, cookie, session, '上次聊到哪里了？');
  assert.doesNotMatch(noCarry.text, /另一场私人交流的交接/);
  const selectedSession = await api(url, '/api/session/current', {id: firstSession}, cookie);
  assert.equal(selectedSession.status, 200);
  session = firstSession; assert.equal((await q('read')).body.session, firstSession);
  step = 'stopping-plugin-disables-host-projection';
  const stopped = await api(url, '/api/plugin', {id: 'qx-life', action: 'stop'}, cookie);
  assert.equal(stopped.status, 200);
  assert.equal((await q('read')).status, 404);
  const whenStopped = await turn(url, cookie, session, '晚安');
  assert.match(whenStopped.text, /不设固定调用轮数/);
  assert.match(whenStopped.text, new RegExp(initial));
  const started = await api(url, '/api/plugin', {id: 'qx-life', action: 'start'}, cookie);
  assert.equal(started.status, 200);
  assert.equal((await q('read')).status, 200);
  step = 'return-native-and-real-wire-metrics';
  const current = (await q('read')).body.policy;
  assert.equal((await q('setup', {policy: {...current, mode: 'native', cache: false, samples: false, lean: false}})).status, 200);
  const reverted = await turn(url, cookie, session, '晚上好');
  assert.match(reverted.text, /不设固定调用轮数/);
  assert.match(reverted.text, new RegExp(initial), 'the original was retained for native mode');
  assert.equal(reverted.tools, native.tools);
  await stop();
  const metrics = JSON.parse(await readFile(join(data, 'request-audit.json'), 'utf8'));
  assert.ok(!JSON.stringify(metrics).includes(initial));
  assert.ok(!JSON.stringify(metrics).includes('synthetic'));
  assert.ok(metrics.rows.some(x => x.stage === 'provider-http-json'));
  summary = {sameNativeTools: true, privateAuthenticated: true, compactProjectionCount: after.handoffs.length,
    stableCompositionControlled: true, rawOriginalsRetained: true, pluginStopTested: true, crossSessionOnCue: true, expressionSampleOnWire: true, historyDisabledVerified: true, reversible: true, localOnly: true};
}
try {
  if (wirePair) await runWirePair();
  else if (diary8k) await runDiary8k();
  else if (diarySources) await runDiarySources();
  else if (legacyEvidence) await runLegacyEvidence();
  else await runContinuity();
  success = true;
} catch (error) {
  // Fixtures are synthetic, but report only diagnostic classifications.
  process.stderr.write(String(error.stack ?? error).slice(0, 4400)+'\n');
  summary = {...summary, step, error: String(error.message).slice(0, 180)};
} finally {
  await stop().catch(() => {success = false;});
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  const cleanRoot = await realpath(stage), parent = await realpath(tmpdir());
  assert.match(relative(parent, cleanRoot), /^qx-native-continuity-probe-[A-Za-z0-9]+$/u);
  await rm(cleanRoot, {recursive: true, force: true, maxRetries: 12, retryDelay: 150}); clean = true;
  process.stdout.write(JSON.stringify({ok: success && clean, ...summary})+'\n');
  if (!success || !clean)process.exitCode = 1;
}
