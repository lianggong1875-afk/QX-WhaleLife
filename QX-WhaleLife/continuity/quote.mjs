/** 本机精确原话检索与自然语言查原话指令解析；不调用模型、向量或改写原话，由可信调用方限定房间与权限并依赖 extract.mjs。 */
// Exact, local retrieval. No model, embedding, summary, or transcript re-write.
// The trusted caller supplies the current owner/session/source and fresh host
// projections. A text command can narrow the actor/query, never change a room.
import {createHash} from 'node:crypto';
import {dialogueVisibleSQL, openDialogue} from './extract.mjs';

const channels = new Map([['whalelife', 'desktop'], ['dsh', 'dsh-private'], ['world', 'world-private']]);
const roleOf = x => x === '我' || x === '千夏' ? 'user' : 'assistant';
const stable = id => typeof id === 'string' && /^line-[a-f0-9]{64}$/u.test(id);
const key = s => typeof s === 'string' && /^[\p{L}\p{N}_][\p{L}\p{N}_.:@-]{0,191}$/u.test(s);
const queryOK = s => typeof s === 'string' && s.length <= 512 && s.isWellFormed() && !!s.trim() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(s);
const technical = /\b(?:git|codex|dsh|mcp|npm|pnpm|pytest|sdk|api|pr|sqlite|http|bug)\b|开发|调试|提交|部署|执行命令|迁移|仓库|插件|配置|工作区|审查|报错|代码|编译|日志|接口|工程|回归测试|测试用例|工具(?:输出|结果|调用|清单|列表)\s*[:：=]/iu;
const toMs = x => typeof x === 'string' ? Date.parse(x) : x;
const active = (r, at) => r && r.withdrawnAt == null && !r.deleted && !r.withdrawn && !r.revoked && r.revokedAt == null &&
  !r.excluded && !r.context_excluded && !r.groupId && !r.group_id && !r.shared_space && !r.context_scope && !r.transient &&
  !r.delegated && !r.subagent && !r.summary && (!r.status || ['current', 'active', 'confirmed'].includes(r.status)) &&
  (r.expiresAt == null || toMs(r.expiresAt)>at) && (r.ts == null || toMs(r.ts) <= at);
function stableId(r) {
  return 'line-'+createHash('sha256').update(JSON.stringify([r.scope, r.source, r.sourceId, r.session, r.ref.rowId, r.ref.part])).digest('hex');
}

/** Deliberately a small grammar, not implicit history search on every message.
 * No CLI input, execution permission, source path or channel can be expressed. */
export function parseQuoteAsk(text) {
  if (typeof text !== 'string' || text.length>640 || /[\r\n]/u.test(text))return null;
  const s = text.trim().replace(/[？?。！!]+$/u, '');
  let match = /^(?:请)?(?:帮我)?(?:找|查|看|查看|查找)(?:一下|下)?(我|你|千夏|千星)(?:当时|之前|刚才)?(?:说过|说)?(?:包含|含|提到)(?:了)?(?:「([^「」]+)」|“([^“”]+)”|"([^"]+)")(?:的)?(工程)?原话$/u.exec(s);
  if (match) {
    const query = match[2] ?? match[3] ?? match[4];
    return queryOK(query) ? {role: roleOf(match[1]), query, engineering: Boolean(match[5])} : null;
  }
  match = /^(?:请)?(?:帮我)?(?:找|查|看|查看|查找)(?:一下|下)?(我|你|千夏|千星)(?:当时|之前|刚才)?(?:说过|说)?的?(工程)?原话(?:[ ：:]+(line-[0-9a-f]{64}))?$/u.exec(s);
  if (match)return {role: roleOf(match[1]), engineering: Boolean(match[2]), ...(match[3] ? {id: match[3]} : {})};
  match = /^(我|你|千夏|千星)(?:当时|之前|刚才|那时|上次)?(?:说过|说)?的?(工程)?原话(?:是(?:什么|哪句|哪一句)|怎么说的|是什么来着|呢)$/u.exec(s);
  return match ? {role: roleOf(match[1]), engineering: Boolean(match[2])} : null;
}

