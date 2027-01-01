#!/usr/bin/env node
/** 经主人确认的 DSH/World 离线归档（含 zstd 流）解码与原话索引入库 CLI/工具；不自动扫描目录也不改写源文件，依赖 extract.mjs、quote.mjs 与 arbiter.mjs。 */
// Offline, owner-initiated DSH/World imports. Same qx-memory.sqlite and
// dialogue projection as the panel. Never discover files or update the source.
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {zstdDecompressSync, constants as z} from 'node:zlib';
import {lstatSync, fstatSync, openSync, closeSync, readFileSync, realpathSync, constants} from 'node:fs';
import {resolve, parse, basename} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openArbiter} from './arbiter.mjs';
import {openContinuitySettings, QX_OWNER} from './settings.mjs';
import {parseDialogueFile, extractDialogue, openDialogue} from './extract.mjs';
import {openQuotes} from './quote.mjs';

const MAX = 32*1024*1024;
const MAX_FRAMES = 16384;
const stop = () => {throw Error('档案校验失败');};
const counts = () => ({frames: 0, decodedFrames: 0, skippedFrames: 0, failedFrames: 0, unreadFrames: 0,
  boundariesComplete: true, failed: 0, inserted: 0, duplicates: 0, verified: false});
function abort(stats) {
  throw Object.assign(Error('未更新索引，请核对原档案、授权和校验条件。'), {stats: {...stats, failed: 1,
    unreadFrames: Math.max(0, stats.frames-stats.decodedFrames-stats.failedFrames)}});
}

// Frame boundaries only, not a replacement decompressor. Zstandard frame
// headers/block sizes, checksum and skippable metadata per RFC 8878 §3.1.
// https://www.rfc-editor.org/rfc/rfc8878#section-3.1
// Node validates each complete frame independently, including its checksum.
// https://nodejs.org/api/zlib.html#zlibzstddecompresssyncbuffer-options
function unpack(data, stats) {
  const frames = [];
  let p = 0;
  function advance(n) {if (p+n>data.length)stop(); p += n;}
  try {
    while (p<data.length) {
      if (stats.frames+stats.skippedFrames >= MAX_FRAMES)stop();
      const start = p;
      const magic = data.readUInt32LE(p); advance(4);
      if (magic >= 0x184d2a50 && magic <= 0x184d2a5f) {
        const size = data.readUInt32LE(p); advance(4+size); stats.skippedFrames++; continue;
      }
      if (magic !== 0xfd2fb528)stop();
      const descriptor = data.readUInt8(p); advance(1);
      if (descriptor&8)stop();
      const single = (descriptor&32) !== 0;
      const fcs = [single ? 1 : 0, 2, 4, 8][descriptor>>>6];
      const dict = [0, 1, 2, 4][descriptor&3];
      advance((single ? 0 : 1)+dict+fcs);
      let header;
      do {
        header = data.readUIntLE(p, 3); advance(3);
        const type = (header>>>1)&3, size = header>>>3;
        if (type === 3 || size>131072)stop();
        advance(type === 1 ? 1 : size);
      } while (!(header&1));
      if (descriptor&4)advance(4);
      frames.push(data.subarray(start, p));
      stats.frames++;
    }
  } catch {
    // Never scan ahead for a magic value. Counts are a lower bound when the
    // remaining bytes cannot be framed.
    stats.boundariesComplete = false; stats.frames++; stats.failedFrames++; stop();
  }
  if (!frames.length)stop();
  let total = 0;
  const decoded = [];
  for (const frame of frames) {
    try {
      const {buffer, engine} = zstdDecompressSync(frame, {
        info: true, maxOutputLength: Math.max(1, MAX-total), params: {[z.ZSTD_d_windowLogMax]: 25},
      });
      if (engine.bytesWritten !== frame.length || buffer.length>MAX-total)stop();
      total += buffer.length;
      // Avoid keeping one full native zlib slab for every tiny one-row frame.
      decoded.push(Buffer.from(buffer)); stats.decodedFrames++;
    } catch {stats.failedFrames++; stop();}
  }
  return decoded;
}
const decode = bytes => new TextDecoder('utf-8', {fatal: true}).decode(bytes);
export function decodeQuoteArchive({name, source, bytes} = {}) {
  const stats = counts();
  try {
    if (!['world', 'dsh'].includes(source) || typeof name !== 'string' ||
       !/\.(?:json|ndjson|jsonl)(?:\.(?:zst|zstd))?$/iu.test(name) ||
       !(bytes instanceof Uint8Array) || !bytes.length || bytes.length>MAX)stop();
    const plain = name.replace(/\.(?:zst|zstd)$/iu, '');
    const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const frames = plain === name ? [input] : unpack(input, stats);
    let text = decode(Buffer.concat(frames)), rows;
    if (Buffer.byteLength(text)>MAX)stop();
    try {
      // Logical UTF-8 streams may split a JSON token or a code point.
      rows = parseDialogueFile(plain, text, source);
    } catch {
      if (frames.length<2 || !/\.(?:jsonl|ndjson)$/iu.test(plain))stop();
      // Some archives terminate each independent event at the frame end,
      // not with LF. Only accept this when *each* frame parses in full.
      const chunks = frames.map(frame => {
        const segment = decode(frame);
        parseDialogueFile(plain, segment, source);
        return segment;
      });
      text = chunks.join('\n');
      if (Buffer.byteLength(text)>MAX)stop();
      rows = parseDialogueFile(plain, text, source);
    }
    if (!rows.length || rows.length>100000)stop();
    return {rows, stats, sourceId: 'source-'+createHash('sha256').update(JSON.stringify([source, text, 'engineering'])).digest('hex')};
  } catch {abort(stats);}
}

