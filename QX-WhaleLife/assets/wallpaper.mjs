/** 桌面壁纸上传、裁剪规格校验、偏好持久化与 HTTP 路由挂载；不处理跨站请求或外部拉图，依赖 asset-format.mjs、gallery-media.mjs 与 private-store.mjs。 */
import {sha} from './asset-format.mjs';
import {dimensions} from './gallery-media.mjs';
import {clean, fields, privateStore} from './private-store.mjs';

const route = '/plugins/qx-life/wallpaper';
const headers = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin'};
const defaults = {active: null, fit: 'cover', shade: 'balanced'};
const actions = {read: [], image: ['id'], select: ['id'], remove: ['id'], view: ['fit', 'shade'], reset: []};
const maxBytes = 3*1024*1024, maxCount = 24;
const knownId = id => typeof id === 'string' && /^[0-9a-f]{64}$/u.test(id);
const options = (fit, shade) => ['cover', 'contain'].includes(fit) && ['clear', 'balanced', 'quiet'].includes(shade);
function requireValue(ok, message, status = 400) {
  if (!ok)throw Object.assign(Error(message), {wallpaperStatus: status});
}
async function bytes(req, signal, limit) {
  const announced = req.headers['content-length'];
  requireValue(!announced || /^\d+$/u.test(announced) && Number(announced) <= limit, '文件过大。', 413);
  const chunks = []; let count = 0;
  for await(const chunk of req) {
    signal.throwIfAborted(); count += chunk.length;
    requireValue(count <= limit, '文件过大。', 413);
    chunks.push(Buffer.from(chunk));
  }
  signal.throwIfAborted(); return Buffer.concat(chunks, count);
}
const json = (res, status, value) => res.writeHead(status, {...headers, 'Content-Type': 'application/json; charset=utf-8'})
  .end(JSON.stringify(value));

export function openWallpapers({db, owner}) {
  const {atomic, stamp} = privateStore({db, owner}, `
    CREATE TABLE IF NOT EXISTS qx_wallpaper_images(
      owner TEXT NOT NULL,id TEXT NOT NULL,title TEXT NOT NULL,
      width INTEGER NOT NULL,height INTEGER NOT NULL,created INTEGER NOT NULL,data BLOB NOT NULL,
      PRIMARY KEY(owner,id)) STRICT;
    CREATE TABLE IF NOT EXISTS qx_wallpaper_prefs(
      owner TEXT PRIMARY KEY,active TEXT,fit TEXT NOT NULL,shade TEXT NOT NULL) STRICT
  `);
  const list = db.prepare('SELECT id,title,width,height FROM qx_wallpaper_images WHERE owner=? ORDER BY created DESC,rowid DESC');
  const selection = db.prepare('SELECT active,fit,shade FROM qx_wallpaper_prefs WHERE owner=?');
  const save = db.prepare(`INSERT INTO qx_wallpaper_prefs(owner,active,fit,shade) VALUES(?,?,?,?)
    ON CONFLICT(owner) DO UPDATE SET active=excluded.active,fit=excluded.fit,shade=excluded.shade`);
  const item = db.prepare('SELECT data FROM qx_wallpaper_images WHERE owner=? AND id=?');
  const has = db.prepare('SELECT 1 FROM qx_wallpaper_images WHERE owner=? AND id=?');
  const insert = db.prepare('INSERT INTO qx_wallpaper_images VALUES(?,?,?,?,?,?,?)');
  const drop = db.prepare('DELETE FROM qx_wallpaper_images WHERE owner=? AND id=?');
  const preference = () => selection.get(owner) ?? defaults;
  const view = () => ({ ...preference(), items: list.all(owner), maxCount });
  return {
    view,
    image(id) {
      const row = knownId(id) && item.get(owner, id);
      requireValue(row, '该壁纸已移除。', 404);
      return Buffer.from(row.data);
    },
    add(title, data) {
      const [w, h] = dimensions(data, 'image/webp') ?? [];
      requireValue(data.length <= maxBytes && w>0 && h>0 && w <= 2560 && h <= 2560 && data.readUInt32LE(4) === data.length-8,
        '不能打开这份图片。请选择 PNG、JPEG 或 WebP。', 422);
      const id = sha(data);
      return atomic(() => {
        if (!has.get(owner, id)) {
          requireValue(list.all(owner).length<maxCount, '壁纸库已满，请先移除一张。', 409);
          insert.run(owner, id, title, w, h, stamp(), data);
        }
        const {fit, shade} = preference();
        save.run(owner, id, fit, shade); return view();
      });
    },
    change(action, {id, fit, shade}) {
      return atomic(() => {
        const s = preference();
        if (action === 'reset')save.run(owner, null, defaults.fit, defaults.shade);
        else if (action === 'view') {
          requireValue(options(fit, shade), '外观选项无效。');
          save.run(owner, s.active, fit, shade);
        } else {
          requireValue(knownId(id) && has.get(owner, id), '该壁纸已移除。', 404);
          if (action === 'select')save.run(owner, id, s.fit, s.shade);
          if (action === 'remove') {
            drop.run(owner, id);
            if (s.active === id)save.run(owner, null, s.fit, s.shade);
          }
        }
        return view();
      });
    }
  };
}

export function mountWallpaper(ctx, {library, trusted}) {
  ctx.web.api(route, async(req, res, {signal}) => {
    try {
      requireValue(req.method === 'POST' && req.headers.origin === 'http://'+req.headers.host, '请从本机千星打开。', 403);
      const session = await trusted();
      requireValue(session, '请从千星的本机私聊打开外观。', 403);
      const type = req.headers['content-type']?.split(';')[0].trim();
      if (type === 'image/webp') {
        requireValue(req.headers['x-qx-session'] === session, '会话已变化，请重新打开外观。', 409);
        const title = clean(decodeURIComponent(req.headers['x-qx-wallpaper-title'] ?? ''), 96);
        const data = await bytes(req, signal, maxBytes);
        requireValue(await trusted() === session, '会话已变化，请重新打开外观。', 409);
        signal.throwIfAborted();
        return json(res, 200, {session, ...library.add(title, data)});
      }
      requireValue(type === 'application/json', '请求格式无效。', 415);
      const body = JSON.parse((await bytes(req, signal, 4096)).toString('utf8'));
      const action = body?.action;
      requireValue(typeof action === 'string' && Object.hasOwn(actions, action), '外观操作无效。');
      fields(body, 'action', 'session', ...actions[action]);
      requireValue(await trusted() === session && (action === 'read' || body.session === session), '会话已变化，请重新打开外观。', 409);
      signal.throwIfAborted();
      if (action === 'read')return json(res, 200, {session, ...library.view()});
      if (action === 'image') {
        const data = library.image(body.id);
        return res.writeHead(200, {...headers, 'Content-Type': 'image/webp', 'Content-Length': data.length,
          'Content-Security-Policy': "default-src 'none'; sandbox"}).end(data);
      }
      return json(res, 200, {session, ...library.change(action, body)});
    } catch (error) {
      if (!signal.aborted && !res.writableEnded && !res.headersSent)
        return json(res, error.wallpaperStatus ?? 400, {error: error.wallpaperStatus ? error.message : '没有完成壁纸操作。'});
    }
  });
}
