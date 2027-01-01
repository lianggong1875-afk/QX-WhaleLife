import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync, StatementSync} from 'node:sqlite';
import {createLifeEngine, createLifeScheduler} from './world.mjs';

const at = s => Date.parse(s+'Z');
function caseAt(t, start, zone = 'UTC') {
  const root = mkdtempSync(join(tmpdir(), 'qx-world6-'));
  const path = join(root, 'world.sqlite');
  let now = at(start);
  const handles = [];
  const open = () => {const h = createLifeEngine(path, {now: () => now, timeZone: zone}); handles.push(h); return h;};
  t.after(() => {
    for (const h of handles) {try {h.close();} catch {}}
    rmSync(root, {recursive: true, force: true});
  });
  return {open, advance: s => now = at(s), root, path};
}

test('Home follows confirmed World facts without sharing text or producing events', t => {
  const clock = caseAt(t, '2026-01-01T17:40');
  const world = clock.open();
  const home = () => world.roomSnapshot('home');
  const dueAt = at('2026-01-01T17:45');
  world.schedule({ id: 'a', title: 'private subject', dueAt });
  assert.deepEqual(home(), {
    state: 'available', plannedAt: dueAt, timeZone: 'UTC', due: false, completed: false, reviewed: false,
  });
  clock.advance('2026-01-01T18:00');
  assert.equal(home().due, false);
  world.tick();
  const before = world.snapshot();
  assert.equal(home().due, true);
  assert.equal(home().completed, false);
  assert.deepEqual(world.snapshot(), before);
  world.policy({ paused: true });
  assert.equal(home().state, 'paused');
  world.policy({ paused: false, quietStart: '17:00', quietEnd: '19:00' });
  assert.equal(home().state, 'quiet');
  world.complete('a', before.activities[0].rev);
  assert.equal(home().completed, true);
  assert.equal(home().due, false);
  clock.advance('2026-01-01T21:00');
  world.tick();
  assert.equal(home().reviewed, true);
  world.revokeDiary('2026-01-01');
  assert.equal(home().reviewed, false);
  clock.advance('2026-01-02T08:00');
  assert.equal(home().completed, false);
  assert.equal(Object.hasOwn(world.roomSnapshot(), 'completed'), false);
});

test('owner appointments are idempotent and never recorded as completed merely because they became due', t => {
  const fixture = caseAt(t, '2026-01-01T17:40');
  const e = fixture.open();
  assert.equal(e.snapshot().nextAt, null);
  const p = {id: 'a', title: '晚间约定', dueAt: at('2026-01-01T17:45')};
  assert.equal(e.schedule(p).state, 'scheduled');
  assert.equal(e.schedule(p).rev, 1);
  assert.throws(() => e.schedule({...p, title: '另一个标题'}), /重复/);
  assert.equal(e.snapshot().nextAt, p.dueAt);
  assert.throws(() => e.complete('a', 1), /不能/);
  fixture.advance('2026-01-01T18:00');
  assert.equal(e.tick().changed, 1);
  assert.equal(e.tick().changed, 0);
  assert.equal(e.snapshot().activities[0].state, 'due');
  assert.equal(e.snapshot().events.find(x => x.type === 'became-due').class, 'observed');
  fixture.advance('2026-01-01T21:00');
  assert.equal(e.tick().reviewed, true);
  assert.equal(e.tick().reviewed, false);
  assert.match(e.snapshot().diaries[0].body, /0 项由你确认完成/);
  assert.equal(e.snapshot().diaries[0].receiptIds.length, 1);
  assert.equal(e.snapshot().budget.externalCalls, 0);
});


