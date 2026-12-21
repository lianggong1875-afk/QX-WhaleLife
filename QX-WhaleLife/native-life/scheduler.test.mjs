/** Regression coverage for the life scheduler's observable state, retry policy and single-timer lifecycle. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createLifeEngine, createLifeScheduler } from './world.mjs';

const at = value => Date.parse(value + 'Z');

function createFixture(t, start = '2026-01-01T16:00') {
  const root = mkdtempSync(join(tmpdir(), 'qx-scheduler-'));
  const path = join(root, 'world.sqlite');
  let clock = at(start);
  let timerSequence = 0;
  const timers = new Map();
  let engine = createLifeEngine(path, { now: () => clock, timeZone: 'UTC' });
  const engines = [engine];
  const databases = [];

  t.after(() => {
    for (const database of databases) {
      try { database.close(); } catch { /* already closed by the case */ }
    }
    for (const instance of engines) {
      try { instance.close(); } catch { /* already closed by the case */ }
    }
    rmSync(root, { recursive: true, force: true });
  });

  const options = (extra = {}) => ({
    now: () => clock,
    setTimer(callback, delay) {
      const id = ++timerSequence;
      timers.set(id, { id, callback, delay, at: clock + delay });
      return id;
    },
    clearTimer(id) { timers.delete(id); },
    ...extra,
  });

  const onlyTimer = () => {
    assert.equal(timers.size, 1, 'the scheduler owns exactly one pending timer');
    return [...timers.values()][0];
  };

  const fire = () => {
    const timer = onlyTimer();
    timers.delete(timer.id);
    timer.callback();
    return timer;
  };

  return {
    root,
    path,
    timers,
    options,
    onlyTimer,
    fire,
    get clock() { return clock; },
    get engine() { return engine; },
    advanceTo(value) { clock = at(value); },
    advanceBy(delay) { clock += delay; },
    reopen() {
      engine.close();
      engine = createLifeEngine(path, { now: () => clock, timeZone: 'UTC' });
      engines.push(engine);
      return engine;
    },
    database() {
      const database = new DatabaseSync(path);
      databases.push(database);
      return database;
    },
  };
}

test('scheduler reports idle and waiting states before executing due work', t => {
  const f = createFixture(t);
  const clock = f.options();
  let duringTick = null;
  const tick = f.engine.tick;
  f.engine.tick = (...args) => {
    duringTick = schedule.status();
    return tick(...args);
  };
  const schedule = createLifeScheduler(f.engine, clock);
  t.after(() => schedule.close());

  assert.deepEqual(schedule.status(), {
    state: 'waiting',
    nextRunAt: null,
    retryAt: null,
    lastFailure: null,
    consecutiveFailures: 0,
  });
  assert.equal(f.timers.size, 0);

  f.engine.schedule({ id: 'wake', title: '可控时钟约定', dueAt: at('2026-01-01T16:03') });
  const waiting = f.onlyTimer();
  assert.equal(waiting.delay, 180_000);
  assert.equal(schedule.status().state, 'waiting');
  assert.equal(schedule.status().nextRunAt, at('2026-01-01T16:03'));

  f.advanceBy(waiting.delay);
  f.fire();
  assert.equal(duringTick.state, 'executing');
  assert.equal(schedule.status().state, 'waiting');
  assert.equal(schedule.status().consecutiveFailures, 0);
  assert.equal(f.onlyTimer().delay, 300_000);
  assert.equal(f.engine.snapshot().activities[0].state, 'due');
  assert.equal(f.engine.snapshot().events.filter(row => row.type === 'became-due').length, 1);
});

test('a busy engine defers one wake by fifteen seconds without consuming the due item', t => {
  const f = createFixture(t);
  let busy = true;
  const schedule = createLifeScheduler(f.engine, f.options({ isBusy: () => busy }));
  t.after(() => schedule.close());

  f.engine.schedule({ id: 'busy', title: '忙碌时延后', dueAt: at('2026-01-01T16:03') });
  const waiting = f.onlyTimer();
  f.advanceBy(waiting.delay);
  f.fire();

  const deferred = f.onlyTimer();
  assert.equal(deferred.delay, 15_000);
  assert.equal(schedule.status().state, 'waiting');
  assert.equal(schedule.status().nextRunAt, f.clock + 15_000);
  assert.equal(schedule.status().consecutiveFailures, 0);
  assert.equal(f.engine.snapshot().activities[0].state, 'scheduled');
  assert.equal(f.engine.snapshot().events.filter(row => row.type === 'became-due').length, 0);

  busy = false;
  f.advanceBy(deferred.delay);
  f.fire();
  assert.equal(f.engine.snapshot().activities[0].state, 'due');
  assert.equal(f.engine.snapshot().events.filter(row => row.type === 'became-due').length, 1);
});

