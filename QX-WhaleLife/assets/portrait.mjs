/** 头像选片与无损裁剪参数存储；不改动原图字节，通过 revision 乐观锁持久化于 private-store.mjs 并校验 gallery-media 原件。 */
import {privateStore} from './private-store.mjs';
import {check, hashOK, keysOnly} from './gallery-meta.mjs';
import {original, supported} from './gallery-media.mjs';

const limit = 6*1024*1024;
const integer = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const image = row => supported(row) && row.kind === 'image' && row.size <= limit;

// Save only the selected original's identity and nondestructive crop.
export function openPortrait({vault, db = vault.db, owner = vault.owner}) {
  const {atomic} = privateStore({db, owner}, 'CREATE TABLE IF NOT EXISTS qx_gallery_portrait('+
    'owner TEXT PRIMARY KEY, revision INTEGER NOT NULL, ref TEXT, digest TEXT, batchId TEXT, zoom INTEGER, x INTEGER, y INTEGER) STRICT');
  const get = db.prepare('SELECT revision,ref,digest,batchId,zoom,x,y FROM qx_gallery_portrait WHERE owner=?');
  const set = db.prepare('INSERT INTO qx_gallery_portrait VALUES(?,1,?,?,?,?,?,?) ON CONFLICT(owner) DO UPDATE SET '+
    'revision=revision+1,ref=excluded.ref,digest=excluded.digest,batchId=excluded.batchId,zoom=excluded.zoom,x=excluded.x,y=excluded.y');
  function view() {
    const saved = get.get(owner);
    const row = saved?.ref ? vault.lookup(saved.ref) : null;
    const portrait = image(row) && row.hash === saved.digest && row.batchId === saved.batchId
      ? {ref: row.id, id: row.hash, mime: row.mime, size: row.size, zoom: saved.zoom, x: saved.x, y: saved.y} : null;
    return {revision: saved?.revision ?? 0, portrait};
  }
  function save(input) {
    check(keysOnly(input, ['revision', 'selection']) && integer(input.revision, 0, Number.MAX_SAFE_INTEGER));
    return atomic(() => {
      // 头像保存要求匹配当前 revision，避免并发修改导致裁剪参数静默回退。
      check(input.revision === (get.get(owner)?.revision ?? 0), '头像已经在另一处更新，请刷新后再保存。', 409);
      const v = input.selection;
      if (v === null)set.run(owner, null, null, null, null, null, null);
      else {
        check(keysOnly(v, ['ref', 'id', 'zoom', 'x', 'y']) && hashOK(v.ref) && hashOK(v.id) &&
          integer(v.zoom, 100, 300) && integer(v.x, 0, 100) && integer(v.y, 0, 100), '请选择图片并核对头像裁切。');
        const row = vault.lookup(v.ref);
        check(image(row) && row.hash === v.id, '请选择仍在相册中且不超过 6 MiB 的图片。', 409);
        original(vault, v.ref, v.id);
        set.run(owner, row.id, row.hash, row.batchId, v.zoom, v.x, v.y);
      }
      return view();
    });
  }
  return {view: () => atomic(view, false), save};
}