/** No separate database or path for extraction vs lookup. Decode first, then
 * savepoint-protect insert, index rebuild, and an actual attributable lookup.
 * A missing/blocked canary, changed ID or failed decoder cannot commit a prefix.
 */
export function indexQuoteArchive({db, scope, source, sourceId, session, name, bytes, ownerConfirmed, exclude,
    role = 'user', query, now = Date.now} = {}) {
  if (ownerConfirmed !== true || !['assistant', 'user'].includes(role) || typeof exclude !== 'function' ||
    typeof session !== 'string' || !session || typeof scope !== 'string' || !scope)abort(counts());
  const input = decodeQuoteArchive({name, source, bytes});
  const {rows, stats} = input;
  sourceId ??= input.sourceId;
  const opts = {scope, source, sourceId, session, ownerConfirmed, purpose: 'engineering'};
  const channel = source === 'dsh' ? 'dsh-private' : 'world-private';
  let active = false;
  try {
    const projected = extractDialogue(rows, opts);
    // The session is outside the transcript. Do not silently flatten an
    // authorized multi-room export into one index partition.
    if (projected.some(r => r.session !== session))stop();
    // 用 SAVEPOINT 包裹整包入库，确保金丝雀校验或解码失败时整批回滚不留半截索引。
    db.exec('SAVEPOINT qx_quote_ingress'); active = true;
    const dialogue = openDialogue(db, scope);
    const quotes = openQuotes(db, scope, {exclude, now});
    const receipt = dialogue.ingest(rows, opts);
    dialogue.rebuild();
    const expected = projected.filter(r => r.quoteOnly && r.role === role &&
      (query === undefined || typeof query === 'string' && r.text.includes(query)));
    let hit;
    for (const row of expected) {
      const got = quotes.byId({session, sourceId, source, channel, engineering: true, role, query, id: row.id});
      if (got && got.text === row.text && got.ref.rowId === row.ref.rowId) {hit = got; break;}
    }
    if (!hit || quotes.exclude([hit]).length)stop();
    db.exec('RELEASE qx_quote_ingress'); active = false;
    return {...stats, verified: true, verifiedId: hit.id, sourceId, total: receipt.total,
      inserted: receipt.inserted, duplicates: receipt.total-receipt.inserted,
      attributed: projected.filter(r => r.quoteOnly).length, unclassified: projected.filter(r => r.ref.channel === 'unknown').length};
  } catch {
    if (active)db.exec('ROLLBACK TO qx_quote_ingress; RELEASE qx_quote_ingress');
    abort(stats);
  }
}

function local(path, dir) {
  if (typeof path !== 'string' || !path || /^(?:[\\/]{2}|[a-z]+:\/\/)/iu.test(path))stop();
  const file = resolve(path);
  if (file.slice(parse(file).root.length).includes(':') || realpathSync(file) !== file)stop();
  const stat = lstatSync(file);
  if (dir ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1 || stat.size<1 || stat.size>MAX)stop();
  return {file, stat};
}
function main() {
  const {values:v} = parseArgs({options: {
    input: {type: 'string'}, root: {type: 'string'}, source: {type: 'string'}, session: {type: 'string'},
    'source-id': {type: 'string'}, role: {type: 'string'}, verify: {type: 'string'}, 'authorize-private': {type: 'boolean'},
  }, allowPositionals: false, strict: true});
  if (!v['authorize-private'] || !v.session || !['dsh', 'world'].includes(v.source) ||
      v['source-id'] !== undefined && !/^source-[a-f0-9]{64}$/u.test(v['source-id']))stop();
  const {file, stat} = local(v.input, false), root = local(v.root, true).file;
  const fd = openSync(file, constants.O_RDONLY|(constants.O_NOFOLLOW ?? 0));
  let bytes;
  try {
    const actual = fstatSync(fd);
    if (!actual.isFile() || actual.nlink !== 1 || actual.ino !== stat.ino || actual.dev !== stat.dev || actual.size !== stat.size)stop();
    bytes = readFileSync(fd);
    if (bytes.length !== stat.size || fstatSync(fd).mtimeMs !== stat.mtimeMs)stop();
  } finally {closeSync(fd);}
  const memory = openArbiter(root, QX_OWNER);
  let settings;
  try {
    settings = openContinuitySettings(root);
    const report = indexQuoteArchive({db: settings.db, scope: QX_OWNER, source: v.source, sourceId: v['source-id'], session: v.session,
      name: basename(file), bytes, ownerConfirmed: true, role: v.role, query: v.verify, exclude: matching => memory.invalidated({matching})});
    process.stdout.write(JSON.stringify(report)+'\n');
  } finally {settings?.close(); memory.close();}
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {main();} catch (e) {
    process.stderr.write(JSON.stringify(e.stats ?? {...counts(), failed: 1})+'\n');
    process.exitCode = 1;
  }
}
