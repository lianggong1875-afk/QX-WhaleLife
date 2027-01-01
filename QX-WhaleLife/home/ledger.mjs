/** 小屋私密兴趣、心愿与待办账本（SQLite）的乐观锁读写存储；仅限已验证私聊作用域访问，依赖 assets/private-store.mjs 事务封装。 */
import {DatabaseSync} from "node:sqlite";
import {randomUUID} from "node:crypto";
import {lstatSync, openSync, closeSync} from "node:fs";
import {transaction} from "../assets/private-store.mjs";

export class HomeError extends Error {
  constructor(code) {super(code); this.code = code;}
}
const fail = code => {throw new HomeError(code);};
const token = s => typeof s === "string" && /^[\w:-]{1,96}$/.test(s);
const kinds = new Set(["interest", "wish", "todo"]);
const clean = (s, max) => {
  if (typeof s !== "string" || /[\p{Cc}\p{Cf}]/u.test(s) || Buffer.byteLength(s, "utf8")>max || !s.trim())fail("bad-input");
  return s.trim().normalize("NFKC");
};
const fields = (v, ...keys) => {if (!v || typeof v !== "object" || Array.isArray(v) || Object.keys(v).some(k => !keys.includes(k)))fail("bad-input");};
const checkScope = scope => {
  if (!scope || scope.kind !== "private" || !token(scope.ownerId) || !token(scope.sessionId))fail("forbidden");
  return [scope.ownerId, scope.sessionId];
};
const checkOptimistic = (id, rev) => {if (!token(id) || !Number.isSafeInteger(rev) || rev<1)fail("bad-input");};

