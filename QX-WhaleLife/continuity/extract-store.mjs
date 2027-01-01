/** 可溯源对话行与撤回墓碑的 SQLite 投影存储（qx_dialogue_rows/batches）；不改写原始聊天档案，按 source/session/message 稳定建键。 */
// SQLite projection store for attributable dialogue lines and tombstones.
import {createHash} from 'node:crypto';

const worldHomePrefix = 'world-home-';
const sources = new Set(['whalelife', 'dsh', 'world', 'diary', 'move']);
const validKey = v => typeof v === 'string' && /^[\p{L}\p{N}_][\p{L}\p{N}_.:@-]{0,191}$/u.test(v);
const key = v => validKey(v) ? v : null;
const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
function requireKey(k) {
  if (!validKey(k))throw Error('缺少可信来源或本地分区标识');
  return k;
}

function transaction(db, job) {
  db.exec('SAVEPOINT qx_dialogue_tx');
  try {const res = job(); db.exec('RELEASE qx_dialogue_tx'); return res;}
  catch (err) {db.exec('ROLLBACK TO qx_dialogue_tx; RELEASE qx_dialogue_tx'); throw err;}
}

// Revocation metadata belongs to the same dialogue index as the existing
// private samples. Key by source/session/message, not line or export filename.
const projection = `CREATE TABLE IF NOT EXISTS qx_dialogue_batches(
  owner TEXT NOT NULL, sourceId TEXT NOT NULL, source TEXT NOT NULL, withdrawn INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(owner,sourceId)
) STRICT;
CREATE TABLE IF NOT EXISTS qx_dialogue_rows(
  seq INTEGER PRIMARY KEY, owner TEXT NOT NULL, id TEXT NOT NULL,
  sourceId TEXT NOT NULL, session TEXT NOT NULL, kind TEXT NOT NULL, eligible INTEGER NOT NULL,
  ordinal INTEGER NOT NULL, happened INTEGER, fingerprint TEXT NOT NULL, entry TEXT NOT NULL,
  UNIQUE(owner,id), FOREIGN KEY(owner,sourceId) REFERENCES qx_dialogue_batches(owner,sourceId)
) STRICT;
CREATE TABLE IF NOT EXISTS qx_dialogue_hidden(
  owner TEXT NOT NULL, source TEXT NOT NULL, session TEXT NOT NULL, rowId TEXT NOT NULL, part INTEGER NOT NULL,
  PRIMARY KEY(owner,source,session,rowId,part)
) STRICT;
CREATE INDEX IF NOT EXISTS qx_speech_recent ON qx_dialogue_rows(owner,session,ordinal) WHERE eligible=1;
CREATE UNIQUE INDEX IF NOT EXISTS qx_speech_archive ON qx_dialogue_rows(owner,sourceId,session,ordinal);`;

// Shared by indexed exact lookups, selection, rebuild, and recent-history
// reads. No text or facts are written into the tombstone table.
export const dialogueVisibleSQL = ` FROM qx_dialogue_rows r JOIN qx_dialogue_batches b
  ON b.owner=r.owner AND b.sourceId=r.sourceId WHERE r.owner=? AND b.withdrawn=0
  AND NOT EXISTS (SELECT 1 FROM qx_dialogue_hidden h WHERE h.owner=r.owner AND h.source=b.source
    AND h.session=r.session AND h.rowId=COALESCE(json_extract(r.entry,'$.ref.rowId'),r.id) AND h.part=json_extract(r.entry,'$.ref.part')) `;
const visible = dialogueVisibleSQL+` AND r.kind<>'engineering-dialogue' AND (
  json_extract(r.entry,'$.expiresAt') IS NULL OR
  CASE json_type(r.entry,'$.expiresAt') WHEN 'integer' THEN json_extract(r.entry,'$.expiresAt')
    ELSE 1000*unixepoch(json_extract(r.entry,'$.expiresAt'),'subsec') END > 1000*unixepoch('subsec')) `;
const hideRows = `INSERT OR IGNORE INTO qx_dialogue_hidden
  SELECT r.owner,b.source,r.session,COALESCE(json_extract(r.entry,'$.ref.rowId'),r.id),json_extract(r.entry,'$.ref.part')
  FROM qx_dialogue_rows r JOIN qx_dialogue_batches b ON b.owner=r.owner AND b.sourceId=r.sourceId
  WHERE COALESCE(json_extract(r.entry,'$.ref.rowId'),r.id) IS NOT NULL `;