test('authorized local review and its completion receipt roll back together on a write failure', t => {
  const f = caseAt(t, '2026-01-01T16:00'), e = f.open(), dueAt = at('2026-01-01T16:10');
  assert.throws(() => e.schedule({id: 'unapproved', title: '假好意', dueAt, source: 'local-policy', nextAction: 'world-review'}), /不支持/);
  e.schedule({id: 'life', title: '真实普通安排', dueAt});
  e.schedule({id: 'review', title: '主人批准的回顾', dueAt, nextAction: 'world-review'});
  const disk = new DatabaseSync(f.path);
  try {
    disk.exec("CREATE TRIGGER deny_receipt BEFORE INSERT ON life6_event WHEN NEW.type='local-action-completed' BEGIN SELECT RAISE(ABORT,'fixture-receipt-write-failed'); END");
    f.advance('2026-01-01T16:11');
    assert.throws(() => e.tick(), /fixture-receipt-write-failed/);
    const afterFailure = e.snapshot();
    assert.deepEqual(afterFailure.diaries, []);
    assert.ok(afterFailure.activities.every(row => row.state === 'scheduled'));
    assert.ok(!afterFailure.events.some(row => row.type === 'became-due'));
    disk.exec('DROP TRIGGER deny_receipt');
  } finally {disk.close();}
  e.close();
  const reopened = f.open();
  assert.ok(reopened.tick().reviewed);
  assert.equal(reopened.snapshot().diaries[0].receiptIds.length, 1);
  assert.equal(reopened.snapshot().activities.find(row => row.id === 'review').actionOutcome, 'local-action-completed');
  assert.equal(reopened.tick().reviewed, false);
});

test('timezone, across-midnight quiet hours and DST do not execute during the owner quiet policy', t => {
  const f = caseAt(t, '2026-03-08T05:00', 'America/New_York'); // 00:00 EST on DST jump day
  const a = f.open();
  a.schedule({id: 'spring', title: '日出后安排', dueAt: at('2026-03-08T05:10')});
  assert.equal(a.snapshot().state, 'quiet');
  assert.equal(a.snapshot().nextAt, at('2026-03-08T11:00')); // 07:00 EDT
  f.advance('2026-03-08T10:59');
  assert.equal(a.tick().reason, 'quiet');
  f.advance('2026-03-08T11:00');
  assert.equal(a.tick().changed, 1);
  assert.equal(a.snapshot().activities[0].state, 'due');
  assert.equal(a.policy().timeZone, 'America/New_York');
});

test('pause survives restart, overdue schedules become explicitly missed, and quiet settings CAS', t => {
  const f = caseAt(t, '2026-01-01T16:00');
  let e = f.open(); e.schedule({id: 'late', title: '较晚事项', dueAt: at('2026-01-01T16:10')});
  e.policy({paused: true, quietStart: undefined, quietEnd: undefined, timeZone: undefined, rev: 0});
  e.close(); e = f.open();
  assert.throws(() => e.policy({paused: false, rev: 0}), /已变化/);
  f.advance('2026-01-03T17:00');
  assert.equal(e.tick().reason, 'paused');
  assert.equal(e.snapshot().nextAt, null);
  assert.equal(e.snapshot().activities[0].state, 'scheduled');
  e.policy({paused: false, rev: 1});
  assert.equal(e.tick().changed, 1);
  assert.equal(e.snapshot().activities[0].state, 'missed');
  assert.equal(e.snapshot().events.filter(x => x.type === 'became-missed').length, 1);
  assert.deepEqual(e.snapshot().diaries, []);
});

test('parallel SQLite owners serialize transitions, revision edits, cancellation, and diary withdrawal', t => {
  const f = caseAt(t, '2026-01-01T16:00');
  const a = f.open(), b = f.open();
  a.schedule({id: 'on', title: '先定个时间', dueAt: at('2026-01-01T17:00')});
  a.schedule({id: 'off', title: '取消这个', dueAt: at('2026-01-01T18:00')});
  assert.equal(a.reschedule('on', {dueAt: at('2026-01-01T19:00'), rev: 1}).rev, 2);
  assert.throws(() => b.reschedule('on', {title: '并发修改', dueAt: at('2026-01-01T20:00'), rev: 1}), /已变化/);
  b.cancel('off', 1);
  f.advance('2026-01-01T19:10');
  assert.equal(a.tick().changed, 1);
  assert.equal(b.tick().changed, 0);
  a.complete('on', 3);
  assert.equal(b.snapshot().events.find(x => x.type === 'owner-completed').class, 'owner-reported');
  f.advance('2026-01-01T20:10');
  assert.equal(b.tick().reviewed, true);
  assert.equal(a.tick().reviewed, false);
  assert.match(a.snapshot().diaries[0].body, /1 项由你确认完成/);
  assert.equal(a.revokeDiary('2026-01-01').withdrawn, true);
  assert.equal(b.tick().reviewed, false);
  assert.deepEqual(b.snapshot().diaries, []);
});

