/** 挂载本机生活资产、小屋存档、笔记、节律与相册/壁纸/星图 HTTP 路由；不处理聊天编排，底层存储委托 assets/* 与 starmap/routes。 */
import {createHash} from 'node:crypto';
import { mountStarmap } from './starmap/routes.ts';
import {readFile} from 'node:fs/promises';
import {openAssetVault, rescanHint} from './assets/vault.mjs';
import {IntakeError, risky} from './assets/asset-format.mjs';
import {transaction} from './assets/private-store.mjs';
import {openNotebook, notebookReadIssue} from './assets/notebook.mjs';
import {openRhythm} from './assets/rhythm.mjs';
import {readWorld, worldLinks, writeWorld} from './assets/world-import.mjs';
import {openGallery, mountGallery} from './assets/gallery.mjs';
import {openWallpapers, mountWallpaper} from './assets/wallpaper.mjs';
import {headers, sendJson as respond, ownerSession} from './life-routes.ts';

const PREFIX = '/plugins/qx-life/';
const owner = 'native-desktop-owner';
const kind = Object.freeze({json: 'application/json', binary: 'application/octet-stream'});
class ClientFault extends Error {code:number; constructor(code: number, message: string) {super(message); this.code = code;}}
function requireOrigin(req: any, content: string) {
  if (req.method !== 'POST')throw new ClientFault(405, '仅接受 POST。');
  // 校验同源 Origin，阻断跨站页面伪造本机资产写入请求。
  if (req.headers.origin && req.headers.origin !== 'http://'+req.headers.host)
    throw new ClientFault(403, '只接受本机控制台。');
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== content)
    throw new ClientFault(415, '请求内容类型不正确。');
}
async function readBytes(req: any, signal: AbortSignal, limit: number) {
  const announced = req.headers['content-length'];
  if (announced && (!/^\d+$/u.test(announced) || Number(announced)>limit))throw new ClientFault(413, '这份内容过大。');
  const chunks:Buffer[] = []; let n = 0;
  for await(const chunk of req) {
    signal.throwIfAborted();
    const bytes = Buffer.from(chunk);
    if ((n += bytes.length)>limit)throw new ClientFault(413, '这份内容过大。');
    chunks.push(bytes);
  }
  signal.throwIfAborted();
  return Buffer.concat(chunks, n);
}
const routes:Record<string, string[]> = {read: ['view', 'worldId', 'offset'], begin: ['sourceId', 'batchId'], seal: ['batchId', 'ids', 'partial'], confirm: ['batchId', 'digest', 'ids', 'confirmed'],
  cancel: ['batchId'], retract: ['batchId', 'confirmed'], world: ['worldId', 'offset'], worldWrite: ['change', 'remember'],
  notebook: ['query'], notebookSources: ['query'], notebookWrite: ['change'], inherit: ['change'], rhythmWrite: ['change']};
const gardenActions = new Map([
  ['sow', '你在虚拟菜圃里播了种'],
  ['water', '你给虚拟菜圃浇了水'],
  ['harvest', '你收获了虚拟菜圃里的作物'],
]);
const plain = (v: unknown) => v != null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;

