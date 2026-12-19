// One SQLite authority for confirmed imports, ordinary facts and revisions.
// No baseline migration, service call, timer or external side effect on import.
import { DatabaseSync } from "node:sqlite";
import { existsSync, lstatSync, mkdirSync, openSync, closeSync } from "node:fs";
import { join } from "node:path";
import { digest, folded, normalize, readSelection } from "./format.mjs";
import { choose } from "./recall.mjs";
import { transaction as runTx } from "../assets/private-store.mjs";

const APP_ID = 0x51584d50;
const week = 7 * 86400000;
const sql = `
  CREATE TABLE qx_batches(
    owner TEXT NOT NULL, batchId TEXT NOT NULL, reviewDigest TEXT NOT NULL,
    origin TEXT NOT NULL, createdAt INTEGER NOT NULL, withdrawnAt INTEGER,
    total INTEGER NOT NULL, inserted INTEGER NOT NULL, PRIMARY KEY(owner,batchId)
  ) STRICT;
  CREATE TABLE qx_memories(
    owner TEXT NOT NULL, id TEXT NOT NULL, batchId TEXT NOT NULL,
    externalId TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
    source TEXT NOT NULL, sourceId TEXT NOT NULL, file TEXT NOT NULL, line INTEGER NOT NULL,
    evidence TEXT NOT NULL, observedAt INTEGER, expiresAt INTEGER,
    originalObservedAt TEXT, originalExpiresAt TEXT,
    status TEXT NOT NULL CHECK(status IN('current','superseded','candidate','expired','rejected')),
    originalStatus TEXT NOT NULL, supersedes TEXT NOT NULL, createdAt INTEGER NOT NULL,
    PRIMARY KEY(owner,id), FOREIGN KEY(owner,batchId) REFERENCES qx_batches(owner,batchId)
  ) STRICT;
  CREATE INDEX qx_memory_lookup ON qx_memories(owner,status,kind);
  CREATE INDEX qx_memory_external ON qx_memories(owner,externalId);
  CREATE INDEX qx_memory_batch ON qx_memories(owner,batchId);
  CREATE TABLE qx_memory_changes(
    seq INTEGER PRIMARY KEY, owner TEXT NOT NULL, id TEXT NOT NULL, action TEXT NOT NULL,
    at INTEGER NOT NULL, successor TEXT, FOREIGN KEY(owner,id) REFERENCES qx_memories(owner,id)
  ) STRICT;
  CREATE INDEX qx_memory_revision ON qx_memory_changes(owner,id,seq);
`;

function problem(message) {
  throw Error(message);
}

const transaction = (db, write, fn) => runTx(db, fn, write);