test('bounded ticks avoid bursts and never replay actions if the clock regresses', t => {
  const f = caseAt(t, '2026-01-01T18:00');
  const e = f.open();
  for (let i = 0; i<31; i++)e.schedule({id: 'burst-'+i, title: '合成约定 '+i, dueAt: at('2026-01-01T19:00')});
  f.advance('2026-01-01T19:10');
  assert.equal(e.tick().changed, 12);
  assert.equal(e.tick().changed, 12);
  assert.equal(e.tick().changed, 7);
  f.advance('2026-01-01T19:00');
  assert.equal(e.tick().reason, 'clock-regressed');
  assert.equal(e.snapshot().activities.filter(x => x.state === 'due').length, 31);
});

test('no inferred diary on idle days, and corrupt input is refused before storage', t => {
  const f = caseAt(t, '2026-01-01T21:00');
  const a = f.open(), b = f.open();
  assert.equal(a.tick().reviewed, false);
  assert.equal(a.snapshot().nextAt, null);
  f.advance('2026-12-31T22:00');
  assert.equal(b.tick().reviewed, false);
  assert.equal(a.policy().paused, false);
  assert.throws(() => a.policy({paused: 'true'}), /无效/);
  assert.throws(() => a.policy({quietStart: '25:00'}), /HH:MM/);
  assert.throws(() => a.policy({timeZone: 'no-such-zone'}), /时区/);
  assert.throws(() => a.schedule({title: '一\n二', dueAt: at('2026-12-31T22:00')}), /标题/);
  assert.throws(() => a.schedule({title: '注入', dueAt: at('2026-12-31T22:00'), source: 'network'}), /来源/);
  assert.deepEqual(a.snapshot().events, []);
});

for (const createLink of [linkSync, symlinkSync])test('linked database refused: '+createLink.name, t => {
  const f = caseAt(t, '2026-01-01T21:00');
  const real = join(f.root, 'separate');
  writeFileSync(real, 'do not touch');
  try {createLink(real, f.path);}
  catch (e) {
    if (process.platform === 'win32' && e.code === 'EPERM' && createLink === symlinkSync)
      return t.skip('Windows file symlinks require Developer Mode; hard links are tested separately');
    throw e;
  }
  assert.throws(f.open, /普通文件/);
  assert.equal(readFileSync(real, 'utf8'), 'do not touch');
});

test('explicit early review requires a real receipt and never bypasses pause or duplicates a diary', t => {
  const f = caseAt(t, '2026-01-01T16:00');
  const e = f.open();
  assert.equal(e.tick({reviewNow: true}).reviewed, false);
  e.schedule({id: 'early', title: '早一点整理', dueAt: at('2026-01-01T16:01')});
  f.advance('2026-01-01T16:02');
  assert.equal(e.tick().reviewed, false);
  e.policy({paused: true});
  assert.equal(e.tick({reviewNow: true}).reviewed, false);
  e.policy({paused: false});
  assert.equal(e.tick({reviewNow: true}).reviewed, true);
  assert.equal(e.tick({reviewNow: true}).reviewed, false);
  assert.equal(e.snapshot().diaries.length, 1);
});

