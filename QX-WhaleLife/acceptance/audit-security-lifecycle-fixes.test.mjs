/** 回归测试 PR #40：SSRF 边界与重定向校验、Promise.race 败者拒绝防护、日记异常清理、日程改期、QQ 思考模型预算与技能原子写入清理。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openArbiter } from '../continuity/arbiter.mjs';
import { openCacheDashboard } from '../continuity/cache-dashboard.mjs';
import { openHippocampus } from '../continuity/hippocampus.mjs';
import { openContinuitySettings, QX_OWNER } from '../continuity/settings.mjs';
import { semanticFixture } from '../continuity/tests/semantic-fixture.mjs';
import { openPrivateCycle } from '../life/private-cycle.mjs';
import { openCloudMemory } from '../memory/cloud.mjs';
import { openSkillLibrary } from '../native-life/agent-skills.mjs';
import { isPrivateHost, registerAgentTools } from '../native-life/agent-tools.mjs';
import { cstMinute } from '../native-life/chat-appointments.mjs';
import { createLifeEngine } from '../native-life/world.mjs';
import { deployManagedLife } from '../native-runtime/plugin-deploy.mjs';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));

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

function createWebLookupHarness() {
  const tools = new Map();
  const sid = 'web_' + 'a'.repeat(32);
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
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
  });
  registerWeb();
  const session = {
    id: sid,
    channel: 'web',
    account: 'local',
    personaId: 'qx',
    origin: { channel: 'web' },
  };
  return { webLookup: tools.get('qx_web_lookup'), session };
}

test('isPrivateHost blocks loopback, private, CGNAT, link-local, ULA, and IPv4-mapped IPv6 hosts', () => {
  const blocked = [
    '',
    'localhost',
    'localhost.',
    'sub.localhost',
    '0.0.0.0',
    '10.0.0.1',
    '127.0.0.1',
    '100.64.0.1',
    '100.127.255.254',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '::',
    '[::]',
    '::1',
    '[::1]',
    '0:0:0:0:0:0:0:1',
    '[::ffff:127.0.0.1]',
    '[::ffff:7f00:1]',
    '[::ffff:192.168.1.1]',
    '0:0:0:0:0:ffff:127.0.0.1',
    '[fc00::1]',
    '[fd12:3456::1]',
    '[fe80::1]',
    '[fe90::1]',
    '[fea0::1]',
    '[febf::1]',
    'printer.local',
    'printer.local.',
    'api.internal',
  ];
  for (const host of blocked) {
    assert.equal(isPrivateHost(host), true, `expected ${host} to be blocked`);
  }

  const allowed = [
    'example.com',
    '8.8.8.8',
    '100.63.255.255',
    '100.128.0.1',
    '172.15.0.1',
    '172.32.0.1',
    '[2606:4700:4700::1111]',
  ];
  for (const host of allowed) {
    assert.equal(isPrivateHost(host), false, `expected ${host} to be allowed`);
  }
});

test('runWebFetch enforces manual redirect SSRF guards, hop limits, and body stream cancellation', async () => {
  const { webLookup, session } = createWebLookupHarness();
  const originalFetch = globalThis.fetch;

  const cases = [
    {
      name: '302 to loopback 127.0.0.1 is blocked',
      start: 'https://example.com/start',
      location: 'http://127.0.0.1/admin',
      expectedStatus: 'blocked-host',
    },
    {
      name: '302 to cloud metadata 169.254.169.254 is blocked',
      start: 'https://example.com/start',
      location: 'http://169.254.169.254/latest/meta-data/',
      expectedStatus: 'blocked-host',
    },
    {
      name: '302 to file:// scheme is blocked',
      start: 'https://example.com/start',
      location: 'file:///etc/passwd',
      expectedStatus: 'invalid-url',
    },
  ];

  try {
    for (const item of cases) {
      let calls = 0;
      let cancelled = 0;
      globalThis.fetch = async (_url, init) => {
        calls++;
        assert.equal(init.redirect, 'manual');
        return new Response(createTrackedBody('redirect', () => cancelled++), {
          status: 302,
          headers: { location: item.location },
        });
      };
      const result = await webLookup.run({ action: 'fetch_url', url: item.start }, session);
      assert.equal(result.receipt.status, item.expectedStatus, item.name);
      assert.equal(calls, 1, `${item.name}: must not follow blocked redirect`);
      assert.equal(cancelled, 1, `${item.name}: must cancel redirect response body`);
    }

    // >5 redirect hops rejected and all redirect bodies cancelled
    let hopCalls = 0;
    let hopCancelled = 0;
    globalThis.fetch = async (url, init) => {
      hopCalls++;
      assert.equal(init.redirect, 'manual');
      return new Response(createTrackedBody('hop', () => hopCancelled++), {
        status: 302,
        headers: { location: `/hop-${hopCalls}` },
      });
    };
    const tooMany = await webLookup.run({ action: 'fetch_url', url: 'https://example.com/loop' }, session);
    assert.equal(tooMany.receipt.status, 'too-many-redirects');
    assert.equal(hopCalls, 6);
    assert.equal(hopCancelled, 6);

    // Valid public relative redirect succeeds and cancels redirect response body
    const visited = [];
    let redirectCancelled = 0;
    globalThis.fetch = async (url, init) => {
      visited.push(url);
      assert.equal(init.redirect, 'manual');
      if (visited.length === 1) {
        return new Response(createTrackedBody('moved', () => redirectCancelled++), {
          status: 302,
          headers: { location: '/final/article' },
        });
      }
      return new Response('<html><head><title>公开文章</title></head><body><p>正文内容</p></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    };
    const ok = await webLookup.run({ action: 'fetch_url', url: 'https://example.com/old' }, session);
    assert.equal(ok.receipt.ok, true);
    assert.equal(ok.content.url, 'https://example.com/final/article');
    assert.equal(ok.content.标题, '公开文章');
    assert.equal(ok.content.正文摘录, '正文内容');
    assert.equal(redirectCancelled, 1);

    // Oversized body (>256 KiB) stops reading early and cancels the stream reader
    let oversizedCancelled = 0;
    let chunksPulled = 0;
    globalThis.fetch = async () => {
      const stream = new ReadableStream({
        pull(controller) {
          chunksPulled++;
          controller.enqueue(new Uint8Array(65_536).fill(65));
        },
        cancel() {
          oversizedCancelled++;
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    };
    const capped = await webLookup.run({ action: 'fetch_url', url: 'https://example.com/large.txt' }, session);
    assert.equal(capped.receipt.ok, true);
    assert.equal(capped.content.正文摘录.length, 5_000);
    assert.equal(oversizedCancelled, 1, 'readBoundedText must cancel truncated body stream');
    assert.ok(chunksPulled <= 5, `expected bounded pulls, got ${chunksPulled}`);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Promise.race losing arms in hippocampus-run and cloud rerank never leak unhandledRejections', async t => {
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));

  // 1. hippocampus-run: abort wins Promise.race while pending provider rejects later
  const hipRoot = mkdtempSync(join(realpathSync(tmpdir()), 'qx-pr40-hip-'));
  const at = Date.parse('2026-01-01T04:00:00Z');
  const sid = 'web_' + '9'.repeat(32);
  const memory = openArbiter(hipRoot, QX_OWNER, { now: () => at });
  const settings = openContinuitySettings(hipRoot);
  const hip = openHippocampus(settings.db, QX_OWNER, { memory, now: () => at });
  const writer = semanticFixture(memory, QX_OWNER, () => at);
  t.after(() => {
    settings.close();
    memory.close();
    rmSync(hipRoot, { recursive: true, force: true });
  });

  const source = writer.approve({
    id: 'event-race-1',
    session: sid,
    peer: sid,
    account: 'local',
    channel: 'web',
    type: 'message',
    role: 'user',
    persona_id: 'qx',
    external_message_id: 'web_user_race_1',
    origin: { channel: 'web', plugin: 'core', platform: '控制台', action: '接收消息' },
    text: '我最近喜欢在雨天听钢琴曲。',
    ts: at,
  }).source;
  const budget = openCacheDashboard(settings.db, QX_OWNER, { now: () => at }).budget({
    activity: 'memory',
    currency: 'CNY',
    maxCalls: 4,
    maxCost: 0.08,
    session: sid,
  });

  const controller = new AbortController();
  const providerStarted = Promise.withResolvers();
  const providerDeferred = Promise.withResolvers();
  const planPromise = hip.plan({
    authorize: true,
    budget,
    maxCost: 0.02,
    maxTokens: 256,
    signal: controller.signal,
    readSources: async () => [source],
    provider: () => {
      providerStarted.resolve();
      return providerDeferred.promise;
    },
  });
  await providerStarted.promise;
  controller.abort();
  const planResult = await planPromise;
  assert.equal(planResult.status, 'uncertain');
  assert.equal(planResult.failure, 'cancelled');
  // Reject the losing arm after Promise.race has already settled
  providerDeferred.reject(Error('late-provider-rejection'));

  // 2. cloud rerank: timeout wins Promise.race while pending rerank fetch rejects later
  const cloudRoot = mkdtempSync(join(realpathSync(tmpdir()), 'qx-pr40-cloud-'));
  const rerankDeferred = Promise.withResolvers();
  const records = [{ id: 'rec-yuzu', text: '我平时很喜欢喝温热的柚子茶。', status: 'current', source: 'local' }];
  const cloud = openCloudMemory({
    scope: 'owner-race-test',
    dir: cloudRoot,
    readRecords: () => records,
    timeoutMs: 2000,
    fetchImpl: async (url, options) => {
      if (url.endsWith('/embeddings')) {
        const body = JSON.parse(options.body);
        return Response.json({
          data: body.input.map((_, index) => ({ index, embedding: [1, 0] })),
        });
      }
      return rerankDeferred.promise;
    },
  });
  t.after(() => {
    cloud.close();
    rmSync(cloudRoot, { recursive: true, force: true });
  });

  cloud.configure({
    enabled: true,
    rerank: true,
    baseUrl: 'http://127.0.0.1:1/v1',
    dimensions: 2,
  });
  await cloud.sync();
  const report = {};
  const hits = await cloud.search('柚子茶', { deadlineAt: Date.now() + 80, report });
  assert.equal(report.rerank, 'timeout');
  assert.deepEqual(hits.map(hit => hit.id), ['rec-yuzu']);
  // Reject the losing rerank fetch after timeout already won the race
  rerankDeferred.reject(Error('late-rerank-rejection'));

  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(unhandled, [], 'no unhandledRejection should be emitted from losing Promise.race arms');
});

test('private-cycle cleans up abort listener and clears state.interrupted when transcripts or evidence collection throws', async t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'qx-pr40-cycle-'));
  const dbPath = join(dir, 'qx-memory.sqlite');
  writeFileSync(dbPath, '', { mode: 0o600 });
  const nowMs = Date.parse('2026-12-15T20:31:00+08:00');
  const modelId = 'fixture-model';
  const originalAny = AbortSignal.any;
  const handles = [];
  t.after(async () => {
    AbortSignal.any = originalAny;
    for (const handle of handles) await handle.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function installSignalSpy() {
    const observed = [];
    AbortSignal.any = signals => {
      const combined = originalAny.call(AbortSignal, signals);
      const record = { internalSignal: signals[0], added: 0, removed: 0 };
      const origAdd = combined.addEventListener.bind(combined);
      const origRemove = combined.removeEventListener.bind(combined);
      combined.addEventListener = (type, listener, options) => {
        if (type === 'abort') record.added++;
        return origAdd(type, listener, options);
      };
      combined.removeEventListener = (type, listener, options) => {
        if (type === 'abort') record.removed++;
        return origRemove(type, listener, options);
      };
      observed.push(record);
      return combined;
    };
    return observed;
  }

  // Case A: ctx.transcripts throws inside completeDiaryAttempt
  const observedA = installSignalSpy();
  const cycleA = openPrivateCycle(dbPath, {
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
    chat: async () => ({ text: '不应到达模型调用' }),
    events: () => [{ id: 'ev-1', type: 'owner-completed', class: 'owner-reported', at: nowMs - 1000 }],
    memories: () => [],
    transcripts: async () => {
      throw Error('transcript-io-failed');
    },
  });
  handles.push(cycleA);
  cycleA.configure({
    revision: cycleA.view().revision,
    enabled: true,
    autoMemory: true,
    recallPaused: false,
    modelId,
    dailyAt: '20:30',
  });
  const outerA = new AbortController();
  await assert.rejects(cycleA.run({ manual: true, signal: outerA.signal }), /transcript-io-failed/u);
  assert.equal(observedA.length, 1);
  assert.equal(observedA[0].added, 1);
  assert.equal(observedA[0].removed, 1, 'abort listener must be removed in finally');
  // Re-configuring calls state.interrupted?.abort(); if state.interrupted was cleared, internalSignal stays unaborted.
  cycleA.configure({
    revision: cycleA.view().revision,
    enabled: true,
    autoMemory: false,
    recallPaused: false,
    modelId,
    dailyAt: '20:30',
  });
  assert.equal(observedA[0].internalSignal.aborted, false, 'state.interrupted must be cleared to null');

  // Case B: collectDailyEvidence throws inside completeDiaryAttempt (second memories() call)
  const dbPathB = join(dir, 'qx-memory-b.sqlite');
  writeFileSync(dbPathB, '', { mode: 0o600 });
  const observedB = installSignalSpy();
  let memoryCalls = 0;
  const cycleB = openPrivateCycle(dbPathB, {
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
    chat: async () => ({ text: '不应到达模型调用' }),
    events: () => [{ id: 'ev-2', type: 'owner-completed', class: 'owner-reported', at: nowMs - 1000 }],
    memories: () => {
      memoryCalls++;
      if (memoryCalls >= 2) throw Error('evidence-read-failed');
      return [];
    },
    transcripts: async () => [],
  });
  handles.push(cycleB);
  cycleB.configure({
    revision: cycleB.view().revision,
    enabled: true,
    autoMemory: true,
    recallPaused: false,
    modelId,
    dailyAt: '20:30',
  });
  await assert.rejects(cycleB.run({ manual: true }), /evidence-read-failed/u);
  assert.equal(observedB.length, 1);
  assert.equal(observedB[0].added, 1);
  assert.equal(observedB[0].removed, 1, 'abort listener must be removed when collectDailyEvidence throws');
  cycleB.configure({
    revision: cycleB.view().revision,
    enabled: true,
    autoMemory: false,
    recallPaused: false,
    modelId,
    dailyAt: '20:30',
  });
  assert.equal(observedB[0].internalSignal.aborted, false, 'state.interrupted must be cleared after evidence error');
});

test('qx_life_plan reschedule supports natural-language when and distinguishes invalid time vs stale rev conflict', async t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'qx-pr40-plan-'));
  const hostDir = join(dir, 'host');
  const now = Date.parse('2026-12-18T04:00:00.000Z');
  const world = createLifeEngine(':memory:', { now: () => now });
  t.after(() => {
    world.close();
    rmSync(dir, { recursive: true, force: true });
  });

  await (await deployManagedLife(hostDir, projectRoot, 'pr40-plan-test')).commit();
  const { registerPrivateTools } = await import(
    pathToFileURL(join(hostDir, 'plugins', 'qx-life', 'private-tools.mjs')).href
  );

  const tools = new Map();
  const sid = 'web_' + '2'.repeat(32);
  const toolTurns = new Map([[sid, { messageId: 'm-1', userText: '把浇花改到明天下午三点吧' }]]);
  registerPrivateTools({
    ctx: { tools: { registerTransient: def => { tools.set(def.name, def); return () => {}; } } },
    dataRoot: dir,
    world,
    cycle: { recallPaused: () => false },
    toolTurns,
    trusted: async () => sid,
    webSession: id => id === sid,
    warn: () => {},
  });

  const plan = tools.get('qx_life_plan');
  const sess = { id: sid, channel: 'web', account: 'local', personaId: 'qx', origin: { channel: 'web' } };
  const initialDue = cstMinute('2026-12-19 10:00');
  const created = await plan.run({ action: 'plan', title: '给阳台的薄荷浇水', dueAt: initialDue }, sess);
  assert.equal(created.receipt.changed, true);
  const item = world.snapshot().activities.find(row => row.id === created.receipt.id);
  assert.ok(item);

  // Missing when/dueAt returns status: 'invalid'
  const missingTime = await plan.run({ action: 'reschedule', id: item.id, rev: item.rev }, sess);
  assert.equal(missingTime.receipt.status, 'invalid');
  assert.equal(world.snapshot().activities.find(row => row.id === item.id)?.dueAt, initialDue);

  // Natural-language when succeeds
  const moved = await plan.run({ action: 'reschedule', id: item.id, rev: item.rev, when: '明天下午三点' }, sess);
  assert.equal(moved.receipt.changed, true);
  const updated = world.snapshot().activities.find(row => row.id === item.id);
  assert.equal(updated.dueAt, cstMinute('2026-12-19 15:00'));
  assert.ok(updated.rev > item.rev);

  // Stale rev returns status: 'conflict'
  const stale = await plan.run({ action: 'reschedule', id: item.id, rev: item.rev, when: '明天下午五点' }, sess);
  assert.equal(stale.receipt.status, 'conflict');
  assert.equal(world.snapshot().activities.find(row => row.id === item.id)?.dueAt, cstMinute('2026-12-19 15:00'));
});

test('qq-turn does not cap prefixed deepseek and gemini-2.5/gemini-3 thinking models to 480 tokens on large windows', async t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'qx-pr40-qq-'));
  const hostDir = join(dir, 'host');
  const personaPath = join(dir, 'qx.md');
  writeFileSync(personaPath, '我是千星。\n', 'utf8');
  const prevPersona = process.env.QX_QQ_PERSONA;
  process.env.QX_QQ_PERSONA = personaPath;
  const world = createLifeEngine(':memory:');
  const control = new AbortController();
  t.after(() => {
    control.abort();
    world.close();
    if (prevPersona === undefined) delete process.env.QX_QQ_PERSONA;
    else process.env.QX_QQ_PERSONA = prevPersona;
    rmSync(dir, { recursive: true, force: true });
  });

  await (await deployManagedLife(hostDir, projectRoot, 'pr40-qq-test')).commit();
  const { createQQTurnRunner } = await import(
    pathToFileURL(join(hostDir, 'plugins', 'qx-life', 'qq-turn.mjs')).href
  );

  const owner = '10001';
  const rooms = new Map([['private:' + owner, { key: 'private:' + owner, rows: [] }]]);
  let activeProvider = { id: 'm1', model: 'deepseek-ai/DeepSeek-V3.2', context_window: 65536 };
  const observedMaxTokens = [];
  const qqState = { approved: 'm1', paused: false, remaining: null, lastRecall: false, tide: null };
  const runner = createQQTurnRunner({
    ctx: {
      llm: {
        async chat(req) {
          observedMaxTokens.push(req.max_tokens);
          return { text: '好的，我在呢。', finish_reason: 'stop' };
        },
      },
      logger: { warn() {}, info() {} },
    },
    normal: {
      world,
      thoughts: world.thoughts,
      qqShareAllowed: async () => false,
      qqRecall: async () => ({ texts: [], items: [], refs: [], stillActive: () => true }),
      recallRefsValid: () => true,
    },
    rooms,
    roomOf: msg => rooms.get(msg.kind + ':' + msg.peer),
    pictureKey: key => key,
    owner,
    ownerScope: 'owner:' + owner,
    shared: false,
    crossModel: true,
    publicVoice: '公开群聊。',
    organize: null,
    control,
    lifeStamp: value => 'life:' + value,
    currentModel: () => ({
      provider: activeProvider,
      version: 1,
      selected: { id: activeProvider.id, name: activeProvider.model, requested: activeProvider.model },
    }),
    hasBudget: () => true,
    canSpend: () => true,
    s: qqState,
  });

  const cases = [
    { model: 'deepseek-ai/DeepSeek-V3.2', context_window: 65536, expected: undefined },
    { model: 'Pro/deepseek-ai/DeepSeek-R1', context_window: 16384, expected: 4096 },
    { model: 'google/gemini-2.5-pro', context_window: 65536, expected: undefined },
    { model: 'gemini-3-flash-preview', context_window: 65536, expected: undefined },
    { model: 'qwen-plus', context_window: 65536, expected: 480 },
    { model: 'deepseek-ai/DeepSeek-V3.2', context_window: 8192, expected: 480 },
  ];

  for (const [index, entry] of cases.entries()) {
    activeProvider = { id: 'm-' + index, model: entry.model, context_window: entry.context_window };
    const id = 'msg-' + index;
    rooms.get('private:' + owner).rows.push({
      id,
      at: Date.now(),
      sender: owner,
      text: '在吗？',
      status: 'pending',
      answer: '',
      context: '',
      recalled: false,
    });
    const out = await runner.runTurn({ kind: 'private', peer: owner, sender: owner, message: id, text: '在吗？', at: Date.now() });
    assert.equal(out?.status, 'generated');
    assert.equal(
      observedMaxTokens.at(-1),
      entry.expected,
      `model=${entry.model} window=${entry.context_window}`,
    );
  }
});

test('agent-skills cleans up orphaned .tmp file and propagates error when atomic rename fails', t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'qx-pr40-skills-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const lib = openSkillLibrary(root);
  // Pre-create the target path as a non-empty directory so renameSync(tmp, file) fails across Windows and POSIX.
  const blocker = join(lib.dir, 'blocked-skill.md');
  mkdirSync(blocker, { recursive: true });
  writeFileSync(join(blocker, 'keep'), 'x', 'utf8');

  assert.throws(() => {
    lib.save({
      id: 'blocked-skill',
      title: '原子写入测试',
      content: '不应残留临时文件。',
    });
  });

  const orphans = readdirSync(lib.dir).filter(name => name.endsWith('.tmp'));
  assert.deepEqual(orphans, [], 'failed atomic rename must not leave .tmp files behind');
});
