/** 相册作品元数据校验、北京时间归一与补丁字段清洗；不执行写入或模型提示词注入，仅投影 vault 中已激活的授权引用。 */
// Metadata is a view over active, owner-authorized vault references. Nothing
// here is executable, uploaded, or used as a system instruction or prompt.
export const hashOK = id => typeof id === 'string' && /^[a-f0-9]{64}$/u.test(id);
const plain = value => !!value && typeof value === 'object' &&
  Object.getPrototypeOf(value) === Object.prototype;
export const keysOnly = (value, keys) => plain(value) && Object.keys(value).every(k => keys.includes(k));
export const collections = ['ordinary', 'featured', 'draft'];
export class GalleryError extends Error {
  constructor(message = '请核对作品信息。', status = 400) { super(message); this.status = status; }
}
export function check(ok, message, status) {
  if (!ok)throw new GalleryError(message, status);
}
export function cleanText(value, max, required = false) {
  check(typeof value === 'string' && value.isWellFormed() && value.length <= max && !/[\0-\x08\x0b\x0c\x0e-\x1f\x7f\u202A-\u202E\u2066-\u2069]/u.test(value));
  const text = value.trim();
  check(!required || text.length>0);
  return text;
}
function dateOnly(value) {
  check(typeof value === 'string' && /^\d{4}-\d\d-\d\d$/u.test(value));
  const when = Date.parse(value+'T00:00:00Z');
  check(Number.isFinite(when) && new Date(when).toISOString().slice(0, 10) === value, '请填写有效的日期。');
  return value;
}
// Preserve date-only values. Instants must carry their own zone. The gallery
// groups by Beijing calendar day, even in browsers set to another time zone.
export function beijingDate(value) {
  if (typeof value === 'string' && value.length === 10)return dateOnly(value);
  check(typeof value === 'string' && /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u.test(value));
  dateOnly(value.slice(0, 10));
  const ms = Date.parse(value);
  check(Number.isFinite(ms));
  return dateOnly(new Date(ms+8*3600_000).toISOString().slice(0, 10));
}
function parameters(input) {
  const max = {width: 16384, height: 16384, seed: 4294967295, steps: 1000, scale: 100};
  check(keysOnly(input, Object.keys(max)), '生成参数只允许尺寸、种子、步数和引导强度。');
  for (const [k, n] of Object.entries(input)) {
    check((k === 'scale' ? Number.isFinite(n) : Number.isSafeInteger(n)) &&
      n >= (k === 'scale' || k === 'seed' ? 0 : 1) && n <= max[k], '生成参数超出范围。');
  }
  return {...input};
}
function tags(input) {
  check(Array.isArray(input) && input.length <= 20, '最多 20 个标签。');
  return [...new Set(input.map(t => cleanText(t, 40, true)))];
}
const fields = ['title', 'description', 'category', 'collection', 'created', 'source', 'model', 'parameters', 'tags'];
export function patchFields(input) {
  check(keysOnly(input, [...fields, 'favorite', 'relations']));
  const out = {};
  for (const [field, v] of Object.entries(input)) {
    switch (field) {
      case 'title': out.title = cleanText(v, 160, true); break;
      case 'description': out.description = cleanText(v, 1024); break;
      case 'category': out.category = cleanText(v, 48); break;
      case 'collection': check(collections.includes(v)); out.collection = v; break;
      case 'created': out.created = v === '' ? '' : beijingDate(v); break;
      case 'source': case 'model': out[field] = cleanText(v, 96); break;
      case 'parameters': out.parameters = parameters(v); break;
      case 'tags': out.tags = tags(v); break;
      case 'favorite': check(typeof v === 'boolean'); out.favorite = v; break;
      case 'relations':
        check(Array.isArray(v) && v.length <= 32 && v.every(hashOK), '最多关联 32 项。');
        out.relations = [...new Set(v)]; break;
    }
  }
  return out;
}
function readJson(vault, item, max) {
  check(item.size <= max);
  const bytes = vault.read(item.id, max);
  return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
}
const pathKey = (row, name) => JSON.stringify([row.sourceId, name.normalize('NFC').toLowerCase()]);
const photoIndex = /(?:^|\/)photos\/(?:album\.sqlite\/)?index\.json$/iu;
const sidecar = '.qx-art.json';
export function readMetadata(vault, active, media) {
  const paths = new Map(media.map(row => [pathKey(row, row.name), row]));
  const inherited = new Map();
  function add(target, ref, fields, priority) {
    const other = inherited.get(target.id);
    check(!other || other.priority !== priority && !Array.isArray(other.version));
    const incoming = {fields, ref: ref.id, version: ref.hash, priority};
    if (!other) {inherited.set(target.id, incoming); return;}
    const [low, high] = priority>other.priority ? [other, incoming] : [incoming, other];
    inherited.set(target.id, {...high, fields: {...low.fields, ...high.fields}, version: [low.version, high.version]});
  }
  let warnings = 0, budget = 16*1024*1024;
  for (const ref of active) {
    if (ref.kind !== 'json')continue;
    const isAlbum = photoIndex.test(ref.name), isArt = ref.name.toLowerCase().endsWith(sidecar);
    if (!isAlbum && !isArt)continue;
    try {
      check(ref.size <= budget && ref.size <= (isAlbum ? 8*1024*1024 : 65536));
      budget -= ref.size;
      const meta = readJson(vault, ref, isAlbum ? 8*1024*1024 : 65536);
      if (isArt) {
        const target = paths.get(pathKey(ref, ref.name.slice(0, -sidecar.length)));
        check(target && keysOnly(meta, ['schema', 'sha256', ...fields]) &&
          meta.schema === 'qx-art/1' && meta.sha256 === target.hash);
        const {schema, sha256, ...rest} = meta;
        add(target, ref, patchFields(rest), 2);
        continue;
      }
      // dsh-world 0.8.10 src/life/photos.ts: version 1 index; album.sqlite
      // projection uses the same shape. Never follow a supplied path or URL.
      check(meta?.version === 1 && Array.isArray(meta.photos) && meta.photos.length <= 20000);
      const folder = ref.name.slice(0, ref.name.lastIndexOf('/')+1);
      for (const row of meta.photos) {
        try {
          check(plain(row) && typeof row.id === 'string' && /^photo-[a-z0-9-]{1,128}$/iu.test(row.id)
            && typeof row.file === 'string' && /^photo-[a-z0-9-]+\.(?:png|jpg|webp|gif)$/iu.test(row.file)
            && row.file.slice(0, row.file.lastIndexOf('.')) === row.id);
          const target = paths.get(pathKey(ref, folder+row.file));
          check(target?.kind === 'image' && plain(row.attachment) &&
            row.attachment.bytes === target.size && row.attachment.mediaType === target.mime &&
            (!Object.hasOwn(row.attachment, 'sha256') || row.attachment.sha256 === target.hash));
          add(target, ref, {source: 'World 相册', description: cleanText(row.description, 500),
            tags: tags(row.tags), saved: beijingDate(row.savedAt)}, 1);
        } catch {warnings++;}
      }
    } catch {warnings++;}
  }
  return {inherited, warnings};
}
