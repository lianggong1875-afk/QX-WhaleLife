// Independent QX-WhaleLife quality harness: real pinned host + loopback model + loopback OneBot.
// This file is test-only. It never connects to a real QQ account or a paid model.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isAbsolute } from 'node:path';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const TERMINAL = ['sent', 'observed', 'draft', 'not_sent', 'uncertain', 'noted', 'actions_only', 'generation_failed'];

function sse(payload) {
  return 'data: ' + JSON.stringify(payload) + '\n\n';
}

export async function openFixture({ upstream, product, options = {} }) {
  if (!isAbsolute(upstream) || !isAbsolute(product)) throw Error('upstream and product must be absolute');
  const account = options.account ?? 810;
  const owner = options.owner ?? 811;
  const token = 'SYNTHETIC_INDEPENDENT_QQ_TOKEN_2026';
  const tag = options.tag ?? 'ind';
  const baseTemp = await realpath(tmpdir());
  const stage = await mkdtemp(join(baseTemp, 'qx-independent-' + tag + '-'));
  const data = join(stage, 'data');
  const host = join(data, 'host');
  const config = join(host, 'config');
  await mkdir(join(host, 'memory', 'personas'), { recursive: true });
  await mkdir(config, { recursive: true });

  const { WebSocket, WebSocketServer } = createRequire(join(upstream, 'package.json'))('ws');
  const state = {
    stage, data, host, config, account, owner, token,
    posted: [], talk: [], webReplies: [], failures: [], lifecycle: [],
    child: null, exited: null, url: null, cookie: null, session: null, connection: null, wireId: 9000,
    peer: null, sockets: new Set(), gatewayCalls: [], gatewayOptions: {},
    providerOptions: {}, closed: false,
  };

  // ---------- synthetic OpenAI-compatible provider (loopback only) ----------
  const loop = createServer(async (req, res) => {
    if (req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
    try {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      const index = state.posted.length;
      state.posted.push(body);
      const firstResponse = () => {
        if (Array.isArray(body.tools) && body.tools.some(t => t.function?.name === 'qx_owner_appointment')) return 'ok';
        return '合成回执。';
      };
      let spec;
      try {
        spec = await (state.providerOptions.handler ?? (() => ({ content: firstResponse() })))(body, index);
      } catch (error) {
        state.failures.push('provider handler: ' + (error?.stack ?? error));
        res.writeHead(422).end();
        return;
      }
      if (spec?.reject) {
        state.failures.push('provider rejected: ' + spec.reject);
        res.writeHead(422).end();
        return;
      }
      if (spec?.status && spec.status !== 200) { res.writeHead(spec.status).end(); return; }
      const content = typeof spec?.content === 'string' ? spec.content : '';
      const reasoning = typeof spec?.reasoning === 'string' ? spec.reasoning : '';
      let delta = spec?.tool ? {
        tool_calls: [{
          index: 0, id: spec.tool.id ?? ('call_ind_' + index), type: 'function',
          function: { name: spec.tool.name, arguments: typeof spec.tool.args === 'string' ? spec.tool.args : JSON.stringify(spec.tool.args ?? {}) },
        }],
        ...(content ? { content } : {}),
      } : { content };
      const finish = spec?.tool ? 'tool_calls' : (spec?.finish ?? 'stop');
      const chunks = [];
      if (reasoning) chunks.push(sse({ model: body.model, choices: [{ index: 0, delta: { reasoning_content: reasoning }, finish_reason: null }] }));
      chunks.push(sse({ model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] }));
      chunks.push('data: [DONE]\n\n');
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(chunks.join(''));
    } catch (error) {
      state.failures.push('provider server: ' + (error?.stack ?? error));
      try { res.writeHead(500).end(); } catch {}
    }
  });
  loop.listen(0, '127.0.0.1');
  await once(loop, 'listening');
  const providerPort = loop.address().port;

  // ---------- synthetic OneBot v11 websocket (loopback only) ----------
  const gateway = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  gateway.on('connection', (socket, req) => {
    if (req.headers.authorization !== 'Bearer ' + token) {
      state.gatewayCalls.push({ unauthorized: true });
      socket.close(1008, 'unauthorized');
      return;
    }
    state.peer = socket;
    state.sockets.add(socket);
    socket.on('close', () => { state.sockets.delete(socket); if (state.peer === socket) state.peer = null; });
    socket.on('message', async frame => {
      let r;
      try { r = JSON.parse(String(frame)); } catch { return; }
      const action = r.action;
      const entry = { action, params: r.params, echo: r.echo, at: Date.now() };
      state.gatewayCalls.push(entry);
      const opts = state.gatewayOptions;
      let data;
      if (action === 'get_login_info') {
        data = { user_id: opts.accountOverride ?? account, nickname: '合成千星' };
      } else if (action === 'get_status') {
        data = { online: opts.statusOnline ?? true, good: opts.statusGood ?? true };
      } else if (action === 'send_private_msg' || action === 'send_group_msg') {
        state.talk.push({ ...r, at: Date.now() });
        try {
          const decision = await (opts.onSend ? opts.onSend(r, state.talk.length) : 'ok');
          if (decision === 'drop') return; // never acknowledge this frame
          if (decision === 'failed') {
            socket.send(JSON.stringify({ echo: r.echo, status: 'failed', retcode: 1200, data: null }));
            return;
          }
          if (decision === 'close') { socket.close(); return; }
          if (decision && typeof decision === 'object' && decision.data) data = decision.data;
          else data = { message_id: (opts.firstMessageId ?? 7000) + state.talk.length - 1 };
        } catch (error) {
          state.failures.push('gateway onSend: ' + (error?.stack ?? error));
          return;
        }
      } else data = null;
      try { socket.send(JSON.stringify({ echo: r.echo, status: 'ok', retcode: 0, data })); } catch {}
    });
  });
  gateway.on('error', error => state.failures.push('gateway: ' + error.message));
  await new Promise(resolve => gateway.once('listening', resolve));
  const gatewayPort = gateway.address().port;
  const origin = 'http://127.0.0.1:' + providerPort;

  // ---------- host process ----------
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC|TEMP|TMP|TMPDIR)$/iu.test(key)));
  async function launch() {
    const started = performance.now();
    const startedAt = Date.now();
    state.child = spawn(process.execPath, [join(product, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data], {
      env: { ...cleanEnv, HOME: stage, USERPROFILE: stage, APPDATA: join(stage, 'appdata'), LOCALAPPDATA: join(stage, 'localappdata'), TEMP: baseTemp, TMP: baseTemp },
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    let stdout = '', stderr = '';
    state.child.stdout.setEncoding('utf8').on('data', text => { stdout += text; });
    state.child.stderr.setEncoding('utf8').on('data', text => { stderr += text; });
    state.exited = once(state.child, 'exit');
    state.child.on('exit', code => state.lifecycle.push({ event: 'exit', code, at: Date.now() }));
    state.url = await Promise.race([
      new Promise((resolve, reject) => {
        const timer = setInterval(() => {
          const match = /QX-NATIVE-READY (\{[^\n]+\})/.exec(stdout);
          if (match) { clearInterval(timer); resolve(JSON.parse(match[1]).url); }
          if (state.child.exitCode !== null) { clearInterval(timer); reject(Error('host exited early: ' + stderr.slice(-4000))); }
        }, 25);
      }),
      delay(30000).then(() => { throw Error('host ready timeout: ' + stderr.slice(-4000)); }),
    ]);
    if (!/^http:\/\/127\.0\.0\.1:\d+$/u.test(state.url)) throw Error('unexpected host URL ' + state.url);
    const login = await fetch(state.url + '/api/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: state.url },
      body: JSON.stringify({ password: '' }),
    });
    if (login.status !== 200) throw Error('login failed ' + login.status);
    state.cookie = login.headers.get('set-cookie').split(';', 1)[0];
    const current = await state.post('/api/session/current', {});
    state.session = current.id;
    state.readyMs = Math.round(performance.now() - started);
    state.lifecycle.push({ event: 'ready', at: startedAt, ms: state.readyMs });
  }

  state.post = async function post(route, body) {
    const r = await fetch(state.url + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: state.cookie, Origin: state.url },
      body: JSON.stringify(body ?? {}), signal: AbortSignal.timeout(20000),
    });
    const text = await r.text();
    let value;
    try { value = JSON.parse(text); } catch { value = text; }
    if (r.status !== 200) throw Error('POST ' + route + ' -> ' + r.status + ' ' + text.slice(0, 800));
    return value;
  };
  state.get = async function get(route) {
    const r = await fetch(state.url + route, {
      headers: { Cookie: state.cookie, Origin: state.url }, signal: AbortSignal.timeout(20000),
    });
    const text = await r.text();
    let value;
    try { value = JSON.parse(text); } catch { value = text; }
    if (r.status !== 200) throw Error('GET ' + route + ' -> ' + r.status + ' ' + text.slice(0, 800));
    return value;
  };
  state.plugin = (name, body) => state.post('/plugins/qx-life/' + name, { session: state.session, ...body });
  state.pr = body => state.plugin('private', body);
  state.world = body => state.post('/plugins/qx-life/world', { ...body, session: state.session });
  state.qq = body => state.plugin('qq', body);

  state.waitFor = async function waitFor(check, label, timeoutMs = 20000) {
    const stop = Date.now() + timeoutMs;
    for (;;) {
      if (state.failures.length) throw Error('fixture failure: ' + state.failures[0]);
      let value;
      try { value = await check(); } catch (error) { value = null; }
      if (value) return value;
      if (Date.now() > stop) throw Error('fixture wait timeout: ' + label);
      await delay(35);
    }
  };

  state.close = async function close() {
    if (state.closed) return;
    state.closed = true;
    if (state.connection) { try { await state.qq({ action: 'stop', connection: state.connection }); } catch {} state.connection = null; }
    if (state.child && state.child.exitCode === null) {
      state.child.stdin.end('stop\n');
      const code = await Promise.race([state.exited.then(v => v[0]), delay(15000).then(() => 'timeout')]);
      state.lifecycle.push({ event: 'stop', code });
      if (state.child.exitCode === null) { state.child.kill(); await state.exited; }
    }
    for (const socket of state.sockets) try { socket.terminate(); } catch {}
    await new Promise(resolve => loop.close(() => resolve()));
    await new Promise(resolve => gateway.close(() => resolve()));
  };

  state.restart = async function restart() {
    // graceful stop, then relaunch the same isolated data root
    // Do not issue an explicit QQ stop here: that is the user's disable action.
    // A graceful host restart must keep the saved enabled intent for auto-restore.
    state.connection = null;
    if (state.child && state.child.exitCode === null) {
      state.child.stdin.end('stop\n');
      const code = await Promise.race([state.exited.then(v => v[0]), delay(12000).then(() => 'timeout')]);
      state.lifecycle.push({ event: 'stop-for-restart', code });
      if (state.child.exitCode === null) { state.child.kill(); await state.exited; }
    }
    state.closed = false;
    await launch();
  };

  // ---------- QQ helpers ----------
  state.openQQ = async function openQQ(options = {}) {
    const { models = [] } = await state.qq({ action: 'locate' });
    const model = options.model ?? 'fixture';
    const modelEntry = models.find(x => x.id === model);
    if (!modelEntry) throw Error('synthetic model missing: ' + model);
    const spec = {
      action: 'connect', connection: null, mode: options.mode ?? 'reply',
      url: 'ws://127.0.0.1:' + gatewayPort, account: String(account), owner: String(owner),
      groups: [{ id: '821', mode: 'listen' }, { id: '822', mode: 'mention' }],
      accessToken: token, fixed: true, transfer: options.transfer ?? true,
      recall: options.recall ?? false, model, modelVersion: modelEntry.version,
      resilient: options.resilient === true,
      calls: options.calls ?? 20, keepHistory: options.keepHistory ?? true,
      ...(options.extra ?? {}),
    };
    const connected = await state.qq(spec);
    state.connection = connected.connection;
    await state.waitFor(async () => (await state.qq({ action: 'read', connection: state.connection })).state === 'ready', 'QQ ready');
    return state.connection;
  };
  state.shutQQ = async function shutQQ() {
    if (!state.connection) return;
    await state.qq({ action: 'stop', connection: state.connection });
    state.connection = null;
  };
  state.readRoom = async function readRoom(room = 'private:' + owner) {
    return (await state.qq({ action: 'read', connection: state.connection, room })).room;
  };
  state.receiptRow = async function receiptRow(messageId, room = 'private:' + owner) {
    // SQLite is the durable receipt owner. A connection can legitimately stop
    // mid-send (account change/disconnect), so the wire harness must be able to
    // verify the committed uncertain receipt even when no live room view exists.
    const dbFile = join(state.data, 'qx-qq-receipts.sqlite');
    if (!existsSync(dbFile)) return null;
    const isGroup = room.startsWith('group:');
    const kind = isGroup ? 'group' : 'private';
    const peer = isGroup ? room.slice(6) : room.slice(8);
    let db;
    try {
      db = new DatabaseSync(dbFile, { readOnly: true });
      const row = db.prepare('SELECT id,status,receipt,updated FROM qq_receipts WHERE account=? AND kind=? AND peer=? AND id=?')
        .get(String(state.account), kind, peer, String(messageId));
      return row ? { ...row } : null;
    } catch {
      return null;
    } finally {
      try { db?.close(); } catch {}
    }
  };
  state.sendQQ = async function sendQQ(text, opts = {}) {
    if (!state.peer) throw Error('no OneBot socket connected');
    const room = opts.room ?? ('private:' + owner);
    const group = room.startsWith('group:') ? Number(room.slice(6)) : null;
    const user = opts.user ?? (group ? 813 : owner);
    const messageId = opts.messageId ?? ++state.wireId;
    const segments = [];
    if (opts.replyTo != null) segments.push({ type: 'reply', data: { id: String(opts.replyTo) } });
    if (group && opts.mention) segments.push({ type: 'at', data: { qq: String(account) } });
    segments.push({ type: 'text', data: { text } });
    const start = state.posted.length;
    state.peer.send(JSON.stringify({
      post_type: 'message', message_type: group ? 'group' : 'private', sub_type: group ? 'normal' : 'friend',
      self_id: account, user_id: user, ...(group ? { group_id: group } : {}), message_id: messageId,
      ...(opts.sender ? { sender: opts.sender } : {}), message: segments,
    }));
    const wanted = opts.terminal === true ? null : (opts.status ?? (group ? null : 'sent'));
    await state.waitFor(async () => {
      let roomView = null;
      try { roomView = await state.readRoom(room); } catch {}
      const row = roomView?.rows?.find(r => r.id === String(messageId)) ?? await state.receiptRow(messageId, room);
      if (!row) return false;
      if (wanted) return row.status === wanted;
      return TERMINAL.includes(row.status);
    }, 'QQ room row ' + messageId + ' status ' + (wanted ?? 'terminal'));
    let finalRoom = null;
    try { finalRoom = await state.readRoom(room); } catch {}
    const row = finalRoom?.rows?.find(r => r.id === String(messageId)) ?? await state.receiptRow(messageId, room);
    return { messageId, room, row, start, requests: state.posted.slice(start) };
  };
  state.news = async function news(room = 'private:' + owner) {
    return (await state.readRoom(room)).rows.at(-1);
  };
  state.recall = async function recall(messageId) {
    if (!state.peer) throw Error('no OneBot socket connected');
    state.peer.send(JSON.stringify({
      post_type: 'notice', notice_type: 'friend_recall', self_id: account, user_id: owner, message_id: messageId,
    }));
  };
  state.recallGroup = async (messageId, groupId) => {
    state.peer.send(JSON.stringify({
      post_type: 'notice', notice_type: 'group_recall', self_id: account, group_id: groupId, user_id: owner, operator_id: owner, message_id: messageId,
    }));
  };
  state.offline = async () => {
    state.peer?.send(JSON.stringify({ post_type: 'meta_event', meta_event_type: 'heartbeat', self_id: account, status: { online: false, good: false }, interval: 5000 }));
  };
  state.web = async function web(text, opts = {}) {
    // Actual host websocket chat path, used where a desktop turn is needed.
    const ws = new WebSocket(state.url.replace('http:', 'ws:') + '/ws/chat', { headers: { Cookie: state.cookie, Origin: state.url } });
    await Promise.race([once(ws, 'open'), delay(8000).then(() => { throw Error('web ws open timeout'); })]);
    try {
      const chunks = [];
      const done = new Promise((resolve, reject) => ws.on('message', frame => {
        const r = JSON.parse(String(frame));
        if (r.type === 'chunk' && typeof r.text === 'string') chunks.push(r.text);
        if (r.type === 'done') resolve();
        if (r.type === 'error') reject(Error(String(r.message ?? r.error)));
      }));
      const start = state.posted.length;
      ws.send(JSON.stringify({ text, session: state.session, expectedSession: state.session, persona: 'qx', clientMessageId: 'web_ind_' + Math.random().toString(16).slice(2) }));
      await Promise.race([done, delay(30000).then(() => { throw Error('web chat timeout'); })]);
      const reply = chunks.join('');
      state.webReplies.push({ prompt: text, reply });
      return { reply, start, requests: state.posted.slice(start) };
    } finally { ws.terminate(); }
  };

  // ---------- initial configuration ----------
  const defaultConfig = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
  const conf = {
    ...defaultConfig,
    web: { ...defaultConfig.web, password: '', host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false },
    diagnostics: { enabled: false },
    memory: { ...defaultConfig.memory, root: 'memory', history_scope: 'session' },
    providers: [{ id: 'fixture', name: '独立合成供应商', protocol: 'openai-compatible', base_url: origin + '/v1', api_key: 'isolated-synthetic-key' }],
    models: [
      { id: 'fixture', type: 'chat', name: '独立合成模型', model: 'fixture', provider: 'fixture', enabled: true, context_window: 32768 },
      ...(options.extraModels ?? []),
    ],
    model_bindings: { chat: 'fixture' },
    personas: { qx: { name: '千星', file: 'memory/personas/qx.md', model: 'fixture', permission: 'ask' } },
    channels: { ...defaultConfig.channels, web: { persona: 'qx', permission: 'ask' } },
  };
  await writeFile(join(host, 'memory', 'personas', 'qx.md'), options.persona ?? '你是千星。这是独立合成测试的人设，只处理合成资料。');
  await writeFile(join(config, 'config.json'), JSON.stringify(conf));
  await writeFile(join(data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');

  await launch();
  return state;
}
