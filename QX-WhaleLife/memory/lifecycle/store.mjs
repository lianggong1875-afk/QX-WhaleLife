/** 生命周期记忆账本与变更回执（SQLite）的持久化存储及证据读取器；不执行检索排序，通过 rev 乐观锁与非符号链接门禁保障一致性，依赖 core/select.mjs。 */
import { DatabaseSync } from "node:sqlite";
import { lstatSync, openSync, closeSync } from "node:fs";
import { checkedScope, scopeAllows, validId, fingerprint } from "../core/select.mjs";
import { halfLifeDays } from "./lifecycle.mjs";
const ranges = new Set(["identity", "relationship", "private", "group", "engineering", "task"]);
const realEvidence = new Set(["user-confirmed", "user-stated", "activity-completed"]);
const factKind = new Set(["fact", "preference", "experience", "interpretation", "hypothesis", "fiction", "external"]);
const sourceKind = new Set([...realEvidence, "virtual", "external", "model-hypothesis"]);
const DAY = 86_400_000;

function fail(message) {throw Error(message);}
function string(value, n) {if (typeof value !== "string" || !value.trim() || value.length>n)fail("Invalid memory text"); return value.trim();}
function ident(value) {if (!validId(value))fail("Invalid memory identifier"); return value;}
function validTime(t) {return Number.isSafeInteger(t) && t >= 0;}
function secureFile(path) {
  try {closeSync(openSync(path, "wx", 0o600));}
  catch (e) {if (e.code !== "EEXIST")throw e;}
  const stat = lstatSync(path);
  // 仅允许打开单一硬链接的普通文件，防止符号链接重定向到非受管数据库。
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)fail("Unsafe memory store");
}
function toScope(s) {
  if (!s || !ranges.has(s.kind))fail("Invalid scope");
  const persona = ident(s.persona), scopeId = ident(s.scopeId);
  if (s.kind === "identity" && scopeId !== persona)fail("Invalid identity scope");
  return {kind: s.kind, persona, scopeId, project: s.kind === "task" ? ident(s.project) : ""};
}
function sameScope(a, b) {return ["kind", "persona", "scopeId", "project"].every(k => a[k] === b[k]);}
function decode(row, visible = true) {
  if (!row)return null;
  return {...row, text: visible ? row.text : "", derivedFrom: JSON.parse(row.derivedFrom)};
}
/** This is only for fresh native auxiliary evidence databases, never WhaleLife/DSH/Horon or imported production data. */
export function createLifecycleLedger(path, {clock = Date.now} = {}) {
  if (path !== ":memory:")secureFile(path);
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=2500;");
    const expected = 51480601;
    const id = db.prepare("PRAGMA application_id").get().application_id;
    if (id !== expected && (id !== 0 || db.prepare("SELECT count(*) AS n FROM sqlite_schema").get().n>0))fail("Unrecognized memory store");
    db.exec(`BEGIN IMMEDIATE; PRAGMA application_id=${expected};
      CREATE TABLE IF NOT EXISTS memory_record(
        id TEXT PRIMARY KEY,kind TEXT NOT NULL,persona TEXT NOT NULL,scopeId TEXT NOT NULL,project TEXT NOT NULL,
        text TEXT NOT NULL, canonicalKey TEXT NOT NULL,tier TEXT NOT NULL,classification TEXT NOT NULL,
        occurredAt INTEGER NOT NULL,effectiveAt INTEGER NOT NULL,expiresAt INTEGER,updatedAt INTEGER NOT NULL,
        importance INTEGER NOT NULL,trust REAL NOT NULL,lastConfirmedAt INTEGER,
        state TEXT NOT NULL CHECK(state IN ('approved','candidate','forgotten')),
        derivedFrom TEXT NOT NULL,supersededBy TEXT,rev INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS memory_scope ON memory_record(persona,kind,scopeId,project);
      CREATE TABLE IF NOT EXISTS memory_evidence(
        id TEXT PRIMARY KEY,record TEXT NOT NULL REFERENCES memory_record(id),type TEXT NOT NULL,seenAt INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS memory_changes(
        seq INTEGER PRIMARY KEY,record TEXT NOT NULL REFERENCES memory_record(id), action TEXT NOT NULL,
        at INTEGER NOT NULL,rev INTEGER NOT NULL,source TEXT
      ) STRICT;
      COMMIT;`);
  } catch (e) {db.close(); throw e;}
  const get = db.prepare("SELECT * FROM memory_record WHERE id=?");
  const {inScope, snapshot} = evidenceReader(db);
  const duplicate = db.prepare("SELECT id FROM memory_record WHERE persona=? AND kind=? AND scopeId=? AND project=? AND canonicalKey=? AND state!='forgotten' AND supersededBy IS NULL LIMIT 1");
  const add = db.prepare("INSERT INTO memory_record VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,1)");
  const byEvidence = db.prepare("SELECT * FROM memory_evidence WHERE id=?");
  const evidence = db.prepare("INSERT INTO memory_evidence VALUES(?,?,?,?)");
  const receipt = db.prepare("INSERT INTO memory_changes(record,action,at,rev,source) VALUES(?,?,?,?,?)");
  const change = db.prepare("UPDATE memory_record SET state=?,updatedAt=?,lastConfirmedAt=?,supersededBy=?,rev=rev+1 WHERE id=? AND rev=?");
  const history = db.prepare("SELECT action,at,rev,source FROM memory_changes WHERE record=? ORDER BY seq");
  const now = () => {const t = clock(); if (!validTime(t))fail("Invalid ledger clock"); return t;};
  function tx(fn) {db.exec("BEGIN IMMEDIATE"); try {const r = fn(); db.exec("COMMIT"); return r;} catch (e) {db.exec("ROLLBACK"); throw e;}}
  function scopedRecord(scope, id) {
    const row = get.get(ident(id));
    if (!row || !sameScope(toScope(scope), row))fail("Record scope or revision does not match");
    return row;
  }
  function checkRev(row, rev) {
    if (!Number.isSafeInteger(rev) || row.rev !== rev)fail("Record scope or revision does not match");
    return row;
  }
  /** source is resolved by a trusted subsystem; model/tool text must never supply its own trusted receipt. */
  function record(scope, input, source) {
    const key = toScope(scope);
    const t = now();
    const id = ident(input.id), text = string(input.text, 1600), receiptId = ident(source?.id);
    if (!sourceKind.has(source.type) || !factKind.has(input.classification) || !Object.hasOwn(halfLifeDays, input.tier))fail("Invalid memory classes");
    const {occurredAt, tier, classification} = input;
    const effectiveAt = input.effectiveAt ?? occurredAt, expiresAt = input.expiresAt ?? null;
    if (!validTime(occurredAt) || occurredAt>t || !validTime(effectiveAt) || effectiveAt<occurredAt ||
      (expiresAt !== null && (!validTime(expiresAt) || expiresAt <= effectiveAt)) ||
      (key.kind === "task" && (expiresAt === null || expiresAt>t+DAY)))fail("Invalid memory timing");
    const severity = ["identity", "relationship"].includes(key.kind) || ["identity", "relationship", "cognition", "fact"].includes(tier) || input.highImpact === true;
    const truth = ["interpretation", "hypothesis", "fiction", "external"].includes(classification);
    const isVerified = realEvidence.has(source.type), auto = isVerified && !severity && !truth;
    const importance = input.importance ?? 3;
    if (!Number.isInteger(importance) || importance<1 || importance>5)fail("Invalid importance");
    const parents = input.derivedFrom ?? [];
    if (!Array.isArray(parents) || parents.length>16 || parents.some(p => !validId(p) || p === id) || new Set(parents).size !== parents.length)fail("Invalid lineage");
    return tx(() => {
      const existing = get.get(id), priorEvidence = byEvidence.get(receiptId);
      if (existing) {
        if (sameScope(key, existing) && existing.text === text && existing.tier === tier && existing.classification === classification &&
           existing.importance === importance && existing.occurredAt === occurredAt && existing.effectiveAt === effectiveAt && existing.expiresAt === expiresAt &&
           existing.derivedFrom === JSON.stringify(parents) && priorEvidence?.record === id && priorEvidence.type === source.type)
          return decode(existing, existing.state !== "forgotten");
        fail("Conflicting record ID");
      }
      if (priorEvidence)fail("Evidence receipt is already assigned");
      if (duplicate.get(key.persona, key.kind, key.scopeId, key.project, fingerprint(text)))fail("Duplicate memory");
      const local = inScope.all(key.persona, key.kind, key.scopeId, key.project);
      if (local.length >= 2000)fail("Scope history is full; do not auto-delete");
      if (parents.some(id => {const p = get.get(id); return !p || !sameScope(key, p) || p.state !== "approved" || p.supersededBy !== null;}))fail("Invalid or unavailable parent scope");
      add.run(id, key.kind, key.persona, key.scopeId, key.project, text, fingerprint(text), tier, classification, occurredAt, effectiveAt, expiresAt, t,
        importance, isVerified ? .85 : .4, isVerified ? occurredAt : null, auto ? "approved" : "candidate", JSON.stringify(parents));
      evidence.run(receiptId, id, source.type, t); receipt.run(id, auto ? "recorded" : "proposed", t, 1, receiptId);
      return decode(get.get(id));
    });
  }
  function confirm(scope, {id, rev, source}) {
    if (!source || !realEvidence.has(source.type))fail("Confirmation needs independent evidence");
    const sourceId = ident(source.id), t = now();
    return tx(() => {
      const row = scopedRecord(scope, id), prior = byEvidence.get(sourceId);
      if (prior?.record === id && prior.type === source.type)return decode(row, row.state !== "forgotten" && !row.supersededBy);
      checkRev(row, rev);
      if (prior || row.state === "forgotten" || row.supersededBy ||
        (row.expiresAt !== null && row.expiresAt <= t) ||
        ["hypothesis", "fiction", "interpretation", "external"].includes(row.classification) ||
        (row.state === "candidate" && source.type !== "user-confirmed"))fail("Independent confirmation is not permitted");
      change.run("approved", t, t, null, id, rev);
      evidence.run(sourceId, id, source.type, t); receipt.run(id, "confirmed", t, rev+1, sourceId);
      return decode(get.get(id));
    });
  }
  function withdraw(scope, {id, rev}) {
    const t = now();
    return tx(() => {
      const first = scopedRecord(scope, id);
      if (first.state === "forgotten")return decode(first, false);
      checkRev(first, rev);
      const rows = inScope.all(first.persona, first.kind, first.scopeId, first.project).map(row => decode(row));
      const hidden = new Set([id]); let progress = true;
      while (progress) {
        progress = false;
        for (const row of rows)if (!hidden.has(row.id) && row.derivedFrom.some(parent => hidden.has(parent))) {hidden.add(row.id); progress = true;}
      }
      for (const row of rows.filter(v => hidden.has(v.id) && v.state !== "forgotten")) {
        change.run("forgotten", t, row.lastConfirmedAt, row.supersededBy, row.id, row.rev);
        receipt.run(row.id, row.id === id ? "withdrawn" : "withdrawn-dependency", t, row.rev+1, id === row.id ? null : id);
      }
      return decode(get.get(id), false);
    });
  }
  function supersede(scope, {id, rev, replacement, source}) {
    const t = now();
    if (source?.type !== "user-confirmed")fail("Supersession requires a trusted user confirmation");
    const proof = ident(source.id), replacementId = ident(replacement);
    return tx(() => {
      const row = scopedRecord(scope, id), fresh = get.get(replacementId), prior = byEvidence.get(proof);
      if (row.supersededBy === replacementId && prior?.record === id && prior.type === source.type)return decode(row, false);
      checkRev(row, rev);
      if (!fresh || id === replacementId || !sameScope(row, fresh) || row.state !== "approved" || row.supersededBy ||
        fresh.state !== "approved" || fresh.supersededBy || fresh.classification !== row.classification ||
        fresh.effectiveAt>t || JSON.parse(fresh.derivedFrom).includes(id) || prior)fail("Supersession conflict");
      change.run(row.state, t, row.lastConfirmedAt, replacementId, id, rev);
      evidence.run(proof, id, source.type, t); receipt.run(id, "superseded", t, rev+1, proof);
      return decode(get.get(id), false);
    });
  }
  function restore(scope, {id, rev, source}) {
    if (source?.type !== "user-confirmed")fail("Restoration requires a trusted user confirmation");
    const proof = ident(source.id), t = now();
    return tx(() => {
      const row = scopedRecord(scope, id), prior = byEvidence.get(proof);
      if (prior?.record === id && prior.type === source.type &&
         history.all(id).some(v => v.action === "restored" && v.source === proof))return decode(row, row.state === "approved" && !row.supersededBy);
      checkRev(row, rev);
      if (prior || row.state !== "forgotten" || row.supersededBy ||
        ["hypothesis", "fiction", "interpretation", "external"].includes(row.classification) ||
        (row.expiresAt !== null && row.expiresAt <= t) ||
        duplicate.get(row.persona, row.kind, row.scopeId, row.project, row.canonicalKey) ||
        JSON.parse(row.derivedFrom).some(id => {const parent = get.get(id); return !parent || parent.state !== "approved" || parent.supersededBy;}))
        fail("Cannot restore this record or its source is still withdrawn");
      change.run("approved", t, t, null, id, rev);
      evidence.run(proof, id, source.type, t); receipt.run(id, "restored", t, rev+1, proof);
      return decode(get.get(id));
    });
  }
  function audit(scope, id) {
    const row = get.get(ident(id));
    if (!row || !sameScope(toScope(scope), row))return [];
    return history.all(id);
  }
  return {record, confirm, withdraw, supersede, restore, snapshot, audit, close: () => db.close()};
}

