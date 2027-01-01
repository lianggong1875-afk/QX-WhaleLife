/** 分区作用域向量索引与墓碑表（SQLite）的持久化与审计核对；仅存向量与版本摘要不存原文权威，依赖 core/select.mjs、hybrid.mjs 与 providers.mjs。 */
import {DatabaseSync} from "node:sqlite";
import {transaction} from "../../assets/private-store.mjs";
import {createHash} from "node:crypto";
import {closeSync, lstatSync, openSync} from "node:fs";
import {checkedScope, scopeAllows, validId} from "../core/select.mjs";
import {normalizeVector, vectorCosine} from "./providers.mjs";
import {eligibleRecords} from "./hybrid.mjs";

export const REVISION = 1;
const appId = 0x51585637;
const maxVectors = 4096;
const providerKeyValid = p => typeof p === "string" && /^[a-f0-9]{64}$/.test(p);
const revisionOk = r => Number.isSafeInteger(r) && r>0;
const dimensionsOk = d => Number.isInteger(d) && d>0 && d <= 8192;
const sourceDigest = (partition, record) => createHash("sha256")
  .update(JSON.stringify([partition, record.id, record.rev, record.text])).digest("hex");
const evidenceOk = r => r && validId(r.id) && revisionOk(r.rev) && typeof r.text === "string" && r.text.trim() &&
  r.text.length <= 4096 && r.state === "approved" && !r.tombstoned && !r.supersededBy;

function ownedFile(path) {
  if (path === ":memory:")return;
  try {closeSync(openSync(path, "wx", 0o600));} catch (e) {if (e.code !== "EEXIST")throw e;}
  const stat = lstatSync(path);
  // 拒绝符号链接或多重硬链接的向量库文件，确保索引读写严格限定在受管本地文件内。
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)throw Error("unsafe-memory-vector-index");
}
function ownedPartition(scope) {
  const s = checkedScope(scope);
  if (!s)throw Error("invalid-vector-index-scope");
  return {s, key: JSON.stringify([s.persona, s.kind, s.id, s.project ?? ""])};
}
function encode(vector, dims) {
  const norm = normalizeVector(vector, dims);
  const buf = Buffer.allocUnsafe(norm.length*4);
  for (let i = 0; i<norm.length; i++)buf.writeFloatLE(norm[i], i*4);
  return buf;
}
function decode(bytes, dims) {
  if (bytes.byteLength !== dims*4)throw Error("invalid-memory-vector");
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const result = new Float32Array(dims);
  for (let i = 0; i<dims; i++) {const n = view.readFloatLE(i*4); if (!Number.isFinite(n))throw Error("invalid-memory-vector"); result[i] = n;}
  return result;
}

// v07 indexed individual, manually selected session notes, not the full owner ledger.
export function auditScopedVectors(db, {scope, records, provider, now = Date.now()}) {
  if (db.prepare('PRAGMA application_id').get().application_id !== appId || db.prepare('PRAGMA user_version').get().user_version !== REVISION)
    throw Error('unknown-memory-vector-index');
  const {key} = ownedPartition(scope);
  const rows = new Map(records.map(row => [row.id, row]));
  const tombs = new Map(db.prepare('SELECT record_id,source_revision FROM qx_vector_tombstone WHERE partition=?')
    .all(key).map(x => [x.record_id, x.source_revision]));
  const index = {withheld: ({id, revision}) => (tombs.get(id) ?? 0) >= revision};
  const active = new Set(eligibleRecords({scope, records, grants: [], index, historical: true, now}).map(x => x.id));
  const out = {mode: 'manual', enabled: !!provider, eligible: active.size, excluded: records.length-active.size,
    ready: 0, otherProvider: 0, staleVersion: 0, sourceChanged: 0, withdrawn: 0, orphan: 0, inactive: 0, invalid: 0};
  for (const v of db.prepare('SELECT * FROM qx_vector WHERE partition=?').iterate(key)) {
    const row = rows.get(v.record_id);
    if ((tombs.get(v.record_id) ?? 0) >= v.source_revision || row?.state === 'forgotten')out.withdrawn++;
    else if (!row)out.orphan++;
    else if (!active.has(row.id))out.inactive++;
    else if (row.rev !== v.source_revision)out.staleVersion++;
    else if (sourceDigest(key, row) !== v.source_digest)out.sourceChanged++;
    else if (!dimensionsOk(v.dims) || vectorCosine(v.vector, null, v.dims)<0)out.invalid++;
    else if (provider?.providerKey !== v.provider_key)out.otherProvider++;
    else if (provider.dimensions !== v.dims)out.invalid++;
    else out.ready++;
  }
  return out;
}

