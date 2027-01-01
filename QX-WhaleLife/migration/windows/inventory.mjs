import { lstat, open, readdir, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TextDecoder } from "node:util";

const TYPES = Object.freeze([
  "dsh-world", "diary", "recognition", "note", "chat-archive", "hard-fact", "custom-index", "horon",
]);
const FORMATS = new Map([[".json", "json"], [".jsonl", "jsonl"], [".ndjson", "jsonl"], [".md", "markdown"],
  [".txt", "plain-text"], [".sqlite", "opaque-db"], [".sqlite3", "opaque-db"], [".db", "opaque-db"],
  [".faiss", "opaque-index"], [".index", "opaque-index"], [".parquet", "opaque-table"], [".zip", "opaque-archive"]]);
const ROOT_KEYS = new Set(["format", "root", "sources"]);
const SOURCE_KEYS = new Set(["type", "path", "shape"]);
const SHAPES = new Set(["record", "records-array", "records-envelope"]);
const RECORD_KEYS = new Set([
  "id", "kind", "scope", "text", "source", "observed_at", "valid_until", "status", "supersedes", "evidence",
]);
const MARKER_KEYS = new Set(["records", "schema_version", "exported_at", "source_type"]);
const MAX_SPEC = 32768;
const MAX_FILES = 2500;
const MAX_DEPTH = 6;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_PARSED_BYTES = 32 * 1024 * 1024;
const MAX_RECORDS = 15000;
const UTF8 = new TextDecoder("utf-8", { fatal: true });
const protectedParts = /^(?:\.|native-life$|[0-9]*dsh-official$|[0-9]*qx-whalelife-trial$|qx-workspace$|whalelife-pinned$|node_modules$|horon(?:[_. -]|$)|config$|credentials?$|secrets?$|profiles?$|logs?$|backups?$|cache$)/iu;
const looksProtected = p => p.split(/[\\/]/u).some(x => x && protectedParts.test(x) && x !== "." && x !== "..");
const localAbs = p => typeof p === "string" && p.length < 4096 && path.isAbsolute(p)
  && !p.startsWith("//") && !p.startsWith("\\\\") && !/[\u0000-\u001f]/u.test(p)
  && (!/^[a-z]:/iu.test(p) || /^[a-z]:[\\/][^:]*$/iu.test(p));
const keyPath = p => process.platform === "win32" ? p.toLowerCase() : p;
const same = (a, b) => keyPath(path.normalize(a)) === keyPath(path.normalize(b));
const within = (root, p) => {
  const rel = path.relative(root, p);
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".."+path.sep);
};
const fail = code => { throw Object.assign(Error(code), {reason: code}); };
const safeReason = e => e?.reason ?? (
  e?.code === "ENOENT" ? "missing-source" :
  e?.code === "EACCES" || e?.code === "EPERM" ? "access-denied" : "unreadable-source");
const isObject = v => v !== null && typeof v === "object" && !Array.isArray(v);
const keysOnly = (v, keys) => isObject(v) && Object.keys(v).every(k => keys.has(k));
const add = (target, key, n = 1) => target[key] = (target[key] ?? 0)+n;

