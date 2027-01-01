import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {Worker} from 'node:worker_threads';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openRhythm} from '../rhythm.mjs';
import {createLifeEngine} from '../../native-life/world.mjs';
import {simulateLife} from './life-simulation.mjs';

const hour = 3600000, day = 24*hour, base = Date.parse('2026-01-01T09:00:00+08:00');
function fixture(t, at = base) {
  const db = new DatabaseSync(':memory:'), clock = {at}, now = () => clock.at;
  const r = openRhythm({db, now});
  const write = (action, extras) => r.write({action, rev: r.view().rev, ...extras});
  const tick = (args = {}) => r.tick({available: true, ...args});
  const enable = () => write('configure', {enabled: true, dailyAt: '09:00'});
  const changes = () => db.prepare('SELECT total_changes() n').get().n;
  t.after(() => {r.close(); db.close();});
  return {db, r, clock, now, write, tick, enable, changes};
}

test('reading starts atomically and uses the same pause, progress, rest and completion receipts', t => {
  const { r, write } = fixture(t);
  const original = r.view().rev;
  write('start', { reading: true });
  assert.equal(r.presence(), 'reading');
  assert.equal(r.view().rev, original + 1);
  assert.throws(() => write('start', { reading: true }), { code: 'activity-unfinished' });
  write('pause', { note: '第七页' });
  assert.equal(r.view().activity.bookmark, '第七页');
  write('continue');
  assert.equal(r.presence(), 'reading');
  write('rest');
  assert.throws(() => write('start', { reading: true }), { code: 'invalid-state' });
  write('resume');
  write('continue');
  assert.equal(r.presence(), 'reading');
  write('finish', { note: '读完第一章' });
  assert.equal(r.presence(), null);
  assert.equal(r.view().latest.event, 'finish');
  write('plan', { title: '阅读', at: base });
  write('start');
  assert.equal(r.presence(), 'active');
});

test('room presence only reads pending activity or rest, without creating receipts', t => {
  const { r, write, changes } = fixture(t);
  assert.equal(r.presence(), null);
  write('plan', { title: 'private', at: base + hour });
  assert.equal(r.presence(), 'planned');
  write('start');
  assert.equal(r.presence(), 'active');
  write('rest');
  assert.equal(r.presence(), 'resting');
  write('resume');
  assert.equal(r.presence(), 'paused');
  write('continue');
  write('finish', { note: 'private progress' });
  const before = changes();
  assert.equal(r.presence(), null);
  assert.equal(changes(), before);
});

test('private rhythm: opted out by default, no polling writes, respects host quiet hours and finite owner rests', t => {
  const {clock, r, tick, write, enable, changes} = fixture(t);
  assert.equal(r.view().enabled, false);
  assert.equal(tick().status, 'disabled');
  assert.throws(() => write('configure', {enabled: true, dailyAt: '24:01'}), {code: 'bad-input'});
  assert.throws(() => write('configure', {enabled: 'true', dailyAt: '09:00'}), {code: 'bad-input'});
  assert.throws(() => write('interest', {title: '未知', dispatch: true}), {code: 'bad-input'});
  enable();
  const n = changes();
  for (let i = 0; i<100; i++)assert.equal(tick({pending: 4}).status, 'idle');
  assert.equal(changes(), n);
  write('interest', {title: '窗边写生'});
  assert.equal(r.tick().status, 'quiet');
  assert.equal(tick({available: false}).status, 'quiet');
  assert.equal(write('rest').restUntil, base+6*hour);
  assert.equal(tick().status, 'resting');
  write('resume');
  assert.equal(tick().status, 'primary');
  write('configure', {enabled: false, dailyAt: '10:00'});
  clock.at += 2*hour; assert.equal(tick().status, 'disabled');
  enable();
  assert.equal(tick().status, 'follow-up');
  clock.at -= hour; assert.equal(tick().status, 'clock-regressed');
  assert.throws(() => write('cancel'), {code: 'clock-regressed'});
});

