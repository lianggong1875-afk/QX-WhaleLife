/** 轻量分区私密作息表存储，提供乐观锁修订与 CRUD 事务；不含调度器或回顾逻辑，独立于 world-v06。 */
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const MAX_ROWS = 32;
const MAX_LABEL = 120;
const MAX_STATUS = 240;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const fail = (statusCode, message) => { throw Object.assign(new Error(message), { statusCode }); };
function partition(scope) {
  if (scope?.kind !== 'private' || typeof scope.partition !== 'string' ||
      !scope.partition.trim() || scope.partition.length > 512 || /[\x00-\x1f\x7f]/.test(scope.partition))
    fail(403, 'Life World is private only');
  return scope.partition;
}
function value(input, max) {
  if (typeof input !== 'string' || input.length > max || !input.trim() ||
      /[\x00-\x1f\x7f\u2028\u2029]/.test(input)) fail(400, 'Invalid Life World text');
  return input.trim();
}
function mutation(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      !Number.isSafeInteger(input.revision) || input.revision < 0 ||
      input.revision >= Number.MAX_SAFE_INTEGER) fail(400, 'Invalid Life World revision');
  const { revision, action, id, time, label, status } = input;
  if (action === 'status') return { revision, action, status: status === null ? null : value(status, MAX_STATUS) };
  if (action !== 'add' && action !== 'edit' && action !== 'delete') fail(400, 'Invalid Life World action');
  if (action !== 'add' && (typeof id !== 'string' || !UUID.test(id))) fail(400, 'Invalid Life World row ID');
  if (action === 'delete') return { revision, action, id };
  if (typeof time !== 'string' || time.length !== 5 || !TIME.test(time)) fail(400, 'Invalid Life World local time');
  return { revision, action, id, time, label: value(label, MAX_LABEL) };
}

/** The caller must derive scope exclusively from its authenticated private room. */
export function createWorld(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA foreign_keys=ON;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS life_world (
        partition TEXT PRIMARY KEY, revision INTEGER NOT NULL, status TEXT
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS life_world_plan (
        partition TEXT NOT NULL REFERENCES life_world(partition),
        id TEXT NOT NULL, time TEXT NOT NULL, label TEXT NOT NULL,
        PRIMARY KEY (partition, id)
      ) STRICT, WITHOUT ROWID;
    `);
  } catch (error) { db.close(); throw error; }
  const snapshot = db.prepare(`
    SELECT w.revision,w.status,p.id,p.time,p.label
    FROM life_world w LEFT JOIN life_world_plan p USING (partition)
    WHERE w.partition=? ORDER BY p.time,p.id
  `);
  const seed = db.prepare('INSERT OR IGNORE INTO life_world VALUES (?,0,NULL)');
  const advance = db.prepare('UPDATE life_world SET revision=revision+1 WHERE partition=? AND revision=?');
  const status = db.prepare('UPDATE life_world SET status=? WHERE partition=?');
  const count = db.prepare('SELECT COUNT(*) AS total FROM life_world_plan WHERE partition=?');
  const add = db.prepare('INSERT INTO life_world_plan VALUES (?,?,?,?)');
  const edit = db.prepare('UPDATE life_world_plan SET time=?,label=? WHERE partition=? AND id=?');
  const remove = db.prepare('DELETE FROM life_world_plan WHERE partition=? AND id=?');
  function read(key) {
    const rows = snapshot.all(key);
    return {
      revision: rows[0]?.revision ?? 0,
      status: rows[0]?.status ?? null,
      rows: rows.filter(row => row.id !== null).map(({ id,time,label }) => ({ id,time,label })),
    };
  }
  function update(scope, input) {
    const key = partition(scope);
    const op = mutation(input);
    db.exec('BEGIN IMMEDIATE');
    try {
      seed.run(key);
      if (advance.run(key, op.revision).changes !== 1) fail(409, 'Life World revision is stale');
      if (op.action === 'status') status.run(op.status, key);
      if (op.action === 'add') {
        if (count.get(key).total >= MAX_ROWS) fail(400, 'Life World plan is full');
        add.run(key, randomUUID(), op.time, op.label);
      }
      if (op.action === 'edit' && edit.run(op.time, op.label, key, op.id).changes !== 1)
        fail(404, 'Life World row not found');
      if (op.action === 'delete' && remove.run(key, op.id).changes !== 1)
        fail(404, 'Life World row not found');
      const result = read(key);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return { get: scope => read(partition(scope)), update, close: () => db.close() };
}
