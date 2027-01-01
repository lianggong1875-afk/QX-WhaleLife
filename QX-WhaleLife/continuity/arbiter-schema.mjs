/** 记忆仲裁器的 SQLite 辅助表 DDL、字段/时间窗校验、隐私行判定与会话笔记溯源匹配工具；不直接持有外部连接生命周期，依赖 migration/format.mjs 与 settings.mjs。 */
import {digest} from '../migration/format.mjs';
import {UNSAFE_TEXT_RE as unsafe} from '../memory/core/select.mjs';
import {isPrivateWebId} from './settings.mjs';

export const DAY = 86_400_000;
export const stable = kind => kind === 'identity' || kind === 'relationship';
// Before persistence was explicit, preferences already represented lasting habits.
const duration = (claim, kind) => kind === 'preference' && claim.persistence === undefined
  ? 'lasting' : claim.persistence;
export const sameClaim = (a, b, kind) => a.subject === b.subject && a.world === b.world &&
  (a.eventAt ?? null) === (b.eventAt ?? null) && duration(a, kind) === duration(b, kind);
export const plain = x => !!x && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype;
export const bad = message => {throw Error(message);};
export const textOK = (v, n) => typeof v === 'string' && v.length <= n && !!v.trim() && !unsafe.test(v);
export const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
export const within = (m, t) => (m.observedAt == null || m.observedAt <= t) && (m.expiresAt == null || m.expiresAt>t);
export const stamp = v => integer(v, 0, 8.64e15) ? v : null;
export const unlocated = row => !row.file || !row.sourceId || !Number.isSafeInteger(row.line) || row.line<1;
export const producerTypes = new Set(['world', 'diary', 'model', 'agent', 'plugin', 'compression', 'handoff', 'expression',
  'dsh', 'engineering', 'review', 'native', 'raw', 'receipt', 'web', 'virtual', 'summary']);

// These legacy TEXT columns have no JSON constraint. Only a syntax error
// belongs to the row. SQLite and transaction errors must still propagate.
export function storedJSON(raw) {
  if (typeof raw !== 'string')return null;
  try {return JSON.parse(raw);}
  catch (error) {
    if (error instanceof SyntaxError)return null;
    throw error;
  }
}
export const memoryId = id => typeof id === 'string' && /^mem-[0-9a-f]{40}$/u.test(id);
export function storedParents(raw) {
  const ids = storedJSON(raw);
  if (!Array.isArray(ids))return null;
  // 导入编号只参与格式校验。仅内部 ID 可交给视图核对父项及修订环。
  const parents = [];
  for (const id of ids) {
    if (memoryId(id))parents.push(id);
    else if (!textOK(id, 1024) || id !== id.trim() || /\p{Cc}/u.test(id))return null;
  }
  return parents;
}
const label = value => typeof value === 'string' && !!value.trim();
export const evidenceList = ids => Array.isArray(ids) && ids.length>0 && ids.every(label);
function validDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// Historical records may omit certainty or use "certain". New model input has a stricter protocol.
export const validClaim = (claim, lineId) => plain(claim) &&
  ['owner', 'persona', 'joint', 'third-party'].includes(claim.subject) &&
  ['real', 'virtual', 'dream', 'creative'].includes(claim.world) &&
  [undefined, 'lasting', 'temporary', 'uncertain'].includes(claim.persistence) &&
  [undefined, 'stated', 'certain', 'uncertain'].includes(claim.certainty) &&
  (claim.eventAt == null || validDay(claim.eventAt)) &&
  evidenceList(claim.evidenceIds) && claim.evidenceIds.includes(lineId);
export const damagedRecord = () => bad('记忆记录损坏或证据不完整，无法安全写入');

const visible = ` FROM qx_memories m JOIN qx_batches b USING(owner,batchId)
                 WHERE m.owner=? AND b.withdrawnAt IS NULL AND m.status<>'withdrawn' `;
