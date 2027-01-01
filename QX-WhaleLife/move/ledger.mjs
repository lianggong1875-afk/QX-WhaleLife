/** 隔离搬家试验账本（migration.sqlite）的建库、幂等导入、批次撤回与暂停开关；严格拦截受保护的日用目录与符号链接，依赖 format.mjs 与 private-store.mjs。 */
import {DatabaseSync} from "node:sqlite";
import {transaction} from "../assets/private-store.mjs";
import {closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync} from "node:fs";
import {randomBytes, timingSafeEqual} from "node:crypto";
import {basename, dirname, isAbsolute, parse, relative, resolve, sep} from "node:path";
import {buildReview, canonical, hash, parseBundle, previewBundle, selector, validateReview} from "./format.mjs";

export {buildReview, previewBundle};
const markerName = ".qx-move-trial.json", fileName = "migration.sqlite", targetFormat = "qx-move-isolated-target-v1";
const SQLITE_ID = 0x51584d31, SCHEMA = 1, PROJECTION_SCHEMA = 2;
const sealPattern = /^[a-f0-9]{48}$/u, batchPattern = /^move-[a-f0-9]{48}$/u;
const protectedDirs = /^(?:native-life|trial-data(?:-.*)?|\.qx-desktop|(?:\.?(?:dsh|horon)|\d+dsh-official)(?:[-_ ].*)?|whalelife-pinned)$/iu;
function fail(code) {throw Error(code);}
function samePath(a, b) {return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;}
function isInside(parent, child) {
  const path = relative(parent, child);
  return path === "" || (path !== ".." && !path.startsWith(".."+sep) && !isAbsolute(path));
}
function pathSafe(target, sourceFiles = []) {
  if (typeof target !== "string" || !isAbsolute(target) || /^[\\/]{2}/.test(target) || target.includes("\x00"))
    fail("target-path-not-local-absolute");
  const path = resolve(target), parts = relative(parse(path).root, path).split(sep);
  if (!/^qx-move-trial-[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u.test(basename(path)) ||
     parts.some(seg => protectedDirs.test(seg)))fail("unsafe-target-directory");
  if (!Array.isArray(sourceFiles) || sourceFiles.length>10)fail("invalid-source-path-count");
  for (const file of sourceFiles) {
    if (typeof file !== "string" || !isAbsolute(file))fail("invalid-source-path");
    const actual = realpathSync(file);
    if (isInside(path, actual) || isInside(actual, path))fail("target-source-overlap");
  }
  // Verify all existing ancestors before creating or opening either marker or database.
  let cursor = parse(path).root;
  for (const [i, seg] of parts.entries()) {
    cursor = resolve(cursor, seg);
    let st;
    try {st = lstatSync(cursor);} catch (e) {if (e.code === "ENOENT" && i === parts.length-1)break; throw e;}
    if (!st.isDirectory() || st.isSymbolicLink() || !samePath(realpathSync(cursor), cursor))fail("target-linked-directory");
  }
  return path;
}
function ownFile(path) {
  const st = lstatSync(path);
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 ||
     !samePath(realpathSync(path), path))fail("unsafe-target-file");
  return st;
}
function readMarker(path) {
  const before = ownFile(path);
  if (before.size>2048)fail("invalid-target-marker");
  const fd = openSync(path, constants.O_RDONLY|(process.platform === "win32" ? 0 : (constants.O_NOFOLLOW ?? 0)));
  try {
    const after = fstatSync(fd);
    if (before.ino !== after.ino || before.dev !== after.dev || after.nlink !== 1 || !after.isFile() || after.size>2048)
      fail("target-marker-changed");
    const data = JSON.parse(readFileSync(fd, "utf-8"));
    if (!data || data.format !== targetFormat || data.schema !== SCHEMA || !selector(data.ownerId) ||
       !selector(data.sessionId) || typeof data.seal !== "string" || !sealPattern.test(data.seal))fail("invalid-target-marker");
    return data;
  } catch (e) {if (e instanceof SyntaxError)fail("invalid-target-marker"); throw e;}
  finally {closeSync(fd);}
}
function verifyBinding(marker, opts) {
  if (marker.ownerId !== opts.ownerId || marker.sessionId !== opts.sessionId ||
     typeof opts.seal !== "string" || !sealPattern.test(opts.seal) ||
     // 使用恒定时间比较校验试验目录 seal 令牌，防止跨目标误写或时序侧信道泄露。
     !timingSafeEqual(Buffer.from(marker.seal), Buffer.from(opts.seal)))fail("trial-binding-mismatch");
}
function initialize(db, binding) {
  db.exec(`PRAGMA application_id=${SQLITE_ID}; PRAGMA user_version=${SCHEMA}; PRAGMA foreign_keys=ON;
    CREATE TABLE move_binding(
      one INTEGER PRIMARY KEY CHECK(one=1), owner_id TEXT NOT NULL, session_id TEXT NOT NULL, seal_hash TEXT NOT NULL
    ) STRICT;
    CREATE TABLE move_batch(
      batch_id TEXT PRIMARY KEY, digest TEXT NOT NULL, authority_digest TEXT NOT NULL, review_id TEXT NOT NULL,
      created_at INTEGER NOT NULL, retracted_at INTEGER, selected INTEGER NOT NULL,
      active_selected INTEGER NOT NULL, archive_selected INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE move_record(
      record_key TEXT PRIMARY KEY, record_id TEXT NOT NULL, namespace TEXT NOT NULL, source_id TEXT NOT NULL,
      kind TEXT NOT NULL, source_scope TEXT NOT NULL, source_status TEXT NOT NULL,
      original_evidence TEXT NOT NULL, text TEXT NOT NULL, text_key TEXT NOT NULL,
      original_observed_at TEXT, original_valid_until TEXT, observed_at INTEGER, valid_until INTEGER,
      disposition TEXT NOT NULL CHECK(disposition IN ('active','archive')), reason TEXT NOT NULL,
      content_hash TEXT NOT NULL, supersedes_json TEXT NOT NULL,
      UNIQUE(namespace,record_id)
    ) STRICT;
    CREATE TABLE move_member(
      batch_id TEXT NOT NULL REFERENCES move_batch(batch_id), record_key TEXT NOT NULL REFERENCES move_record(record_key),
      PRIMARY KEY(batch_id,record_key)
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE move_supersession(
      successor TEXT NOT NULL REFERENCES move_record(record_key), ancestor TEXT NOT NULL REFERENCES move_record(record_key),
      PRIMARY KEY(successor,ancestor)
    ) STRICT, WITHOUT ROWID;
    CREATE INDEX move_member_record ON move_member(record_key,batch_id);
    CREATE INDEX move_supersession_ancestor ON move_supersession(ancestor);
    CREATE TABLE move_audit(
      seq INTEGER PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES move_batch(batch_id),
      action TEXT NOT NULL CHECK(action IN ('committed','retracted')), at INTEGER NOT NULL
    ) STRICT;`);
  db.prepare("INSERT INTO move_binding VALUES(1,?,?,?)").run(binding.ownerId, binding.sessionId, hash(binding.seal));
}
export function createTrialTarget({target, ownerId, sessionId, sourceFiles = []} = {}) {
  if (!selector(ownerId) || !selector(sessionId))fail("invalid-target-owner-or-session");
  const path = pathSafe(target, sourceFiles);
  try {mkdirSync(path, {mode: 0o700});} catch (e) {if (e.code !== "EEXIST")throw e;}
  pathSafe(path, sourceFiles);
  if (readdirSync(path).length !== 0)fail("trial-target-not-empty");
  const seal = randomBytes(24).toString("hex");
  const marker = {format: targetFormat, schema: SCHEMA, ownerId, sessionId, seal};
  const file = resolve(path, fileName);
  closeSync(openSync(file, "wx", 0o600));
  const db = new DatabaseSync(file);
  try {initialize(db, marker);} finally {db.close();}
  const fd = openSync(resolve(path, markerName), "wx", 0o600);
  try {writeFileSync(fd, JSON.stringify(marker)+"\n", {encoding: "utf-8"});} finally {closeSync(fd);}
  return marker;
}
function openTarget(opts, {write = false} = {}) {
  const path = pathSafe(opts.target, opts.sourceFiles ?? []);
  const marker = readMarker(resolve(path, markerName));
  verifyBinding(marker, opts);
  const file = resolve(path, fileName);
  ownFile(file);
  // Never allow an unexpected link in any SQLite journal sidecar opened implicitly.
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    try {ownFile(file+suffix);} catch (e) {if (e.code !== "ENOENT")throw e;}
  }
  const db = new DatabaseSync(file, {readOnly: !write});
  try {
    db.exec("PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;");
    if (db.prepare("PRAGMA application_id").get().application_id !== SQLITE_ID ||
       ![SCHEMA, PROJECTION_SCHEMA].includes(db.prepare("PRAGMA user_version").get().user_version))fail("unknown-target-sqlite-format");
    const bound = db.prepare("SELECT owner_id,session_id,seal_hash FROM move_binding WHERE one=1").get();
    if (!bound || bound.owner_id !== marker.ownerId || bound.session_id !== marker.sessionId ||
       bound.seal_hash !== hash(marker.seal))fail("sqlite-target-binding-mismatch");
    projectionControl(db);
    return db;
  } catch (e) {db.close(); throw e;}
}
const txn = (db, fn) => transaction(db, fn);
function summary(row, replayed = false) {
  return {batchId: row.batch_id, bundleDigest: row.digest, authorityDigest: row.authority_digest, reviewId: row.review_id,
    status: row.retracted_at === null ? "committed" : "retracted", replayed,
    selected: row.selected, activeSelected: row.active_selected, archiveSelected: row.archive_selected,
    createdAt: row.created_at, retractedAt: row.retracted_at};
}
const textKey = text => hash(text.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase());
function selectionValidation(db, entries) {
  const insertKey = new Map(entries.map(x => [x.key, x]));
  const lookup = db.prepare("SELECT record_key,kind,source_scope,content_hash FROM move_record WHERE namespace=? AND record_id=?");
  const graph = new Map();
  const lookupAll = db.prepare("SELECT successor,ancestor FROM move_supersession");
  for (const {successor, ancestor} of lookupAll.all()) {
    if (!graph.has(successor))graph.set(successor, new Set());
    graph.get(successor).add(ancestor);
  }
  const edges = [];
  for (const entry of entries) {
    const row = entry.row, existing = lookup.get(entry.namespace, row.id);
    if (existing && existing.content_hash !== entry.contentHash)fail("conflicting-source-record-revision");
    // A historical or inferred entry is retained, not an authority to hide earlier facts.
    if (entry.disposition !== "active")continue;
    for (const ancestorId of row.supersedes) {
      const k = hash(canonical([entry.namespace, ancestorId]));
      const selected = insertKey.get(k);
      const ancestor = selected ? {record_key: k, kind: selected.row.kind, source_scope: selected.row.scope} : lookup.get(entry.namespace, ancestorId);
      if (!ancestor || ancestor.kind !== row.kind || ancestor.source_scope !== row.scope)fail("supersession-source-unknown-or-conflict");
      if (!graph.has(entry.key))graph.set(entry.key, new Set());
      graph.get(entry.key).add(ancestor.record_key);
      edges.push([entry.key, ancestor.record_key]);
    }
  }
  const checked = new Set();
  function verify(node, trail = new Set()) {
    if (trail.has(node))fail("supersession-cycle");
    if (checked.has(node))return;
    if (trail.size >= 64)fail("supersession-too-deep");
    const next = new Set(trail).add(node);
    for (const parent of graph.get(node) ?? [])verify(parent, next);
    checked.add(node);
  }
  for (const node of graph.keys())verify(node);
  return edges;
}
export function importReviewed(opts = {}, hooks = {}) {
  if (opts.confirmed !== true)fail("explicit-isolated-import-required");
  const committed = validateReview(opts);
  if (opts.ownerId !== committed.ownerId || opts.sessionId !== committed.sessionId)fail("review-owner-or-session-mismatch");
  const bundle = parseBundle(opts.jsonl, opts.authority), byId = new Map(bundle.entries.map(x => [x.row.id, x]));
  const entries = committed.include.map(id => byId.get(id));
  const db = openTarget(opts, {write: true});
  try {return txn(db, () => {
    const prior = db.prepare("SELECT * FROM move_batch WHERE batch_id=?").get(committed.batchId);
    if (prior)return summary(prior, true);
    const edges = selectionValidation(db, entries);
    const count = db.prepare("SELECT COUNT(*) n FROM move_record").get().n;
    const batches = db.prepare("SELECT COUNT(*) n FROM move_batch").get().n;
    const memberships = db.prepare("SELECT COUNT(*) n FROM move_member").get().n;
    if (batches >= 128 || count+entries.length>4096 || memberships+entries.length>4096)fail("isolated-migration-capacity");
    const now = Date.now(), activeSelected = entries.filter(x => x.disposition === "active").length;
    db.prepare("INSERT INTO move_batch VALUES(?,?,?,?,?,NULL,?,?,?)").run(committed.batchId, committed.digest,
      committed.authorityDigest, committed.reviewId, now, entries.length, activeSelected, entries.length-activeSelected);
    const add = db.prepare("INSERT OR IGNORE INTO move_record VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    const membership = db.prepare("INSERT INTO move_member VALUES(?,?)");
    for (const [index, item] of entries.entries()) {
      const {row, key, namespace, disposition, reason, contentHash} = item;
      add.run(key, row.id, namespace, row.source, row.kind, row.scope, row.status, row.evidence, row.text,
        textKey(row.text), row.observed_at, row.valid_until, row.observedAt, row.validUntil, disposition, reason, contentHash, JSON.stringify(row.supersedes));
      membership.run(committed.batchId, key);
      // Internal synthetic fault-injection hook; not mapped to any CLI, HTTP or attachment field.
      hooks.afterWrite?.(index);
    }
    const edge = db.prepare("INSERT OR IGNORE INTO move_supersession VALUES(?,?)");
    for (const pair of edges)edge.run(...pair);
    db.prepare("INSERT INTO move_audit(batch_id,action,at) VALUES(?,'committed',?)").run(committed.batchId, now);
    return summary(db.prepare("SELECT * FROM move_batch WHERE batch_id=?").get(committed.batchId));
  });} finally {db.close();}
}
export function retractBatch(opts = {}) {
  if (!batchPattern.test(opts.batchId ?? "") || opts.confirmed !== true)fail("explicit-isolated-retract-required");
  const db = openTarget(opts, {write: true});
  try {return txn(db, () => {
    const find = db.prepare("SELECT * FROM move_batch WHERE batch_id=?"), row = find.get(opts.batchId);
    if (!row)fail("unknown-migration-batch");
    if (row.retracted_at !== null)return summary(row, true);
    const now = Date.now();
    db.prepare("UPDATE move_batch SET retracted_at=? WHERE batch_id=?").run(now, opts.batchId);
    db.prepare("INSERT INTO move_audit(batch_id,action,at) VALUES(?,'retracted',?)").run(opts.batchId, now);
    return summary(find.get(opts.batchId));
  });} finally {db.close();}
}
// Optional additive table for existing schema-1 trial ledgers. Reading old
// ledgers never initializes it. Changes share the import/withdraw transaction lock.
function projectionControl(db) {
  const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='move_projection_control'").get();
  const version = db.prepare("PRAGMA user_version").get().user_version;
  if (!exists && version === SCHEMA)return {paused: false, revision: 0, changedAt: null};
  if (!exists || version !== PROJECTION_SCHEMA)fail("invalid-projection-control");
  const row = db.prepare("SELECT paused,revision,changed_at FROM move_projection_control WHERE one=1").get();
  if (!row || (row.paused !== 0 && row.paused !== 1) || !Number.isSafeInteger(row.revision) || row.revision<1 ||
     !Number.isSafeInteger(row.changed_at))fail("invalid-projection-control");
  return {paused: row.paused === 1, revision: row.revision, changedAt: row.changed_at};
}
export function setProjectionPaused(opts = {}) {
  const now = opts.now ?? Date.now();
  if (opts.confirmed !== true)fail("explicit-projection-confirmation-required");
  if (typeof opts.paused !== "boolean" || !Number.isSafeInteger(opts.expectedRevision) || opts.expectedRevision<0 ||
     !Number.isSafeInteger(now) || now<0)fail("invalid-projection-control");
  const db = openTarget(opts, {write: true});
  try {return txn(db, () => {
    const before = projectionControl(db);
    if (before.revision !== opts.expectedRevision)fail("projection-revision-conflict");
    if (before.paused === opts.paused)return {...before, changed: false};
    db.exec(`CREATE TABLE IF NOT EXISTS move_projection_control(
      one INTEGER PRIMARY KEY CHECK(one=1),paused INTEGER NOT NULL CHECK(paused IN(0,1)),
      revision INTEGER NOT NULL CHECK(revision>0),changed_at INTEGER NOT NULL CHECK(changed_at>=0)
    ) STRICT`);
    db.prepare(`INSERT INTO move_projection_control VALUES(1,?,?,?)
      ON CONFLICT(one) DO UPDATE SET paused=excluded.paused,revision=excluded.revision,changed_at=excluded.changed_at`)
      .run(Number(opts.paused), before.revision+1, now);
    db.exec("PRAGMA user_version="+PROJECTION_SCHEMA);
    return {...projectionControl(db), changed: true};
  });} finally {db.close();}
}
export function trialStatus(opts = {}) {
  const db = openTarget(opts);
  try {
    const rows = db.prepare("SELECT * FROM move_batch ORDER BY created_at,batch_id").all();
    const counts = db.prepare("SELECT COUNT(*) n FROM move_record").get().n;
    const timing = db.prepare("SELECT MIN(observed_at) earliest, MAX(observed_at) latest, SUM(observed_at IS NULL) unknown FROM move_record").get();
    const audit = db.prepare("SELECT batch_id AS batchId,action,at FROM move_audit ORDER BY seq").all();
    const route = db.prepare(`SELECT b.batch_id AS batchId,r.record_id AS id,r.namespace,r.source_id AS source,
      r.kind,r.source_scope AS scope,r.source_status AS sourceStatus,r.original_evidence AS evidence,
      r.disposition,r.reason,r.supersedes_json AS supersedes,r.original_observed_at AS observed_at,r.original_valid_until AS valid_until
      FROM move_member m JOIN move_record r ON r.record_key=m.record_key
      JOIN move_batch b ON b.batch_id=m.batch_id ORDER BY b.created_at,b.batch_id,r.record_id`);
    const sup = db.prepare("SELECT ancestor FROM move_supersession GROUP BY ancestor");
    const suppressed = new Set(sup.all().map(x => x.ancestor));
    const keys = db.prepare("SELECT namespace,record_id,record_key FROM move_record").all();
    const lookup = new Map(keys.map(x => [canonical([x.namespace, x.record_id]), x.record_key]));
    const now = Date.now(), status = new Map(rows.map(r => [r.batch_id, r.retracted_at]));
    const routes = route.all().map(row => {
      const key = lookup.get(canonical([row.namespace, row.id]));
      let visibility = "eligible-pinned-private-projection";
      if (status.get(row.batchId) !== null) visibility = "retracted";
      else if (row.disposition !== "active") visibility = "archive";
      else if (suppressed.has(key)) visibility = "superseded";
      else if (row.valid_until !== null && Date.parse(row.valid_until) <= now) visibility = "expired";
      else if (row.observed_at !== null && Date.parse(row.observed_at) > now) visibility = "not-yet-observed";
      return {...row, visibility, supersedes: JSON.parse(row.supersedes)};
    });
    return {schema: db.prepare("PRAGMA user_version").get().user_version, projection: projectionControl(db), records: counts, timeRange: {earliest: timing.earliest === null ? null : new Date(timing.earliest).toISOString(), latest: timing.latest === null ? null : new Date(timing.latest).toISOString(), unknown: timing.unknown ?? 0}, batches: rows.map(x => summary(x)), routes, audit};
  } finally {db.close();}
}
function approvedBatches(values) {
  if (!Array.isArray(values) || !values.length || values.length>20 ||
    values.some(x => typeof x !== "string" || !batchPattern.test(x)) || new Set(values).size !== values.length)
    fail("explicit-projection-batches-required");
  return [...values];
}
function assertKnownBatches(db, list) {
  const existing = db.prepare("SELECT 1 FROM move_batch WHERE batch_id=?");
  if (list.some(id => !existing.get(id)))fail("unknown-projection-batch");
}

/** Ephemeral read-only records for one independently attested native QX private session. Never write persona or native data. */
export function snapshotActive(opts = {}) {
  const list = approvedBatches(opts.batches), now = opts.now ?? Date.now(), limit = opts.limit ?? 100;
  if (!Number.isSafeInteger(now) || !Number.isInteger(limit) || limit<1 || limit>100)
    fail("invalid-projection-bounds");
  const db = openTarget(opts);
  try {
    db.exec("BEGIN");
    assertKnownBatches(db, list);
    const projection = projectionControl(db);
    if (projection.paused)return {records: [], grants: [], projection};
    const rows = db.prepare(`SELECT r.*,b.batch_id,b.created_at FROM move_record r
      JOIN move_member m ON m.record_key=r.record_key JOIN move_batch b ON b.batch_id=m.batch_id
      WHERE b.batch_id IN (${list.map(() => "?").join(",")}) AND b.retracted_at IS NULL AND r.disposition='active'
        AND r.source_scope='private' AND (r.observed_at IS NULL OR r.observed_at<=?)
        AND (r.valid_until IS NULL OR r.valid_until>?)
        AND NOT EXISTS(SELECT 1 FROM move_supersession s WHERE s.ancestor=r.record_key
          AND EXISTS(SELECT 1 FROM move_member sm JOIN move_batch sb ON sb.batch_id=sm.batch_id
            WHERE sm.record_key=s.successor AND sb.batch_id IN (${list.map(() => "?").join(",")})))
      ORDER BY r.observed_at DESC,b.created_at DESC,r.record_key,b.batch_id LIMIT 4000`).all(...list, now, now, ...list);
    const seen = new Set(), records = [];
    for (const r of rows) {
      if (seen.has(r.text_key))continue;
      seen.add(r.text_key);
      records.push({
        id: "m-"+r.record_key.slice(0, 52), kind: "private", scopeId: opts.sessionId, persona: "qx", state: "approved", rev: 1,
        tier: r.kind === "commitment" ? "fact" : r.kind === "relationship" ? "relationship" : "interest", text: r.text,
        importance: r.kind === "commitment" ? 4 : 3, trust: r.original_evidence === "user_confirmed" ? .93 : .80,
        occurredAt: r.observed_at, effectiveAt: r.observed_at, expiresAt: r.valid_until, lastConfirmedAt: r.observed_at,
        provenance: {sourceNamespace: r.namespace, sourceId: r.source_id, recordId: r.record_id, batchId: r.batch_id, evidence: r.original_evidence, kind: r.kind, sourceStatus: r.source_status},
      });
      if (records.length >= limit)break;
    }
    return {records, grants: [], projection};
  } finally {db.close();}
}
export function archiveSearch(opts = {}) {
  const list = approvedBatches(opts.batches);
  const text = typeof opts.query === "string" ? opts.query.normalize("NFKC").trim().toLowerCase() : "";
  if (text.length<2 || text.length>200 || typeof opts.limit !== "number" ||
     !Number.isSafeInteger(opts.limit) || opts.limit<1 || opts.limit>20)fail("explicit-archive-query-required");
  const db = openTarget(opts);
  try {
    assertKnownBatches(db, list);
    const data = db.prepare(`SELECT r.*,b.batch_id FROM move_record r JOIN move_member m ON m.record_key=r.record_key
      JOIN move_batch b ON b.batch_id=m.batch_id WHERE b.batch_id IN (${list.map(() => "?").join(",")})
       AND b.retracted_at IS NULL AND r.source_scope='private'
      ORDER BY r.observed_at DESC,r.record_key,b.batch_id LIMIT 4096`).all(...list);
    const seen = new Set(), found = [];
    for (const row of data) {
      if (!row.text.normalize("NFKC").toLowerCase().includes(text) || seen.has(row.record_key))continue;
      seen.add(row.record_key);
      found.push({id: row.record_id, kind: row.kind, text: row.text, label: "历史资料，不代表当前事实",
        observed_at: row.original_observed_at, valid_until: row.original_valid_until, sourceStatus: row.source_status,
        provenance: {sourceNamespace: row.namespace, sourceId: row.source_id, recordId: row.record_id, batchId: row.batch_id, evidence: row.original_evidence}});
      if (found.length >= opts.limit)break;
    }
    return found;
  } finally {db.close();}
}