function rowLimit(n = 32) {
  if (!Number.isSafeInteger(n) || n<1 || n>1000)throw Error('无效的查询上限');
  return n;
}

export function openDialogue(db, scope, extractFn) {
  requireKey(scope);
  if (typeof extractFn !== 'function')throw Error('缺少对话提取器');
  const fresh = !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='qx_dialogue_hidden'").get();
  transaction(db, () => {
    db.exec(projection);
    if (fresh)db.exec(hideRows+' AND b.withdrawn=1');
  });
  const tombstone = db.prepare('SELECT 1 FROM qx_dialogue_hidden WHERE owner=? AND source=? AND session=? AND rowId=? AND part=?');
  const hideBatch = db.prepare(hideRows+' AND r.owner=? AND r.sourceId=?');
  const hideId = db.prepare(hideRows+" AND r.owner=? AND r.id=? AND b.withdrawn=0 AND (r.eligible=1 OR r.kind='engineering-dialogue')");
  const refresh = db.prepare('UPDATE qx_dialogue_rows SET entry=? WHERE owner=? AND id=?');
  const get = db.prepare('SELECT r.entry '+visible+' AND r.id=?');
  const add = db.prepare('INSERT OR IGNORE INTO qx_dialogue_batches(owner,sourceId,source) VALUES (?,?,?)');
  const batch = db.prepare('SELECT * FROM qx_dialogue_batches WHERE owner=? AND sourceId=?');
  const prev = db.prepare("SELECT fingerprint,ordinal,json_extract(entry,'$.ref.channel') AS channel,json_extract(entry,'$.ref.sourceMessageId') AS sourceMessageId FROM qx_dialogue_rows WHERE owner=? AND id=?");
  const tail = db.prepare('SELECT MAX(ordinal) AS end FROM qx_dialogue_rows WHERE owner=? AND sourceId=? AND session=?');
  const put = db.prepare('INSERT INTO qx_dialogue_rows(owner,id,sourceId,session,kind,eligible,ordinal,happened,fingerprint,entry) VALUES (?,?,?,?,?,?,?,?,?,?)');
  const withdraw = db.prepare('UPDATE qx_dialogue_batches SET withdrawn=1 WHERE owner=? AND sourceId=? AND withdrawn=0');
  function denied(row) {
    if (!row || row.scope !== scope || !key(row.sourceId) || !key(row.session) || !sources.has(row.source))return true;
    const origin = batch.get(scope, row.sourceId);
    if (origin?.withdrawn || origin && origin.source !== row.source)return true;
    const hideKey = row.ref?.rowId ?? row.id;
    return Boolean(hideKey && tombstone.get(scope, row.source, row.session, hideKey, row.ref?.part ?? 0));
  }
  function ingest(rows, options = {}) {
    if (options.scope !== undefined && options.scope !== scope)throw Error('不允许切换本地分区');
    const items = extractFn(rows, {...options, scope});
    const {source, sourceId} = options;
    return transaction(db, () => {
      add.run(scope, sourceId, source);
      const b = batch.get(scope, sourceId);
      if (!b || b.source !== source || b.withdrawn)throw Error('来源已经撤销或被不同来源占用');
      const result = {total: items.length, inserted: 0, eligible: 0, pending: 0, quoteOnly: 0, ids: []};
      const known = new Map(), segments = new Map();
      for (const r of items) {
        // Changes of moving-window offsets never change message authority.
        const digest = hash([r.kind, r.role, r.ts, r.turn, r.text, r.ref.messageId, ...(r.expiresAt != null ? [r.expiresAt] : [])]);
        const old = known.get(r.id) ?? prev.get(scope, r.id);
        const original = old?.r?.ref ?? old;
        if (old && (old.fingerprint !== digest || original.channel != null && original.sourceMessageId != null &&
           original.sourceMessageId !== r.ref.sourceMessageId))throw Error('同一条原话出现冲突，请核对原档案后重建');
        if (known.has(r.id))continue;
        // A 0.11 row lacked the channel. Upgrade only after re-reading the
        // same message from the trusted input and checking its fingerprint.
        if (old && old.channel == null)refresh.run(JSON.stringify(r), scope, r.id);
        const entry = {r, fingerprint: digest, ordinal: old?.ordinal};
        known.set(r.id, entry);
        if (!segments.has(r.session))segments.set(r.session, []);
        segments.get(r.session).push(entry);
        if (r.eligible && !denied(r)) {result.eligible++; result.ids.push(r.id);}
        if (r.quoteOnly && !denied(r))result.quoteOnly++;
        if (r.kind === 'pending')result.pending++;
      }
      // A broad owner refresh can contain older lines before an already
      // indexed live tail. Anchor order to stable IDs, not insertion time.
      // Missing chronology remains missing: ordinal is NOT a timestamp.
      for (const [session, segment] of segments) {
        let position;
        const stride = 65536;
        for (let i = 0; i<segment.length;) {
          let j = i;
          while (j<segment.length && segment[j].ordinal == null)j++;
          const next = segment[j]?.ordinal;
          if (next != null && position != null && next <= position)throw Error('交流顺序与原索引冲突');
          const step = position != null && next != null ? Math.floor((next-position)/(j-i+1)) : stride;
          if (step<1)throw Error('交流顺序需要重新核对');
          position ??= next != null ? next-(j-i+1)*step : tail.get(scope, sourceId, session).end ?? 0;
          for (let k = i; k<j; k++) {
            const {r, fingerprint} = segment[k];
            position += step;
            if (!Number.isSafeInteger(position))throw Error('交流顺序超限');
            const happened = typeof r.ts === 'string' ? Date.parse(r.ts) : r.ts;
            put.run(scope, r.id, r.sourceId, r.session, r.kind, Number(r.eligible), position, happened, fingerprint, JSON.stringify(r));
            result.inserted++;
          }
          position = next; i = j+1;
        }
      }
      return result;
    });
  }
  function list({limit, kind, session, source, sourceId, eligible, query, imported, forSamples = false} = {}) {
    let where = '', args = [scope];
    for (const [field, value] of [['r.kind', kind], ['r.session', session], ['b.source', source], ['r.sourceId', sourceId]]) {
      if (value !== undefined) {where += ' AND '+field+'=?'; args.push(requireKey(value));}
    }
    if (eligible === true)where += ' AND r.eligible=1';
    if (imported === true)where += " AND b.source<>'whalelife'";
    if (forSamples) {
      where += " AND NOT (b.source='world' AND substr(r.sourceId,1,?)=?)";
      args.push(worldHomePrefix.length, worldHomePrefix);
    }
    if (query !== undefined) {
      if (typeof query !== 'string' || !query.trim() || query.length>180)throw Error('请输入简短的查询');
      where += " AND instr(json_extract(r.entry,'$.text'),?)>0"; args.push(query);
    }
    const order = imported === true ? 'r.seq DESC' : session !== undefined || sourceId !== undefined ? 'r.ordinal DESC,r.seq DESC' : 'COALESCE(r.happened,0) DESC,r.seq DESC';
    return db.prepare('SELECT r.entry'+visible+where+' ORDER BY '+order+' LIMIT ?')
      .all(...args, rowLimit(limit)).map(x => JSON.parse(x.entry));
  }
  return {ingest, list,
    importedSources() {
      return db.prepare(`SELECT b.sourceId,b.source,COUNT(r.id) AS total,COALESCE(SUM(r.eligible),0) AS eligible
        FROM qx_dialogue_batches b LEFT JOIN qx_dialogue_rows r ON b.owner=r.owner AND b.sourceId=r.sourceId
        WHERE b.owner=? AND b.withdrawn=0 AND b.source<>'whalelife'
        GROUP BY b.sourceId,b.source ORDER BY b.rowid DESC`).all(scope).map(v => ({...v}));
    },
    recent: (options = {}) => list({...options, source: options.source ?? 'whalelife', eligible: true}).reverse(),
    byId(id) {const x = get.get(scope, requireKey(id)); return x ? JSON.parse(x.entry) : null;},
    search: (query, options = {}) => list({...options, query, eligible: true}),
    denied,
    deniedRows: rows => transaction(db, () => rows.filter(denied)),
    revoke(id) {
      if (typeof id !== 'string' || !/^line-[a-f0-9]{64}$/u.test(id))throw Error('需要一条可追溯原话的标识');
      return {id, changed: hideId.run(scope, id).changes === 1};
    },
    retract(sourceId) {
      requireKey(sourceId);
      return transaction(db, () => {
        hideBatch.run(scope, sourceId);
        return {sourceId, withdrawn: withdraw.run(scope, sourceId).changes === 1};
      });
    },
    rebuild() {
      // Rebuild both local indices from the retained attribution projections; never
      // update the original transcript or restore a withdrawn projection.
      return transaction(db, () => {
        db.exec('REINDEX qx_speech_recent; REINDEX qx_speech_archive');
        return db.prepare('SELECT COUNT(*) AS eligible'+visible+' AND r.eligible=1').get(scope);
      });
    }};
}
