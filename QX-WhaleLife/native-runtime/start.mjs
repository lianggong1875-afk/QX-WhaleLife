/** 原生本地宿主启动器，负责参数/上游校验、原子文件锁、插件部署、试迁出站门禁与优雅停机；业务路由由挂载的插件提供。 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, link, lstat, mkdir, open, readFile, readdir, rename, realpath, rm, writeFile, cp } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { createTrialTransport } from '../move/trial-transport.mjs';
import { installRequestAudit, summarizeRequest, contextComposition } from './request-audit.mjs';
import { deployManagedLife } from './plugin-deploy.mjs';
import { previousDesktopProgram } from './previous-program.mjs';
import { isMoveDataRoot, createTrialOutbound } from '../move/trial-gate.mjs';
import {openPromptStudio, promptDefaults, projectPrivateHistory, applyDefaultChatLowEffort} from './qx-prompts.mjs';
import { HOST_PIN } from './host-release.mjs';

const FORMAT = 'QX_WHALELIFE_NATIVE_HOST_V1';
const NAME = 'qx-life';
const MOVE_STAMP = 'QX_ISOLATED_NATIVE_MOVE_V1';
const moduleDir = dirname(fileURLToPath(import.meta.url));
// The owned host reads QX-only policy helpers from this workspace when present.
process.env.QX_RUNTIME_ROOT = resolve(moduleDir, '..');
const QX_VERSION = JSON.parse(await readFile(join(moduleDir, '..', 'package.json'), 'utf8')).version;

class StartError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
function args(argv) {
  const out = Object.create(null);
  const accepted = new Set(['upstream', 'data', 'life-plugin']);
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.match(/^--([a-z-]+)$/)?.[1];
    if (!accepted.has(key) || out[key] || !argv[i+1] || !isAbsolute(argv[i+1]))
      throw new StartError(2, 'Usage: node start.mjs --upstream ABS --data ABS [--life-plugin ABS]');
    out[key] = resolve(argv[i+1]);
  }
  if (!out.upstream || !out.data) throw new StartError(2, 'Expected --upstream and --data absolute paths');
  return out;
}

const exists = async path => await access(path, constants.F_OK).then(() => true, error => {
  if (error.code === 'ENOENT') return false;
  throw error;
});
const eqPath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
async function ownedDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const actual = await realpath(path);
  // Do not transform a junction or symbolic link into an implicitly authorized host store.
  if (!eqPath(actual, path) || !(await lstat(path)).isDirectory())
    throw new StartError(3, 'Native data must be an ordinary, non-linked directory');
}
function inside(base, target) {
  const part = relative(base, target);
  return part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}
async function verifyUpstream(raw) {
  const root = await realpath(raw).catch(() => { throw new StartError(3, 'Pinned WhaleLife checkout not found'); });
  const git = (...a) => spawnSync('git', ['--no-optional-locks', '-C', root, ...a], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  const head = git('rev-parse', 'HEAD');
  if (head.status !== 0 || head.stdout.trim() !== HOST_PIN) throw new StartError(3, 'WhaleLife revision differs from QX pin');
  const changes = git('status', '--porcelain=v1', '--untracked-files=all', '--', 'core', 'market', 'package.json', 'package-lock.json', 'config.example.json');
  if (changes.status !== 0 || changes.stdout.trim()) throw new StartError(3, 'Pinned WhaleLife program or UI has local changes');
  if (!await exists(join(root, 'node_modules', 'ws', 'package.json'))) throw new StartError(3, 'Install pinned WhaleLife dependencies first');
  return root;
}
function sameOwner(a, b) {
  return a && b && a.pid === b.pid && a.instance === b.instance;
}
function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return true;
  if (pid === process.pid) return true;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}
async function readJson(path) { return JSON.parse(await readFile(path, 'utf8')); }
async function readReceipt(path, maxLinks = 1) {
  const before = await lstat(path);
  if (!before.isFile() || before.nlink>maxLinks || before.size>4096) throw new StartError(3, 'Invalid native runtime receipt');
  const file = await open(path, constants.O_RDONLY|(process.platform === "win32" ? 0 : (constants.O_NOFOLLOW ?? 0)));
  try {
    const opened = await file.stat();
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.nlink>maxLinks || opened.size>4096)
      throw new StartError(3, 'Native runtime receipt changed');
    return JSON.parse(await file.readFile('utf8'));
  } finally { await file.close(); }
}
async function checkData(data) {
  const entries = await readdir(data);
  const marker = join(data, 'native-runtime.format');
  if (!entries.includes('native-runtime.format')) {
    if (entries.some(name => !(isMoveDataRoot(data) && name === 'qx-move-isolated.format'))) throw new StartError(3, 'Refusing a nonempty data directory without a native format marker; use a new directory');
    return false;
  }
  const st = await lstat(marker);
  if (!st.isFile() || st.nlink !== 1 || st.size>128 || (await readFile(marker, 'utf8')).trim() !== FORMAT)
    throw new StartError(3, 'Unknown or linked native format marker');
  for (const name of ['native-runtime.json', 'native-runtime.lock']) {
    if (entries.includes(name)) {
      const record = await lstat(join(data, name)).catch(e => {if (e.code !== 'ENOENT')throw e;});
      if (record && !record.isFile()) throw new StartError(3, 'Linked or invalid native runtime receipt');
    }
  }
  return true;
}
async function acquire(data, owner) {
  const file = join(data, 'native-runtime.lock');
  // Atomic install of a *complete* record. A PID file written directly with wx
  // can leave an unverifiable empty lock if the owner dies between open and write.
  const source = join(data, '.native-lock-'+owner.instance);
  const handle = await open(source, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(owner)); await handle.sync(); } finally { await handle.close(); }
  try {
    for (let tries = 0; tries<4; tries++) {
      try { await link(source, file); return file; }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const old = await readReceipt(file, 2).catch(() => null);
        if (!old || !/^[a-f0-9]{32}$/.test(old.instance ?? '') || alive(old.pid))
          throw new StartError(4, 'Another native runtime owns the data, or the lock needs manual verification');
        // A crash after link() but before unlinking the private staging name
        // leaves two links. Only accept that exact pair, never a foreign link.
        const stamp = await lstat(file);
        if (stamp.nlink !== 1) {
          const staging = join(data, '.native-lock-'+old.instance);
          const leftover = await lstat(staging).catch(e => {if (e.code !== 'ENOENT')throw e;});
          if (!leftover?.isFile() || leftover.nlink !== 2 || stamp.dev !== leftover.dev || stamp.ino !== leftover.ino)
            throw new StartError(4, 'Native lock has an unknown link or is being reclaimed');
          await rm(staging, {force: true});
        }
        // Only one contender may claim a particular stale lock.
        const claim = join(data, '.expired-lock-'+old.instance);
        try { await link(file, claim); } catch (e) { if (e.code === 'EEXIST' || e.code === 'ENOENT') continue; throw e; }
        try {
          if (sameOwner(await readReceipt(file, 2).catch(() => null), old) && !alive(old.pid)) await rm(file, {force: true});
        } finally { await rm(claim, {force: true}); }
      }
    }
    throw new StartError(4, 'Unable to claim native runtime lock safely');
  } finally { await rm(source, {force: true}); }
}
async function installExplicitLife(host, source, instance) {
  const target = join(host, 'plugins', NAME);
  const manifest = join(source, 'plugin.yaml');
  if (!await exists(manifest)) throw new StartError(3, 'Expected a qx-life plugin source with its manifest');
  await ownedDirectory(dirname(target));
  if (await exists(target)) {
    await ownedDirectory(target);
    return; // normal start never rewrites installed plugins, state, or enablement
  }
  if (!/^id:\s*['"]?qx-life['"]?\s*$/m.test(await readFile(manifest, 'utf8')))
    throw new StartError(3, 'Life plugin manifest must use id qx-life');
  const stage = join(host, '.qx-plugin-stage-'+instance);
  try {
    await cp(source, stage, {
      recursive: true, force: false, errorOnExist: true,
      filter: async path => {
        if (path !== source && ['data', 'node_modules', '.git'].includes(path.split(sep).at(-1))) return false;
        if ((await lstat(path)).isSymbolicLink()) throw new StartError(3, 'Life plugin must not contain links');
        return true;
      },
    });
    await rename(stage, target);
  } finally { await rm(stage, {recursive: true, force: true}); }
}
async function bootstrap(root, data, settings, instance) {
  const host = join(data, 'host');
  for (const dir of [host, join(host, 'config'), join(host, 'memory'), join(host, 'memory', 'personas'), join(host, 'logs')]) await ownedDirectory(dir);
  const configFile = join(host, 'config', 'config.json');
  if (!await exists(configFile)) {
    const stock = await readJson(join(root, 'config.example.json'));
    const config = {...stock, web: {...stock.web, host: '127.0.0.1', port: 0, open_browser_on_start: false, lan_enabled: false},
      memory: {...stock.memory, history_scope: 'session'},
      personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model: null, permission: 'ask'}},
      channels: {...stock.channels, web: {...stock.channels.web, persona: 'qx', permission: 'ask'}}};
    const persona = join(host, 'memory', 'personas', 'qx.md');
    await writeFile(persona, '# 千星\n你是千星。用自然的中文交流。以真实的会话和记忆为准，不编造经历。\n', {
      flag: 'wx', mode: 0o600,
    }).catch(error => { if (error.code !== 'EEXIST') throw error; });
    const tmp = join(data, '.config-'+instance);
    try {
      await writeFile(tmp, JSON.stringify(config, null, 2)+'\n', {flag: 'wx', mode: 0o600});
      await link(tmp, configFile);
    } finally { await rm(tmp, {force: true}); }
  }
  const configStat = await lstat(configFile);
  if (!configStat.isFile() || configStat.isSymbolicLink()) throw new StartError(3, 'Native config must be a regular file');
  const config = await readJson(configFile);
  if (config.web?.host !== '127.0.0.1' || config.web?.lan_enabled || config.web?.media_roots?.length ||
      !Number.isInteger(config.web?.port) || config.web.port<0 || config.web.port>65535)
    throw new StartError(3, 'Native host requires numeric loopback and LAN disabled');
  if (config.memory?.root !== 'memory')
    throw new StartError(3, 'Memory root must remain isolated under this native data directory');
  for (const p of Object.values(config.personas ?? {})) {
    const path = resolve(host, p.file);
    if (!inside(join(host, 'memory', 'personas'), path) || eqPath(path, join(host, 'memory', 'personas')))
      throw new StartError(3, "Persona path must stay inside the native host's persona directory");
    if (await exists(path)) {
      const actual = await realpath(path);
      if (!eqPath(actual, path) || !(await lstat(path)).isFile()) throw new StartError(3, 'Persona file must not be linked');
    }
  }
  const source = settings['life-plugin'];
  if (source)await installExplicitLife(host, source, instance);
  const project = resolve(moduleDir, '..');
  const pluginTxn = source ? null : await deployManagedLife(host, project, instance, {
    previous: () => previousDesktopProgram(data, project),
  }).catch(() => {
    throw new StartError(3, 'Native Life plugin could not be safely updated; custom files and data were not overwritten.');
  });
  return {host, pluginTxn, qqPersona: config.personas?.qx ? resolve(host, config.personas.qx.file) : ''};
}

const disabledUpdates = {
  async view() { return { current: '0.1.22', supported: false, phase: 'idle',
    error: '由千星安装工具管理固定的 WhaleLife 版本。' }; },
  async check() { return this.view(); },
  async apply() { throw Object.assign(Error('请通过千星安装工具进行宿主更新。'), {status: 409}); },
};
function bindIdentity(server, endpoint, trial = false) {
  const original = server.listeners('request');
  if (original.length !== 1) throw new StartError(5, 'WhaleLife native request contract changed');
  const [handler] = original;
  const authority = new URL(endpoint.url);
  server.removeListener('request', handler);
  server.on('request', (req, res) => {
    const path = req.url?.split('?', 1)[0];
    if (trial && req.method === 'POST' && /^\/api\/(?:plugin(?:$|-updates)|community-plugins|official-plugins|diagnostics|console\/startup)/u.test(path ?? "")) {
      res.writeHead(403, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
      res.end(JSON.stringify({error: '搬家试验不允许安装、修改原生插件或打开原始诊断。'})); return;
    }
    if (path !== '/__qx_native_ready' && !(path === '/api/console/access' && req.method === 'POST'))
      return handler.call(server, req, res);
    const valid = req.socket.localAddress === '127.0.0.1' && req.socket.remoteAddress === '127.0.0.1' &&
      req.headers.host === authority.host && (!req.headers.origin || req.headers.origin === authority.origin);
    res.writeHead(!valid ? 403 : path === '/__qx_native_ready' && req.method === 'GET' ? 200 : 403, {
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    });
    res.end(JSON.stringify(valid && path === '/__qx_native_ready' && req.method === 'GET' ?
      endpoint : {error: '此千星宿主只允许本机访问；访问设置由安装工具保护。'}));
  });
}

async function main() {
  if (Number(process.versions.node.split('.')[0])<24) throw new StartError(2, 'Node.js 24 or newer is required');
  const settings = args(process.argv.slice(2));
  const root = await verifyUpstream(settings.upstream);
  if (inside(root, settings.data) || inside(settings.data, root) || inside(settings.data, moduleDir) || inside(resolve(moduleDir, '..'), settings.data))
    throw new StartError(3, 'Use a separate native data directory outside both source trees');
  await ownedDirectory(settings.data);
  const formatted = await checkData(settings.data);
  const moveMode = isMoveDataRoot(settings.data);
  const moveStamp = join(settings.data, 'qx-move-isolated.format');
  const mark = await lstat(moveStamp).catch(error => {if (error.code !== 'ENOENT')throw error;});
  if (moveMode && settings['life-plugin'])throw new StartError(3, 'The migration trial requires only the managed QX Life code');
  if (mark && (!moveMode || !mark.isFile() || mark.nlink !== 1 || mark.size>96 ||
    (await readFile(moveStamp, 'utf8')).trim() !== MOVE_STAMP))
    throw new StartError(3, 'A stamped migration trial must stay in its original isolated mode');
  if (moveMode && !mark && formatted)
    throw new StartError(3, 'An existing normal native host cannot be used as a migration trial');
  // A crash after claiming the lock must not strand a nonempty, unmarked profile.
  if (!formatted) {
    if (moveMode && !mark)await writeFile(moveStamp, MOVE_STAMP+'\n', {flag: 'wx', mode: 0o600});
    await writeFile(join(settings.data, 'native-runtime.format'), FORMAT+'\n', {flag: 'wx', mode: 0o600});
  }
  const instance = randomBytes(16).toString('hex');
  const owner = {pid: process.pid, instance};
  const file = await acquire(settings.data, owner);
  const info = join(settings.data, 'native-runtime.json');
  const background = join(settings.data, 'native-runtime.background');
  let modeTail = Promise.resolve();
  function mode(hidden) {
    modeTail = modeTail.then(async() => {
      if (hidden && ready && !moveMode)await writeFile(background, 'tray\n', {flag: 'wx', mode: 0o600}).catch(error => {if (error.code !== 'EEXIST')throw error;});
      else await rm(background, {force: true});
    }).catch(() => {process.stderr.write('QX-NATIVE-WARNING tray state could not be saved\n');});
  }
  let runtime, pluginTxn, moveTransport, restoreFetch, restoreAudit, restoreContinuity, requested = false, ready = false;
  const auditRows = []; let auditTail = Promise.resolve(), dashboardSettings, dashboard;
  function recordAudit(event) {
    if (event?.stage === 'private-turn')try {dashboard?.finish(event);} catch {process.stderr.write('QX-NATIVE-WARNING dashboard unavailable\n');}
    if (process.env.QX_NATIVE_AUDIT !== '1') return;
    auditRows.push(event); if (auditRows.length>32)auditRows.shift();
    const text = JSON.stringify({schema: 1, rows: auditRows})+'\n';
    auditTail = auditTail.then(async() => {
      const scratch = join(settings.data, '.request-audit-'+instance);
      try {await writeFile(scratch, text, {flag: 'wx', mode: 0o600});
        const target = join(settings.data, 'request-audit.json');
        try {await rename(scratch, target);}
        catch (error) {
          // On Windows a concurrent snapshot reader can briefly block replacement.
          if (process.platform !== 'win32' || error.code !== 'EPERM')throw error;
          await delay(15);
          await rename(scratch, target);
        }
      } finally { await rm(scratch, {force: true}); }
    }).catch(() => {process.stderr.write('QX-NATIVE-WARNING request audit unavailable\n');});
  }
  const io = createInterface({input: process.stdin, terminal: false});
  async function cleanup() {
    try {
      ready = false;
      mode(false); await modeTail;
      if (runtime) await runtime.close();
      restoreContinuity?.();
      restoreAudit?.();
      dashboardSettings?.close();
      if (moveTransport) {await moveTransport.close(); globalThis.fetch = restoreFetch; moveTransport = null;}
      if (pluginTxn) {await pluginTxn.rollback(); pluginTxn = null;}
      await auditTail;
      if (sameOwner(await readReceipt(info).catch(() => null), owner)) await rm(info, {force: true});
      if (sameOwner(await readReceipt(file).catch(() => null), owner)) await rm(file, {force: true});
    } finally {
      io.close(); process.stdin.pause();
    }
  }
  function stop() {
    requested = true;
    // Startup owns the transaction until it publishes readiness. During that
    // window a concurrent cleanup can delete the endpoint before it is renamed.
    if (ready) void cleanup().catch(reportFailure);
  }
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  io.on('line', line => {
    if (line.trim() === 'stop')stop();
    else if (ready && line.trim() === 'foreground')mode(false);
    else if (ready && line.trim() === 'background')mode(true);
  });
  io.on('close', stop);
  try {
    await rm(background, {force: true});
    const bootstrapped = await bootstrap(root, settings.data, settings, instance);
    const host = bootstrapped.host;
    pluginTxn = bootstrapped.pluginTxn;
    if (requested)return;
    if (moveMode) {
      const installed = await readdir(join(host, 'plugins'), {withFileTypes: true});
      if (installed.length !== 1 || installed[0].name !== NAME || !installed[0].isDirectory() || installed[0].isSymbolicLink())
        throw new StartError(3, 'The migration trial cannot load additional executable native plugins');
      const {Agent} = createRequire(join(root, 'package.json'))('undici');
      restoreFetch = globalThis.fetch;
      moveTransport = createTrialTransport({data: settings.data, agent: new Agent({connections: 2, pipelining: 1}), fetcher: restoreFetch});
      globalThis.fetch = moveTransport.fetch;
    }
    process.chdir(host);
    const core = await import(pathToFileURL(join(root, 'core', 'index.ts')).href);
    if (typeof core.boot !== 'function') throw new StartError(5, 'Pinned WhaleLife has no native boot entry point');
    process.env.QX_ONEBOT_WS = createRequire(join(root, 'package.json')).resolve('ws');
    process.env.QX_QQ_PERSONA = bootstrapped.qqPersona;
    runtime = await core.boot(host, disabledUpdates, () => !ready);
    let moveReceipt;
    const hasManagedContinuity = !moveMode && !settings['life-plugin'] && await exists(join(settings.data, 'qx-memory.sqlite'));
    if (hasManagedContinuity) {
      const {openContinuitySettings, QX_OWNER} = await import('../continuity/settings.mjs');
      const {openCacheDashboard} = await import('../continuity/cache-dashboard.mjs');
      dashboardSettings = openContinuitySettings(settings.data);
      dashboard = openCacheDashboard(dashboardSettings.db, QX_OWNER);
      runtime.sessions.services.qxModelFailure = dashboard.modelFailure;
      runtime.sessions.services.qxPrompts = runtime.llm.qxPrompts = openPromptStudio(dashboardSettings, await promptDefaults(root));
      const baseChat = runtime.llm.chat.bind(runtime.llm);
      runtime.llm.chat = (req, ...rest) => {
        const request = req.qxPrompt?.channel === 'desktop' ? projectPrivateHistory(req) : req;
        return baseChat(applyDefaultChatLowEffort(request), ...rest);
      };
      runtime.sessions.services.qxContextSnapshot = (id, messages, tools, hasHistory, replyId) => ({
        ...(hasHistory && replyId == null && runtime.sessions.services.qxLifecycle?.(id)),
        plan: contextComposition(summarizeRequest({messages, tools}, {pendingInput: false})),
        recent: hasHistory ? dashboard.contextView(id, replyId, {qxVersion: QX_VERSION, hostSha: HOST_PIN}) : null,
      });
    }
    if (process.env.QX_NATIVE_AUDIT === '1' || dashboard)restoreAudit = installRequestAudit(runtime.llm,
      event => recordAudit(moveReceipt ? {...event, move: moveReceipt} : event),
      {wire: !moveMode, dashboard, privateOnly: process.env.QX_NATIVE_AUDIT !== '1', activePlugins: () => runtime.runtime.list().filter(x => x.status === 'active').map(x => x.id)});
    if (hasManagedContinuity) {
      const {installContinuity} = await import('../continuity/native-bridge.mjs');
      const {contextPolicy, matchingHistory} = await import(pathToFileURL(join(root, 'core', 'session-context.ts')).href);
      const {persona:resolvePersona} = await import(pathToFileURL(join(root, 'core', 'persona.ts')).href);
      restoreContinuity = installContinuity(runtime, settings.data, {publish: recordAudit, contextPolicy, matchingHistory, resolvePersona});
    }
    if (moveMode) {
      const {snapshotActive} = await import('../move/ledger.mjs');
      const normalize = createTrialOutbound({data: settings.data, snapshot: snapshotActive, publish: value => {moveReceipt = value;}});
      const audited = runtime.llm.chat.bind(runtime.llm);
      runtime.llm.chat = (req, ...rest) => {
        const prepared = normalize(req);
        try {
          return moveTransport.run(async () => {
            const reply = await audited(prepared, ...rest);
            if (reply?.toolCalls?.length)throw Error('搬家试验拒绝执行模型返回的工具请求。');
            return reply;
          });
        } finally {moveReceipt = undefined;}
      };
    }
    if (!settings['life-plugin']) {
      const result = runtime.runtime.list().find(p => p.id === NAME);
      if (!result || !["active", "stopped"].includes(result.status)) {
        const reason = typeof result?.error === 'string'
          ? result.error.replace(/[A-Za-z]:\\[^\s;:,)]+|\/(?:Users|home|var|tmp)\/[^\s;:,)]+/gu, '<path>').slice(0, 160)
          : 'missing';
        process.stderr.write(`QX-NATIVE-WARNING plugin=${NAME} status=${result?.status ?? 'missing'} reason=${reason}\n`);
        throw new StartError(5, 'Native Life plugin did not load; restoring any verified previous program files.');
      }
    }
    if (requested)return;
    const {port, address} = runtime.web.server.address() ?? {};
    if (address !== '127.0.0.1' || !Number.isInteger(port)) throw new StartError(5, 'Native host did not bind loopback');
    const endpoint = {...owner, url: 'http://127.0.0.1:'+port};
    bindIdentity(runtime.web.server, endpoint, moveMode);
    const tmp = join(settings.data, '.native-endpoint-'+instance);
    try {await writeFile(tmp, JSON.stringify(endpoint)+'\n', {flag: 'wx', mode: 0o600}); await rename(tmp, info);}
    finally {await rm(tmp, {force: true});}
    if (requested)return;
    if (pluginTxn) {const txn = pluginTxn; pluginTxn = null; await txn.commit();}
    if (requested)return;
    process.stdout.write('QX-NATIVE-READY '+JSON.stringify(endpoint)+'\n');
    ready = true;
  } finally {
    if (!ready)await cleanup();
  }
}
function reportFailure(error) {
  // Unexpected provider/package exceptions can embed paths or credentials. Do not dump them.
  const code = error instanceof StartError ? error.code : 5;
  const message = error instanceof StartError ? error.message :
    error?.code === 'EADDRINUSE' ? 'Configured native console port is busy' : 'Native host could not start; verify dependencies, configuration and data permissions';
  process.stderr.write('QX-NATIVE-ERROR '+JSON.stringify({code, message})+'\n');
  process.exitCode = code;
}
main().catch(reportFailure);