test('an initial nextWake failure exposes the real reason and recovers on the first retry', t => {
  const f = createFixture(t);
  const nextWake = f.engine.nextWake;
  let failNextWake = true;
  f.engine.nextWake = () => {
    if (failNextWake) {
      failNextWake = false;
      throw new Error('nextWake fixture failure');
    }
    return nextWake();
  };
  const schedule = createLifeScheduler(f.engine, f.options());
  t.after(() => schedule.close());

  const retry = f.onlyTimer();
  assert.equal(retry.delay, 60_000);
  assert.deepEqual(schedule.status(), {
    state: 'retrying',
    nextRunAt: at('2026-01-01T16:01'),
    retryAt: at('2026-01-01T16:01'),
    lastFailure: { at: at('2026-01-01T16:00'), message: '无法读取下一项生活安排' },
    consecutiveFailures: 1,
  });

  f.advanceBy(retry.delay);
  f.fire();
  assert.equal(f.timers.size, 0, 'an idle engine has no timer after recovery');
  assert.equal(schedule.status().state, 'waiting');
  assert.equal(schedule.status().consecutiveFailures, 0);
  assert.equal(schedule.status().retryAt, null);
  assert.deepEqual(schedule.status().lastFailure, {
    at: at('2026-01-01T16:00'),
    message: '无法读取下一项生活安排',
  });
});

test('a nextWake failure during wake is retried without losing the pending appointment', t => {
  const f = createFixture(t);
  const nextWake = f.engine.nextWake;
  let failNextWake = false;
  f.engine.nextWake = () => {
    if (failNextWake) {
      failNextWake = false;
      throw new Error('wake nextWake fixture failure');
    }
    return nextWake();
  };
  const schedule = createLifeScheduler(f.engine, f.options());
  t.after(() => schedule.close());

  f.engine.schedule({ id: 'wake-failure', title: '唤醒查询失败', dueAt: at('2026-01-01T16:03') });
  const waiting = f.onlyTimer();
  f.advanceBy(waiting.delay);
  failNextWake = true;
  f.fire();

  const retry = f.onlyTimer();
  assert.equal(retry.delay, 60_000);
  assert.equal(schedule.status().state, 'retrying');
  assert.equal(schedule.status().lastFailure.message, '无法读取下一项生活安排');
  assert.equal(f.engine.snapshot().activities[0].state, 'scheduled');

  f.advanceBy(retry.delay);
  f.fire();
  assert.equal(schedule.status().state, 'waiting');
  assert.equal(schedule.status().consecutiveFailures, 0);
  assert.equal(f.engine.snapshot().activities[0].state, 'due');
  assert.equal(f.engine.snapshot().events.filter(row => row.type === 'became-due').length, 1);
});