export function evidenceReader(db) {
  const inScope = db.prepare("SELECT * FROM memory_record WHERE persona=? AND kind=? AND scopeId=? AND project=? ORDER BY occurredAt DESC,id");
  const worldSource = db.prepare("SELECT 1 FROM memory_changes c JOIN memory_evidence e ON e.id=c.source " +
    "WHERE c.record=? AND c.rev=1 AND c.action='recorded' AND e.type='activity-completed'");
  function snapshot(scope, grants = [], {worldOnly = false} = {}) {
    const key = checkedScope(scope);
    if (!key)return {records: [], grants: []};
    const scopes = [[key.kind, key.id, key.project ?? ""]];
    if (["private", "group"].includes(key.kind))scopes.push(["identity", key.persona, ""]);
    if (key.kind === "task")scopes.push(["engineering", key.project, ""]);
    const authorized = (Array.isArray(grants) ? grants : []).filter(g => g?.approved === true &&
      g.persona === key.persona && g.partitionId === key.id && validId(g.relationshipId));
    if (key.kind === "private")
      scopes.push(...[...new Set(authorized.map(g => g.relationshipId))].slice(0, 20).map(id => ["relationship", id, ""]));
    const records = scopes.flatMap(details => inScope.all(key.persona, ...details)).filter(row => scopeAllows(row, key, authorized) &&
      (!worldOnly || row.derivedFrom === '[]' && row.classification === 'experience' && worldSource.get(row.id)))
      .map(row => decode(row, row.state === "approved" && !row.supersededBy));
    return {records, grants: authorized};
  }
  return {inScope, snapshot};
}
