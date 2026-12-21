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
    lastFailure: { at: at('2026-01-01T16:00'), message: 'nextWake fixture failure' },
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
    message: 'nextWake fixture failure',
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
  assert.equal(schedule.status().lastFailure.message, 'wake nextWake fixture failure');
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
  assert.match(failed.lastFailure.message, /fixture-scheduler-write-failed/);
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
  assert.match(schedule.status().lastFailure.message, /fixture-scheduler-write-failed/);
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
    assert.equal(status.lastFailure.message, `tick fixture failure ${attempt}`);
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
  assert.equal(schedule.status().lastFailure.message, 'tick fixture failure 5');
  assert.equal(f.engine.snapshot().activities[0].state, 'due');
  assert.equal(f.engine.snapshot().events.filter(row => row.type === 'became-due').length, 1);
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