test('a real tick write failure reports the commit error, then recovers without duplicate receipts', t => {
  const f = createFixture(t);
  const schedule = createLifeScheduler(f.engine, f.options());
  t.after(() => schedule.close());
  f.engine.schedule({ id: 'write-failure', title: '写入失败后恢复', dueAt: at('2026-01-01T16:03') });
  const waiting = f.onlyTimer();
  const database = f.database();
  database.exec(
    "CREATE TRIGGER fail_scheduler_write BEFORE INSERT ON life6_event " +
    "BEGIN SELECT RAISE(ROLLBACK,'fixture-scheduler-write-failed'); END",
  );

  f.advanceBy(waiting.delay);
  f.fire();
  const failed = schedule.status();
  assert.equal(failed.state, 'retrying');
  assert.equal(failed.consecutiveFailures, 1);
  assert.equal(failed.retryAt, f.clock + 60_000);
  assert.equal(failed.lastFailure.message, '本轮生活安排执行失败');
  assert.equal(failed.lastFailure.at, f.clock);
  assert.equal(f.engine.snapshot().activities[0].state, 'scheduled');
  assert.equal(f.engine.snapshot().events.filter(row => row.type === 'became-due').length, 0);

  database.exec('DROP TRIGGER fail_scheduler_write');
  const retry = f.onlyTimer();
  f.advanceBy(retry.delay);
  f.fire();
  assert.equal(schedule.status().state, 'waiting');
  assert.equal(schedule.status().consecutiveFailures, 0);
  assert.equal(schedule.status().retryAt, null);
  assert.equal(schedule.status().lastFailure.message, '本轮生活安排执行失败');
  assert.equal(f.engine.snapshot().activities[0].state, 'due');
  assert.equal(f.engine.snapshot().events.filter(row => row.type === 'became-due').length, 1);
});

test('consecutive tick failures keep the 1, 5, 15, 30, 60 minute retry policy and then recover', t => {
  const f = createFixture(t);
  const tick = f.engine.tick;
  let failuresLeft = 5;
  let attempts = 0;
  f.engine.tick = (...args) => {
    if (failuresLeft > 0) {
      failuresLeft -= 1;
      attempts += 1;
      throw new Error(`tick fixture failure ${attempts}`);
    }
    return tick(...args);
  };
  const schedule = createLifeScheduler(f.engine, f.options());
  t.after(() => schedule.close());
  f.engine.schedule({ id: 'backoff', title: '连续失败重试', dueAt: at('2026-01-01T16:03') });
  const waiting = f.onlyTimer();
  f.advanceBy(waiting.delay);

  const delays = [];
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    f.fire();
    const retry = f.onlyTimer();
    delays.push(retry.delay);
    const status = schedule.status();
    assert.equal(status.state, 'retrying');
    assert.equal(status.consecutiveFailures, attempt);
    assert.equal(status.lastFailure.message, '本轮生活安排执行失败');
    assert.equal(status.lastFailure.at, f.clock);
    assert.equal(status.retryAt, f.clock + retry.delay);
    assert.equal(f.engine.snapshot().activities[0].state, 'scheduled');
    assert.equal(f.engine.snapshot().events.filter(row => row.type === 'became-due').length, 0);
    f.advanceBy(retry.delay);
  }
  assert.deepEqual(delays, [60_000, 300_000, 900_000, 1_800_000, 3_600_000]);

  f.fire();
  assert.equal(schedule.status().state, 'waiting');
  assert.equal(schedule.status().consecutiveFailures, 0);
  assert.equal(schedule.status().retryAt, null);
  assert.equal(schedule.status().lastFailure.message, '本轮生活安排执行失败');
  assert.equal(f.engine.snapshot().activities[0].state, 'due');
  assert.equal(f.engine.snapshot().events.filter(row => row.type === 'became-due').length, 1);
});

