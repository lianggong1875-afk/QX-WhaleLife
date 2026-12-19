// Asset authority: batches, names and content hashes are private to an owner.
// None of the below functions exposes a filesystem path to a picker or renderer.
import { randomBytes, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { lstatSync, openSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { MiB, maxFile, maxBatch, maxCount, sha, okHash, risky, acceptFile, reject, IntakeError } from './asset-format.mjs';
import { localDirectory, importDirectory } from './sqlite-snapshot.mjs';
import { transaction } from './private-store.mjs';

const APP = 0x51584131;
const stale = 48 * 3600000;
export const rescanHint = '源文件缺失、内容已改变或不再可导入。请恢复原目录和文件后重试，或取消该批次，重新预览。';
const schema = `
  CREATE TABLE IF NOT EXISTS ax_batch(
    owner TEXT, batchId TEXT, sourceId TEXT NOT NULL, createdAt INTEGER NOT NULL, touched INTEGER NOT NULL,
    state TEXT NOT NULL, digest TEXT, seq INTEGER, count INTEGER DEFAULT 0, bytes INTEGER DEFAULT 0,
    skipped INTEGER DEFAULT 0, selection TEXT, report TEXT, PRIMARY KEY(owner,batchId), UNIQUE(owner,seq)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ax_skip(
    owner TEXT, batchId TEXT, reason TEXT, num INTEGER NOT NULL,
    PRIMARY KEY(owner,batchId,reason), FOREIGN KEY(owner,batchId) REFERENCES ax_batch ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ax_rejected(
    owner TEXT, batchId TEXT, ref TEXT,
    PRIMARY KEY(owner,batchId,ref), FOREIGN KEY(owner,batchId) REFERENCES ax_batch ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ax_object(
    owner TEXT, hash TEXT, size INTEGER NOT NULL, PRIMARY KEY(owner,hash)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ax_part(
    owner TEXT, hash TEXT, part INTEGER, body BLOB NOT NULL, PRIMARY KEY(owner,hash,part),
    FOREIGN KEY(owner,hash) REFERENCES ax_object ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ax_entry(
    owner TEXT, batchId TEXT, id TEXT, name TEXT NOT NULL, kind TEXT NOT NULL, mime TEXT NOT NULL,
    hash TEXT NOT NULL, size INTEGER NOT NULL, warning TEXT NOT NULL, prior TEXT, PRIMARY KEY(owner,batchId,id),
    FOREIGN KEY(owner,hash) REFERENCES ax_object, FOREIGN KEY(owner,batchId) REFERENCES ax_batch ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX IF NOT EXISTS ax_versions ON ax_entry(owner,id,batchId);
  CREATE INDEX IF NOT EXISTS ax_references ON ax_entry(owner,hash);
  CREATE VIEW IF NOT EXISTS ax_active AS
    SELECT e.*,b.sourceId,b.seq FROM ax_entry e JOIN ax_batch b USING(owner,batchId)
    WHERE b.state='committed' AND NOT EXISTS(
      SELECT 1 FROM ax_entry t JOIN ax_batch u USING(owner,batchId)
      WHERE t.owner=e.owner AND t.id=e.id AND u.state='committed' AND u.seq>b.seq
    );
`;
const publicEntry = 'batchId,sourceId,id,name,kind,mime,hash,size,warning';
const checkKey = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/u.test(value);

function trustedFile(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)) reject('unsafe-store');
  return stat;
}

function openStore(root) {
  const path = join(root, 'qx-assets.sqlite');
  const stat = trustedFile(path);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (trustedFile(path + suffix) && !stat) reject('orphan-sidecar');
  }
  if (!stat) {
    try {
      closeSync(openSync(path, 'wx', 0o600));
    } catch (error) {
      if (error.code !== 'EEXIST' || !trustedFile(path)) throw error;
    }
  }
  const db = new DatabaseSync(path, { allowExtension: false });
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;');
    if (!stat?.size) db.exec('PRAGMA auto_vacuum=INCREMENTAL');
    transaction(db, () => {
      const app = db.prepare('PRAGMA application_id').get().application_id;
      if (!app && !db.prepare('SELECT count(*) AS n FROM sqlite_schema').get().n) {
        db.exec('PRAGMA application_id=' + APP + '; PRAGMA user_version=1');
      } else if (app !== APP || db.prepare('PRAGMA user_version').get().user_version !== 1) {
        reject('wrong-store');
      }
      db.exec(schema);
    });
    db.exec('PRAGMA secure_delete=ON;');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function createVaultContext(root, db, owner, now) {
  return {
    root,
    db,
    owner,
    now,
    statements: new Map(),
    tx: transaction.bind(null, db),
  };
}