export function openScopedVectorIndex(path) {
  ownedFile(path);
  const db = new DatabaseSync(path);
  try {
    const id = db.prepare("PRAGMA application_id").get().application_id;
    const rev = db.prepare("PRAGMA user_version").get().user_version;
    if (id === appId ? rev !== REVISION : (id !== 0 || rev !== 0 || db.prepare("SELECT COUNT(*) n FROM sqlite_schema").get().n !== 0))
      throw Error("unknown-memory-vector-index");
    db.exec(`PRAGMA busy_timeout=2500; PRAGMA secure_delete=ON; BEGIN IMMEDIATE;
      PRAGMA application_id=${appId}; PRAGMA user_version=${REVISION};
      CREATE TABLE IF NOT EXISTS qx_vector (
        partition TEXT NOT NULL, record_id TEXT NOT NULL, source_revision INTEGER NOT NULL,
        source_digest TEXT NOT NULL, provider_key TEXT NOT NULL, dims INTEGER NOT NULL,
        vector BLOB NOT NULL,
        PRIMARY KEY(partition,record_id,provider_key)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS qx_vector_tombstone (
        partition TEXT NOT NULL, record_id TEXT NOT NULL, source_revision INTEGER NOT NULL,
        PRIMARY KEY(partition,record_id)
      ) STRICT, WITHOUT ROWID;
      COMMIT;`);
  } catch (e) {db.close(); throw e;}
  const tomb = db.prepare("SELECT source_revision FROM qx_vector_tombstone WHERE partition=? AND record_id=?");
  const bury = db.prepare("INSERT INTO qx_vector_tombstone VALUES(?,?,?) ON CONFLICT(partition,record_id) DO UPDATE SET source_revision=MAX(source_revision,excluded.source_revision)");
  const purge = db.prepare("DELETE FROM qx_vector WHERE partition=? AND record_id=? AND source_revision<=?");
  const get = db.prepare("SELECT source_revision,source_digest,dims,vector FROM qx_vector WHERE partition=? AND record_id=? AND provider_key=?");
  const newest = db.prepare("SELECT MAX(source_revision) rev FROM qx_vector WHERE partition=? AND record_id=?");
  const count = db.prepare("SELECT COUNT(*) n FROM qx_vector");
  const write = db.prepare("INSERT INTO qx_vector VALUES(?,?,?,?,?,?,?) ON CONFLICT(partition,record_id,provider_key) DO UPDATE SET source_revision=excluded.source_revision,source_digest=excluded.source_digest,dims=excluded.dims,vector=excluded.vector");
  const trimOld = db.prepare("DELETE FROM qx_vector WHERE partition=? AND record_id=? AND source_revision<?");
  const tx = fn => transaction(db, fn);
  function stale(key, id, revision) {return (tomb.get(key, id)?.source_revision ?? 0) >= revision;}
  function withheld({scope, id, revision}) {
    if (!validId(id) || !revisionOk(revision))return true;
    return stale(ownedPartition(scope).key, id, revision);
  }
  function put({scope, record, grants = [], providerKey, vector, dimensions = vector?.length}) {
    const {s, key} = ownedPartition(scope);
    if (!providerKeyValid(providerKey) || !dimensionsOk(dimensions) || !evidenceOk(record) || !scopeAllows(record, s, grants))
      throw Error("invalid-vector-index-write");
    const digest = sourceDigest(key, record), body = encode(vector, dimensions);
    return tx(() => {
      if (stale(key, record.id, record.rev) || (newest.get(key, record.id)?.rev ?? 0)>record.rev)return false;
      const old = get.get(key, record.id, providerKey);
      if (old?.source_revision === record.rev && old.source_digest !== digest)throw Error("vector-index-record-revision-conflict");
      if (old?.source_revision === record.rev && old.dims !== dimensions)throw Error("vector-index-provider-revision-conflict");
      trimOld.run(key, record.id, record.rev);
      if (!old && count.get().n >= maxVectors)throw Error("memory-vector-index-limit");
      write.run(key, record.id, record.rev, digest, providerKey, dimensions, body);
      return true;
    });
  }
  function candidates({scope, records, grants = [], providerKey, dimensions, signal}) {
    const {s, key} = ownedPartition(scope);
    if (!providerKeyValid(providerKey) || !dimensionsOk(dimensions) || !Array.isArray(records) || records.length>2000)
      throw Error("invalid-vector-index-read");
    const rows = [];
    for (const record of records) {
      signal?.throwIfAborted();
      if (!evidenceOk(record) || !scopeAllows(record, s, grants) || stale(key, record.id, record.rev))continue;
      const response = get.get(key, record.id, providerKey);
      if (!response || response.source_revision !== record.rev || response.dims !== dimensions ||
         response.source_digest !== sourceDigest(key, record))continue;
      rows.push({id: record.id, vector: decode(response.vector, dimensions)});
    }
    return rows;
  }
  function forget({scope, id, revision}) {
    const {key} = ownedPartition(scope);
    if (!validId(id) || !revisionOk(revision))throw Error("invalid-vector-index-tombstone");
    return tx(() => {bury.run(key, id, revision); return Number(purge.run(key, id, revision).changes);});
  }
  return Object.freeze({put, candidates, withheld, forget, close: () => db.close()});
}
