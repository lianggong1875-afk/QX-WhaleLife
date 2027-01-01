import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {performance} from 'node:perf_hooks';
import {DatabaseSync} from 'node:sqlite';
import {createLifeEngine, createLifeScheduler} from '../native-life/world.mjs';

const EPOCH = Date.parse('2026-01-01T00:00:00Z'), DAY = 86400000, HOUR = 3600000;
function simulate(days) {
  const root = mkdtempSync(join(tmpdir(), 'qx-world6-simulation-'));
  const path = join(root, 'schedule.sqlite');
  let current = EPOCH, engine, scheduler, timer, wakes = 0, restarts = 0, quietChecks = 0, completed = 0;
  const faults = [];
  const start = performance.now();
  function open() {
    engine = createLifeEngine(path, {now: () => current, timeZone: 'UTC'});
    scheduler = createLifeScheduler(engine, {
      now: () => current,
      setTimer(fn, ms) {assert.equal(timer, undefined, 'one World timer'); return timer = {fn, at: current+ms};},
      clearTimer(handle) {assert.equal(timer, handle); timer = undefined;},
      onError(error) {faults.push(error);},
    });
  }
  function close() {
    scheduler?.close();
    assert.equal(timer, undefined, 'shutdown releases the owned timer');
    engine?.close();
    scheduler = engine = undefined;
  }
  function advance(at, asleep = false) {
    let segment = 0;
    while (timer && timer.at <= at) {
      assert.ok(++segment <= 300, 'unexpected wake loop');
      current = asleep ? at : timer.at;
      const {fn} = timer;
      timer = undefined; wakes++; fn();
    }
    current = at;
  }
  try {
    open();
    for (let day = 0; day<days; day++) {
      const base = EPOCH+day*DAY;
      if (engine) {
        advance(base+HOUR, true);
        assert.equal(engine.state(), 'quiet');
        quietChecks++;
        advance(base+14*HOUR);
      } else {
        advance(base+16*HOUR); open(); restarts++;
        advance(current+1000); // A stopped machine reopens more than a day after the old deadline.
      }
      const isPaused = day%13 === 12, isOffline = day%17 === 16, include = day%6 !== 5;
      const name = 'sim-'+day;
      if (include) {
        const plan = {id: name, title: '合成安排 '+day, dueAt: Math.max(current+HOUR, base+15*HOUR)};
        engine.schedule(plan);
        assert.equal(engine.schedule(plan).rev, 1);
      }
      if (isPaused) {
        engine.policy({paused: true});
        assert.equal(timer, undefined);
        close(); open(); restarts++;
        assert.equal(engine.policy().paused, true);
        engine.policy({paused: false});
      }
      if (isOffline && day+1<days) {
        close();
        continue;
      }
      advance(base+18*HOUR, day%5 === 4);
      if (include && day%2 === 0) {
        assert.equal(engine.complete(name).state, 'completed');
        completed++;
      }
      advance(base+21*HOUR);
      assert.equal(timer, undefined);
      assert.equal(engine.snapshot().budget.externalCalls, 0);
      if (day%31 === 30) {close(); open(); restarts++;}
    }
    const last = engine.snapshot();
    assert.equal(last.activities.some(x => x.state === 'scheduled'), false);
    assert.equal(last.events.some(x => x.class === 'hypothetical' || x.class === 'external'), false);
    assert.deepEqual(faults, []);
    close();
    const db = new DatabaseSync(path, {readOnly: true});
    let observed, missed, reviewed;
    try {
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      ({observed, missed} = db.prepare("SELECT count(*) AS observed,count(*) FILTER(WHERE type='became-missed') AS missed FROM life6_event WHERE type IN('became-due','became-missed')").get());
      reviewed = db.prepare('SELECT count(*) AS n FROM life6_diary').get().n;
      assert.equal(db.prepare("SELECT count(*) AS n FROM life6_activity WHERE state='completed'").get().n, completed);
      assert.equal(db.prepare("SELECT count(*) AS n FROM life6_activity WHERE state IN('scheduled','cancelled')").get().n, 0);
      assert.equal(observed, db.prepare('SELECT count(*) AS n FROM life6_activity').get().n);
      assert.ok(completed <= observed-missed && completed <= reviewed && reviewed <= days);
      assert.equal(db.prepare("SELECT 1 FROM life6_diary d,json_each(d.receipt_ids) r LEFT JOIN life6_event e ON e.id=r.value WHERE e.id IS NULL LIMIT 1").get(), undefined);
    } finally {db.close();}
    return {days, transitioned: observed, missed, ownerConfirmed: completed, reviewed, quietChecks, restarts, wakes, externalCalls: 0,
      sqliteBytes: statSync(path).size, elapsedMs: Number((performance.now()-start).toFixed(2))};
  } finally {
    close();
    rmSync(root, {recursive: true, force: true});
  }
}
const supplied = process.argv.slice(2).map(Number);
const horizons = supplied.length ? supplied : [7, 30, 180, 365];
if (horizons.some(n => !Number.isSafeInteger(n) || n<1 || n>365)) {
  console.error('usage: node benchmarks/world.sim.mjs [days up to 365...]');
  process.exitCode = 2;
} else console.log(JSON.stringify({fixture: 'synthetic; local SQLite state and policy time are real', seed: 'calendar-v1', runs: horizons.map(simulate)}, null, 2));