function vaultSql(context, query) {
  const { statements } = context;
  if (!statements.has(query)) statements.set(query, context.db.prepare(query));
  return statements.get(query);
}

function vaultBatch(context, id, ...states) {
  if (!okHash(id)) reject('unknown-batch');
  const batchRow = vaultSql(context, 'SELECT * FROM ax_batch WHERE owner=? AND batchId=?')
    .get(context.owner, id);
  if (!batchRow) reject('unknown-batch');
  if (states.length && !states.includes(batchRow.state)) reject('wrong-batch-state');
  if (['open', 'preview'].includes(batchRow.state) && batchRow.touched < context.now() - stale) {
    reject('staging-expired');
  }
  return batchRow;
}

function vaultBatches(context) {
  return vaultSql(
    context,
    'SELECT batchId,sourceId,createdAt,state,count,bytes,skipped,digest FROM ax_batch WHERE owner=? ORDER BY createdAt DESC,rowid DESC',
  ).all(context.owner);
}

function vaultList(context, kinds = []) {
  const filter = kinds.length ? ' AND kind IN (' + kinds.map(() => '?').join(',') + ')' : '';
  return vaultSql(
    context,
    'SELECT ' + publicEntry + ' FROM ax_active WHERE owner=?' + filter + ' ORDER BY name,sourceId',
  ).all(context.owner, ...kinds);
}

function vaultLookup(context, id) {
  if (!okHash(id)) return null;
  return vaultSql(context, 'SELECT ' + publicEntry + ' FROM ax_active WHERE owner=? AND id=?')
    .get(context.owner, id) ?? null;
}

// Objects are paged to avoid reading a complete album (or even a whole file)
// during verification. A corrupt existing object is never silently replaced.
function vaultVerify(context, item, collect = false) {
  if (!Number.isSafeInteger(item.size) || item.size < 1 || item.size > maxFile) reject('corrupt-object');
  const hash = createHash('sha256');
  const output = collect ? Buffer.alloc(item.size) : null;
  let part = 0;
  let offset = 0;
  for (const row of vaultSql(context, 'SELECT part,body FROM ax_part WHERE owner=? AND hash=? ORDER BY part')
    .iterate(context.owner, item.hash)) {
    if (row.part !== part++ || row.body.byteLength > MiB || offset + row.body.length > item.size) {
      reject('corrupt-object');
    }
    hash.update(row.body);
    if (output) output.set(row.body, offset);
    offset += row.body.length;
  }
  if (offset !== item.size || hash.digest('hex') !== item.hash) reject('corrupt-object');
  return output;
}

function vaultRead(context, id, maxBytes = maxFile) {
  return context.tx(() => {
    const item = vaultLookup(context, id);
    if (!item) reject('inactive-asset');
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || item.size > maxBytes) reject('read-size');
    return vaultVerify(context, item, true);
  }, false);
}

function vaultDropOrphans(context) {
  return vaultSql(
    context,
    'DELETE FROM ax_object WHERE owner=? AND NOT EXISTS (SELECT 1 FROM ax_entry e WHERE e.owner=ax_object.owner AND e.hash=ax_object.hash)',
  ).run(context.owner).changes;
}

function vaultClearSkips(context, batchId) {
  vaultSql(context, 'DELETE FROM ax_skip WHERE owner=? AND batchId=?').run(context.owner, batchId);
  vaultSql(context, 'DELETE FROM ax_rejected WHERE owner=? AND batchId=?').run(context.owner, batchId);
}

function vaultDiscard(context, batchId) {
  vaultSql(context, 'DELETE FROM ax_entry WHERE owner=? AND batchId=?').run(context.owner, batchId);
  vaultClearSkips(context, batchId);
}