test('primary runs once per Beijing date, with a short bookmark and no forced follow-up or repeated waits', t => {
  const {r, tick, write, clock} = fixture(t, Date.parse('2026-01-01T15:59:59Z'));
  const title = '🍅'.repeat(80);
  write('configure', {enabled: true, dailyAt: '00:00'});
  write('interest', {title}); write('interest', {title: '给时钟换图案'});
  write('cue', {note: '封'.repeat(120)});
  const first = tick({unfinished: '🦊'.repeat(17652)});
  assert.equal(first.status, 'primary');
  assert.equal(r.view().lastDay, '2026-01-01');
  assert.ok(Buffer.byteLength(JSON.stringify(first.context))<1024);
  assert.deepEqual(Object.keys(first.context), ['lastActivity', 'lastChat', 'unfinished', 'pending']);
  assert.ok(!JSON.stringify(r.receipts()).includes('封封'));
  assert.ok(!r.receipts().some(x => x.event === 'cue'));
  assert.throws(() => tick({toolDefinitions: []}), {code: 'bad-input'});
  const name = first.receipt.title;
  write('cancel');
  assert.equal(tick().status, 'not-due');
  clock.at += 1000;
  const second = tick();
  assert.equal(second.status, 'primary');
  assert.notEqual(second.receipt.title, name);
  assert.equal(r.view().lastDay, '2026-01-02');
  clock.at += 90*60000;
  assert.equal(tick().receipt.event, 'due');
  assert.equal(tick().status, 'awaiting-choice');
  clock.at += day;
  assert.equal(tick().receipt.event, 'expired');
  assert.equal(r.view().activity.status, 'expired');
  assert.ok(!r.receipts().some(x => x.event === 'finish'));
  write('cue', {note: ''}); assert.equal(r.view().lastChat, '');
});

test('manual work spans days; paused bookmarks are resumed, never completed without an explicit report', t => {
  const {r, clock, write, enable, tick} = fixture(t);
  enable(); const title = '整理手帐';
  const act = write('plan', {title, at: clock.at+hour, interest: '速写'}).activity;
  assert.equal(tick().status, 'not-due');
  assert.throws(() => write('plan', {title: '其他', at: clock.at}), {code: 'activity-unfinished'});
  clock.at += hour;
  assert.equal(tick().status, 'primary');
  assert.throws(() => write('finish', {note: '未开始'}), {code: 'invalid-state'});
  write('start');
  clock.at += 5*day; assert.equal(tick().status, 'in-progress');
  assert.throws(() => write('finish', {note: ''}), {code: 'bad-input'});
  assert.throws(() => write('pause', {note: 'a', at: clock.at-day}), {code: 'invalid-time'});
  write('pause', {note: '从第八页继续', at: clock.at+hour});
  assert.equal(tick().status, 'not-due');
  clock.at += hour;
  const due = tick();
  assert.equal(due.receipt.activityId, act.id);
  assert.match(due.context.unfinished, /第八页/u);
  assert.equal(due.context.lastActivity, title);
  write('continue');
  const finished = write('finish', {note: '本人确认装订了八页'});
  assert.equal(finished.activity.id, act.id);
  assert.equal(finished.activity.status, 'completed');
  assert.equal(finished.interests[0].finished, 1);
  assert.equal(finished.latest.evidence, 'owner-reported');
  assert.throws(() => write('finish', {note: '重复'}), {code: 'invalid-state'});
  assert.equal(r.receipts().filter(x => x.event === 'finish').length, 1);
  assert.equal(r.receipts({before: finished.rev, limit: 1})[0].event, 'continue');
  clock.at += day; assert.equal(tick().status, 'idle');
  write('retire', {title: '速写'}); assert.equal(r.view().interests.length, 0);
});

test('automatic interest offers back off after two ignored suggestions; quiet time and active work survive a restart', t => {
  const {r, db, clock, now, write, enable, tick} = fixture(t);
  enable();
  write('interest', {title: '看云'});
  for (const i of [0, 3]) {
    clock.at = base+i*day;
    assert.equal(tick().status, 'primary');
    clock.at += 2*day; assert.equal(tick().status, 'expired');
  }
  for (const i of [6, 8, 12, 60, 200]) {
    clock.at = base+i*day;
    assert.equal(tick().status, 'idle');
  }
  write('interest', {title: '看云'});
  assert.equal(tick().status, 'primary');
  write('start'); write('rest');
  assert.equal(r.view().activity.status, 'paused');
  r.close();
  const restarted = openRhythm({db, now});
  try {
    assert.equal(restarted.view().resting, true);
    assert.equal(restarted.tick({available: true}).status, 'resting');
    clock.at += day;
    assert.equal(restarted.tick({available: true}).receipt.event, 'continue-offer');
    assert.equal(restarted.view().activity.status, 'due');
    clock.at += 3*day;
    assert.equal(restarted.tick({available: true}).status, 'awaiting-choice');
  } finally {restarted.close();}
});