function database(root) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = join(root, "qx-memory.sqlite");
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    const stat = lstatSync(file + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) problem("存储路径不是私人数据文件");
  }
  if (!existsSync(file)) {
    try {
      closeSync(openSync(file, "wx", 0o600));
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-16000");
    transaction(db, true, () => {
      const application = db.prepare("PRAGMA application_id").get().application_id;
      const version = db.prepare("PRAGMA user_version").get().user_version;
      if (!application && !version && !db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) {
        db.exec(sql + " PRAGMA application_id=" + APP_ID + "; PRAGMA user_version=1;");
      } else if (application !== APP_ID || version !== 1) {
        problem("已有数据库不属于此版本的千星私人记忆，请保留原件核对");
      }
      db.exec("CREATE INDEX IF NOT EXISTS qx_memory_created ON qx_memories(owner,createdAt DESC,line,id)");
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

const within = (row, now) =>
  (row.observedAt == null || row.observedAt <= now) &&
  (row.expiresAt == null || row.expiresAt > now);
const activeSql =
  "m.status='current' AND (m.observedAt IS NULL OR m.observedAt<=?) AND (m.expiresAt IS NULL OR m.expiresAt>?)";
const base = " FROM qx_memories m JOIN qx_batches b ON b.owner=m.owner AND b.batchId=m.batchId WHERE m.owner=? AND b.withdrawnAt IS NULL ";

function external(row) {
  const { owner, ...result } = row;
  result.supersedes = JSON.parse(result.supersedes);
  return result;
}

const specStatus = () => ({ current: 0, candidate: 0, superseded: 0, expired: 0, rejected: 0 });

const receipt = (row, replayed = false) => ({
  batchId: row.batchId,
  total: row.total,
  inserted: replayed ? 0 : row.inserted,
  stored: row.inserted,
  duplicates: row.total - row.inserted,
  createdAt: row.createdAt,
  withdrawnAt: row.withdrawnAt,
  withdrawn: row.withdrawnAt != null,
  verified: true,
  replayed,
});

const statements = db => ({
  batch: db.prepare("SELECT * FROM qx_batches WHERE owner=? AND batchId=?"),
  get: db.prepare(
    "SELECT m.*,b.origin,b.withdrawnAt FROM qx_memories m JOIN qx_batches b USING(owner,batchId) WHERE m.owner=? AND m.id=?",
  ),
  lookup: db.prepare("SELECT m.*,b.origin" + base + "AND m.externalId=? ORDER BY m.createdAt DESC"),
  put: db.prepare(
    "INSERT INTO qx_memories VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  ),
  addBatch: db.prepare("INSERT INTO qx_batches VALUES(?,?,?,?,?,NULL,?,?)"),
  change: db.prepare("INSERT INTO qx_memory_changes(owner,id,action,at,successor) VALUES(?,?,?,?,?)"),
  revise: db.prepare("UPDATE qx_memories SET status=? WHERE owner=? AND id=?"),
  active: db.prepare(
    "SELECT m.*,b.origin" + base + "AND " + activeSql +
    " ORDER BY m.createdAt DESC,m.line,m.id LIMIT ? OFFSET ?",
  ),
  visible: db.prepare("SELECT m.*,b.origin" + base + "ORDER BY m.createdAt DESC,m.line,m.id"),
  indexRows: db.prepare(`SELECT m.id,m.batchId,m.kind,m.text,m.status,m.sourceId,m.file,m.line,m.observedAt,m.expiresAt,
    b.origin,m.evidence,m.createdAt,
    b.withdrawnAt,(b.batchId IS NULL OR m.line<1 OR m.file='' OR m.sourceId='') AS unlocated,
    (SELECT max(seq) FROM qx_memory_changes c WHERE c.owner=m.owner AND c.id=m.id) AS version
    FROM qx_memories m LEFT JOIN qx_batches b USING(owner,batchId) WHERE m.owner=?
    ORDER BY m.createdAt DESC,m.line,m.id`),
  searchCandidates: db.prepare(`SELECT m.*,b.origin` + base + `
    AND (instr(lower(m.text),?)>0 OR instr(lower(m.source),?)>0 OR instr(lower(m.externalId),?)>0)
    ORDER BY m.createdAt DESC,m.line,m.id LIMIT ?`),
  has: db.prepare("SELECT 1" + base + "AND " + activeSql + " LIMIT 1"),
});

function activeRecords(q, now, owner, { limit = -1, offset = 0 } = {}) {
  const time = now();
  return q.active.all(owner, time, time, limit, offset).map(external);
}

function createExternalNameLookup(owner, q, items) {
  const byExternal = new Map();
  const existingByName = new Set();
  const addName = item => {
    if (!item.externalId) return;
    if (!byExternal.has(item.externalId)) byExternal.set(item.externalId, new Map());
    byExternal.get(item.externalId).set(item.id, item);
  };
  for (const item of items) addName(item);
  return name => {
    if (!existingByName.has(name)) {
      for (const row of q.lookup.all(owner, name)) addName(row);
      existingByName.add(name);
    }
    const bucket = byExternal.get(name);
    return bucket ? [...bucket.values()] : [];
  };
}

function resolvePredecessors(context, item, ids, getName, time, pending) {
  const { owner, q } = context;
  const referenced = [];
  for (const ref of item.supersedes) {
    // A file may replay a previously accepted ID with its *old* status;
    // only the current ledger may attest to an existing predecessor.
    const exact = q.get.get(owner, ref) ?? ids.get(ref);
    const found = (exact ? [exact] : getName(ref)).filter(candidate =>
      candidate.withdrawnAt == null && candidate.kind === item.kind);
    const existing = found.length === 1 ? (q.get.get(owner, found[0].id) ?? found[0]) : null;
    if (!existing || existing.id === item.id || !within(item, time) ||
        existing.withdrawnAt != null || existing.status !== "current") {
      pending(item, "修订关系不明确，未更改原记忆");
      break;
    }
    referenced.push(found[0].id);
  }
  return referenced;
}

function removeRevisionTies(parents, ids, pending) {
  // An arbitrary row order cannot break a tie between concurrent claims
  // on one version. Keep both for review without displacing anything.
  const claims = new Map();
  for (const [child, refs] of parents) {
    for (const id of new Set(refs)) {
      if (!claims.has(id)) claims.set(id, []);
      claims.get(id).push(child);
    }
  }
  for (const children of claims.values()) {
    if (children.length <= 1) continue;
    for (const id of children) {
      pending(ids.get(id), "多条修订指向同一旧版本，请核对冲突");
      parents.delete(id);
    }
  }
}

function pruneRevisionCycles(parents, ids, pending) {
  // A chain of approved revisions is valid. A cycle is not a revision order.
  const complete = new Set();
  const inPath = new Set();
  function visit(id) {
    if (complete.has(id)) return;
    if (inPath.has(id) || inPath.size > 128) {
      for (const member of inPath) {
        pending(ids.get(member), "修订链存在循环或过深，请核对");
        parents.delete(member);
      }
      return;
    }
    if (!parents.has(id)) return;
    inPath.add(id);
    for (const ancestor of parents.get(id)) {
      visit(ancestor);
      if (ids.get(ancestor)?.status === "candidate" && parents.has(id)) {
        pending(ids.get(id), "所依赖的修订尚未确认");
        parents.delete(id);
      }
    }
    inPath.delete(id);
    complete.add(id);
  }
  for (const key of parents.keys()) visit(key);
}

function previewData(context, parsed) {
  const { owner, q, now } = context;
  const batchId = "batch-" + parsed.fileDigest.slice(0, 40);
  const prior = q.batch.get(owner, batchId);
  const { fileDigest, ...result } = parsed;
  const ids = new Map(result.items.map(item => [item.id, item]));
  const getName = createExternalNameLookup(owner, q, result.items);
  const time = now();
  const parents = new Map();
  const warn = (item, message) => result.warnings.push({ file: item.file, line: item.line, message });
  const pending = (item, message) => {
    if (item.status === "current") {
      item.status = "candidate";
      result.counts.current--;
      result.counts.candidate++;
    }
    warn(item, message);
  };
  const allocations = [];
  for (const item of result.items) {
    const old = q.get.get(owner, item.id);
    item.existing = Boolean(old);
    if (old) {
      item.withdrawn = old.withdrawnAt != null;
      warn(item, item.withdrawn ? "这条记录已撤回，不会重新启用" : "已存在，不重复写入");
      continue;
    }
    allocations.push(item);
    if (item.kind === "state" && item.expiresAt === null) {
      if (item.observedAt != null) item.expiresAt = item.observedAt + week;
      else item.expiresAfterDays = 7;
      warn(item, "临时状态无截止日期，按记录时间或迁入日起保留 7 天");
    }
    if (item.status !== "current") continue;
    if (item.expiresAt != null && item.expiresAt <= time) warn(item, "已过期，仅可查档");
    if (item.observedAt != null && item.observedAt > time) warn(item, "记录时间在未来，生效前不会召回");
    if (item.externalId && getName(item.externalId).some(other =>
      other.id !== item.id && other.status === "current" && other.kind === item.kind &&
      other.sourceId === item.sourceId && !item.supersedes.includes(other.id))) {
      pending(item, "相同来源编号已有不同内容，请核对冲突");
      continue;
    }
    if (!item.supersedes.length) continue;
    const referenced = resolvePredecessors(context, item, ids, getName, time, pending);
    if (item.status === "current") parents.set(item.id, referenced);
  }
  removeRevisionTies(parents, ids, pending);
  pruneRevisionCycles(parents, ids, pending);
  const reviewDigest = prior?.reviewDigest ?? digest([
    fileDigest,
    result.items.map(item => [item.id, item.status, item.existing]),
    [...parents],
  ]);
  return {
    result: {
      ...result,
      digest: reviewDigest,
      batchId,
      replayed: Boolean(prior),
      withdrawn: prior?.withdrawnAt != null,
      pendingInsert: prior ? 0 : allocations.length,
    },
    parents,
    allocations,
    prior,
  };
}

function insertMemory(context, item, batchId, time) {
  const { owner, q } = context;
  const expiresAt = item.expiresAt ??
    (item.kind === "state" ? (item.observedAt ?? time) + week : null);
  q.put.run(
    owner, item.id, batchId, item.externalId, item.kind, item.text, item.source,
    item.sourceId, item.file, item.line, item.evidence, item.observedAt, expiresAt,
    item.originalObservedAt, item.originalExpiresAt, item.status, item.status,
    JSON.stringify(item.supersedes), time,
  );
  q.change.run(owner, item.id, "created", time, null);
}

function replaceMemory(context, id, successor, time) {
  const { owner, q } = context;
  const before = q.get.get(owner, id);
  if (!before || before.withdrawnAt != null || before.status === "superseded") return;
  if (before.status === "current") {
    q.revise.run("superseded", owner, id);
    q.change.run(owner, id, "superseded", time, successor);
  }
}

function confirmImport(context, files, expectedDigest) {
  const { owner, db, q, now, tx } = context;
  const parsed = readSelection(files, owner);
  if (!parsed.total) problem("没有可迁入的记忆，请检查预览中跳过的项目");
  return tx(() => {
    const { result, parents, allocations, prior } = previewData(context, parsed);
    if (expectedDigest !== result.digest) problem("资料或冲突状态已变化，请重新预览");
    if (prior) return receipt(prior, true);
    const time = now();
    const batchId = result.batchId;
    q.addBatch.run(owner, batchId, result.digest, "import", time, result.total, allocations.length);
    for (const item of allocations) insertMemory(context, item, batchId, time);
    for (const [successor, ancestors] of parents) {
      for (const ancestor of ancestors) replaceMemory(context, ancestor, successor, time);
    }
    const stored = db.prepare("SELECT count(*) n FROM qx_memories WHERE owner=? AND batchId=?")
      .get(owner, batchId).n;
    if (stored !== allocations.length || allocations.some(item => {
      const row = q.get.get(owner, item.id);
      return !row || row.batchId !== batchId || row.text !== item.text || row.source !== item.source;
    })) {
      problem("迁入核验失败，已回滚");
    }
    return receipt(q.batch.get(owner, batchId));
  });
}

function withdrawBatch(context, batchId) {
  const { owner, db, q, now, tx } = context;
  return tx(() => {
    const old = q.batch.get(owner, batchId);
    if (!old) problem("找不到此私人批次");
    if (old.withdrawnAt != null) return receipt(old, true);
    const time = now();
    db.prepare("UPDATE qx_batches SET withdrawnAt=? WHERE owner=? AND batchId=?")
      .run(time, owner, batchId);
    db.prepare("INSERT INTO qx_memory_changes(owner,id,action,at) SELECT owner,id,'withdrawn',? FROM qx_memories WHERE owner=? AND batchId=?")
      .run(time, owner, batchId);
    if (db.prepare("SELECT 1" + base + " AND m.batchId=? LIMIT 1").get(owner, batchId)) {
      problem("撤回未生效，已回滚");
    }
    return { ...receipt(q.batch.get(owner, batchId)), inserted: 0 };
  });
}

function statusSummary(context) {
  const { owner, db, now, read } = context;
  return read(() => {
    const counts = specStatus();
    const kinds = {};
    const time = now();
    let total = 0;
    let active = 0;
    for (const row of db.prepare(
      "SELECT m.status,m.kind,count(*) n,sum(" + activeSql + ") usable" + base + "GROUP BY m.status,m.kind",
    ).all(time, time, owner)) {
      counts[row.status] += row.n;
      kinds[row.kind] = (kinds[row.kind] ?? 0) + row.n;
      total += row.n;
      active += row.usable;
    }
    const batches = db.prepare(
      "SELECT batchId,origin,total,inserted,createdAt,withdrawnAt FROM qx_batches WHERE owner=? AND origin IN ('import','owner-note') ORDER BY createdAt DESC,batchId",
    ).all(owner).map(row => ({ ...row }));
    const candidates = db.prepare(
      "SELECT m.*,b.origin" + base + "AND m.status='candidate' ORDER BY m.createdAt DESC,m.line LIMIT 50",
    ).all(owner).map(external);
    return { total, active, counts, kinds, batches, candidates };
  });
}

function writeMemory(context, raw, origin = "automatic") {
  const { owner, db, q, now, tx } = context;
  const manual = origin === "owner-note";
  const { item } = normalize(raw, {
    file: manual ? "桌面手记" : "本机生活",
    line: 1,
    scopeId: owner,
    automatic: !manual,
  });
  return tx(() => {
    const prior = q.get.get(owner, item.id);
    if (prior) return { ...external(prior), inserted: false };
    if (item.externalId) {
      const old = db.prepare(
        "SELECT m.*,b.origin,b.withdrawnAt FROM qx_memories m JOIN qx_batches b USING(owner,batchId) WHERE m.owner=? AND m.externalId=? AND m.sourceId=? AND m.kind=? ORDER BY m.createdAt DESC",
      ).all(owner, item.externalId, item.sourceId, item.kind);
      const match = old.find(row => folded(row.text) === folded(item.text));
      if (match) return { ...external(match), inserted: false };
      if (old.some(row =>
        row.withdrawnAt == null && row.status === "current" && !item.supersedes.includes(row.id))) {
        item.status = "candidate";
      }
    }
    const time = now();
    item.observedAt ??= time;
    if (item.supersedes.some(id => {
      const parent = q.get.get(owner, id);
      return !parent || parent.withdrawnAt != null || parent.kind !== item.kind ||
        parent.status !== "current" || !within(item, time);
    })) {
      item.status = "candidate";
    }
    const batchId = (manual ? "note-" : "event-") + item.id.slice(4);
    q.addBatch.run(owner, batchId, item.id, origin, time, 1, 1);
    insertMemory(context, item, batchId, time);
    if (item.status === "current") {
      for (const parent of item.supersedes) replaceMemory(context, parent, item.id, time);
    }
    return { ...external(q.get.get(owner, item.id)), inserted: true };
  });
}

function reviseMemory(context, id, next) {
  const { owner, q, now, tx } = context;
  return tx(() => {
    const old = q.get.get(owner, id);
    const time = now();
    if (!old || old.withdrawnAt != null ||
        old.status !== (next === "superseded" ? "current" : "candidate")) {
      problem("记忆状态已变化");
    }
    if (next === "current" && (!within(old, time) ||
        (old.originalExpiresAt && old.expiresAt == null) ||
        (old.originalObservedAt && old.observedAt == null))) {
      problem("这条记忆不在有效期内");
    }
    const row = external(old);
    if (next === "current") {
      const links = new Set();
      for (const ref of row.supersedes) {
        const exact = q.get.get(owner, ref);
        const matches = (exact ? [exact] : q.lookup.all(owner, ref)).filter(candidate =>
          candidate.kind === row.kind && candidate.id !== id &&
          candidate.withdrawnAt == null && candidate.status === "current");
        if (matches.length !== 1) problem("无法确认修订对象，请先核对冲突");
        links.add(matches[0].id);
      }
      if (row.externalId && q.lookup.all(owner, row.externalId).some(other =>
        other.kind === row.kind && other.status === "current" &&
        other.sourceId === row.sourceId && !links.has(other.id))) {
        problem("请先处理旧记录");
      }
      for (const parent of links) replaceMemory(context, parent, id, time);
    }
    q.revise.run(next, owner, id);
    q.change.run(owner, id, next, time, null);
    return external(q.get.get(owner, id));
  });
}

function searchRecords(context, query, limit = 20) {
  const { owner, q, now } = context;
  const needle = typeof query === "string" ? folded(query) : "";
  if (!needle || needle.length > 512) return [];
  const results = [];
  const time = now();
  const max = Number.isSafeInteger(limit) ? Math.max(1, Math.min(limit, 100)) : 20;
  // Fast path: SQLite instr(lower(...), needle) matches ASCII and exact Unicode without
  // allocating JS objects for every row. Fall back to NFKC-folded full scan when fewer than
  // `max` rows match and the query might rely on fullwidth/compat folding.
  const seen = new Set();
  const pushRow = row => {
    if (seen.has(row.id)) return;
    seen.add(row.id);
    const current = row.status === "current" && within(row, time);
    let status = row.status;
    if (row.status === "current" && !current) {
      status = row.expiresAt != null && row.expiresAt <= time ? "expired" : "future";
    }
    results.push({ ...external(row), status, active: current });
  };
  for (const row of q.searchCandidates.all(owner, needle, needle, needle, max)) pushRow(row);
  if (results.length < max) {
    for (const row of q.visible.iterate(owner)) {
      if (seen.has(row.id)) continue;
      if (!folded(row.text).includes(needle) && !folded(row.source).includes(needle) &&
          !folded(row.externalId).includes(needle)) {
        continue;
      }
      pushRow(row);
      if (results.length >= max) break;
    }
  }
  return results;
}

function reviewMemory(context, id, approved) {
  if (typeof approved !== "boolean") problem("请选择保留或拒绝");
  return reviseMemory(context, id, approved ? "current" : "rejected");
}

function hasActiveRecords(context) {
  const { owner, q, now } = context;
  const time = now();
  return Boolean(q.has.get(owner, time, time));
}

function indexableRecords(context, { audit = false } = {}) {
  if (audit) return context.q.indexRows.all(context.owner);
  return context.records().filter(record => record.kind !== "identity");
}

function recallRecords(context, query, options = {}) {
  return choose(context.records(), query, { ...options, now: context.now() });
}

function memoryChanges(context, id) {
  return context.db.prepare(
    "SELECT action,at,successor FROM qx_memory_changes WHERE owner=? AND id=? ORDER BY seq",
  ).all(context.owner, id).map(row => ({ ...row }));
}

function bindPartition(owner, deps) {
  const context = { owner, ...deps };
  const api = Object.freeze({
    preview: files => {
      const parsed = readSelection(files, owner);
      return context.read(() => previewData(context, parsed).result);
    },
    import: (files, expectedDigest) => confirmImport(context, files, expectedDigest),
    withdraw: batchId => withdrawBatch(context, batchId),
    status: () => statusSummary(context),
    records: options => context.records(options),
    write: raw => writeMemory(context, raw),
    hasRecords: () => hasActiveRecords(context),
    indexable: options => indexableRecords(context, options),
    recall: (query, options) => recallRecords(context, query, options),
    search: (query, limit) => searchRecords(context, query, limit),
    review: (id, approved) => reviewMemory(context, id, approved),
    retire: id => reviseMemory(context, id, "superseded"),
    changes: id => memoryChanges(context, id),
    close: () => context.db.close(),
  });
  return {
    api,
    insert: (item, batchId, time) => insertMemory(context, item, batchId, time),
    replace: (id, successor, time) => replaceMemory(context, id, successor, time),
    writeOwnerNote: raw => writeMemory(context, raw, "owner-note"),
  };
}

/** Caller must supply the trusted private account partition, never an imported
 * owner, model argument, query parameter, QQ/group ID or caller-selected path. */
export function openMemory(dataRoot, scopeId, { now = Date.now, extend, readOnlyDb } = {}) {
  if (typeof scopeId !== "string" || !scopeId.trim() || scopeId.length > 256 || scopeId.includes("\0")) {
    problem("缺少私人账户");
  }
  const db = readOnlyDb ?? database(dataRoot);
  if (readOnlyDb && (!db.isTransaction ||
      !db.prepare("PRAGMA query_only").get().query_only ||
      db.prepare("PRAGMA application_id").get().application_id !== APP_ID ||
      db.prepare("PRAGMA user_version").get().user_version !== 1)) {
    problem("只读验收需要已固定的私人记忆快照");
  }
  const q = statements(db);
  // Trusted synchronous extensions compose the stock write/read operations
  // inside one transaction. Never hand a route or model this binding.
  const tx = fn => db.isTransaction ? fn() : transaction(db, true, fn);
  const read = fn => db.isTransaction ? fn() : transaction(db, false, fn);
  const activeFor = (owner, options) => activeRecords(q, now, owner, options);
  const bind = owner => bindPartition(owner, {
    db,
    q,
    now,
    tx,
    read,
    records: options => activeRecords(q, now, owner, options),
  });
  try {
    const { api, insert, replace, writeOwnerNote } = bind(scopeId);
    return extend ? extend(api, {
      db, tx, read, insert, replace, writeOwnerNote, bind, activeRecords: activeFor,
    }) : api;
  } catch (error) {
    if (!readOnlyDb) db.close();
    throw error;
  }
}
