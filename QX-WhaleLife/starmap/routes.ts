/** 挂载只读星图页面与归档投影 API，汇总记忆、日记、认识与纪要节点；不修改任何源数据，依赖 assets/vault 与 notebook。 */
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import { posix } from 'node:path';
import { listWorldArchives } from '../assets/world-import.mjs';
import { beijing } from '../assets/world-schema.mjs';
import { managedProgramFiles } from '../native-runtime/program-integrity.mjs';

const base = '/plugins/qx-life/starmap/';
const browserTypes = new Map([['.html', 'text/html'], ['.css', 'text/css'], ['.js', 'text/javascript']]);
const headers = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer'};
// 严格 CSP 禁止外链与内联脚本，防历史归档文本在星图页触发 XSS。
const security = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; media-src blob:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";
const key = (...value: unknown[]) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const trim = (s: unknown, n: number) => typeof s === 'string' ? s.trim().slice(0, n) : '';
const date = (s: unknown) => typeof s === 'string' && /^\d{4}-\d\d-\d\d/u.test(s) ? s.slice(0, 10) :
  typeof s === 'number' && Number.isFinite(s) && Math.abs(s) <= 864e13 ? beijing(s).slice(0, 10) : '';
const worldKey = /^(?:local|[a-f0-9]{64})$/u;
// The locator names one candidate; only the live source and current session can validate its revision.
type Origin = 'ledger'|'journal'|'diary'|'thought'|'asset';
type Ref = {origin: Origin, id: string, revision: string};
const refPattern = /^(ledger|journal|diary|thought|asset)\.([A-Za-z0-9_-]+)\.([a-f0-9]{64})$/u;
function reference(origin: Origin, id: string, revision: string) {
  return origin+'.'+Buffer.from(id).toString('base64url')+'.'+revision;
}
const textName = /\.(?:md|txt)$/iu;
const noteFile = /^(?:room\/)?note\.md$/iu;
const typeByPath = (path: string, archived: boolean) => {
  const parent = path.split('/').at(-2);
  if (parent === '认识')return 'wiki';
  if (parent === '日记')return 'diary';
  if (parent === '纪要')return 'notes';
  if (!archived)return '';
  if (/^(?:room\/)?认识\//iu.test(path))return 'wiki';
  if (/^diary\//iu.test(path))return 'diary';
  if (/^conversations\//iu.test(path))return 'memory';
  return noteFile.test(path) ? 'notes' : '';
};
const limits = {memory: 24, diary: 16, wiki: 64, notes: 24};
type StarmapKind = keyof typeof limits;
const kinds = Object.keys(limits) as StarmapKind[];
function reply(res: any, code: number, value: unknown) {
  res.writeHead(code, {...headers, 'Content-Type': 'application/json; charset=utf-8'});
  res.end(JSON.stringify(value));
}

function parseStarmapRequest(address: URL, action: string) {
  const token = address.searchParams.get('ref') ?? '';
  const parts = action === 'read.json' && token.length <= 4096 ? refPattern.exec(token) : null;
  const ref:Ref|undefined = parts ? {origin: parts[1] as Origin, id: Buffer.from(parts[2], 'base64url').toString('utf8'), revision: parts[3]} : undefined;
  const which = address.searchParams.get('world') ?? 'local';
  if (!worldKey.test(which) || (action === 'read.json' && !ref))return {error: '无效的世界或记忆。'};
  const parseNonNeg = (v: string|null) => v === null ? undefined : /^\d{1,7}$/u.test(v) ? Number(v) : NaN;
  const offset = parseNonNeg(address.searchParams.get('offset'));
  const limit = parseNonNeg(address.searchParams.get('limit'));
  const rawKind = address.searchParams.get('kind');
  const rawQuery = address.searchParams.get('q');
  if (Number.isNaN(offset) || Number.isNaN(limit) || (limit !== undefined && (limit<1 || limit>100)))return {error: '无效的分页参数。'};
  if (rawKind !== null && !kinds.includes(rawKind as StarmapKind))return {error: '无效的资料分类。'};
  if (rawQuery !== null && rawQuery.length>120)return {error: '检索词过长。'};
  return {
    which,
    ref,
    opts: action === 'read.json' ? {readOffset: offset ?? 0} : {offset: offset ?? 0, limit, kind: (rawKind as StarmapKind|null) ?? undefined, query: rawQuery ?? undefined},
  };
}

function parsePersonaMarkdown(body: string) {
  const extract = (h: string) => body.split(/^#{1,6}\s+/mu).find((x: string) => x.split('\n')[0]?.trim() === h)?.split('\n').slice(1).join('\n') ?? '';
  return {
    name: trim(extract('名字'), 80) || '千星',
    role: '已继承世界人设',
    summary: trim(extract('她是谁') || extract('我是谁'), 700),
    traits: ['性格', '说话方式', '愿景', '补充'].flatMap(label => {const value = trim(extract(label), 350); return value ? [[label, value]] : [];}),
  };
}

export function mountStarmap(ctx: any, {trusted, vault, notebook, review}: any) {
  function project(session: string, which: string, ref?: Ref, opts: {offset?: number, limit?: number, kind?: StarmapKind, query?: string, readOffset?: number} = {}) {
    const entries = vault.list();
    const archived = listWorldArchives(vault, entries);
    const selected = which === 'local' ? undefined : archived.find((entry: any) => entry.id === which);
    if (which !== 'local' && !selected)return null;
    const worlds = [{id: 'local', name: '本机私聊与笔记'}, ...archived.map(({id, name}: any) => ({id, name}))];
    const roots = new Map(archived.map((w: any) => [w.sourceId+'\0'+w.root.normalize('NFC').toLowerCase(), w.id]));
    const list = entries.filter((item: any) => {
      const dirs = item.name.normalize('NFC').toLowerCase().split('/');
      while (dirs.length) {
        dirs.pop();
        const id = roots.get(item.sourceId+'\0'+(dirs.length ? dirs.join('/')+'/' : ''));
        if (id)return id === which;
      }
      return which === 'local';
    });
    const rows:Record<StarmapKind, any[]> = {memory: [], diary: [], wiki: [], notes: []};
    const seen:Record<StarmapKind, number> = {memory: 0, diary: 0, wiki: 0, notes: 0};
    const projected = new Set<string>();
    let selectedBody:string|undefined;
    const offset = opts.offset ?? 0, filterKind = opts.kind, needle = opts.query ? opts.query.trim().toLowerCase() : '';
    const capacity = {...limits};
    if (opts.limit !== undefined)for (const k of kinds)capacity[k] = opts.limit;
    let partial = false, truncated = false;
    const add = (origin: Origin, kind: StarmapKind, id: string, title: string, day: string, body: string) => {
      if (ref && (ref.origin !== origin || ref.id !== id))return;
      if (!body || (filterKind && filterKind !== kind))return;
      if (needle && !title.toLowerCase().includes(needle) && !body.toLowerCase().includes(needle))return;
      const itemRef = key(session, which, kind, id, title, day, body);
      if (ref) {
        if (ref.revision === itemRef)selectedBody = body;
        return;
      }
      if (projected.has(itemRef))return;
      projected.add(itemRef);
      if (seen[kind]++<offset)return;
      if (rows[kind].length >= capacity[kind]) {truncated = true; return;}
      rows[kind].push({id: itemRef, ref: reference(origin, id, itemRef), title: trim(title, 80), date: day, text: trim(body, 320)});
    };
    let persona:{name: string, role: string, summary: string, traits: string[][]} = {name: '千星', role: '本机私聊', summary: '', traits: []};
    if (!selected) {
      if (!ref || ref.origin === 'ledger' || ref.origin === 'journal') {
        const {memories, journal} = review();
        if (opts.limit === undefined)capacity.diary += journal.entries.length;
        if (journal.nextBefore)truncated = true;
        for (const {day, text} of journal.entries)add('journal', 'diary', 'private-diary-'+day, '生活日记 · '+day, day, text);
        persona.summary = memories.filter((r: any) => r.kind === 'identity').slice(0, 2).map((r: any) => trim(r.text, 150)).join(' · ');
        for (const r of memories)add('ledger', 'memory', r.id, trim(r.text, 40), date(r.observedAt ?? r.createdAt), r.text);
      }
      const localIds = new Set(list.map((item: any) => item.id));
      const eligible = (asset: any) => localIds.has(asset.id) && !typeByPath(asset.name, false);
      for (const [kind, shelf] of [['diary', 'diary'], ['notes', 'thought']] as const) {
        if (filterKind && filterKind !== kind || ref && ref.origin !== shelf)continue;
        const addEntry = (r: any) => {
          if (r.status === 'unavailable') {partial = true; return;}
          if (r.assetId && !eligible({id: r.assetId, name: r.source}))return;
          add(shelf, kind, r.id, r.title, r.assetId ? date(r.title) : date(r.createdAt), r.body || r.title);
        };
        if (ref) {
          const entry = notebook.findEntry(shelf, ref.id, eligible);
          if (entry)addEntry(entry);
          continue;
        }
        // The notebook owns a 50-entry page; a graph page may span several of them.
        let cursor:number|null = 0;
        while (cursor !== null && seen[kind] <= offset+capacity[kind]) {
          const page:{items: any[], nextOffset: number|null} = notebook.view({
            kind: shelf, offset: cursor, limit: Math.min(50, offset+capacity[kind]+1-seen[kind]),
          });
          page.items.forEach(addEntry);
          cursor = page.nextOffset;
        }
        if (cursor !== null)truncated = true;
      }
    } else persona = {name: selected.name, role: '未导入人设', summary: '', traits: []};
    const depth = selected ? selected.root.split('/').length-1 : 0;
    for (const item of list.sort((a: any, b: any) => b.name.localeCompare(a.name))) {
      if (ref && (ref.origin !== 'asset' || ref.id.split(':', 1)[0] !== item.id))continue;
      const path = depth ? item.name.split('/').slice(depth).join('/') : item.name;
      if (!textName.test(path)) {
        if (selected && /^(?:archive\.sqlite(?:3)?|conversations\/[^/]+\.jsonl)$/iu.test(path))partial = true;
        continue;
      }
      const kind = typeByPath(path, !!selected) as StarmapKind|'';
      const isPersona = !ref && selected && path === 'persona.md';
      if (!kind && !isPersona || kind && filterKind && kind !== filterKind)continue;
      if (item.size>128*1024) {partial = true; continue;}
      let body;
      try {body = vault.read(item.id, 128*1024).toString('utf8');} catch {partial = true; continue;}
      if (isPersona)persona = parsePersonaMarkdown(body);
      else if (kind === 'notes' && noteFile.test(path)) {
        for (const [n, line] of body.split(/\r?\n/u).filter((x: string) => x.trim()).reverse().entries())
          add('asset', kind, item.id+':'+n, trim(line, 38), date(line.trim().replace(/^-\s+/u, '')), line);
      } else if (kind) {
        const leaf = path.split('/').at(-1)!.replace(/\.[^.]+$/u, '');
        add('asset', kind, item.id, leaf, date(leaf), body);
      }
    }
    if (ref) {
      if (selectedBody === undefined)return null;
      const start = Math.min(opts.readOffset ?? 0, selectedBody.length);
      return {content: selectedBody.slice(start, start+4000), nextOffset: start+4000<selectedBody.length ? start+4000 : null};
    }
    const nextOffsets = Object.fromEntries(kinds.map(k => [k, offset+rows[k].length<seen[k] ? offset+rows[k].length : null])) as Record<StarmapKind, number|null>;
    return {worlds, world: which, persona, ...rows, tools: [], truncated, pagination: {offset, totals: {...seen}, nextOffsets}, coverage: partial ? 'partial' : 'ready'};
  }

  for (const file of managedProgramFiles) {
    if (posix.dirname(file) !== 'starmap') continue;
    const mime = browserTypes.get(posix.extname(file));
    if (!mime) continue;

    const name = posix.basename(file);
    const resource = new URL(name, import.meta.url);
    const menu = name === 'starmap.html' ? { navigation: true, title: '千星·记忆星图' } : undefined;
    ctx.web.page(base + name, async (_req: any, res: any) => {
      if (!await trusted()) return reply(res, 403, { error: '请先选择千星的桌面私聊。' });
      const body = await readFile(resource);
      res.writeHead(200, { ...headers, 'Content-Type': mime + '; charset=utf-8', 'Content-Security-Policy': security });
      res.end(body);
    }, menu);
  }
  for (const action of ['data.json', 'read.json']) {
    ctx.web.page(base+action, async(req: any, res: any) => {
      const fetchSite = req.headers['sec-fetch-site'];
      if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none')return reply(res, 403, {error: '请在千星桌面打开。'});
      const parsed = parseStarmapRequest(new URL(req.url ?? '', 'http://localhost'), action);
      if ('error' in parsed)return reply(res, 400, {error: parsed.error});
      try {
        const session = await trusted();
        if (!session)return reply(res, 403, {error: '请选择千星的本机私聊。'});
        const value = project(session, parsed.which, parsed.ref, parsed.opts);
        if (!value)return reply(res, 404, {error: '记录已撤回或世界已变更，请刷新。'});
        reply(res, 200, value);
      } catch {
        if (!res.writableEnded)reply(res, 409, {error: '当前资料未读到，请刷新或返回本机世界。'});
      }
    });
  }
}