test('unrelated writes keep the tick retry and later accept new due work without duplicate receipts', t => {
  const f = createFixture(t);
  const tick = f.engine.tick;
  const rawError = new Error('private-body-不应进入界面');
  let failTick = true;
  f.engine.tick = (...args) => {
    if (failTick) throw rawError;
    return tick(...args);
  };
  const reported = [];
  const schedule = createLifeScheduler(f.engine, f.options({ onError: error => reported.push(error) }));
  t.after(() => schedule.close());
  f.engine.schedule({ id: 'failing', title: '失败保留', dueAt: at('2026-01-01T16:03') });
  const waiting = f.onlyTimer();
  f.advanceBy(waiting.delay);
  f.fire();

  const retry = f.onlyTimer();
  const failedAt = f.clock;
  assert.equal(retry.delay, 60_000);
  assert.equal(schedule.status().state, 'retrying');
  assert.equal(schedule.status().consecutiveFailures, 1);
  assert.deepEqual(reported, [rawError]);

  f.engine.schedule({ id: 'new-due', title: '重试期间新到期的约定', dueAt: at('2026-01-01T16:03:30') });
  for (let index = 0; index < 3; index += 1) {
    f.engine.schedule({
      id: `future-${index}`, title: `无关的未来约定 ${index}`, dueAt: at('2026-01-01T17:00'),
    });
    assert.equal(schedule.status().state, 'retrying');
    assert.equal(schedule.status().consecutiveFailures, 1);
    assert.equal(schedule.status().retryAt, failedAt + 60_000);
    assert.equal(f.onlyTimer().id, retry.id, 'a notification must not replace the pending retry timer');
  }
  assert.equal(reported.length, 1, 'unrelated writes are not new failed attempts');
  assert.equal(schedule.status().lastFailure.message, '本轮生活安排执行失败');
  assert.doesNotMatch(JSON.stringify(schedule.status()), /private-body|不应进入界面/u);

  failTick = false;
  f.advanceBy(retry.delay);
  f.fire();
  const recovered = schedule.status();
  assert.equal(recovered.state, 'waiting');
  assert.equal(recovered.consecutiveFailures, 0);
  assert.equal(recovered.retryAt, null);
  assert.equal(recovered.lastFailure.message, '本轮生活安排执行失败');
  const snapshot = f.engine.snapshot();
  assert.equal(snapshot.activities.find(row => row.id === 'failing').state, 'due');
  assert.equal(snapshot.activities.find(row => row.id === 'new-due').state, 'due');
  assert.equal(snapshot.activities.find(row => row.id === 'future-0').state, 'scheduled');
  assert.equal(snapshot.events.filter(row => row.type === 'became-due').length, 2);
});

test('notification probes preserve a failing nextWake retry and accept a later successful read', t => {
  const f = createFixture(t);
  const nextWake = f.engine.nextWake;
  const rawError = new Error('cannot read C:\\private\\diary.txt');
  let failNextWake = true;
  f.engine.nextWake = () => {
    if (failNextWake) throw rawError;
    return nextWake();
  };
  const reported = [];
  const schedule = createLifeScheduler(f.engine, f.options({ onError: error => reported.push(error) }));
  t.after(() => schedule.close());

  const retry = f.onlyTimer();
  assert.equal(retry.delay, 60_000);
  assert.equal(schedule.status().state, 'retrying');
  assert.deepEqual(reported, [rawError]);

  f.engine.schedule({ id: 'while-failing', title: '查询仍失败时的新约定', dueAt: at('2026-01-01T17:00') });
  assert.equal(schedule.status().state, 'retrying');
  assert.equal(schedule.status().consecutiveFailures, 1);
  assert.equal(schedule.status().retryAt, at('2026-01-01T16:01'));
  assert.equal(f.onlyTimer().id, retry.id);
  assert.equal(reported.length, 1);
  assert.equal(schedule.status().lastFailure.message, '无法读取下一项生活安排');
  assert.doesNotMatch(JSON.stringify(schedule.status()), /private|diary\.txt/u);

  failNextWake = false;
  f.engine.schedule({ id: 'after-read-recovers', title: '查询恢复后的约定', dueAt: at('2026-01-01T17:05') });
  const recovered = schedule.status();
  assert.equal(recovered.state, 'waiting');
  assert.equal(recovered.consecutiveFailures, 0);
  assert.equal(recovered.retryAt, null);
  assert.equal(recovered.lastFailure.message, '无法读取下一项生活安排');
  assert.equal(f.onlyTimer().delay, 300_000, 'the successful read resumes the ordinary bounded wait');
  assert.equal(reported.length, 1);
});

