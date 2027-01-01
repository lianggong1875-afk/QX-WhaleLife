/** 千星本地绘画法典目录的原子迁移校验与只读读取器；拒绝符号链接与覆盖已有不同版本法典，不发起网络请求。 */
import {createHash} from 'node:crypto';
import {lstat, readdir, readFile, realpath, mkdtemp, mkdir, rename, rm, writeFile} from 'node:fs/promises';
import {dirname, basename, isAbsolute, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export const libraryDirectory = 'qx-novel-library-v1';
const decode = new TextDecoder('utf-8', {fatal: true, ignoreBOM: false});
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const ordinary = async path => {
  if (!isAbsolute(path) || (process.platform === 'win32' && !/^[a-z]:[\\/]/iu.test(path)))throw Error('必须使用本机绝对目录');
  const abs = resolve(path), stat = await lstat(abs), target = await realpath(abs);
  const same = process.platform === 'win32' ? abs.toLowerCase() === target.toLowerCase() : abs === target;
  if (!same || !stat.isDirectory() || stat.isSymbolicLink())throw Error('不是普通本机目录');
  return target;
};
const leaf = s => typeof s === 'string' && /^[\p{L}\p{N}\p{M}_.（）()& -]{1,120}$/u.test(s) && s !== '.' && s !== '..' && !s.endsWith('.');
const named = async (root, path, limit = 8*1024*1024) => {
  const parts = path.split('/');
  if (!parts.every(leaf))throw Error('无效的法典文件名');
  const filename = join(root, ...parts), stat = await lstat(filename);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size>limit)throw Error('法典不是普通文件或太大');
  const abs = await realpath(filename);
  if ((process.platform === 'win32' ? abs.toLowerCase() : abs) !== (process.platform === 'win32' ? filename.toLowerCase() : filename))throw Error('法典文件超出所选目录');
  const bytes = await readFile(filename);
  if (bytes.length !== stat.size)throw Error('法典在读取中发生变化');
  return bytes;
};
const data = b => JSON.parse(decode.decode(b));
function groupRows(value) {
  const items = value?.items ?? (Array.isArray(value?.categories) ? value.categories.flatMap(category =>
    Array.isArray(category.entries) ? category.entries.map(item => ({...item, sub: category.name})) : []) : null);
  if (!Array.isArray(items) || items.some(i => !i || typeof i.title !== 'string' || typeof i.tags !== 'string'))
    throw Error('法典条目格式不符');
  return items;
}
/** @param {string} source @param {string} target @param {{apply?: boolean, expected?: string, stillOwner?: () => Promise<boolean>|boolean}} [options] */
export async function migrateNovelLibrary(source, target, {apply = false, expected, stillOwner} = {}) {
  const from = await ordinary(source), to = await ordinary(target), destination = join(to, libraryDirectory);
  if (decode.decode(await named(to, 'native-runtime.format', 256)).trim() !== 'QX_WHALELIFE_NATIVE_HOST_V1')throw Error('请选择已经初始化的千星数据目录');
  if (from === to || from === destination)throw Error('旧法典目录和千星资料目录不能同一路径');
  const dir = await ordinary(join(from, 'codex'));
  const initial = await named(from, 'library.json', 1024*1024), presets = data(initial);
  if (![presets.styles, presets.characters, presets.templates].every(Array.isArray) ||
     [...presets.styles, ...presets.characters].some(a => !a || typeof a.name !== 'string' || typeof a.tags !== 'string'))throw Error('旧素材条目格式不符');
  const files = new Map([['library.json', initial]]), groups = [];
  const codexNames = await readdir(dir);
  const main = await named(from, 'codex/index.json'), tags = await named(from, 'codex/tags.json');
  files.set('codex/index.json', main); files.set('codex/tags.json', tags);
  const catalog = data(main), words = data(tags);
  if (!Array.isArray(catalog.groups) || !Array.isArray(words.items))throw Error('法典索引格式不符');
  for (const {slug} of catalog.groups) {
    if (!leaf(slug) || ['index', 'index-r18', 'tags'].includes(slug))throw Error('分类文件名不符');
    const path = 'codex/'+slug+'.json';
    files.set(path, await named(from, path));
  }
  for (const name of ['08-画师词典.json', 'index-r18.json']) {
    if (codexNames.includes(name))files.set('codex/'+name, await named(from, 'codex/'+name));
  }
  const seen = new Set();
  for (const {slug, name, count} of catalog.groups) {
    const path = 'codex/'+slug+'.json', raw = files.get(path);
    if (!raw || seen.has(path) || !leaf(slug) || typeof name !== 'string' || !Number.isSafeInteger(count))throw Error('分类索引未对应原文件');
    if (groupRows(data(raw)).length !== count)throw Error('分类索引数量与原件不一致');
    seen.add(path);
    groups.push({path, name, count, primary: true});
  }
  for (const [path, raw] of files) {
    if (!path.startsWith('codex/') || seen.has(path) || /\/(?:index(?:-r18)?|tags)\.json$/.test(path))continue;
    const value = data(raw);
    if (Array.isArray(value?.items) || Array.isArray(value?.categories)) {
      const items = groupRows(value);
      groups.push({path, name: String(value.group ?? basename(path, '.json')), count: items.length, primary: false});
    }
  }
  let names = [];
  try {const templateDir = await ordinary(join(from, 'templates')); names = await readdir(templateDir)}
  catch (e) {if (e.code !== 'ENOENT')throw e}
  for (const name of ['bread.json', 'SUMMARY.md'].filter(s => names.includes(s))) {
    files.set('templates/'+name, await named(from, 'templates/'+name, 1024*1024));
  }
  const entries = [...files].map(([path, bytes]) => ({path, bytes: bytes.length, sha256: sha(bytes)}));
  const manifest = {schema: 1, groups, entries, counts: {styles: presets.styles.length, characters: presets.characters.length,
    presets: presets.templates.length, templateFiles: entries.filter(x => x.path.startsWith('templates/')).length,
    codex: catalog.total, supplemental: groups.filter(x => !x.primary).reduce((n, g) => n+g.count, 0),
    tags: words.items.length}, digest: sha(JSON.stringify([entries, groups]))};
  if (expected !== undefined && expected !== manifest.digest)throw Error('旧资料在确认前有变化，请重新预览');
  if (!apply)return {applied: false, counts: manifest.counts, digest: manifest.digest, files: entries.length};
  try {
    await ordinary(destination);
    const prev = data(await named(destination, 'manifest.json', 64*1024));
    if (prev.digest !== manifest.digest)throw Error('千星已有不同版本的法典；保留原库，没有覆盖');
    for (const entry of entries)if (sha(await named(destination, entry.path)) !== entry.sha256)throw Error('千星现有法典的校验不符');
    return {applied: true, reused: true, counts: manifest.counts, digest: manifest.digest, files: entries.length};
  } catch (e) {if (e.code !== 'ENOENT')throw e; const prior = await lstat(destination).catch(() => null); if (prior)throw Error('已有法典目录不完整，没有覆盖')}
  const temp = await mkdtemp(join(to, '.qx-novel-copy-'));
  try {
    for (const [path, bytes] of files) {
      const dest = join(temp, ...path.split('/')); await mkdir(dirname(dest), {recursive: true, mode: 0o700});
      await writeFile(dest, bytes, {flag: 'wx', mode: 0o600});
      if (sha(await named(temp, path)) !== sha(bytes))throw Error('法典入库字节校验失败');
    }
    await writeFile(join(temp, 'manifest.json'), JSON.stringify(manifest), {flag: 'wx', mode: 0o600});
    if (stillOwner && !await stillOwner())throw Error('会话已切换，没有写入旧资料');
    await rename(temp, destination);
  } finally {
    const safe = await realpath(temp).catch(() => null);
    if (safe && dirname(safe) === to && /^\.qx-novel-copy-[a-zA-Z0-9]+$/.test(basename(safe)))await rm(safe, {recursive: true, force: true});
  }
  return {applied: true, reused: false, counts: manifest.counts, digest: manifest.digest, files: entries.length};
}

