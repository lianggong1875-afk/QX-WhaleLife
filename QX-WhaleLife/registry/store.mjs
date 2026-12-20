/** 插件能力注册表 SQLite 存储，管理模块安装升级、权限授予、幂等调用回执与依赖校验。 */
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { transaction } from '../assets/private-store.mjs';
import { openSync, closeSync, lstatSync } from 'node:fs';
import {
  id, capId, toPath, descriptor, validateInput, validateManifest, compareVersion, execute, fail,
} from './sdk.mjs';

const NOT = ['paused', 'disabled', 'uninstalled'];
const safeScope = s => toPath(s) && s !== 'current';
const pack = m => JSON.stringify(m);
const digest = m => createHash('sha256').update(pack(m)).digest('hex');
const read = m => JSON.parse(m);

const viewReceipt = r => ({
  id: r.id, module: r.module, capability: r.capability, version: r.version,
  created: r.created, status: r.status, cost: r.cost,
  result: r.result === null ? null : read(r.result),
});

function initRegistryDb(db) {
  db.exec(`PRAGMA busy_timeout=2000;
      CREATE TABLE IF NOT EXISTS module(id TEXT PRIMARY KEY,state TEXT NOT NULL,version TEXT NOT NULL,rev INTEGER NOT NULL,manifest TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS disabled_builtin(id TEXT PRIMARY KEY) STRICT;
      CREATE TABLE IF NOT EXISTS manifest_archive(id TEXT NOT NULL,rev INTEGER NOT NULL,version TEXT NOT NULL,manifest TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(id,rev)) STRICT;
      CREATE TABLE IF NOT EXISTS permission(scope TEXT NOT NULL,module TEXT NOT NULL,capability TEXT NOT NULL,rev INTEGER NOT NULL,PRIMARY KEY(scope,module,capability)) STRICT;
      CREATE TABLE IF NOT EXISTS receipt(id TEXT PRIMARY KEY,scope TEXT NOT NULL,k TEXT NOT NULL,sig TEXT NOT NULL,module TEXT NOT NULL,capability TEXT NOT NULL,version TEXT NOT NULL,created INTEGER NOT NULL,status TEXT NOT NULL,result TEXT,cost INTEGER NOT NULL,UNIQUE(scope,k)) STRICT;
      CREATE TABLE IF NOT EXISTS event(seq INTEGER PRIMARY KEY,id TEXT NOT NULL UNIQUE,type TEXT NOT NULL,source TEXT NOT NULL,scope TEXT NOT NULL,at INTEGER NOT NULL) STRICT;`);
  return {
    modules: db.prepare('SELECT * FROM module ORDER BY id'),
    module: db.prepare('SELECT * FROM module WHERE id=?'),
    insert: db.prepare('INSERT INTO module VALUES(?,?,?,?,?)'),
    change: db.prepare('UPDATE module SET state=?,rev=?,version=?,manifest=? WHERE id=?'),
    allowed: db.prepare('SELECT rev FROM permission WHERE scope=? AND module=? AND capability=?'),
    archive: db.prepare('INSERT INTO manifest_archive VALUES(?,?,?,?,?)'),
    versions: db.prepare('SELECT count(*) n FROM manifest_archive WHERE id=?'),
    allow: db.prepare('INSERT OR REPLACE INTO permission VALUES(?,?,?,?)'),
    deny: db.prepare('DELETE FROM permission WHERE scope=? AND module=? AND capability=?'),
    denyAll: db.prepare('DELETE FROM permission WHERE module=?'),
    grants: db.prepare('SELECT module,capability,rev FROM permission WHERE scope=? ORDER BY module,capability'),
    allReceipts: db.prepare('SELECT count(*) n FROM receipt'),
    receipt: db.prepare('SELECT * FROM receipt WHERE scope=? AND k=?'),
    receipts: db.prepare('SELECT * FROM receipt WHERE scope=? ORDER BY created DESC,id LIMIT 40'),
    reserve: db.prepare('INSERT INTO receipt VALUES(?,?,?,?,?,?,?,?,?,?,?)'),
    finish: db.prepare('UPDATE receipt SET status=?,result=? WHERE id=?'),
    events: db.prepare('SELECT id,type,source,scope,at FROM event WHERE scope=? ORDER BY seq DESC LIMIT 40'),
    prune: db.prepare('DELETE FROM event WHERE seq <= (SELECT coalesce(max(seq),0)-10000 FROM event)'),
    report: db.prepare('INSERT INTO event(id,type,source,scope,at) VALUES(?,?,?,?,?)'),
  };
}

function stampClock(now) {
  const at = now();
  if (!Number.isSafeInteger(at) || at < 0) fail('invalid-clock', 500);
  return at;
}

function recordEvent(ctx, scope, type, source) {
  ctx.sql.report.run(randomUUID(), type, source, scope, stampClock(ctx.now));
  ctx.sql.prune.run();
}