const changes = `SELECT c.seq AS version,c.action,c.at,c.successor,a.actor,a.reason,a.ref
               FROM qx_memory_changes c LEFT JOIN qx_rulings a ON a.seq=c.seq
               WHERE c.owner=? AND c.id=? `;
const inactive = `b.withdrawnAt IS NOT NULL OR m.status<>'current' OR m.expiresAt<=? OR m.observedAt>?`;
const newest = ' ORDER BY m.createdAt DESC,m.line,m.id';
// Some historical revisions have only a successor in the change log.
// Use the existing successor index to avoid a JS lookup for every root.
export const hasParentsSQL = `EXISTS(SELECT 1 FROM qx_memory_changes p
  WHERE p.owner=m.owner AND p.successor=m.id) AS hasLogParents`;

const ddl = `CREATE INDEX IF NOT EXISTS qx_memory_revision ON qx_memory_changes(owner,id,seq);
  CREATE INDEX IF NOT EXISTS qx_memory_created ON qx_memories(owner,createdAt DESC,line,id);
  CREATE INDEX IF NOT EXISTS qx_memory_active_created ON qx_memories(owner,status,createdAt DESC,line,id);
  CREATE INDEX IF NOT EXISTS qx_memory_successor ON qx_memory_changes(owner,successor);
  CREATE TABLE IF NOT EXISTS qx_rulings(
    seq INTEGER PRIMARY KEY REFERENCES qx_memory_changes(seq),
    actor TEXT NOT NULL, reason TEXT NOT NULL, ref TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS qx_source_links(
    owner TEXT NOT NULL, receipt TEXT NOT NULL, producer TEXT NOT NULL, signature TEXT NOT NULL,
    memoryId TEXT, registeredAt INTEGER NOT NULL,
    PRIMARY KEY(owner,receipt), FOREIGN KEY(owner,memoryId) REFERENCES qx_memories(owner,id)
  ) STRICT;`;
const semanticDDL = `
  CREATE TABLE IF NOT EXISTS qx_semantic_receipts(
    owner TEXT NOT NULL,id TEXT NOT NULL,channel TEXT NOT NULL,scope TEXT NOT NULL,
    nativeId TEXT NOT NULL,signature TEXT NOT NULL,lineId TEXT NOT NULL,
    observedAt INTEGER NOT NULL,state TEXT NOT NULL,
    PRIMARY KEY(owner,id), UNIQUE(owner,channel,scope,nativeId)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS qx_semantic_queue ON qx_semantic_receipts(owner,state,channel,observedAt);
  CREATE TABLE IF NOT EXISTS qx_semantic_claims(
    owner TEXT NOT NULL,id TEXT NOT NULL,source TEXT NOT NULL,body TEXT NOT NULL,
    PRIMARY KEY(owner,id), FOREIGN KEY(owner,id) REFERENCES qx_memories(owner,id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS qx_semantic_sources ON qx_semantic_claims(owner,source);`;
const timeDDL = `
  CREATE TABLE IF NOT EXISTS qx_fact_times(
    owner TEXT NOT NULL,id TEXT NOT NULL,sentAt INTEGER,eventAt TEXT,eventPrecision TEXT,
    validFrom INTEGER,validTo INTEGER,recordedAt INTEGER NOT NULL,importedAt INTEGER,
    lastMentionedAt INTEGER,lastConfirmedAt INTEGER,PRIMARY KEY(owner,id),
    FOREIGN KEY(owner,id) REFERENCES qx_memories(owner,id)
  ) STRICT;`;

export function stateOf(row, t) {
  if (row.status !== 'current')return row.status;
  if (row.expiresAt != null && row.expiresAt <= t)return 'expired';
  return within(row, t) ? 'current' : 'future';
}