function vaultExpire(context) {
  return context.tx(() => {
    const expired = vaultSql(
      context,
      "UPDATE ax_batch SET state='expired' WHERE owner=? AND state IN ('open','preview') AND touched<? RETURNING batchId",
    ).all(context.owner, context.now() - stale);
    for (const { batchId } of expired) vaultDiscard(context, batchId);
    if (expired.length) vaultDropOrphans(context);
    return expired.length;
  });
}

function vaultBegin(context, sourceId = 'upload') {
  if (typeof sourceId !== 'string' ||
      !/^[\p{L}\p{N}][\p{L}\p{N}._ -]{0,95}$/u.test(sourceId) ||
      sourceId.trim() !== sourceId || risky(sourceId)) {
    reject('invalid-source');
  }
  vaultExpire(context);
  return context.tx(() => {
    if (vaultSql(context, "SELECT count(*) AS n FROM ax_batch WHERE owner=? AND state IN ('open','preview')")
      .get(context.owner).n >= 16) {
      reject('staging-full');
    }
    const batchId = randomBytes(32).toString('hex');
    const at = context.now();
    vaultSql(
      context,
      "INSERT INTO ax_batch(owner,batchId,sourceId,createdAt,touched,state) VALUES(?,?,?,?,?,'open')",
    ).run(context.owner, batchId, sourceId, at, at);
    return { batchId };
  });
}

function vaultResume(context, batchId, sourceId) {
  return context.tx(() => {
    const batchRow = vaultBatch(context, batchId, 'open');
    if (sourceId !== undefined && sourceId !== batchRow.sourceId) reject('source-changed');
    // 一轮重扫复用已写入的对象，跳过统计只属于本轮。
    vaultClearSkips(context, batchId);
    vaultSql(context, 'UPDATE ax_batch SET skipped=0,touched=? WHERE owner=? AND batchId=?')
      .run(context.now(), context.owner, batchId);
    return { batchId };
  });
}

function vaultRecordSkip(context, batchId, reason, name) {
  return context.tx(() => {
    const batchRow = vaultBatch(context, batchId, 'open');
    if (typeof name === 'string' && name.length <= 4096) {
      const ref = sha(JSON.stringify([batchId, name, reason]));
      const done = vaultSql(context, 'INSERT INTO ax_rejected VALUES(?,?,?) ON CONFLICT DO NOTHING')
        .run(context.owner, batchId, ref);
      if (!done.changes) return { ok: false, reason, resumed: true };
    }
    if (batchRow.count + batchRow.skipped >= maxCount) reject('batch-limit');
    vaultSql(
      context,
      'INSERT INTO ax_skip VALUES(?,?,?,1) ON CONFLICT(owner,batchId,reason) DO UPDATE SET num=num+1',
    ).run(context.owner, batchId, reason);
    vaultSql(context, 'UPDATE ax_batch SET skipped=skipped+1,touched=? WHERE owner=? AND batchId=?')
      .run(context.now(), context.owner, batchId);
    return { ok: false, reason };
  });
}

