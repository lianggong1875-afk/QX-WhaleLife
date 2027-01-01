/** v0.5 分区审核记忆账本（SQLite）的读写、状态流转与授权绑定管理；不承担语义检索或模型调用，依赖 core/select.mjs 与 assets/private-store.mjs。 */
import { DatabaseSync } from "node:sqlite";
import { transaction } from "../../assets/private-store.mjs";
import { closeSync, constants, lstatSync, openSync } from "node:fs";
import { checkedScope, fingerprint, validId } from "./select.mjs";

const kinds = new Set(["identity", "relationship", "private", "group", "engineering", "task"]);
const dayMs = 86_400_000;
function inputText(value, max) {
  if (typeof value !== "string" || !value.trim() || value.length>max) throw Error("记忆正文或来源无效");
  return value.trim();
}
function key(value) {
  if (!validId(value)) throw Error("无效记忆标识");
  return value;
}
function assertRevision(value) {
  if (!Number.isSafeInteger(value) || value<0) throw Error("无效记忆版本");
}
function decode(row) {
  if (!row) return null;
  return {...row};
}

/** QX approved annotations only. Do not point this to WhaleLife/Horon databases. */
const fields = "persona,kind,scopeId,project,id,text,origin,importance,updatedAt,expiresAt,state,rev";
const listSQL = `SELECT ${fields} FROM qx05_approved_memory WHERE persona=? AND kind=? AND scopeId=? AND project=? ORDER BY updatedAt DESC,id`;
export function createScopedMemory(path, {clock = Date.now, archiveOnly = false} = {}) {
  if (archiveOnly) {
    const stat = lstatSync(path, {throwIfNoEntry: false});
    if (!stat)return {list: () => [], close() {}};
    if (!stat.isFile())throw Error("会话档案必须是本应用目录内的普通文件");
    const db = new DatabaseSync(path, {readOnly: true});
    try {
      const list = db.prepare(listSQL);
      return {list: spec => list.all(...group(spec)).map(decode), close: () => db.close()};
    } catch (error) {db.close(); throw error;}
  }
  if (path !== ":memory:") {
    // Do not follow a replacement link into a different application's data.
    try {closeSync(openSync(path, constants.O_CREAT|constants.O_EXCL|constants.O_RDWR, 0o600));}
    catch (error) {if (error.code !== "EEXIST")throw error;}
    if (!lstatSync(path).isFile()) throw Error("审核账本必须是本应用目录内的普通文件");
  }
  const db = new DatabaseSync(path);
  // 禁用 trusted_schema 并开启外键约束，防止打开外部或受损账本时执行非预期 SQL 钩子。
  db.exec("PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;");
  try {db.exec(`
    CREATE TABLE IF NOT EXISTS qx05_approved_memory(
      persona TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('identity','relationship','private','group','engineering','task')),
      scopeId TEXT NOT NULL, project TEXT NOT NULL, id TEXT NOT NULL,
      text TEXT NOT NULL, origin TEXT NOT NULL, canonicalKey TEXT NOT NULL,
      importance INTEGER NOT NULL CHECK(importance BETWEEN 1 AND 5),
      updatedAt INTEGER NOT NULL, expiresAt INTEGER,
      state TEXT NOT NULL CHECK(state IN ('candidate','approved','rejected','forgotten')),
      rev INTEGER NOT NULL,
      PRIMARY KEY(persona,kind,scopeId,project,id)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS qx05_active_content ON qx05_approved_memory
      (persona,kind,scopeId,project,canonicalKey) WHERE state IN ('candidate','approved');
    CREATE TABLE IF NOT EXISTS qx05_memory_bindings(
      persona TEXT NOT NULL, relationshipId TEXT NOT NULL, partitionId TEXT NOT NULL,
      approved INTEGER NOT NULL CHECK (approved IN (0,1)), rev INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
      PRIMARY KEY(persona, relationshipId, partitionId)
    ) STRICT;
  `);} catch (e) {db.close(); throw e;}
  const get = db.prepare(`SELECT ${fields} FROM qx05_approved_memory WHERE persona=? AND kind=? AND scopeId=? AND project=? AND id=?`);
  const list = db.prepare(listSQL);
  const matching = db.prepare(`SELECT ${fields} FROM qx05_approved_memory WHERE persona=? AND kind=? AND scopeId=? AND project=? AND canonicalKey=? AND state IN('candidate','approved')`);
  const insert = db.prepare("INSERT INTO qx05_approved_memory VALUES(?,?,?,?,?,?,?,?,?,?,?,'candidate',1)");
  const review = db.prepare("UPDATE qx05_approved_memory SET state=?,rev=rev+1,updatedAt=? WHERE persona=? AND kind=? AND scopeId=? AND project=? AND id=? AND rev=? AND state=? AND (expiresAt IS NULL OR expiresAt>? OR ?='forgotten')");
  const getGrant = db.prepare("SELECT persona,relationshipId,partitionId,approved,rev FROM qx05_memory_bindings WHERE persona=? AND relationshipId=? AND partitionId=?");
  const insertGrant = db.prepare("INSERT INTO qx05_memory_bindings VALUES(?,?,?,?,1,?)");
  const updateGrant = db.prepare("UPDATE qx05_memory_bindings SET approved=?,rev=rev+1,updatedAt=? WHERE persona=? AND relationshipId=? AND partitionId=? AND rev=?");
  const grantsFor = db.prepare("SELECT persona,relationshipId,partitionId,approved,rev FROM qx05_memory_bindings WHERE persona=? AND partitionId=? AND approved=1 ORDER BY relationshipId");
  const permitted = db.prepare(`SELECT ${fields} FROM qx05_approved_memory AS m
    WHERE persona=? AND state='approved' AND (expiresAt IS NULL OR expiresAt>?)
    AND ((kind=? AND scopeId=? AND project=?) OR
      (? IN ('private','group') AND kind='identity' AND scopeId=m.persona) OR
      (?='private' AND kind='relationship' AND EXISTS
        (SELECT 1 FROM qx05_memory_bindings AS b WHERE b.persona=m.persona AND b.relationshipId=m.scopeId AND b.partitionId=? AND b.approved=1)) OR
      (?='task' AND kind='engineering' AND scopeId=?))
    ORDER BY importance DESC,updatedAt DESC,id`);
  function group(spec) {
    if (!spec || !kinds.has(spec.kind)) throw Error("无效记忆作用域");
    const persona = key(spec.persona), scopeId = key(spec.scopeId);
    if (spec.kind === "identity" && scopeId !== persona) throw Error("身份记忆标识必须匹配人格");
    return [persona, spec.kind, scopeId, spec.kind === "task" ? key(spec.project) : ""];
  }
  const transact = (fn, write = true) => transaction(db, fn, write);
  function candidate(spec, v) {
    const target = group(spec), id = key(v?.id), text = inputText(v?.text, 1600), origin = inputText(v?.origin, 160);
    const importance = v?.importance ?? 3, now = clock(), expiresAt = v?.expiresAt ?? null;
    if (!Number.isInteger(importance) || importance<1 || importance>5) throw Error("优先级必须为 1 至 5");
    if (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt <= now)) throw Error("失效时间无效");
    if (spec.kind === "task" && (expiresAt === null || expiresAt>now+dayMs)) throw Error("临时任务记忆最长保留 24 小时的可注入期");
    return transact(() => {
      const old = get.get(...target, id);
      if (old) {
        if (old.text === text && old.origin === origin && old.importance === importance && old.expiresAt === expiresAt) return decode(old);
        throw Error("候选 ID 冲突");
      }
      const canonicalKey = fingerprint(text), duplicate = matching.get(...target, canonicalKey);
      if (duplicate) return {deduplicated: true, ...decode(duplicate)};
      const rows = list.all(...target);
      if (rows.filter(row => row.state === "candidate" || row.state === "approved").length >= 100) throw Error("此作用域已有 100 条未撤销的记忆项");
      if (rows.length >= 1000) throw Error("此作用域审核账本已满；先人工归档，不自动删除来源或旧审核记录");
      insert.run(...target, id, text, origin, canonicalKey, importance, now, expiresAt);
      return decode(get.get(...target, id));
    });
  }
  function reviewRecord(spec, v) {
    const target = group(spec), id = key(v?.id), revision = v?.rev;
    assertRevision(revision);
    const states = {approve: ["candidate", "approved"], reject: ["candidate", "rejected"], forget: ["approved", "forgotten"]};
    if (!Object.hasOwn(states, v?.action)) throw Error("无效审核动作");
    const [previous, next] = states[v.action], now = clock();
    return transact(() => {
      if (!review.run(next, now, ...target, id, revision, previous, now, next).changes) throw Error("记忆状态、范围或版本不匹配");
      return decode(get.get(...target, id));
    });
  }
  function setBinding(v) {
    if (v?.partitionKind !== "private" || typeof v?.approved !== "boolean") throw Error("只允许操作已验证私聊绑定");
    const args = [key(v.persona), key(v.relationshipId), key(v.partitionId)];
    assertRevision(v.rev);
    return transact(() => {
      const current = getGrant.get(...args);
      if (!current) {
        if (v.rev !== 0 || !v.approved) throw Error("绑定不存在或版本冲突");
        // Prevent an accidental unbounded number of relationship lookup grants in one room.
        if (grantsFor.all(args[0], args[2]).length >= 20) throw Error("此房间已有 20 条有效绑定");
        insertGrant.run(...args, 1, clock());
      } else {
        if (!current.approved && v.approved && grantsFor.all(args[0], args[2]).length >= 20) throw Error("此房间已有 20 条有效绑定");
        if (!updateGrant.run(Number(v.approved), clock(), ...args, v.rev).changes) throw Error("绑定版本冲突");
      }
      return {...getGrant.get(...args), approved: v.approved};
    });
  }
  function snapshot(input) {
    const scope = checkedScope(input);
    if (!scope) return {records: [], grants: []};
    const {kind, persona, id, project} = scope;
    return transact(() => ({
      records: permitted.all(persona, clock(), kind, id, project ?? "", kind, kind, id, kind, project ?? "").map(decode),
      grants: kind === "private" ? grantsFor.all(persona, id).map(x => ({...x, approved: true})) : [],
    }), false);
  }
  return {candidate, review: reviewRecord, list: spec => list.all(...group(spec)).map(decode), setBinding, snapshot, close: () => db.close()};
}
