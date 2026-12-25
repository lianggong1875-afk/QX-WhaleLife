/** 回归测试 post-PR-#40 安全与生命周期修复：日记中止 Promise.race、工具异常兜底、读信/计划边界、DNS SSRF 与技能密钥校验。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openPrivateCycle } from '../life/private-cycle.mjs';
import { openSkillLibrary } from '../native-life/agent-skills.mjs';
import { registerAgentTools, resolvePublicHost, runWebFetch } from '../native-life/agent-tools.mjs';
import { cstMinute } from '../native-life/chat-appointments.mjs';
import { createLifeEngine } from '../native-life/world.mjs';
import { deployManagedLife } from '../native-runtime/plugin-deploy.mjs';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));

function makePrivateSession(id, signal) {
  return {
    id,
    channel: 'web',
    account: 'local',
    personaId: 'qx',
    origin: { channel: 'web' },
    ...(signal ? { signal } : {}),
  };
}

function createTrackedBody(text, onCancel) {
  let sent = false;
  return new ReadableStream({
    pull(controller) {
      if (sent) {
        controller.close();
        return;
      }
      sent = true;
      controller.enqueue(new TextEncoder().encode(text));
    },
    cancel() {
      onCancel();
    },
  });
}

test('private-cycle: aborting in-flight chat that later rejects emits zero unhandledRejection, while early rejection still fails', async t => {
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);

  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'qx-post40-cycle-'));
  const nowMs = Date.parse('2026-12-16T20:31:00+08:00');
  const modelId = 'fixture-model';
  const handles = [];
  t.after(async () => {
    process.off('unhandledRejection', onUnhandled);
    for (const handle of handles) await handle.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function openDiaryFixture(dbName, chat) {
    const dbPath = join(dir, dbName);
    writeFileSync(dbPath, '', { mode: 0o600 });
    const cycle = openPrivateCycle(dbPath, {
      now: () => nowMs,
      models: () => [{ id: modelId, name: '合成模型', callable: true }],
      connection: () => ({
        id: modelId,
        type: 'chat',
        base_url: 'http://127.0.0.1:41111/v1',
        provider_id: 'synthetic',
        model: 'fixture',
        protocol: 'openai-compatible',
      }),
      chat,
      events: () => [{ id: 'ev-diary', type: 'owner-completed', class: 'owner-reported', at: nowMs - 1000 }],
      memories: () => [],
      transcripts: async () => [],
    });
    handles.push(cycle);
    cycle.configure({
      revision: cycle.view().revision,
      enabled: true,
      autoMemory: true,
      recallPaused: false,
      modelId,
      dailyAt: '20:30',
    });
    return cycle;
  }

  // Case 1: cancellation wins Promise.race, then pending chat rejects later -> zero unhandledRejection
  const started = Promise.withResolvers();
  const deferred = Promise.withResolvers();
  const cycleAbort = openDiaryFixture('abort.sqlite', () => {
    started.resolve();
    return deferred.promise;
  });
  const outer = new AbortController();
  const runPromise = cycleAbort.run({ manual: true, signal: outer.signal });
  await started.promise;
  outer.abort();
  const abortResult = await runPromise;
  assert.equal(abortResult.status, 'uncertain');
  assert.equal(abortResult.reason, 'cancelled');
  deferred.reject(new Error('late-chat-abort-rejection'));

  // Case 2: chat rejects BEFORE cancellation -> Promise.race must still reject into catch handler
  const cycleFail = openDiaryFixture('fail.sqlite', async () => {
    throw Object.assign(new Error('upstream-502'), { status: 502 });
  });
  const failResult = await cycleFail.run({ manual: true });
  assert.equal(failResult.status, 'uncertain');
  assert.notEqual(failResult.reason, 'cancelled');

  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(unhandled, [], 'no unhandledRejection should fire when losing diary chat rejects');
});

test('private-tools: qx_home catches abort/errors, notebook query=信 honors letterAccess.stop, and plan accepts natural-language when', async t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'qx-post40-private-'));
  const hostDir = join(dir, 'host');
  const now = Date.parse('2026-12-18T04:00:00.000Z');
  const world = createLifeEngine(':memory:', { now: () => now });
  t.after(() => {
    world.close();
    rmSync(dir, { recursive: true, force: true });
  });

  await (await deployManagedLife(hostDir, projectRoot, 'post40-private-test')).commit();
  const { registerPrivateTools, readLettersView } = await import(
    pathToFileURL(join(hostDir, 'plugins', 'qx-life', 'private-tools.mjs')).href
  );

  const tools = new Map();
  const sid = 'web_' + '4'.repeat(32);
  let trustedImpl = async () => sid;
  let shelfCalls = 0;
  const letterShelf = () => {
    shelfCalls++;
    return { count: 1, items: [{ ordinal: 1, id: 'letter-1', title: '给未来的一封信', rev: 1 }] };
  };
  const readLetter = () => ({ id: 'letter-1', rev: 1, body: '绝密信件正文' });
  const toolTurns = new Map([[sid, {
    workspace: true,
    explicitWorkspace: false,
    topic: null,
    letters: new Map(),
    letterAccess: { read: false, allowed: null, blocked: new Set(), stop: true, inventoryOnly: false },
    selfRead: false,
    messageId: 'msg-1',
    binding: 'b-1',
    noRecall: false,
  }]]);

  registerPrivateTools({
    ctx: {
      memory: {
        localFacts: async () => ({ current: true, binding: 'b-1' }),
      },
      sessions: {
        currentPersona: async () => 'qx',
      },
      tools: {
        registerTransient(def) {
          tools.set(def.name, def);
          return () => tools.delete(def.name);
        },
      },
    },
    dataRoot: dir,
    world,
    cycle: { recallPaused: () => false },
    toolTurns,
    trusted: () => trustedImpl(),
    webSession: id => id === sid,
    letterShelf,
    readLetter,
    notebookRead: () => ({ items: [], total: 0, nextOffset: null }),
    letterPolicy: { access: async () => ({ stop: true }) },
    warn: () => {},
  });

  // 1a. qx_home catches pre-aborted signal without throwing
  const abortedController = new AbortController();
  abortedController.abort();
  const homeAborted = await tools.get('qx_home').run(
    { action: 'list' },
    makePrivateSession(sid, abortedController.signal),
  );
  assert.equal(homeAborted.content.状态, '未执行');
  assert.equal(homeAborted.receipt.status, 'aborted');

  // 1b. qx_home catches unexpected errors (e.g. locked file / trusted failure) without escaping tool.run()
  trustedImpl = async () => {
    throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
  };
  const homeErr = await tools.get('qx_home').run({ action: 'list' }, makePrivateSession(sid));
  assert.equal(homeErr.content.状态, '未执行');
  assert.equal(homeErr.receipt.status, 'error');
  trustedImpl = async () => sid;

  // 2. readLettersView and qx_read_local_memory(view='notebook', query='信') enforce letterAccess.stop
  const directBlocked = readLettersView(
    { letterShelf, readLetter },
    { lookup: {}, query: '', offset: 0, limitArg: 12, turn: { letterAccess: { stop: true } } },
  );
  assert.equal(directBlocked.receipt.status, 'owner-opt-out');
  assert.equal(shelfCalls, 0, 'readLettersView must not query letterShelf when letterAccess.stop is true');

  const notebookBlocked = await tools.get('qx_read_local_memory').run(
    { view: 'notebook', query: '信' },
    makePrivateSession(sid),
  );
  assert.equal(notebookBlocked.receipt.status, 'owner-opt-out');
  assert.equal(notebookBlocked.content.状态, '未读取');
  assert.equal(shelfCalls, 0, 'notebook query="信" must not bypass letterAccess.stop');

  // 3. qx_life_plan(action='plan') accepts natural-language when
  const plan = tools.get('qx_life_plan');
  const created = await plan.run(
    { action: 'plan', title: '整理书桌和绘本', when: '明天下午三点' },
    makePrivateSession(sid),
  );
  assert.equal(created.receipt.changed, true);
  const scheduled = world.snapshot().activities.find(row => row.id === created.receipt.id);
  assert.ok(scheduled);
  assert.equal(scheduled.dueAt, cstMinute('2026-12-19 15:00'));

  const badPlan = await plan.run(
    { action: 'plan', title: '没有时间的计划', when: '某一天吧' },
    makePrivateSession(sid),
  );
  assert.equal(badPlan.receipt.status, 'invalid');
});

test('agent-tools: qx_skill, qx_review_candidates, and qx_web_lookup catch ensureOwnerAccess, abort, and storage throws', async () => {
  const sid = 'web_' + '7'.repeat(32);

  function mountTools(overrides = {}) {
    const tools = new Map();
    const registerWeb = registerAgentTools({
      ctx: {
        tools: {
          registerTransient(def) {
            tools.set(def.name, def);
            return () => tools.delete(def.name);
          },
        },
      },
      trusted: async () => sid,
      webSession: id => id === sid,
      permits: async () => true,
      skills: {
        list: () => [],
        read: () => null,
        save: () => ({ id: 'x', created: true }),
        retire: () => null,
      },
      memory: {
        records: () => [],
        review: () => ({ status: 'current', text: 'ok' }),
      },
      cycle: { recallPaused: () => false },
      changed: () => {},
      turnUserText: () => '把这条候选转正吧',
      ...overrides,
    });
    registerWeb();
    return tools;
  }

  // Case 1: ensureOwnerAccess (permits) throws AbortError on all 3 tools
  const abortTools = mountTools({
    permits: async (_req, signal) => {
      signal?.throwIfAborted();
      throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    },
  });
  const aborted = new AbortController();
  aborted.abort();
  const abortedSession = makePrivateSession(sid, aborted.signal);
  for (const [name, args] of [
    ['qx_skill', { action: 'list' }],
    ['qx_review_candidates', { action: 'list' }],
    ['qx_web_lookup', { action: 'fetch_url', url: 'https://example.com' }],
  ]) {
    const res = await abortTools.get(name).run(args, abortedSession);
    assert.equal(res.content.状态, '未执行', `${name} must return structured failure on abort`);
    assert.equal(res.receipt.status, 'aborted', `${name} must report aborted status`);
  }

  // Case 2: ensureOwnerAccess (trusted) throws unexpected storage error on all 3 tools
  const trustedFailTools = mountTools({
    trusted: async () => {
      throw new Error('session-db-locked');
    },
  });
  const liveSession = makePrivateSession(sid);
  for (const [name, args] of [
    ['qx_skill', { action: 'list' }],
    ['qx_review_candidates', { action: 'list' }],
    ['qx_web_lookup', { action: 'search', query: '测试' }],
  ]) {
    const res = await trustedFailTools.get(name).run(args, liveSession);
    assert.equal(res.content.状态, '未执行', `${name} must catch trusted() failure`);
    assert.equal(res.receipt.status, 'error', `${name} must report error status`);
  }

  // Case 3: qx_review_candidates catches memory.records() throw and changed() throw
  const recordsFailTools = mountTools({
    memory: {
      records: () => {
        throw new Error('sqlite-busy');
      },
      review: () => ({ status: 'current', text: 'ok' }),
    },
  });
  const listErr = await recordsFailTools.get('qx_review_candidates').run({ action: 'list' }, liveSession);
  assert.equal(listErr.content.状态, '未执行');
  assert.equal(listErr.receipt.status, 'error');

  const changedFailTools = mountTools({
    changed: () => {
      throw new Error('changed-hook-failed');
    },
  });
  const approveErr = await changedFailTools.get('qx_review_candidates').run(
    { action: 'approve', ids: ['cand-1'], quote: '把这条候选转正吧' },
    liveSession,
  );
  assert.equal(approveErr.content.状态, '未执行');
  assert.equal(approveErr.receipt.status, 'error');
});

test('agent-tools: DNS-based SSRF guard blocks private DNS resolutions on initial URL and redirects, and fails closed on DNS errors', async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  // 1. Direct initial URL resolving to private/loopback/metadata/CGNAT/mixed IPs is blocked BEFORE fetch()
  const privateTargets = [
    { host: 'rebind-loopback.test', records: [{ address: '127.0.0.1', family: 4 }] },
    { host: 'rebind-meta.test', records: [{ address: '169.254.169.254', family: 4 }] },
    { host: 'rebind-v6-loopback.test', records: [{ address: '::1', family: 6 }] },
    { host: 'rebind-cgnat.test', records: [{ address: '100.64.0.1', family: 4 }] },
    { host: 'rebind-mapped.test', records: [{ address: '::ffff:127.0.0.1', family: 6 }] },
    {
      host: 'rebind-mixed.test',
      records: [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }],
    },
  ];

  for (const target of privateTargets) {
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls++;
      return new Response('should-never-fetch', { status: 200 });
    };
    const res = await runWebFetch(`https://${target.host}/secret`, undefined, {
      lookup: async () => target.records,
    });
    assert.equal(res.receipt.status, 'blocked-host', `${target.host} must be blocked`);
    assert.equal(fetchCalls, 0, `${target.host} must be rejected before fetch()`);
  }

  // 2. Fail closed when DNS lookup throws or returns empty records
  for (const [label, badLookup] of [
    ['DNS error', async () => { throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }); }],
    ['empty records', async () => []],
  ]) {
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls++;
      return new Response('should-never-fetch', { status: 200 });
    };
    const res = await runWebFetch('https://missing.test/page', undefined, { lookup: badLookup });
    assert.equal(res.receipt.status, 'dns-failed', `${label} must fail closed`);
    assert.equal(fetchCalls, 0, `${label} must not call fetch()`);
  }

  // 3. Redirect hop whose target domain resolves to private IP is blocked and cancels redirect body
  for (const [redirectHost, ip] of [
    ['internal-hop.test', '127.0.0.1'],
    ['meta-hop.test', '169.254.169.254'],
    ['v6-hop.test', '::1'],
    ['cgnat-hop.test', '100.64.0.1'],
  ]) {
    let fetchCalls = 0;
    let bodyCancelled = 0;
    globalThis.fetch = async () => {
      fetchCalls++;
      return new Response(createTrackedBody('redirect', () => bodyCancelled++), {
        status: 302,
        headers: { location: `https://${redirectHost}/internal` },
      });
    };
    const lookup = async host => {
      if (host === 'public.test') return [{ address: '93.184.216.34', family: 4 }];
      if (host === redirectHost) return [{ address: ip, family: ip.includes(':') ? 6 : 4 }];
      throw new Error(`unexpected host ${host}`);
    };
    const res = await runWebFetch('https://public.test/start', undefined, { lookup });
    assert.equal(res.receipt.status, 'blocked-host', `redirect to ${redirectHost} (${ip}) must be blocked`);
    assert.equal(fetchCalls, 1, `must not fetch blocked redirect hop ${redirectHost}`);
    assert.equal(bodyCancelled, 1, `must cancel redirect body before blocking ${redirectHost}`);
  }

  // 4. resolvePublicHost allows literal public IPs without DNS lookup and verifies public domain records
  let literalLookupCalled = false;
  const literalOk = await resolvePublicHost('8.8.8.8', async () => {
    literalLookupCalled = true;
    return [];
  });
  assert.equal(literalOk.ok, true);
  assert.equal(literalLookupCalled, false);

  // 5. Aborting while DNS lookup is pending emits zero unhandledRejection
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  const lookupDeferred = Promise.withResolvers();
  const controller = new AbortController();
  const pendingResolve = resolvePublicHost('slow.test', () => lookupDeferred.promise, controller.signal);
  controller.abort();
  await assert.rejects(pendingResolve);
  lookupDeferred.reject(new Error('late-dns-failure'));
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(unhandled, []);
});

test('agent-skills: secret patterns in trigger or tags are rejected without creating skill files', t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'qx-post40-skills-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const lib = openSkillLibrary(root);

  const cases = [
    {
      name: 'secret in trigger (api_key)',
      input: { title: '触发器测试', trigger: '使用 api_key=abc123456789 时', content: '安全正文' },
    },
    {
      name: 'secret in trigger (bearer)',
      input: { title: '触发器测试2', trigger: '携带 Bearer my-secret-token', content: '安全正文' },
    },
    {
      name: 'secret in tags (sk- token)',
      input: { title: '标签测试', trigger: '日常排错', content: '安全正文', tags: ['排错', 'sk-1234567890abcdef'] },
    },
    {
      name: 'secret split across tags (bearer + token)',
      input: { title: '标签拼接测试', trigger: '日常排错', content: '安全正文', tags: ['bearer', 'token123'] },
    },
    {
      name: 'long private key header in tag',
      input: { title: '私钥标签测试', trigger: '日常排错', content: '安全正文', tags: ['-----BEGIN OPENSSH PRIVATE KEY-----'] },
    },
  ];

  for (const item of cases) {
    assert.throws(() => lib.save(item.input), /skill-contains-secret/u, item.name);
  }
  assert.equal(existsSync(lib.dir), false, 'rejected saves must not create skill directory or files');
});