export function openLifeAssets({dataRoot, world}: any) {
  const vault = openAssetVault(dataRoot, owner);
  const db = vault.db;
  let closed = false;
  let notebook:any, rhythm:any, findLabel:any, addLabel:any, gallery:any, wallpapers:any;
  const nativeState = (worldId?: string|null, offset = 0, allowMissing = false) => readWorld(vault, {db, owner, worldId, offset, allowMissing, now: Date.now()});
  function cottageSnapshot(worldId?: string) {
    const {cottage:c, revision} = readWorld(vault, {db, owner, worldId, roomOnly: true});
    if (!c)return null;
    return {revision, at: c.at, placeName: c.placeName, position: c.position, seed: c.seed, generator: c.generator, clockBehind: c.clockBehind,
      weather: c.weather.kind, changes: c.changes, crop: c.crop ? {name: c.crop.name, stage: c.crop.stage, thirsty: c.crop.thirsty} : null,
      laundry: c.laundry ? {dry: c.laundry.dry} : null, pot: c.pot ? {ready: c.pot.ready} : null};
  }
  try {
    db.exec('CREATE TABLE IF NOT EXISTS qx_asset_origin_label(owner TEXT NOT NULL,sourceId TEXT NOT NULL,label TEXT NOT NULL,PRIMARY KEY(owner,sourceId)) STRICT');
    findLabel = db.prepare('SELECT label FROM qx_asset_origin_label WHERE owner=? AND sourceId=?');
    addLabel = db.prepare('INSERT OR IGNORE INTO qx_asset_origin_label(owner,sourceId,label) VALUES(?,?,?)');
    notebook = openNotebook({db, vault});
    rhythm = openRhythm({db});
    wallpapers = openWallpapers({db, owner});
    gallery = openGallery({db, owner, vault, *links(kind: string|undefined, entries: any[]) {
      if (kind !== 'experience')for (const {id, title} of notebook.diaryIndex())yield {kind: 'diary', id, title};
      for (const entry of worldLinks(vault, kind, entries)) {
        const {id, title} = entry;
        const utc = 'utc' in entry ? entry.utc : undefined;
        const date = 'date' in entry ? entry.date : undefined;
        const beijing = 'beijing' in entry ? entry.beijing : undefined;
        yield {kind: utc ? 'experience' : 'diary', id, title, date: date ?? beijing?.slice(0, 10), utc};
      }
    }});
  } catch (e) {vault.close(); throw e;}
  const batches = () => vault.batches().map((b: any) => ({...b, label: findLabel.get(owner, b.sourceId)?.label ?? b.sourceId}));

  const shelf = () => {
    const data = world.snapshot();
    return {state: data.state, pending: data.activities.filter((r: any) => ['scheduled', 'due', 'missed'].includes(r.state)).slice(0, 6)
      .map(({title, dueAt, state}: any) => ({title, dueAt, state}))};
  };
  const activeKinds = db.prepare('SELECT kind,count(*) n FROM ax_active WHERE owner=? GROUP BY kind');
  function chatSummary() {
    const counts = Object.fromEntries(activeKinds.all(owner).map(({kind, n}: any) => [kind, n]));
    let letters: number | string;
    let cottageAvailable: boolean | string;
    try {
      letters = notebook.letterShelf().count;
    } catch {
      letters = '暂不可读';
    }
    try {
      cottageAvailable = Boolean(cottageSnapshot());
    } catch {
      cottageAvailable = '暂不可读';
    }
    return {类别: '本机生活资产（可用条目统计，不是读过原文）',
      条目: Object.values(counts).reduce((sum: number, n: any) => sum+n, 0),
      图片: counts.image ?? 0, 声音: counts.audio ?? 0, 文本与结构化资料: (counts.markdown ?? 0)+(counts.json ?? 0)+(counts.jsonl ?? 0),
      私人信件: letters, 小屋档案: cottageAvailable, 查看: '千星·生活资产'};
  }
  return {vault, db, notebook, rhythmStore: rhythm, findLabel, addLabel, gallery, wallpapers, nativeState, batches, shelf,
    close() {closed = true; vault.close();},
    chatSummary, letterShelf: notebook.letterShelf,
    readLetter: (ordinal: number, pin?: any) => notebook.view({kind: 'letter', offset: ordinal-1, limit: 1}, pin).items[0],
    notebookRead: (query: any = {}) => notebook.view(query),
    notebookSources: (query: any = {}) => notebook.sources(query),
    galleryList: (query: any = {}) => gallery.list(query),
    galleryRead: (id: string) => gallery.get(id),
    galleryOriginal: (id: string, ref: any) => gallery.original({id, ref}),
    roomStatus() {
      const { cottage, worlds } = readWorld(vault, { db, owner, roomOnly: true });
      const status = { garden: null, plant: null, kitchen: null } as {
        garden: string | null;
        plant: { stage: string; growth: number; appearance: object } | null;
        kitchen: string | null;
      };
      if (worlds.length !== 1 || !cottage || cottage.clockBehind) return status;
      const { crop, pot } = cottage;
      status.garden = 'empty';
      if (crop) {
        status.garden = crop.thirsty ? 'thirsty' : crop.stage;
        status.plant = { stage: crop.stage, growth: Math.floor(crop.growth * 60), appearance: crop.appearance };
      }
      if (pot) status.kitchen = pot.ready ? 'ready' : 'cooking';
      return status;
    },
    cottageSnapshot, rhythm: () => rhythm.view(), tick(info = world.snapshot()) {
      if (closed)return;
      return rhythm.tick({available: info.state === 'available', pending: info.activities.filter((x: any) => x.state === 'due').length});
    }};
}