async function ordinary(p) {
  const root = path.parse(p).root;
  const parts = p.slice(root.length).split(path.sep).filter(Boolean);
  let cursor = root;
  let st = await lstat(cursor, {bigint: true});
  if (st.isSymbolicLink()) fail("linked-path-refused");
  for (const part of parts) {
    cursor = path.join(cursor, part);
    st = await lstat(cursor, {bigint: true});
    if (st.isSymbolicLink()) fail("linked-path-refused");
  }
  const actual = await realpath(p);
  if (!same(actual, p)) fail("alias-or-reparse-refused");
  return st;
}
function identity(p, st) {
  if (st.ino !== 0n) return st.dev.toString()+":"+st.ino.toString();
  if (st.nlink>1n) fail("hardlink-identity-unavailable");
  return "p:"+keyPath(p);
}
async function readBounded(p, old, max) {
  if (!old.isFile() || old.size>BigInt(max)) fail("oversize-or-not-file");
  const h = await open(p, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const fresh = await h.stat({bigint: true});
    if (!fresh.isFile() || fresh.size>BigInt(max) || identity(p, old) !== identity(p, fresh)) fail("changed-source");
    const again = await ordinary(p);
    if (identity(p, again) !== identity(p, fresh)) fail("changed-source");
    const mem = Buffer.alloc(Number(fresh.size)+1);
    const {bytesRead} = await h.read(mem, 0, mem.length, 0);
    if (bytesRead !== Number(fresh.size)) fail("changed-source");
    const after = await h.stat({bigint: true});
    if (after.mtimeNs !== fresh.mtimeNs || after.size !== fresh.size) fail("changed-source");
    try {return UTF8.decode(mem.subarray(0, bytesRead));} catch {fail("not-utf8");}
  } finally {await h.close();}
}
function time(s) {
  // Accept timezone-explicit supported timestamps only; no guesses from filenames or mtime.
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/u.test(s))return null;
  const y = +s.slice(0, 4), m = +s.slice(5, 7), d = +s.slice(8, 10);
  let probe = new Date(0); probe.setUTCFullYear(y, m-1, d);
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m-1 || probe.getUTCDate() !== d)return null;
  const result = Date.parse(s);
  if (!Number.isFinite(result))return null;
  // Publish date-level ranges, never precise event times.
  return new Date(result).toISOString().slice(0, 10);
}
function reportRecords(data, format, shape) {
  const unknown = new Set(); let unknownOccurrences = 0;
  const unknownKeys = (value, known) => {for (const k of Object.keys(value))if (!known.has(k)) {unknown.add(k); unknownOccurrences++;}};
  let records = [], invalid = 0;
  if (format === "jsonl") {
    if (shape !== undefined) fail("unexpected-shape");
    for (const line of data.split(/\r?\n/u)) {
      if (!line.trim())continue;
      if (records.length+invalid >= MAX_RECORDS)fail("row-limit-exceeded");
      try {const v = JSON.parse(line); if (!isObject(v)) {invalid++; continue;} records.push(v);} catch {invalid++;}
    }
  } else {
    if (!SHAPES.has(shape))fail("json-shape-required");
    try {
      const item = JSON.parse(data);
      if (shape === "record" && isObject(item))records = [item];
      else if (shape === "records-array" && Array.isArray(item))records = item;
      else if (shape === "records-envelope" && isObject(item) && Array.isArray(item.records)) {
        unknownKeys(item, MARKER_KEYS); records = item.records;
      } else fail("json-shape-mismatch");
    } catch (e) {if (e.reason)throw e; fail("invalid-json");}
  }
  if (records.length>MAX_RECORDS)fail("row-limit-exceeded");
  let inspected = 0, missingObservedAt = 0, invalidObservedAt = 0, start = null, end = null;
  for (const rec of records) {
    if (!isObject(rec) || Object.keys(rec).length === 0) {invalid++; continue;}
    inspected++;
    unknownKeys(rec, RECORD_KEYS);
    if (rec.observed_at === null || rec.observed_at === undefined) missingObservedAt++;
    else {
      const t = time(rec.observed_at);
      if (t === null)invalidObservedAt++;
      else {if (start === null || t<start)start = t; if (end === null || t>end)end = t;}
    }
  }
  return { records: inspected, malformedRows: invalid, unknownFieldNamesRedacted: unknown.size,
    unknownFieldOccurrences: unknownOccurrences, missingObservedAt, invalidObservedAt,
    range: start ? {firstUtcDate: start, lastUtcDate: end} : null };
}
function emptySource(number, type) {return {source: number, type, state: "scanned", files: 0, aliases: 0, aliasedSources: [], formats: Object.create(null), records: 0, malformedRows: 0, unknownFieldNamesRedactedPerFile: 0, unknownFieldOccurrences: 0, missingObservedAt: 0, invalidObservedAt: 0, range: null, blockers: Object.create(null)};}

