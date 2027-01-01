/** 受信任本机目录扫描与外部 SQLite 只读白名单投影；绝不直接挂载未知数据库或保存触发器/可执行 schema，依赖 asset-format.mjs 与 gallery-media.mjs。 */
// Trusted local picker/CLI only. Never attach arbitrary files to the QX database.
// A single SQLite read transaction pins the source. Only a projection of reviewed
// base tables is emitted. No SQLite page, executable schema or trigger is stored.
import {DatabaseSync} from 'node:sqlite';
import {closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync} from 'node:fs';
import {isAbsolute, join, parse, relative, resolve, sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {MiB, maxBatch, maxFile, maxCount, acceptFile, cleanJSON, fileFormat, safeName, privateKey, risky, sha, IntakeError, reject} from './asset-format.mjs';
import {dimensions} from './gallery-media.mjs';

const same = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const stat = path => lstatSync(path, {throwIfNoEntry: false, bigint: true});
export const sameFile = (a, b) => a && b && a.ino === b.ino && a.dev === b.dev;
export const unchanged = (a, b) => sameFile(a, b) && a.size === b.size && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs;
function unsafeLocal(path) {
  return typeof path !== 'string' || !isAbsolute(path) || /^[\\/]{2}/u.test(path) || path.includes('\0') ||
    (process.platform === 'win32' && (!/^[A-Za-z]:[\\/]/u.test(path) || path.slice(2).includes(':')));
}
function localDir(path) {
  const st = stat(path);
  if (!st?.isDirectory() || st.isSymbolicLink() || !same(realpathSync.native(path), path))reject('unsafe-directory');
  return st;
}
export function localDirectory(path, create = false) {
  if (unsafeLocal(path))reject('not-local-directory');
  const root = resolve(path);
  let current = parse(root).root;
  if (current === root)reject('unsafe-directory');
  for (const piece of relative(current, root).split(sep)) {
    current = join(current, piece);
    if (create && !stat(current)) {
      try {mkdirSync(current, {mode: 0o700});}
      catch (e) {if (e.code !== 'EEXIST')throw e;}
    }
    localDir(current);
  }
  return root;
}
export function localFile(path) {
  const info = stat(path);
  if (!info?.isFile() || info.isSymbolicLink() || info.nlink !== 1n || !same(realpathSync.native(path), path))reject('unsafe-file');
  return info;
}
const contains = (dir, file) => {
  const r = relative(dir, file);
  return !r || (!isAbsolute(r) && r !== '..' && !r.startsWith('..'+sep));
};
export function assertSeparate(source, target) {
  if (contains(source, target) || contains(target, source))reject('source-overlap');
}
function loadBytes(path, st) {
  if (st.size<1 || st.size>maxFile)reject('invalid-size');
  // 使用 O_NOFOLLOW 与 O_NONBLOCK 打开源文件，阻断符号链接跳转和命名管道阻塞。
  const fd = openSync(path, constants.O_RDONLY|(constants.O_NOFOLLOW ?? 0)|(constants.O_NONBLOCK ?? 0));
  try {
    if (!unchanged(st, fstatSync(fd, {bigint: true})))reject('changed-source');
    const b = Buffer.alloc(Number(st.size));
    let p = 0;
    while (p<b.length) {
      const n = readSync(fd, b, p, b.length-p, p);
      if (!n)reject('changed-source');
      p += n;
    }
    if (!unchanged(st, fstatSync(fd, {bigint: true})) || !unchanged(st, localFile(path)))reject('changed-source');
    return b;
  } finally {closeSync(fd);}
}

const photoTypes = new Map([['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/gif', 'gif'], ['image/webp', 'webp']]);
function* exportPhotos(db, name) {
  if (db.prepare('PRAGMA user_version').get().user_version !== 1)reject('unknown-album-version');
  const cols = db.prepare('PRAGMA table_xinfo(photos)').all();
  if (cols.some(c => c.hidden) || cols.map(c => c.name).join(',') !== 'id,savedAt,attachmentId,ref,description,tags,data')reject('unknown-album-schema');
  const photos = [], seen = new Set();
  const invalid = db.prepare('SELECT 1 FROM photos WHERE typeof(data)<>\'blob\' OR length(data)>20971520 OR length(id)>140 OR length(savedAt)>100 OR length(attachmentId)>200 OR length(ref)>65536 OR length(description)>500 OR length(tags)>65536 LIMIT 1').get();
  if (invalid)reject('invalid-album');
  let indexBytes = 0;
  for (const row of db.prepare('SELECT id,savedAt,attachmentId,ref,description,tags,data FROM photos ORDER BY rowid DESC').iterate()) {
    if (photos.length >= maxCount)reject('batch-limit');
    const {id, savedAt, description, data, attachmentId} = row;
    const ref = JSON.parse(row.ref), tags = JSON.parse(row.tags), ext = photoTypes.get(ref?.mediaType);
    if (!ref || typeof ref !== 'object' || typeof id !== 'string' || !/^photo-[a-z0-9-]{1,128}$/iu.test(id) || seen.has(id.toLowerCase()) ||
      !Number.isFinite(Date.parse(savedAt)) || !ext || typeof attachmentId !== 'string' || !attachmentId ||
      attachmentId !== ref.attachmentId || risky(attachmentId) || typeof description !== 'string' || risky(description) ||
      !Array.isArray(tags) || tags.length>8 || tags.some(t => typeof t !== 'string' || t.length>40 || risky(t)) ||
      data.length !== ref.bytes)reject('invalid-album');
    seen.add(id.toLowerCase());
    const file = id+'.'+ext;
    const entry = acceptFile({name: name+'/'+file, bytes: data, mime: ref.mediaType});
    const [width, height] = dimensions(entry.bytes, entry.mime);
    if (width !== ref.width || height !== ref.height)reject('invalid-album-geometry');
    const attachment = {attachmentId, mediaType: entry.mime, width, height, bytes: entry.bytes.length, sha256: sha(entry.bytes)};
    const photo = {id, savedAt, file, description, tags, attachment};
    indexBytes += Buffer.byteLength(JSON.stringify(photo))+1;
    if (indexBytes>8*MiB-128)reject('album-index-too-large');
    photos.push(photo);
    yield entry;
  }
  yield acceptFile({name: name+'/index.json', bytes: Buffer.from(JSON.stringify({version: 1, photos}))});
}
const safeTables = /^(?:records|diary|diaries|journal|entries|notes|memories|memory|events|activities|wakes|plants|promises|artworks|albums|drafts|interests|wishes|letters|albums_meta)$/iu;
const safeColumn = /^(?:id|recordId|sequence|seq|time|createdAt|updatedAt|created_at|updated_at|occurredAt|day|date|timeZone|title|body|text|note|line|content|tags|summary|name|value|type|state|status|category|description|data|source|version|retiredAt|origin|start|end|timestamp|metadata|hash|startedAt|duration|activity|variety|plantedAt|crop|finishedAt|file|artworkId)$/iu;
function exportTables(db, name, tables) {
  let bytes = 0, count = 0;
  const out = Object.create(null);
  for (const table of tables) {
    if (!safeTables.test(table))continue;
    const cols = db.prepare('SELECT name,hidden FROM pragma_table_xinfo(?)').all(table)
      .filter(c => !c.hidden && !privateKey(c.name) && safeColumn.test(c.name)).map(c => '"'+c.name+'"');
    if (!cols.length)continue;
    const stmt = db.prepare('SELECT '+cols.join(',')+' FROM "'+table+'"');
    stmt.setReadBigInts(true);
    const rows = [];
    for (const row of stmt.iterate()) {
      if (++count>100000)reject('sqlite-export-limit');
      for (const [k, v] of Object.entries(row)) {
        if (typeof v === 'number' && !Number.isFinite(v))reject('unsupported-sqlite-value');
        if (v instanceof Uint8Array)reject('unsupported-sqlite-blob');
        if (typeof v === 'bigint')row[k] = Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
        if (typeof v === 'string') {
          if (risky(v))reject('sensitive-sqlite-text');
          if (/^\s*[\[{]/u.test(v))row[k] = cleanJSON(v, 'sqlite-text').text;
        }
      }
      bytes += Buffer.byteLength(JSON.stringify(row))+1;
      if (bytes>16*MiB-8192)reject('sqlite-export-limit');
      rows.push(row);
    }
    out[table] = rows;
  }
  if (!Object.keys(out).length)reject('no-reviewed-tables');
  const bytesOut = Buffer.from(JSON.stringify({format: 'qx-sqlite-v1', tables: out}));
  return {name, mime: 'application/json', kind: 'sqlite', warning: 'projected-tables', bytes: bytesOut};
}
function* sqliteRead(path, name, before) {
  if (before.size>maxBatch || before.size<512)reject('invalid-database-size');
  const wal = path+'-wal', shm = path+'-shm', journal = path+'-journal';
  if (stat(journal))reject('sqlite-journal-active');
  const log = stat(wal) && localFile(wal), index = stat(shm) && localFile(shm);
  if (Boolean(log) !== Boolean(index) || log?.size>maxBatch)reject('sqlite-incomplete-sidecars');
  // A live WAL must be opened by SQLite, never as an immutable main file.
  // No sidecars: a cold read with before/after guards avoids creating -wal and
  // -shm on a stopped user's WAL-mode database. Any race discards the projection.
  const uri = pathToFileURL(path).href+(log ? '?mode=ro' : '?mode=ro&immutable=1');
  const db = new DatabaseSync(uri, {readOnly: true, allowExtension: false, timeout: 1000});
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; BEGIN;');
    if (db.prepare('PRAGMA quick_check(1)').get().quick_check !== 'ok')reject('sqlite-inconsistent');
    const tables = db.prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(t => t.name);
    if (tables.includes('photos') && /(?:^|\/)photos\/album\.sqlite$/iu.test(name))yield* exportPhotos(db, name);
    else yield exportTables(db, name, tables);
    db.exec('ROLLBACK');
  } finally {db.close();}
  if (stat(journal))reject('sqlite-source-changed');
  if (log) {
    if (!sameFile(before, localFile(path)) || !sameFile(log, localFile(wal)) || !sameFile(index, localFile(shm)))reject('sqlite-source-changed');
  } else if (!unchanged(before, localFile(path)) || stat(wal) || stat(shm))reject('sqlite-source-changed');
}
// 源读取和目标写入由迭代器边界分开。目标写失败时关闭读取器并回滚，不计入跳过。
class SourceFailure extends Error {}
function* sqliteEntries(path, name, info) {
  try {yield* sqliteRead(path, name, info);}
  catch (e) {
    if (e instanceof IntakeError)throw new SourceFailure(e.code, {cause: e});
    if (e.errcode !== 13 && e.errcode !== 10 && (e instanceof SyntaxError ||
      ['ERR_SQLITE_ERROR', 'ERR_OUT_OF_RANGE', 'EACCES', 'ENOENT'].includes(e.code)))
      throw new SourceFailure('sqlite-unavailable', {cause: e});
    throw e;
  }
}

export function importDirectory(root, target, {stageSource, skip}) {
  assertSeparate(root, target);
  const observed = [];
  let count = 0;
  function walk(folder, prefix, before) {
    observed.push([folder, before]);
    const children = readdirSync(folder, {withFileTypes: true}).sort((a, b) => a.name<b.name ? -1 : a.name>b.name ? 1 : 0);
    for (const child of children) {
      if (++count>maxCount)reject('batch-limit');
      const path = join(folder, child.name);
      let name, entries, info, sqlite;
      try {
        // On POSIX, backslashes are part of a real filename, not subdirectories.
        if (child.name.includes('\\'))reject('ambiguous-name');
        name = safeName(prefix+child.name);
        if (child.isSymbolicLink())reject('unsafe-file');
        if (child.isDirectory())info = localDir(path);
        else {
          info = localFile(path);
          if (/(?:\.sqlite3?|\.db)-(?:wal|shm|journal)$/iu.test(name))continue;
          sqlite = fileFormat(name) === 'sqlite';
          entries = sqlite ? sqliteEntries(path, name, info) : [acceptFile({name, bytes: loadBytes(path, info)})];
        }
      } catch (e) {
        if (e instanceof IntakeError || ['ENOENT', 'EPERM', 'EACCES', 'ELOOP'].includes(e.code)) {
          skip(e instanceof IntakeError ? e.code : 'source-unavailable', prefix+child.name); continue;
        }
        throw e;
      }
      // Never turn a nested staging failure into a skipped directory.
      if (child.isDirectory()) {walk(path, name+'/', info); continue;}
      try {
        stageSource(entries);
        if (!sqlite)observed.push([path, info]);
      }
      catch (e) {
        if (!(e instanceof SourceFailure))throw e;
        skip(e.message, name);
      }
    }
  }
  walk(root, '', localDir(root));
  // Catch a normal save or rename after an earlier file was staged. SQLite uses
  // its own read transaction; its allowed live WAL writes need not stop this scan.
  for (const [path, before] of observed)if (!unchanged(before, stat(path)))reject('source-changed');
}