// The host owns the transaction. If the caller catches a nested failure it
// can still commit unrelated work, so undo the failed operation locally.
export function atomicWrite(ctx, run) {
  const nested = ctx.db.isTransaction;
  return ctx.tx(() => {
    if (!nested)return run();
    ctx.db.exec('SAVEPOINT qx_arbiter_write');
    try {
      const result = run();
      ctx.db.exec('RELEASE qx_arbiter_write');
      return result;
    } catch (error) {
      if (ctx.db.isTransaction)ctx.db.exec('ROLLBACK TO qx_arbiter_write; RELEASE qx_arbiter_write');
      throw error;
    }
  });
}
export function describe(change) {
  const defaults = {created: '初次记录', superseded: change.successor ? '新版取代' : '不再有效',
    current: '本人确认', rejected: '本人拒绝', restored: '本人恢复', withdrawn: '来源已撤回'};
  return {...change, reason: change.reason ?? defaults[change.action] ?? change.action,
    actor: change.actor ?? (['current', 'rejected', 'restored', 'withdrawn'].includes(change.action) ? 'owner' : 'ledger')};
}
export function command(value, allowed = []) {
  const opts = typeof value === 'string' ? {reason: value} : value ?? {};
  if (!plain(opts) || Object.keys(opts).some(key => !['reason', 'expectedVersion', ...allowed].includes(key)) ||
     (opts.reason !== undefined && opts.reason !== '' && !textOK(opts.reason, 180)) ||
     (opts.expectedVersion !== undefined && !integer(opts.expectedVersion, 1, Number.MAX_SAFE_INTEGER)))
    bad('记忆变更字段不合法');
  return opts.reason === '' ? {...opts, reason: undefined} : opts;
}

// Scan each history body once, even if many retired claims share a prefix.
// Failure links keep matching at the longest viable suffix of the same body.
export function retiredSubstrings(needles) {
  if (needles.has(''))return () => true;
  if (needles.size<8)return body => {for (const needle of needles)if (body.includes(needle))return true; return false;};
  const root = {edges: new Map(), fail: null, matched: false};
  function step(node, char) {
    while (node) {
      const next = node.edges?.get(char);
      if (next)return next;
      node = node.fail;
    }
    return root;
  }
  for (const needle of needles) {
    let node = root;
    for (let i = 0; i<needle.length; i++) {
      const char = needle.charCodeAt(i), edges = node.edges ??= new Map();
      if (!edges.has(char))edges.set(char, {edges: null, fail: null, matched: false});
      node = edges.get(char);
    }
    node.matched = true;
  }
  const queue = [...root.edges.values()];
  for (const node of queue)node.fail = root;
  for (const node of queue) {
    if (!node.edges)continue;
    for (const [char, child] of node.edges) {
      child.fail = step(node.fail, char);
      child.matched ||= child.fail.matched;
      queue.push(child);
    }
  }
  return body => {
    let node = root;
    // Use UTF-16 units, so this is identical to String.includes().
    for (let i = 0; i<body.length; i++) {
      node = step(node, body.charCodeAt(i));
      if (node.matched)return true;
    }
    return false;
  };
}

// Fragments such as “好” or “OK” do not establish a second provenance link.
const substantialLiteral = text => typeof text === 'string' && [...text.replace(/[\s\p{P}]/gu, '')].length >= 12;
export const nativeNoteMessage = (row, session) => row?.type === 'message' && row.session === session && row.persona_id === 'qx' &&
  row.account === 'local' && row.channel === 'web' && row.origin?.plugin === 'core' && row.origin.channel === 'web';
export const hasNoteSources = row => Array.isArray(row.qx_note_sources) && row.qx_note_sources.length>0;