function matches(r, scope, opts, at) {
  return active(r, at) && r.scope === scope && r.source === opts.source && r.sourceId === opts.sourceId && r.session === opts.session &&
    r.ref?.channel === opts.channel && r.ref.source === opts.source && r.ref.sourceId === opts.sourceId && key(r.ref.rowId) &&
    r.ref.part === 0 && r.role === opts.role && typeof r.text === 'string' && !!r.text.trim() && r.id === stableId(r) &&
    (r.eligible === true && r.kind === r.role && !r.quoteOnly ||
      opts.engineering === true && r.quoteOnly === true && r.kind === 'engineering-dialogue');
}
function same(a, b) {
  return a && b && a.id === b.id && a.role === b.role && a.text === b.text && a.ts === b.ts && a.turn === b.turn &&
    a.kind === b.kind && a.expiresAt === b.expiresAt && a.ref?.messageId === b.ref?.messageId &&
    a.ref?.sourceMessageId === b.ref?.sourceMessageId;
}
function bound(n, lo, hi) {
  if (!Number.isSafeInteger(n) || n<lo || n>hi)throw Error('原话检索范围不合法');
  return n;
}

/** exclude is the existing fact authority's synchronous invalidation check.
 * Required rather than falling through to an unchecked index on failure. */
/** @param {any} db @param {any} scope @param {{exclude: (rows: any[]) => any, now?: () => number}} [options] */
export function openQuotes(db, scope, {exclude, now = Date.now} = {}) {
  if (typeof exclude !== 'function' || typeof now !== 'function')throw Error('缺少原话有效性校验');
  const dialogue = openDialogue(db, scope);
  // Results with an omitted body must still be checked against their whole
  // source before display. No text is persisted on receipts or sent in refs.
  const originals = new WeakMap();
  const ownedSessions = db.prepare('SELECT DISTINCT r.session '+dialogueVisibleSQL+
    " AND b.source=? AND r.sourceId=? AND json_extract(r.entry,'$.ref.channel')=? "+
    " AND (r.eligible=1 OR r.kind='engineering-dialogue') ORDER BY r.session");
  // Locate only the host row to re-read, never a body or a grant. The caller
  // still has to supply fresh authorized originals to search()/byId().
  const locator = db.prepare("SELECT json_extract(r.entry,'$.ref.rowId') AS rowId "+dialogueVisibleSQL+
    " AND r.sourceId=? AND r.session=? AND b.source=? AND r.id=? AND json_extract(r.entry,'$.ref.channel')=? "+
    " AND (r.eligible=1 OR r.kind='engineering-dialogue')");
  function locate({source, sourceId, channel, session, id} = {}) {
    if (source !== 'whalelife' || channel !== 'desktop' || !stable(id) || sourceId !== session ||
      !/^web_[a-f0-9]{32}$/u.test(session ?? ''))return null;
    const row = locator.get(scope, sourceId, session, source, id, channel);
    return key(row?.rowId) ? {rowId: row.rowId} : null;
  }
  function sessions({source, sourceId, channel} = {}) {
    if (!['dsh', 'world'].includes(source) || channels.get(source) !== channel || !key(sourceId))return [];
    return ownedSessions.all(scope, source, sourceId, channel).map(row => row.session);
  }
  const sql = 'SELECT r.entry '+dialogueVisibleSQL+
    " AND r.sourceId=? AND r.session=? AND b.source=? AND json_extract(r.entry,'$.ref.channel')=? "+
    " AND json_extract(r.entry,'$.role')=? AND (r.eligible=1 OR (?=1 AND r.kind='engineering-dialogue')) ";
  const scan = db.prepare(sql+'ORDER BY r.ordinal DESC');
  const find = db.prepare(sql+'AND r.id=?');
  function exclusions(rows) {
    if (!Array.isArray(rows))throw Error('缺少原话凭证');
    rows = rows.map(row => originals.get(row) ?? row);
    const at = now(), allow = [], denied = new Set(dialogue.deniedRows(rows).map(row => row?.id));
    for (const row of rows) {
      if (!active(row, at) || denied.has(row.id) || !stable(row.id)) {denied.add(row?.id); continue;}
      if (row.quoteOnly === true && row.kind === 'engineering-dialogue') {
        // This is a search-only attribution, not an eligible style sample.
        // Pass just the evidence fields to the fact authority for its normal
        // receipt/wording invalidation; do not grant it sample eligibility.
        const {id, scope, session, ref, text} = row;
        allow.push({id, scope, session, ref, text});
      } else allow.push(row);
    }
    if (allow.length) {
      const blocked = exclude(allow);
      if (!Array.isArray(blocked) || blocked.some(x => typeof x?.id !== 'string'))throw Error('原话有效性校验失败');
      for (const item of blocked)denied.add(item.id);
      // Recheck a revocation committed by another reader while validating.
      const checkedAt = now();
      for (const row of dialogue.deniedRows(rows)) denied.add(row?.id);
      for (const row of rows) if (!active(row, checkedAt)) denied.add(row?.id);
    }
    return [...denied].map(id => ({id}));
  }
  function search(opts = {}) {
    const {session, source, sourceId, channel, role, live, id, query, engineering = false} = opts;
    const limit = bound(opts.limit ?? 8, 1, 64);
    let remaining = bound(opts.budget ?? Number.MAX_SAFE_INTEGER, 0, Number.MAX_SAFE_INTEGER);
    if (!key(session) || !key(sourceId) || !channels.has(source) || channels.get(source) !== channel ||
       !['user', 'assistant'].includes(role) || typeof engineering !== 'boolean' ||
       opts.scope !== undefined && opts.scope !== scope || query !== undefined && !queryOK(query) || id !== undefined && !stable(id))return [];
    const at = now();
    const fresh = new Map();
    if (source === 'whalelife') {
      if (!Array.isArray(live) || session !== sourceId || !/^web_[a-f0-9]{32}$/u.test(session))return [];
      for (const r of live) {
        if (!stable(r?.id))continue;
        if (!matches(r, scope, opts, at) || fresh.has(r.id) && !same(fresh.get(r.id), r))fresh.set(r.id, null);
        else fresh.set(r.id, r);
      }
    }
    const args = [scope, sourceId, session, source, channel, role, Number(engineering)];
    const rows = id !== undefined ? find.all(...args, id) : scan.iterate(...args);
    const accepted = [];
    let batch = [];
    function flush() {
      if (!batch.length)return;
      const blocked = new Set(exclusions(batch).map(x => x.id));
      for (const r of batch) {
        if (blocked.has(r.id))continue;
        accepted.push(r);
        if (accepted.length >= limit)break;
      }
      batch = [];
    }
    for (const entry of rows) {
      const row = JSON.parse(entry.entry);
      if (!matches(row, scope, opts, at))continue;
      const r = source === 'whalelife' ? fresh.get(row.id) : row;
      if (!same(row, r) || query !== undefined && !r.text.includes(query) || parseQuoteAsk(r.text) || !engineering && (r.quoteOnly || technical.test(r.text)))continue;
      batch.push(r);
      if (batch.length >= 64)flush();
      if (accepted.length >= limit)break;
    }
    flush();
    // No stale fallbacks: check again after SQLite's read cursor has closed.
    const veto = new Set(exclusions(accepted).map(x => x.id));
    const results = [];
    for (const r of accepted) {
      if (veto.has(r.id))continue;
      const size = [...r.text].length;
      const referenceOnly = size>remaining;
      if (!referenceOnly)remaining -= size;
      const result = {id: r.id, role: r.role, session, source, sourceId, channel, ts: r.ts ?? null, ref: {...r.ref},
        text: referenceOnly ? null : r.text, referenceOnly, engineering: r.quoteOnly === true || technical.test(r.text)};
      originals.set(result, r);
      results.push(result);
    }
    return results;
  }
  // Existing search verifies each neighbour individually against the live source,
  // including retractions. Never infer adjacent lines by sorting the timestamp.
  function conversation(session, live, term) {
    live = live.filter(row => row.eligible);
    const options = {session, source: 'whalelife', sourceId: session, channel: 'desktop', live, limit: 3};
    const filter = stable(term) ? {id: term} : term ? {query: term} : {};
    const matches = new Set(['user', 'assistant'].flatMap(role =>
      search({...options, role, ...filter}).map(x => x.id)));
    const pivot = live.findLastIndex(r => matches.has(r.id));
    if (pivot<0)return [];
    const result = [];
    for (const r of live.slice(term ? Math.max(0, pivot-1) : Math.max(0, pivot-2), term ? pivot+2 : pivot+1)) {
      const [found] = search({...options, role: r.role, id: r.id, budget: r !== live[pivot] ? 280 : stable(term) ? 16000 : 1200});
      if (!found)continue;
      const {id, role, ts, text, referenceOnly} = found;
      result.push({id, role, ts, source: '本会话原档', match: r === live[pivot], text, referenceOnly});
    }
    return result;
  }
  function answer(opts = {}) {
    const results = search({...opts, limit: 1});
    const row = results[0];
    if (!row)return {status: 'not-found', results, text: '没在当前获准的对话里找到对应的原话。'};
    if (row.referenceOnly)return {status: 'reference-only', results, text: '原话较长，保留完整引用：'+row.id};
    return {status: 'found', results, text: (row.role === 'user' ? '你当时的原话是：' : '我当时的原话是：')+'\n'+row.text};
  }
  return {search, answer, conversation, sessions, locate, exclude: exclusions, revoke: dialogue.revoke,
    byId: opts => stable(opts?.id) ? search({...opts, limit: 1})[0] ?? null : null};
}
