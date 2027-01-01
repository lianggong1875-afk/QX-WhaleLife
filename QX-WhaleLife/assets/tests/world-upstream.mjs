// Optional replay against either pinned public DSH World source. Never accepts a personal profile.
import {appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {readWorld, writeWorld} from '../world-import.mjs';
import {openAssetVault} from '../vault.mjs';

if (!process.argv[2])throw Error('node assets/tests/world-upstream.mjs <pinned DSH World v0.8.10 or v0.8.11 source root>');
const root = resolve(process.argv[2]);
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const photoHash = {
  '0.8.10': 'd88fd98e534c752ea324698bdff0b2bdf6a9686c35389b0ede5e9960f3beb7ee',
  '0.8.11': '144211ba8b6b0e9ea169b5ae55b6ebd5da06734694086bb13602ad914da22740',
}[version];
assert.ok(photoHash, 'expected a pinned 0.8.10 or 0.8.11 source');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const checksums = {
  'src/elsewhere.ts': 'd15616898a471a3006abd0fdb700c8765a4b371964dec36ba0fba4ae30acdb87',
  'src/cottage/life.ts': '8887d2d51fa4aee7eee184ac45f54d5e10bca47548c0937c88fefed9653a1b6d',
  'packages/dsh-world-room/js/world.js': 'be0b0926c4cc0bbcdc4f9e6b99d8b7010c0b6b167f6a9cad88e24e7818311ccc',
  'packages/dsh-world-room/js/places.js': 'd58a0a80a9c08eff14be851da9ef6eccd086245cd95c048b4a79f7e590a8f437',
  'src/life/photos.ts': photoHash,
};
for (const [path, expected] of Object.entries(checksums)) {
  assert.equal(hash(readFileSync(join(root, path))), expected, path);
}
const api = await import(pathToFileURL(join(root, 'src/cottage/life.ts')).href);
const layout = await import(pathToFileURL(join(root, 'packages/dsh-world-room/js/places.js')).href);
const now = Date.parse('2026-12-12T16:00:00Z');
const HOUR = 3600_000;
const first = api.newCottage(771, layout, now);
const data = Buffer.from(JSON.stringify(first));
const db = new DatabaseSync(':memory:');
const vault = {owner: 'test', db, read: () => data, list: () => [{id: 'synthetic', sourceId: 'test', name: 'cottage.json',
  kind: 'json', hash: createHash('sha256').update(data).digest('hex'), size: data.length}]};
let expected = first, actual = readWorld(vault, {now}), checked = 0;
const actions = {sow: '种菜', water: '浇水', harvest: '收菜', cook: '做饭', eat: '吃饭', hang: '晾衣服', collect: '收衣服'};
function check(t, action, value) {
  const stamp = now+t*HOUR;
  if (action) {
    if (action === 'go')expected = api.goTo(expected, layout, value, stamp).state;
    else if (action === 'weather')expected = api.changeWeather(expected, value, stamp);
    else expected = api.act(expected, layout, actions[action], value ?? '', stamp).state;
    const {revision, worldId} = actual;
    actual = writeWorld(vault, {revision, worldId, action, value}, {now: stamp});
  } else actual = readWorld(vault, {now: stamp});
  const upstream = api.cottageView(expected, stamp);
  const ours = actual.cottage;
  const strip = (reference, input) => reference === null || typeof reference !== 'object' || Array.isArray(reference) ? input :
    Object.fromEntries(Object.keys(reference).map(k => [k, strip(reference[k], input[k])]));
  assert.deepEqual(strip(upstream, ours), upstream, 'DSH view at '+t+'h');
  if (expected.crop) {
    const crop = api.cropNow(expected.crop, stamp, expected.weather?.kind === 'rain');
    assert.equal(ours.crop.growth, crop.growth);
    assert.equal(ours.crop.sownAt, crop.sownAt);
    assert.equal(ours.crop.wateredUntil, crop.wateredUntil);
  }
  assert.deepEqual(ours.position, layout.PLACES[expected.at].at);
  assert.equal(ours.placeName, layout.PLACES[expected.at].name);
  checked++;
}
try {
  check(0);
  for (const place of Object.keys(layout.PLACES))if (place !== expected.at)check(0, 'go', place);
  check(0, 'go', 'garden');
  check(0, 'sow', '番茄');
  check(7.99); check(8); check(24); check(24.01); check(28);
  check(28, 'water');
  check(29, 'go', 'line'); check(29, 'hang'); check(30, 'weather', 'rain'); check(32);
  check(36, 'weather', 'cloudy'); check(38); check(39); check(39, 'collect');
  check(40, 'go', 'kitchen'); check(40, 'cook', '粥'); check(40.4); check(40.5); check(40.6, 'eat');
  check(42, 'go', 'garden'); check(51.999); check(52); check(52, 'harvest');
  check(53, 'sow', '草莓'); check(55, 'weather', 'rain'); check(96); check(104); check(365*24);
  console.log('World v'+version+' / Room 0.1.0: '+checked+' matching states, '+Object.keys(layout.PLACES).length+' locations, synthetic source only.');
} finally {db.close();}

const {createPhotoStore} = await import(pathToFileURL(join(root, 'src/life/photos.ts')).href);
const work = mkdtempSync(join(realpathSync(tmpdir()), 'qx-world-upstream-'));
const source = join(work, '合成旧家 # 01'), target = join(work, '合成目标');
let active;
try {
  mkdirSync(source);
  const observed = Date.now(), sown = observed-48*HOUR;
  const start = api.goTo(api.newCottage(771, layout, sown), layout, 'garden', sown).state;
  const planted = api.act(start, layout, '种菜', '番茄', sown).state;
  const watered = api.act(planted, layout, '浇水', '', observed-10*HOUR).state;
  const cottage = join(source, 'cottage.json');
  writeFileSync(cottage, JSON.stringify(watered));
  const activityFile = join(source, 'activity', watered.crop.sownAt.slice(0, 10)+'.jsonl');
  mkdirSync(join(source, 'activity'));
  const record = (at, summary) => ({time: new Date(at).toISOString(), tool: 'cottage', summary, outside: false, status: 'ok', sessionId: 'hidden-source-session'});
  appendFileSync(activityFile, JSON.stringify(record(sown, '播种'))+'\n{"token":"DO_NOT_COPY\n'+JSON.stringify(record(observed-10*HOUR, '浇水'))+'\n');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const store = createPhotoStore(source, () => new Date(observed));
  let photo;
  try {photo = store.keep({ref: {attachmentId: 'synthetic-photo', mediaType: 'image/png', bytes: png.length, width: 1, height: 1}, data: png}, '番茄原图', ['合成']);}
  finally {store.close();}
  const photoFile = join(source, 'photos', 'album.sqlite');
  const original = [cottage, activityFile, photoFile].map(f => [f, hash(readFileSync(f))]);
  const cli = fileURLToPath(new URL('../import-cli.mjs', import.meta.url));
  const run = (op, ...params) => {
    const result = spawnSync(process.execPath, [cli, op, '--target', target, ...params], {encoding: 'utf8', timeout: 10000, windowsHide: true});
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const migrate = () => {
    const plan = run('preview', '--source', source);
    assert.equal(plan.summary.count, 4);
    assert.equal(plan.summary.skipped, 0);
    assert.equal(plan.items.find(x => x.name.endsWith('jsonl')).warning, 'recovered-jsonl');
    assert.ok(plan.items.some(x => x.name.endsWith(photo.id+'.png') && x.hash === hash(png)));
    return run('confirm', '--batch', plan.batchId, '--digest', plan.digest, '--all');
  };
  const first = migrate();
  assert.equal(first.imported, 4);
  active = openAssetVault(target);
  const initial = readWorld(active);
  assert.equal(initial.cottage.crop.sownAt, watered.crop.sownAt);
  assert.ok(initial.cottage.crop.ageHours >= 48);
  assert.equal(initial.cottage.crop.stage, 'growing');
  const retained = initial.cottage.crop.storedGrowth;
  assert.equal(retained, 24);
  assert.deepEqual(initial.history.map(r => [r.title, r.source.pointer]), [['浇水', 'line:3'], ['播种', 'line:1']]);
  assert.doesNotMatch(active.list().filter(x => x.kind === 'jsonl').map(x => active.read(x.id).toString('utf8')).join(), /DO_NOT_COPY|hidden-source-session/);
  await sleep(1200);
  const after = readWorld(active);
  const added = after.cottage.crop.growth-initial.cottage.crop.growth;
  assert.ok(added>0.00025 && added<0.01, 'did not continue at ordinary real clock speed');
  assert.equal(after.cottage.crop.storedGrowth, retained);
  assert.equal(after.revision, initial.revision);
  active.close(); active = null;
  const repeat = migrate();
  assert.equal(repeat.imported, 0);
  assert.equal(run('audit').count, 4);
  run('retract', '--batch', repeat.batchId, '--yes');
  active = openAssetVault(target);
  const restored = readWorld(active);
  assert.equal(restored.revision, initial.revision);
  assert.equal(restored.worlds.length, 1);
  assert.equal(restored.cottage.crop.sownAt, watered.crop.sownAt);
  assert.deepEqual(active.read(active.list().find(x => x.name.endsWith(photo.id+'.png')).id), png);
  active.close(); active = null;
  run('retract', '--batch', first.batchId, '--yes');
  assert.equal(run('audit').count, 0);
  for (const [path, digest] of original)assert.equal(hash(readFileSync(path)), digest);
  console.log(JSON.stringify({version, sourceUnchanged: original.length, files: first.imported, repeated: repeat.imported,
    originallySown: watered.crop.sownAt, plantAgeHours: initial.cottage.crop.ageHours,
    growthBeforeHours: initial.cottage.crop.growth, growthLaterHours: after.cottage.crop.growth,
    elapsedRealMs: after.now-initial.now, recoveredActivityRows: initial.history.length, archiveAfterRetract: 0}));
} finally {
  active?.close();
  rmSync(work, {recursive: true, force: true});
}