function assertDependenciesReady(sql, manifest, seen = new Set()) {
  if (seen.has(manifest.id)) fail('dependency-cycle', 409);
  seen.add(manifest.id);
  for (const expected of manifest.dependencies) {
    const found = sql.module.get(expected.id);
    if (!found || found.state !== 'enabled' || found.version !== expected.version) {
      fail('dependency-unavailable', 409);
    }
    assertDependenciesReady(sql, read(found.manifest), seen);
  }
  seen.delete(manifest.id);
}

function assertNoActiveDependents(sql, moduleId) {
  for (const row of sql.modules.all()) {
    if (row.state === 'enabled' && row.id !== moduleId && read(row.manifest).dependencies.some(d => d.id === moduleId)) {
      fail('active-dependent', 409);
    }
  }
}

function assertOperationAuthorized(scope, op) {
  if (!safeScope(scope)) fail('private-scope-required', 403);
  if (!op || typeof op !== 'object') fail('invalid-operation');
  if (!['read', 'invoke'].includes(op.action) && op.confirm !== true) fail('confirmation-required', 403);
}

function loadModuleRow(sql, op) {
  if (!id(op.module)) fail('invalid-module');
  const row = sql.module.get(op.module);
  if (!row || row.state === 'uninstalled') fail('unknown-module', 404);
  if (!Number.isSafeInteger(op.rev) || op.rev !== row.rev) fail('stale-revision', 409);
  return row;
}

function registerModule(ctx, scope, op, upgrade) {
  const { sql, now } = ctx;
  const manifest = validateManifest(op.manifest);
  const row = sql.module.get(manifest.id);
  if (!upgrade && row && row.state !== 'uninstalled') fail('already-installed', 409);
  if (!row && sql.modules.all().length >= 256) fail('registry-full', 409);
  if (upgrade && !row) fail('unknown-module', 404);
  if (row) {
    if (op.rev !== row.rev) fail('stale-revision', 409);
    if (upgrade && (row.state === 'uninstalled' || row.state === 'enabled')) fail('disable-before-upgrade', 409);
    const old = read(row.manifest);
    if (!upgrade && manifest.version === row.version && digest(manifest) !== digest(old)) {
      fail('same-version-content-changed', 409);
    }
    const versionDelta = compareVersion(manifest.version, row.version);
    if ((upgrade && versionDelta <= 0) || versionDelta < 0) fail('version-not-newer', 409);
    if (manifest.dataVersion !== old.dataVersion && (manifest.dataVersion !== old.dataVersion + 1 || manifest.migration !== 'retain-v1')) {
      fail('unsupported-config-migration', 409);
    }
    assertNoActiveDependents(sql, manifest.id);
    if (sql.versions.get(manifest.id).n >= 64) fail('upgrade-history-full', 409);
    sql.archive.run(row.id, row.rev, row.version, row.manifest, stampClock(now));
    sql.change.run('disabled', row.rev + 1, manifest.version, pack(manifest), manifest.id);
    sql.denyAll.run(manifest.id);
  } else {
    sql.insert.run(manifest.id, 'disabled', manifest.version, 1, pack(manifest));
  }
  recordEvent(ctx, scope, upgrade ? 'plugin.upgraded' : 'plugin.installed', manifest.id);
}

function changeModuleState(ctx, scope, op) {
  const { sql } = ctx;
  const row = loadModuleRow(sql, op);
  const next = { enable: 'enabled', pause: 'paused', disable: 'disabled', uninstall: 'uninstalled' }[op.action];
  if (next === row.state) return;
  if (op.action === 'pause' && row.state !== 'enabled') fail('cannot-pause', 409);
  if (next === 'enabled') assertDependenciesReady(sql, read(row.manifest));
  if (NOT.includes(next)) {
    assertNoActiveDependents(sql, row.id);
    sql.denyAll.run(row.id); // resuming explicitly re-grants each capability
  }
  sql.change.run(next, row.rev + 1, row.version, row.manifest, row.id);
  recordEvent(ctx, scope, 'plugin.' + next, row.id);
}

function grantCapability(ctx, scope, op) {
  const { sql } = ctx;
  const row = loadModuleRow(sql, op);
  const manifest = read(row.manifest);
  if (!capId(op.capability) || !manifest.capabilities.some(c => c.id === op.capability)) {
    fail('unknown-capability', 404);
  }
  if (op.action === 'grant') {
    if (row.state !== 'enabled') fail('module-inactive', 409);
    assertDependenciesReady(sql, manifest);
    sql.allow.run(scope, row.id, op.capability, row.rev);
  } else {
    sql.deny.run(scope, row.id, op.capability);
  }
  recordEvent(ctx, scope, op.action === 'grant' ? 'permission.granted' : 'permission.revoked', row.id);
}

