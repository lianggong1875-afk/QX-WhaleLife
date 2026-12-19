/** 旧试验网关（不用于日用桌面启动）主进程，管理按房间隔离的 worker 子进程池、HTTP/QQ 入口、生活世界与任务调度；不直接运行模型推理，依赖 policy.mjs、worker.mjs、jobs.mjs、notes.mjs 与 onebot.mjs。 */
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { fork, execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { resolve, join, relative, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { identity, id, route, scope, snippet } from './policy.mjs';
import { createWorld } from './native-life/world.mjs';
import { createNotes } from './notes.mjs';
import { selectLegacyMemory } from './memory/core/select.mjs';
import { mountQQ, parseQQConfig } from './native-life/onebot.mjs';
import { createJobs } from './jobs.mjs';
import { HOST_PIN } from './native-runtime/host-release.mjs';

const here = resolve(fileURLToPath(new URL('.', import.meta.url)));
const marker = 'QX_WHALELIFE_TRIAL_V2\n';
const validHost = (host, port) => host === '127.0.0.1:' + port;
const MAX_BODY = 24000;
const staticFiles = new Map([['/', 'index.html'], ['/app.js', 'app.js'], ['/style.css', 'style.css']]);
const CSP = "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'";

class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

async function body(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new InputError('仅支持 JSON', 415);
  const parts = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY) throw new InputError('请求太大', 413);
    parts.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw new InputError('JSON 格式错误'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError('需要 JSON 对象');
  return value;
}

function profile(value) {
  if (!value) return null;
  const url = new URL(value.baseUrl);
  const loopback = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === 'https:' || loopback)) {
    throw Error('模型地址须为 HTTPS 或本机 HTTP');
  }
  if (typeof value.model !== 'string' || !value.model.trim() || typeof value.apiKey !== 'string') {
    throw Error('模型配置不完整');
  }
  return { baseUrl: url.href, model: value.model, apiKey: value.apiKey };
}

function requestClose(close) {
  void close().catch(error => { console.error(error.message); process.exitCode = 1; });
}

function within(parent, child) {
  const relativePath = relative(parent, child);
  return relativePath === '' || (!relativePath.startsWith('..') && !isAbsolute(relativePath));
}

function stopEntry(entry) {
  if (!entry?.child || entry.child.exitCode !== null || entry.child.signalCode !== null) return Promise.resolve();
  return new Promise(resolveDone => {
    const timer = setTimeout(() => entry.child.kill('SIGKILL'), 2200);
    timer.unref();
    entry.child.once('exit', () => { clearTimeout(timer); resolveDone(); });
    if (entry.child.connected) entry.child.send({ op: 'stop' }, () => {});
  });
}

function worldScope(kind, room) {
  if (kind !== 'private') throw new InputError('生活世界只在所选私聊房间可用', 403);
  try { return { kind, partition: scope(kind, room) }; } catch (error) { throw new InputError(error.message); }
}

function worldCall(call) {
  try { return call(); } catch (error) {
    if (error.statusCode) throw new InputError(error.message, error.statusCode);
    throw error;
  }
}

async function ensureClose(ctx) {
  return ctx.closing ??= Promise.resolve().then(async () => {
    const listener = ctx.server?.listening
      ? new Promise((resolveDone, reject) => ctx.server.close(error => error ? reject(error) : resolveDone()))
      : undefined;
    ctx.server?.closeAllConnections();
    const results = await Promise.allSettled([
      listener,
      ...[ctx.jobs, ctx.qqBridge, ctx.notes, ctx.world].map(resource => Promise.resolve().then(() => resource?.close())),
      ...[...ctx.work.values()].map(entry => entry.retiring ?? stopEntry(entry)),
    ]);
    const cleanup = await Promise.allSettled([
      // 必须在 HTTP 服务、业务存储与全部 worker 退出之后再释放 stateLock/sourceHold，避免停机期间与更新器竞态。
      ctx.stateLock && ctx.stateLock.close().then(async () => {
        try { if (ctx.endpointRecord) await rm(ctx.endpointRecord, { force: true }); }
        finally { await rm(ctx.lock, { force: true }); }
      }),
      ctx.sourceHold && ctx.sourceHold.close().then(() => rm(ctx.sourceLock, { force: true })),
    ]);
    const errors = [...results, ...cleanup].filter(result => result.status === 'rejected').map(result => result.reason);
    if (errors.length) throw new AggregateError(errors, '千星试验服务没有完全关闭');
  });
}

