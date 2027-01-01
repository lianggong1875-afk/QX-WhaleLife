/** 私人资产、笔记本与节律共用的同步 SQLite 存储封装与字段清洗工具；不承载具体业务语义，提供嵌套 SAVEPOINT 事务与非符号链接文件门禁。 */
// Shared synchronous storage for private assets, notebooks and local rhythm.
import {DatabaseSync} from 'node:sqlite';
import {lstatSync, openSync, closeSync} from 'node:fs';
import {dirname, isAbsolute} from 'node:path';

export function fail(code = 'bad-input') {
  throw Object.assign(new Error(code), {code});
}
export function fields(value, ...allowed) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).some(key => !allowed.includes(key)))fail();
}
export function clean(value, limit, multiline = false, allowEmpty = false) {
  if (typeof value !== 'string' || value.length>2*limit || !value.isWellFormed() ||
     /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value) ||
     (!multiline && /[\r\n\t\u2028\u2029]/u.test(value)) ||
     (!allowEmpty && !value.trim()) || Array.from(value).length>limit)fail();
  return multiline ? value : value.trim();
}
export function timestamp(value) {
  if (!Number.isSafeInteger(value) || value<0 || value >= 253402214400000)fail('invalid-time');
  return value;
}
export function revision(expected, current) {
  if (!Number.isSafeInteger(expected) || expected<0)fail();
  if (expected !== current)fail('revision-conflict');
}

export function transaction(db, fn, write = true) {
  const nested = db.isTransaction;
  // 已处于事务内时改用 SAVEPOINT，顶层写事务用 BEGIN IMMEDIATE 提前占锁避免升级死锁。
  db.exec(nested ? 'SAVEPOINT qx_local_change' : write ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const result = fn();
    db.exec(nested ? 'RELEASE qx_local_change' : 'COMMIT');
    return result;
  } catch (e) {
    if (db.isTransaction)db.exec(nested ? 'ROLLBACK TO qx_local_change; RELEASE qx_local_change' : 'ROLLBACK');
    throw e;
  }
}

// SQLite writes through the file and its journals. All names must belong to the same store.
export function prepareDatabaseFile(file) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const entry = lstatSync(file + suffix, { throwIfNoEntry: false });
    if (entry && (!entry.isFile() || entry.nlink !== 1)) fail('unsafe-store');
  }
  try {
    closeSync(openSync(file, 'wx', 0o600));
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}

/** The caller, never a form or event payload, chooses this trusted database and owner. */
export function privateStore({db, file, now = Date.now, owner = 'native-desktop-owner'} = {}, schema) {
  if (typeof now !== 'function' || typeof owner !== 'string' || !/^[-a-zA-Z0-9_.:]{1,96}$/u.test(owner))fail();
  const owned = db === undefined;
  if (owned) {
    if (typeof file !== 'string' || !file.length)fail();
    if (file !== ':memory:') {
      if (!isAbsolute(file))fail('unsafe-store');
      for (let root = dirname(file);; root = dirname(root)) {
        const dir = lstatSync(root);
        if (dir.isSymbolicLink() || !dir.isDirectory())fail('unsafe-store');
        if (root === dirname(root))break;
      }
      prepareDatabaseFile(file);
    }
    db = new DatabaseSync(file, {allowExtension: false});
  } else if (file !== undefined || !db?.isOpen || !db.prepare || !db.exec)fail();
  try {
    if (owned)db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;');
    if (schema !== undefined)db.exec(schema);
  } catch (e) {if (owned)db.close(); throw e;}
  let closed = false;
  function check() {if (closed || !db.isOpen)fail('closed');}
  const stamp = () => {check(); return timestamp(now());};
  function atomic(fn, write) {check(); return transaction(db, fn, write);}
  return {db, owner, stamp, atomic, close() {if (!closed && owned && db.isOpen)db.close(); closed = true;}};
}
