/**
 * Private desktop documents, never a memory provider. Every read specifies a shelf;
 * no all-notebook snapshot or background indexing. The caller authenticates the owner.
 */
import {randomUUID, createHash} from 'node:crypto';
import {clean, fields, fail, revision, privateStore} from './private-store.mjs';

const schema = `
  CREATE TABLE IF NOT EXISTS qx_notebook_entry(
    owner TEXT NOT NULL,id TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('thought','wish','letter','diary')),
    title TEXT NOT NULL,body TEXT NOT NULL,source TEXT NOT NULL,status TEXT NOT NULL,
    created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,revision INTEGER NOT NULL CHECK(revision>=1),
    vault_id TEXT,vault_hash TEXT,vault_batch TEXT,
    PRIMARY KEY(owner,id),
    CHECK((vault_id IS NULL AND vault_hash IS NULL AND vault_batch IS NULL AND status!='reference') OR
          (vault_id IS NOT NULL AND vault_hash IS NOT NULL AND vault_batch IS NOT NULL AND status='reference' AND body='' AND title=''))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS qx_notebook_page ON qx_notebook_entry(owner,kind,updated_at DESC,id);
  CREATE UNIQUE INDEX IF NOT EXISTS qx_notebook_source ON qx_notebook_entry(owner,kind,vault_id,vault_batch) WHERE vault_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS qx_wish_reply(
    owner TEXT NOT NULL,entry TEXT NOT NULL,rev INTEGER NOT NULL,note TEXT NOT NULL,at INTEGER NOT NULL,
    PRIMARY KEY(owner,entry,rev)
  ) STRICT;
`;
const shelves = new Set(['thought', 'wish', 'letter', 'diary']);
const initial = {thought: 'open', wish: 'open', letter: 'draft', diary: 'saved'};
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const digest = /^[0-9a-f]{64}$/u;
const day = 86_400_000;
const fadeAfter = 30*day;
const transitions = {
  thought: {
    defer: [['open', 'faded'], 'deferred'], recall: [['deferred', 'faded', 'abandoned', 'completed'], 'open'],
    complete: [['open', 'deferred', 'faded'], 'completed'], abandon: [['open', 'deferred', 'faded'], 'abandoned'],
  },
  wish: {
    discuss: [['open', 'deferred', 'discussing', 'adopted'], 'discussing'],
    adopt: [['open', 'discussing', 'deferred'], 'adopted'], defer: [['open', 'discussing', 'adopted'], 'deferred'],
    recall: [['deferred'], 'open'],
  },
  letter: {archive: [['draft'], 'archived'], recall: [['archived'], 'draft']},
};
const content = (value, kind) => {
  const result = clean(value, ['letter', 'diary'].includes(kind) ? 32768 : 12000, true, kind !== 'letter' && kind !== 'diary');
  // The module has no access to model traces. Reject accidental structured trace pastes, too.
  if (/<\/?(?:think|thinking|reasoning)\b|"(?:reasoning_content|chain_of_thought)"\s*:/iu.test(result))fail('not-a-document');
  return result;
};
const documentIssues = {
  'missing-source': '这份原档不在当前资产中，请核对原档或重新选择。',
  'document-too-large': '原档超过 128 KiB。可在原档查看，或另存较短的文本后引用。',
  'corrupt-object': '资产副本校验失败，请核对并恢复完好的原档。',
  'unsupported-encoding': '正文不是有效的 UTF-8 文本，可另存为 UTF-8 后引用。',
  'invalid-document': '正文为空、过长或含不适用字符。请检查或拆分原档后引用。',
  'not-a-document': '原档含非正文的内部记录，不适合作为私人文档。',
};
export function notebookReadIssue(error) {
  const raw = error?.code;
  const code = raw === 'read-size' ? 'document-too-large' : raw === 'inactive-asset' ? 'missing-source' : raw;
  return Object.hasOwn(documentIssues, code) ? {code, message: documentIssues[code]} : null;
}
const statusAt = (row, at) => row.kind === 'thought' && ['open', 'deferred'].includes(row.status) && at-row.updatedAt >= fadeAfter
  ? 'faded' : row.status;
const cols = 'id,kind,title,body,source,status,created_at AS createdAt,updated_at AS updatedAt,revision AS rev,vault_id,vault_hash,vault_batch';

/* ------------------------------ shelf helpers ----------------------------- */