test('a busy wake does not turn an unfinished tick retry into success', t => {
  const f = createFixture(t);
  const tick = f.engine.tick;
  let busy = false;
  let failTick = true;
  f.engine.tick = (...args) => {
    if (failTick) throw new Error('synthetic busy-path failure');
    return tick(...args);
  };
  const schedule = createLifeScheduler(f.engine, f.options({ isBusy: () => busy }));
  t.after(() => schedule.close());
  f.engine.schedule({ id: 'busy-after-failure', title: '忙时不假恢复', dueAt: at('2026-01-01T16:03') });
  const waiting = f.onlyTimer();
  f.advanceBy(waiting.delay);
  f.fire();

  const retry = f.onlyTimer();
  assert.equal(schedule.status().consecutiveFailures, 1);
  busy = true;
  f.advanceBy(retry.delay);
  f.fire();
  const deferred = f.onlyTimer();
  assert.equal(deferred.delay, 15_000);
  assert.equal(schedule.status().state, 'retrying');
  assert.equal(schedule.status().consecutiveFailures, 1);
  assert.equal(schedule.status().retryAt, f.clock + 15_000);
  assert.equal(schedule.status().lastFailure.message, '本轮生活安排执行失败');
  assert.equal(f.engine.snapshot().activities[0].state, 'scheduled');

  f.engine.schedule({ id: 'unrelated-while-busy', title: '忙碌期间无关约定', dueAt: at('2026-01-01T17:00') });
  assert.equal(f.onlyTimer().id, deferred.id);
  f.advanceBy(deferred.delay);
  busy = false;
  f.fire();
  const second = schedule.status();
  assert.equal(second.state, 'retrying');
  assert.equal(second.consecutiveFailures, 2);
  assert.equal(f.onlyTimer().delay, 300_000, 'busy did not reset consecutive tick failures');
  assert.equal(f.engine.snapshot().activities.find(row => row.id === 'busy-after-failure').state, 'scheduled');

  failTick = false;
  const secondRetry = f.onlyTimer();
  f.advanceBy(secondRetry.delay);
  f.fire();
  assert.equal(schedule.status().state, 'waiting');
  assert.equal(schedule.status().consecutiveFailures, 0);
  assert.equal(f.engine.snapshot().activities.find(row => row.id === 'busy-after-failure').state, 'due');
  assert.equal(f.engine.snapshot().events.filter(row => row.type === 'became-due').length, 1);
});

test('cancelling failed work releases its retry, preserves history and accepts a new task', t => {
  const f = createFixture(t);
  const tick = f.engine.tick;
  let failTick = true;
  f.engine.tick = (...args) => {
    if (failTick) throw new Error('synthetic cancel-path failure');
    return tick(...args);
  };
  const schedule = createLifeScheduler(f.engine, f.options());
  t.after(() => schedule.close());
  f.engine.schedule({ id: 'cancel-failed', title: '取消失败项', dueAt: at('2026-01-01T16:03') });
  const waiting = f.onlyTimer();
  f.advanceBy(waiting.delay);
  f.fire();
  assert.equal(schedule.status().state, 'retrying');

  f.engine.cancel('cancel-failed', 1);
  assert.equal(f.timers.size, 0);
  assert.equal(schedule.status().state, 'waiting');
  assert.equal(schedule.status().nextRunAt, null);
  assert.equal(schedule.status().retryAt, null);
  assert.equal(schedule.status().consecutiveFailures, 0);
  assert.equal(schedule.status().lastFailure.message, '本轮生活安排执行失败');

  f.engine.schedule({ id: 'new-after-cancel', title: '取消后的新约定', dueAt: at('2026-01-01T16:05') });
  assert.equal(f.onlyTimer().delay, 120_000);
  failTick = false;
  f.advanceBy(120_000);
  f.fire();
  assert.equal(schedule.status().state, 'waiting');
  assert.equal(f.engine.snapshot().activities.find(row => row.id === 'new-after-cancel').state, 'due');
  assert.equal(f.engine.snapshot().events.filter(row => row.type === 'became-due').length, 1);
});

test('rescheduling failed work replaces retry with its new due time and then commits once', t => {
  const f = createFixture(t);
  const tick = f.engine.tick;
  let failTick = true;
  f.engine.tick = (...args) => {
    if (failTick) throw new Error('synthetic reschedule-path failure');
    return tick(...args);
  };
  const schedule = createLifeScheduler(f.engine, f.options());
  t.after(() => schedule.close());
  f.engine.schedule({ id: 'reschedule-failed', title: '改期失败项', dueAt: at('2026-01-01T16:03') });
  const waiting = f.onlyTimer();
  f.advanceBy(waiting.delay);
  f.fire();
  assert.equal(schedule.status().state, 'retrying');

  f.engine.reschedule('reschedule-failed', { dueAt: at('2026-01-01T16:05'), rev: 1 });
  assert.equal(schedule.status().state, 'waiting');
  assert.equal(schedule.status().retryAt, null);
  assert.equal(schedule.status().consecutiveFailures, 0);
  assert.equal(schedule.status().lastFailure.message, '本轮生活安排执行失败');
  assert.equal(f.onlyTimer().delay, 120_000);
  assert.equal(f.engine.snapshot().activities.find(row => row.id === 'reschedule-failed').state, 'scheduled');

  failTick = false;
  f.advanceBy(120_000);
  f.fire();
  assert.equal(schedule.status().state, 'waiting');
  assert.equal(schedule.status().consecutiveFailures, 0);
  assert.equal(f.engine.snapshot().activities.find(row => row.id === 'reschedule-failed').state, 'due');
  assert.equal(f.engine.snapshot().events.filter(row => row.type === 'became-due').length, 1);
});

