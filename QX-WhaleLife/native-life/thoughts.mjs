/** 随手念头的 SQLite 账本与 qx_thought 工具定义，支持条件触发与来源撤回抹除；不是日程调度器，限流委托 initiative.mjs。 */
import {openContact} from './initiative.mjs';
import {randomUUID, createHash} from 'node:crypto';

export const webThoughtScope = (id, binding) => 'web:'+createHash('sha256').update(JSON.stringify([id, binding])).digest('hex');
export const thoughtTool = {
  name: 'qx_thought',
  description: '记下或查看自己的随手念头（不是日程或提醒）。action=add/get/list/ready/edit/keep/later/drop/covered/merge；visibility 可选 self/next/share；minutes 设延迟，ttlMinutes 设过期；when 仅填已排期的真实事件标题。',
  parameters: {type: 'object', additionalProperties: false, required: ['action'], properties: {
    action: {type: 'string', enum: ['add', 'get', 'list', 'ready', 'edit', 'keep', 'later', 'drop', 'covered', 'merge']},
    id: {type: 'string'}, mergeId: {type: 'string'}, text: {type: 'string', maxLength: 180},
    visibility: {type: 'string', enum: ['self', 'next', 'share']}, when: {type: 'string', maxLength: 120},
    minutes: {type: 'integer', minimum: 1}, ttlMinutes: {type: 'integer', minimum: 1},
  }},
};
const MINUTE = 60000;
// A thought may name a real upcoming title a little before that activity is
// entered. That is a provisional link, not an eternal event subscription.
const PROVISIONAL_EVENT_MS = 24*60*MINUTE;
const validTime = n => Number.isSafeInteger(n) && n>0 && n <= 366*1440;
const validText = (v, size = 180) => typeof v === 'string' && v.trim() && v.length <= size && !/[\p{Cc}]/u.test(v);
const project = ({id, author, body, visibility, afterAt, expiresAt, status, whenKey, progress, updated, rev, origin}) =>
  ({id, author, text: visibility === 'self' || status === 'withdrawn' ? undefined : body, visibility, afterAt, expiresAt, status, when: status === 'withdrawn' ? undefined : whenKey, progress, updated, rev, origin});
// A thought is never a scheduler. These phrases cannot be looked up as an
// already-recorded event, so reject them rather than silently creating a
// condition that can never become true. Delays remain the explicit minutes API.
const relativeOnly = /^(?:下次|下回|回头|改天|以后|等会|等有|一会儿|稍后|晚点|明天|后天|今天|今晚|明早|下周|周末|月底|明年|未来|有空|见面|过[几两]天|过阵|过段|还没|没定|不确定|看情况|随便|哪天|某天|也许|可能)/u;
function eventName(value) {
  return typeof value === 'string' && validText(value, 120) && !relativeOnly.test(value.trim());
}

