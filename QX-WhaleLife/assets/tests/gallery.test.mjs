import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {crc32, deflateSync} from 'node:zlib';
import {Readable} from 'node:stream';
import {openAssetVault} from '../vault.mjs';
import {openGallery, mountGallery} from '../gallery.mjs';
import {beijingDate} from '../gallery-meta.mjs';
import {audioOK, dimensions, original} from '../gallery-media.mjs';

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
const sidecar = (bytes, fields = {}) => json({schema: 'qx-art/1', sha256: sha(bytes), ...fields});
const session = 'web_'+'a'.repeat(32);
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'qx-gallery-'));
  const clients = [];
  const open = (owner = 'native-desktop-owner') => {
    const v = openAssetVault(dir, owner); clients.push(v); return v;
  };
  t.after(() => {for (const v of clients)if (v.db.isOpen)v.close(); rmSync(dir, {recursive: true, force: true});});
  const vault = open();
  const importBatch = (files, source = 'test', v = vault) => {
    const preview = v.previewFiles(Object.entries(files).map(([name, bytes]) => ({name, bytes})), source);
    assert.equal(preview.summary.count, Object.keys(files).length, JSON.stringify(preview.skipped));
    return v.confirm(preview.batchId, preview.digest, preview.items.map(i => i.id));
  };
  return {dir, vault, open, importBatch};
}
function historic(bytes, id = 'photo-a') {
  return {id, savedAt: '2026-07-31T17:30:00Z', file: id+'.png', attachment: {
    attachmentId: 'old-'+id, bytes: bytes.length, width: 1, height: 1, mediaType: 'image/png'},
    description: '向晚的草地', tags: ['植物', '傍晚']};
}
test('相册：只投影经确认的作品；不读取任何原图来列出 365 天的元数据', t => {
  const {vault, importBatch} = setup(t);
  const files = {}; const samples = 120;
  for (let i = 0; i<samples; i++) {
    const name = '精选/花草 '+i+'.png', bytes = png(i);
    files[name] = bytes; files[name+'.qx-art.json'] = sidecar(bytes, {
      title: '花草 '+i, collection: i%2 ? 'featured' : 'draft', model: '合成模型', category: '花圃', tags: ['番茄', '叶'],
      created: new Date(Date.UTC(2025, 0, Math.floor(i*364/(samples-1))+1, 0)).toISOString(), parameters: {seed: i, width: 1, height: 1}});
  }
  const g = openGallery({vault}), v = vault.previewFiles([{name: '未确认.png', bytes: png(128)}]);
  assert.equal(g.list().total, 0); vault.cancel(v.batchId);
  importBatch(files);
  const raw = vault.read, reads = [];
  vault.read = (id, max) => {reads.push(vault.lookup(id).kind); return raw(id, max);};
  const first = g.list({limit: 7, offset: 2, sort: 'asc', category: '花圃', kind: 'image', collection: 'draft', search: '合成模型 番茄'});
  assert.equal(first.total, 60);
  assert.equal(first.items.length, 7); assert.equal(first.items[0].title, '花草 4');
  assert.equal(first.items[0].created, '2025-01-13'); assert.equal(first.warnings, 0);
  assert(first.items.every(i => !Object.hasOwn(i, 'description') && !Object.hasOwn(i, 'files')));
  assert.equal(g.list().items[0].title, '花草 119');
  assert.equal(g.list().items[0].created, '2025-12-31');
  assert.deepEqual([...new Set(reads)], ['json']);
  assert.throws(() => g.list({limit: 33})); assert.throws(() => g.list({offset: -1}));
  assert.throws(() => g.list({sort: 'new'})); assert.throws(() => g.list({owner: 'other'}));
  assert.equal(vault.db.prepare('SELECT count(*) AS n FROM qx_asset_gallery').get().n, 0);
});
test('相册：旧 World JSON 和 sqlite 投影中的收藏时间不会伪造为创作时间', t => {
  const {vault, importBatch} = setup(t);
  for (const [index, prefix] of ['photos/', '某个家/photos/album.sqlite/'].entries()) {
    const bytes = png(index), row = historic(bytes);
    row.attachment.sha256 = sha(bytes);
    importBatch({[prefix+row.file]: bytes, [prefix+'index.json']: json({version: 1, photos: [row]}),
      [prefix+row.file+'.qx-art.json']: sidecar(bytes, {collection: 'featured'})});
  }
  const g = openGallery({vault});
  assert.equal(g.list({search: '向晚'}).total, 2);
  assert.equal(g.list().warnings, 0);
  for (const x of g.list().items) {
    const item = g.get(x.id);
    assert.equal(item.collection, 'featured'); assert.equal(item.title, '向晚的草地'); assert.equal(item.created, ''); assert.equal(item.saved, '2026-08-01'); assert.equal(item.source, 'World 相册');
    assert.deepEqual(item.tags, ['植物', '傍晚']);
    assert.equal(sha(g.original(item).data), item.id);
  }
  assert.equal(beijingDate('2026-01-02T07:10:00+09:00'), '2026-01-02');
  assert.throws(() => beijingDate('2026-01-02T07:10:00'));
  assert.throws(() => beijingDate('2026-02-29'));
});
test('相册：真正使用旧库 WAL 中的照片与说明，通过一致性导出后显示', t => {
  const {dir, vault} = setup(t);
  const outside = mkdtempSync(join(tmpdir(), 'qx-old-photos-'));
  assert.notEqual(outside, dir);
  mkdirSync(join(outside, 'photos'));
  const old = new DatabaseSync(join(outside, 'photos', 'album.sqlite'));
  t.after(() => {old.close(); rmSync(outside, {recursive: true, force: true});});
  old.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE photos(id TEXT PRIMARY KEY,savedAt TEXT NOT NULL,attachmentId TEXT UNIQUE NOT NULL,ref TEXT NOT NULL,
      description TEXT NOT NULL,tags TEXT NOT NULL,data BLOB NOT NULL); PRAGMA user_version=1;`);
  const bytes = png(77), row = historic(bytes, 'photo-ab67ef');
  old.prepare('INSERT INTO photos VALUES(?,?,?,?,?,?,?)').run(row.id, row.savedAt, row.attachment.attachmentId,
    JSON.stringify(row.attachment), row.description, JSON.stringify(row.tags), bytes);
  const p = vault.previewDirectory(outside, {sourceId: 'legacy'});
  assert.equal(p.items.length, 2, JSON.stringify(p.skipped));
  vault.confirm(p.batchId, p.digest, p.items.map(i => i.id));
  const g = openGallery({vault}), list = g.list();
  assert.equal(list.total, 1); assert.equal(list.warnings, 0);
  const item = g.get(list.items[0].id);
  assert.equal(item.description, row.description); assert.equal(item.saved, '2026-08-01');
  assert.deepEqual(g.original(item).data, bytes);
  assert.equal(old.prepare('SELECT count(*) AS n FROM photos').get().n, 1);
});
test('相册：重复字节合并；来自另一来源的说明不可覆盖，撤销后不能继续读取原图', t => {
  const {vault, importBatch} = setup(t);
  const data = png(), file = '图.png';
  const b1 = importBatch({[file]: data, [file+'.qx-art.json']: sidecar(data, {title: '来自旧家', category: '窗台'})});
  const b2 = importBatch({'别名.png': data, [file+'.qx-art.json']: sidecar(data, {title: '不同来源的同名旁注'})}, 'other');
  const g = openGallery({vault});
  assert.equal(g.list().warnings, 1); assert.equal(g.list().total, 1);
  const item = g.get(sha(data));
  assert.equal(item.title, '来自旧家'); assert.equal(item.files.length, 2);
  const updated = g.save({...item, patch: {favorite: true}});
  assert.equal(g.list({favorite: true}).total, 1);
  const overlay = vault.db.prepare('SELECT edits FROM qx_asset_gallery').get();
  assert.deepEqual(JSON.parse(overlay.edits), {favorite: true});
  vault.retract(b1.batchId);
  const after = g.get(updated.id); assert.equal(after.title, '别名'); assert.equal(after.favorite, true);
  assert.throws(() => g.original(updated)); assert.throws(() => g.save({...updated, patch: {favorite: false}}));
  assert.deepEqual(g.original(after).data, data);
  vault.retract(b2.batchId); assert.equal(g.list().total, 0);
  assert.throws(() => g.original(after)); assert.throws(() => g.get(item.id));
});
test('头像：保留相册的精确来源和可撤回的裁切，不读取列表或复制字节', t => {
  const {vault, open, importBatch} = setup(t), bytes = png(157);
  const first = importBatch({'第一本/实际头像.png': bytes}, 'album-a');
  const duplicate = importBatch({'第二本/同一张图.png': bytes}, 'album-b');
  const id = sha(bytes), g = openGallery({vault}), ref = vault.lookup(g.get(id).ref).id;
  const chosen = {id, ref, zoom: 215, x: 39, y: 0};
  assert.deepEqual(g.portrait.view(), {revision: 0, portrait: null});
  const before = vault.db.prepare('SELECT count(*) AS n FROM ax_object').get().n;
  assert.throws(() => g.portrait.save({revision: 0, selection: {...chosen, zoom: 301}}));
  assert.throws(() => g.portrait.save({revision: 0, selection: {...chosen, id: '1'.repeat(64)}}), {status: 409});
  const saved = g.portrait.save({revision: 0, selection: chosen});
  assert.deepEqual(saved, {revision: 1, portrait: {...chosen, size: bytes.length, mime: 'image/png'}});
  assert.throws(() => g.portrait.save({revision: 0, selection: null}), {status: 409});
  assert.equal(vault.db.prepare('SELECT count(*) AS n FROM ax_object').get().n, before);
  assert.deepEqual(g.original(chosen).data, bytes);
  assert.deepEqual(openGallery({vault: open('another-owner')}).portrait.view(), {revision: 0, portrait: null});
  vault.close();
  const again = open(), restored = openGallery({vault: again});
  assert.deepEqual(restored.portrait.view(), saved);
  const batch = again.lookup(ref).batchId;
  assert.ok([first.batchId, duplicate.batchId].includes(batch));
  again.retract(batch);
  assert.deepEqual(restored.portrait.view(), {revision: 1, portrait: null});
  assert.equal(restored.list().total, 1);
  assert.notEqual(restored.get(id).ref, ref);
  assert.deepEqual(restored.original(restored.get(id)).data, bytes);
  assert.throws(() => restored.portrait.save({revision: 1, selection: chosen}), {status: 409});
  assert.deepEqual(restored.portrait.save({revision: 1, selection: null}), {revision: 2, portrait: null});
});
test('相册：作品与日记、共同经历关联只认当前来源；关联撤回不显示旧标题', t => {
  const {vault, importBatch} = setup(t);
  const a = png(10), b = png(20); importBatch({'第一件.png': a});
  const extra = importBatch({'第二件.png': b}, 'another');
  let records = [{kind: 'diary', id: 'day', title: '走过池塘'}, {kind: 'experience', id: 'plant', title: '播种番茄'},
    {kind: 'letter', id: 'secret', title: 'CANARY_NEVER_POST'}];
  const g = openGallery({vault, links: () => records}), id = sha(a);
  const links = ['art', 'diary', 'experience'].map(kind => g.links({kind, id}).items[0].id);
  const initial = g.get(id);
  assert.throws(() => g.save({...initial, patch: {relations: [id]}}));
  assert.throws(() => g.save({...initial, patch: {relations: ['f'.repeat(64)]}}));
  const item = g.save({...initial, patch: {relations: links, collection: 'draft', title: '池塘', description: '草稿', parameters: {seed: 0, scale: 4.5}}});
  assert.deepEqual(item.relations.map(x => x.title), ['第二件', '走过池塘', '播种番茄']);
  assert(!JSON.stringify(item).includes('CANARY')); assert.equal(item.parameters.seed, 0);
  records = []; vault.retract(extra.batchId); assert.deepEqual(g.get(id).relations, []);
});
test('相册：两个连接、两个所有者、增量更新及冲突不会越界或静默覆盖', t => {
  const {vault, importBatch, open} = setup(t);
  const data = png(), id = sha(data), meta = '旧作.png.qx-art.json';
  importBatch({'旧作.png': data, [meta]: sidecar(data, {title: '初名'})});
  const g = openGallery({vault}), second = openGallery({vault: open()}), other = open('private-guest');
  const before = g.get(id);
  importBatch({[meta]: sidecar(data, {title: '改名'})});
  assert.equal(second.get(id).title, '改名');
  assert.throws(() => g.save({...before, patch: {title: '冲突'}}), {status: 409});
  const item = second.get(id);
  g.save({...item, patch: {favorite: true}});
  assert.throws(() => second.save({...item, patch: {favorite: false}}), {status: 409});
  assert.throws(() => openGallery({vault, owner: 'private-guest'}));
  importBatch({'旧作.png': data}, 'test', other);
  const separate = openGallery({vault: other});
  assert.equal(separate.get(id).favorite, false); assert.throws(() => separate.original(item));
  const later = openGallery({vault: open()}); assert.equal(later.get(id).favorite, true);
});
test('相册：无效元数据、路径和不可预览媒体拒绝，保留原有有效资料', t => {
  const {vault, importBatch} = setup(t);
  const bytes = png(1), id = sha(bytes), g = openGallery({vault});
  importBatch({'图.png': bytes, '图.png.qx-art.json': sidecar(png(2), {title: '错配'}),
    'photos/index.json': json({version: 1, photos: [{...historic(bytes), file: '../图.png'}]})});
  const initial = g.get(id); assert.equal(g.list().warnings, 2); assert.equal(initial.title, '图');
  for (const patch of [{title: ' '}, {favorite: 1}, {created: '2026-03-32'}, {collection: 'x'}, {model: 'x'.repeat(97)},
    {parameters: {prompt: 'x'}}, {parameters: {scale: Infinity}}, {parameters: {seed: -1}}, {tags: ['x'.repeat(41)]},
    {owner: 'x'}, JSON.parse('{"__proto__":{"a":true}}')])assert.throws(() => g.save({...initial, patch}));
  assert.throws(() => g.original({id, ref: '../../file.png'}));
  assert.throws(() => g.original({id: 'a'.repeat(64), ref: initial.ref}));
  assert.equal(g.get(id).version, initial.version);
  const bad = Buffer.from(bytes); bad.writeUInt32BE(20000, 16);
  const fake = {lookup: () => vault.lookup(initial.ref), read: () => bad};
  assert.throws(() => original(fake, initial.ref, id));
  assert.deepEqual(dimensions(bytes, 'image/png'), [1, 1]);
  assert.equal(audioOK(Buffer.from('html'), 'audio/ogg'), false);
});
test('相册：真实路由检查来源、当前私聊、内容类型和参数；二进制不缓存', async t => {
  const {vault, importBatch} = setup(t);
  const bytes = png(); importBatch({'图.png': bytes});
  let current = session, handler;
  mountGallery({web: {api: (_, fn) => handler = fn, page: () => {}}}, {gallery: openGallery({vault}), trusted: async() => current});
  async function post(body, headers = {}) {
    const req = Readable.from([json(body)]);
    Object.assign(req, {method: 'POST', headers: {'content-type': 'application/json', host: '127.0.0.1:8888', ...headers}});
    const res = {writeHead(status, head) {Object.assign(this, {status, head});}, end(data) {this.body = data;}};
    await handler(req, res, {signal: new AbortController().signal}); return res;
  }
  const item = openGallery({vault}).get(sha(bytes));
  const request = {action: 'media', id: item.id, ref: item.ref, session};
  const ok = await post(request);
  assert.equal(ok.status, 200); assert.deepEqual(ok.body, bytes); assert.match(ok.head['Cache-Control'], /no-store/u);
  assert.equal(ok.head['Content-Type'], 'image/png');
  assert.equal((await post(request, {'content-type': 'text/plain'})).status, 415);
  assert.equal((await post(request, {origin: 'https://invalid.example'})).status, 403);
  assert.equal((await post({...request, path: '/tmp'})).status, 400);
  assert.equal((await post({...request, session: 'other'})).status, 409);
  current = 'group'; assert.equal((await post(request)).status, 403);
  current = null; assert.equal((await post({action: 'locate'})).status, 403);
});
test('相册：关联读取或写入失败时不留下编辑、版本或收藏；可以继续编辑', t => {
  const {vault, importBatch} = setup(t);
  const bytes = png(2), id = sha(bytes);
  importBatch({'回滚测试.png': bytes});
  let fault = false;
  const g = openGallery({vault, links: () => {
    if (fault)throw Error('synthetic-read-failure');
    return [{id: 'diary', kind: 'diary', title: '旅行'}];
  }});
  const item = g.get(id);
  const patch = {title: '忘不了那天', favorite: true, relations: [g.links({id, kind: 'diary'}).items[0].id]};
  fault = true;
  assert.throws(() => g.save({...item, patch}), /synthetic-read-failure/u);
  assert.equal(vault.db.isTransaction, false); assert.deepEqual(g.get(id), item);
  fault = false;
  vault.db.exec("CREATE TEMP TRIGGER reject_gallery AFTER INSERT ON qx_asset_gallery BEGIN SELECT RAISE(FAIL,'synthetic-write-failure'); END");
  assert.throws(() => g.save({...item, patch}), /synthetic-write-failure/u);
  assert.equal(vault.db.isTransaction, false); assert.deepEqual(g.get(id), item);
  vault.db.exec('DROP TRIGGER reject_gallery');
  const after = g.save({...item, patch});
  assert.equal(after.title, '忘不了那天'); assert(after.favorite); assert.equal(after.relations.length, 1);
});
test('相册：替换同一路径的作品后拒绝旧读取；撤销新批次可恢复，媒体原件损坏则不显示', t => {
  const {vault, importBatch} = setup(t);
  const a = png(4), b = png(5), name = '回退.png';
  importBatch({[name]: a});
  const g = openGallery({vault}), item = g.get(sha(a));
  const next = importBatch({[name]: b});
  assert.throws(() => g.original(item), {status: 404});
  assert.equal(g.list().total, 1);
  vault.retract(next.batchId);
  assert.deepEqual(g.original(item).data, a);
  assert.equal(g.get(item.id).version, item.version);
  vault.db.prepare('UPDATE ax_part SET body=? WHERE owner=? AND hash=?').run(b, vault.owner, item.id);
  assert.throws(() => g.original(item), /corrupt-object/u);
});

test('相册：作品关联与收藏不读旧屋历史，一次修改只投影一次目录', t => {
  const {vault, importBatch} = setup(t);
  const a = png(0), b = png(1), id = sha(a);
  importBatch({'第一件.png': a, '第二件.png': b, '第二件.png.qx-art.json': sidecar(b, {title: '第二件'})});
  let catalogs = 0, external = 0;
  const list = vault.list;
  vault.list = () => {catalogs++; return list();};
  const g = openGallery({vault, links: () => {external++; return [{kind: 'diary', id: 'd', title: '日记'}];}});
  const art = g.links({id, kind: 'art'}).items[0];
  assert.equal(art.id, sha(b));
  assert.equal(external, 0);
  const state = g.get(id);
  catalogs = 0;
  const linked = g.save({id, version: state.version, patch: {relations: [art.id]}});
  assert.equal(catalogs, 1);
  assert.equal(external, 0);
  assert.deepEqual(linked.relations, [art]);
  catalogs = 0;
  const saved = g.save({id, version: linked.version, patch: {favorite: true}});
  assert.equal(catalogs, 1);
  assert.equal(external, 0);
  assert.deepEqual(saved, g.get(id));
  const diary = g.links({id, kind: 'diary'}).items[0]; external = 0;
  const mixed = g.save({id, version: saved.version, patch: {relations: [art.id, diary.id]}});
  assert.equal(external, 1);
  assert.deepEqual(mixed.relations, [art, diary]);
  assert.deepEqual(mixed, g.get(id));
});
