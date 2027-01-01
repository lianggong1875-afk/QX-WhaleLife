import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openAssetVault} from '../vault.mjs';
import {readWorld, writeWorld} from '../world-import.mjs';
import {HOUR, utcMs, beijing} from '../world-schema.mjs';
import {yardChanges, roomState} from '../../room/src/upstream/state.js';
import {createWorld} from '../../room/src/upstream/world.js';

const now = Date.parse('2026-12-15T19:00:00.125Z');
const at = h => new Date(now+h*HOUR).toISOString();
const cottage = (overrides = {}) => ({
  seed: 117, generator: 1, at: 'garden', since: at(-1),
  crop: {name: '樱桃番茄', sownAt: at(-48), wateredUntil: at(0), countedAt: at(-24), growth: 24},
  changes: {'-1,0': {added: [{id: 'her:blossom:1', kind: 'flowers', at: [-5.7, 3.3], scale: 1}], removed: ['-1,0:1']}},
  ...overrides
});
const activity = {time: '2026-12-14T03:00:00.125+08:00', tool: 'cottage', summary: '给番茄浇水', outside: false,
  sessionId: 'never-cross', callId: 'abc', status: 'ok'};
const alarm = {source: 'plan', at: at(2), note: '画一幅番茄速写', setAt: at(-1)};
const wake = {source: 'plan', scheduledAt: at(-4), deliveredAt: at(-4), lateMs: 0};
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'qx-cottage-'));
  const opened = [];
  const start = (owner = 'test') => {
    const v = openAssetVault(dir, owner);
    opened.push(v);
    return v;
  };
  t.after(() => {
    for (const v of opened)if (v.db.isOpen)v.close();
    rmSync(dir, {recursive: true, force: true});
  });
  return {v: start(), start};
}
const file = (name, value) => ({name, bytes: Buffer.from(typeof value === 'string' ? value :
  Array.isArray(value) ? value.map(r => JSON.stringify(r)).join('\n') : JSON.stringify(value))});
function load(v, map, label = 'test-home') {
  const p = v.previewFiles(Object.entries(map).map(([name, value]) => file(name, value)), label);
  assert.equal(p.items.length, Object.keys(map).length, JSON.stringify(p.skipped));
  const receipt = v.confirm(p.batchId, p.digest, p.items.map(e => e.id));
  assert.equal(receipt.verified, true);
  return receipt;
}
function change(v, view, action, value, time = now) {
  return writeWorld(v, {worldId: view.worldId, revision: view.revision, action, value}, {now: time});
}
test('World: GLB references survive watering and restart without tracking a model path or a new timer', t => {
  const {v, start} = setup(t);
  const w = change(v, writeWorld(v, {action: 'create', revision: 0}, {now}), 'go', 'garden');
  const sow = {action: 'sow', worldId: w.worldId, revision: w.revision, value: '番茄'};
  const hash = 'ab'.repeat(32);
  for (const style of ['glb:../custom.glb', 'glb:https://example.org', 'glb:' + hash + 'a', 'glb:']) {
    assert.throws(() => writeWorld(v, {...sow, style}, {now}), /bad-input/);
  }
  const seed = writeWorld(v, {...sow, style: 'glb:' + hash}, {now});
  assert.equal(seed.cottage.crop.appearance.form, 'vine');
  const dry = readWorld(v, {now: now+32*HOUR}).cottage.crop;
  assert.equal(dry.growth, 24);
  assert.equal(dry.thirsty, true);
  change(v, seed, 'water', undefined, now+32*HOUR);
  const ripe = readWorld(start(), {now: now+56*HOUR});
  assert.equal(ripe.cottage.crop.appearance.model, hash);
  assert.equal(ripe.cottage.crop.stage, 'ripe');
  const cleared = change(v, ripe, 'harvest', undefined, now+56*HOUR);
  assert.equal(cleared.cottage.crop, null);
});