function invokeCapability(ctx, scope, op, signal) {
  const { sql, now } = ctx;
  if (!capId(op.capability) || !toPath(op.key) || (op.provider !== undefined && !id(op.provider))) {
    fail('invalid-invocation');
  }
  signal?.throwIfAborted();
  const at = stampClock(now);
  const row = sql.receipt.get(scope, op.key);
  // Include provider choice in the signature, but never store caller arguments.
  const candidates = sql.modules.all().filter(r =>
    (op.provider === undefined || op.provider === r.id) &&
    read(r.manifest).capabilities.some(c => c.id === op.capability));
  const eligible = candidates.filter(r =>
    r.state === 'enabled' && sql.allowed.get(scope, r.id, op.capability)?.rev === r.rev);
  if (row) {
    // Disabling/revoking prevents result replay by this action. Scoped archive
    // listing continues to preserve the owner's previous artifact receipts.
    if (!eligible.some(r => r.id === row.module && r.version === row.version)) fail('permission-required', 403);
    const old = eligible.find(r => r.id === row.module);
    const manifest = read(old.manifest);
    const sig = digest([op.capability, op.provider ?? null, validateInput(manifest.capabilities.find(c => c.id === op.capability), op.input)]);
    if (row.sig !== sig) fail('idempotency-conflict', 409);
    return viewReceipt(row);
  }
  if (!eligible.length) fail('permission-required', 403);
  if (eligible.length !== 1) fail('provider-selection-required', 409);
  const chosen = eligible[0];
  const manifest = read(chosen.manifest);
  const cap = manifest.capabilities.find(x => x.id === op.capability);
  assertDependenciesReady(sql, manifest);
  const payload = validateInput(cap, op.input);
  const sig = digest([op.capability, op.provider ?? null, payload]);
  if (sql.allReceipts.get().n >= 20000) fail('receipt-limit', 409);
  const rid = randomUUID();
  sql.reserve.run(rid, scope, op.key, sig, chosen.id, cap.id, manifest.version, at, 'pending', null, 0);
  let state;
  let result;
  try {
    signal?.throwIfAborted();
    result = execute(cap, payload, manifest);
    signal?.throwIfAborted();
    state = 'completed';
  } catch {
    state = signal?.aborted ? 'cancelled' : 'failed';
    result = null;
  }
  sql.finish.run(state, result === null ? null : pack(result), rid);
  recordEvent(ctx, scope, 'activity.' + state, chosen.id);
  return viewReceipt(sql.receipt.get(scope, op.key));
}

function buildSnapshot(sql, scope) {
  const grants = sql.grants.all(scope);
  const modules = sql.modules.all().map(r => {
    const manifest = read(r.manifest);
    let health = 'disabled';
    if (r.state === 'enabled') {
      try {
        assertDependenciesReady(sql, manifest);
        health = 'ready';
      } catch {
        health = 'blocked';
      }
    }
    return {
      id: r.id, name: manifest.name, description: manifest.description,
      version: r.version, dataVersion: manifest.dataVersion, rev: r.rev, state: r.state, health,
      dependencies: manifest.dependencies,
      capabilities: r.state === 'uninstalled' ? [] : manifest.capabilities.map(descriptor),
      ui: r.state === 'enabled' ? '/plugins/qx-life/life.html#registry-detail' : null,
    };
  });
  return {
    modules, grants,
    receipts: sql.receipts.all(scope).map(viewReceipt),
    events: sql.events.all(scope),
  };
}

function dispatchRegistryAction(ctx, scope, op, signal) {
  signal?.throwIfAborted();
  let result;
  switch (op.action) {
    case 'read': break;
    case 'install': registerModule(ctx, scope, op, false); break;
    case 'upgrade': registerModule(ctx, scope, op, true); break;
    case 'enable': case 'pause': case 'disable': case 'uninstall': changeModuleState(ctx, scope, op); break;
    case 'grant': case 'revoke': grantCapability(ctx, scope, op); break;
    case 'invoke': result = invokeCapability(ctx, scope, op, signal); break;
    default: fail('invalid-operation');
  }
  return { ...buildSnapshot(ctx.sql, scope), ...(result ? { result } : {}) };
}

export function openRegistry(file, { now = Date.now } = {}) {
  if (file !== ':memory:') {
    try { closeSync(openSync(file, 'wx', 0o600)); } catch (e) { if (e?.code !== 'EEXIST') throw e; }
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail('invalid-store');
  }
  const db = new DatabaseSync(file);
  let closed = false;
  let sql;
  try {
    sql = initRegistryDb(db);
  } catch (error) {
    db.close();
    throw error;
  }
  const ctx = { sql, now };
  const tx = (fn, write = true) => {
    if (closed) fail('closed', 503);
    return transaction(db, fn, write);
  };
  return {
    builtinEnabled(id) {
      return !db.prepare('SELECT 1 FROM disabled_builtin WHERE id=?').get(id);
    },
    setBuiltinEnabled(id, enabled) {
      db.prepare(enabled ? 'DELETE FROM disabled_builtin WHERE id=?' : 'INSERT OR IGNORE INTO disabled_builtin VALUES(?)').run(id);
    },
    action(scope, op, signal) {
      assertOperationAuthorized(scope, op);
      return tx(() => dispatchRegistryAction(ctx, scope, op, signal), op.action !== 'read');
    },
    close() {
      if (!closed) {
        closed = true;
        db.close();
      }
    },
  };
}