test('removing an interest withdraws its unopened offer, not a paused owner activity that is due again', t => {
  const {r, clock, write, enable, tick} = fixture(t);
  enable();
  const title = '手账拼贴';
  write('interest', {title}); tick();
  assert.equal(write('retire', {title}).activity.status, 'cancelled');
  clock.at += day;
  write('interest', {title}); tick();
  const {id} = write('start').activity;
  write('pause', {note: '留在第五页', at: clock.at+hour});
  clock.at += hour; tick();
  const {activity} = write('retire', {title});
  assert.equal(activity.status, 'due');
  assert.equal(activity.bookmark, '留在第五页');
  assert.equal(write('continue').activity.id, id);
  assert.equal(r.view().interests.length, 0);
});

test('existing host appointment is due once; local planner never duplicates, cancels or completes it', t => {
  const {tick, clock, now, enable, r} = fixture(t);
  const host = createLifeEngine(':memory:', {now});
  t.after(() => host.close());
  enable();
  const a = host.schedule({title: '记得复查番茄', dueAt: base+hour});
  clock.at += hour;
  assert.equal(host.tick().changed, 1);
  const first = host.snapshot();
  assert.equal(first.activities.find(x => x.id === a.id).state, 'due');
  for (let i = 0; i<15; i++)assert.equal(tick({pending: first.pending}).status, 'idle');
  assert.equal(host.tick().changed, 0);
  assert.equal(r.view().activity, null);
  assert.deepEqual(host.snapshot().activities, first.activities);
  assert.equal(host.snapshot().events.filter(x => x.type === 'became-due').length, 1);
});

test('state and receipt commit together; failed inserts leave interest eligible and stale clients cannot clobber updates', t => {
  const {r, db, write, tick, enable, now} = fixture(t);
  enable(); write('interest', {title: '剪贴画'});
  const stale = r.view();
  db.exec("CREATE TRIGGER abort_receipt BEFORE INSERT ON qx_rhythm_receipt BEGIN SELECT RAISE(ABORT,'disk-sim'); END");
  assert.throws(() => tick(), /disk-sim/);
  assert.deepEqual(r.view(), stale);
  db.exec('DROP TRIGGER abort_receipt');
  assert.equal(tick().status, 'primary');
  assert.throws(() => r.write({action: 'rest', rev: stale.rev}), {code: 'revision-conflict'});
  const another = openRhythm({db, owner: 'separate-owner', now});
  assert.equal(another.view().activity, null);
  assert.deepEqual(another.receipts(), []);
  another.close();
});

test('two synchronized worker threads sharing one SQLite file claim only one primary', async t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'qx-rhythm-run-')), file = join(dir, '账本.sqlite');
  const r = openRhythm({file, now: () => base});
  const pool = [];
  t.after(async() => {
    await Promise.all(pool.map(worker => worker.terminate()));
    r.close(); rmSync(dir, {recursive: true, force: true});
  });
  r.write({action: 'configure', dailyAt: '09:00', enabled: true, rev: 0});
  r.write({action: 'interest', title: '画云', rev: 1});
  const url = new URL('../rhythm.mjs', import.meta.url).href;
  const source = `
  import {parentPort,workerData} from 'node:worker_threads';
  import {openRhythm} from ${JSON.stringify(url)};
  const r=openRhythm({file:workerData.file,now:()=>workerData.at});
  parentPort.once('message',()=>{
    const result=r.tick({available:true});r.close();parentPort.postMessage(result);
  });
  parentPort.postMessage('ready');`;
  const ready = [];
  for (let i = 0; i<2; i++) {
    const w = new Worker(new URL('data:text/javascript,'+encodeURIComponent(source)), {workerData: {file, at: base}});
    pool.push(w); ready.push(once(w, 'message'));
  }
  await Promise.all(ready);
  const results = pool.map(w => once(w, 'message'));
  for (const w of pool)w.postMessage('start');
  const responses = await Promise.all(results);
  assert.equal(responses.filter(([x]) => x.status === 'primary').length, 1);
  assert.equal(r.receipts().filter(x => x.event === 'suggested').length, 1);
});

test('30, 90 and 365-day integration: bounded growth, genuine records, 60 days of complete SQL inactivity', () => {
  const report = simulateLife({cadence: 30});
  assert.deepEqual(report.checkpoints.map(x => x.days), [30, 90, 365]);
  assert.equal(report.idle.sqlChanges, 0);
  assert.equal(report.checkpoints.at(-1).ticks, 365*48);
});