// Follow only native source IDs and adjacent exact repeats; this also runs on a cold recovery copy.
export function linkedSessionNoteReplies(session, rows, deniesSource) {
  const hidden = new Set();
  let previousNoteReply, promptId;
  for (const row of rows) {
    if (row?.type !== 'message')continue;
    if (!nativeNoteMessage(row, session)) {previousNoteReply = promptId = undefined; continue;}
    if (row.role === 'user') {promptId = row.id; continue;}
    if (row.role !== 'assistant')continue;
    const linked = hasNoteSources(row);
    const denied = linked && row.qx_note_sources.some(deniesSource);
    const repeated = !linked && previousNoteReply && row.text === previousNoteReply &&
      typeof promptId === 'string' && promptId === row.qx_turn && row.context_policy?.history_enabled === true;
    promptId = undefined;
    if (denied || repeated)hidden.add(row);
    previousNoteReply = repeated || denied && substantialLiteral(row.text) ? row.text : undefined;
  }
  return hidden;
}
export function echoesShortNote(text, notes) {
  const body = text.trim();
  if (notes.has(body))return true;
  // Accept an attributed whole quote, not an arbitrary short match inside a reply.
  const quote = /^(?:(?:我(?:还)?)?记得(?:原[文话])?|原[文话](?:是)?)\s*[:：]\s*(.+)$/su.exec(body)?.[1];
  if (!quote)return false;
  const literal = quote.replace(/^(?:“(.+)”|「(.+)」|"(.+)")\s*[。.!！?？]?$/su, '$1$2$3').trim();
  return notes.has(literal) && substantialLiteral(literal);
}
export function privateReference(x, owner) {
  return x && typeof x === 'object' && (x.scope == null || x.scope === 'private' || x.scope === owner) &&
    (x.owner == null || x.owner === owner) && !x.groupId && !x.group_id && !x.context_scope &&
    (!x.channel || x.channel === 'web') && !x.withdrawn && !x.revoked;
}
export function privateRow(x, owner) {
  return !!x && typeof x === 'object' && [undefined, null, 'private', owner].includes(x.scope) &&
    (x.owner == null || x.owner === owner) && (!x.channel || x.channel === 'web') &&
    ['sender', 'sender_id', 'senderId', 'senderProfile', 'group', 'groupId', 'group_id', 'context_scope',
     'contextScope', 'is_group', 'isGroup', 'otherUserId', 'withdrawn', 'revoked', 'branch', 'taskId',
     'tool_calls', 'toolCalls', 'tool_call_id', 'generated', 'quoted', 'is_summary', 'forwarded'].every(k => !x[k]);
}
export const ownerTurnId = (session, messageId) => 'local-'+digest([session, messageId]).slice(0, 32);
export const editRef = (owner, id) => id ? 'ref-'+digest([owner, id]).slice(0, 40) : null;
export function sessionPartition(owner, session) {
  if (!isPrivateWebId(session))bad('请先选择千星桌面对话');
  return JSON.stringify([owner, 'web', session]);
}

