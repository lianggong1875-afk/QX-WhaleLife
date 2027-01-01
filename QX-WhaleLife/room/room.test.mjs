import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {PLACES, route} from './src/upstream/places.js';
import {places} from '../assets/world-schema.mjs';
const get = p => readFileSync(new URL(p, import.meta.url));
test('room production route is a small closed same-origin allowlist', () => {
  assert.deepEqual(JSON.parse(get('manifest.json')), {"room.html": "text/html; charset=utf-8", "room.css": "text/css; charset=utf-8", "room.bundle.js": "text/javascript; charset=utf-8"});
  const page = get('room.html').toString();
  assert.match(page, /src="\.\/room\.bundle\.js"/);
  assert.match(page, /href="\.\/room\.css"/);
  assert.doesNotMatch(page, /<script(?![^>]*src=)|https?:|onload\s*=|<!ENTITY/);
  assert.match(get('src/room.mjs').toString(), /new URL\('\.\.\/room-snapshot',\s*location\.href\)/);
  const source = get('src/room.mjs').toString();
  const sprite = get('src/qx-sprite.mjs').toString();
  assert.match(sprite, /load\('cottage-persona\.png',1,1/u);
  assert.match(sprite, /load\('cottage-walk\.png',2,2/u);
  assert.match(source, /routine\.live\(shownSpot\s*\|\|\s*cottage\.at,\s*false\)/u);
  assert.doesNotMatch(source, /\.webm'|https?:|console\/snapshot|Math\.random|routine\.go\('idle'/u);
  assert.match(page, /id="avatar-wander" type="checkbox"/);
  assert.match(page, /id="places-menu"/);
  assert.doesNotMatch(page, /<details/u);
});
test('checked-in runtime matches the pinned generated bundle and MIT notices', () => {
  const bundle = get('room.bundle.js');
  const lock = JSON.parse(get('bundle-integrity.json'));
  assert.equal(lock.pin, '10ebf255394738bef485a566316c5a200e0de329');
  assert.equal(bundle.length, lock.bundleBytes);
  assert.equal(createHash('sha256').update(bundle).digest('hex'), lock.sha256);
  assert.match(get('LICENSE-WORLD-ROOM.txt').toString(), /Copyright \(c\) 2026 ckz/);
  assert.match(get('LICENSE-THREE.txt').toString(), /three\.js Authors|three\.js contributors/i);
});
test('renderer uses the original 15 cottage locations and a connected waypoint map', () => {
  const ids = Object.keys(places);
  assert.equal(ids.length, 15);
  assert.deepEqual(Object.fromEntries(Object.entries(PLACES).map(([id, p]) => [id, p.name])), places);
  for (const from of ids)for (const to of ids) {
    const points = route(from, to);
    assert.deepEqual(points[0], PLACES[from].at);
    assert.deepEqual(points.at(-1), PLACES[to].at);
    assert.ok(points.every(p => p.length === 3 && p.every(Number.isFinite)));
  }
});