test('native scheduler starts no timer when idle, segments long waits and wakes once when due', t => {
  const f = caseAt(t, '2026-01-01T16:00');
  const e = f.open();
  let current = at('2026-01-01T16:00'), id = 0, busy = false;
  const timers = new Map();
  const schedule = createLifeScheduler(e, {now: () => current, isBusy: () => busy,
    setTimer: (fn, ms) => {timers.set(++id, {fn, ms}); return id;}, clearTimer: id => timers.delete(id)});
  t.after(() => schedule.close());
  const only = () => {assert.equal(timers.size, 1); return [...timers.entries()][0];};
  const advance = s => {current = at(s); f.advance(s);};
  const fire = () => {const [id, {fn}] = only(); timers.delete(id); fn();};
  assert.equal(timers.size, 0);
  e.schedule({id: 'wake', title: '唤醒', dueAt: at('2026-01-01T16:30')});
  assert.equal(only()[1].ms, 300000);
  advance('2026-01-01T16:05');
  fire(); assert.equal(only()[1].ms, 300000);
  assert.equal(e.snapshot().events.filter(e => e.type === 'became-due').length, 0);
  advance('2026-01-01T16:35'); busy = true;
  fire(); assert.equal(only()[1].ms, 15000);
  assert.equal(e.snapshot().activities[0].state, 'scheduled');
  busy = false; fire();
  assert.equal(e.snapshot().activities[0].state, 'due');
  assert.equal(e.snapshot().events.filter(e => e.type === 'became-due').length, 1);
  e.policy({paused: true}); assert.equal(timers.size, 0);
  schedule.close();
  e.policy({paused: false}); assert.equal(timers.size, 0);
});

test('automatic scheduler waits at the durable clock watermark after a backward jump', t => {
  const f = caseAt(t, '2026-01-01T16:00'), e = f.open();
  const timers = new Map(); let id = 0, now = at('2026-01-01T16:00');
  const clock = time => {f.advance(time); now = at(time);};
  const schedule = createLifeScheduler(e, {now: () => now,
    setTimer: (fn, ms) => {timers.set(++id, {fn, ms}); return id;}, clearTimer: id => timers.delete(id)});
  t.after(() => schedule.close());
  const take = () => {
    assert.equal(timers.size, 1);
    const [id, action] = [...timers][0]; timers.delete(id);
    return action;
  };
  e.schedule({id: 'observed', title: '先前已到期', dueAt: at('2026-01-01T16:05')});
  clock('2026-01-01T16:10'); take().fn();
  clock('2026-01-01T16:02');
  e.schedule({id: 'after-reset', title: '回拨后的安排', dueAt: now});
  const first = take();
  assert.equal(first.ms, 300_000, 'do not spin every 250ms while a write is prohibited');
  clock('2026-01-01T16:07'); first.fn();
  const last = take();
  assert.equal(last.ms, 180_000);
  clock('2026-01-01T16:10'); last.fn();
  assert.equal(e.snapshot().events.filter(x => x.type === 'became-due').length, 2);
  assert.equal(timers.size, 1); // The lone evening review.
});

test('a wake neither materializes the UI history nor scans hours before a far-future appointment', t => {
  const f = caseAt(t, '2026-01-01T15:00'), e = f.open();
  e.schedule({id: 'next-week', title: '远期合成约定', dueAt: at('2026-01-08T02:00')});
  const reads = t.mock.method(StatementSync.prototype, 'all');
  const formats = t.mock.method(Intl.DateTimeFormat.prototype, 'formatToParts');
  const timer = createLifeScheduler(e, {now: () => at('2026-01-01T15:00'),
    setTimer: () => 1, clearTimer: () => {}});
  try {
    assert.equal(reads.mock.callCount(), 0);
    assert.ok(formats.mock.callCount() <= 303, 'only scan the scheduled quiet window, not the preceding days');
  } finally { timer.close(); }
});

test('after a sleep burst the evening review accounts for all observed receipts, once', t => {
  const f = caseAt(t, '2026-01-01T18:00'), e = f.open();
  for (let i = 0; i<29; i++)e.schedule({id: 'late-'+i, title: '合成批次 '+i, dueAt: at('2026-01-01T19:00')});
  f.advance('2026-01-01T21:40');
  assert.equal(e.tick().reviewed, false);
  assert.equal(e.tick().reviewed, false);
  assert.equal(e.tick().reviewed, true);
  assert.equal(e.tick().reviewed, false);
  const [diary] = e.snapshot().diaries;
  assert.equal(diary.receiptIds.length, 29);
  assert.match(diary.body, /29 项到期、0 项错过、0 项由你确认完成/);
});

