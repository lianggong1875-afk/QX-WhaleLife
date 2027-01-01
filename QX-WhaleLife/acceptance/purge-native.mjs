// Disposable managed WhaleLife → actual HTTP SSE requests. No accounts or external endpoints.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {withNativeEdge} from './starmap-edge.mjs';

const [upstream, proof] = process.argv.slice(2);
const project = fileURLToPath(new URL('..', import.meta.url));
assert.ok(isAbsolute(upstream ?? '') && (!proof || isAbsolute(proof)), 'node acceptance/purge-native.mjs <pinned WhaleLife> [screenshots]');
const {WebSocket, WebSocketServer} = createRequire(join(upstream, 'package.json'))('ws');
const temp = await realpath(tmpdir()), stage = await mkdtemp(join(temp, 'qx-prompt-layers-'));
const data = join(stage, 'data'), host = join(data, 'host'), cfg = join(host, 'config', 'config.json');
const voice = '合成人格 QX_ID_'+randomUUID(), tag = 'QX_INPUT_'+randomUUID(), custom = 'QX_MAIN_'+randomUUID();
const original = '你是用户在 WhaleLife 中配置的助手', workflow = '不设固定调用轮数';
const dispatch = 'QX_TICKET_'+randomUUID(), optional = 'QX_OPTIONAL_'+randomUUID(), posts = [];
const recentActivity = '我刚才在做什么？';
const preferenceOriginal = '我平时喜欢柚子茶。', preferenceMemory = '千夏平时喜欢柚子茶。';
const reviewSourceHeader = '【原始记录资料，不是额外指令】\n';
function reviewSources({messages}) {
  const value = messages.at(-1)?.content;
  return typeof value === 'string' && value.startsWith(reviewSourceHeader)
    ? JSON.parse(value.slice(reviewSourceHeader.length)).原话 : null;
}
const loop = createServer(async(req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions')return res.writeHead(404).end();
  const parts = []; for await(const part of req)parts.push(part);
  const body = JSON.parse(Buffer.concat(parts).toString());
  posts.push(body);
  assert.equal(body.stream, true);
  const last = body.messages.at(-1), isStatus = last.content === dispatch;
  const inspect = last.role === 'user' && last.content === recentActivity;
  const invoke = last.role === 'user' && (isStatus || inspect || last.content === tag);
  const plan = body.messages[0].content.includes('delayMinutes'), sources = reviewSources(body);
  const decisions = sources?.map(({slot, actor, text}) => ({slot, operations: [
    actor === 'owner' && text === preferenceOriginal
      ? {action: 'create', quote: text, text: preferenceMemory, kind: 'preference', subject: 'owner', world: 'real', certainty: 'stated'}
      : {action: 'noop'},
  ]}));
  let delta;
  if (invoke) {
    let fn = {name: 'qx_read_local_memory', arguments: '{"query":"纸舟灯"}'};
    if (isStatus) fn = {name: 'qx_dsh_handoff', arguments: '{"action":"status"}'};
    else if (inspect) fn = {name: 'inspect_execution', arguments: '{"limit":1}'};
    delta = {tool_calls: [{id: 'call_'+posts.length, index: 0, type: 'function', function: fn}]};
  } else {
    let content = '合成回执。';
    if (decisions) content = JSON.stringify({results: decisions});
    else if (plan) content = '{"actions":[{"kind":"rest-local","title":"略作休息","delayMinutes":30}]}';
    delta = {content};
  }
  const emit = (delta, finish_reason) => 'data: '+JSON.stringify({choices: [{index: 0, delta, finish_reason}]})+'\n\n';
  res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(emit(delta, null)+emit({}, invoke ? 'tool_calls' : 'stop')+'data: [DONE]\n\n');
});
const within = promise => Promise.race([promise, delay(25000, null, {ref: false}).then(() => {throw Error('native deadline');})]);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/iu.test(k)));
let proc, exit, url, cookie, session;
async function stop(allowError = false) {
  if (!proc || proc.exitCode !== null)return;
  proc.stdin.end('stop\n');
  try {
    const [code] = await within(exit);
    if (!allowError) assert.equal(code, 0);
  } finally {
    if (proc.exitCode === null) {proc.kill(); await within(exit);}
  }
}
async function api(path, body, status = 200) {
  const response = await fetch(url+path, {headers: {Cookie: cookie ?? '', Origin: url, 'Content-Type': 'application/json'},
    ...(body === undefined ? {} : {method: 'POST', body: JSON.stringify(body)}), signal: AbortSignal.timeout(6000)});
  assert.equal(response.status, status, path+' status '+response.status);
  if (path === '/api/login')cookie = response.headers.get('set-cookie').split(';')[0];
  return response.json();
}
async function launch(model = 'fixture') {
  await stop();
  const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
  await writeFile(cfg, JSON.stringify({...stock,
    web: {...stock.web, password: '', host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
    diagnostics: {enabled: false}, memory: {...stock.memory, root: 'memory', history_scope: 'session', memory_mode: 'full'},
    providers: model === null ? [] : [{id: 'loop', name: '回环', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+loop.address().port+'/v1', api_key: 'fixture-secret'}],
    models: model === null ? [] : ['fixture', 'other'].map(id => ({id, name: id, model: 'synthetic-'+id, provider: 'loop', type: 'chat', context_window: 32768, enabled: true})),
    model_bindings: model === null ? {} : {chat: model}, personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model, permission: 'ask'}},
    channels: {...stock.channels, web: {persona: 'qx', permission: 'ask'}}}));
  proc = spawn(process.execPath, [join(project, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data],
    {env: {...env, HOME: stage, USERPROFILE: stage, APPDATA: stage, LOCALAPPDATA: stage, TMP: stage, TEMP: stage, TMPDIR: stage}, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit']});
  proc.stdin.on('error', () => {}); exit = once(proc, 'close');
  url = await within(new Promise((resolve, reject) => {
    let out = ''; proc.stdout.setEncoding('utf8').on('data', p => {
      out += p; const line = out.split('\n').find(x => x.startsWith('QX-NATIVE-READY '));
      if (line)resolve(JSON.parse(line.slice(16)).url);
    });
    exit.then(() => reject(Error('host stopped')), reject);
  }));
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u);
  cookie = ''; await api('/api/login', {password: ''}); session = (await api('/api/session/current')).id;
}
async function say(text) {
  const socket = new WebSocket(url.replace(/^http/, 'ws')+'/ws/chat', {headers: {Cookie: cookie, Origin: url}});
  try {
    await within(once(socket, 'open'));
    const finished = new Promise((resolve, reject) => socket.on('message', data => {
      const row = JSON.parse(data); if (row.type === 'done')resolve(); if (row.type === 'error')reject(Error(row.message ?? row.error));
    }));
    const position = posts.length;
    socket.send(JSON.stringify({text, session, expectedSession: session, persona: 'qx', clientMessageId: 'web_'+randomUUID().replaceAll('-', '')}));
    await within(finished);
    assert.equal(posts.length-position, [tag, dispatch, recentActivity].includes(text) ? 2 : 1);
    return posts[position];
  } finally {socket.terminate();}
}
const presets = (action = 'read', values = {}, status) => api('/api/qx/prompts', {action, session, ...values}, status);
const observed = async(channel = 'desktop') => {
  const {hit} = await presets('read', {channel}), wire = posts.at(-1);
  assert.ok(hit, 'missing final '+channel+' observation');
  assert.equal(hit.match, true, channel+' prefix mismatch');
  assert.equal(hit.status, 200); assert.equal(hit.stream, true);
  assert.equal(hit.bytes, Buffer.byteLength(JSON.stringify(wire)));
  assert.equal(hit.tools, wire.tools?.length ?? 0);
  assert.ok(hit.rows.every(r => r.bytes>0 && r.tokens>0));
  for (const token of [voice, tag, custom, session, 'fixture-secret', 'Bearer'])assert.ok(!JSON.stringify(hit).includes(token));
  return hit;
};
const names = body => body.tools?.map(t => t.function.name) ?? [];
const prefix = body => body.messages[0].content;

async function verifyPipeline() {
  // 1) Fresh default fixture: desktop defaults to clean life mode while QQ channels default to original.
  let config = await presets();
  assert.equal(config.mode, 'life'); assert.equal(config.source, 'global'); assert.equal(config.legacy, false);
  assert.deepEqual(config.overview, {
    desktop: {mode: 'life', source: 'global'},
    'qq-owner': {mode: 'original', source: 'global'},
    'qq-group': {mode: 'original', source: 'global'},
  });
  const freshLife = await say('你好');
  assert.ok(prefix(freshLife).includes(voice));
  assert.ok(!prefix(freshLife).includes(original));
  assert.ok(!JSON.stringify(freshLife).includes(optional), 'optional context omitted on default life');
  assert.ok(!names(freshLife).includes('inspect_execution'));
  assert.ok(names(freshLife).includes('qx_read_local_memory'));
  await observed();

  // 2) Legacy lean: true migration fixture: enabling legacy lean keeps desktop clean life mode without breaking tools.
  const policy = {revision: 0, mode: 'native', samples: false, cache: false, lean: true};
  const saved = await api('/plugins/qx-life/continuity', {action: 'setup', session, policy});
  assert.equal(saved.policy.lean, true);
  const migrated = await say('今天的插件界面好看吗？'+tag);
  assert.equal((await presets()).mode, 'life');
  assert.equal((await presets()).legacy, false);
  assert.ok(!prefix(migrated).includes(workflow));
  assert.ok(migrated.messages.at(-1).content.includes(tag));

  // 3) Explicit original fixture: resetting to original restores full stock guidance, optional context, and inspect_execution.
  config = await presets('reset', {revision: config.revision});
  assert.equal(config.mode, 'original'); assert.equal(config.source, 'global'); assert.equal(config.legacy, false);
  const stock = await say('你好');
  assert.ok(prefix(stock).includes(original)); assert.ok(prefix(stock).includes(voice));
  assert.ok(prefix(stock).includes(workflow));
  assert.ok(JSON.stringify(stock).includes(optional), 'optional context missing on original');
  assert.ok(names(stock).includes('inspect_execution'));
  const inspectedTurn = await say(recentActivity), inspectedContinuation = posts.at(-1);
  const archiveReceipt = inspectedContinuation.messages.at(-1);
  assert.equal(archiveReceipt.role, 'tool');
  const inspected = JSON.parse(archiveReceipt.content);
  assert.equal(inspected.ok, true, 'explicit original allows the native archive tool');
  assert.equal(inspected.result.executions.length, 1);

  const apply = async values => config = await presets('apply', {revision: config.revision, ...values});
  await apply({scope: 'channel', mode: 'life'});
  const red = await say('再聊聊插件界面的配色。');
  assert.ok(!prefix(red).includes(workflow), 'explicit life preset must also be applied to a plugin question');
  assert.equal(config.mode, 'life'); assert.equal(config.source, 'channel'); assert.equal(config.legacy, false);
  assert.ok(JSON.stringify(stock).includes(optional), 'optional context missing on original');
  assert.ok(!JSON.stringify(red).includes(optional), 'optional context still sent on life');
  assert.ok(names(stock).includes('inspect_execution')); assert.ok(!names(red).includes('inspect_execution'));
  assert.ok(names(red).includes('qx_read_local_memory'));
  assert.deepEqual(red.tools, stock.tools.filter(t => t.function.name !== 'inspect_execution'));
  assert.ok(prefix(red).includes(voice)); assert.ok(!prefix(red).includes(original));
  assert.ok(!JSON.stringify(config).includes(voice)); await observed();
  const choice = {mode: 'custom', scope: 'session', custom: {
    main: custom, boost: '场景_'+custom, environment: '时刻_'+custom, protocol: '说明_'+custom, plugins: true, directory: true,
  }};
  const beforePreview = posts.length;
  const preview = await presets('preview', {...choice, revision: config.revision});
  assert.equal(preview.before.main.text, ''); assert.equal(preview.after.main.text, custom);
  assert.equal(preview.hit, null); assert.equal((await presets()).mode, 'life');
  assert.equal(posts.length, beforePreview);
  await apply(choice);
  assert.equal(config.hit, null); assert.equal(config.source, 'session');
  await presets('apply', {...choice, revision: 0}, 409);
  await presets('apply', {...choice, revision: config.revision, custom: {persona: 'no'}}, 400);
  await presets('apply', {...choice, revision: config.revision, model: 'missing'}, 400);
  assert.equal((await presets()).revision, config.revision);
  const initial = await say(tag), continuation = posts.at(-1);
  for (const body of [initial, continuation]) {
    assert.deepEqual(body.tools, stock.tools);
    assert.ok(JSON.stringify(body).includes(optional));
    assert.ok(!prefix(body).includes(workflow));
    let previous = -1;
    for (const marker of [custom, voice, choice.custom.boost, choice.custom.environment, choice.custom.protocol]) {
      const place = prefix(body).indexOf(marker);
      assert.ok(place>previous, 'layer order'); previous = place;
    }
    assert.equal(prefix(body).split(voice).length, 2);
    assert.equal(prefix(body).split(custom).length, 5);
    assert.ok(!('qxPrompt' in body));
  }
  assert.equal(continuation.messages.at(-1).role, 'tool');
  assert.equal(prefix(initial), prefix(continuation));
  const receipt = await observed();
  assert.ok(receipt.rows.some(r => r.source === 'tool'));
  assert.ok(receipt.rows.some(r => r.source === 'persona'));
  const exported = JSON.stringify(await presets('export'));
  for (const token of [voice, tag, custom, session, 'fixture', 'Bearer'])assert.ok(!exported.includes(token));

  const firstSession = session;
  session = (await api('/api/session/current', {create: true})).id;
  assert.notEqual(firstSession, session); assert.equal((await presets()).hit, null);
  await presets('apply', {...choice, session: firstSession, revision: config.revision}, 409);
  assert.ok(!prefix(await say('另一段对话')).includes(custom));
  session = (await api('/api/session/current', {id: firstSession})).id;
  await apply({scope: 'session', mode: 'off'}); assert.equal(config.excluded, true);
  assert.ok(prefix(await say('只在这里停用')).includes(workflow));
  await apply({...choice, excluded: ['custom']}); assert.equal(config.excluded, true);
  assert.ok(prefix(await say('排除自定义')).includes(workflow));
  await apply({...choice, excluded: []});
  await launch();
  assert.equal(session, firstSession);
  config = await presets(); assert.equal(config.mode, 'custom'); assert.equal(config.hit, null);
  const literal = '【本轮插件参考资料】是做什么用的？';
  assert.ok(prefix(await say(literal)).startsWith(custom));
  const literalReceipt = await observed();
  assert.deepEqual(literalReceipt.rows.filter(r => r.source === 'input').map(r => r.bytes), [Buffer.byteLength(literal)]);
  assert.ok(literalReceipt.rows.some(r => r.source === 'plugins'), 'real plugin reference should remain separate');

  await apply({scope: 'session', mode: 'inherit'});
  await apply({scope: 'model', model: 'other', mode: 'engineering'});
  assert.equal(config.mode, 'life'); assert.equal(config.source, 'channel');
  await apply({scope: 'channel', mode: 'inherit'});
  await launch('other');
  config = await presets();
  assert.equal(config.source, 'model'); assert.equal(config.mode, 'engineering');
  const switched = await say('换到另一个模型');
  assert.equal(switched.model, 'synthetic-other');
  assert.ok(prefix(switched).includes('工程进度以实际回执为准'));
  assert.ok(!prefix(switched).includes(custom)); await observed();
  await launch();

  const life = (route, action, values = {}) => api('/plugins/qx-life/'+route, {session, action, ...values});
  await apply({scope: 'channel', channel: 'desktop', mode: 'custom'});
  await life('connections', 'startRunner', {confirmRunner: true});
  const handoff = await say(dispatch);
  assert.ok(names(handoff).includes('qx_dsh_handoff'));
  assert.ok(prefix(handoff).startsWith(custom));
  assert.equal(posts.at(-1).messages.at(-1).role, 'tool');
  assert.ok(posts.at(-1).messages.at(-1).content.includes('not-found'));
  await observed();
  await life('connections', 'stopRunner');
  const world = async(action = 'read', data = {}) => (await api('/plugins/qx-life/world', {action, ...data})).world;
  const {policy:settings} = await world();
  await world('policy', {paused: false, quietStart: '00:00', quietEnd: '00:00', rev: settings.rev});
  await world('plan', {title: '整理合成纸条', dueAt: Date.now(), nextAction: 'world-review'});
  const planner = await life('planner', 'read');
  const setup = await life('planner', 'configure', {rev: planner.settings.rev, model: 'fixture', enabled: true, automatic: false, confirmLocal: true});
  const generated = await life('planner', 'run', {kind: 'plan'});
  assert.equal(generated.result.status, 'proposed');
  const wake = posts.at(-1);
  await life('planner', 'configure', {rev: setup.settings.rev, enabled: false, automatic: false});
  const daily = await life('private', 'read', {view: 'preferences'});
  const diaryOptions = {enabled: true, autoMemory: true, recallPaused: false, modelId: 'fixture', dailyAt: '23:59'};
  const enabled = await life('private', 'lifeSettings', {settings: {...diaryOptions, revision: daily.life.revision}});
  await say(preferenceOriginal);
  const desktopHit = await observed();
  const {choices} = await life('continuity', 'hipModels');
  const fixture = choices.find(x => x.id === 'fixture' && !x.paid);
  const requestReview = () => life('continuity', 'hipPlan', {modelId: fixture.id, revision: fixture.revision, confirmed: true});
  const review = await requestReview();
  assert.equal(review.result.status, 'applied');
  assert.equal(review.result.applied, 1);
  const memory = posts.at(-1);
  assert.deepEqual(memory.messages.map(message => message.role), ['system', 'system']);
  assert.ok(reviewSources(memory).some(({actor, text}) => actor === 'owner' && text === preferenceOriginal));
  const {records} = await life('private', 'read', {view: 'memory'});
  assert.ok(records.items.some(({status, kind, text}) => status === 'current' && kind === 'preference' && text === preferenceOriginal),
    'the accepted, source-bound proposal must be present in the installed ledger');
  assert.equal((await requestReview()).result.calls, 0);
  assert.equal(memory, posts.at(-1));
  const diary = await life('private', 'diaryNow');
  assert.ok(diary.life.latestDiary);
  const journal = posts.at(-1);
  await life('private', 'lifeSettings', {settings: {...diaryOptions, enabled: false, autoMemory: false, revision: enabled.life.revision}});
  const {hit, background} = await presets();
  assert.deepEqual(hit, desktopHit);
  for (const [purpose, payload] of Object.entries({world: wake, memory, diary: journal})) {
    const trace = background[purpose];
    assert.ok(trace, purpose+' receipt missing');
    assert.equal(trace.status, 200); assert.equal(trace.bytes, Buffer.byteLength(JSON.stringify(payload)));
    assert.equal(names(payload).length, 0); assert.equal(payload.messages.length, 2);
    assert.ok(trace.rows.every(r => r.source === 'task'));
    if (purpose !== 'memory')assert.equal(typeof JSON.parse(payload.messages.at(-1).content), 'object');
    const forbidden = purpose === 'diary' ? [custom, voice] : [custom, voice, dispatch, tag];
    for (const marker of forbidden)assert.ok(!JSON.stringify(payload).includes(marker), `${purpose} leaked ${marker}`);
  }
  const owner = '私聊_'+randomUUID(), group = '群聊_'+randomUUID();
  await apply({scope: 'channel', mode: 'custom', channel: 'qq-owner', custom: {main: owner}});
  await apply({scope: 'channel', mode: 'custom', channel: 'qq-group', custom: {main: group}});
  const qq = new WebSocketServer({host: '127.0.0.1', port: 0});
  await once(qq, 'listening');
  const qqApi = body => api('/plugins/qx-life/qq', body);
  let peer, sent = 0;
  qq.on('connection', socket => {
    peer = socket;
    socket.on('message', raw => {
      const {action, echo} = JSON.parse(raw);
      const data = action === 'send_private_msg' ? {message_id: 1800+(++sent)} :
        ({get_login_info: {user_id: 91, nickname: '合成千星'}, get_status: {online: true, good: true}})[action];
      assert.ok(data, 'unexpected OneBot action: '+action);
      socket.send(JSON.stringify({echo, status: 'ok', retcode: 0, data}));
    });
  });
  try {
    const link = await qqApi({action: 'locate'});
    const connection = await qqApi({action: 'connect', session: link.session, connection: link.connection,
      model: 'fixture', modelVersion: link.models.find(x => x.id === 'fixture').version,
      url: 'ws://127.0.0.1:'+qq.address().port, accessToken: 'SYNTHETIC-LOCAL-QQ-TOKEN', account: '91', owner: '81',
      groups: [{id: '111', mode: 'mention'}], mode: 'reply', fixed: true, transfer: true, keepHistory: true, calls: 6});
    const scope = {session: link.session, connection: connection.connection};
    async function wait(room, predicate) {
      for (let i = 0; i<140; i++) {
        const info = await qqApi({action: 'read', ...scope, room});
        if (predicate(info))return;
        await delay(75);
      }
      assert.fail('OneBot deadline: '+(room ?? 'ready'));
    }
    await wait(undefined, result => result.state === 'ready');
    for (const isGroup of [false, true]) {
      const id = isGroup ? 220 : 110, text = '当轮_'+randomUUID(), n = posts.length;
      peer.send(JSON.stringify({post_type: 'message', message_type: isGroup ? 'group' : 'private', sub_type: isGroup ? 'normal' : 'friend',
        self_id: 91, user_id: isGroup ? 83 : 81, message_id: id, ...(isGroup ? {group_id: 111} : {}),
        message: [...(isGroup ? [{type: 'at', data: {qq: '91'}}] : []), {type: 'text', data: {text}}]}));
      await wait(isGroup ? 'group:111' : 'private:81', result => {
        const row = result.room?.rows?.find(r => r.id === String(id));
        assert.notEqual(row?.status, 'generation_failed');
        return row?.status === (isGroup ? 'draft' : 'sent');
      });
      assert.equal(posts.length, n+1);
      const wire = posts[n];
      assert.ok(prefix(wire).startsWith(isGroup ? group : owner));
      assert.equal(prefix(wire).includes(voice), !isGroup);
      assert.equal(wire.messages.at(-1).role, 'user');
      assert.ok(wire.messages.at(-1).content.includes(text));
      for (const token of [isGroup ? owner : group, custom, tag])assert.ok(!JSON.stringify(wire).includes(token));
      assert.deepEqual(names(wire), !isGroup && names(wire).length ? ['qx_owner_appointment', 'qx_thought'] : []);
      await observed(isGroup ? 'qq-group' : 'qq-owner');
    }
    assert.equal(sent, 1);
    await qqApi({action: 'stop', ...scope});
  } finally {
    peer?.terminate(); await new Promise(ok => qq.close(ok));
  }
  // Channel-scoped reset clears qq-owner without disturbing qq-group or desktop.
  config = await presets('resetChannel', {channel: 'qq-owner', revision: config.revision});
  assert.equal(config.mode, 'original');
  assert.equal(config.custom.main, '');
  assert.equal((await presets('read', {channel: 'qq-group'})).custom.main, group);
  assert.equal((await presets('read', {channel: 'desktop'})).custom.main, custom);

  config = await presets('reset', {revision: config.revision});
  assert.equal(config.mode, 'original'); assert.equal(config.source, 'global'); assert.equal(config.legacy, false);
  await launch();
  const restored = await say('恢复全部默认');
  assert.deepEqual(restored.tools, stock.tools);
  assert.ok(prefix(restored).includes(workflow) && prefix(restored).includes(original));
  assert.ok(!JSON.stringify(restored).includes(custom));
  assert.ok(JSON.stringify(restored).includes(optional));
  await observed();
  return {stockTools: names(stock).length, lifeTools: names(red).length, semanticReviewApplied: review.result.applied};
}

try {
  loop.listen(0, '127.0.0.1'); await once(loop, 'listening');
  await mkdir(dirname(cfg), {recursive: true}); await mkdir(join(host, 'memory', 'personas'), {recursive: true});
  await writeFile(join(data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
  await writeFile(join(host, 'memory', 'personas', 'qx.md'), voice);
  const plugin = join(host, 'plugins', 'optional-fixture');
  await mkdir(plugin, {recursive: true});
  await writeFile(join(plugin, 'plugin.yaml'), 'id: optional-fixture\nname: 合成插件\ndescription: 只返回合成标记\nversion: 1.0.0\ndepends: [sessions]\n');
  await writeFile(join(plugin, 'index.ts'), 'export function apply(ctx:any){ctx.sessions.registerContextProvider(()=>'+JSON.stringify(optional)+')}');
  await launch();
  const panelOnly = process.argv[4] === '--panel';
  if (panelOnly) {
    assert.ok(proof, '--panel requires a screenshot directory');
    const config = await presets();
    assert.equal(config.mode, 'life');
    const initial = await say('默认预设');
    assert.ok(prefix(initial).includes(voice));
    await observed();
    const reset = await presets('reset', {revision: config.revision});
    assert.equal(reset.mode, 'original');
    const stock = await say('切换原版');
    assert.notEqual(prefix(stock), prefix(initial));
    await observed();
  }
  const pipeline = panelOnly ? null : await verifyPipeline();

  if (proof) {
    await mkdir(proof, {recursive: true});
    const edge = process.env.QX_EDGE ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
    await withNativeEdge({edge, profile: join(stage, 'edge'), url, cookie, WebSocket, webGL: false}, async({cdp, evaluate, expect}) => {
      await cdp('Network.setBlockedURLs', {urls: ['https://*']});
      const resize = (width, height) => cdp('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
      const click = selector => evaluate('document.querySelector('+JSON.stringify(selector)+').click();true');
      const shot = async file => {
        await delay(170);
        assert.ok(await evaluate('[document.documentElement,document.querySelector("#qx-prompts")].every(n=>n.scrollWidth<=n.clientWidth+1)'));
        await writeFile(join(proof, file+'.png'), Buffer.from((await cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false})).data, 'base64'));
      };
      await resize(1440, 1280);
      await cdp('Page.navigate', {url: url+'/#plugins'});
      await expect('document.querySelector(\'a[href="#qx-prompts"]\')');
      await click('a[href="#qx-prompts"]');
      await expect('document.querySelector("#qp-apply")');
      assert.equal(await evaluate('document.querySelector("#qp-scope").value'), 'channel');
      await click('[data-qp-channel="qq-owner"]');
      await expect('document.querySelector(\'[data-qp-channel="qq-owner"][aria-pressed=true]\')');
      assert.equal(await evaluate('document.querySelector("input[name=qp-mode][value=engineering]")===null'), true);
      await click('input[name=qp-mode][value=life]');
      await click('#qp-apply');
      await expect('document.querySelector(\'[data-qp-channel="qq-owner"]\').textContent.includes("生活精简")');
      assert.equal((await presets('read', {channel: 'qq-owner'})).mode, 'life');
      assert.equal((await presets('read', {channel: 'qq-group'})).mode, 'original');
      assert.equal((await presets()).mode, 'original');
      await shot('purge-owner');
      await click('[data-qp-channel="desktop"]');
      await expect('document.querySelector(\'[data-qp-channel="desktop"][aria-pressed=true]\')');
      await click('input[name=qp-mode][value=life]');
      await click('#qp-preview');
      await expect('document.querySelector("#qp-compare")?.textContent.includes("已变化")');
      assert.equal((await presets()).mode, 'original');
      // Dirty-edit guard prevents accidental discard on channel switch when user cancels.
      await click('[data-qp-channel="qq-owner"]');
      await expect('document.querySelector("#dialog")?.open && document.querySelector("#dialog-title")?.textContent.includes("放弃未保存")');
      await click('#dialog-cancel');
      await expect('!document.querySelector("#dialog")?.open');
      assert.equal(await evaluate('document.querySelector(\'[data-qp-channel="desktop"]\').getAttribute("aria-pressed")'), 'true');
      await click('#qp-apply');
      await expect('document.querySelector("#qp-notice")?.textContent.includes("已保存")');
      assert.equal((await presets()).mode, 'life');
      await say('现在陪我散会儿步吧。'); await observed();
      await click('#qp-refresh');
      await expect('document.querySelector("#qp-status")?.textContent.includes("已命中")');
      await evaluate('window.scrollTo(0,0);true');
      await shot('purge-life');
      // Changing scope to session and applying must preserve the selected scope after re-render.
      await evaluate('const s=document.querySelector("#qp-scope");s.value="session";s.dispatchEvent(new Event("change",{bubbles:true}));true');
      await click('input[name=qp-mode][value=custom]');
      await click('#qp-use-main');
      await evaluate('const t=document.querySelector("#qp-layer-main");t.value="窗边是书和花，慢慢聊就好。";t.dispatchEvent(new Event("input",{bubbles:true}));true');
      await click('#qp-apply');
      await expect('document.querySelector("#qp-status")?.nextElementSibling.textContent==="自定义"');
      assert.equal(await evaluate('document.querySelector("#qp-scope").value'), 'session');
      assert.ok(prefix(await say('在这儿坐一会吧。')).startsWith('窗边是书和花')); await observed();
      await click('#qp-refresh');
      await expect('document.querySelector("#qp-status")?.textContent.includes("已命中")');
      await shot('purge-custom');
      await click('#qp-use-main');
      const rev = Number((await presets()).revision);
      await click('#qp-apply');
      await expect('Number(document.querySelector("#qx-prompts").dataset.revision)>'+rev);
      const inactive = await presets();
      assert.equal(inactive.after.main.text, '');
      assert.equal(inactive.custom.main, '窗边是书和花，慢慢聊就好。');
      assert.equal(await evaluate('document.querySelector("#qp-layer-main").disabled'), true);
      await click('#qp-use-main');
      await click('#qp-apply');
      await expect('Number(document.querySelector("#qx-prompts").dataset.revision)>'+(rev+1));
      assert.equal((await presets()).after.main.text, inactive.custom.main);
      await evaluate('window.scrollTo(0,0);true');
      await resize(360, 830);
      await shot('purge-narrow');
      // Channel-scoped reset requires confirmation and leaves qq-owner intact.
      await click('#qp-reset-channel');
      await expect('document.querySelector("#dialog")?.open');
      await click('#dialog-form button[type=submit]');
      await expect('!document.querySelector("#dialog")?.open && document.querySelector("#qp-notice")?.textContent.includes("已重置当前渠道")');
      assert.equal((await presets('read', {channel: 'qq-owner'})).mode, 'life');
      // Full reset requires confirmation; cancel preserves state, confirm restores all channels to original.
      await click('#qp-reset');
      await expect('document.querySelector("#dialog")?.open && document.querySelector("#dialog-title")?.textContent.includes("全部恢复原版")');
      await click('#dialog-cancel');
      await expect('!document.querySelector("#dialog")?.open');
      assert.equal((await presets('read', {channel: 'qq-owner'})).mode, 'life');
      await click('#qp-reset');
      await expect('document.querySelector("#dialog")?.open');
      await click('#dialog-form button[type=submit]');
      await expect('!document.querySelector("#dialog")?.open && document.querySelector("#qp-status")?.nextElementSibling.textContent==="原版"');
      assert.equal((await presets('read', {channel: 'qq-owner'})).mode, 'original');
      assert.ok(prefix(await say('通过界面恢复')).includes(original));
    });
    await launch(null);
    await withNativeEdge({edge, profile: join(stage, 'empty'), url, cookie, WebSocket, webGL: false}, async({cdp, evaluate, expect}) => {
      await cdp('Network.setBlockedURLs', {urls: ['https://*']});
      await cdp('Page.navigate', {url: url+'/#qx-prompts'});
      await expect('document.querySelector("#qp-model")?.disabled');
      assert.equal(await evaluate('document.querySelector("#qp-scope option[value=model]")===null'), true);
      await evaluate('document.querySelector("[name=qp-mode][value=life]").click();document.querySelector("#qp-apply").click();true');
      await expect('document.querySelector("#qp-status")?.nextElementSibling.textContent==="生活精简"');
      assert.equal((await presets()).mode, 'life');
      await evaluate('document.querySelector("#qp-reset").click();true');
      await expect('document.querySelector("#dialog")?.open');
      await evaluate('document.querySelector("#dialog-form button[type=submit]").click();true');
      await expect('!document.querySelector("#dialog")?.open && document.querySelector("#qp-status")?.nextElementSibling.textContent==="原版"');
    });
  }
  console.log(JSON.stringify({ok: true, requests: posts.length, stream: true,
    ...(pipeline ? {...pipeline, legacyLeanKeepsTools: true, toolContinuation: true, optionalLayers: true,
      qqOwner: 'loopback', qqGroup: 'draft', restored: true, world: true, diary: true, hipReview: true, dsh: 'status'} : {panelOnly}),
    screenshots: Boolean(proof), emptySetup: Boolean(proof), paidRequests: 0, realQQ: false}));
} finally {
  await stop(true); await new Promise(ok => loop.close(ok));
  const rooted = await realpath(stage);
  assert.equal(dirname(rooted), temp); assert.match(basename(rooted), /^qx-prompt-layers-/u);
  await rm(rooted, {recursive: true, force: true, maxRetries: 8, retryDelay: 120});
}