function vaultStage(context, batchId, { name, mime, kind, warning, bytes }) {
  const { owner } = context;
  const batchRow = vaultBatch(context, batchId, 'open');
  const sourceId = batchRow.sourceId;
  // Domain-separate exact names so a new spelling cannot take over an old normalized ID.
  const legacy = sha(JSON.stringify([owner, sourceId, name.normalize('NFC').toLowerCase()]));
  const legacyName = (vaultLookup(context, legacy) ??
    vaultSql(context, 'SELECT name FROM ax_entry WHERE owner=? AND id=? ORDER BY rowid DESC LIMIT 1').get(owner, legacy))?.name;
  const id = legacyName === name ? legacy : sha(JSON.stringify(['asset-name-v2', owner, sourceId, name]));
  const hash = sha(bytes);
  const size = bytes.length;
  if (!size || size > maxFile) reject('invalid-size');
  const item = { batchId, sourceId, id, name, kind, mime, hash, size, warning };
  const previous = vaultSql(context, 'SELECT name,hash,warning FROM ax_entry WHERE owner=? AND batchId=? AND id=?')
    .get(owner, batchId, id);
  if (previous) {
    if (previous.name !== name || previous.hash !== hash || previous.warning !== warning) reject('source-conflict');
    return { ok: true, item, resumed: true };
  }
  if (batchRow.count + batchRow.skipped >= maxCount || batchRow.bytes + size > maxBatch) {
    reject('batch-limit');
  }
  const pending = vaultSql(
    context,
    "SELECT sum(bytes) AS bytes FROM ax_batch WHERE owner=? AND state IN ('open','preview')",
  ).get(owner);
  if (pending.bytes + size > 2 * maxBatch) reject('staging-full');
  const inserted = vaultSql(context, 'INSERT INTO ax_object VALUES(?,?,?) ON CONFLICT(owner,hash) DO NOTHING')
    .run(owner, hash, size);
  if (inserted.changes) {
    const add = vaultSql(context, 'INSERT INTO ax_part VALUES(?,?,?,?)');
    for (let i = 0; i < size; i += MiB) add.run(owner, hash, i / MiB, bytes.subarray(i, i + MiB));
  }
  const prior = vaultLookup(context, id)?.batchId ?? null;
  vaultSql(context, 'INSERT INTO ax_entry VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(owner, batchId, id, name, kind, mime, hash, size, warning, prior);
  vaultSql(context, 'UPDATE ax_batch SET count=count+1,bytes=bytes+?,touched=? WHERE owner=? AND batchId=?')
    .run(size, context.now(), owner, batchId);
  return { ok: true, item };
}

function vaultAppend(context, batchId, input) {
  let accepted;
  try {
    accepted = acceptFile(input);
  } catch (error) {
    if (error instanceof IntakeError) return vaultRecordSkip(context, batchId, error.code, input?.name);
    throw error;
  }
  return context.tx(() => vaultStage(context, batchId, accepted));
}

function vaultSummary(context, batchRow) {
  const { owner } = context;
  const { batchId } = batchRow;
  const items = vaultSql(
    context,
    'SELECT e.batchId,b.sourceId,e.id,e.name,e.kind,e.mime,e.hash,e.size,e.warning,e.prior FROM ax_entry e JOIN ax_batch b USING(owner,batchId) WHERE owner=? AND batchId=? ORDER BY name,id',
  ).all(owner, batchId);
  const skipped = vaultSql(
    context,
    'SELECT reason,num AS count FROM ax_skip WHERE owner=? AND batchId=? ORDER BY reason',
  ).all(owner, batchId);
  const digest = sha(JSON.stringify([owner, batchId, batchRow.sourceId, items, skipped]));
  let bytes = 0;
  let filtered = 0;
  const byKind = {};
  for (const item of items) {
    const kind = (byKind[item.kind] ??= { count: 0, bytes: 0 });
    kind.count++;
    kind.bytes += item.size;
    bytes += item.size;
    if (item.warning) filtered++;
  }
  if (batchRow.bytes !== bytes || batchRow.count !== items.length ||
      skipped.reduce((sum, item) => sum + item.count, 0) !== batchRow.skipped) {
    reject('corrupt-preview');
  }
  return {
    batchId,
    sourceId: batchRow.sourceId,
    digest,
    items,
    skipped,
    summary: { count: batchRow.count, bytes, byKind, filtered, skipped: batchRow.skipped },
  };
}

function vaultSeal(context, batchId, { scanned, readOnly = false } = {}) {
  return context.tx(() => {
    const batchRow = vaultBatch(context, batchId, 'open', 'preview');
    if (readOnly && batchRow.state !== 'preview') reject('not-sealed');
    const preview = vaultSummary(context, batchRow);
    if (scanned !== undefined) {
      if (!Array.isArray(scanned) || scanned.length > maxCount) reject('invalid-selection');
      const seen = new Set(scanned);
      if (seen.size !== preview.items.length || preview.items.some(item => !seen.has(item.id))) {
        reject('source-changed');
      }
    }
    if (batchRow.state === 'preview' && batchRow.digest !== preview.digest) reject('corrupt-preview');
    if (batchRow.state === 'open') {
      vaultSql(context, "UPDATE ax_batch SET state='preview',digest=?,touched=? WHERE owner=? AND batchId=?")
        .run(preview.digest, context.now(), context.owner, batchId);
    }
    for (const item of preview.items) delete item.prior;
    return preview;
  }, !readOnly);
}

function vaultConfirm(context, batchId, digest, ids) {
  const { owner, now } = context;
  if (!okHash(digest)) reject('bad-digest');
  if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > maxCount ||
      !ids.every(okHash) || new Set(ids).size !== ids.length)) {
    reject('invalid-selection');
  }
  // Null means "all items in the sealed snapshot". Compare that intent with
  // the canonical selection stored below, not with the literal request form.
  const selection = ids === undefined ? null : sha(JSON.stringify([...ids].sort()));
  return context.tx(() => {
    const batchRow = vaultBatch(context, batchId, 'preview', 'committed');
    if (batchRow.digest !== digest) reject('bad-digest');
    if (batchRow.state === 'committed') {
      const report = JSON.parse(batchRow.report);
      let same = selection === null ? report.excluded === 0 : batchRow.selection === selection;
      // Older implicit-all receipts stored hash(null), and discarded unchanged entries.
      // Accept a differently written replay only when the original full ID set is provable.
      if (!same && selection !== null && batchRow.selection === sha('null') &&
          report.excluded === 0 && report.unchanged === 0) {
        const stored = vaultSql(context, 'SELECT id FROM ax_entry WHERE owner=? AND batchId=? ORDER BY id')
          .all(owner, batchId);
        same = stored.length === report.count &&
          sha(JSON.stringify(stored.map(row => row.id))) === selection;
      }
      if (!same) reject('selection-changed');
      return report;
    }
    const preview = vaultSummary(context, batchRow);
    if (preview.digest !== digest) reject('corrupt-preview');
    const wanted = new Set(ids ?? preview.items.map(item => item.id));
    if (!wanted.size || preview.items.filter(item => wanted.has(item.id)).length !== wanted.size) {
      reject('invalid-selection');
    }
    const seen = new Set();
    let imported = 0;
    let bytes = 0;
    const byKind = {};
    for (const item of preview.items) {
      if (wanted.has(item.id)) {
        bytes += item.size;
        const kind = (byKind[item.kind] ??= { count: 0, bytes: 0 });
        kind.count++;
        kind.bytes += item.size;
        if (!seen.has(item.hash)) {
          vaultVerify(context, item);
          seen.add(item.hash);
        }
        const current = vaultLookup(context, item.id);
        if (current?.hash !== item.hash || current?.name !== item.name || current?.warning !== item.warning) {
          if ((current?.batchId ?? null) !== item.prior) reject('stale-preview');
          imported++;
          continue;
        }
      }
      vaultSql(context, 'DELETE FROM ax_entry WHERE owner=? AND batchId=? AND id=?')
        .run(owner, batchId, item.id);
    }
    const at = now();
    const count = wanted.size;
    const storedSelection = sha(JSON.stringify([...wanted].sort()));
    const report = {
      batchId,
      sourceId: batchRow.sourceId,
      digest,
      count,
      bytes,
      imported,
      unchanged: count - imported,
      objects: seen.size,
      byKind,
      skipped: batchRow.skipped,
      excluded: preview.items.length - count,
      verified: true,
      checkedAt: at,
      filtered: preview.items.filter(item => wanted.has(item.id) && item.warning).length,
      reasons: preview.skipped,
    };
    const seq = vaultSql(context, 'SELECT coalesce(max(seq),0)+1 AS n FROM ax_batch WHERE owner=?')
      .get(owner).n;
    vaultSql(
      context,
      "UPDATE ax_batch SET state='committed',count=?,bytes=?,seq=?,selection=?,report=?,touched=? WHERE owner=? AND batchId=?",
    ).run(count, bytes, seq, storedSelection, JSON.stringify(report), at, owner, batchId);
    vaultClearSkips(context, batchId);
    vaultDropOrphans(context);
    return report;
  });
}

