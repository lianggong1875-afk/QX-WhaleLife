/** 本机作品相册读写、乐观锁覆盖层编辑与 HTTP 路由挂载；绝不覆写 vault 原件，依赖 private-store.mjs、gallery-meta.mjs、gallery-media.mjs 与 portrait.mjs。 */
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {check, cleanText, collections, GalleryError, hashOK, keysOnly, patchFields, readMetadata} from './gallery-meta.mjs';
import {original, supported} from './gallery-media.mjs';
import {privateStore} from './private-store.mjs';
import {openPortrait} from './portrait.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const linkView = ({id, kind, title, date}) => ({id, kind, title, date});
const fold = s => s.normalize('NFKC').toLowerCase();
function label(row, fields) {
  const base = row.name.split('/').at(-1).replace(/\.[^.]*$/u, '');
  if (/^photo-[a-z0-9-]{1,128}$/iu.test(base) && fields.saved)
    return fields.description?.split(/[\r\n]/u, 1)[0].slice(0, 80).toWellFormed() || '收藏的照片';
  if (/^art-[a-f0-9]{64}$/iu.test(base))return '未命名作品';
  return base.replace(/[\u202a-\u202e\u2066-\u2069]/gu, '').slice(0, 160).toWellFormed().trim() ||
    (row.kind === 'image' ? '未命名作品' : '未命名音频');
}
const chron = a => a.created || a.saved || '';
const summary = ({id, ref, kind, mime, size, version, title, created, saved, collection, category, favorite, tags}) =>
  ({id, ref, kind, mime, size, version, title, created, saved, collection, category, favorite, tags});