test('closing during a tick retry clears its timer and ignores later world writes', t => {
  const f = createFixture(t);
  const tick = f.engine.tick;
  f.engine.tick = () => { throw new Error('synthetic stopped-path failure'); };
  const schedule = createLifeScheduler(f.engine, f.options());
  f.engine.schedule({ id: 'stop-retrying', title: '重试中停止', dueAt: at('2026-01-01T16:03') });
  const waiting = f.onlyTimer();
  f.advanceBy(waiting.delay);
  f.fire();
  assert.equal(schedule.status().state, 'retrying');

  schedule.close();
  assert.equal(schedule.status().state, 'stopped');
  assert.equal(schedule.status().nextRunAt, null);
  assert.equal(schedule.status().retryAt, null);
  assert.equal(schedule.status().consecutiveFailures, 1);
  assert.equal(schedule.status().lastFailure.message, '本轮生活安排执行失败');
  assert.equal(f.timers.size, 0);
  f.engine.schedule({ id: 'after-retrying-close', title: '关闭后的约定', dueAt: at('2026-01-01T16:05') });
  schedule.arm();
  assert.equal(f.timers.size, 0);
  assert.equal(schedule.status().state, 'stopped');
  f.engine.tick = tick;
});

test('close stops state and timers permanently, including engine change notifications', t => {
  const f = createFixture(t);
  const schedule = createLifeScheduler(f.engine, f.options());
  f.engine.schedule({ id: 'stop', title: '停止后不再调度', dueAt: at('2026-01-01T16:03') });
  assert.equal(f.timers.size, 1);

  schedule.close();
  assert.deepEqual(schedule.status(), {
    state: 'stopped',
    nextRunAt: null,
    retryAt: null,
    lastFailure: null,
    consecutiveFailures: 0,
  });
  assert.equal(f.timers.size, 0);
  f.engine.schedule({ id: 'after-close', title: '关闭后的约定', dueAt: at('2026-01-01T16:05') });
  assert.equal(f.timers.size, 0, 'subscription must be removed on close');
  schedule.close();
  assert.equal(schedule.status().state, 'stopped');
});

test('a failed scheduler can stop and restart against the same database without replaying a receipt', t => {
  const f = createFixture(t);
  let schedule = createLifeScheduler(f.engine, f.options());
  f.engine.schedule({ id: 'restart', title: '重启后恢复', dueAt: at('2026-01-01T16:03') });
  const waiting = f.onlyTimer();
  const database = f.database();
  database.exec(
    "CREATE TRIGGER fail_restart_write BEFORE INSERT ON life6_event " +
    "BEGIN SELECT RAISE(ROLLBACK,'fixture-restart-write-failed'); END",
  );
  f.advanceBy(waiting.delay);
  f.fire();
  assert.equal(schedule.status().state, 'retrying');

  schedule.close();
  assert.equal(f.timers.size, 0);
  database.exec('DROP TRIGGER fail_restart_write');
  const reopened = f.reopen();
  schedule = createLifeScheduler(reopened, f.options());
  t.after(() => schedule.close());
  assert.equal(schedule.status().state, 'waiting');
  assert.equal(schedule.status().lastFailure, null);
  f.advanceBy(f.onlyTimer().delay);
  f.fire();
  assert.equal(reopened.snapshot().activities[0].state, 'due');
  assert.equal(reopened.snapshot().events.filter(row => row.type === 'became-due').length, 1);
  assert.equal(schedule.status().state, 'waiting');
});