const norm = s => String(s ?? '').normalize('NFKC').toLocaleLowerCase('zh-CN').trim();
const small = (x, limit) => String(x ?? '').slice(0, limit);
export function openNovelLibrary(dataRoot) {
  const root = join(dataRoot, libraryDirectory); let cached;
  async function file(path, entry) {
    const p = join(root, path), st = await lstat(p);
    const key = [path, st.mtimeMs, st.size, entry?.sha256 ?? ''].join('|');
    if (cached?.key === key)return cached.value;
    const bytes = await named(root, path);
    if (entry && sha(bytes) !== entry.sha256)throw Error('法典校验不符，请从资料管理核对');
    const value = path.endsWith('.json') ? data(bytes) : decode.decode(bytes);
    cached = {key, value};
    return value;
  }
  async function manifest() {
    try {await ordinary(root); const m = data(await named(root, 'manifest.json', 64*1024)); if (m.schema !== 1 || !Array.isArray(m.entries))throw Error('无效的资料清单'); return m}
    catch (e) {if (e.code === 'ENOENT')return null; throw e}
  }
  function meta(m) {return {available: !!m, groups: m?.groups.map((g, i) => ({id: String(i), name: g.name, count: g.count, primary: g.primary})) ?? [], counts: m?.counts ?? null}}
  async function select(m, kind, group) {
    const entry = p => {const it = m.entries.find(e => e.path === p); if (!it)throw Error('没有这份资料'); return it};
    if (['styles', 'characters', 'presets'].includes(kind)) {
      const old = await file('library.json', entry('library.json'));
      return (kind === 'presets' ? old.templates : old[kind]).map((r, i) => ({i, title: r.name, id: r.id, text: kind === 'presets' ? r.body : r.tags, note: r.note || ''}));
    }
    if (kind === 'templates') {
      return m.entries.filter(e => e.path.startsWith('templates/')).map((e, i) => ({i, title: basename(e.path), file: e}));
    }
    if (kind === 'tags') {
      return (await file('codex/tags.json', entry('codex/tags.json'))).items.map((r, i) => ({i, title: r.tag, text: r.tag, note: r.count ? String(r.count) : ''}));
    }
    if (kind === 'codex') {
      const chosen = /^[0-9]{1,3}$/.test(group ?? '') ? m.groups[Number(group)] : null;
      if (!chosen)throw Error('请选择一个法典分类');
      return groupRows(await file(chosen.path, entry(chosen.path))).map((r, i) => ({i, title: r.title, text: r.tags, note: r.sub || ''}));
    }
    throw Error('未知的素材类型');
  }
  return {
    async compose(draft, styleId) {
      const m = await manifest();
      if (!m)return draft;
      const entry = m.entries.find(e => e.path === 'library.json');
      const presets = await file('library.json', entry);
      const input = String(draft.prompt ?? '');
      const chars = [], used = new Set();
      let prompt = input.replace(/@([^\s,，。@]+)/gu, (old, name) => {
        const row = presets.characters.find(x => x.name === name);
        if (!row?.tags.trim())return old;
        if (!used.has(name)) {used.add(name); chars.push(row.tags.trim().replace(/\s+/gu, ' '));}
        return '';
      });
      const wantedStyle = styleId === null ? undefined : styleId ?? presets.activeStyleId;
      const style = wantedStyle != null ? presets.styles.find(x => x.id === wantedStyle) : undefined;
      if (used.size)prompt = prompt.replace(/(?:,\s*){2,}/gu, ', ').replace(/^[\s,]+|[\s,]+$/gu, '');
      const styleTags = style?.tags?.trim().replace(/\s+/gu, ' ');
      if (styleTags)prompt = prompt ? styleTags+', '+prompt : styleTags;
      if (prompt.length>2400)throw Error('合成后的主提示词超过 2400 字，请缩短画面描述或更换画风。');
      const selected = [...new Set([...(draft.characters ?? []), ...chars])];
      return {...draft, prompt, ...(selected.length ? {characters: selected} : {})};
    },
    async view(input) {
      const m = await manifest();
      if (input.action === 'catalog')return meta(m);
      if (!m)throw Error('还没有导入法典和素材');
      const rows = await select(m, input.kind, input.group);
      if (input.action === 'catalogItem') {
        if (!Number.isSafeInteger(input.item) || input.item<0 || !rows[input.item])throw Error('找不到这一条');
        const r = rows[input.item];
        const value = r.file ? await file(r.file.path, r.file) : r.text;
        return {title: small(r.title, 220), note: small(r.note, 1200), id: r.id, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2), kind: input.kind};
      }
      const q = norm(input.query);
      if (q.length>100)throw Error('关键词太长');
      const offset = input.offset ?? 0;
      if (!Number.isSafeInteger(offset) || offset<0 || offset>100000)throw Error('无效页码');
      const hits = q ? rows.filter(r => norm(r.title).includes(q) || (input.kind !== 'tags' && (norm(r.note).includes(q) || norm(r.text).includes(q)))) : rows;
      return {total: hits.length, offset, items: hits.slice(offset, offset+16).map(r => ({id: r.i, title: small(r.title, 145), hint: small(r.note || r.text, 120)}))};
    }
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [source, target, flag] = process.argv.slice(2);
  if (!source || !target || !['--preview', '--apply'].includes(flag)) {console.error('用法：node services/novel/novel-library.mjs <旧 NovelAI 资料根> <千星数据根> --preview|--apply'); process.exitCode = 2;}
  else try {console.log(JSON.stringify(await migrateNovelLibrary(source, target, {apply: flag === '--apply'})));} catch (e) {console.error(e.message); process.exitCode = 1;}
}
