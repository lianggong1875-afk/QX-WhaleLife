import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {crc32, deflateSync} from 'node:zlib';
import {acceptFile, safeName} from '../asset-format.mjs';
import {openAssetVault} from '../vault.mjs';
import {openGallery} from '../gallery.mjs';

const sha = b => createHash('sha256').update(b).digest('hex');
const json = v => Buffer.from(JSON.stringify(v));
function png(i = 0) {
  const num = v => {const b = Buffer.alloc(4); b.writeUInt32BE(v); return b;};
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    return Buffer.concat([num(data.length), body, num(crc32(body))]);
  };
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.from('00000001000000010802000000', 'hex')),
    chunk('IDAT', deflateSync(Buffer.from([0, i, 200, 160]))), chunk('IEND', Buffer.alloc(0))]);
}

test('review: personal notes in ordinary folders are not excluded as config or build files', () => {
  assert.equal(safeName('日记/target.md'), '日记/target.md');
  assert.equal(safeName('日记/backup-2025.md'), '日记/backup-2025.md');
  const note = acceptFile({name: '设置.md', bytes: Buffer.from('# 今天的小记\n慢慢来。')});
  assert.equal(note.kind, 'markdown');
  const cottage = acceptFile({name: '设置/cottage.json', bytes: json({version: 1, wakeHour: 8, crop: {name: '番茄'}})});
  assert.equal(cottage.kind, 'json');
  assert.equal(JSON.parse(cottage.bytes).wakeHour, 8);
  assert.throws(() => safeName('cache/a.md'), /excluded-path/);
});

test('review: Unicode aliases in one folder remain two files; confirm replay is idempotent either way', t => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-review-'));
  const v = openAssetVault(dir);
  t.after(() => {if (v.db.isOpen)v.close(); rmSync(dir, {recursive: true, force: true});});
  const p = v.previewFiles([
    {name: 'Å.md', bytes: Buffer.from('one')},
    {name: 'A\u030A.md', bytes: Buffer.from('two')},
  ], 'src-alias');
  assert.equal(p.summary.count, 2, JSON.stringify(p.skipped));
  const first = v.confirm(p.batchId, p.digest);
  const replay = v.confirm(p.batchId, p.digest, p.items.map(i => i.id));
  assert.deepEqual(replay, first);
  assert.throws(() => v.confirm(p.batchId, p.digest, [p.items[0].id]), /selection-changed/);

  const q = v.previewFiles([{name: 'one.md', bytes: Buffer.from('1')}, {name: 'two.md', bytes: Buffer.from('2')}], 'src-part');
  const subset = v.confirm(q.batchId, q.digest, [q.items[0].id]);
  assert.equal(subset.count, 1);
  assert.throws(() => v.confirm(q.batchId, q.digest), /selection-changed/);
});

test('review: gallery trims category filters and refreshes a historical photo title after editing its description', t => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-review-gallery-'));
  const v = openAssetVault(dir);
  t.after(() => {if (v.db.isOpen)v.close(); rmSync(dir, {recursive: true, force: true});});
  const bytes = png(3);
  const side = json({schema: 'qx-art/1', sha256: sha(bytes), title: '花圃一角', description: '一行', category: '花圃'});
  const p = v.previewFiles([
    {name: '图.png', bytes},
    {name: '图.png.qx-art.json', bytes: side},
  ], 'src-gallery');
  v.confirm(p.batchId, p.digest, p.items.map(i => i.id));

  const photo = png(8);
  const index = json({version: 1, photos: [{
    id: 'photo-a', file: 'photo-a.png', attachment: {bytes: photo.length, width: 1, height: 1, mediaType: 'image/png'},
    description: '向晚的草地', tags: ['植物'], savedAt: '2026-07-31T17:30:00Z',
  }]});
  const q = v.previewFiles([
    {name: 'photos/photo-a.png', bytes: photo},
    {name: 'photos/index.json', bytes: index},
  ], 'src-album');
  v.confirm(q.batchId, q.digest, q.items.map(i => i.id));
  const g = openGallery({vault: v});
  assert.equal(g.list({category: ' 花圃 '}).total, 1);
  assert.equal(g.list({category: '花圃'}).total, 1);
  const old = g.list({search: '向晚'}).items[0];
  assert.ok(old);
  const saved = g.save({id: old.id, version: old.version, patch: {description: '新的第一行\n第二行'}});
  assert.equal(saved.title, '新的第一行');
});

function legacyImplicit(v, files, sourceId) {
  const p = v.previewFiles(files, sourceId), first = v.confirm(p.batchId, p.digest);
  const ids = p.items.map(item => sha(JSON.stringify([v.owner, sourceId, item.name.normalize('NFC').toLowerCase()])));
  const rewrite = v.db.prepare('UPDATE ax_entry SET id=? WHERE owner=? AND batchId=? AND id=?');
  for (let i = 0; i<ids.length; i++)rewrite.run(ids[i], v.owner, p.batchId, p.items[i].id);
  v.db.prepare('UPDATE ax_batch SET selection=? WHERE owner=? AND batchId=?').run(sha('null'), v.owner, p.batchId);
  return {p, first, ids};
}

test('review: a legacy normalized ID stays attached to its original spelling on import, re-import and retract', t => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-review-legacy-name-')), v = openAssetVault(dir);
  t.after(() => {v.close(); rmSync(dir, {recursive: true, force: true});});
  const old = {name: 'A\u030A.md', bytes: Buffer.from('first')}, recent = {name: 'å.md', bytes: Buffer.from('second')};
  const {ids:[linked]} = legacyImplicit(v, [old], 'same-source');
  const added = v.previewFiles([old, recent], 'same-source');
  assert.equal(added.items.length, 2);
  assert.equal(added.items.find(x => x.name === old.name).id, linked);
  v.confirm(added.batchId, added.digest);
  assert.equal(v.lookup(linked).name, old.name);
  assert.equal(v.list().length, 2);
  v.retract(added.batchId);
  assert.equal(v.lookup(linked).name, old.name);
  assert.equal(v.list().length, 1);
});

test('review: an older implicit-all receipt accepts its proven full ID set and rejects another set of the same size', t => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-review-legacy-select-')), v = openAssetVault(dir);
  t.after(() => {v.close(); rmSync(dir, {recursive: true, force: true});});
  const {p, ids, first} = legacyImplicit(v, [{name: 'a.md', bytes: Buffer.from('one')}, {name: 'b.md', bytes: Buffer.from('two')}], 'select-all');
  assert.deepEqual(v.confirm(p.batchId, p.digest, ids), first);
  assert.deepEqual(v.confirm(p.batchId, p.digest), first);
  assert.throws(() => v.confirm(p.batchId, p.digest, [ids[0], '1'.repeat(64)]), /selection-changed/);
});

test('review: unchanged files forgotten by an older receipt do not authorize any arbitrary explicit replay', t => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-review-legacy-unknown-')), v = openAssetVault(dir);
  t.after(() => {v.close(); rmSync(dir, {recursive: true, force: true});});
  const files = [{name: 'old.md', bytes: Buffer.from('one')}];
  const before = v.previewFiles(files, 'repeat'); v.confirm(before.batchId, before.digest);
  const {p, first} = legacyImplicit(v, files, 'repeat');
  assert.equal(first.unchanged, 1);
  assert.deepEqual(v.confirm(p.batchId, p.digest), first);
  assert.throws(() => v.confirm(p.batchId, p.digest, ['1'.repeat(64)]), /selection-changed/);
});