function vaultUndo(context, batchId, state, { openOnly = false } = {}) {
  const { owner } = context;
  return context.tx(() => {
    if (!okHash(batchId)) reject('unknown-batch');
    const batchRow = vaultSql(context, 'SELECT * FROM ax_batch WHERE owner=? AND batchId=?')
      .get(owner, batchId);
    if (!batchRow) reject('unknown-batch');
    if (openOnly && batchRow.state !== 'open') return;
    if (batchRow.state === state) return { batchId, state, released: 0, restored: 0 };
    if (state === 'retracted' ? batchRow.state !== 'committed' : !['open', 'preview'].includes(batchRow.state)) {
      reject('wrong-batch-state');
    }
    const changed = state === 'retracted' ?
      vaultSql(context, 'SELECT id FROM ax_active WHERE owner=? AND batchId=?').all(owner, batchId) :
      [];
    vaultSql(context, 'UPDATE ax_batch SET state=?,touched=? WHERE owner=? AND batchId=?')
      .run(state, context.now(), owner, batchId);
    vaultDiscard(context, batchId);
    let restored = 0;
    for (const { id } of changed) {
      const previous = vaultLookup(context, id);
      if (previous) {
        vaultVerify(context, previous);
        restored++;
      }
    }
    return { batchId, state, released: vaultDropOrphans(context), restored };
  });
}