function buildEnv(db, owner, stamp, atomic, vault) {
  const getRow = db.prepare('SELECT '+cols+' FROM qx_notebook_entry WHERE owner=? AND id=?');
  const comments = db.prepare('SELECT rev,at,note FROM qx_wish_reply WHERE owner=? AND entry=? ORDER BY rev');
  return {db, owner, stamp, atomic, vault, getRow, comments};
}
function linkIndex(env) {
  if (!env.vault)return new Map();
  const entries = env.vault.list();
  return new Map(entries.filter(e => ['markdown', 'text'].includes(e.kind) && digest.test(e.hash) &&
    typeof e.batchId === 'string' && e.batchId.length>0).map(e => [e.id, e]));
}
function match(row, links) {
  const ref = links.get(row.vault_id);
  return ref && ref.hash === row.vault_hash && ref.batchId === row.vault_batch ? ref : null;
}
function readRef(env, ref, kind) {
  if (!ref || !env.vault)fail('missing-source');
  if (ref.size>128*1024)fail('document-too-large');
  const bytes = env.vault.read(ref.id, 128*1024);
  if (!Buffer.isBuffer(bytes) || bytes.length !== ref.size ||
     createHash('sha256').update(bytes).digest('hex') !== ref.hash)fail('corrupt-object');
  let body;
  try {body = new TextDecoder('utf-8', {fatal: true}).decode(bytes);} catch (error) {
    if (!(error instanceof TypeError))throw error;
    fail('unsupported-encoding');
  }
  try {return content(body, kind);} catch (error) {
    if (error?.code === 'bad-input')fail('invalid-document');
    throw error;
  }
}
function documentRow(env, row, at, links, allowUnavailable = false) {
  const {vault_id, vault_hash, vault_batch, ...out} = row;
  out.readOnly = !!vault_id;
  out.origin = vault_id ? 'vault' : 'owner';
  out.status = statusAt(row, at);
  if (vault_id) {
    const ref = match(row, links ?? linkIndex(env));
    if (!ref)fail('missing-source');
    out.title = ref.name.split(/[\\/]/u).at(-1);
    out.source = ref.name;
    out.assetId = ref.id;
    out.linkedAt = row.createdAt; // link time, not a historical creation date
    try {out.body = readRef(env, ref, row.kind);} catch (error) {
      const issue = allowUnavailable && notebookReadIssue(error);
      if (!issue)throw error;
      out.status = 'unavailable'; out.issue = issue;
    }
  }
  if (out.kind === 'wish')out.discussion = env.comments.all(env.owner, row.id).map(x => ({...x}));
  return out;
}
// 日记关联和分页列表使用同一组可见来源。索引不读取正文。
function index(env, kind, withTitles = false) {
  const metadata = withTitles ? ',title,created_at AS createdAt,updated_at AS updatedAt' : '';
  const rows = env.db.prepare(`SELECT id,revision AS rev,vault_id,vault_hash,vault_batch${metadata}
    FROM qx_notebook_entry WHERE owner=? AND kind=? ORDER BY updated_at DESC,id`).all(env.owner, kind);
  const links = rows.some(row => row.vault_id) ? linkIndex(env) : null;
  return {links, visible: rows.filter(row => !row.vault_id || match(row, links))};
}
function view(env, query = {}, expectedLetter) {
  fields(query, 'kind', 'offset', 'limit');
  const {kind, offset = 0, limit = 30} = query;
  if (!shelves.has(kind) || !Number.isSafeInteger(offset) || offset<0 || offset>4096 ||
     !Number.isSafeInteger(limit) || limit<1 || limit>50)fail();
  return env.atomic(() => {
    const at = env.stamp();
    const {visible, links} = index(env, kind);
    if (expectedLetter && (kind !== 'letter' || visible[offset]?.id !== expectedLetter.id ||
      visible[offset]?.rev !== expectedLetter.rev))fail('stale-letter');
    const items = visible.slice(offset, offset+limit).map(({id}) => documentRow(env, env.getRow.get(env.owner, id), at, links, true));
    return {items, total: visible.length, nextOffset: visible.length>offset+limit ? offset+limit : null};
  }, false);
}
// Read one visible entry without hydrating neighboring documents or a link outside this view.
function findEntry(env, kind, id, acceptSource) {
  return env.atomic(() => {
    const row = env.getRow.get(env.owner, id);
    if (!row || row.kind !== kind)return null;
    const links = row.vault_id ? linkIndex(env) : null;
    if (links) {
      const source = match(row, links);
      if (!source || !acceptSource(source))return null;
    }
    return documentRow(env, row, env.stamp(), links, true);
  }, false);
}
function roomFor(env, kind, incomingVaultId = null) {
  // 旧批次可撤回恢复，同一原档的所有版本共用一个位置。
  const {used} = env.db.prepare(`SELECT count(*) FILTER (WHERE vault_id IS NULL)
    + count(DISTINCT vault_id) FILTER (WHERE vault_id IS NOT ?) AS used
    FROM qx_notebook_entry WHERE owner=? AND kind=?`).get(incomingVaultId, env.owner, kind);
  if (used >= 4096)fail('shelf-full');
}
function diaryLinks(env, query = {}) {
  fields(query, 'limit');
  const {limit = 50} = query;
  if (!Number.isSafeInteger(limit) || limit<1 || limit>500)fail();
  return diaryIndex(env, limit);
}
function diaryIndex(env, limit) {
  return env.atomic(() => {
    const {visible, links} = index(env, 'diary', true);
    return visible.slice(0, limit)
      .map(({id, title, createdAt, updatedAt, vault_id}) => ({id, createdAt, updatedAt,
        title: vault_id ? links.get(vault_id).name.split(/[\\/]/u).at(-1) : title}));
  }, false);
}
function sources(env, query = {}) {
  fields(query, 'limit', 'offset');
  const {offset = 0, limit = 50} = query;
  if (!Number.isSafeInteger(offset) || offset<0 || !Number.isSafeInteger(limit) || limit<1 || limit>100)fail();
  return env.atomic(() => {
    const rows = [...linkIndex(env).values()].filter(v => v.size <= 128*1024);
    const items = rows.slice(offset, offset+limit).map(({id, name, sourceId, batchId, size}) => ({id, name, sourceId, batchId, size}));
    return {items, total: rows.length, nextOffset: rows.length>offset+limit ? offset+limit : null};
  }, false);
}
function inherit(env, op) {
  fields(op, 'id', 'kind', 'confirm', 'batchId');
  const {id, kind, confirm} = op;
  if (!shelves.has(kind) || typeof id !== 'string' || !digest.test(id))fail();
  if (confirm !== true)fail('confirmation-required');
  return env.atomic(() => {
    const at = env.stamp(), links = linkIndex(env), ref = links.get(id);
    if (!ref)fail('missing-source');
    if (op.batchId !== undefined && op.batchId !== ref.batchId)fail('source-changed');
    const old = env.db.prepare('SELECT '+cols+' FROM qx_notebook_entry WHERE owner=? AND kind=? AND vault_id=? AND vault_batch=?').get(env.owner, kind, id, ref.batchId);
    if (old && match(old, links))return {item: documentRow(env, old, at, links), duplicate: true};
    if (old)fail('source-changed');
    roomFor(env, kind, id);
    const uid = randomUUID();
    env.db.prepare("INSERT INTO qx_notebook_entry VALUES(?,?,?,'','','vault','reference',?,?,1,?,?,?)")
      .run(env.owner, uid, kind, at, at, id, ref.hash, ref.batchId);
    // documentRow 校验这份原档，失败会连同刚写入的关联一起回滚。
    return {item: documentRow(env, env.getRow.get(env.owner, uid), at, links), duplicate: false};
  });
}
function createEntry(env, op, at) {
  fields(op, 'action', 'kind', 'title', 'body', 'source');
  if (!shelves.has(op.kind))fail();
  const title = clean(op.title, 160);
  const body = content(op.body === undefined ? '' : op.body, op.kind);
  const source = op.source === undefined || op.source === '' ? '本机手动保存' : clean(op.source, 240);
  roomFor(env, op.kind);
  const id = randomUUID();
  env.db.prepare('INSERT INTO qx_notebook_entry VALUES(?,?,?,?,?,?,?,?,?,1,NULL,NULL,NULL)')
    .run(env.owner, id, op.kind, title, body, source, initial[op.kind], at, at);
  return {item: documentRow(env, env.getRow.get(env.owner, id), at)};
}
function updateEntry(env, row, op, action, at) {
  let {kind, title, body, status} = row;
  if (action === 'edit') {
    if (!Object.hasOwn(op, 'title') && !Object.hasOwn(op, 'body'))fail();
    if (Object.hasOwn(op, 'title'))title = clean(op.title, 160);
    if (Object.hasOwn(op, 'body'))body = content(op.body, kind);
    if (kind === 'letter')status = 'draft';
  } else if (action === 'diary' && kind === 'letter') {
    roomFor(env, 'diary');
    // Reclassify this exact private row. Never send it to the model-backed daily diary.
    kind = 'diary'; status = 'saved';
  } else {
    const rules = transitions[kind];
    const transition = rules && Object.hasOwn(rules, action) && rules[action];
    if (!transition || !transition[0].includes(statusAt(row, at)))fail('invalid-state');
    if (action === 'discuss') {
      const note = clean(op.note, 1000, true);
      if (env.comments.all(env.owner, row.id).length >= 64)fail('discussion-full');
      env.db.prepare('INSERT INTO qx_wish_reply VALUES(?,?,?,?,?)').run(env.owner, row.id, row.rev+1, note, at);
    }
    if (action !== 'discuss' || status !== 'adopted')status = transition[1];
  }
  const changed = env.db.prepare('UPDATE qx_notebook_entry SET kind=?,title=?,body=?,status=?,updated_at=?,revision=revision+1 WHERE owner=? AND id=? AND revision=?')
    .run(kind, title, body, status, at, env.owner, row.id, row.rev);
  if (changed.changes !== 1)fail('revision-conflict');
  return {item: documentRow(env, env.getRow.get(env.owner, row.id), at)};
}
function write(env, op) {
  if (!op || typeof op.action !== 'string')fail();
  const {action} = op;
  return env.atomic(() => {
    const at = env.stamp();
    if (action === 'create') return createEntry(env, op, at);
    let extraFields = [];
    if (action === 'edit') extraFields = ['title', 'body'];
    else if (action === 'discuss') extraFields = ['note'];
    else if (['delete', 'share', 'diary'].includes(action)) extraFields = ['confirm'];
    fields(op, 'action', 'id', 'rev', ...extraFields);
    if (typeof op.id !== 'string' || !ID.test(op.id)) fail();
    const row = env.getRow.get(env.owner, op.id);
    if (!row)fail('not-found');
    revision(op.rev, row.rev);
    if (['delete', 'share', 'diary'].includes(action) && op.confirm !== true)fail('confirmation-required');
    if (action === 'delete') {
      // On a linked document only the link goes away, never the source asset.
      env.db.prepare('DELETE FROM qx_wish_reply WHERE owner=? AND entry=?').run(env.owner, row.id);
      env.db.prepare('DELETE FROM qx_notebook_entry WHERE owner=? AND id=?').run(env.owner, row.id);
      return {deleted: true, id: row.id};
    }
    if (action === 'share' && row.kind === 'letter') {
      const {title, body} = documentRow(env, row, at);
      return {preview: {title, body}, sent: false};
    }
    if (row.vault_id)fail('read-only');
    if (at<row.updatedAt)fail('clock-regressed');
    return updateEntry(env, row, op, action, at);
  }, action !== 'share');
}
function letterShelf(env, ordinal) {
  return env.atomic(() => {
    const {visible, links} = index(env, 'letter', true);
    if (ordinal !== undefined) {
      const row = visible[ordinal-1];
      return {count: visible.length, ref: row && {id: row.id, rev: row.rev}};
    }
    const items = visible.map((r, i) => {
      const ref = r.vault_id ? links?.get(r.vault_id) : null;
      const title = ref ? ref.name.split(/[\\/]/u).at(-1) : (r.title || ('第'+(i+1)+'封信'));
      return {ordinal: i+1, id: r.id, rev: r.rev, title};
    });
    return {count: visible.length, ref: undefined, items};
  }, false);
}