function prepareLedgerStatements(sql, hasSemantics) {
  const proofFields = hasSemantics ? ',sc.body AS claimBody,r.state AS claimState,r.lineId AS claimLine' : '';
  const proofJoin = hasSemantics ? `LEFT JOIN qx_semantic_claims sc ON sc.owner=m.owner AND sc.id=m.id
    LEFT JOIN qx_semantic_receipts r ON r.owner=sc.owner AND r.id=sc.source` : '';
  const facts = `SELECT m.*,b.origin,c.seq AS version,a.reason,${hasParentsSQL}
    ${proofFields}
    FROM qx_memories m JOIN qx_batches b USING(owner,batchId)
    JOIN qx_memory_changes c ON c.seq=(SELECT max(seq) FROM qx_memory_changes WHERE owner=m.owner AND id=m.id)
    LEFT JOIN qx_rulings a ON a.seq=c.seq
    ${proofJoin}
    WHERE m.owner=? AND b.withdrawnAt IS NULL `;
  const liveSource = hasSemantics ? ` AND NOT EXISTS (
    SELECT 1 FROM qx_semantic_claims sc LEFT JOIN qx_semantic_receipts r ON r.owner=sc.owner AND r.id=sc.source
    WHERE sc.owner=m.owner AND sc.id=m.id AND (r.state IS NULL OR r.state='withdrawn')) ` : '';
  return {
    one: sql('SELECT m.*,b.origin,'+hasParentsSQL+visible+'AND m.id=?'),
    rawParents: sql('SELECT m.supersedes,'+hasParentsSQL+' FROM qx_memories m WHERE m.owner=? AND m.id=?'),
    last: sql(changes+'ORDER BY c.seq DESC LIMIT 1'),
    log: sql(changes+'ORDER BY c.seq'),
    annotate: sql('INSERT INTO qx_rulings VALUES(?,?,?,?)'),
    linked: sql('SELECT * FROM qx_source_links WHERE owner=? AND receipt=?'),
    link: sql('INSERT INTO qx_source_links VALUES(?,?,?,?,?,?)'),
    any: sql('SELECT 1 FROM qx_memories WHERE owner=? LIMIT 1'),
    notes: sql(`SELECT m.id,m.text,m.status,m.observedAt,m.expiresAt,b.withdrawnAt
      FROM qx_memories m JOIN qx_batches b USING(owner,batchId)
      WHERE m.owner=? AND b.origin='owner-note' AND m.kind=? ORDER BY m.createdAt DESC,m.id`),
    legacyNoteTombstone: sql(`SELECT m.text,b.batchId FROM qx_memories m JOIN qx_batches b USING(owner,batchId)
      WHERE m.owner=? AND m.id=? AND b.origin='import' AND b.withdrawnAt IS NOT NULL`),
    parents: sql('SELECT DISTINCT id FROM qx_memory_changes WHERE owner=? AND successor=?'),
    children: sql('SELECT DISTINCT successor AS id FROM qx_memory_changes WHERE owner=? AND id=? AND successor IS NOT NULL'),
    // UNION, not UNION ALL: old snapshots may already contain duplicate links.
    activeChild: sql(`WITH RECURSIVE tree(id) AS (
      VALUES(?) UNION SELECT c.successor FROM tree t JOIN qx_memory_changes c ON c.id=t.id
        WHERE c.owner=? AND c.successor IS NOT NULL
      UNION SELECT c.id FROM tree t JOIN qx_memory_changes c ON c.successor=t.id WHERE c.owner=?)
      SELECT 1 `+visible+` AND m.id IN tree AND m.id<>? AND m.status='current' LIMIT 1`),
    activeSibling: sql('SELECT 1'+visible+`AND m.kind=? AND m.sourceId=? AND m.externalId=? AND m.id<>? AND m.status='current' LIMIT 1`),
    confirmed: sql("SELECT 1 FROM qx_memory_changes WHERE owner=? AND id=? AND action='current' LIMIT 1"),
    explicit: sql("SELECT c.id FROM qx_memory_changes c LEFT JOIN qx_rulings a ON c.seq=a.seq WHERE c.owner=? AND "+
      "(c.action='current' OR c.action='created' AND a.actor='owner' AND a.ref IS NULL)"),
    explicitOne: sql("SELECT 1 FROM qx_memory_changes c JOIN qx_rulings a ON c.seq=a.seq "+
      "WHERE c.owner=? AND c.id=? AND c.action='created' AND a.actor='owner' AND a.ref IS NULL LIMIT 1"),
    allRows: sql(facts+newest),
    candidateRows: sql(facts+"AND (m.status IN ('candidate','rejected','future') OR "+
      "m.status='current' AND (m.expiresAt IS NULL OR m.expiresAt>?))"+newest),
    currentRows: sql(facts+"AND m.status='current' AND (m.observedAt IS NULL OR m.observedAt<=?) AND "+
      "(m.expiresAt IS NULL OR m.expiresAt>?)"+newest+' LIMIT ? OFFSET ?'),
    currentCount: sql('SELECT count(*) AS n'+visible+"AND m.status='current' AND (m.observedAt IS NULL OR m.observedAt<=?) AND (m.expiresAt IS NULL OR m.expiresAt>?)"),
    nextBoundary: sql(`SELECT min(t) AS t FROM (
      SELECT min(m.expiresAt) AS t ${visible} AND m.status='current' AND m.expiresAt>?
      UNION ALL
      SELECT min(m.observedAt) AS t ${visible} AND m.status='current' AND m.observedAt>?
    ) WHERE t IS NOT NULL`),
    sameKindActive: sql("SELECT m.id,m.text,m.expiresAt,m.supersedes,m.evidence,"+hasParentsSQL+visible+liveSource+
      "AND m.kind=? AND m.status='current' AND m.id<>? AND (m.observedAt IS NULL OR m.observedAt<=?) AND (m.expiresAt IS NULL OR m.expiresAt>?)"),
    arch: sql(`SELECT m.id,m.kind,m.sourceId,m.observedAt,m.expiresAt,m.status `+visible+liveSource+`AND
      (m.status<>'current' OR m.expiresAt<=? OR m.observedAt>?) ORDER BY m.createdAt DESC,m.id`),
    recent: sql(`SELECT m.id,m.kind,m.text,m.source,m.sourceId,m.observedAt,
        c.successor,a.reason,CASE WHEN m.status='superseded' THEN c.at ELSE m.expiresAt END AS at,
        CASE WHEN m.status='superseded' THEN 'superseded' ELSE 'expired' END AS status
      FROM qx_memories m JOIN qx_batches b USING(owner,batchId)
      JOIN qx_memory_changes c ON c.owner=m.owner AND c.id=m.id
      LEFT JOIN qx_rulings a ON a.seq=c.seq
      WHERE m.owner=? AND b.withdrawnAt IS NULL ${liveSource} AND
      ((m.status='superseded' AND c.action='superseded') OR (m.status='current' AND m.expiresAt<=?))
      AND c.seq=(SELECT max(x.seq) FROM qx_memory_changes x WHERE x.owner=m.owner AND x.id=m.id)
      AND (CASE WHEN m.status='superseded' THEN c.at ELSE m.expiresAt END) BETWEEN ? AND ?
      ORDER BY at DESC,c.seq DESC`),
    blocked: sql(`SELECT m.id,m.externalId,m.text,m.supersedes,m.evidence,(${inactive}) AS inactive,${hasParentsSQL}
      ${proofFields}${hasSemantics ? ',sc.source AS claimSource' : ''}
      FROM qx_memories m JOIN qx_batches b USING(owner,batchId) ${proofJoin} WHERE m.owner=?`),
    blockedLinks: sql(`SELECT l.receipt FROM qx_source_links l
      LEFT JOIN qx_memories m ON m.owner=l.owner AND m.id=l.memoryId
      LEFT JOIN qx_batches b ON b.owner=m.owner AND b.batchId=m.batchId
      WHERE l.owner=? AND l.memoryId IS NOT NULL AND (m.id IS NULL OR b.batchId IS NULL OR ${inactive})`),
    rewindSource: sql('SELECT externalId,source,observedAt,createdAt FROM qx_memories WHERE owner=? AND id=?'),
    rewindCorrections: sql("SELECT c.successor FROM qx_memory_changes c JOIN qx_rulings r ON r.seq=c.seq WHERE c.owner=? AND r.ref=? AND r.actor='owner' AND c.successor IS NOT NULL"),
    noteRows: sql('SELECT m.*, (SELECT count(*) FROM qx_memory_changes c WHERE c.owner=m.owner AND c.id=m.id) AS rev'+visible+'ORDER BY m.createdAt DESC,m.id'),
  };
}