// Intentions live beside World events. Neither writing one nor reading it creates a plan or a fact.
export function openThoughts(db, now, tx, local) {
  db.exec('CREATE TABLE IF NOT EXISTS life6_thought ('+
    'id TEXT PRIMARY KEY,scope TEXT NOT NULL,author TEXT NOT NULL,origin TEXT NOT NULL,refs TEXT NOT NULL,'+
    'body TEXT NOT NULL,visibility TEXT NOT NULL,whenKey TEXT,afterAt INTEGER NOT NULL,expiresAt INTEGER,'+
    'status TEXT NOT NULL,progress TEXT NOT NULL,updated INTEGER NOT NULL,rev INTEGER NOT NULL,'+
    'created INTEGER NOT NULL,attempt TEXT,attemptAt INTEGER) STRICT;'+
    'CREATE INDEX IF NOT EXISTS life6_thought_current ON life6_thought(scope,status,updated)');
  // Earlier builds retained withdrawn text. Erase any legacy copy as well as
  // redacting output, so it cannot be recovered through a later query path.
  db.exec("UPDATE life6_thought SET body='',progress='withdrawn' WHERE status='withdrawn' AND (body<>'' OR progress<>'withdrawn')");
  const get = db.prepare('SELECT * FROM life6_thought WHERE scope=? AND id=?');
  const active = db.prepare("SELECT * FROM life6_thought WHERE scope=? AND status='open' ORDER BY updated DESC,id");
  const historical = db.prepare("SELECT * FROM life6_thought WHERE scope=? AND status<>'open' ORDER BY updated DESC,id LIMIT 12");
  const knownTitle = db.prepare("SELECT 1 AS found FROM life6_activity WHERE title=? AND state IN ('scheduled','due','completed') LIMIT 1");
  // Older builds accepted any non-relative phrase as a future event key. The
  // synthetic four-day run produced eight such orphan conditions and no World
  // activities at all, so ready() could never surface them. New provisional
  // links get one day to meet a scheduled/completed record; legacy orphans
  // (which never carried that marker) detach on open. Matching real events
  // remain conditional for as long as they are scheduled.
  const hasDetachable = db.prepare("SELECT 1 FROM life6_thought WHERE status='open' AND whenKey IS NOT NULL AND (progress<>'pending-event' OR created<=?) AND NOT EXISTS("+
    "SELECT 1 FROM life6_activity a WHERE a.title=life6_thought.whenKey AND a.state IN ('scheduled','due','completed')) LIMIT 1");
  const detachLegacy = db.prepare("UPDATE life6_thought SET whenKey=NULL,progress='detached',updated=?,rev=rev+1 "+
    "WHERE status='open' AND whenKey IS NOT NULL AND progress<>'pending-event' AND NOT EXISTS("+
    "SELECT 1 FROM life6_activity a WHERE a.title=life6_thought.whenKey AND a.state IN ('scheduled','due','completed'))");
  const detachExpired = db.prepare("UPDATE life6_thought SET whenKey=NULL,progress='detached',updated=?,rev=rev+1 "+
    "WHERE status='open' AND whenKey IS NOT NULL AND progress='pending-event' AND created<=? AND NOT EXISTS("+
    "SELECT 1 FROM life6_activity a WHERE a.title=life6_thought.whenKey AND a.state IN ('scheduled','due','completed'))");
  function repair(at) {
    const cutoff = at-PROVISIONAL_EVENT_MS;
    if (!hasDetachable.get(cutoff))return;
    detachLegacy.run(at); detachExpired.run(at, cutoff);
  }
  repair(now());
  const confirmed = db.prepare("SELECT e.id,e.at FROM life6_event e JOIN life6_activity a ON a.id=e.activity_id "+
    "WHERE e.type='owner-completed' AND e.class='owner-reported' AND a.state='completed' AND a.title=? AND e.at>=? AND e.at<=? "+
    "ORDER BY e.at DESC LIMIT 1");
  function applicable(row, at) {
    if (row.expiresAt != null && at >= row.expiresAt)return false;
    return row.status === 'open' && at >= row.updated;
  }
  function eventFor(row, at) {
    return row.whenKey ? confirmed.get(row.whenKey, row.created, at) : null;
  }
  function ready(scope, {contact = false, turn = null, since = 0, today} = {}) {
    const at = now();
    repair(at);
    return active.all(scope).flatMap(row => {
      if (!applicable(row, at) || row.afterAt>at || row.visibility === 'self')return [];
      if (contact && (row.visibility !== 'share' || row.attempt && row.attempt !== turn))return [];
      const event = eventFor(row, at);
      if (row.whenKey && !event)return [];
      if (contact && today) {
        const progress = Math.max(row.updated, row.afterAt, event?.at ?? 0);
        if (progress<since || local(progress).date !== today)return [];
      }
      return [{...project(row), event: event?.id ?? null}];
    }).slice(0, 3);
  }
  function view(scope) {
    const at = now();
    repair(at);
    return [...active.all(scope), ...historical.all(scope)].map(row => {
      const item = project(row);
      if (item.status === 'open' && item.expiresAt != null && item.expiresAt <= at)item.status = 'expired';
      if (item.status === 'open' && item.when && eventFor(row, at))item.progress = 'confirmed';
      if (item.status === 'withdrawn' || item.visibility === 'self') {delete item.text; delete item.when;}
      return item;
    });
  }
  function trigger(row, at) {
    if (row.status !== 'open')return {kind: 'closed', status: row.status};
    if (row.expiresAt != null && at >= row.expiresAt)return {kind: 'expired'};
    if (row.visibility === 'self')return {kind: 'private', eligible: false};
    if (at<row.updated)return {kind: 'not-yet', at: row.updated};
    if (row.afterAt>at)return {kind: row.whenKey ? 'event-and-delay' : 'delay', afterAt: row.afterAt, when: row.whenKey ?? null};
    if (row.whenKey) {
      const event = eventFor(row, at);
      return {kind: 'event', when: row.whenKey, event: event?.id ?? null, confirmed: !!event};
    }
    return {kind: 'open', eligible: true};
  }
  // Model-facing inspection is deliberately separate from notebook.view:
  // the latter redacts self/withdrawn text, while get/list here let the writer
  // verify its own saved record. Neither method makes a thought speakable.
  function inspect(scope, {id, offset = 0, limit = 50, privateText = true} = {}) {
    const at = now();
    const item = row => {
      const data = project(row);
      if (row.visibility === 'self' && !privateText) delete data.when;
      else if (row.status !== 'withdrawn') data.text = row.body;
      return { ...data, trigger: trigger(row, at) };
    };
    if (id !== undefined) {
      const row = get.get(scope, id);
      return row ? {ok: true, item: item(row)} : {ok: false, error: 'not-found'};
    }
    const all = db.prepare('SELECT * FROM life6_thought WHERE scope=? ORDER BY updated DESC,id').all(scope).map(item);
    return {ok: true, items: all.slice(offset, offset+limit), total: all.length, truncated: offset+limit<all.length};
  }
  function read(scope, { action, id }, { privateText = true } = {}) {
    if (action === 'get') return typeof id === 'string' ? inspect(scope, { id, privateText }) : { ok: false, error: 'invalid-id' };
    if (action === 'list') return inspect(scope, { privateText });
    if (action === 'ready') return {
      ok: true, items: ready(scope).map(item => ({ ...item, trigger: { kind: 'eligible' } })),
    };
  }
  const invalid = {ok: false};
  function change(scope, {author, origin, ref}, op) {
    if (!scope || !ref || !['owner', 'qx'].includes(author) || !op || typeof op !== 'object')return invalid;
    const {action, text, id, minutes, ttlMinutes, when, visibility} = op;
    repair(now());
    const result = read(scope, op);
    if (result) return result;
    if (visibility !== undefined && !['self', 'next', 'share'].includes(visibility))return {ok: false, error: 'invalid-visibility'};
    if (when !== undefined && when !== '' && !eventName(when))
      return {ok: false, error: 'unsupported-when', detail: 'when 必须是可被真实记录的同一事件标题；相对时间、见面或无确定日期的计划请省略 when，普通念头不会成为计划。'};
    if (minutes !== undefined && !validTime(minutes) || ttlMinutes !== undefined && !validTime(ttlMinutes))return invalid;
    return tx(() => {
      const at = now();
      repair(at);
      const expires = ttlMinutes ? at+ttlMinutes*MINUTE : null;
      const afterAt = at+(minutes ?? 0)*MINUTE;
      if (expires != null && expires <= afterAt)return invalid;
      if (action === 'add') {
        if (!validText(text))return {ok: false, error: 'invalid-text'};
        const body = text.trim(), access = visibility ?? 'next';
        const provisional = !!when && !knownTitle.get(when);
        const same = active.all(scope).find(r => applicable(r, at) && r.author === author && r.body === body &&
          r.visibility === access && (r.whenKey ?? '') === (when ?? ''));
        if (same)return {ok: true, id: same.id, duplicate: true, saved: true, item: inspect(scope, {id: same.id}).item};
        const key = randomUUID();
        db.prepare("INSERT INTO life6_thought(id,scope,author,origin,refs,body,visibility,whenKey,afterAt,expiresAt,status,progress,updated,rev,created,attempt,attemptAt) VALUES(?,?,?,?,?,?,?,?,?,?,'open',?,?,1,?,NULL,NULL)")
          .run(key, scope, author, origin, JSON.stringify([ref]), body, access, when || null, afterAt, expires, provisional ? 'pending-event' : 'new', at, at);
        return {ok: true, id: key, duplicate: false, saved: true, item: inspect(scope, {id: key}).item};
      }
      if (typeof id !== 'string')return invalid;
      const row = get.get(scope, id);
      if (!row || !applicable(row, at) || op.rev != null && row.rev !== op.rev)return invalid;
      const refs = JSON.parse(row.refs);
      let progress = action;
      if (action === 'edit' || action === 'merge') {
        if (author !== row.author || !validText(text))return invalid;
        if (action === 'merge') {
          if (typeof op.mergeId !== 'string' || id === op.mergeId)return invalid;
          const other = get.get(scope, op.mergeId);
          if (!other || other.author !== author || !applicable(other, at) || row.whenKey !== other.whenKey ||
             other.visibility !== row.visibility || visibility != null || when != null || minutes != null || ttlMinutes != null)return invalid;
          refs.push(...JSON.parse(other.refs));
          row.afterAt = Math.max(row.afterAt, other.afterAt);
          row.expiresAt = row.expiresAt && other.expiresAt ? Math.min(row.expiresAt, other.expiresAt) : row.expiresAt ?? other.expiresAt;
          if (row.expiresAt != null && row.expiresAt <= row.afterAt)return invalid;
          db.prepare("UPDATE life6_thought SET status='merged',updated=?,rev=rev+1 WHERE id=?").run(at, other.id);
        }
        row.body = text.trim();
        if (visibility !== undefined) {
          if (row.visibility === 'self' && visibility !== 'self')return invalid;
          row.visibility = visibility;
        }
        if (when !== undefined) {row.whenKey = when || null; row.created = at;}
        if (minutes)row.afterAt = afterAt;
        if (expires)row.expiresAt = expires;
        refs.push(ref);
      } else if (action === 'later' && minutes)row.afterAt = afterAt;
      else if (action === 'keep')row.visibility = row.visibility === 'self' ? 'self' : 'next';
      else if (action === 'drop' || action === 'covered')row.status = action === 'drop' ? 'dropped' : 'covered';
      else return invalid;
      if (row.whenKey && !knownTitle.get(row.whenKey))progress = 'pending-event';
      if (row.expiresAt != null && row.afterAt >= row.expiresAt)return invalid;
      db.prepare('UPDATE life6_thought SET refs=?,body=?,visibility=?,whenKey=?,afterAt=?,expiresAt=?,status=?,progress=?,updated=?,created=?,rev=rev+1,attempt=NULL WHERE id=?')
        .run(JSON.stringify([...new Set(refs)]), row.body, row.visibility, row.whenKey, row.afterAt, row.expiresAt, row.status, progress, at, row.created, id);
      return {ok: true, id, saved: true, item: inspect(scope, {id}).item};
    });
  }
  function retract(scope, ref) {
    db.prepare("UPDATE life6_thought SET status='withdrawn',body='',progress='withdrawn',updated=?,rev=rev+1 WHERE (? IS NULL OR scope=?) AND status='open' "+
      "AND EXISTS(SELECT 1 FROM json_each(refs) WHERE value=?)").run(now(), scope, scope, ref);
  }
  function syncSources(scope, visible) {
    for (const row of active.all(scope)) {
      for (const ref of JSON.parse(row.refs))if (ref.startsWith('web:') && !visible.has(ref.slice(4)))retract(scope, ref);
    }
  }
  // Desktop thoughts created before QQ was linked live in the provisional
  // local lane. Adopt them once into the bound master's lane. A later change
  // of the master account never merges two real owners.
  function claimOwner(owner) {
    const target = 'owner:'+owner;
    return tx(() => {
      const source = 'owner:local';
      if (target === source)return {scope: target, moved: 0};
      const moved = db.prepare('UPDATE life6_thought SET scope=? WHERE scope=?').run(target, source).changes;
      const prior = db.prepare('SELECT state FROM life6_contact WHERE scope=?').get(source);
      if (prior && !db.prepare('SELECT 1 FROM life6_contact WHERE scope=?').get(target))
        db.prepare('INSERT INTO life6_contact VALUES (?,?)').run(target, prior.state);
      if (prior)db.prepare('DELETE FROM life6_contact WHERE scope=?').run(source);
      return {scope: target, moved};
    });
  }
  const hasWebSource = scope => active.all(scope).some(row => JSON.parse(row.refs).some(ref => ref.startsWith('web:')));
  return {view, ready, read, change, retract, syncSources, hasWebSource, claimOwner, contact: openContact(db, now, local, ready)};
}
