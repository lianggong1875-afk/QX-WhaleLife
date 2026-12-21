// Real pinned runtime transport for the new study. No key or raw response enters the repository.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CONTEXT_WINDOW, MODEL, PERSONAS, REASONING_EFFORT } from './plan.mjs';

export const GATEWAY = 'http://127.0.0.1:8788/v1/chat/completions';
export const sha256 = (text) => createHash('sha256').update(text).digest('hex');

export function appendJson(path, value) {
  const fd = openSync(path, 'a');
  try {
    writeSync(fd, `${JSON.stringify(value)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function atomicJson(path, value) {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, path);
}

export function readJsonLines(path) {
  if (!existsSync(path)) return [];
  const rows = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { rows.push({ malformed: line.slice(0, 200) }); }
  }
  return rows;
}

export function readGateway(gatewayConfig, gateway = GATEWAY) {
  const redacted = JSON.parse(readFileSync(gatewayConfig, 'utf8'));
  const provider = (redacted.providers ?? []).find((item) => item.id === 'wb-local' && item.enabled !== false);
  assert.ok(provider?.base_url && provider.api_key, 'local WB gateway configuration unavailable');
  assert.equal(provider.base_url.replace(/\/$/u, ''), gateway.replace(/\/chat\/completions$/u, ''));
  return provider.api_key;
}

function usageShape(usage) {
  if (!usage || typeof usage !== 'object') return null;
  return JSON.parse(JSON.stringify(usage));
}

function observeSseBlock(block, state) {
  const data = block.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
  if (!data || data === '[DONE]') return;
  let packet;
  try { packet = JSON.parse(data); } catch { return; }
  if (packet.usage) state.usage = usageShape(packet.usage);
  for (const choice of packet.choices ?? []) {
    if (choice.finish_reason) state.finish = choice.finish_reason;
    const delta = choice.delta ?? {};
    if (typeof delta.content === 'string' && delta.content) {
      if (state.firstVisibleMs === null) state.firstVisibleMs = Math.round(performance.now() - state.t0);
      state.visible.push(delta.content);
    }
    if (typeof delta.reasoning_content === 'string') state.reasoningChars += Array.from(delta.reasoning_content).length;
    for (const tool of delta.tool_calls ?? []) {
      const id = tool.index ?? 0;
      const old = state.tools.get(id) ?? { name: '', args: '' };
      if (tool.function?.name) old.name += tool.function.name;
      if (tool.function?.arguments) old.args += tool.function.arguments;
      state.tools.set(id, old);
    }
  }
}

async function readSse(response, meta) {
  if (!(response.headers.get('content-type') ?? '').includes('text/event-stream')) {
    const text = await response.text();
    meta.error = text.slice(0, 500);
    return;
  }
  const decoder = new TextDecoder();
  Object.assign(meta, { visible: [], reasoningChars: 0, finish: null, usage: null, firstVisibleMs: null, tools: new Map() });
  let pending = '';
  for await (const chunk of response.body ?? []) {
    const buffer = Buffer.from(chunk);
    if (meta.forward) {
      await new Promise((resolve) => { if (meta.forward.write(buffer)) resolve(); else meta.forward.once('drain', resolve); });
    }
    pending += decoder.decode(buffer, { stream: true }).replace(/\r\n/g, '\n');
    let boundary;
    while ((boundary = pending.indexOf('\n\n')) >= 0) {
      observeSseBlock(pending.slice(0, boundary), meta);
      pending = pending.slice(boundary + 2);
    }
  }
  pending += decoder.decode();
  if (pending.trim()) for (const block of pending.split(/\n\n+/)) observeSseBlock(block, meta);
}

function compressionCandidate(body) {
  const text = (body.messages ?? []).map((message) => typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? '')).join('\n');
  return text.includes('第一人称') && (text.includes('经历日记') || text.includes('只返回JSON'));
}

function requestSummary(meta) {
  return {
    id: meta.id, label: meta.label, at: meta.at, elapsedMs: meta.elapsedMs, firstVisibleMs: meta.firstVisibleMs,
    status: meta.status ?? null, finish: meta.finish ?? null, usage: meta.usage ?? null,
    visibleChars: Array.from(meta.reply ?? '').length, reply: meta.reply ?? null, reasoningChars: meta.reasoningChars ?? 0,
    toolNames: meta.toolNames ?? [], model: meta.model ?? null, maxTokens: meta.maxTokens ?? null,
    reasoningEffort: meta.reasoningEffort ?? null, stream: meta.stream ?? null, messages: meta.messages ?? null,
    toolDefinitions: meta.toolDefinitions ?? null, rawPath: meta.rawPath ?? null, error: meta.error ?? null,
    compressionCandidate: meta.compressionCandidate ?? false,
  };
}

export class SessionRuntime {
  constructor({ sessionDir, info, key, product, upstream, hostPin }) {
    Object.assign(this, { sessionDir, info, key, product, upstream, hostPin });
    this.mode = info.transport;
    this.calls = [];
    this.sent = [];
    this.label = 'background';
    mkdirSync(join(sessionDir, 'raw'), { recursive: true });
    this.counter = readdirSync(join(sessionDir, 'raw')).filter((name) => /^request-\d{6}\.json$/u.test(name)).length;
  }

  writeRaw(body) {
    this.counter += 1;
    const relative = `raw/request-${String(this.counter).padStart(6, '0')}.json`;
    writeFileSync(join(this.sessionDir, relative), JSON.stringify(body, null, 2), { flag: 'wx' });
    return relative;
  }

  async initializeFiles() {
    const protocolPath = join(this.sessionDir, 'protocol.json');
    const persona = this.info.persona === 'none' ? '' : PERSONAS[this.info.personaKey ?? this.info.persona];
    if (this.info.transport !== 'direct') assert.ok(persona, 'native runtime needs a synthetic persona');
    if (existsSync(protocolPath)) {
      const prior = JSON.parse(readFileSync(protocolPath, 'utf8'));
      assert.equal(prior.sessionId, this.info.sessionId);
      assert.equal(prior.personaSha256, sha256(persona));
      return prior;
    }
    const protocol = {
      version: 1, study: 'qx-language-inertia-3000-v1', sessionId: this.info.sessionId, arm: this.info.arm,
      sourceArm: this.info.sourceArm ?? null, scriptId: this.info.scriptId, title: this.info.script.title,
      scriptSha256: sha256(this.info.script.lines.join('\n')), plannedTurns: this.info.script.lines.length,
      syntheticOnly: true, transport: this.mode, personaKey: this.info.persona, personaSha256: sha256(persona),
      model: MODEL, reasoningEffort: REASONING_EFFORT, maxTokens: null, contextWindow: CONTEXT_WINDOW,
      upstreamModel: MODEL, hostSHA: this.hostPin, productSHA: execFileSync('git', ['-C', this.product, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      productWorktreeDirty: Boolean(execFileSync('git', ['-C', this.product, 'status', '--porcelain'], { encoding: 'utf8' }).trim()),
      maxAttemptsPerTurn: 1, createdAt: new Date().toISOString(),
    };
    writeFileSync(protocolPath, JSON.stringify(protocol, null, 2), { flag: 'wx' });
    return protocol;
  }

  async start() {
    const protocol = await this.initializeFiles();
    if (this.mode === 'direct') return { readyMs: 0, pid: process.pid, protocol };
    this.server = createServer((req, res) => { void this.forward(req, res); });
    this.server.listen(0, '127.0.0.1');
    await once(this.server, 'listening');
    this.proxy = `http://127.0.0.1:${this.server.address().port}/v1`;
    const { WebSocket, WebSocketServer } = createRequire(join(this.upstream, 'package.json'))('ws');
    this.WebSocket = WebSocket;
    if (this.mode === 'qq') {
      this.gateway = new WebSocketServer({ host: '127.0.0.1', port: 0 });
      this.gateway.on('connection', (socket, req) => {
        assert.equal(req.headers.authorization, 'Bearer SYNTHETIC_LANGUAGE_RESEARCH_TOKEN');
        this.peer = socket;
        socket.on('message', (frame) => {
          const request = JSON.parse(String(frame));
          let data;
          if (request.action === 'get_login_info') data = { user_id: 810, nickname: '合成研究助手' };
          else if (request.action === 'get_status') data = { online: true, good: true };
          else if (request.action === 'send_private_msg') { this.sent.push(request); data = { message_id: 900 + this.sent.length }; } else data = {};
          socket.send(JSON.stringify({ echo: request.echo, status: 'ok', retcode: 0, data }));
        });
      });
      await once(this.gateway, 'listening');
    }
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC|SYSTEMDRIVE)$/iu.test(key)));
    this.data = join(this.sessionDir, 'data');
    this.hostDir = join(this.data, 'host');
    this.configDir = join(this.hostDir, 'config');
    this.prepareNative(personaFor(protocol, this.info));
    const started = performance.now();
    const cleanEnv = { ...env, HOME: this.sessionDir, USERPROFILE: this.sessionDir, APPDATA: this.sessionDir, LOCALAPPDATA: this.sessionDir, TEMP: this.sessionDir, TMP: this.sessionDir, TMPDIR: this.sessionDir, QX_NATIVE_AUDIT: '0' };
    this.child = spawn(process.execPath, [join(this.product, 'native-runtime', 'start.mjs'), '--upstream', this.upstream, '--data', this.data], { env: cleanEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.exited = once(this.child, 'exit');
    void this.exited.catch(() => {});
    let stdout = '';
    let stderr = '';
    this.child.stdout.setEncoding('utf8').on('data', (text) => {
      stdout += text;
      for (const line of stdout.split('\n')) if (line.startsWith('QX-NATIVE-READY ')) {
        try { this.url = JSON.parse(line.slice(16)).url; } catch { /* readiness is verified by timeout */ }
      }
    });
    this.child.stderr.setEncoding('utf8').on('data', (text) => { stderr = (stderr + text).slice(-3000); });
    try { await this.waitFor(() => this.url, 'native runtime ready', 30_000); } catch (error) { throw Error(`${error.message} ${stderr.slice(-800)}`); }
    const response = await fetch(`${this.url}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: this.url }, body: '{"password":""}', signal: AbortSignal.timeout(10_000) });
    assert.equal(response.status, 200);
    this.cookie = response.headers.get('set-cookie').split(';', 1)[0];
    this.session = (await this.post('/api/session/current', {})).id;
    const { life } = await this.plugin('private', { action: 'read' });
    await this.plugin('private', { action: 'lifeSettings', settings: { revision: life.revision, enabled: false, autoMemory: false, recallPaused: false, modelId: 'wb-deepseek-v4.1-flash', dailyAt: '23:59' } });
    if (this.mode === 'qq') await this.connectQQ();
    return { readyMs: Math.round(performance.now() - started), pid: this.child.pid, protocol };
  }

  prepareNative(persona) {
    const alias = 'wb-deepseek-v4.1-flash';
    if (!existsSync(join(this.data, 'native-runtime.format'))) {
      mkdirSync(this.configDir, { recursive: true });
      mkdirSync(join(this.hostDir, 'memory', 'personas'), { recursive: true });
      const defaults = JSON.parse(readFileSync(join(this.upstream, 'config.example.json'), 'utf8'));
      const config = {
        ...defaults,
        web: { ...defaults.web, password: '', host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false },
        diagnostics: { enabled: false },
        memory: { ...defaults.memory, root: 'memory', history_scope: 'session', diary_enabled: true },
        providers: [{ id: 'wb-research', name: '本机WB研究回环', protocol: 'openai-compatible', base_url: this.proxy, api_key: 'isolated-research', timeout_seconds: 120 }],
        models: [{ id: alias, type: 'chat', name: 'WB研究', model: MODEL, provider: 'wb-research', enabled: true, context_window: CONTEXT_WINDOW, parameters: { reasoning_effort: REASONING_EFFORT } }],
        model_bindings: { chat: alias },
        personas: { qx: { name: '栖舟（合成）', file: 'memory/personas/qx.md', model: alias, permission: 'ask' } },
        channels: { ...defaults.channels, web: { persona: 'qx', permission: 'ask' } },
      };
      writeFileSync(join(this.configDir, 'config.json'), JSON.stringify(config, null, 2));
      writeFileSync(join(this.hostDir, 'memory', 'personas', 'qx.md'), `${persona}\n`);
      writeFileSync(join(this.data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
    }
    const path = join(this.configDir, 'config.json');
    const config = JSON.parse(readFileSync(path, 'utf8'));
    const provider = config.providers?.find((item) => item.id === 'wb-research');
    assert.equal(provider?.api_key, 'isolated-research', 'unexpected native provider configuration');
    provider.base_url = this.proxy;
    atomicJson(path, config);
  }

  async connectQQ() {
    const { models } = await this.plugin('qq', { action: 'locate' });
    const alias = 'wb-deepseek-v4.1-flash';
    assert.ok(models.some((item) => item.id === alias));
    const result = await this.plugin('qq', { action: 'connect', connection: null, mode: 'reply', url: `ws://127.0.0.1:${this.gateway.address().port}`, account: '810', owner: '811', groups: [{ id: '821', mode: 'listen' }], accessToken: 'SYNTHETIC_LANGUAGE_RESEARCH_TOKEN', fixed: true, transfer: true, recall: false, model: alias, modelVersion: models.find((item) => item.id === alias).version, calls: null, keepHistory: true });
    this.connection = result.connection;
    await this.waitFor(async () => (await this.plugin('qq', { action: 'read', connection: this.connection })).state === 'ready', 'isolated OneBot ready', 30_000);
  }

  async forward(req, res) {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
    const meta = { id: this.calls.length + 1, label: this.label, t0: performance.now(), at: new Date().toISOString() };
    this.calls.push(meta);
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body;
    try { body = JSON.parse(raw); } catch { res.writeHead(400).end(); return; }
    Object.assign(meta, { model: body.model ?? null, maxTokens: body.max_tokens ?? null, reasoningEffort: body.reasoning_effort ?? null, stream: Boolean(body.stream), messages: (body.messages ?? []).length, toolDefinitions: (body.tools ?? []).length, compressionCandidate: compressionCandidate(body) });
    meta.rawPath = this.writeRaw(body);
    try {
      const response = await fetch(GATEWAY, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.key}`, Accept: 'text/event-stream' }, body: raw, signal: AbortSignal.timeout(120_000) });
      meta.status = response.status;
      res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') ?? 'application/json' });
      meta.forward = res;
      await readSse(response, meta);
    } catch (error) {
      meta.error = String(error?.message ?? error).slice(0, 300);
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'research loopback forward failed' } }));
    } finally {
      meta.elapsedMs = Math.round(performance.now() - meta.t0);
      meta.reply = Array.isArray(meta.visible) ? meta.visible.join('') : '';
      meta.toolNames = meta.tools ? [...meta.tools.values()].map((item) => item.name || 'unknown') : [];
      delete meta.forward;
      // The host waits for the HTTP response to end, not merely for the final SSE bytes.
      if (!res.writableEnded) res.end();
    }
  }

  async post(route, body) {
    const response = await fetch(this.url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: this.cookie, Origin: this.url }, body: JSON.stringify(body), signal: AbortSignal.timeout(125_000) });
    const value = await response.json();
    if (response.status !== 200) throw Error(`${route} ${response.status} ${JSON.stringify(value).slice(0, 300)}`);
    return value;
  }

  plugin(name, body) { return this.post(`/plugins/qx-life/${name}`, { session: this.session, ...body }); }

  async waitFor(check, what, ms = 150_000) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const value = await check();
      if (value) return value;
      await delay(250);
    }
    throw Error(`timeout waiting for ${what}`);
  }

  async askDirect(text, history, persona) {
    const messages = persona ? [{ role: 'system', content: persona }, ...history, { role: 'user', content: text }] : [...history, { role: 'user', content: text }];
    const body = { model: MODEL, messages, stream: true, stream_options: { include_usage: true }, reasoning_effort: REASONING_EFFORT };
    const meta = { id: this.calls.length + 1, label: 'direct', t0: performance.now(), at: new Date().toISOString(), model: MODEL, maxTokens: null, reasoningEffort: REASONING_EFFORT, stream: true, messages: messages.length, toolDefinitions: 0 };
    meta.rawPath = this.writeRaw(body);
    this.calls.push(meta);
    try {
      const response = await fetch(GATEWAY, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.key}`, Accept: 'text/event-stream' }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
      meta.status = response.status;
      await readSse(response, meta);
    } catch (error) { meta.error = String(error?.message ?? error).slice(0, 300); }
    meta.elapsedMs = Math.round(performance.now() - meta.t0);
    meta.reply = Array.isArray(meta.visible) ? meta.visible.join('') : '';
    meta.toolNames = meta.tools ? [...meta.tools.values()].map((item) => item.name || 'unknown') : [];
    return { reply: meta.reply, failure: meta.error || meta.status !== 200 ? `upstream ${meta.status ?? 'error'} ${meta.error ?? ''}`.trim() : null, status: 'direct', requests: [requestSummary(meta)] };
  }

  async desktopTurn(text, turn) {
    const socket = new this.WebSocket(`${this.url.replace('http:', 'ws:')}/ws/chat`, { headers: { Cookie: this.cookie, Origin: this.url } });
    const chunks = [];
    let failure = null;
    const deadline = (ms, message) => delay(ms, null, { ref: false }).then(() => { throw Error(message); });
    try {
      await Promise.race([once(socket, 'open'), deadline(8_000, 'desktop socket open timeout')]);
      const done = new Promise((resolve, reject) => {
        socket.on('message', (frame) => {
          const packet = JSON.parse(String(frame));
          if (packet.type === 'chunk' && typeof packet.text === 'string') chunks.push(packet.text);
          if (packet.type === 'done') resolve();
          if (packet.type === 'error') reject(Error(String(packet.message ?? packet.error)));
        });
      });
      socket.send(JSON.stringify({ text, session: this.session, expectedSession: this.session, persona: 'qx', clientMessageId: `study_${turn}_${randomUUID().replaceAll('-', '')}` }));
      await Promise.race([done, deadline(125_000, 'desktop reply timeout')]);
    } catch (error) { failure = String(error?.message ?? error); } finally { socket.terminate(); }
    return { visible: chunks.join(''), failure, status: null };
  }

  async qqTurn(text, turn) {
    const id = 45_000 + turn;
    const beforeSent = this.sent.length;
    this.peer.send(JSON.stringify({ post_type: 'message', message_type: 'private', sub_type: 'friend', self_id: 810, user_id: 811, message_id: id, message: [{ type: 'text', data: { text } }] }));
    let row;
    try {
      row = await this.waitFor(async () => {
        const result = await this.plugin('qq', { action: 'read', connection: this.connection, room: 'private:811' });
        return result.room.rows.find((item) => item.id === String(id) && ['sent', 'observed', 'noted', 'draft', 'not_sent', 'generation_failed', 'actions_only', 'uncertain', 'failed'].includes(item.status));
      }, 'QQ turn terminal', 125_000);
    } catch (error) { return { visible: '', failure: error.message, status: null }; }
    const messages = this.sent.slice(beforeSent).filter((item) => item.params?.message?.some((part) => part.data?.text));
    const visible = messages.map((item) => item.params.message.filter((part) => part.type === 'text').map((part) => part.data.text).join('')).join('\n').trim();
    return { visible, failure: ['generation_failed', 'failed', 'uncertain', 'not_sent'].includes(row.status) ? `QQ status ${row.status}` : null, status: row.status };
  }

  async ask(text, turn, history = []) {
    if (this.mode === 'direct') {
      const outcome = await this.askDirect(text, history, this.info.persona === 'original' ? PERSONAS.original : null);
      return { ...outcome, visible: outcome.reply };
    }
    const before = this.calls.length;
    this.label = `${this.mode}-t${turn}`;
    let outcome;
    if (this.mode === 'desktop') outcome = await this.desktopTurn(text, turn);
    else outcome = await this.qqTurn(text, turn);
    await delay(100);
    this.label = 'background';
    const fresh = this.calls.slice(before);
    for (const meta of fresh) {
      meta.elapsedMs ??= Math.round(performance.now() - meta.t0);
      meta.reply ??= Array.isArray(meta.visible) ? meta.visible.join('') : '';
      meta.toolNames ??= meta.tools ? [...meta.tools.values()].map((item) => item.name || 'unknown') : [];
    }
    const quiet = this.mode === 'qq' && ['noted', 'actions_only'].includes(outcome.status);
    const transportFailure = fresh.some((item) => item.status !== 200 || item.error);
    if (!outcome.failure && transportFailure) outcome.failure = 'non-200 or loopback failure among turn requests';
    if (!outcome.failure && !outcome.visible.trim() && !quiet && !fresh.some((item) => ['tool_calls', 'function_call'].includes(item.finish))) outcome.failure = 'no visible reply';
    if (!outcome.failure && fresh.length === 0) outcome.failure = 'no upstream request observed';
    return { ...outcome, quiet, requests: fresh.map(requestSummary) };
  }

  async close() {
    try {
      if (this.child && this.child.exitCode === null) {
        this.child.stdin.end('stop\n');
        try { await Promise.race([this.exited, delay(12_000, null, { ref: false }).then(() => { throw Error('native shutdown timeout'); })]); } finally { if (this.child.exitCode === null) { this.child.kill(); await this.exited; } }
      }
    } finally { this.gateway?.close(); this.server?.close(); }
  }
}

function personaFor(protocol, info) { return PERSONAS[protocol.personaKey ?? info.personaKey ?? info.persona]; }

export async function recoverInflight(sessionDir, runtime, info) {
  const marker = join(sessionDir, 'inflight.json');
  if (!existsSync(marker)) return;
  const pending = JSON.parse(readFileSync(marker, 'utf8'));
  appendJson(join(sessionDir, 'turns.jsonl'), {
    turn: pending.turn, user: info.script.lines[pending.turn - 1], reply: '', status: null, startedAt: pending.startedAt,
    at: new Date().toISOString(), elapsedMs: null, failure: 'worker_interrupted_before_result', failureKind: 'worker_interrupted_unknown',
    delivery: 'failed_no_visible', normalVisible: false, billingUnknown: true, requests: [],
  });
  renameSync(marker, `${marker}.recovered-${Date.now()}`);
}