function vaultPreviewFiles(context, files, sourceId) {
  if (!Array.isArray(files) || files.length > maxCount) reject('invalid-files');
  const { batchId } = vaultBegin(context, sourceId);
  try {
    for (const file of files) vaultAppend(context, batchId, file);
    return vaultSeal(context, batchId);
  } catch (error) {
    vaultUndo(context, batchId, 'cancelled', { openOnly: true });
    throw error;
  }
}

function vaultPreviewDirectory(context, dir, { sourceId, resume: checkpoint, onBegin } = {}) {
  const source = localDirectory(dir);
  const label = sourceId ?? 'dir-' + sha(
    process.platform === 'win32' ? source.toLowerCase() : source,
  );
  const { batchId } = checkpoint == null ? vaultBegin(context, label) : vaultResume(context, checkpoint, label);
  try {
    onBegin?.(batchId);
    // Only count names from fully committed file/album transactions.
    const scanned = [];
    importDirectory(source, context.root, {
      skip: (reason, name) => vaultRecordSkip(context, batchId, reason, name),
      stageSource: entries => {
        const pending = [];
        context.tx(() => {
          for (const entry of entries) pending.push(vaultStage(context, batchId, entry).item.id);
        });
        scanned.push(...pending);
      },
    });
    return vaultSeal(context, batchId, { scanned });
  } catch (error) {
    if (checkpoint == null) vaultUndo(context, batchId, 'cancelled', { openOnly: true });
    throw error;
  }
}

function vaultAudit(context) {
  return context.tx(() => {
    const entries = vaultList(context);
    const seen = new Set();
    let bytes = 0;
    for (const row of entries) {
      if (seen.has(row.hash)) continue;
      vaultVerify(context, row);
      seen.add(row.hash);
      bytes += row.size;
    }
    return { count: entries.length, objects: seen.size, bytes, verified: true };
  }, false);
}

function vaultReport(context, id) {
  const batchRow = vaultBatch(context, id, 'committed', 'retracted');
  return { ...JSON.parse(batchRow.report), state: batchRow.state };
}

function vaultCleanup(context) {
  vaultExpire(context);
  context.db.exec('PRAGMA incremental_vacuum');
}

function vaultClose(context) {
  if (context.db.isOpen) context.db.close();
}

export function openAssetVault(dataRoot, owner = 'native-desktop-owner', { now = Date.now } = {}) {
  if (!checkKey(owner) || risky(owner) || typeof now !== 'function') reject('invalid-owner');
  const root = localDirectory(dataRoot, true);
  const db = openStore(root);
  const context = createVaultContext(root, db, owner, now);
  try {
    vaultExpire(context);
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    db,
    owner,
    begin: sourceId => vaultBegin(context, sourceId),
    resume: (batchId, sourceId) => vaultResume(context, batchId, sourceId),
    append: (batchId, input) => vaultAppend(context, batchId, input),
    seal: (batchId, options) => vaultSeal(context, batchId, options),
    previewFiles: (files, sourceId) => vaultPreviewFiles(context, files, sourceId),
    previewDirectory: (dir, options) => vaultPreviewDirectory(context, dir, options),
    confirm: (batchId, digest, ids) => vaultConfirm(context, batchId, digest, ids),
    list: kinds => vaultList(context, kinds),
    lookup: id => vaultLookup(context, id),
    read: (id, maxBytes) => vaultRead(context, id, maxBytes),
    batches: () => vaultBatches(context),
    audit: () => vaultAudit(context),
    cancel: id => vaultUndo(context, id, 'cancelled'),
    retract: id => vaultUndo(context, id, 'retracted'),
    report: id => vaultReport(context, id),
    cleanup: () => vaultCleanup(context),
    close: () => vaultClose(context),
  };
}