export async function inventory(spec) {
  if (!keysOnly(spec, ROOT_KEYS) || spec.format !== "qx-inventory-source-list-v1" || !localAbs(spec.root) ||
     !Array.isArray(spec.sources) || spec.sources.length>100) fail("invalid-spec");
  const root = path.resolve(spec.root);
  if (looksProtected(root) || same(root, path.parse(root).root))fail("protected-or-drive-root");
  if (!(await ordinary(root)).isDirectory())fail("staging-root-not-directory");
  const seenFiles = new Map(), seenDirs = new Map(), outputs = [];
  let filesystemEntries = 0, parsedBytes = 0;
  const missingSources = TYPES.filter(type => !spec.sources.some(s => s?.type === type));
  for (const [ix, s] of spec.sources.entries()) {
    const row = emptySource(ix+1, TYPES.includes(s?.type) ? s.type : "unknown");
    const mark = (code) => add(row.blockers, code);
    const alias = (source) => {
      row.aliases++;
      if (!row.aliasedSources.includes(source.number))row.aliasedSources.push(source.number);
      if (source.type !== row.type) mark("alias-declared-under-other-type");
    };
    outputs.push(row);
    if (!keysOnly(s, SOURCE_KEYS) || row.type === "unknown") {
      row.state = "unverified"; mark("invalid-source-declaration"); continue;
    }
    if (row.type === "horon") {
      row.state = "unverified"; mark("horon-official-interface-required"); continue;
    }
    if (!localAbs(s.path)) {
      row.state = "unverified"; mark("absolute-path-required"); continue;
    }
    const target = path.resolve(s.path);
    if (!within(root, target) || same(target, root) || looksProtected(target)) {
      row.state = "unverified"; mark("outside-staging-or-protected-path"); continue;
    }
    const candidate = {number: ix+1, type: row.type};
    async function walk(p, d) {
      if (++filesystemEntries>MAX_FILES) {mark("inventory-entry-limit"); return;}
      if (d>MAX_DEPTH) {mark("inventory-depth-limit"); return;}
      if (looksProtected(p)) {mark("protected-entry-refused"); return;}
      try {
        const st = await ordinary(p);
        const id = identity(p, st);
        if (st.isDirectory()) {
          if (seenDirs.has(id)) {alias(seenDirs.get(id)); return;}
          seenDirs.set(id, candidate);
          const files = await readdir(p);
          if (files.length>MAX_FILES-filesystemEntries) {mark("inventory-entry-limit"); return;}
          for (const item of files.sort())await walk(path.join(p, item), d+1);
          return;
        }
        if (!st.isFile()) {mark("special-entry-refused"); return;}
        if (seenFiles.has(id)) {alias(seenFiles.get(id)); return;}
        seenFiles.set(id, candidate);
        const format = FORMATS.get(path.extname(p).toLowerCase()) ?? "unknown";
        row.files++; add(row.formats, format);
        if (row.type === "custom-index") {mark("custom-index-cache-not-read"); return;}
        if (format === "opaque-db") {mark("database-not-opened"); return;}
        if (format !== "json" && format !== "jsonl") {mark("unsupported-structure-not-read"); return;}
        if (st.size>BigInt(MAX_FILE_BYTES)) {mark("oversize-or-not-file"); return;}
        if (parsedBytes+Number(st.size)>MAX_PARSED_BYTES) {mark("inventory-byte-limit"); return;}
        parsedBytes += Number(st.size);
        const found = reportRecords(await readBounded(p, st, MAX_FILE_BYTES), format, s.shape);
        for (const k of ["records", "malformedRows", "unknownFieldOccurrences", "missingObservedAt", "invalidObservedAt"])row[k] += found[k];
        row.unknownFieldNamesRedactedPerFile += found.unknownFieldNamesRedacted;
        if (found.malformedRows)mark("malformed-rows-present");
        if (found.unknownFieldOccurrences)mark("unknown-fields-require-review");
        if (found.invalidObservedAt)mark("invalid-observation-date-present");
        if (found.range) {
          if (!row.range)row.range = found.range;
          else {
            if (row.range.firstUtcDate>found.range.firstUtcDate)row.range.firstUtcDate = found.range.firstUtcDate;
            if (row.range.lastUtcDate<found.range.lastUtcDate)row.range.lastUtcDate = found.range.lastUtcDate;
          }
        }
      } catch (e) {mark(safeReason(e));}
    }
    await walk(target, 0);
    if (!row.files && !row.aliases && !Object.keys(row.blockers).length)mark("empty-staged-source");
    if (Object.keys(row.blockers).length)row.state = row.files ? "partial" : "unverified";
    else if (!row.files && row.aliases)row.state = "alias";
  }
  return { format: "qx-redacted-inventory-v1", mode: "read-only", datePrecision: "UTC-calendar-date",
    valuesExported: false, sourcePathsExported: false, filesUnique: seenFiles.size,
    sources: outputs, missingSources };
}

async function cli() {
  let result;
  try {
    const [flag, specFile, ...extra] = process.argv.slice(2);
    if (flag !== "--spec" || !localAbs(specFile) || extra.length || looksProtected(specFile)) fail("invalid-absolute-spec-path");
    const p = path.resolve(specFile);
    const spec = JSON.parse(await readBounded(p, await ordinary(p), MAX_SPEC));
    result = await inventory(spec);
  } catch (e) {result = {format: "qx-redacted-inventory-v1", mode: "read-only", ok: false,
    blocker: e instanceof SyntaxError ? "invalid-spec-json" : safeReason(e)}; process.exitCode = 2;}
  process.stdout.write(JSON.stringify(result, null, 2)+"\n");
}
if (process.argv[1] && same(fileURLToPath(import.meta.url), path.resolve(process.argv[1]))) await cli();