function prepareSemanticStatements(sql, hasSemantics, hasTimes) {
  // Legacy evidence arrays carry no scope. Count all receipts for the owner
  // before filtering by withdrawal, eviction, scope or time. A collision must
  // not become a usable proof just because one of the receipts disappeared.
  const uniqueLine = " GROUP BY lineId HAVING count(*)=1 AND state<>'withdrawn' ";
  const claimQuery = 'SELECT c.id,c.source,c.body,r.state,r.lineId FROM qx_semantic_claims c LEFT JOIN qx_semantic_receipts r ON c.owner=r.owner AND c.source=r.id WHERE c.owner=?';
  const duplicates = predicate => hasSemantics ? sql(
    'SELECT m.id,m.text,m.status,m.observedAt,m.createdAt,m.expiresAt,m.sourceId,m.evidence,m.file,m.line,m.supersedes,b.origin,'+hasParentsSQL+
    visible+' AND m.kind=? AND m.expiresAt IS ? AND '+predicate+newest) : null;
  const unresolved = ` AND l.producer='semantic-conflict' AND r.state IN ('conflict','evicted-conflict')
    AND NOT EXISTS (SELECT 1 FROM qx_memory_changes c WHERE c.owner=l.owner AND c.id=l.memoryId
      AND c.action IN ('current','restored') AND c.at>=r.observedAt)`;
  return {
    claimAt: hasSemantics ? sql(claimQuery+' AND c.id=?') : null,
    claimBatch: hasSemantics ? sql(claimQuery+' AND c.id IN (SELECT value FROM json_each(?))') : null,
    originalSources: hasSemantics ? sql("SELECT lineId FROM qx_semantic_receipts WHERE owner=? "+
      "AND lineId IN (SELECT value FROM json_each(?))"+uniqueLine+"AND state NOT LIKE 'evicted%' "+
      "AND (? IS NULL OR channel=?) AND (? IS NULL OR scope=?)") : null,
    contested: hasSemantics ? sql("SELECT l.memoryId,max(r.observedAt) AS at FROM qx_source_links l "+
      "JOIN qx_semantic_receipts r ON l.owner=r.owner AND l.signature=r.id "+
      "WHERE l.owner=?"+unresolved+" GROUP BY l.memoryId") : null,
    contestedOne: hasSemantics ? sql("SELECT max(r.observedAt) AS at FROM qx_source_links l "+
      "JOIN qx_semantic_receipts r ON l.owner=r.owner AND l.signature=r.id "+
      "WHERE l.owner=? AND l.memoryId=?"+unresolved) : null,
    uniqueEvidence: hasSemantics ? sql("SELECT id,lineId,observedAt,state FROM qx_semantic_receipts WHERE owner=?"+uniqueLine) : null,
    evidenceTimes: hasSemantics ? sql("SELECT lineId,observedAt FROM qx_semantic_receipts WHERE owner=?"+uniqueLine+"AND observedAt>?") : null,
    newerEvidence: hasSemantics ? sql("SELECT 1 FROM qx_semantic_receipts WHERE owner=? "+
      "AND lineId IN (SELECT value FROM json_each(?))"+uniqueLine+"AND observedAt>? LIMIT 1") : null,
    // Semantic slots only need a small, conflict-filtered projection of
    // current non-stable facts. Avoid materializing full history rows and
    // provenance arrays for every ordinary chat turn.
    semanticCandidates: hasSemantics ? sql(
      "SELECT m.id,m.kind,m.text,m.status,m.observedAt,m.createdAt,b.origin,m.evidence,m.file,m.sourceId,m.line,c.seq AS version,"+
      hasParentsSQL+",m.supersedes,sc.body AS claimBody,r.state AS claimState,r.lineId AS claimLine FROM qx_memories m JOIN qx_batches b USING(owner,batchId) "+
      "JOIN qx_memory_changes c ON c.seq=(SELECT max(seq) FROM qx_memory_changes WHERE owner=m.owner AND id=m.id) "+
      "LEFT JOIN qx_semantic_claims sc ON sc.owner=m.owner AND sc.id=m.id "+
      "LEFT JOIN qx_semantic_receipts r ON r.owner=sc.owner AND r.id=sc.source "+
      "WHERE m.owner=? AND b.withdrawnAt IS NULL AND m.status='current' AND m.kind NOT IN ('identity','relationship') "+
      "AND (m.observedAt IS NULL OR m.observedAt<=?) AND (m.expiresAt IS NULL OR m.expiresAt>?) "+
      "ORDER BY m.createdAt DESC,m.line,m.id") : null,
    duplicateRows: duplicates("m.status='current'"),
    duplicateHistory: duplicates("m.status IN ('superseded','expired','rejected')"),
    knownLine: hasSemantics ? sql('SELECT 1 FROM qx_semantic_receipts WHERE owner=? AND lineId=? LIMIT 1') : null,
    sourceFor: hasSemantics ? sql('SELECT * FROM qx_semantic_receipts WHERE owner=? AND channel=? AND scope=? AND nativeId=?') : null,
    stageSource: hasSemantics ? sql("INSERT OR IGNORE INTO qx_semantic_receipts VALUES(?,?,?,?,?,?,?,?,'pending')") : null,
    sourceStatus: hasSemantics ? sql('UPDATE qx_semantic_receipts SET state=? WHERE owner=? AND id=?') : null,
    annotateClaim: hasSemantics ? sql('INSERT OR IGNORE INTO qx_semantic_claims VALUES(?,?,?,?)') : null,
    advanceClaim: hasSemantics ? sql('UPDATE qx_semantic_claims SET source=?,body=? WHERE owner=? AND id=?') : null,
    blockedSemantic: hasSemantics ? sql("SELECT id FROM qx_semantic_receipts WHERE owner=? AND channel='web' "+
      "AND lineId IN (SELECT value FROM json_each(?))") : null,
    timeGet: hasTimes ? sql('SELECT * FROM qx_fact_times WHERE owner=? AND id=?') : null,
    timeRecompute: hasTimes ? sql(`UPDATE qx_fact_times SET lastMentionedAt=?,
      lastConfirmedAt=CASE WHEN lastConfirmedAt IS NOT NULL THEN ? END WHERE owner=? AND id=?`) : null,
    timePut: hasTimes ? sql(`INSERT INTO qx_fact_times VALUES(?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(owner,id) DO UPDATE SET sentAt=coalesce(excluded.sentAt,qx_fact_times.sentAt),
        eventAt=coalesce(excluded.eventAt,qx_fact_times.eventAt),eventPrecision=excluded.eventPrecision,
        validFrom=excluded.validFrom,validTo=excluded.validTo,
        lastMentionedAt=max(coalesce(qx_fact_times.lastMentionedAt,0),coalesce(excluded.lastMentionedAt,0)),
        lastConfirmedAt=CASE WHEN excluded.lastConfirmedAt IS NULL THEN qx_fact_times.lastConfirmedAt
          ELSE max(coalesce(qx_fact_times.lastConfirmedAt,0),excluded.lastConfirmedAt) END`) : null,
    timeTouch: hasTimes ? sql(`UPDATE qx_fact_times SET
      lastMentionedAt=max(coalesce(lastMentionedAt,0),?),
      lastConfirmedAt=coalesce(max(coalesce(lastConfirmedAt,0),?),lastConfirmedAt)
      WHERE owner=? AND id=?`) : null,
  };
}

export function prepareArbiterStore({db, tx, readOnlyDb}) {
  if (!readOnlyDb)tx(() => db.exec(ddl+semanticDDL+timeDDL));
  const sql = s => db.prepare(s);
  const hasSemantics = !!sql("SELECT 1 FROM sqlite_master WHERE name='qx_semantic_receipts'").get();
  const hasTimes = !!sql("SELECT 1 FROM sqlite_master WHERE name='qx_fact_times'").get();
  return {
    sql, hasSemantics, hasTimes,
    stmts: {...prepareLedgerStatements(sql, hasSemantics), ...prepareSemanticStatements(sql, hasSemantics, hasTimes)},
  };
}