test('World: appearance is a validated sowing choice independent of crop name and growth', t => {
  const {v, start} = setup(t);
  const w = change(v, writeWorld(v, {action: 'create', revision: 0}, {now}), 'go', 'garden');
  const sow = {action: 'sow', worldId: w.worldId, revision: w.revision, value: '私人品种'};
  assert.throws(() => writeWorld(v, {...sow, style: '__proto__'}, {now}), /bad-input/);
  assert.throws(() => writeWorld(v, {...sow, action: 'water', style: 'carrot'}, {now}), /bad-input/);
  const seed = writeWorld(v, {...sow, style: 'carrot'}, {now});
  assert.equal(seed.cottage.crop.appearance.form, 'root');
  change(v, seed, 'water', undefined, now+24*HOUR);
  const ripe = readWorld(start(), {now: now+48*HOUR});
  assert.equal(ripe.cottage.crop.stage, 'ripe');
  assert.equal(ripe.cottage.crop.style, 'carrot');
  assert.equal(ripe.cottage.crop.name, sow.value);
  const cleared = change(v, ripe, 'harvest', undefined, now+48*HOUR);
  const next = change(v, cleared, 'sow', '新品种', now+48*HOUR);
  assert.equal(next.cottage.crop.appearance.form, 'herb');
});

test('World: 48 watered hours carry across, with original crop, location, diary and activity; no duplicate on repeat', t => {
  const {v, start} = setup(t);
  const data = {'worlds/房间 ✨/cottage.json': cottage(), 'worlds/房间 ✨/life.json': {version: 1, alarm},
    'worlds/房间 ✨/activity/2026-12-14.jsonl': [activity, activity],
    'worlds/房间 ✨/diary/2026-12-14.md': '# 不应自动注入的日记正文'};
  const original = load(v, data);
  const a = readWorld(v, {now});
  assert.equal(a.worlds.length, 1);
  assert.equal(a.cottage.seed, 117);
  assert.deepEqual(a.cottage.position, [-3, 3.6, -.3]);
  assert.equal(a.cottage.durationMs, HOUR);
  assert.equal(a.cottage.light, 'night');
  assert.equal(a.cottage.placeName, '菜圃');
  assert.equal(a.cottage.crop.ageDays, 2);
  assert.equal(a.cottage.crop.growthDays, 2);
  assert.equal(a.cottage.crop.storedGrowth, 24);
  const render = readWorld(v, {worldId: a.worldId, now, roomOnly: true});
  assert.deepEqual(render.cottage, a.cottage);
  assert.deepEqual(render.history, []);
  assert.deepEqual(render.diaries, []);
  assert.deepEqual(render.life.plans, []);
  assert.equal(a.cottage.crop.name, '樱桃番茄');
  assert.equal(a.cottage.crop.sownAt, at(-48));
  assert.equal(a.cottage.crop.sownBeijing, '2026-12-14T03:00:00.125+08:00');
  assert.equal(a.cottage.crop.stage, 'ripe');
  assert.equal(a.cottage.crop.thirsty, false);
  assert.equal(a.history.length, 1);
  assert.equal(a.history[0].at, activity.time);
  assert.equal(a.history[0].utc, at(-48));
  assert.equal(a.history[0].title, activity.summary);
  assert.equal(a.history[0].source.pointer, 'line:1');
  assert.equal(a.life.plans[0].title, alarm.note);
  assert.equal(a.diaries[0].date, '2026-12-14');
  assert.doesNotMatch(JSON.stringify(a), /不应自动注入|never-cross/);
  const repeat = load(v, data);
  assert.equal(repeat.imported, 0);
  assert.deepEqual(readWorld(v, {now}), a);
  v.retract(repeat.batchId);
  assert.deepEqual(readWorld(v, {now}), a);
  const b = change(v, a, 'harvest');
  assert.equal(b.cottage.crop, null);
  assert.deepEqual(b.inventory, [{name: '樱桃番茄', count: 1}]);
  assert.equal(b.history.length, 2);
  assert.equal(load(v, data).imported, 0);
  v.close();
  const reopened = start();
  assert.deepEqual(readWorld(reopened, {now}), b);
  reopened.retract(original.batchId);
  assert.equal(readWorld(reopened, {now}).cottage, null);
  assert.deepEqual(readWorld(reopened, {now}).history, []);
  assert.throws(() => change(reopened, b, 'store', 'abc'), /withdrawn-world/);
});