export function openNotebook(options = {}) {
  const {vault} = options;
  if (vault?.owner !== undefined && options.owner !== undefined && options.owner !== vault.owner ||
    vault?.db !== undefined && (options.file !== undefined || options.db !== undefined && options.db !== vault.db))fail('wrong-vault');
  const {db, owner, stamp, atomic, close} = privateStore({...options, db: vault?.db ?? options.db, owner: vault?.owner ?? options.owner}, schema);
  const hasVaultHistory = vault?.db && db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='ax_entry'").get();
  if (hasVaultHistory) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS qx_notebook_unlink AFTER DELETE ON ax_entry
      BEGIN
        DELETE FROM qx_notebook_entry WHERE owner=OLD.owner AND vault_batch=OLD.batchId AND vault_id=OLD.id;
      END`);
  }
  const env = buildEnv(db, owner, stamp, atomic, vault);
  return Object.freeze({
    view: (query, expectedLetter) => view(env, query, expectedLetter),
    findEntry: (kind, id, acceptSource) => findEntry(env, kind, id, acceptSource),
    write: op => write(env, op),
    inherit: op => inherit(env, op),
    sources: query => sources(env, query),
    diaryLinks: query => diaryLinks(env, query),
    diaryIndex: limit => diaryIndex(env, limit),
    letterShelf: ordinal => letterShelf(env, ordinal),
    close,
  });
}