export function mountLifeAssetRoutes(ctx: any, assets: any, {ownerMemory, previousIdeas, starReview, onChanged, recordActivity}: any) {
  const {vault, db, notebook, rhythmStore:rhythm, findLabel, addLabel, gallery, wallpapers, nativeState, batches, shelf,
    chatSummary, cottageSnapshot, tick} = assets;
  const trusted = () => ownerSession(ctx);
  const guard = async(session: string, signal: AbortSignal) => {
    if (!session || session !== await trusted())throw new ClientFault(409, '会话已切换，请回到千星私聊再继续。');
    signal.throwIfAborted();
  };
  mountWallpaper(ctx, {library: wallpapers, trusted});
  mountStarmap(ctx, {trusted, vault, notebook, review: starReview});
  mountGallery(ctx, {gallery, trusted});
  const uploads = new Set<string>();
  ctx.web.api(PREFIX+'assets-state', async(req: any, res: any, {signal}: any) => {
    let action:string|undefined;
    try {
      requireOrigin(req, kind.json);
      const v = JSON.parse((await readBytes(req, signal, 2*1024*1024)).toString('utf8'));
      if (!plain(v) || typeof v.action !== 'string' || !Object.hasOwn(routes, v.action) ||
        Object.keys(v).some(k => !['action', 'session', ...routes[v.action]].includes(k)))throw new ClientFault(400, '请求无效。');
      action = v.action;
      const session = await trusted();
      if (!session)throw new ClientFault(403, '请选择千星的桌面私聊。');
      signal.throwIfAborted();
      const selected = v.worldId !== undefined || v.offset !== undefined;
      if (v.session !== session && (v.action !== 'read' || selected))
        return respond(res, 409, {error: '会话已切换，请刷新页面。', ...(v.action === 'read' ? {reason: 'session-changed'} : {})});
      if (v.action === 'read') {
        if (v.view === 'rhythm' && !selected) return respond(res, 200, { session, rhythm: rhythm.view() });
        if (v.view === 'garden' || v.view === 'kitchen') {
          return respond(res, 200, { session, world: nativeState(v.worldId, v.offset ?? 0, true) });
        }
        if (v.view === 'batches' && !selected)return respond(res, 200, {session, batches: batches()});
        if (v.view !== undefined)throw new ClientFault(400, '读取范围无效。');
        const brain = ownerMemory?.();
        return respond(res, 200, {session, batches: batches(), world: nativeState(v.worldId, v.offset ?? 0, true), life: shelf(), rhythm: rhythm.view(),
          pendingMemory: brain?.pending ?? null, memory: brain ?? null, assets: chatSummary(), previousIdeas: previousIdeas?.(session) ?? []});
      }
      if ((v.action === 'begin' || v.action === 'seal') && uploads.has(v.batchId))
        throw new ClientFault(429, '该批次有文件正在上传，请先等待。');
      switch (v.action) {
        case 'begin':{
          if (v.batchId !== undefined)return respond(res, 200, vault.resume(v.batchId));
          if (v.sourceId != null && typeof v.sourceId !== 'string')throw new ClientFault(400, '资料别名格式无效。');
          const label = (v.sourceId ?? '浏览器文件夹').trim().normalize('NFC');
          if (!/^[\p{L}\p{N}][\p{L}\p{N}._ -]{0,79}$/u.test(label) ||
            risky(label) || /(?:^|\s)(?:sk-|gh[pousr]_|AKIA|Bearer\b)/iu.test(label))
            throw new ClientFault(400, '请用简短的资料别名，不要填写文件路径。');
          const sourceId = 'dir-'+createHash('sha256').update(label).digest('hex');
          const result = transaction(db, () => {
            addLabel.run(owner, sourceId, label);
            return vault.begin(sourceId);
          });
          return respond(res, 200, result);
        }
        case 'seal':return respond(res, 200, vault.seal(v.batchId, {scanned: v.ids, readOnly: v.ids === undefined && v.partial !== true}));
        case 'cancel':return respond(res, 200, {result: vault.cancel(v.batchId)});
        case 'confirm':{
          if (v.confirmed !== true)throw new ClientFault(400, '请在预览后确认本次继承。');
          const receipt = vault.confirm(v.batchId, v.digest, v.ids);
          onChanged?.();
          return respond(res, 200, {receipt});
        }
        case 'retract':{
          if (v.confirmed !== true)throw new ClientFault(400, '请确认撤回这一批资产。原始源目录不会改动。');
          const receipt = vault.retract(v.batchId);
          onChanged?.();
          return respond(res, 200, {receipt});
        }
        case 'world':return respond(res, 200, {world: nativeState(v.worldId, v.offset ?? 0)});
        case 'worldWrite':{
          const description = gardenActions.get(v.change?.action);
          if (v.remember !== undefined && (v.remember !== true || !description)) {
            throw new ClientFault(400, '仅支持记住本次播种、浇水或收获。');
          }
          const now = Date.now();
          const next = writeWorld(vault, v.change, { db, owner, now });
          const evidenceSaved = v.remember
            ? recordActivity(session, 'garden-' + next.revision, now, description)
            : undefined;
          onChanged?.();
          return respond(res, 200, { world: next, evidenceSaved });
        }
        case 'notebook':return respond(res, 200, notebook.view(v.query));
        case 'notebookSources':return respond(res, 200, notebook.sources(v.query));
        case 'notebookWrite':{
          const next = notebook.write(v.change);
          onChanged?.();
          return respond(res, 200, next);
        }
        case 'inherit':{
          const next = notebook.inherit(v.change);
          onChanged?.();
          return respond(res, 200, next);
        }
        case 'rhythmWrite':rhythm.write(v.change); return respond(res, 200, {rhythm: rhythm.view()});
      }
    } catch (error:any) {
      if (signal.aborted || res.writableEnded)return;
      if (error?.code === 'ERR_SQLITE_ERROR' && action && ['read', 'world', 'notebook', 'notebookSources'].includes(action))
        return respond(res, 503, {error: '本机生活资产库暂时不能读取。请重试；这不代表原档已丢失。'});
      const noteIssue = action && ['notebook', 'notebookWrite', 'inherit'].includes(action) ? notebookReadIssue(error) : null;
      if (noteIssue)return respond(res, 409, {error: noteIssue.message});
      return respond(res, error instanceof ClientFault ? error.code : error instanceof SyntaxError ? 400 : 409,
        {error: error instanceof ClientFault ? error.message : error instanceof IntakeError && error.code === 'source-changed' ? rescanHint :
          '没有完成操作。请重新打开当前页面，核对批次、文件或记录版本再试。'});
    }
  });
  ctx.web.api(PREFIX+'assets-file', async(req: any, res: any, {signal}: any) => {
    let acquired:string|null = null;
    try {
      requireOrigin(req, kind.binary);
      const {headers:h} = req;
      const session = h['x-qx-session'], batchId = h['x-qx-batch'], encoded = h['x-qx-name'];
      if (typeof session !== 'string' || typeof batchId !== 'string' || typeof encoded !== 'string' || encoded.length>5000)
        throw new ClientFault(400, '没有有效的批次或文件名。');
      await guard(session, signal);
      if (uploads.size >= 2 || uploads.has(batchId))throw new ClientFault(429, '该批次有文件正在上传，请先等待。');
      uploads.add(batchId); acquired = batchId;
      let name:string;
      try {name = decodeURIComponent(encoded);} catch {throw new ClientFault(400, '文件名无效。');}
      const bytes = await readBytes(req, signal, 64*1024*1024);
      await guard(session, signal);
      respond(res, 200, vault.append(batchId, {name, bytes}));
    } catch (error:any) {
      if (signal.aborted || res.writableEnded)return;
      return respond(res, error instanceof ClientFault ? error.code : 409,
        {error: error instanceof ClientFault ? error.message : error instanceof IntakeError && error.code === 'source-conflict' ? rescanHint :
          '没有暂存该文件。可保留已上传部分，或取消这次预览。'});
    } finally {if (acquired)uploads.delete(acquired);}
  });
  ctx.web.page(PREFIX+'portrait-gallery', async(_req: any, res: any) => {
    if (!await trusted())return respond(res, 403, {error: '请选择千星的本机私聊。'});
    res.writeHead(302, {...headers, Location: PREFIX+'assets.html#gallery'}).end();
  }, {title: '从相册选择头像'});
  for (const [name, mime] of [
    ['assets.html', 'text/html'], ['assets.js', 'text/javascript'], ['assets.css', 'text/css'],
    ['gallery-ui.js', 'text/javascript'], ['portrait-ui.js', 'text/javascript'],
    ['wallpaper-ui.js', 'text/javascript'], ['notebook-ui.js', 'text/javascript'],
    ['personal-files-ui.js', 'text/javascript'], ['assets-dom.js', 'text/javascript'], ['cottage-ui.js', 'text/javascript'],
    ['cottage-persona.png', 'image/png'], ['cottage-walk.png', 'image/png'], ['cottage-poses.png', 'image/png'],
  ]) {
    ctx.web.page(PREFIX+name, async(_req: any, res: any) => {
      if (!await trusted()) {res.writeHead(403, headers); return res.end('请选择千星的私人会话。');}
      const content = await readFile(new URL(name, import.meta.url));
      res.writeHead(200, {...headers, 'Content-Type': mime === 'image/png' ? mime : mime+'; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' blob: data:; media-src blob:; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"});
      res.end(content);
    }, name === 'assets.html' ? {navigation: true, title: '生活资产'} : undefined);
  }
}
