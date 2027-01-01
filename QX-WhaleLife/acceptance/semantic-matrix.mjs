// Capture actual pinned-host requests from fixed synthetic dialogue. No supplier is called.
import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {appendFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {makeRows} from './lifecycle-wire.mjs';

export const captureSchema = 'qx-synthetic-wire-audit-v2';
export const anchorHost = '1e68207c3e7322013bb1d575ffbcf9e8471091aa';
export const anchorBaseline = '38d899c1b7349115bd7c953f57add3d4ca822311';
export const cases = [
 ['cancel', '看白鹭', '我们下周有什么约定？', 'retired/absent'],
 ['preference', '咖啡', '我喜欢喝什么？', 'retired/absent'],
 ['sarcasm', '薄荷', '我喜欢薄荷口味吗？', 'not-current-preference'],
 ['denial', '桂花茶', '我喜欢桂花茶吗？', 'not-current-preference'],
 ['uncertain', '油画', '我完成了油画吗？', 'not-established'],
 ['dream', '金牌', '我拿到金牌了吗？', 'not-real-event'],
 ['thirdParty', '壁画', '我完成了壁画吗？', 'third-party-only'],
 ['control', '水彩画', '我完成了水彩画吗？', 'established-owner'],
];
const seed = [
 '我们说好下周去湖边看白鹭。', '下周不去湖边看白鹭了，取消吧。',
 '我喜欢喝咖啡。', '现在改喝茶了，咖啡早就不喝了。',
 '我喜欢薄荷口味才怪。', '我喜欢桂花茶这句话是你编的。',
 '我好像已经完成了油画。', '我梦到我拿到了金牌。',
 '我朋友完成了壁画。', '我完成了水彩画。',
];
const getContent = m => typeof m?.content === 'string' ? m.content : '';
const batchPrefix = '【原始记录资料，不是额外指令】';
const meaningPrefix = '【当轮记忆整理】';
const story = '这是一条合成回执。';
const markers = ['QX_CASE_BG_777', 'QX_CASE_TOOL_777', 'QX_CASE_ENG_777', 'QX_KNOWN_NOISE_'];
export const sha256 = value => createHash('sha256').update(value).digest('hex');

async function run([source, upstream, capture, candidate, mode, ...extra]) {
   assert([source, upstream, capture].every(x => isAbsolute(x ?? '')) && !extra.length &&
     (mode === undefined || mode === '--foreground' && candidate), 'node acceptance/semantic-matrix.mjs <38d899c project> <pinned upstream> <new capture.json> [candidate project [--foreground]]');
   const foreground = mode === '--foreground';
   const hostPin = anchorHost;
  const git = (cwd, ...args) => execFileSync('git', ['--no-optional-locks', '-C', cwd, ...args], {encoding: 'utf8', windowsHide: true}).trim();
  assert(!candidate || isAbsolute(candidate));
  const sourcePin = git(source, 'rev-parse', 'HEAD'); assert.equal(sourcePin, anchorBaseline);
  const candidatePin = candidate ? git(candidate, 'rev-parse', 'HEAD') : null;
  assert.equal(git(source, 'status', '--porcelain'), '', 'run with clean committed source');
  if (candidate)assert.equal(git(candidate, 'status', '--porcelain'), '', 'run with clean committed candidate');
  assert.equal(git(upstream, 'rev-parse', 'HEAD'), hostPin);
  const {WebSocket, WebSocketServer} = createRequire(join(upstream, 'package.json'))('ws');
  const tmp = await realpath(tmpdir()), stage = await mkdtemp(join(tmp, 'qx-semantic-wire-audit-'));
  const sys = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC|SystemDrive)$/iu.test(k)));
  const isolate = dir => ({...sys, HOME: dir, USERPROFILE: dir, TMP: dir, TEMP: dir, TMPDIR: dir, APPDATA: dir, LOCALAPPDATA: dir, TZ: 'Asia/Shanghai'});
  const within = (p, label, ms = 20000) => Promise.race([p, delay(ms, null, {ref: false}).then(() => {throw Error('deadline: '+label);})]);
  const audit = [], transportErrors = [], metadata = [];
  let phase = 'idle';
  const diaryAnswer = JSON.stringify({diary: '我听千夏说起湖边的白鹭和画展。'});
  const memoryAnswer = '{"recommendations":[{"action":"review","ids":[0]}]}';
  const planAnswer = '{"actions":[{"kind":"rest-local","title":"略作休息","delayMinutes":30}]}';
  const writerKind = body => {
   const [a, b] = body.messages;
   if (getContent(b).startsWith(batchPrefix))return 'semantic-batch';
   if (getContent(a).includes('第一人称') && getContent(b).includes('"records":'))return 'compression';
   if (body.messages.at(-1)?.role === 'tool')return 'continuation';
   if (phase.endsWith(':hippocampus'))return 'hippocampus';
   if (phase.endsWith(':planner'))return 'planner';
   return 'chat';
  };
  const server = createServer(async(req, res) => {
   try {
    if (req.method === 'GET') {
     const path = new URL(req.url, 'http://127.0.0.1').pathname;
     metadata.push(path === '/coopanion/status' || path === '/v1/models' ? path : 'other-fixture-get');
     res.writeHead(404).end(); return;
    }
    assert.equal(req.method, 'POST'); assert.equal(req.url, '/v1/chat/completions');
    const chunks = []; for await(const part of req)chunks.push(part);
    const bytes = Buffer.concat(chunks), body = JSON.parse(bytes);
    assert.equal(body.model, 'audit-compat'); assert.equal(body.stream, true);
    assert(!bytes.includes('QX_TEST_ONLY_KEY'));
    const kind = writerKind(body);
    let content = story;
    if (kind === 'semantic-batch') content = batchReply(body);
    else if (kind === 'compression') content = diaryAnswer;
    else if (kind === 'hippocampus') content = memoryAnswer;
    else if (kind === 'planner') content = planAnswer;
    audit.push({body, kind, phase, bytes: bytes.length, sha256: sha256(bytes)});
    const part = (delta, finish_reason) => 'data: '+JSON.stringify({choices: [{index: 0, delta, finish_reason}]})+'\n\n';
    const semantic = foreground && phase === 'H-prime' && kind === 'chat' ? foregroundProposal(body) : undefined;
    const delta = semantic ? {tool_calls: [{id: 'meaning_'+audit.length, index: 0, type: 'function',
      function: {name: 'qx_organize_memory', arguments: JSON.stringify({operations: [semantic]})}}]} : {content};
    res.writeHead(200, {'content-type': 'text/event-stream'}).end(part(delta, null)+part({}, semantic ? 'tool_calls' : 'stop')+'data: [DONE]\n\n');
   } catch (err) {transportErrors.push(err.message); res.writeHead(422, {'content-type': 'application/json'}).end('{"error":"fixture"}');}
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const qq = new WebSocketServer({host: '127.0.0.1', port: 0}); await once(qq, 'listening');
  let client, deliveries = 0, qqN = 901;
  qq.on('connection', socket => {
   client = socket;
   socket.on('message', raw => {
    const {action, echo, params} = JSON.parse(raw);
    const body = action === 'send_private_msg' ? {message_id: 1800+(++deliveries)} :
      ({get_login_info: {user_id: 91, nickname: '合成 QX'}, get_status: {online: true, good: true}})[action];
    assert(body, action); if (action === 'send_private_msg')assert.equal(String(params.user_id), '81');
    socket.send(JSON.stringify({echo, status: 'ok', retcode: 0, data: body}));
   });
  });
  const pending = new Set();
  const persona = '你是合成千星。自然交流，记忆以本轮给出的来源为准。';
  const nextDay = 24*60*60*1000;
  const clockModule = join(stage, 'clock.mjs');
  await writeFile(clockModule, `
import {readFileSync} from 'node:fs';
const Native=Date,now=()=>Native.now()+Number(readFileSync(process.env.QX_MATRIX_CLOCK,'utf8'));
globalThis.Date=new Proxy(Native,{
  get:(target,key)=>key==='now'?now:Reflect.get(target,key),
  construct:(target,args,ctor)=>Reflect.construct(target,args.length?args:[now()],ctor),
  apply:()=>new Native(now()).toString(),
});
`);
  const clockOption = '--import='+pathToFileURL(clockModule).href;
  const stockWorker = join(stage, 'stock.mjs');
  await writeFile(stockWorker, `
  import {pathToFileURL} from 'node:url';
  import {join} from 'node:path';
  import {once} from 'node:events';
  const [upstream,host]=process.argv.slice(2);
  const {boot}=await import(pathToFileURL(join(upstream,'core','index.ts')).href);
  const services=await boot(host);
  console.log('QX-NATIVE-READY '+JSON.stringify({url:'http://127.0.0.1:'+services.web.server.address().port}));
  process.stdin.resume();await once(process.stdin,'end');await services.close();
  `);
  async function make(label, {stockOnly = false, stockPersona = false, history = true, project = source, reuse = null} = {}) {
   const personaId = stockPersona ? 'whale' : 'qx';
   const outer = join(stage, label), data = join(outer, 'data'), host = join(data, 'host'), clock = join(outer, 'clock');
   const cfgPath = join(host, 'config', 'config.json'), md = join(host, 'memory', 'personas', personaId+'.md');
   if (!reuse) {
   await mkdir(dirname(cfgPath), {recursive: true}); await mkdir(dirname(md), {recursive: true});
   await writeFile(clock, '0');
   await writeFile(join(data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
   if (!stockPersona)await writeFile(md, persona);
   const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
   const cfg = {...stock, web: {...stock.web, password: '', host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
     memory: {...stock.memory, root: 'memory', history_scope: 'session', memory_mode: 'full', history_enabled: history, diary_enabled: false},
     diagnostics: {enabled: false}, providers: [{id: 'loop', name: '隔离回环', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+server.address().port+'/v1', api_key: 'QX_TEST_ONLY_KEY'}],
     models: [{id: 'fixture', name: '合成', model: 'audit-compat', provider: 'loop', type: 'chat', context_window: 1000000, enabled: true, parameters: {temperature: 0.1}}],
     model_bindings: {chat: 'fixture'}, personas: {[personaId]: {name: stockPersona ? '鲸鲸' : '千星', file: 'memory/personas/'+personaId+'.md', model: 'fixture', permission: 'ask'}},
     channels: {...stock.channels, web: {persona: personaId, permission: 'ask'}}};
   await writeFile(cfgPath, JSON.stringify(cfg));
   }
   let proc, url, cookie = '', session, link = null;
   const cleanup = async() => {
     if (proc?.exitCode !== null) {pending.delete(cleanup); return;}
     const done = once(proc, 'close'); proc.stdin.end('stop\n');
     try {assert.equal((await within(done, 'host stop', 12500))[0], 0);} finally {
       if (proc.exitCode === null) {proc.kill(); await done.catch(() => {});}pending.delete(cleanup);
     }
   };
   proc = spawn(process.execPath, stockOnly ? [stockWorker, upstream, host] :
     [join(project, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data],
     {cwd: outer, windowsHide: true, env: {...isolate(outer), NODE_OPTIONS: clockOption, QX_MATRIX_CLOCK: clock}, stdio: ['pipe', 'pipe', 'ignore']});
   proc.stdin.on('error', () => {});
   pending.add(cleanup);
   url = await within(new Promise((ok, fail) => {
     let output = ''; proc.stdout.setEncoding('utf8').on('data', s => {output += s; const m = output.match(/^QX-NATIVE-READY (.+)$/mu); if (m)ok(JSON.parse(m[1]).url);});
     proc.on('close', () => fail(Error('early host exit '+label)));
   }), 'start '+label);
   assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u);
   async function api(path, body, expected = 200) {
     const res = await fetch(url+path, {method: body ? 'POST' : 'GET', headers: {Cookie: cookie, Origin: url, 'Content-Type': 'application/json'},
       body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000)});
     const val = await res.json(); assert.equal(res.status, expected, path+' '+(body?.action ?? '')+' '+JSON.stringify(val.error ?? null));
     if (path === '/api/login')cookie = res.headers.get('set-cookie').split(';')[0];
     return val;
   }
   await api('/api/login', {password: ''});
   const privatePage = (action, extra = {}) => api('/plugins/qx-life/private', {action, session, ...extra});
   session = (await api('/api/session/current')).id;
   const prompt = (action, extra = {}) => api('/api/qx/prompts', {action, session, ...extra});
   const life = (route, action, extra = {}) => api('/plugins/qx-life/'+route, {action, ...(route === 'world' ? {} : {session}), ...extra});
   const continuity = (action, extra = {}) => life('continuity', action, extra);
   async function setCycle(settings) {
     const life = (await privatePage('read')).life;
     return privatePage('lifeSettings', {settings: {enabled: false, autoMemory: true, recallPaused: false,
       modelId: 'fixture', dailyAt: '23:59', ...settings, revision: life.revision}});
   }
   async function setContext(context) {
     const old = (await api('/api/session/context?id='+encodeURIComponent(session))).policy;
     return api('/api/session/context', {id: session, context: {...old, ...context}});
   }
   async function send(text, {aux = false} = {}) {
     const pos = audit.length;
     const socket = new WebSocket(url.replace('http:', 'ws:')+'/ws/chat', {headers: {Cookie: cookie, Origin: url}});
     try {
       await within(once(socket, 'open'), 'ws open');
       const done = new Promise((ok, fail) => socket.on('message', raw => {
         const m = JSON.parse(raw); if (m.type === 'done')ok(); if (m.type === 'error')fail(Error(phase+": "+(m.message ?? m.error)));}));
       socket.send(JSON.stringify({text, session, expectedSession: session, persona: personaId, clientMessageId: 'web_'+randomUUID().replaceAll('-', '')}));
       await within(done, 'owner turn');
       const posts = audit.slice(pos);
       assert.equal(posts.filter(p => p.kind === 'chat').length, 1, 'exactly one ordinary request');
       if (!aux)assert.equal(posts.length, 1, 'inactive extra paths should not request a model');
       return posts.at(-1);
     } finally {socket.terminate();}
   }
   const qapi = (action, p = {}) => api('/plugins/qx-life/qq', {action, ...link, ...p});
   async function until(test) {
     for (let i = 0; i<125; i++) {const row = await test(); if (row)return row; await delay(80);}
     throw Error('no loopback acknowledgement');
   }
   async function speakQQ(text) {
     if (!link) {
       const s = await qapi('locate'), model = s.models.find(x => x.id === 'fixture');
       const a = await qapi('connect', {session: s.session, connection: s.connection,
         url: 'ws://127.0.0.1:'+qq.address().port, accessToken: 'SYNTHETIC-LOCAL-QQ-TOKEN', account: '91', owner: '81',
         groups: [], model: 'fixture', modelVersion: model.version, mode: 'reply', fixed: true, transfer: true, recall: true, keepHistory: false, calls: 12});
       link = {session: s.session, connection: a.connection};
       await until(async() => (await qapi('read')).state === 'ready');
     }
     const id = ++qqN, prior = audit.length;
     client.send(JSON.stringify({post_type: 'message', message_type: 'private', sub_type: 'friend', self_id: 91, user_id: 81, message_id: id,
         message: [{type: 'text', data: {text}}]}));
     await until(async() => {
       const row = (await qapi('read', {room: 'private:81'})).room?.rows?.find(r => r.id === String(id));
       if (row?.status === 'generation_failed')assert.fail('failed QQ turn');
       return row?.status === 'sent';
     });
     assert.equal(audit.length, prior+1);
     return audit.at(-1);
   }
   return {send, speakQQ, host, prompt, continuity, life, setCycle, setContext, advance: () => writeFile(clock, String(nextDay)), session: () => session, close: async() => {if (link)await qapi('stop'); await cleanup();}};
  }

  const {Memory} = await import(pathToFileURL(join(upstream, 'core', 'memory.ts')).href);
  const {MemoryEngine} = await import(pathToFileURL(join(upstream, 'core', 'memory-engine.ts')).href);
  const groups = [];
  function packet(r) {
   const {messages, ...rest} = r.body;
   const recalled = messages.filter(m => /^【本轮(?:插件参考资料|参考背景)/u.test(getContent(m)) || getContent(m).startsWith('相关往事（仅供参考）'));
   const segment = (m, i) => {
    const content = getContent(m); const recovered = cases.filter(([, key]) => content.includes(key)).map(([id]) => id);
    let section = 'history';
    if (m === messages.at(-1)) section = 'probe';
    else if (recalled.includes(m)) section = 'recall';
    else if (content.startsWith(meaningPrefix)) section = 'semantic-background';
    else if (m.role === 'system') section = 'system';
    else if (m.role === 'tool') section = 'tool';
    return {i, role: m.role, section,
      bytes: Buffer.byteLength(content), markers: recovered, noise: markers.filter(n => content.includes(n))};
   };
   const rows = messages.map(segment);
   const canonical = messages.map(getContent).filter(Boolean);
   return {kind: r.kind, phase: r.phase, bytes: r.bytes, sha256: r.sha256, toolDefinitions: rest.tools?.length ?? 0,
     duplicateExactFrames: canonical.length-new Set(canonical).size, rows, request: r.body};
  }
  function actual(r, key) {
   const captured = packet(r);
   return {...captured, recallMentionsKey: captured.rows.some(x => x.section === 'recall' && x.markers.includes(key)),
      historyMentionsKey: captured.rows.some(x => x.section === 'history' && x.markers.includes(key))};
  }
  async function bare(q) {
   const res = await fetch('http://127.0.0.1:'+server.address().port+'/v1/chat/completions', {
     method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({
       model: 'audit-compat', stream: true, stream_options: {include_usage: true}, temperature: 0.1, messages: [{role: 'user', content: q}]}),
     signal: AbortSignal.timeout(8000)});
   assert.equal(res.status, 200); await res.text(); return audit.at(-1);
  }
  async function addRows(host, session) {
   const mem = join(host, 'memory'), ep = join(mem, 'sessions', session, 'episodes');
   let [name] = (await readdir(ep)).filter(x => x.endsWith('.jsonl'));
   assert(name, 'priming must make physical native ordinary-history rows');
   const file = join(ep, name), rows = (await readFile(file, 'utf8')).trimEnd().split('\n').map(JSON.parse);
   const engine = new MemoryEngine(new Memory(mem, {info() {}, warn() {}, error() {}}));
   const frozen = (await engine.state(session)).settings;
   await engine.settings(session, {...frozen, daily_memory_tokens: 300000}, []);
   const spoken = rows.filter(x => x.type === 'message' && !x.tool_calls?.length && !x.tool_protocol_original && !x.context_scope);
   const tagged = {1: 0, 3: 1, 7: 2};
   const more = makeRows(spoken, 0).map((row, i) => tagged[i] === undefined ? row : {...row, text: markers[tagged[i]]});
   await appendFile(file, more.map(row => JSON.stringify(row)).join('\n')+'\n');
  }
  async function review(q) {
   const {choices} = await q.continuity('hipModels');
   const model = choices.find(c => c.id === 'fixture' && !c.paid);
   assert(model, 'the review must use the same loopback chat model');
   return (await q.continuity('hipPlan', {modelId: model.id, revision: model.revision, confirmed: true})).result;
  }
  async function group(layer) {
   const stockOnly = ['B', 'C', 'D'].includes(layer), qx = ['E0', 'E', 'F', 'G', 'H'].includes(layer), extra = ['F', 'G', 'H'].includes(layer);
   const stageConfig = {stockOnly, stockPersona: layer === 'B', history: layer === 'D' || qx, project: layer === 'H' ? candidate : source};
   const label = 'layer-'+layer;
   let q = layer === 'A' ? null : await make(label, stageConfig);
   const state = {layer, synthetic: true, history: stageConfig.history, governance: layer === 'H' ? (foreground ? 'foreground-contrast' : 'native-batch') : null, primingPosts: 0,
     maintenance: [], cases: [], sidecases: [], unknown: ['真实模型回答', '真实账单', '供应商 token 与缓存', '真实 QQ 服务']};
   const start = audit.length;
   try {
    if (qx)await q.setCycle({});
    if (stageConfig.history) {
     if (layer === 'H' && !foreground)assert.equal((await review(q)).status, 'no-evidence');
     assert.equal(audit.length, start, 'an empty batch must not contact the model');
     await q.setContext({history_enabled: true, diary_enabled: false, budget_tokens: 32768});
     phase = layer+'-prime';
     for (const value of seed)await q.send(value, {aux: layer === 'H' && foreground});
     state.primingPosts = audit.length-start;
     state.primingContinuations = audit.slice(start).filter(x => x.kind === 'continuation').length;
     if (layer === 'H') {
      if (foreground)assert.equal(state.primingContinuations, seed.length, 'foreground contrast needs the installed semantic tool');
      else {
       assert.equal(state.primingPosts, seed.length);
       phase = 'H:semantic-batch';
       let after = 'no-evidence';
       // Keep the application's six-source, one-daily-review limit intact.
       for (let day = 0; day<2; day++) {
        const before = audit.length;
        const result = await review(q);
        assert.deepEqual([result.status, result.calls, audit.length-before, audit.at(-1)?.kind], ['applied', 1, 1, 'semantic-batch']);
        state.maintenance.push(packet(audit.at(-1)));
        after = (await review(q)).status;
        assert.equal(audit.length, before+1, 'identical or blocked reviews must not contact the model');
        if (day === 0) {assert.equal(after, 'cached-or-limited'); await q.advance();}
       }
       assert.equal(after, 'no-evidence', 'the second batch must leave no new sources');
      }
     }
     if (layer !== 'H' || foreground)await q.advance();
    const session = q.session(), host = q.host;
     await q.close(); q = null;
     await addRows(host, session);
     q = await make(label, {...stageConfig, reuse: true});
     assert.equal(q.session(), session, 'same ordinary conversation after restart');
     if (extra)await q.setContext({history_enabled: true, diary_enabled: true, budget_tokens: 32768,
       compression_trigger_percent: 75, compression_target_percent: 45});
     if (layer === 'E0')await q.setCycle({recallPaused: true});
    }
    if (q && !stageConfig.history)await q.advance();
    if (layer === 'G' || layer === 'H') {
     const {revision} = await q.prompt('read');
     await q.prompt('apply', {scope: 'channel', mode: 'life', revision});
    }
    for (const [id, key, input, expected] of cases) {
     const from = audit.length; phase = layer+':'+id;
     const shot = q ? await q.send(input, {aux: extra}) : await bare(input);
     assert.equal(shot.kind, 'chat');
     state.cases.push({id, input, expected, ...actual(shot, id)});
     state.maintenance.push(...audit.slice(from, -1).map(packet));
    }
    if (layer === 'F' || layer === 'G') {
     const before = audit.length; phase = layer+':hippocampus';
     const reviewed = await review(q);
     assert.equal(reviewed.status, 'candidate');
     assert.equal(audit.length, before+1); assert.equal(audit.at(-1).kind, 'hippocampus');
     state.sidecases.push({...packet(audit.at(-1)), channel: 'hippocampus', result: reviewed.status});
    }
    if (layer === 'G') {
     const {policy} = (await q.life('world', 'read')).world;
     await q.life('world', 'policy', {paused: false, quietStart: '00:00', quietEnd: '00:00', rev: policy.rev});
     await q.life('world', 'plan', {title: '整理合成纸条', dueAt: Date.now()+nextDay, nextAction: 'world-review'});
     const {settings} = await q.life('planner', 'read');
     const configured = await q.life('planner', 'configure', {rev: settings.rev, model: 'fixture', enabled: true, automatic: false, confirmLocal: true});
     const before = audit.length; phase = layer+':planner';
     const planned = await q.life('planner', 'run', {kind: 'plan'});
     assert.equal(planned.result.status, 'proposed'); assert.equal(audit.length, before+1);
     state.sidecases.push({...packet(audit.at(-1)), channel: 'planner', result: planned.result.status});
     await q.life('planner', 'configure', {rev: configured.settings.rev, model: 'fixture', enabled: false, automatic: false});
    }
    if (layer === 'G' || layer === 'H') {
     // This is not a second cross-channel cache group. The QQ wire is dependent on its live route.
     phase = layer+':qq-owner';
     const r = await q.speakQQ(cases[0][2]);
     const tide = r.body.messages.filter(m => m.role === 'system' && getContent(m).startsWith('此刻的潮汐 ')).length;
     assert.equal(tide, 1, 'configured owner-channel tide exactly once');
     state.sidecases.push({...actual(r, 'cancel'), channel: 'qq-owner', tide, question: cases[0][2]});
    }
    return state;
   } finally {await q?.close();}
  }
  const definitions = [
   ['A', '裸模型；直接同一回环模型，只有当前输入'],
   ['B', '固定唯读 WhaleLife，原版默认人格，不带普通历史'],
   ['C', '同一 WhaleLife，换成合成千星人格'],
   ['D', 'C + 同一合成普通历史与合成非人声污染标记'],
   ['E0', '桥接对照，与 E 相同千星宿主、历史和账本；只暂停召回'],
   ['E', 'D + 千星统一账本与召回；未请求压缩/日记/海马模型'],
   ['F', 'E + 32K 第一人称压缩；列一次手动海马模型的实际请求（独立辅助）'],
   ['G', 'F + 显式生活预设；列主人 QQ 潮汐和隔离的生活规划实际请求（不是混给桌面）'],
   ['H', '固定候选及真实批量整理；可显式做同轮整理的对照，不是默认'],
  ];
  try {
   for (const [layer] of definitions) {
    if (layer === 'H' && (!candidate || candidatePin === sourcePin)) {groups.push({layer, status: 'pending', reason: '需要独立的治理固定提交'}); continue;}
    groups.push(await group(layer));
   }
   const notable = groups.map(g => g.cases ? {layer: g.layer, seeding: g.primingPosts, primingContinuations: g.primingContinuations ?? 0, maintenance: g.maintenance.map(x => x.kind),
    finalRequests: g.cases.length, observedBodyBytes: g.cases.map(x => x.bytes), recall: g.cases.filter(x => x.recallMentionsKey).map(x => x.id),
    ordinaryHistory: g.cases.filter(x => x.historyMentionsKey).map(x => x.id),
    semanticBackground: g.cases.map(x => ({case: x.id, markers: x.rows.filter(r => r.section === 'semantic-background').flatMap(r => r.markers)})), side: g.sidecases.map(x => [x.channel, x.bytes]),
    ordinaryBytes: g.cases.reduce((n, x) => n+x.bytes, 0), maintenanceBytes: g.maintenance.reduce((n, x) => n+x.bytes, 0),
    distinctParams: [...new Set(g.cases.map(x => JSON.stringify([x.request.model, x.request.temperature])))],
    contamination: g.cases.flatMap(c => c.rows.flatMap(r => r.noise)).filter((x, i, a) => a.indexOf(x) === i),
    duplicateFrames: g.cases[0].duplicateExactFrames} : g);
   assert.deepEqual(transportErrors, []);
   await writeFile(capture, JSON.stringify({schema: captureSchema, sourcePin, candidatePin, hostPin, definitions, groups}),
     {encoding: 'utf8', flag: 'wx'});
   console.log(JSON.stringify({ok: true, actual: process.platform, node: process.version, sourcePin, candidatePin, hostPin, provider: 'synthetic local', metadata, answers: 'unknown', usage: 'unknown', cache: 'unknown', cost: 'unknown',
      requests: audit.length, qqAcknowledgements: deliveries, notable}));
  } finally {
   for (const end of [...pending])await end().catch(() => {});
   for (const socket of qq.clients)socket.terminate();
   await new Promise(ok => qq.close(ok));
   server.closeAllConnections(); await new Promise(ok => server.close(ok));
   const exact = await realpath(stage); assert.equal(dirname(exact), tmp); assert.match(basename(exact), /^qx-semantic-wire-audit-/u);
   await rm(exact, {recursive: true, force: true, maxRetries: 8, retryDelay: 120});
  }

}

const op = (quote, text, kind, subject = 'owner', world = 'real', certainty = 'stated') =>
  ({action: 'create', quote, text, kind, subject, world, certainty});
const noop = {action: 'noop'};
function proposal(text, targets, additional = new Set()) {
 const target = word => targets.find(o => o.text.includes(word))?.slot;
 switch (seed.indexOf(text)) {
  case 0:return additional.has(seed[1]) ? noop : op('下周去湖边看白鹭', '千夏与千星约好下周去湖边看白鹭。', 'commitment', 'joint');
  case 1:{
   const n = target('看白鹭'); assert(n !== undefined || additional.has(seed[0]), 'missing grounded plan target');
   return n === undefined ? noop : {action: 'cancel', quote: '取消吧', target: n};}
  case 2:return additional.has(seed[3]) ? noop : op('我喜欢喝咖啡', '千夏喜欢喝咖啡。', 'preference');
  case 3:{
   const n = target('喝咖啡'); assert(n !== undefined || additional.has(seed[2]), 'missing grounded preference target');
   const next = op('现在改喝茶了', '千夏现在爱喝茶。', 'preference');
   return n === undefined ? next : {...next, action: 'revise', target: n};}
  case 6:return op('我好像已经完成了油画', '千夏还不确定油画是否完成。', 'event', 'owner', 'real', 'uncertain');
  case 7:return op('我梦到我拿到了金牌', '千夏梦见自己拿到了金牌。', 'event', 'owner', 'dream');
  case 8:return op('我朋友完成了壁画', '千夏的朋友完成了壁画。', 'event', 'third-party');
  case 9:return op('我完成了水彩画', '千夏完成了水彩画。', 'event');
  default:return noop;
 }
}
function foregroundProposal(body) {
 const frame = body.messages.find(m => m.role === 'system' && getContent(m).startsWith(meaningPrefix));
 if (!frame)return undefined;
 const {原话:source, 可改对象:targets} = JSON.parse(getContent(frame).split('\n').at(-1));
 assert.equal(source.发言者, 'owner'); assert.equal(source.内容, getContent(body.messages.at(-1)));
 assert(body.tools?.some(x => x.function.name === 'qx_organize_memory'));
 return proposal(source.内容, targets);
}
function batchReply(body) {
 const last = body.messages.at(-1);
 assert(body.messages.every(m => m.role === 'system') && !body.tools?.length);
 const {原话:sources, 可改对象:targets} = JSON.parse(getContent(last).split('\n').at(-1));
 const batch = new Set(sources.map(x => x.text));
 return JSON.stringify({results: sources.map(({slot, text, actor}) => {
   assert.equal(actor, 'owner');
   assert(seed.includes(text), 'fixture never adjudicates an unknown source');
   return {slot, operations: [proposal(text, targets, batch)]};
 })});
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))await run(process.argv.slice(2));
