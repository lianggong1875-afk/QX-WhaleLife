import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLifeEngine } from './world.mjs';
import { createWakeRunner, isTrustedWakeSession } from './wake-runner.mjs';

const at = (iso) => Date.parse(iso + 'Z');

function createFixture(t, startIso = '2026-12-30T04:00:00', zone = 'Asia/Shanghai') {
  const dir = mkdtempSync(join(tmpdir(), 'qx-wake-test-'));
  const dbPath = join(dir, 'world.sqlite');
  let now = at(startIso);
  const handles = new Set();
  const openWorld = () => {
    const engine = createLifeEngine(dbPath, { now: () => now, timeZone: zone });
    handles.add(engine);
    return engine;
  };
  t.after(() => {
    for (const h of handles) h.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    dbPath,
    openWorld,
    closeWorld(engine) {
      engine.close();
      handles.delete(engine);
    },
    now: () => now,
    setNow: (iso) => { now = at(iso); },
    advanceMs: (ms) => { now += ms; },
  };
}

function makeHarness({ world, chat, toolsMap = new Map(), isBusy = () => false, appendLifeWake, qq, currentSession = 'web_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }) {
  const controller = new AbortController();
  const calls = [];
  const deliveredWeb = [];
  const warnings = [];
  const toolEntries = [...toolsMap.entries()];
  const ctx = {
    signal: controller.signal,
    logger: {
      warn: (...args) => warnings.push(args.join(' ')),
      info: () => {},
    },
    personas: {
      list: () => [{ id: 'qx', name: '千星', model: 'deepseek-official-flash' }],
    },
    models: {
      list: () => [{ id: 'deepseek-official-flash', callable: true }],
      connection: (id) => ({
        id,
        provider_id: 'deepseek-official',
        model: 'deepseek-flash',
        base_url: 'https://api.deepseek.com/v1',
        protocol: 'openai-compatible',
        type: 'chat',
      }),
    },
    sessions: {
      current: async () => currentSession,
      currentPersona: async () => 'qx',
    },
    memory: {
      localFacts: async (id) => ({ current: id === currentSession, binding: 'bind-' + id }),
      isSessionBusy: (id) => isBusy(id),
      appendLifeWake: appendLifeWake ?? (async (id, input) => {
        deliveredWeb.push({ sessionId: id, ...input });
        return true;
      }),
    },
    tools: {
      list: () => toolEntries.map(([name, def]) => ({
        type: 'function',
        function: { name, description: def.description ?? name, parameters: def.schema ?? { type: 'object', properties: {} } },
      })),
      call: async (name, args, session, callId) => {
        const def = toolsMap.get(name);
        if (!def) return { ok: false, result: '工具不存在' };
        const res = await def.run(args, { ...session }, callId);
        return { ok: true, result: res.content ?? res };
      },
    },
    llm: {
      chat: async (req) => {
        calls.push(req);
        return await chat(req, calls.length);
      },
    },
  };
  return { ctx, controller, calls, deliveredWeb, warnings };
}

async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw Error('Timed out waiting for condition');
}

test('autonomous plan wakes once, writes notebook with trusted wake session, and never replays after restart', async (t) => {
  const f = createFixture(t, '2026-12-30T04:00:00');
  const world = f.openWorld();
  const notebookWrites = [];
  const toolsMap = new Map([
    ['qx_notebook', {
      run: async (args, session) => {
        assert.equal(isTrustedWakeSession(session), true);
        notebookWrites.push(args);
        return { content: { 状态: '已写入千星私人手记', 条目: { id: 'note-1', title: args.title } } };
      },
    }],
  ]);
  const harness = makeHarness({
    world,
    toolsMap,
    chat: async (_req, round) => {
      if (round === 1) {
        return {
          text: '',
          reasoning_content: '到点该写海风手记了。',
          toolCalls: [{
            id: 'call_1',
            name: 'qx_notebook',
            arguments: JSON.stringify({ action: 'write', kind: 'thought', title: '海风合成手记', body: '今天微风拂面，记下一段测试手记。' }),
          }],
        };
      }
      return { text: '已经把海风合成手记写好了，不打扰千夏。', toolCalls: [] };
    },
  });

  const runner = createWakeRunner({ ctx: harness.ctx, world, now: f.now, busyRetryMs: 20 });
  t.after(() => runner.close());

  // Idle world must not trigger any model call.
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(harness.calls.length, 0);

  const plan = world.schedule({
    id: 'plan-note-1',
    title: '写海风合成手记',
    dueAt: at('2026-12-30T04:05:00'),
    kind: 'plan',
    source: 'local-policy',
    wakeMode: 'wake',
    channel: 'web',
    targetSession: 'web_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    targetBinding: 'bind-web_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  });
  assert.equal(plan.state, 'scheduled');
  assert.equal(harness.calls.length, 0);

  f.setNow('2026-12-30T04:05:00');
  world.tick();

  await waitFor(() => world.snapshot().activities[0]?.lastWake?.status === 'completed');
  assert.equal(notebookWrites.length, 1);
  assert.equal(notebookWrites[0].title, '海风合成手记');
  assert.equal(harness.deliveredWeb.length, 0); // 普通计划不默认外发
  assert.equal(harness.calls[0].messages.every((m) => m.role === 'system'), true); // 绝不伪造千夏发言
  assert.equal(harness.calls[1].messages.find((m) => m.role === 'assistant')?.reasoning_content, '到点该写海风手记了。');

  const item = world.snapshot().activities.find((a) => a.id === 'plan-note-1');
  assert.equal(item.state, 'completed');
  assert.equal(item.lastWake.status, 'completed');
  assert.equal(item.lastWake.notifyStatus, 'none');
  assert.deepEqual(item.lastWake.toolsUsed, ['qx_notebook']);

  // Restart on the same database: never replays!
  await runner.close();
  f.closeWorld(world);
  const reopened = f.openWorld();
  const harness2 = makeHarness({ world: reopened, chat: async () => { throw Error('should not replay'); } });
  const runner2 = createWakeRunner({ ctx: harness2.ctx, world: reopened, now: f.now, busyRetryMs: 20 });
  t.after(() => runner2.close());
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(harness2.calls.length, 0);
  assert.equal(reopened.snapshot().lastWake?.status, 'completed');
});

test('unbound records cannot be redirected by upgrading them to reminders', t => {
  const f = createFixture(t, '2026-12-30T04:00:00');
  const world = f.openWorld();
  const dueAt = f.now() + 60000;
  const { id, rev } = world.schedule({ title: 'legacy', dueAt, wakeMode: 'record' });
  assert.throws(() => world.reschedule(id, {
    rev, dueAt: dueAt + 60000, wakeMode: 'remind', channel: 'web',
    targetSession: 'web_' + 'b'.repeat(32), targetBinding: 'new',
  }), { code: 'missing-reminder-origin' });
  const row = world.snapshot().activities[0];
  assert.equal(row.rev, rev);
  assert.equal(row.dueAt, dueAt);
  assert.equal(row.wakeMode ?? 'record', 'record');
});

for (const [label, origin] of [
  ['legacy', {}],
  ['missing binding', { channel: 'web', targetSession: 'web_' + 'a'.repeat(32) }],
  ['unscoped QQ', { channel: 'qq' }],
  ['mismatched channel', { channel: 'none', targetSession: 'web_' + 'a'.repeat(32), targetBinding: 'old' }],
]) {
  test(label + ' reminders never use the active desktop or default QQ recipient', async t => {
    const f = createFixture(t, '2026-12-30T04:00:00');
    const world = f.openWorld();
    const sessions = [];
    const toolsMap = new Map([['qx_notebook', {
      run: async (_, session) => { sessions.push(session.id); return { content: 'ok' }; },
    }]]);
    const h = makeHarness({
      world, toolsMap,
      chat: async (_, round) => round === 1
        ? { text: '', toolCalls: [{ name: 'qx_notebook', arguments: '{}', id: 'note' }] }
        : { text: 'synthetic reminder', toolCalls: [] },
    });
    let sends = 0;
    const qq = { sendReminder: async () => { sends++; return { status: 'delivered' }; } };
    const runner = createWakeRunner({ ctx: h.ctx, world, qq, now: f.now });
    t.after(() => runner.close());
    world.schedule({ title: label, dueAt: f.now() + 60000, wakeMode: 'remind', ...origin });
    f.advanceMs(60000);
    world.tick();
    await waitFor(() => world.snapshot().activities[0].lastWake?.status === 'failed');
    assert.deepEqual(sessions, ['wake_local']);
    assert.deepEqual(h.deliveredWeb, []);
    assert.equal(sends, 0);
  });
}

test('upgraded record keeps its binding after restart and host rejection never retries elsewhere', async t => {
  const f = createFixture(t, '2026-12-30T04:00:00');
  const previous = f.openWorld();
  const targetSession = 'web_' + '1'.repeat(32);
  const dueAt = f.now() + 60000;
  const { id, rev } = previous.schedule({
    title: 'pinned', dueAt, wakeMode: 'record', channel: 'web', targetSession, targetBinding: 'original',
  });
  f.closeWorld(previous);
  const world = f.openWorld();
  world.reschedule(id, { rev, dueAt, wakeMode: 'remind', targetBinding: 'replacement' });
  const attempts = [];
  const h = makeHarness({
    world, chat: async () => ({ text: 'synthetic reminder', toolCalls: [] }),
    appendLifeWake: async (session, input) => { attempts.push([session, input.binding]); return false; },
  });
  const runner = createWakeRunner({ ctx: h.ctx, world, now: f.now });
  t.after(() => runner.close());
  f.advanceMs(60000);
  world.tick();
  await waitFor(() => world.snapshot().activities[0].lastWake?.status === 'failed');
  assert.deepEqual(attempts, [[targetSession, 'original']]);
});

test('desktop reminder returns strictly to originating session even after user switches window', async (t) => {
  const f = createFixture(t, '2026-12-30T04:00:00');
  const world = f.openWorld();
  const origSession = 'web_11111111111111111111111111111111';
  const otherSession = 'web_22222222222222222222222222222222';
  const harness = makeHarness({
    world,
    currentSession: otherSession, // User switched away!
    chat: async (_req, round) => {
      if (round === 1) {
        return {
          text: '',
          toolCalls: [{
            id: 'call_notify',
            name: 'qx_notify_owner',
            arguments: JSON.stringify({ text: '千夏，到点喝水啦。' }),
          }],
        };
      }
      return { text: '已送达喝水提醒。', toolCalls: [] };
    },
  });

  const runner = createWakeRunner({ ctx: harness.ctx, world, now: f.now, busyRetryMs: 20 });
  t.after(() => runner.close());

  world.schedule({
    id: 'remind-water',
    title: '提醒千夏喝水',
    dueAt: at('2026-12-30T04:02:00'),
    kind: 'appointment',
    source: 'owner',
    wakeMode: 'remind',
    channel: 'web',
    targetSession: origSession,
    targetBinding: 'bind-' + origSession,
  });

  f.setNow('2026-12-30T04:02:00');
  world.tick();

  await waitFor(() => world.snapshot().activities[0]?.lastWake?.status === 'delivered');
  assert.equal(harness.deliveredWeb.length, 1);
  assert.equal(harness.deliveredWeb[0].sessionId, origSession);
  assert.notEqual(harness.deliveredWeb[0].sessionId, otherSession);
  assert.equal(harness.deliveredWeb[0].text, '千夏，到点喝水啦。');
  const item = world.snapshot().activities.find((a) => a.id === 'remind-water');
  assert.equal(item.state, 'completed');
  assert.equal(item.lastWake.notifyStatus, 'delivered');
});

test('explicit reminder cannot pretend silence is completed; quiet plan ends cleanly without notify', async (t) => {
  const f = createFixture(t, '2026-12-30T04:00:00');
  const world = f.openWorld();
  const harness = makeHarness({
    world,
    chat: async () => ({ text: '', toolCalls: [] }),
  });

  const runner = createWakeRunner({ ctx: harness.ctx, world, now: f.now, busyRetryMs: 20 });
  t.after(() => runner.close());

  world.schedule({
    id: 'remind-silent-fail',
    title: '必须提醒的事',
    dueAt: at('2026-12-30T04:01:00'),
    kind: 'appointment',
    source: 'owner',
    wakeMode: 'remind',
    channel: 'web',
    targetSession: 'web_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    targetBinding: 'bind-web_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  });
  world.schedule({
    id: 'plan-quiet-ok',
    title: '自己看看窗外',
    dueAt: at('2026-12-30T04:02:00'),
    kind: 'plan',
    source: 'local-policy',
    wakeMode: 'wake',
  });

  f.setNow('2026-12-30T04:03:00');
  world.tick();

  await waitFor(() => {
    const acts = world.snapshot().activities;
    return acts.find((a) => a.id === 'remind-silent-fail')?.lastWake?.status === 'failed'
      && acts.find((a) => a.id === 'plan-quiet-ok')?.lastWake?.status === 'quiet';
  });
  const remind = world.snapshot().activities.find((a) => a.id === 'remind-silent-fail');
  assert.equal(remind.state, 'due'); // NOT falsely completed!
  assert.equal(remind.lastWake.notifyStatus, 'failed');
  assert.match(remind.lastWake.error, /未生成|未送达/);

  const quiet = world.snapshot().activities.find((a) => a.id === 'plan-quiet-ok');
  assert.equal(quiet.state, 'completed');
  assert.equal(quiet.lastWake.status, 'quiet');
  assert.equal(quiet.lastWake.notifyStatus, 'none');
});

test('legacy record due rows never replay; mid-flight cancel aborts delivery; busy session defers then runs', async (t) => {
  const f = createFixture(t, '2026-12-30T04:00:00');
  const world = f.openWorld();
  // Legacy record-only due item (like Dec 19)
  world.schedule({
    id: 'legacy-dec19',
    title: '历史旧闹钟',
    dueAt: at('2026-12-30T04:01:00'),
    kind: 'plan',
    source: 'local-policy',
  });
  f.setNow('2026-12-30T04:01:00');
  world.tick();
  assert.equal(world.snapshot().activities.find((a) => a.id === 'legacy-dec19').state, 'due');

  let busy = true;
  let releaseChat;
  const chatStarted = new Promise((resolve) => { releaseChat = resolve; });
  let finishChat;
  const chatGate = new Promise((resolve) => { finishChat = resolve; });

  const harness = makeHarness({
    world,
    isBusy: () => busy,
    chat: async (req) => {
      if (req.messages[1].content.includes('会被中途取消')) {
        releaseChat();
        await chatGate;
        return { text: '准备发送但应该被跳过', toolCalls: [] };
      }
      return { text: '聊天结束后再送达提醒。', toolCalls: [] };
    },
  });

  const runner = createWakeRunner({ ctx: harness.ctx, world, now: f.now, busyRetryMs: 25 });
  t.after(() => runner.close());

  // Legacy due row must NEVER trigger a model call.
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(harness.calls.length, 0);

  // Schedule while session is busy.
  world.schedule({
    id: 'busy-remind',
    title: '等聊完再提醒',
    dueAt: at('2026-12-30T04:02:00'),
    kind: 'appointment',
    source: 'owner',
    wakeMode: 'remind',
    channel: 'web',
    targetSession: 'web_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    targetBinding: 'bind-web_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  });
  f.setNow('2026-12-30T04:02:00');
  world.tick();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(harness.calls.length, 0); // Deferred while user is chatting!

  busy = false;
  await waitFor(() => world.snapshot().activities.find((a) => a.id === 'busy-remind')?.lastWake?.status === 'delivered');
  assert.equal(harness.deliveredWeb.length, 1);

  // Mid-flight cancel aborts delivery.
  const cancelPlan = world.schedule({
    id: 'cancel-inflight',
    title: '会被中途取消',
    dueAt: at('2026-12-30T04:03:00'),
    kind: 'appointment',
    source: 'owner',
    wakeMode: 'remind',
    channel: 'web',
    targetSession: 'web_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    targetBinding: 'bind-web_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  });
  f.setNow('2026-12-30T04:03:00');
  world.tick();
  await chatStarted;
  const dueRow = world.snapshot().activities.find((a) => a.id === cancelPlan.id);
  world.cancel(dueRow.id, dueRow.rev);
  finishChat();

  await waitFor(() => world.snapshot().activities.find((a) => a.id === 'cancel-inflight')?.lastWake?.status === 'skipped');
  assert.equal(harness.deliveredWeb.length, 1); // No extra message sent!
});

test('interrupted running wake recovers as unknown without blind replay; network error and QQ uncertain receipt recorded honestly', async (t) => {
  const f = createFixture(t, '2026-12-30T04:00:00');
  const world = f.openWorld();

  // 1) Simulate crash mid-run: claim a due wake and never finish, then restart runner.
  world.schedule({
    id: 'crash-remind',
    title: '中断前的提醒',
    dueAt: at('2026-12-30T04:01:00'),
    kind: 'appointment',
    source: 'owner',
    wakeMode: 'remind',
    channel: 'web',
    targetSession: 'web_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    targetBinding: 'bind-web_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  });
  f.setNow('2026-12-30T04:01:00');
  world.tick();
  const claimed = world.claimDueWake('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.ok(claimed);

  // 2) Also schedule a network-failure wake and a QQ unknown-delivery reminder.
  world.schedule({
    id: 'net-fail',
    title: '断网唤醒',
    dueAt: at('2026-12-30T04:02:00'),
    kind: 'plan',
    source: 'local-policy',
    wakeMode: 'wake',
  });
  world.schedule({
    id: 'qq-uncertain',
    title: 'QQ 不确定送达提醒',
    dueAt: at('2026-12-30T04:03:00'),
    kind: 'appointment',
    source: 'owner',
    wakeMode: 'remind',
    channel: 'qq',
    targetScope: 'private:123456',
  });

  const harness = makeHarness({
    world,
    qq: {
      isBusy: () => false,
      sendReminder: async () => ({ status: 'unknown', error: 'QQ 提醒已发出但未收到送达回执（送达未确认）。' }),
    },
    chat: async (req) => {
      if (req.messages[1].content.includes('断网唤醒')) {
        throw Error('fetch failed: ECONNREFUSED');
      }
      return { text: '到点提醒你啦！', toolCalls: [] };
    },
  });

  const runner = createWakeRunner({ ctx: harness.ctx, world, qq: harness.qq ?? {
    isBusy: () => false,
    sendReminder: async () => ({ status: 'unknown', error: 'QQ 提醒已发出但未收到送达回执（送达未确认）。' }),
  }, now: f.now, busyRetryMs: 20, transientRetryDelaysMs: [10, 10] });
  t.after(() => runner.close());

  // Crash receipt immediately recovered as unknown, never replayed!
  const crashed = world.snapshot().activities.find((a) => a.id === 'crash-remind');
  assert.equal(crashed.lastWake.status, 'unknown');
  assert.equal(crashed.lastWake.notifyStatus, 'unknown');

  f.setNow('2026-12-30T04:04:00');
  world.tick();

  await waitFor(() => {
    const acts = world.snapshot().activities;
    return acts.find((a) => a.id === 'net-fail')?.lastWake?.status === 'failed'
      && acts.find((a) => a.id === 'qq-uncertain')?.lastWake?.status === 'unknown';
  });
  const netFail = world.snapshot().activities.find((a) => a.id === 'net-fail');
  assert.match(netFail.lastWake.error, /ECONNREFUSED/);
  const qqItem = world.snapshot().activities.find((a) => a.id === 'qq-uncertain');
  assert.equal(qqItem.state, 'due');
  assert.equal(qqItem.lastWake.notifyStatus, 'unknown');
});

test('quiet hours hold back wake until quiet ends, and >24h overdue becomes missed without firing', async (t) => {
  const f = createFixture(t, '2026-12-30T15:30:00'); // 23:30 Asia/Shanghai (quiet 23:00-07:00)
  const world = f.openWorld();
  const harness = makeHarness({
    world,
    chat: async () => ({ text: '早安，安静时段结束后醒来啦。', toolCalls: [] }),
  });
  const runner = createWakeRunner({ ctx: harness.ctx, world, now: f.now, busyRetryMs: 20 });
  t.after(() => runner.close());

  world.schedule({
    id: 'quiet-plan',
    title: '夜里定好的计划',
    dueAt: at('2026-12-30T15:40:00'), // 23:40 CST
    kind: 'plan',
    source: 'local-policy',
    wakeMode: 'wake',
  });
  f.setNow('2026-12-30T15:45:00'); // 23:45 CST (still quiet)
  assert.equal(world.tick().reason, 'quiet');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(harness.calls.length, 0);

  // Quiet ends at 07:00 CST (23:00 UTC)
  f.setNow('2026-12-30T23:00:00');
  world.tick();
  await waitFor(() => world.snapshot().activities.find((a) => a.id === 'quiet-plan')?.lastWake?.status === 'quiet');
  assert.equal(harness.calls.length, 1);

  // Cross-day > 24h late becomes missed and does NOT fire model!
  world.schedule({
    id: 'sleep-missed',
    title: '休眠超过一天错过的提醒',
    dueAt: at('2026-12-31T01:00:00'),
    kind: 'appointment',
    source: 'owner',
    wakeMode: 'remind',
  });
  f.setNow('2027-01-01T02:00:00'); // > 24h later
  world.tick();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(harness.calls.length, 1); // No new model call!
  assert.equal(world.snapshot().activities.find((a) => a.id === 'sleep-missed').state, 'missed');
});

test('effectiveModel fallback works when personas.qx.model is null, and post-sleep overdue wake retries transient reconnect once without duplicating side effects', async (t) => {
  const f = createFixture(t, '2026-12-30T01:00:00'); // 09:00 CST
  const world = f.openWorld();
  world.schedule({
    id: 'sleep-overdue-wake',
    title: '休眠后醒来写晨间笔记',
    dueAt: at('2026-12-30T01:05:00'), // 09:05 CST
    kind: 'plan',
    source: 'local-policy',
    wakeMode: 'wake',
  });
  world.schedule({
    id: 'post-tool-fail-no-retry',
    title: '工具已调用后断网绝不重放',
    dueAt: at('2026-12-30T01:06:00'), // 09:06 CST
    kind: 'plan',
    source: 'local-policy',
    wakeMode: 'wake',
  });

  let overdueAttempts = 0;
  let postToolAttempts = 0;
  let capturedOverduePrompt = '';
  const notebookWrites = [];
  const harness = makeHarness({
    world,
    toolsMap: new Map([
      ['qx_notebook', {
        run: async (args) => {
          notebookWrites.push({ name: 'qx_notebook', args });
          return { content: { saved: true } };
        },
      }],
    ]),
    chat: async (req) => {
      const prompt = req.messages[1].content;
      if (prompt.includes('休眠后醒来写晨间笔记')) {
        overdueAttempts++;
        capturedOverduePrompt = prompt;
        if (overdueAttempts === 1) {
          throw Object.assign(Error('fetch failed'), { code: 'ENOTFOUND' });
        }
        return { text: '醒来晚了一会儿，已经按当前时间补记好了。', toolCalls: [] };
      }
      postToolAttempts++;
      if (postToolAttempts === 1) {
        return {
          text: '',
          toolCalls: [{ id: 'c_once', name: 'qx_notebook', arguments: JSON.stringify({ action: 'write', title: '仅一次', body: '只写一遍' }) }],
        };
      }
      throw Object.assign(Error('fetch failed'), { code: 'ECONNRESET' });
    },
  });
  // Simulate default WhaleLife config: personas.qx.model is null and global model_bindings.chat provides effectiveModel.
  harness.ctx.personas.list = () => [{ id: 'qx', name: '千星', model: null, effectiveModel: 'deepseek-official-flash' }];

  const runner = createWakeRunner({
    ctx: harness.ctx,
    world,
    now: f.now,
    busyRetryMs: 20,
    transientRetryDelaysMs: [10, 10],
  });
  t.after(() => runner.close());

  // Jump clock 35 minutes past dueAt (simulating OS sleep resume at 09:40 CST).
  f.setNow('2026-12-30T01:40:00');
  world.tick();

  await waitFor(() => {
    const acts = world.snapshot().activities;
    return acts.find((a) => a.id === 'sleep-overdue-wake')?.lastWake?.status === 'quiet'
      && acts.find((a) => a.id === 'post-tool-fail-no-retry')?.lastWake?.status === 'failed';
  });

  assert.equal(overdueAttempts, 2, 'transient network failure before any side effect retries once and succeeds');
  assert.match(capturedOverduePrompt, /延迟说明：当前已晚于原定时间约 35 分钟/);
  assert.equal(world.snapshot().activities.find((a) => a.id === 'sleep-overdue-wake').lastWake.modelId, 'deepseek-official-flash');
  assert.equal(notebookWrites.length, 1, 'tool call executed exactly once');
  assert.equal(postToolAttempts, 2, 'failure after tool side effect never retries round 2');
});