function order(sort) {
  return (a, b) => {
    const d = chron(a), e = chron(b);
    if (Boolean(d) !== Boolean(e))return d ? -1 : 1;
    return (sort === 'asc' ? d.localeCompare(e) : e.localeCompare(d)) ||
      a.title.localeCompare(b.title, 'zh-CN') || a.id.localeCompare(b.id);
  };
}
function find(items, query) {
  check(keysOnly(query, ['search', 'kind', 'collection', 'category', 'favorite', 'sort', 'offset', 'limit']));
  const {search = '', kind = '', collection = '', category = '', favorite = false, sort = 'desc', offset = 0, limit = 12} = query;
  check(['', 'image', 'audio'].includes(kind) && ['' , ...collections].includes(collection) &&
    typeof favorite === 'boolean' && ['asc', 'desc'].includes(sort) &&
    Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(limit) && limit >= 1 && limit <= 32);
  const terms = fold(cleanText(search, 120)).split(/\s+/u).filter(Boolean);
  const categoryFilter = cleanText(category, 48);
  const results = items.filter(a => {
    if (kind && kind !== a.kind || collection && collection !== a.collection || favorite && !a.favorite || categoryFilter && categoryFilter !== a.category)return false;
    if (!terms.length)return true;
    const text = fold([a.title, a.description, a.category, a.source, a.model, a.created, a.saved, ...a.tags, ...a.files.map(f => f.name)].join(' '));
    return terms.every(t => text.includes(t));
  }).sort(order(sort));
  return {items: results.slice(offset, offset+limit).map(summary), total: results.length, offset, limit,
    categories: [...new Set(items.map(a => a.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN')).slice(0, 100)};
}

/** @typedef {{vault: any, db?: any, owner?: any, links?: (kind: string|undefined, entries: any[]) => Iterable<any>}} GalleryOptions */
// Local edits never overwrite originals and are hidden when the last active reference is withdrawn.
/** @param {GalleryOptions} options */
export function openGallery(options) {
  const {vault, db = vault.db, owner = vault.owner, links = () => []} = options;
  check(owner === vault.owner && db === vault.db);
  const {atomic} = privateStore({db, owner}, `CREATE TABLE IF NOT EXISTS qx_asset_gallery(
    owner TEXT NOT NULL, digest TEXT NOT NULL, revision INTEGER NOT NULL,
    edits TEXT NOT NULL, PRIMARY KEY(owner,digest)) STRICT`);
  const portrait = openPortrait({db, vault, owner});
  const overlays = db.prepare('SELECT digest,revision,edits FROM qx_asset_gallery WHERE owner=?');
  const upsert = db.prepare(`INSERT INTO qx_asset_gallery(owner,digest,revision,edits) VALUES(?,?,1,?)
    ON CONFLICT(owner,digest) DO UPDATE SET revision=revision+1,edits=excluded.edits WHERE revision=?`);
  function catalog() {
    const active = vault.list(), media = active.filter(supported);
    const {inherited, warnings} = readMetadata(vault, active, media);
    const edits = new Map(overlays.all(owner).map(e => [e.digest, e]));
    const grouped = new Map();
    for (const ref of media) {
      if (!grouped.has(ref.hash))grouped.set(ref.hash, []);
      grouped.get(ref.hash).push(ref);
    }
    const all = new Map();
    const meta = r => inherited.get(r.id);
    function project(id, overlay) {
      const refs = grouped.get(id), first = refs[0];
      const version = hash([id, overlay?.revision ?? 0, refs.map(r => [r.id, r.batchId, meta(r)?.version])]);
      const fields = refs.reduceRight((acc, r) => Object.assign(acc, meta(r)?.fields), {});
      const editsHere = overlay ? patchFields(JSON.parse(overlay.edits)) : {};
      const merged = {...fields, ...editsHere};
      const files = refs.map(r => ({name: r.name, source: r.sourceId, ref: r.id, metadataRef: meta(r)?.ref ?? null}));
      return {id, ref: first.id, kind: first.kind, mime: first.mime, size: first.size, version,
        title: merged.title ?? label(first, merged), description: '', category: '', created: '', saved: '', source: '', model: '', parameters: {},
        tags: [], collection: 'ordinary', favorite: false, relations: [], ...merged, files};
    }
    for (const [id, refs] of grouped) {
      refs.sort((a, b) => (meta(b)?.priority ?? 0)-(meta(a)?.priority ?? 0) || a.id.localeCompare(b.id));
      all.set(id, project(id, edits.get(id)));
    }
    return {all, warnings, edits, project, active};
  }
  function assertItem(all, id) {
    check(hashOK(id)); const item = all.get(id); check(item, '作品已撤回，请刷新相册。', 404); return item;
  }
  function choices(all, id, active, kind, keys) {
    const available = new Map();
    const pending = keys && new Set(keys);
    const add = item => {
      if (!pending || pending.delete(item.id))available.set(item.id, item);
    };
    if (kind == null || kind === 'art') {
      for (const item of all.values())if (item.id !== id)add({kind: 'art', id: item.id, title: item.title, date: chron(item)});
    }
    if (kind === 'art' || pending?.size === 0)return available;
    for (const item of links(kind, active)) {
      if (!item || !['diary', 'experience'].includes(item.kind) || kind && item.kind !== kind || typeof item.id !== 'string' ||
        !item.id || item.id.length>1024 || typeof item.title !== 'string' || !item.title.trim())continue;
      const key = hash([item.kind, item.id]);
      add({id: key, kind: item.kind, title: item.title.slice(0, 160).toWellFormed(),
        date: typeof item.date === 'string' && /^\d{4}-\d\d-\d\d$/u.test(item.date) ? item.date : '',
        sortAt: typeof item.utc === 'string' ? item.utc : ''});
      if (pending?.size === 0)break;
    }
    return available;
  }
  function detail(all, item, active, available = choices(all, item.id, active, undefined, item.relations)) {
    return {...item, files: item.files.slice(0, 40), fileCount: item.files.length,
      relations: item.relations.map(id => available.get(id)).filter(Boolean).map(linkView)};
  }
  function save({id, version, patch}) {
    check(hashOK(version));
    const clean = patchFields(patch);
    check(Object.keys(clean).length>0);
    return atomic(() => {
      const {all, edits, project, active} = catalog(), item = assertItem(all, id);
      check(item.version === version, '这件作品已发生变化，请刷新再编辑。', 409);
      let available;
      if (clean.relations) {
        available = choices(all, id, active, undefined, [...item.relations, ...clean.relations]);
        check(clean.relations.every(key => available.has(key)), '请重新选择有效的关联。');
        // A withdrawn source may return on rollback. Editing visible links must not erase it.
        const hidden = item.relations.filter(key => !available.has(key));
        check(hidden.length+clean.relations.length <= 32, '最多关联 32 项（含暂不可见的记录）。');
        clean.relations.push(...hidden);
      }
      const previous = edits.get(id), revision = previous?.revision ?? 0;
      const next = {...(previous ? JSON.parse(previous.edits) : {}), ...clean};
      const encoded = JSON.stringify(next);
      // 覆盖层写入按 revision 做乐观锁校验，防止多窗口并发编辑互相覆盖。
      check(upsert.run(owner, id, encoded, revision).changes === 1, '作品已变化。', 409);
      return detail(all, project(id, {revision: revision+1, edits: encoded}), active, available);
    });
  }
  const views = {
    list(query = {}) {
      const {all, warnings} = catalog();
      return {...find([...all.values()], query), warnings};
    },
    get(id) {
      const {all, active} = catalog();
      return detail(all, assertItem(all, id), active);
    },
    links({id, kind = 'art', search = '', offset = 0}) {
      check(['art', 'diary', 'experience'].includes(kind) && Number.isSafeInteger(offset) && offset >= 0);
      const term = fold(cleanText(search, 120));
      const {all, active} = catalog(); assertItem(all, id);
      const results = [...choices(all, id, active, kind).values()].filter(a => fold(a.title+' '+a.date).includes(term));
      if (kind === 'experience')results.sort((a, b) => (b.sortAt || b.date).localeCompare(a.sortAt || a.date) || a.id.localeCompare(b.id));
      return {items: results.slice(offset, offset+20).map(linkView), total: results.length, offset};
    },
    original: ({ref, id}) => original(vault, ref, id),
  };
  const reads = Object.entries(views).map(([method, run]) => [method, (...args) => atomic(() => run(...args), false)]);
  return {save, portrait, ...Object.fromEntries(reads)};
}

const base = '/plugins/qx-life/';
const headers = {'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'Cross-Origin-Resource-Policy': 'same-origin'};
function json(res, status, payload) {
  res.writeHead(status, {...headers, 'Content-Type': 'application/json; charset=utf-8'});
  res.end(JSON.stringify(payload));
}
const actions = {locate: [], list: ['query'], get: ['id'], save: ['id', 'version', 'patch'], links: ['id', 'search', 'kind', 'offset'], media: ['id', 'ref'], portrait: [], portraitSave: ['revision', 'selection']};
export function mountGallery(ctx, options) {
  const {gallery, trusted} = options;
  ctx.web.page(base+'gallery.css', async(_req, res) => {
    if (!await trusted())return json(res, 403, {error: '请从千星私聊打开相册。'});
    const body = await readFile(new URL('./gallery.css', import.meta.url));
    res.writeHead(200, {...headers, 'Content-Type': 'text/css; charset=utf-8'}); res.end(body);
  });
  ctx.web.api(base+'gallery', async(req, res, {signal}) => {
    try {
      check(req.method === 'POST', '请从生活面板打开。', 405);
      check(/^application\/json(?:\s*;.*)?$/iu.test(req.headers['content-type'] ?? ''), '只接受 JSON。', 415);
      check(!req.headers.origin || req.headers.origin === 'http://'+req.headers.host, '请使用本机控制台。', 403);
      const chunks = []; let total = 0;
      for await(const part of req) {
        const b = Buffer.from(part); check((total += b.length) <= 32768, '请求太大。', 413); chunks.push(b);
      }
      const body = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks)));
      check(typeof body?.action === 'string' && Object.hasOwn(actions, body.action) &&
        keysOnly(body, ['action', 'session', ...actions[body.action]]), '不支持这个操作。');
      const session = await trusted();
      signal.throwIfAborted();
      check(typeof session === 'string' && /^web_[a-f0-9]{32}$/u.test(session), '请切换到千星的本机私聊。', 403);
      if (body.action === 'locate')return json(res, 200, {session});
      if (body.action === 'portrait' && (body.session === null || body.session === session))return json(res, 200, {session, ...gallery.portrait.view()});
      // The first read also binds the view. Other actions must match that session.
      if (body.action === 'list' && body.session === null)return json(res, 200, {session, ...gallery.list(body.query)});
      check(session === body.session, '当前会话已变化，请重新打开相册。', 409);
      switch (body.action) {
        case 'list': return json(res, 200, gallery.list(body.query));
        case 'get': return json(res, 200, {item: gallery.get(body.id)});
        case 'save': return json(res, 200, {item: gallery.save(body)});
        case 'links': return json(res, 200, gallery.links(body));
        case 'portraitSave': return json(res, 200, {session, ...gallery.portrait.save({revision: body.revision, selection: body.selection})});
        case 'media': {
          const {mime, data} = gallery.original(body);
          // Bytes only via the same authenticated POST as metadata; never put
          // the source name, a local path, owner/session or token in a URL.
          res.writeHead(200, {...headers, 'Content-Type': mime, 'Content-Length': data.length,
            'Content-Security-Policy': "default-src 'none'; sandbox"});
          return res.end(data);
        }
      }
    } catch (error) {
      if (!res.writableEnded && !signal.aborted && !res.headersSent) {
        const known = error instanceof GalleryError;
        json(res, known ? error.status : 400, {error: known ? error.message : '无法读取或保存作品，请检查素材完整性。'});
      }
    }
  });
}