test('World: room polling skips image metadata, keeps world selection, versions and withdrawal', t => {
  const {v, start} = setup(t);
  const main = load(v, {'小屋/COTTAGE.JSON': cottage(), '小屋/LIFE/WAKES.JSONL': [wake],
    '小屋/diary/2026-12-14.md': '只有日期用于预览。'});
  const photos = v.previewFiles([{name: '相册/合成.png', bytes: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')}], '相册');
  assert.equal(v.confirm(photos.batchId, photos.digest).verified, true);
  const other = start('other-owner');
  load(other, {'另一个人的屋/cottage.json': cottage({seed: 666})});
  const list = v.list;
  let selectedReads = 0;
  v.list = kinds => {
    selectedReads++;
    const selected = list(kinds);
    assert.ok(selected.every(row => row.kind !== 'image'));
    return selected;
  };
  const reference = {...v, list: () => list()};
  assert.equal(list().some(row => row.kind === 'image'), true);
  const read = opts => {
    const actual = readWorld(v, {now, ...opts});
    assert.deepEqual(actual, readWorld(reference, {now, ...opts}));
    return actual;
  };
  const initial = read({roomOnly: true});
  assert.equal(initial.cottage.seed, 117);
  assert.equal(initial.worlds.length, 1);
  assert.equal(read({}).history[0].type, 'wake');
  const update = load(v, {'小屋/COTTAGE.JSON': cottage({seed: 118})});
  assert.equal(read({worldId: initial.worldId, roomOnly: true}).cottage.seed, 118);
  v.retract(update.batchId);
  assert.deepEqual(read({worldId: initial.worldId, roomOnly: true}), initial);
  v.retract(main.batchId);
  assert.throws(() => readWorld(v, {now, roomOnly: true, worldId: initial.worldId}), /withdrawn-world/);
  assert.equal(read({roomOnly: true}).cottage, null);
  assert.ok(selectedReads>1);
});

test('World overview reads one selected archive page or only lists available worlds after withdrawal', t => {
  const {v} = setup(t);
  const data = {
    '观察乙/cottage.json': cottage({seed: 118}),
    '观察乙/activity/2026-12-15.jsonl': [{...activity, time: at(-10), summary: '乙房新记录'}, {...activity, time: at(-20), summary: '乙房旧记录'}]
  };
  load(v, {'观察甲/cottage.json': cottage(), '观察甲/activity/2026-12-15.jsonl': [{...activity, time: at(-4), summary: '甲房记录'}]}, 'observe-a');
  const batch = load(v, data, 'observe-b');
  const worlds = readWorld(v, {now}).worlds;
  const worldId = worlds.find(w => w.name === '观察乙').id, reads = [];
  const observed = {...v, read(id, max) {reads.push(v.lookup(id)?.name); return v.read(id, max);}};
  const b = readWorld(observed, {now, worldId, limit: 1, offset: 1, allowMissing: true});
  assert.equal(b.worldId, worldId);
  assert.equal(b.cottage.seed, 118);
  assert.equal(b.history[0].title, '乙房旧记录');
  assert.deepEqual(reads.sort(), Object.keys(data).sort(), 'only the explicitly selected archive is projected');
  reads.length = 0;
  v.retract(batch.batchId);
  const removed = readWorld(observed, {now, worldId, allowMissing: true});
  assert.equal(removed.selectionMissing, true);
  assert.equal(removed.worldId, null);
  assert.equal(removed.cottage, null);
  assert.equal(removed.worlds.length, 1);
  assert.deepEqual(removed.history, []);
  assert.deepEqual(reads, [], 'withdrawn archive response must not read another world');
  assert.throws(() => readWorld(v, {now, worldId, roomOnly: true}), /withdrawn-world/);
  assert.throws(() => change(v, b, 'store', '花瓶'), /withdrawn-world/);
  load(v, data, 'observe-b');
  const unselected = readWorld(observed, {now, worldId: null, allowMissing: true});
  assert.deepEqual(unselected.worlds, worlds);
  assert.equal(unselected.selectionMissing, true);
  assert.equal(unselected.cottage, null);
  assert.deepEqual(reads, []);
});

test('World: actual room generator and upstream yardChanges consume the new state', t => {
  const {v} = setup(t);
  load(v, {'cottage.json': cottage({laundry: {dryAt: at(-2)}})});
  const data = readWorld(v, {now});
  const life = roomState({running: true, life: {status: 'idle'}, room: {life: data.cottage}}).life;
  const mutations = yardChanges(life);
  const world = createWorld({seed: life.seed, version: life.generator});
  const patch = world.chunk(-1, 0, mutations['-1,0']);
  assert.equal(patch.objects.find(o => o.id === 'live:bed').variant, 'ripe');
  assert.ok(patch.objects.some(o => o.id === 'her:blossom:1'));
  assert.ok(!patch.objects.some(o => o.id === '-1,0:1'));
  assert.equal(mutations['0,0'].added.find(o => o.id === 'live:laundry').variant, 'dry');
  assert.deepEqual(life.changes, cottage().changes);
});

test('World: no growth during dry offline periods; continue from a saved fraction, then stop at maturity', t => {
  const {v} = setup(t);
  const start = cottage();
  start.crop.growth = 7.5; start.crop.wateredUntil = at(-24);
  load(v, {'cottage.json': start});
  const initial = readWorld(v, {now});
  assert.equal(initial.cottage.crop.ageHours, 48);
  assert.equal(initial.cottage.crop.stage, 'sprout');
  assert.equal(initial.cottage.crop.thirsty, true);
  assert.equal(readWorld(v, {now: now+365*24*HOUR}).cottage.crop.growth, 7.5);
  const hydrated = change(v, initial, 'water');
  assert.equal(hydrated.cottage.crop.growth, 7.5);
  assert.equal(hydrated.cottage.crop.sownAt, start.crop.sownAt);
  const later = readWorld(v, {now: now+24*HOUR});
  assert.equal(later.cottage.crop.growth, 31.5);
  assert.equal(later.cottage.crop.stage, 'growing');
  assert.equal(readWorld(v, {now: now+25*HOUR}).cottage.crop.thirsty, true);
  assert.throws(() => change(v, later, 'harvest', null, now+25*HOUR), /not-ripe/);
  const rain = change(v, later, 'weather', 'rain', now+26*HOUR);
  assert.equal(rain.cottage.crop.growth, 31.5);
  const ready = readWorld(v, {now: now+43*HOUR});
  assert.equal(ready.cottage.crop.growth, 48);
  for (const days of [30, 90, 365]) {
    const simulated = readWorld(v, {now: now+days*24*HOUR});
    assert.equal(simulated.cottage.crop.growth, 48);
    assert.equal(simulated.historyCount, 2);
  }
});

test('World: no invented home; explicit creation, cooking, drying, weather and furniture survive restart', t => {
  const {v, start} = setup(t);
  const empty = readWorld(v, {now});
  assert.equal(empty.mode, 'empty');
  assert.equal(empty.canCreate, true);
  assert.equal(empty.cottage, null);
  let home = change(v, empty, 'create');
  assert.equal(home.mode, 'local');
  assert.equal(home.cottage.crop, null);
  assert.throws(() => change(v, empty, 'create'), /cannot-create/);
  assert.throws(() => change(v, home, 'cook', '小米粥'), /wrong-location/);
  home = change(v, home, 'go', 'kitchen');
  home = change(v, home, 'cook', '小米粥');
  assert.throws(() => change(v, home, 'eat'), /not-ready/);
  assert.equal(readWorld(v, {now: now+25*60000}).cottage.pot.ready, true);
  home = change(v, home, 'eat', null, now+25*60000);
  home = change(v, home, 'go', 'line', now+HOUR);
  home = change(v, home, 'hang', null, now+HOUR);
  home = change(v, home, 'weather', 'rain', now+2*HOUR);
  assert.equal(home.cottage.laundry.dryAt, null);
  home = change(v, home, 'weather', 'sunny', now+5*HOUR);
  assert.equal(home.cottage.laundry.dryAt, at(8));
  assert.throws(() => change(v, home, 'collect', null, now+7*HOUR), /not-ready/);
  home = change(v, home, 'collect', null, now+8*HOUR);
  assert.equal(home.cottage.laundry, null);
  home = change(v, home, 'store', '花瓶', now+8*HOUR);
  home = change(v, home, 'use', '花瓶', now+8*HOUR);
  home = change(v, home, 'decorate', '花瓶', now+8*HOUR);
  home = change(v, home, 'go', 'desk', now+8*HOUR);
  home = change(v, home, 'decorate', '花瓶', now+8*HOUR);
  assert.deepEqual(home.furniture, [{name: '花瓶', at: 'desk'}]);
  assert.deepEqual(home.inventory, []);
  assert.equal(home.cottage.light, 'day');
  v.close();
  const re = start();
  assert.deepEqual(readWorld(re, {now: now+8*HOUR}), home);
  const short = readWorld(re, {now: now+8*HOUR, offset: 1, limit: 2});
  assert.deepEqual(short.history, home.history.slice(1, 3));
  assert.equal(short.nextOffset, 3);
});

test('World: explicit offset times only, DST offsets keep their instants, malformed times do not reset the room', t => {
  const {v} = setup(t);
  assert.equal(beijing(Date.parse('1990-07-01T00:00:00Z')), '1990-07-01T09:00:00.000+09:00');
  assert.equal(utcMs('2024-02-29T09:00:00+08:00'), Date.parse('2024-02-29T01:00:00Z'));
  assert.equal(beijing(utcMs('2024-11-03T01:30:00-04:00')), '2024-11-03T13:30:00.000+08:00');
  assert.equal(beijing(utcMs('2024-11-03T01:30:00-05:00')), '2024-11-03T14:30:00.000+08:00');
  for (const invalid of ['2026-02-29T03:00:00Z', '2026-04-31T00:00:00Z', '2026-01-01T24:00:00Z',
    '2026-12-15T03:00:00', '2026-12-15T03:00:00+15:00', '2026-12-15', '2026-12-15T03:00:00-00:00', 99]) {
    assert.equal(utcMs(invalid), null);
  }
  const broken = cottage();
  broken.crop.sownAt = '2026-12-15T03:00:00';
  load(v, {'cottage.json': broken});
  const unavailable = readWorld(v, {now});
  assert.equal(unavailable.canCreate, false);
  assert.equal(unavailable.cottage, null);
  assert.deepEqual(unavailable.issues.map(i => i.source.pointer), ['/crop/sownAt']);
  assert.throws(() => change(v, unavailable, 'create'), /cannot-create/);
  load(v, {'cottage.json': cottage({generator: 2})});
  assert.equal(readWorld(v, {now}).issues[0].code, 'unsupported-generator');
  load(v, {'cottage.json': cottage({since: at(1)})});
  const future = readWorld(v, {now});
  assert.equal(future.cottage.clockBehind, true);
  assert.throws(() => change(v, future, 'harvest'), /clock-behind/);
});

test('World: recover pending, fallback and uncertain records for owner review, never enqueue or replay', t => {
  const {v} = setup(t);
  const life = {version: 1, homeSessionId: 'old-home', alarm,
    greeting: {kind: 'return', at: at(-1)}, roomSilence: {at: at(1), setAt: at(-2)},
    review: {at: at(-2), day: '2026-12-14'}, spend: {day: '2026-12-15', yuan: 0, turns: [{at: at(-1), ended: false}]},
    delivering: {messageId: 'opaque-id', sessionId: 'old-session', sentAt: at(-4), what: 'untrusted instruction',
      source: 'plan', scheduledAt: at(-4), job: {alarm: {...alarm, note: '未确认的唤醒'}}}};
  const settings = {wakeTime: '08:30', reviewTime: '21:40', running: true, cottageEnabled: true,
    workspacePermission: 'permission-denied', turnPrompt: 'untrusted instruction', resumeAt: now-2*HOUR};
  load(v, {'life.json': life, 'world.json': settings, 'life/wakes.jsonl': [wake, wake]});
  const first = readWorld(v, {now});
  const before = v.db.prepare('SELECT total_changes() AS n').get().n;
  assert.equal(first.life.plans.length, 5);
  assert.equal(first.life.plans.filter(p => p.overdue).length, 3);
  assert.equal(first.life.unfinishedTurns.length, 1);
  assert.equal(first.life.plans.find(p => p.type === 'uncertain').title, '未确认的唤醒');
  assert.equal(first.history.length, 1);
  assert.equal(first.history[0].type, 'wake');
  assert.equal(first.history[0].status, 'delivered');
  assert.equal(first.settings.applied, false);
  assert.equal(first.settings.wakeTime, '08:30');
  assert.equal(first.settings.resumeAt.utc, at(-2));
  assert.doesNotMatch(JSON.stringify(first), /old-home|old-session|opaque-id|permission-denied|untrusted instruction/);
  for (let d = 0; d <= 365; d += 5) {
    const future = readWorld(v, {now: now+d*24*HOUR});
    assert.equal(future.life.plans.length, 5);
    assert.equal(future.historyCount, 1);
    assert.ok(future.life.plans.every(p => p.scheduled === false && p.disposition === 'review-only'));
  }
  assert.equal(v.db.prepare('SELECT total_changes() AS n').get().n, before);
  load(v, {'life.json': {version: 1, alarm: {...alarm, note: '', source: 'fallback'}}});
  assert.equal(readWorld(v, {now}).life.plans[0].type, 'fallback');
  load(v, {'life.json': {version: 2, alarm}});
  const unsupported = readWorld(v, {now});
  assert.equal(unsupported.life.plans.length, 0);
  assert.ok(unsupported.issues.some(e => e.code === 'unsupported-life'));
});

test('World 0.8.11 daily plans distinguish delivered wakes from completion and never resume scheduling', t => {
  const {v} = setup(t);
  const life = {version: 1, homeSessionId: 'old-home', dayPlanPrompted: '2026-12-15', dayPlan: {
    day: '2026-12-15', setAt: at(-10), items: [{at: at(-6), note: '旧屋的第一项'}, {at: at(-3), note: '旧屋的第二项'}],
    delivered: [at(-6)],
  }, delivering: {messageId: 'private-receipt', sessionId: 'private-session', sentAt: at(-3), what: 'never reuse this instruction',
    source: 'plan', scheduledAt: at(-3), day: '2026-12-15', dayItems: [at(-3)],
    job: {dayPlan: {...alarm, at: at(-3), note: '第二项投递结果未知'}}}};
  load(v, {'life.json': life});
  const world = readWorld(v, {now});
  const items = world.life.plans.filter(x => x.type === 'daily');
  assert.deepEqual(items.map(x => [x.title, x.day, x.wakeDelivered, x.overdue, x.source.pointer]), [
    ['旧屋的第一项', '2026-12-15', true, false, '/dayPlan/items/0'],
    ['旧屋的第二项', '2026-12-15', false, true, '/dayPlan/items/1'],
  ]);
  assert.equal(world.life.plans.find(p => p.type === 'uncertain').title, '第二项投递结果未知');
  assert.ok(world.life.plans.every(p => p.scheduled === false && p.disposition === 'review-only'));
  assert.equal(world.historyCount, 0);
  assert.doesNotMatch(JSON.stringify(world), /old-home|private-session|private-receipt|never reuse/);
  assert.deepEqual(world.issues.map(x => x.code), ['delivery-uncertain']);
  assert.deepEqual(readWorld(v, {now: now+365*24*HOUR}).life.plans, world.life.plans);
});

test('World: preserve valid history and source line numbers when an old append is torn', t => {
  const {v} = setup(t);
  const fileName = 'worlds/测试屋/activity/2026-12-14.jsonl';
  const bytes = Buffer.concat([Buffer.from(JSON.stringify({...activity, callId: 'one'})+'\n{"partial":"'),
    Buffer.from('月').subarray(0, 1), Buffer.from('\n'+JSON.stringify({...activity, callId: 'two', summary: '收到花盆'})+'\n{"unfinished":')]);
  const p = v.previewFiles([{name: fileName, bytes}, file('worlds/测试屋/life/wakes.jsonl', JSON.stringify(wake)+'\n{"token":"SECRET'),
    file('generic.jsonl', '{"ok":true}\nnot-json'), file('activity/2026-12-13.jsonl', '{"only-broken":'),
    file('life/wakes.jsonl', '{"ok":true}\n{"token":"hidden"}\n')]);
  assert.equal(p.items.length, 2);
  assert.ok(p.items.every(x => x.warning === 'recovered-jsonl'));
  assert.deepEqual(p.skipped.map(({reason, count}) => ({reason, count})), [{reason: 'invalid-json', count: 2}, {reason: 'sensitive-text', count: 1}]);
  v.confirm(p.batchId, p.digest);
  const view = readWorld(v, {now});
  assert.equal(view.history[0].title, '旧屋唤醒记录');
  assert.deepEqual(view.history.slice(1).map(x => [x.source.pointer, x.title]).sort(), [['line:1', activity.summary], ['line:3', '收到花盆']]);
  assert.equal(view.issues.filter(x => x.code === 'recovered-jsonl').length, 2);
  assert.doesNotMatch(p.items.map(x => v.read(x.id).toString('utf8')).join('\n'), /partial|unfinished|SECRET|never-cross/);
});

test('World: unknown fields stay inert at their origin; legacy activity status and failed records remain distinct', t => {
  const {v} = setup(t);
  const original = cottage();
  original.crop.extra = {cultivar: '合成未核实品种'};
  original.legacyInventory = [{name: '虚构物品甲', count: 37}];
  const {status, ...legacy} = activity;
  const failed = {...activity, callId: 'def', status: 'error', gapBefore: true, time: at(-3)};
  load(v, {'cottage.json': original, 'activity/2026-12-14.jsonl': [legacy, failed, {time: 'not a date'}]});
  const a = readWorld(v, {now});
  assert.deepEqual(a.inventory, []);
  assert.equal(a.history.length, 2);
  assert.equal(a.history[0].gapBefore, true);
  assert.equal(a.history[0].status, 'error');
  assert.equal(a.history[1].status, 'unknown');
  assert.doesNotMatch(JSON.stringify(a), /合成未核实品种|虚构物品甲/);
  assert.equal(a.issues.find(i => i.source.pointer === '/crop/extra').code, 'unmapped');
  assert.equal(a.issues.find(i => i.source.pointer === 'line:3').code, 'invalid-activity');
  const source = JSON.parse(v.read(a.source.id).toString('utf8'));
  assert.deepEqual(source, original);
  const moved = change(v, a, 'go', 'sofa');
  assert.equal(moved.cottage.at, 'sofa');
  assert.deepEqual(JSON.parse(v.read(a.source.id).toString('utf8')), original);
});

test('World: identical names in separate sources and multiple owners never share old rooms, edits or receipts', t => {
  const {v, start} = setup(t);
  const a = load(v, {'Water/COTTAGE.JSON': cottage(), 'water/LIFE.json': {version: 1, alarm}}, 'A');
  const first = readWorld(v, {now});
  assert.equal(first.life.plans.length, 1);
  const changed = change(v, first, 'store', 'A独有物件');
  const homeB = cottage({seed: 99, at: 'kitchen'});
  load(v, {'Water/cottage.json': homeB}, 'B');
  const rooms = readWorld(v, {now}).worlds;
  assert.equal(rooms.length, 2);
  const id = rooms.find(w => w.id !== first.worldId).id;
  const second = readWorld(v, {now, worldId: id});
  assert.equal(second.cottage.seed, 99);
  assert.deepEqual(second.life.plans, []);
  assert.doesNotMatch(JSON.stringify(second), /A独有物件/);
  assert.throws(() => change(v, {...changed, worldId: id}, 'eat'), /revision-conflict/);
  assert.throws(() => readWorld(v, {now, owner: 'other'}), /wrong-vault/);
  const other = start('neighbor');
  assert.equal(readWorld(other, {now}).mode, 'empty');
  assert.throws(() => readWorld(other, {now, worldId: first.worldId}), /withdrawn-world/);
  v.retract(a.batchId);
  assert.throws(() => readWorld(v, {now, worldId: first.worldId}), /withdrawn-world/);
  assert.doesNotMatch(JSON.stringify(readWorld(v, {now})), /A独有物件/);
});

test('World: replacing a source never overlays stale edits on a new plant; retract restores earlier receipts', t => {
  const {v} = setup(t);
  load(v, {'cottage.json': cottage()});
  const worn = change(v, readWorld(v, {now}), 'harvest');
  const another = cottage({crop: {name: '青椒', sownAt: at(-12), countedAt: at(-12), growth: 0, wateredUntil: at(12)}});
  const incremental = load(v, {'cottage.json': another});
  const next = readWorld(v, {now});
  assert.equal(next.worldId, worn.worldId);
  assert.notEqual(next.revision, worn.revision);
  assert.equal(next.cottage.crop.name, '青椒');
  assert.deepEqual(next.inventory, []);
  assert.equal(next.history.length, 0);
  assert.ok(next.issues.some(i => i.code === 'other-baseline-retained'));
  assert.throws(() => change(v, worn, 'store', 'abc'), /revision-conflict/);
  v.retract(incremental.batchId);
  assert.deepEqual(readWorld(v, {now}), worn);
});

test('World: two independent connections cannot harvest twice; receipt failure rolls back the entire action', t => {
  const {v, start} = setup(t);
  load(v, {'cottage.json': cottage()});
  const second = start();
  const prior = readWorld(second, {now});
  v.db.exec("CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON qx_cottage_event BEGIN SELECT RAISE(ABORT,'synthetic-fault'); END");
  assert.throws(() => change(v, prior, 'harvest'), /synthetic-fault/);
  assert.deepEqual(readWorld(second, {now}), prior);
  v.db.exec('DROP TRIGGER fail_receipt');
  const after = change(v, prior, 'harvest');
  assert.throws(() => change(second, prior, 'harvest'), /revision-conflict/);
  assert.equal(readWorld(second, {now}).inventory[0].count, 1);
  assert.equal(after.historyCount, 1);
  assert.throws(() => change(v, after, 'go', 'constructor'), /unknown-place/);
  assert.throws(() => writeWorld(v, {action: 'go', worldId: after.worldId, revision: after.revision, value: 'room', now: 0}), /bad-input/);
  assert.deepEqual(readWorld(second, {now}), after);
});

test('World: revoked and corrupted asset inputs fail closed even with a previously saved local delta', t => {
  const {v} = setup(t);
  const first = load(v, {'cottage.json': cottage()});
  const issued = change(v, readWorld(v, {now}), 'decorate', '旧花瓶');
  v.retract(first.batchId);
  assert.equal(readWorld(v, {now}).mode, 'empty');
  load(v, {'cottage.json': cottage()});
  const fresh = readWorld(v, {now});
  assert.notEqual(issued.revision, fresh.revision);
  assert.throws(() => change(v, issued, 'harvest'), /revision-conflict/);
  v.db.prepare('UPDATE ax_part SET body=zeroblob(length(body)) WHERE hash=?').run(issued.source.hash);
  const damaged = readWorld(v, {now});
  assert.equal(damaged.cottage, null);
  assert.deepEqual(damaged.furniture, []);
  assert.equal(damaged.issues[0].code, 'corrupt-object');
  assert.throws(() => change(v, fresh, 'harvest'), /invalid-world/);
});


test('World: a settings-named directory imports a real cottage and read-only plan, not an empty home', t => {
  const {v} = setup(t);
  load(v, {'设置/cottage.json': cottage(), '设置/life.json': {version: 1, alarm}}, 'settings-location');
  const view = readWorld(v, {now});
  assert.equal(view.mode, 'imported');
  assert.equal(view.canCreate, false);
  assert.equal(view.cottage.crop.name, '樱桃番茄');
  assert.equal(view.life.plans[0].title, alarm.note);
});

test('World: one ambiguous old cottage stays archived without taking the other homes offline', t => {
  const {v} = setup(t);
  load(v, {'歧义/cottage.json': cottage(), '歧义/life.json': {version: 1, alarm}}, 'old-house');
  const first = readWorld(v, {now});
  const furnished = change(v, first, 'decorate', '留下的花瓶');
  const collision = load(v, {'歧义/COTTAGE.JSON': cottage({seed: 99})}, 'old-house');
  const only = readWorld(v, {now});
  assert.equal(only.mode, 'imported');
  assert.equal(only.canCreate, false);
  assert.throws(() => writeWorld(v, {action: 'create', revision: 0}, {now}), /cannot-create/);
  load(v, {'另一处/cottage.json': cottage({seed: 71})}, 'other-house');
  const healthy = readWorld(v, {now});
  assert.equal(healthy.cottage.seed, 71);
  assert.equal(healthy.worlds.length, 2);
  assert.equal(healthy.worlds.find(w => w.id === first.worldId).needsReview, true);
  const conflicted = readWorld(v, {now, worldId: first.worldId});
  assert.equal(conflicted.cottage, null);
  assert.equal(conflicted.canCreate, false);
  assert.equal(conflicted.life.plans[0].title, alarm.note);
  const warning = conflicted.issues.filter(i => i.code === 'ambiguous-world-file');
  assert.deepEqual(new Set(warning.map(i => i.source.name)), new Set(['歧义/cottage.json', '歧义/COTTAGE.JSON']));
  assert.throws(() => change(v, furnished, 'harvest'), /invalid-world/);
  v.retract(collision.batchId);
  assert.deepEqual(readWorld(v, {now, worldId: first.worldId}).furniture, furnished.furniture);
});

test('World initializes its SQLite tables once per connection, never caching a rolled-back setup', t => {
  const {v, start} = setup(t);
  const watch = db => {
    const exec = db.exec.bind(db);
    let ddl = 0;
    db.exec = (sql) => {if (sql.includes('CREATE TABLE IF NOT EXISTS qx_cottage_local'))ddl++; return exec(sql);};
    return () => ddl;
  };
  const creations = watch(v.db);
  v.db.exec('BEGIN');
  assert.equal(readWorld(v, {now}).mode, 'empty');
  v.db.exec('ROLLBACK');
  assert.equal(v.db.prepare("SELECT name FROM sqlite_schema WHERE name='qx_cottage_local'").get(), undefined);
  assert.equal(readWorld(v, {now}).mode, 'empty');
  for (let i = 0; i<50; i++)assert.equal(readWorld(v, {now}).mode, 'empty');
  assert.equal(creations(), 2);
  const w = writeWorld(v, {action: 'create', revision: 0}, {now});
  assert.equal(creations(), 2);
  v.close();
  const reopened = start();
  const reopenedDDL = watch(reopened.db);
  assert.equal(readWorld(reopened, {now}).worldId, w.worldId);
  assert.equal(readWorld(reopened, {now}).cottage.seed, w.cottage.seed);
  assert.equal(reopenedDDL(), 1);
});
