/** 离线回归测试：覆盖桌面/插件 P0-P2 健壮性修复（QQ 并发建连锁、DSH 工具防崩与草稿清理、书签边界、文件占用映射、念头白名单与 QQ 持续信匣拒读）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { deployManagedLife } from '../native-runtime/plugin-deploy.mjs';
import { mountCapabilities, registerTransientTool } from '../capabilities/catalog.mjs';
import { bookmarksCapability } from '../capabilities/bookmarks/index.mjs';
import { personalFiles } from '../home/personal-files.mjs';
import { createLifeEngine } from '../native-life/world.mjs';
import { createLetterPolicy, letterTurnAccess } from '../migration/letter-access.mjs';

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function rpcRequest(value, extraHeaders = {}) {
  return {
    headers: {
      origin: 'http://local.test',
      host: 'local.test',
      'content-type': 'application/json',
      ...extraHeaders,
    },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(JSON.stringify(value));
    },
  };
}

function rpcResponse() {
  return {
    writableEnded: false,
    destroyed: false,
    status: 0,
    body: null,
    writeHead(status) {
      this.status = status;
    },
    end(text) {
      this.body = text ? JSON.parse(text) : null;
      this.writableEnded = true;
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test(
  'qq-api: concurrent connect-local / connect races open only one QQ instance and reject invalid reply group mode',
  async (t) => {
  const scratch = mkdtempSync(join(realpathSync(tmpdir()), 'qx-qq-race-'));
  const hostDir = join(scratch, 'host');
  const root = join(scratch, 'data');
  const fakeAppData = join(scratch, 'appdata');
  const prevAppData = process.env.APPDATA;
  const prevLocalAppData = process.env.LOCALAPPDATA;
  mkdirSync(hostDir, { recursive: true });
  mkdirSync(root, { recursive: true });
  mkdirSync(join(fakeAppData, 'SnowCat', 'config'), { recursive: true });

  t.after(() => {
    if (prevAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = prevAppData;
    if (prevLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = prevLocalAppData;
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  process.env.APPDATA = fakeAppData;
  process.env.LOCALAPPDATA = fakeAppData;
  writeFileSync(
    join(fakeAppData, 'SnowCat', 'config', 'onebot11_91001.json'),
    JSON.stringify({
      network: {
        websocketServers: [
          {
            enable: true,
            host: '127.0.0.1',
            port: 3001,
            token: 'local-secret-token-1234',
            messagePostFormat: 'array',
          },
        ],
      },
    }),
  );

  const deployed = await deployManagedLife(hostDir, projectRoot, 'qq-race-test');
  await deployed.commit();
  const { registerQQConsoleRoutes } = await import(
    pathToFileURL(join(hostDir, 'plugins', 'qx-life', 'qq-api.mjs')).href
  );

  const session = 'web_' + 'a'.repeat(32);
  const routes = new Map();
  const ctx = {
    signal: new AbortController().signal,
    logger: { warn() {} },
    web: {
      page() {},
      api(path, handler) {
        routes.set(path, handler);
      },
    },
    sessions: {
      async current() {
        return session;
      },
      async currentPersona() {
        return 'qx';
      },
    },
  };

  let openQQCalls = 0;
  let persistGate = null;
  const state = {
    instance: undefined,
    disconnected: 'off',
    saved: null,
    restoring: null,
    lastRestoreError: '',
  };
  const openQQ = (_ctx, _db, _normal, setup) => {
    openQQCalls++;
    return {
      connection: 'conn-' + openQQCalls,
      setup,
      pictures: () => ({}),
      read: () => ({ connection: 'conn-' + openQQCalls, state: 'ready', rooms: [] }),
      modelView: async () => undefined,
      close() {},
    };
  };
  const chatModels = () => [{ id: 'chat-1', name: 'Chat 1', provider: 'p', version: 'v1' }];

  registerQQConsoleRoutes(ctx, {
    root,
    database: join(root, 'qq.sqlite'),
    normal: {},
    state,
    ready: Promise.resolve(),
    stop: async () => {
      state.instance = undefined;
    },
    persist: async () => {
      if (persistGate) await persistGate.promise;
    },
    openQQ,
    chatModels,
  });

  const route = routes.get('/plugins/qx-life/qq');
  const post = async (payload) => {
    const res = rpcResponse();
    await route(rpcRequest(payload), res, { signal: new AbortController().signal });
    return res;
  };

  // 1) Invalid group mode 'reply' must be rejected with 400 on both connect and connect-local.
  const badManual = await post({
    action: 'connect',
    session,
    connection: null,
    url: 'ws://127.0.0.1:3001/',
    account: '91001',
    accessToken: 'manual-token-123456',
    mode: 'observe',
    groups: [{ id: '55501', mode: 'reply' }],
  });
  assert.equal(badManual.status, 400);
  assert.equal(openQQCalls, 0);

  if (process.platform === 'win32') {
    const discovered = await post({ action: 'discover', session, connection: null });
    assert.equal(discovered.status, 200);
    const localChoice = discovered.body.choices.find((entry) => entry.account === '91001');
    assert.ok(localChoice, 'expected synthetic local SnowCat choice');

    const badLocal = await post({
      action: 'connect-local',
      session,
      connection: null,
      choice: localChoice.id,
      owner: '80001',
      groups: [{ id: '55501', mode: 'reply' }],
    });
    assert.equal(badLocal.status, 400);
    assert.equal(openQQCalls, 0);

    // 2) Concurrent connect-local requests racing across buildConnectSetup + persist: only ONE openQQ call.
    persistGate = deferred();
    const firstPromise = post({
      action: 'connect-local',
      session,
      connection: null,
      choice: localChoice.id,
      owner: '80001',
      groups: [{ id: '55501', mode: 'mention' }],
    });
    const secondPromise = post({
      action: 'connect-local',
      session,
      connection: null,
      choice: localChoice.id,
      owner: '80001',
      groups: [{ id: '55501', mode: 'listen' }],
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    persistGate.resolve();
    persistGate = null;
    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    const statuses = [first.status, second.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);
    assert.equal(openQQCalls, 1, 'concurrent connect-local must never open two QQ instances');
    assert.equal(state.connecting, false);
    state.instance = undefined;
  }

  // 3) Concurrent manual connect requests racing during persist: only ONE openQQ call and second gets 409.
  openQQCalls = 0;
  persistGate = deferred();
  const manualPayload = {
    action: 'connect',
    session,
    connection: null,
    url: 'ws://127.0.0.1:3001/',
    account: '91001',
    accessToken: 'manual-token-123456',
    mode: 'observe',
    groups: [{ id: '55501', mode: 'listen' }],
  };
  const m1 = post(manualPayload);
  const m2 = post(manualPayload);
  await new Promise((resolve) => setTimeout(resolve, 25));
  persistGate.resolve();
  persistGate = null;
  const [res1, res2] = await Promise.all([m1, m2]);
  assert.deepEqual([res1.status, res2.status].sort((a, b) => a - b), [200, 409]);
  assert.equal(openQQCalls, 1, 'concurrent connect must never open two QQ instances');
  assert.equal(state.connecting, false);
});

test(
  'connections: qx_dsh_handoff catches aborts/errors without throwing and clears activeRunner.draft on submit',
  async (t) => {
  const scratch = mkdtempSync(join(realpathSync(tmpdir()), 'qx-conn-hardening-'));
  const hostDir = join(scratch, 'host');
  const dataRoot = join(scratch, 'data');
  mkdirSync(hostDir, { recursive: true });
  mkdirSync(dataRoot, { recursive: true });

  const disposers = [];
  t.after(async () => {
    for (const fn of disposers.reverse()) await Promise.resolve().then(fn).catch(() => {});
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const deployed = await deployManagedLife(hostDir, projectRoot, 'conn-hardening-test');
  await deployed.commit();
  const { mountConnections } = await import(
    pathToFileURL(join(hostDir, 'plugins', 'qx-life', 'connections.ts')).href
  );

  const sid = 'web_' + 'b'.repeat(32);
  const tools = new Map();
  const routes = new Map();
  const warnings = [];
  let failOwner = false;
  let ownerGate = null;
  const latestUserText = '直接派单给 DSH 修复桌面脚本';
  const ctx = {
    signal: new AbortController().signal,
    logger: {
      warn(message) {
        warnings.push(message);
      },
    },
    sessions: {
      async currentPersona() {
        return 'qx';
      },
    },
    memory: {
      async localFacts() {
        return { binding: 'bind-1', current: true };
      },
    },
    tools: {
      registerTransient(def) {
        tools.set(def.name, def);
        return () => tools.delete(def.name);
      },
    },
    web: {
      api(path, handler) {
        routes.set(path, handler);
      },
    },
    effect(fn) {
      const dispose = fn();
      disposers.push(dispose);
      return dispose;
    },
  };

  mountConnections(ctx, {
    owner: async () => {
      if (ownerGate) await ownerGate.promise;
      if (failOwner) throw new Error('owner-store-down');
      return sid;
    },
    readJson: async (req) => {
      let raw = '';
      for await (const chunk of req) raw += chunk.toString('utf8');
      return JSON.parse(raw);
    },
    exchangePath: join(dataRoot, 'qx-task-exchange.sqlite'),
    publicLookup: { status: () => ({ revision: 1 }) },
    localSwitches: () => ({ bili: false, revision: 1 }),
    projectExperiences: { current: () => null, search: () => [] },
    turnUserText: () => latestUserText,
    dataRoot,
  });

  const handoff = tools.get('qx_dsh_handoff');
  assert.ok(handoff);
  const connRoute = routes.get('/plugins/qx-life/connections');
  const postConn = async (payload) => {
    const res = rpcResponse();
    await connRoute(
      rpcRequest(payload, { 'x-qx-checked-desktop': sid }),
      res,
      { signal: new AbortController().signal },
    );
    return res;
  };
  const makeSession = (signal = new AbortController().signal) => ({
    id: sid,
    channel: 'web',
    account: 'local',
    personaId: 'qx',
    origin: { channel: 'web' },
    signal,
  });

  // 1) Pre-aborted signal returns structured aborted result without throwing.
  const preAborted = new AbortController();
  preAborted.abort();
  const aborted1 = await handoff.run({ action: 'status' }, makeSession(preAborted.signal));
  assert.equal(aborted1.receipt?.status, 'aborted');
  assert.equal(aborted1.content?.状态, '未执行');

  // 2) Signal aborted mid-flight during await owner(ctx) returns structured aborted result without throwing.
  const midAbort = new AbortController();
  ownerGate = deferred();
  const midPromise = handoff.run({ action: 'prepare', title: '测试', summary: '内容' }, makeSession(midAbort.signal));
  midAbort.abort();
  ownerGate.resolve();
  ownerGate = null;
  const aborted2 = await midPromise;
  assert.equal(aborted2.receipt?.status, 'aborted');
  assert.equal(aborted2.content?.状态, '未执行');

  // 3) Unexpected throw from owner(ctx) returns structured error without escaping tool.run().
  failOwner = true;
  const errored = await handoff.run({ action: 'status' }, makeSession());
  failOwner = false;
  assert.equal(errored.receipt?.status, 'error');
  assert.equal(errored.content?.状态, '未执行');
  assert.equal(warnings.length, 1);

  // 4) With an active runner attached, submit clears stale activeRunner.draft.
  const started = await postConn({ action: 'startRunner', session: sid, confirmRunner: true });
  assert.equal(started.status, 200);
  const prepared = await handoff.run(
    { action: 'prepare', title: '旧草稿', summary: '待清理的草稿' },
    makeSession(),
  );
  assert.equal(prepared.receipt?.status, 'draft');
  const beforeView = await postConn({ action: 'dispatchView', session: sid });
  assert.equal(beforeView.body.result.draft?.id, prepared.receipt.id);

  const submitted = await handoff.run(
    {
      action: 'submit',
      title: '正式派单',
      summary: '核对并修复桌面启动参数',
      quote: '直接派单给 DSH 修复桌面脚本',
    },
    makeSession(),
  );
  assert.equal(submitted.receipt?.status, 'queued');
  assert.equal(submitted.receipt?.runnerAttached, true);

  const afterView = await postConn({ action: 'dispatchView', session: sid });
  assert.equal(afterView.body.result.draft, undefined, 'activeRunner.draft must be cleared after submit');
});

test(
  'bookmarks & catalog: invalid args and IO failures return structured errors without throwing out of tool.run()',
  async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-bookmarks-hardening-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  const tools = new Map();
  const warnings = [];
  const ctx = {
    logger: {
      warn(msg, detail) {
        warnings.push({ msg, detail });
      },
    },
    tools: {
      registerTransient(def) {
        tools.set(def.name, def);
        return () => tools.delete(def.name);
      },
    },
  };
  const host = mountCapabilities(ctx, { dataRoot: dir, entries: [bookmarksCapability] });
  t.after(() => host.dispose());

  const ownerSession = {
    id: 'web_' + 'c'.repeat(32),
    channel: 'web',
    account: 'local',
    personaId: 'qx',
    origin: { channel: 'web' },
  };

  // Whitespace or missing title returns structured error without throwing.
  const blankTitle = await tools.get('bookmark_save').run({ title: '   ' }, ownerSession);
  assert.deepEqual(blankTitle, { content: { ok: false, error: '书签需要标题' }, receipt: null });

  // Missing / whitespace id returns structured error without throwing.
  const emptyId = await tools.get('bookmark_remove').run({ id: '   ' }, ownerSession);
  assert.deepEqual(emptyId, { content: { ok: false, error: '缺少书签 id' }, receipt: null });

  // IO failure (squatted .tmp directory) returns structured error without throwing or leaking paths.
  mkdirSync(join(dir, 'qx-capability-bookmarks.json.tmp'));
  const ioFail = await tools.get('bookmark_save').run({ title: '灯塔' }, ownerSession);
  assert.equal(ioFail.receipt, null);
  assert.equal(ioFail.content.ok, false);
  assert.match(ioFail.content.error, /收藏夹本机文件暂时不可读写/);
  assert.equal(ioFail.content.error.includes(dir), false, 'IO error must not leak absolute paths');

  // Defense-in-depth wrapper in registerTransientTool catches unexpected throws without leaking raw error text.
  const disposeBoom = registerTransientTool(ctx, {
    name: 'boom_tool',
    description: 'test',
    schema: { type: 'object', properties: {}, additionalProperties: false },
    danger: 'safe',
    run() {
      throw new Error('SECRET_PATH_C:\\Users\\alice\\private.txt');
    },
  });
  t.after(() => disposeBoom());
  const caught = await tools.get('boom_tool').run({}, ownerSession);
  assert.equal(caught.receipt, null);
  assert.equal(caught.content.ok, false);
  assert.equal(caught.content.error.includes('SECRET_PATH'), false);
  assert.equal(warnings.length, 1);
});

test('personal-files: EBUSY and ENAMETOOLONG are mapped cleanly without raw unhandled throws', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'qx-home-ebusy-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  // Cross-platform verification that EBUSY and ENAMETOOLONG codes map cleanly in personalFiles().
  for (const code of ['EBUSY', 'ENAMETOOLONG']) {
    const op = { action: 'write', path: 'note.md' };
    Object.defineProperty(op, 'text', {
      enumerable: true,
      get() {
        throw Object.assign(new Error(code + ' simulated'), { code });
      },
    });
    const res = personalFiles(root, op, true);
    assert.equal(res.ok, false);
    assert.equal(res.code, code);
    assert.equal(typeof res.error, 'string');
    assert.ok(res.error.length > 0);
  }

  // Real Windows EBUSY test: moving a directory currently held as another process's working directory.
  if (process.platform === 'win32') {
    assert.equal(personalFiles(root, { action: 'mkdir', path: 'locked-dir' }, true).ok, true);
    const lockedPath = join(root, 'personal-space', 'locked-dir');
    const holder = spawn(process.execPath, ['-e', 'console.log("ready"); setTimeout(() => {}, 10000);'], {
      cwd: lockedPath,
    });
    try {
      await new Promise((resolve) => holder.stdout.once('data', resolve));
      const moved = personalFiles(root, { action: 'move', path: 'locked-dir', to: 'renamed-dir' }, true);
      assert.equal(moved.ok, false);
      assert.equal(moved.code, 'EBUSY');
      assert.match(moved.error, /占用/);
    } finally {
      holder.kill();
      await new Promise((resolve) => holder.once('exit', resolve));
    }
  }
});

test('thought-native: consider() rejects read-only get/ready actions and accepts valid mutating actions', async (t) => {
  const scratch = mkdtempSync(join(realpathSync(tmpdir()), 'qx-thought-allowlist-'));
  const hostDir = join(scratch, 'host');
  const personaFile = join(scratch, 'persona.md');
  writeFileSync(personaFile, '我是千星。');
  const prevPersona = process.env.QX_QQ_PERSONA;
  process.env.QX_QQ_PERSONA = personaFile;

  let at = Date.parse('2026-12-18T10:00:00+08:00');
  const world = createLifeEngine(':memory:', { now: () => at });
  const disposers = [];
  t.after(async () => {
    for (const fn of disposers.reverse()) await Promise.resolve().then(fn).catch(() => {});
    world.close();
    if (prevPersona === undefined) delete process.env.QX_QQ_PERSONA;
    else process.env.QX_QQ_PERSONA = prevPersona;
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const deployed = await deployManagedLife(hostDir, projectRoot, 'thought-allowlist-test');
  await deployed.commit();
  const { mountThoughts } = await import(
    pathToFileURL(join(hostDir, 'plugins', 'qx-life', 'thought-native.ts')).href
  );

  const scope = 'owner:10001';
  const { contact } = world.thoughts;
  contact.configure(scope, {
    rev: 0,
    settings: {
      ...contact.view(scope).settings,
      enabled: true,
      warmupMinutes: 0,
      cooldownMinutes: 0,
      quietFrom: 0,
      quietTo: 0,
      dailyCap: 10,
    },
  });

  const controller = new AbortController();
  let nextToolCall = null;
  let waitCurrent = null;
  const ctx = {
    signal: controller.signal,
    logger: { warn() {} },
    on() {},
    tools: { registerTransient() { return () => {}; } },
    web: { api() {} },
    effect(fn) {
      waitCurrent = fn();
      disposers.push(waitCurrent);
      return waitCurrent;
    },
    llm: {
      async chat() {
        return {
          finish_reason: 'stop',
          text: '',
          toolCalls: nextToolCall ? [nextToolCall] : [],
        };
      },
    },
  };
  const qq = {
    owner: () => ({
      scope,
      audience: scope,
      connection: 'conn-1',
      signal: controller.signal,
      verify: async () => true,
      reserve: () => ({ id: 'm1' }),
      unavailable: () => null,
      deliver: async () => 'sent',
    }),
  };
  const trigger = mountThoughts(ctx, world, qq, () => ({ resting: false, latest: null }));
  const source = { author: 'qx', origin: 'qq', ref: 'qq:seed' };

  // 1) Read-only 'get' must NOT consume the turn as 'decided'.
  const t1 = world.thoughts.change(scope, source, { action: 'add', text: '读一下试试', visibility: 'share' });
  nextToolCall = { name: 'qx_thought', arguments: JSON.stringify({ action: 'get', id: t1.id }) };
  trigger();
  await waitCurrent();
  assert.equal(contact.view(scope).reason, 'silent');
  assert.equal(world.thoughts.read(scope, { action: 'get', id: t1.id }).item.status, 'open');

  // 2) Read-only 'ready' must NOT consume the turn as 'decided'.
  at += 2 * 60_000;
  const t2 = world.thoughts.change(scope, source, { action: 'add', text: '再看就绪列表', visibility: 'share' });
  nextToolCall = { name: 'qx_thought', arguments: JSON.stringify({ action: 'ready', id: t2.id }) };
  trigger();
  await waitCurrent();
  assert.equal(contact.view(scope).reason, 'silent');
  assert.equal(world.thoughts.read(scope, { action: 'get', id: t2.id }).item.status, 'open');

  // 3) Valid mutating 'later' IS allowed and records 'decided'.
  at += 2 * 60_000;
  const t3 = world.thoughts.change(scope, source, { action: 'add', text: '晚点再提醒', visibility: 'share' });
  nextToolCall = { name: 'qx_thought', arguments: JSON.stringify({ action: 'later', id: t3.id, minutes: 30 }) };
  trigger();
  await waitCurrent();
  assert.equal(contact.view(scope).reason, 'decided');
  assert.equal(world.thoughts.read(scope, { action: 'get', id: t3.id }).item.afterAt, at + 30 * 60_000);

  // 4) Valid mutating 'drop' IS allowed and closes the thought.
  at += 2 * 60_000;
  const t4 = world.thoughts.change(scope, source, { action: 'add', text: '这条可以先放下', visibility: 'share' });
  nextToolCall = { name: 'qx_thought', arguments: JSON.stringify({ action: 'drop', id: t4.id }) };
  trigger();
  await waitCurrent();
  assert.equal(contact.view(scope).reason, 'decided');
  assert.equal(world.thoughts.read(scope, { action: 'get', id: t4.id }).item.status, 'dropped');
});

test(
  'private-context: QQ ownerRead honors standing letterPolicy holds and forwards letterAccess on notebook',
  async (t) => {
  const scratch = mkdtempSync(join(realpathSync(tmpdir()), 'qx-qq-letter-hold-'));
  const hostDir = join(scratch, 'host');
  mkdirSync(hostDir, { recursive: true });
  t.after(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  const deployed = await deployManagedLife(hostDir, projectRoot, 'qq-letter-hold-test');
  await deployed.commit();
  const { createPrivateContext } = await import(
    pathToFileURL(join(hostDir, 'plugins', 'qx-life', 'private-context.mjs')).href
  );

  const sessionId = 'web_' + 'd'.repeat(32);
  let doc = { revision: null, data: null };
  const letters = [
    { ordinal: 1, id: 'letter-1', rev: 1, title: '第一封私密信', body: 'SECRET_LETTER_ONE_BODY' },
    { ordinal: 2, id: 'letter-2', rev: 1, title: '第二封公开信', body: 'READABLE_LETTER_TWO_BODY' },
  ];
  const letterShelf = (n) => {
    if (n !== undefined) {
      const found = letters.find((row) => row.ordinal === n);
      return found ? { count: letters.length, ref: { id: found.id, rev: found.rev } } : { count: letters.length };
    }
    return { count: letters.length, items: letters.map(({ body: _, ...meta }) => meta) };
  };
  const readLetter = (n, pin) => {
    const found = pin?.id
      ? letters.find((row) => row.id === pin.id && row.rev === pin.rev)
      : letters.find((row) => row.ordinal === n);
    return found ?? null;
  };
  const memoryApi = {
    localFacts: async () => ({ binding: 'b1', current: true }),
    readDocument: async (id) => {
      if (id !== sessionId) throw new Error('unknown session');
      return doc;
    },
    saveDocument: async (id, { data }) => {
      assert.equal(id, sessionId);
      doc = { revision: 'rev-1', data };
      return doc;
    },
  };
  const letterPolicy = createLetterPolicy({ memory: memoryApi, letterShelf, warn() {} });

  let trustedSession = sessionId;
  let currentWebSession = sessionId;
  const privateCtx = createPrivateContext({
    ctx: {
      memory: memoryApi,
      sessions: { current: async () => currentWebSession },
    },
    dataRoot: scratch,
    world: { snapshot: () => ({ now: Date.now(), activities: [] }) },
    memory: { status: () => ({ total: 0, active: 0 }), sessionRecords: () => [] },
    settings: { enabled: () => false },
    rankSessionNotes: null,
    cycle: { recallPaused: () => false, lookupDiary: () => null },
    hip: { recall: () => [] },
    selfKnowledge: { brief: () => ({}), contextValue: () => ({}) },
    selection: new Map(),
    toolTurns: new Map(),
    recallLimit: () => 5,
    pendingTargets: () => new Set(),
    trusted: async () => trustedSession,
    webSession: (id) => /^web_[a-f0-9]{32}$/u.test(id),
    warn() {},
    letterPolicy,
    assetSummary: () => ({}),
    letterShelf,
    readLetter,
    notebookRead: ({ kind }) => ({ items: [{ kind, title: '手记样例' }], total: 1, nextOffset: null }),
  });

  // Record a desktop standing hold on letter #1.
  letterPolicy.record(sessionId, letterTurnAccess('不要再读第一封信。').changes);

  // 1) QQ ownerRead refuses to open held letter #1, while letter #2 remains readable.
  const heldRead = await privateCtx.ownerRead({ kind: 'letter', ordinal: 1 }, undefined, { text: '读第一封信' });
  assert.equal(heldRead.ok, false);
  assert.match(heldRead.error, /不要再读/);
  assert.equal(heldRead.信件原文, undefined);

  const allowedRead = await privateCtx.ownerRead({ kind: 'letter', ordinal: 2 }, undefined, { text: '读第二封信' });
  assert.equal(allowedRead.ok, true);
  assert.equal(allowedRead.信件原文, 'READABLE_LETTER_TWO_BODY');

  // 2) QQ ownerRead(notebook, query='信') forwards letterAccess so held letter #1 is marked unreadable.
  const nbLetters = await privateCtx.ownerRead(
    { kind: 'notebook', query: '信' },
    undefined,
    { text: '翻翻手记里的信' },
  );
  assert.equal(nbLetters.ok, true);
  assert.equal(nbLetters.kind, 'notebook');
  const firstEntry = nbLetters.条目.find((item) => item.序号 === 1);
  const secondEntry = nbLetters.条目.find((item) => item.序号 === 2);
  assert.equal(firstEntry.可读, false);
  assert.match(firstEntry.状态, /不要再读/);
  assert.equal(secondEntry.可读, true);

  // 3) Per-turn refusal also gates notebook(query='信').
  const nbStopped = await privateCtx.ownerRead(
    { kind: 'notebook', query: '信' },
    undefined,
    { text: '今天不要读信' },
  );
  assert.equal(nbStopped.ok, false);
  assert.match(nbStopped.error, /拒绝/);

  // 4) When desktop switched persona (trusted() is null) but web session exists, hold is still honored;
  //    when no desktop web session can be verified, ownerRead fails closed.
  trustedSession = null;
  const fallbackHeld = await privateCtx.ownerRead({ kind: 'letter', ordinal: 1 }, undefined, { text: '读第一封信' });
  assert.equal(fallbackHeld.ok, false);
  assert.match(fallbackHeld.error, /不要再读/);

  currentWebSession = null;
  const failClosed = await privateCtx.ownerRead({ kind: 'letter', ordinal: 2 }, undefined, { text: '读第二封信' });
  assert.equal(failClosed.ok, false);
  assert.match(failClosed.error, /无法核对/);
});