test('a database-aborted transition rolls back and preserves the original SQLite error', t => {
  const f = caseAt(t, '2026-01-01T18:00'), e = f.open(), db = new DatabaseSync(f.path);
  e.schedule({id: 'full', title: '故障注入', dueAt: at('2026-01-01T19:00')});
  try {
    db.exec("CREATE TRIGGER injected BEFORE INSERT ON life6_event BEGIN SELECT RAISE(ROLLBACK,'fixture-disk-failure'); END");
    f.advance('2026-01-01T21:00');
    assert.throws(() => e.tick(), /fixture-disk-failure/);
    assert.equal(e.snapshot().activities[0].state, 'scheduled');
    assert.equal(e.snapshot().diaries.length, 0);
    db.exec('DROP TRIGGER injected');
    assert.equal(e.tick().changed, 1);
    assert.equal(e.snapshot().events.filter(x => x.type === 'became-due').length, 1);
  } finally {db.close();}
});

test('owner-chat exact-title mutation atomically sees hidden matches and fences the receipt after reopening', t => {
  const f = caseAt(t, '2026-01-01T16:00');
  let a = f.open(); const dueAt = at('2026-01-02T16:00');
  a.schedule({id: 'a0', title: '重名', dueAt});
  for (let i = 0; i<130; i++) a.schedule({id: 'mid-'+i, title: '杂项 '+i, dueAt});
  a.schedule({id: 'z0', title: '重名', dueAt});
  assert.equal(a.snapshot().activities.filter(x => x.title === '重名').length, 1);
  const ambiguous = {receiptId: 'web-ambiguous', title: '重名', action: 'cancel'};
  assert.equal(a.changeByTitle(ambiguous), null);
  a.cancel('z0', 1);
  assert.equal(a.changeByTitle(ambiguous), null); // don't reinterpret a replay
  const moved = {receiptId: 'web-edit', title: '重名', action: 'reschedule', dueAt: at('2026-01-03T16:00')};
  assert.equal(a.changeByTitle(moved).rev, 2);
  a.close(); a = f.open();
  assert.equal(a.changeByTitle(moved).rev, 2);
  assert.throws(() => a.changeByTitle({...moved, dueAt}), /重复消息/);
  assert.equal(a.changeByTitle({receiptId: 'web-cancel', title: '重名', action: 'cancel'}).state, 'cancelled');
});

test('multiple real Node processes produce exactly one due receipt and diary at the write fence', {timeout: 10000}, async t => {
  const f = caseAt(t, '2026-01-01T16:00'), a = f.open();
  const dueAt = at('2026-01-01T19:00'), now = at('2026-01-01T21:00');
  a.schedule({id: 'processes', title: '跨进程测试', dueAt});
  const module = new URL('./world.mjs', import.meta.url).href;
  const code = 'import {createLifeEngine} from '+JSON.stringify(module)+';'+
    'const e=createLifeEngine(process.argv[1],{timeZone:"UTC",now:()=>Number(process.argv[2])});'+
    'try{console.log(JSON.stringify(e.tick()));}finally{e.close();}';
  const exec = promisify(execFile);
  const out = await Promise.all(Array.from({length: 4}, () => exec(process.execPath,
    ['--input-type=module', '-e', code, f.path, String(now)], {windowsHide: true, timeout: 8000})));
  const result = out.map(x => JSON.parse(x.stdout.trim()));
  assert.equal(result.reduce((n, x) => n+x.changed, 0), 1);
  assert.equal(result.filter(x => x.reviewed).length, 1);
  f.advance('2026-01-01T21:01');
  assert.equal(a.snapshot().events.filter(x => x.type === 'became-due').length, 1);
  assert.equal(a.snapshot().diaries.length, 1);
});