async function rootFor(ctx, key) {
  const path = join(ctx.dataRoot, 'whale-' + key);
  await mkdir(path, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  if (await realpath(path) !== path) throw Error('不接受重定向试验数据目录');
  return path;
}

async function workerFor(ctx, key, kind, workerProfile) {
  if (ctx.closing || ctx.stopping) throw Error('closing');
  const prior = ctx.work.get(key);
  if (prior?.retiring) { await prior.retiring; return workerFor(ctx, key, kind, workerProfile); }
  if (prior) return prior.ready;
  if (ctx.work.size >= 16) throw new InputError('试验区最多同时打开 16 个空间', 429);
  // Claim the key synchronously before awaiting mkdir, to prevent split workers on concurrent ingress.
  let resolveReady, rejectReady;
  const ready = new Promise((yes, no) => { resolveReady = yes; rejectReady = no; });
  ctx.work.set(key, { ready, child: null });
  try {
    const root = await rootFor(ctx, key);
    if (ctx.closing || ctx.stopping) throw Error('closing');
    const env = {
      PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '',
      TEMP: process.env.TEMP ?? '', TMP: process.env.TMP ?? '',
    };
    if (workerProfile) env.QX_WORKER_PROFILE = JSON.stringify(workerProfile);
    const child = fork(join(here, 'worker.mjs'), [ctx.hostRoot, root, kind], {
      env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [],
    });
    const entry = { ready, child, pending: new Map(), checkedOut: 0, idleTimer: null, retiring: null };
    ctx.work.set(key, entry);
    const timer = setTimeout(() => { rejectReady(Error('WhaleLife 启动超时')); child.kill(); }, 15000);
    child.on('message', message => {
      if (Object.hasOwn(message, 'ready')) {
        clearTimeout(timer);
        if (message.ready) resolveReady(entry);
        else { rejectReady(Error('WhaleLife 启动失败')); child.kill(); }
        return;
      }
      const settle = entry.pending.get(message.req);
      if (settle) settle(message);
    });
    function died() {
      clearTimeout(timer);
      clearTimeout(entry.idleTimer);
      if (ctx.work.get(key) === entry) ctx.work.delete(key);
      rejectReady(Error('WhaleLife 工作进程退出'));
      for (const finish of [...entry.pending.values()]) finish({ ok: false, uncertain: true });
    }
    child.once('error', died);
    child.once('exit', died);
  } catch (error) {
    ctx.work.delete(key);
    rejectReady(error);
  }
  return ready;
}

function scheduleIdle(ctx, key, entry) {
  clearTimeout(entry.idleTimer);
  if (ctx.closing || ctx.stopping || entry.pending.size || entry.checkedOut || entry.retiring ||
      ctx.work.get(key) !== entry) return;
  entry.idleTimer = setTimeout(() => {
    if (ctx.closing || ctx.stopping || entry.pending.size || entry.checkedOut || entry.retiring ||
        ctx.work.get(key) !== entry) return;
    entry.retiring = stopEntry(entry).then(() => { if (ctx.work.get(key) === entry) ctx.work.delete(key); });
  }, ctx.idleWorkerMs);
  entry.idleTimer.unref();
}

async function callWorker(ctx, key, kind, op, data, signal, workerProfile) {
  signal?.throwIfAborted();
  const entry = await workerFor(ctx, key, kind, workerProfile);
  const { child, pending } = entry;
  clearTimeout(entry.idleTimer);
  entry.checkedOut++;
  try {
    signal?.throwIfAborted();
    if (pending.size >= 16) throw new InputError('该空间请求队列已满', 429);
    const req = randomUUID();
    return await new Promise((resolveResult, rejectResult) => {
      function finish(message) {
        clearTimeout(timer);
        pending.delete(req);
        signal?.removeEventListener('abort', abort);
        if (message.ok) resolveResult(message.value);
        else rejectResult(Object.assign(Error('任务未确认完成'), { uncertain: !!message.uncertain }));
      }
      function abort() {
        if (child.connected) child.send({ op: 'abort', req }, () => {});
        if (kind === 'engineering') {
          // An interrupted engineering runner gets retired before the outcome is recorded.
          entry.retiring ??= stopEntry(entry);
          void entry.retiring.then(() => finish({ ok: false, uncertain: true }));
        } else {
          finish({ ok: false, uncertain: true });
        }
      }
      const timer = setTimeout(abort, 45000);
      pending.set(req, finish);
      signal?.addEventListener('abort', abort, { once: true });
      child.send({ req, op, data }, error => { if (error) finish({ ok: false }); });
    });
  } finally {
    entry.checkedOut--;
    scheduleIdle(ctx, key, entry);
  }
}

function mountGatewayServices(ctx) {
  const { dataRoot, hostRoot, qqConfig, models } = ctx;
  ctx.jobs = createJobs(join(dataRoot, 'jobs.sqlite'), ({ id, text, signal }) =>
    callWorker(ctx, 'engineering', 'engineering', 'execute', { id, text }, signal, models.engineering));
  ctx.notes = createNotes(join(dataRoot, 'notes.sqlite'));
  ctx.world = createWorld(join(dataRoot, 'life-world.sqlite'));
  const pickNotes = (partition, kind, text) => selectLegacyMemory({
    records: ctx.notes.list(partition), kind, partition, text, pluginId: 'qx-trial',
  }).reference;
  ctx.pickNotes = pickNotes;
  // Use the same locked ws dependency as the pinned WhaleLife host.
  if (qqConfig) {
    const WebSocket = createRequire(join(hostRoot, 'package.json'))('ws');
    ctx.qqBridge = mountQQ({
      WebSocket, config: qqConfig, database: join(dataRoot, 'qq-receipts.sqlite'),
      async runTurn(msg, account) {
        const partition = createHash('sha256')
          .update(JSON.stringify(['qx-qq-v1', account, msg.kind, msg.peer])).digest('hex');
        return callWorker(ctx, partition, msg.kind, 'chat', {
          message: {
            peer: 'qq-' + msg.peer, sender: 'qq-' + msg.sender,
            messageId: 'qq-' + msg.message, text: msg.text,
          },
          reference: pickNotes(partition, msg.kind, msg.text),
        }, undefined, qqConfig.modelMode === 'configured' ? models[msg.kind] : null);
      },
    });
  }
}

async function writeEndpointRecord(ctx, url) {
  const endpointPath = join(ctx.dataRoot, 'gateway.endpoint.json');
  const file = await open(endpointPath, 'wx', 0o600).catch(async error => {
    if (error.code !== 'EEXIST') throw error;
    // A persisted endpoint is only a convenience. There is no need to overwrite links.
    const { lstat } = await import('node:fs/promises');
    const stat = await lstat(endpointPath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw error;
    await rm(endpointPath);
    return open(endpointPath, 'wx', 0o600);
  });
  ctx.endpointRecord = endpointPath;
  try {
    await file.writeFile(JSON.stringify({ url, pid: process.pid, instance: ctx.instance, identity: identity.id }));
  } finally {
    await file.close();
  }
}

function sendJson(res, status, data) {
  if (res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function assertLocalRequest(req, localPort) {
  if (!validHost(req.headers.host, localPort) ||
      (req.headers.origin && req.headers.origin !== 'http://127.0.0.1:' + localPort)) {
    throw new InputError('仅支持本地同源操作', 403);
  }
}

async function sendStatic(res, file) {
  const mime = file.endsWith('.html') ? 'text/html' : file.endsWith('.js') ? 'text/javascript' : 'text/css';
  const bytes = await readFile(join(here, 'ui', file));
  res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8' });
  res.end(bytes);
}

function statusPayload(ctx) {
  return {
    identity, version: ctx.version, instance: ctx.instance, pid: process.pid,
    mode: Object.values(ctx.models).some(Boolean) ? 'opt-in-model' : 'offline',
    token: ctx.token,
    workers: {
      resident: ctx.work.size,
      ready: [...ctx.work.values()].filter(entry => entry.child && !entry.retiring).length,
    },
    qq: ctx.qqBridge?.status() ?? { state: 'disabled' },
  };
}

function parseRoom(value) {
  try { return id(value); } catch (error) { throw new InputError(error.message); }
}
function parseScope(kind, room) {
  try { return scope(kind, room); } catch (error) { throw new InputError(error.message); }
}

async function handleGet(ctx, url, json) {
  const path = url.pathname;
  if (path === '/api/world') {
    return json(200, {
      world: worldCall(() => ctx.world.get(worldScope(url.searchParams.get('kind'), url.searchParams.get('room')))),
    });
  }
  if (path === '/api/jobs') return json(200, { jobs: ctx.jobs.list() });
  if (path === '/api/returns') {
    if (url.searchParams.get('kind') !== 'private') throw new InputError('回传收件箱只对私聊开放', 403);
    return json(200, { returns: ctx.jobs.returns(parseRoom(url.searchParams.get('room'))) });
  }
  if (path === '/api/notes') {
    return json(200, { notes: ctx.notes.list(parseScope(url.searchParams.get('kind'), url.searchParams.get('room'))) });
  }
  throw new InputError('未知入口', 404);
}

function handleStop(ctx, payload, res, json) {
  if (payload.confirm !== true) throw new InputError('需要明确停止此服务', 409);
  if (ctx.jobs.hasActive() ||
      [...ctx.work.values()].some(entry => !entry.child || entry.pending.size || entry.checkedOut) ||
      (ctx.qqBridge && ctx.qqBridge.status().activeTurns > 0)) {
    throw new InputError('正在处理任务或对话，请完成后再停止', 409);
  }
  // Freeze all admissions before publishing the success response. The
  // actual close starts after the reply is flushed.
  ctx.stopping = true;
  ctx.qqBridge?.freeze();
  // Reply first; normal close then releases both locks and owned workers.
  res.once('finish', () => setImmediate(() => requestClose(ctx.close)));
  return json(200, { status: 'stopping' });
}

async function handleChat(ctx, payload, json) {
  let routed;
  try { routed = route(payload); } catch (error) { throw new InputError(error.message); }
  if (!routed.allow) return json(200, { status: 'silent' });
  return json(200, await callWorker(ctx, routed.partition, routed.kind, 'chat', {
    message: {
      peer: routed.room, sender: routed.sender, messageId: routed.messageId, text: routed.text,
    },
    reference: ctx.pickNotes(routed.partition, routed.kind, routed.text),
  }, undefined, ctx.models[routed.kind]));
}

function handleNotes(ctx, path, payload, json) {
  try {
    const key = scope(payload.kind, payload.room);
    return json(200, {
      note: path === '/api/notes' ? ctx.notes.candidate(key, payload) : ctx.notes.review(key, payload),
    });
  } catch (error) {
    throw new InputError(error.message, 409);
  }
}

async function handleJobs(ctx, path, payload, json) {
  try {
    id(payload.id);
    if (path === '/api/jobs') {
      return json(202, { job: await ctx.jobs.submit({ id: payload.id, text: snippet(payload.text) }) });
    }
    if (path === '/api/jobs/cancel') return json(200, { job: await ctx.jobs.cancel(payload.id) });
    if (path === '/api/jobs/return') {
      return json(200, { job: await ctx.jobs.handoff({ id: payload.id, room: id(payload.room) }) });
    }
  } catch (error) {
    throw new InputError(error.message, 409);
  }
  throw new InputError('未知入口', 404);
}

async function handlePost(ctx, path, payload, res, json) {
  if (path === '/api/world') {
    return json(200, { world: worldCall(() => ctx.world.update(worldScope(payload.kind, payload.room), payload)) });
  }
  if (path === '/api/admin/stop') return handleStop(ctx, payload, res, json);
  if (path === '/api/chat') return handleChat(ctx, payload, json);
  if (path === '/api/notes' || path === '/api/notes/review') return handleNotes(ctx, path, payload, json);
  if (path.startsWith('/api/jobs')) return handleJobs(ctx, path, payload, json);
  throw new InputError('未知入口', 404);
}

async function handleGatewayRequest(ctx, req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', CSP);
  const localPort = ctx.server.address()?.port;
  const json = (status, data) => sendJson(res, status, data);
  try {
    assertLocalRequest(req, localPort);
    const url = new URL(req.url, 'http://127.0.0.1');
    if (ctx.stopping) throw new InputError('服务正在停止', 503);
    if (req.method === 'GET' && staticFiles.has(url.pathname)) {
      return await sendStatic(res, staticFiles.get(url.pathname));
    }
    if (req.method === 'GET' && url.pathname === '/api/status') return json(200, statusPayload(ctx));
    if (req.headers['x-qx-token'] !== ctx.token) throw new InputError('需要本次控制台令牌', 403);
    if (req.method === 'GET') return await handleGet(ctx, url, json);
    if (req.method !== 'POST') throw new InputError('未知入口', 404);
    const payload = await body(req);
    if (ctx.stopping) throw new InputError('服务正在停止', 503);
    return await handlePost(ctx, url.pathname, payload, res, json);
  } catch (error) {
    json(error.status ?? 503, { error: error.status ? error.message : '请求未完成，未确认结果' });
  }
}

export async function start({ hostRoot, dataRoot, port = 0, profiles = {}, qq, idleWorkerMs = 120000 }) {
  if (!Number.isSafeInteger(idleWorkerMs) || idleWorkerMs < 50 || idleWorkerMs > 3600000) {
    throw Error('无效空闲回收时间');
  }
  if (!hostRoot || !dataRoot) throw Error('必须明示上游和独立试验数据目录');
  hostRoot = await realpath(resolve(hostRoot));
  dataRoot = resolve(dataRoot);
  const rev = execFileSync('git', ['-C', hostRoot, 'rev-parse', 'HEAD'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  if (rev !== HOST_PIN || execFileSync('git', ['-C', hostRoot, 'status', '--porcelain', '--untracked-files=no'], {
    encoding: 'utf8',
  }).trim()) {
    throw Error('上游需为安装依赖后的干净锁定版本');
  }
  const qqConfig = parseQQConfig(qq);
  const models = {
    private: profile(profiles.private), group: profile(profiles.group), engineering: profile(profiles.engineering),
  };
  await mkdir(dataRoot, { recursive: true, mode: 0o700 });
  dataRoot = await realpath(dataRoot);
  if (within(hostRoot, dataRoot) || within(dataRoot, hostRoot)) throw Error('数据目录与上游必须互相独立');
  const lock = join(dataRoot, 'gateway.lock');
  const sourceLock = join(here, 'gateway.source.lock');
  const ctx = {
    hostRoot, dataRoot, qqConfig, models, idleWorkerMs,
    stateLock: undefined, sourceHold: undefined, server: undefined, jobs: undefined,
    notes: undefined, world: undefined, qqBridge: undefined, endpointRecord: undefined,
    stopping: false, closing: undefined, work: new Map(), lock, sourceLock, instance: randomUUID(),
  };
  const close = () => ensureClose(ctx);
  ctx.close = close;
  try {
    const existing = await readdir(dataRoot);
    if (existing.length && await readFile(join(dataRoot, 'qx-trial.marker'), 'utf8').catch(() => null) !== marker) {
      throw Error('数据目录非空且不是千星试验目录');
    }
    ctx.sourceHold = await open(sourceLock, 'wx', 0o600);
    ctx.stateLock = await open(lock, 'wx', 0o600);
    await (await open(join(dataRoot, 'qx-trial.marker'), 'a', 0o600)).close();
    const { writeFile } = await import('node:fs/promises');
    await writeFile(join(dataRoot, 'qx-trial.marker'), marker, { mode: 0o600 });
    mountGatewayServices(ctx);
    ctx.token = randomBytes(32).toString('hex');
    ctx.version = JSON.parse(await readFile(join(here, 'desktop-release.json'), 'utf8')).version;
    ctx.server = createServer((req, res) => { void handleGatewayRequest(ctx, req, res); });
    ctx.server.requestTimeout = 50000;
    await new Promise((resolveListen, rejectListen) => {
      ctx.server.once('error', rejectListen);
      ctx.server.listen(port, '127.0.0.1', resolveListen);
    });
    const url = 'http://127.0.0.1:' + ctx.server.address().port;
    await writeEndpointRecord(ctx, url);
    return { url, close };
  } catch (error) {
    try { await close(); } catch (shutdown) {
      throw new AggregateError([error, shutdown], '千星试验服务启动失败，且未能完全清理');
    }
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [, , hostRoot, dataRoot, configPath] = process.argv;
  const config = configPath ? JSON.parse(await readFile(resolve(configPath), 'utf8')) : {};
  const wrapped = Object.hasOwn(config, 'profiles') || Object.hasOwn(config, 'qq');
  const app = await start({
    hostRoot, dataRoot,
    profiles: wrapped ? (config.profiles ?? {}) : config,
    qq: wrapped ? config.qq : undefined,
  });
  console.log(app.url);
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => requestClose(app.close));
}