export function createHomeLedger({file, now = Date.now} = {}) {
  if (typeof file !== "string" || !file.length || typeof now !== "function")fail("bad-input");
  if (file !== ":memory:") {
    try {closeSync(openSync(file, "wx", 0o600));} catch (e) {if (e.code !== "EEXIST")throw e;}
    const st = lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1)fail("unsafe-store");
  }
  const db = new DatabaseSync(file);
  const stamp = () => {const t = now(); if (!Number.isSafeInteger(t) || t<0)fail("clock-invalid"); return t;};
  try {
    db.exec(`
      PRAGMA foreign_keys=ON;
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS home_state (
        owner TEXT NOT NULL, lane TEXT NOT NULL, paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1)),
        version INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(owner,lane)
      );
      CREATE TABLE IF NOT EXISTS home_item (
        owner TEXT NOT NULL, lane TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, key TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('interest','wish','todo')),
        status TEXT NOT NULL CHECK(status IN ('open','planned','completed','archived')),
        rev INTEGER NOT NULL, updatedAt INTEGER NOT NULL, plannedAt INTEGER,
        PRIMARY KEY(owner,lane,id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS home_active ON home_item(owner,lane,key) WHERE status IN ('open','planned');
      CREATE TABLE IF NOT EXISTS home_receipt (
        owner TEXT NOT NULL, lane TEXT NOT NULL, item TEXT NOT NULL, id TEXT NOT NULL,
        description TEXT NOT NULL, reportedAt INTEGER NOT NULL,
        evidence TEXT NOT NULL CHECK(evidence='owner_reported'),
        PRIMARY KEY(owner,lane,item), FOREIGN KEY(owner,lane,item) REFERENCES home_item(owner,lane,id)
      );
    `);
  } catch (error) {db.close(); throw error;}
  const atomic = (fn, write = true) => transaction(db, fn, write);
  const state = (key) => db.prepare("SELECT paused,version FROM home_state WHERE owner=? AND lane=?").get(...key) ?? {paused: 0, version: 0};
  const byId = (key, id) => db.prepare("SELECT id,title,kind,status,rev,updatedAt,plannedAt FROM home_item WHERE owner=? AND lane=? AND id=?").get(...key, id);
  const assertRow = (key, id, rev) => {
    checkOptimistic(id, rev);
    const row = byId(key, id);
    if (!row)fail("not-found");
    if (row.rev !== rev)fail("revision-conflict");
    return row;
  };
  const get = (scope, {offset = 0, limit = 30} = {}) => {
    const key = checkScope(scope); if (!Number.isSafeInteger(limit) || limit<1 || limit>50 || !Number.isSafeInteger(offset) || offset<0 || offset>250)fail("bad-input");
    return atomic(() => {
      const s = state(key);
      const items = db.prepare(`SELECT i.id,i.title,i.kind,i.status,i.rev,i.updatedAt,i.plannedAt,
        r.id AS receiptId,r.reportedAt,r.evidence,r.description
        FROM home_item i LEFT JOIN home_receipt r ON i.owner=r.owner AND i.lane=r.lane AND i.id=r.item
        WHERE i.owner=? AND i.lane=? ORDER BY
        (i.status IN ('open','planned')) DESC, i.updatedAt DESC,i.id LIMIT ? OFFSET ?`).all(...key, limit+1, offset);
      return {paused: Boolean(s.paused), version: s.version, nextOffset: items.length>limit ? offset+limit : null, items: items.slice(0, limit).map(({receiptId, reportedAt, evidence, description, ...i}) => ({...i,
        actual: receiptId ? {id: receiptId, reportedAt, evidence, description} : null
      }))};
    }, false);
  };
  const write = (scope, op) => {
    const key = checkScope(scope);
    return atomic(() => {
      if (op?.action === "pause") {
        fields(op, "action", "paused", "version");
        if (typeof op.paused !== "boolean" || !Number.isSafeInteger(op.version) || op.version<0)fail("bad-input");
        const s = state(key); if (op.version !== s.version)fail("revision-conflict");
        if (Boolean(s.paused) === op.paused)return {paused: op.paused, version: s.version};
        db.prepare(`INSERT INTO home_state(owner,lane,paused,version) VALUES(?,?,?,?)
          ON CONFLICT(owner,lane) DO UPDATE SET paused=excluded.paused,version=excluded.version`).run(...key, Number(op.paused), s.version+1);
        return {paused: op.paused, version: s.version+1};
      }
      if (op?.action === "add") {
        fields(op, "action", "kind", "title");
        if (!kinds.has(op.kind))fail("bad-input");
        const title = clean(op.title, 240), norm = title.toLowerCase().replace(/\s+/gu, " ");
        const same = db.prepare("SELECT id FROM home_item WHERE owner=? AND lane=? AND key=? AND status IN ('open','planned')").get(...key, norm);
        if (same)return {duplicate: true, item: byId(key, same.id)};
        const active = db.prepare("SELECT count(*) n FROM home_item WHERE owner=? AND lane=? AND status IN ('open','planned')").get(...key).n;
        if (active >= 25)fail("queue-full");
        const total = db.prepare("SELECT count(*) n FROM home_item WHERE owner=? AND lane=?").get(...key).n;
        if (total >= 250)fail("ledger-full");
        const id = randomUUID();
        db.prepare("INSERT INTO home_item VALUES(?,?,?,?,?,?, 'open',1,?,NULL)").run(...key, id, title, norm, op.kind, stamp());
        return {duplicate: false, item: byId(key, id)};
      }
      if (!["plan", "unplan", "archive", "complete"].includes(op?.action))fail("bad-input");
      fields(op, "action", "id", "rev", ...(op.action === "plan" ? ["plannedAt"] : op.action === "complete" ? ["description", "confirmed"] : []));
      const row = assertRow(key, op.id, op.rev), t = stamp();
      const move = (status, plannedAt = null) => {
        db.prepare("UPDATE home_item SET status=?,plannedAt=?,updatedAt=?,rev=rev+1 WHERE owner=? AND lane=? AND id=?").run(status, plannedAt, t, ...key, row.id);
        return byId(key, row.id);
      };
      if (op.action === "plan") {
        if (state(key).paused)fail("paused");
        if (!["open", "planned"].includes(row.status) || row.kind === "interest")fail("invalid-state");
        if (!Number.isSafeInteger(op.plannedAt) || op.plannedAt<t || op.plannedAt>t+366*86_400_000)fail("bad-input");
        return {item: move("planned", op.plannedAt)};
      }
      if (op.action === "unplan") {
        if (row.status !== "planned")fail("invalid-state");
        return {item: move("open")};
      }
      if (!["open", "planned"].includes(row.status))fail("invalid-state");
      if (op.action === "archive")return {item: move("archived", row.plannedAt)};
      if (row.kind === "interest")fail("invalid-state");
      if (op.confirmed !== true)fail("confirmation-required");
      const description = clean(op.description, 480), id = randomUUID();
      db.prepare("INSERT INTO home_receipt VALUES(?,?,?,?,?,?, 'owner_reported')").run(...key, row.id, id, description, t);
      return {item: move("completed", row.plannedAt), actual: {id, reportedAt: t, evidence: "owner_reported", description}};
    });
  };
  return Object.freeze({get, write, close: () => db.close()});
}
