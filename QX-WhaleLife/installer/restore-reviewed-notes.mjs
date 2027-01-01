import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {QX_OWNER, isPrivateWebId} from '../continuity/settings.mjs';
import {linkedSessionNoteReplies} from '../continuity/arbiter.mjs';

// Only the verified recovery copy is writable. The backup and the current installation keep both original ledgers.
function sessionNotes(file) {
  const root = JSON.stringify([QX_OWNER, 'web']).slice(0, -1)+',';
  const ledger = new DatabaseSync(pathToFileURL(file).href+'?mode=ro&immutable=1',
    {readOnly: true, allowExtension: false});
  try {
    ledger.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;');
    return ledger.prepare("SELECT m.id,m.owner,m.externalId,m.text,m.source,m.evidence,m.observedAt,m.expiresAt,m.status,b.withdrawnAt "+
      "FROM qx_memories m JOIN qx_batches b USING (owner,batchId) "+
      "WHERE m.owner LIKE ? AND m.kind='history' AND b.origin='automatic' AND m.evidence GLOB 'session-note:[1-5]'").all(root+'%');
  } finally {ledger.close();}
}

const withdrawn = row => row.withdrawnAt !== null || row.status === 'superseded';
function noteSession(row) {
  const session = JSON.parse(row.owner)[2];
  return isPrivateWebId(session) && row.owner === JSON.stringify([QX_OWNER, 'web', session]) ? session : null;
}

async function linkedReplies(dataRoot, upstream, notes) {
  const sessions = new Map();
  for (const row of notes) {
    if (!withdrawn(row))continue;
    const session = noteSession(row);
    if (!session)continue;
    if (!sessions.has(session))sessions.set(session, new Set());
    sessions.get(session).add(row.id);
  }
  if (!sessions.size)return [];
  const {Memory} = await import(pathToFileURL(join(upstream, 'core', 'memory.ts')));
  const history = new Memory(join(dataRoot, 'host', 'memory'), {warn() {}});
  const linked = [];
  for (const [session, ids] of sessions) {
    const rows = await history.readSession(session);
    for (const row of linkedSessionNoteReplies(session, rows, id => ids.has(id))) {
      if (typeof row.id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(row.id))
        throw Error('linked reply has no stable native id');
      linked.push({session, id: row.id});
    }
  }
  return linked;
}

function hideReplies(file, linked) {
  if (!linked.length)return 0;
  const db = new DatabaseSync(file, {allowExtension: false});
  try {
    const hide = db.prepare("INSERT OR IGNORE INTO qx_dialogue_hidden(owner,source,session,rowId,part) VALUES(?,'whalelife',?,?,0)");
    db.exec('PRAGMA trusted_schema=OFF;BEGIN IMMEDIATE');
    let total = 0;
    try {
      for (const {session, id} of linked)total += hide.run(QX_OWNER, session, id).changes;
      db.exec('COMMIT');
    } catch (error) {db.exec('ROLLBACK'); throw error;}
    return total;
  } finally {db.close();}
}

async function carryWithdrawals(dataRoot, oldProject, notes) {
  const archive = join(dataRoot, 'host', 'qx-reviewed-memory.sqlite');
  if (!existsSync(archive))return 0;
  const noteKey = row => row.owner+'\0'+row.externalId;
  const keys = new Set(notes.filter(withdrawn).map(noteKey));
  if (!keys.size)return 0;

  const storePath = existsSync(join(oldProject, 'memory', 'core', 'store.mjs'))
    ? join(oldProject, 'memory', 'core', 'store.mjs')
    : join(oldProject, 'memory-v05', 'store.mjs');
  const {createScopedMemory} = await import(pathToFileURL(storePath));
  const old = createScopedMemory(archive);
  try {
    const rooms = new Map(), changes = [], scoped = new Set();
    for (const row of notes) {
      const key = noteKey(row);
      if (!keys.has(key))continue;
      const session = noteSession(row);
      if (!session)continue;
      const spec = {kind: 'private', persona: 'qx', scopeId: session};
      if (!rooms.has(session))rooms.set(session, new Map(old.list(spec).filter(item => item.state === 'approved').map(item => [item.id, item])));
      const original = rooms.get(session).get(row.externalId);
      if (!original)continue;
      if (scoped.has(key) || original.text !== row.text || original.origin !== row.source || original.updatedAt !== row.observedAt ||
         original.expiresAt !== row.expiresAt || 'session-note:'+original.importance !== row.evidence)throw Error('legacy review does not match the selected revision');
      scoped.add(key);
      if (withdrawn(row))changes.push({spec, id: original.id, rev: original.rev});
    }
    for (const {spec, id, rev} of changes)old.review(spec, {action: 'forget', id, rev});
    return changes.length;
  } finally {old.close();}
}

const [dataRoot, oldProject, upstream] = process.argv.slice(2);
try {
  if (![dataRoot, oldProject, upstream].every(path => isAbsolute(path ?? '')))throw Error('absolute paths required');
  const file = join(dataRoot, 'qx-memory.sqlite'), notes = sessionNotes(file);
  const linked = await linkedReplies(dataRoot, upstream, notes);
  const withdrawnNotes = await carryWithdrawals(dataRoot, oldProject, notes);
  process.stdout.write(JSON.stringify({notes: withdrawnNotes, replies: hideReplies(file, linked)})+'\n');
} catch {
  process.stderr.write('无法核对恢复副本中的旧会话补记，未启动旧程序。\n');
  process.exitCode = 1;
}
