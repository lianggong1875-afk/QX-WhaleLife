/** 人生时间线核心查询与写入服务：基于版本戳缓存的统一投影索引，支持多视图分页、日期定位、原文展开、关联追溯、置顶补记与自传切片预留。 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { folded } from '../migration/format.mjs';
import { holdsLetter } from '../migration/letter-access.mjs';
import { projectTimeline, TIMELINE_CATEGORIES } from './projection.mjs';
import { openTimelineStore } from './store.mjs';
import {
  compareTimelineEvents,
  formatDayHeading,
  toBeijingIso,
  yearMonthOf,
} from './time.mjs';

const VALID_MODES = new Set(['life', 'important', 'all']);
const MAX_LIMIT = 100;
const MAX_READ_CHARS = 16_000;

function fileStamp(path) {
  if (!path || !existsSync(path)) return '0';
  try {
    const st = statSync(path);
    return `${Math.floor(st.mtimeMs)}:${st.size}`;
  } catch {
    return '0';
  }
}

function sqliteStamp(db) {
  if (!db) return '0';
  try {
    const ver = db.prepare('PRAGMA data_version').get().data_version;
    const chg = db.prepare('SELECT total_changes() AS n').get().n;
    return `${ver}:${chg}`;
  } catch {
    return '0';
  }
}

function matchesFilter(ev, opts) {
  const {
    mode = 'life',
    category = '',
    from = '',
    to = '',
    date = '',
    yearMonth = '',
    includeHistory = false,
    includeGroup = false,
    onlyPinned = false,
    onlyUnknown = false,
    subject = '',
    world = '',
    originEra = '',
    terms = [],
  } = opts;

  if (!includeGroup && ev.scope === 'group') return false;
  if (onlyPinned && !ev.pinned) return false;
  if (onlyUnknown && ev.dayKey !== 'unknown') return false;

  const isHistoricalState = ev.status === 'superseded' || ev.status === 'expired';
  const isCancelled = ev.status === 'cancelled';

  if (mode === 'important') {
    if (!ev.pinned && ev.importance !== 'milestone' && ev.importance !== 'important') return false;
    if (!includeHistory && (isHistoricalState || isCancelled)) return false;
  } else if (mode === 'life') {
    if (ev.importance === 'raw' && !ev.pinned) return false;
    if (!includeHistory && (isHistoricalState || isCancelled)) return false;
  } else if (!includeHistory && isHistoricalState) {
    return false;
  }

  if (category && ev.category !== category) return false;
  if (subject && ev.subject !== subject) return false;
  if (world && ev.world !== world) return false;
  if (originEra && ev.originEra !== originEra) return false;

  if (date) {
    if (date === 'unknown') {
      if (ev.dayKey !== 'unknown') return false;
    } else if (ev.dayKey !== date) {
      return false;
    }
  }
  if (yearMonth) {
    if (yearMonth === 'unknown') {
      if (ev.dayKey !== 'unknown') return false;
    } else if (!ev.dayKey.startsWith(yearMonth)) {
      return false;
    }
  }
  if (from) {
    if (ev.dayKey === 'unknown') return false;
    const cmpDay = ev.dayKey.length === 7 ? `${ev.dayKey}-31` : ev.dayKey;
    if (cmpDay < from) return false;
  }
  if (to) {
    if (ev.dayKey === 'unknown') return false;
    const cmpDay = ev.dayKey.length === 7 ? `${ev.dayKey}-01` : ev.dayKey;
    if (cmpDay > to) return false;
  }

  if (terms.length) {
    const hay = ev._search;
    for (const term of terms) {
      if (!hay.includes(term)) return false;
    }
  }
  return true;
}

function publicEvent(ev) {
  const { _search, ...rest } = ev;
  return rest;
}

function buildSearchBlob(ev) {
  return folded([
    ev.title,
    ev.summary,
    ev.note ?? '',
    ev.source?.label ?? '',
    ev.source?.assetName ?? '',
    ev.dayKey,
    ev.category,
  ].join(' '));
}

function buildCalendarSummary(events) {
  const yearMap = new Map();
  const categoryCounts = {};
  let unknownCount = 0;
  let earliestDay = null;
  let latestDay = null;

  for (const ev of events) {
    categoryCounts[ev.category] = (categoryCounts[ev.category] ?? 0) + 1;
    if (ev.dayKey === 'unknown') {
      unknownCount++;
      continue;
    }
    const ym = yearMonthOf(ev.dayKey);
    const year = ym.slice(0, 4);
    if (!yearMap.has(year)) yearMap.set(year, new Map());
    const months = yearMap.get(year);
    months.set(ym, (months.get(ym) ?? 0) + 1);

    if (ev.dayKey.length === 10) {
      if (!earliestDay || ev.dayKey < earliestDay) earliestDay = ev.dayKey;
      if (!latestDay || ev.dayKey > latestDay) latestDay = ev.dayKey;
    }
  }

  const years = [...yearMap.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([year, months]) => ({
      year,
      count: [...months.values()].reduce((s, n) => s + n, 0),
      months: [...months.entries()]
        .sort(([a], [b]) => b.localeCompare(a))
        .map(([ym, count]) => ({ ym, month: Number(ym.slice(5, 7)), count })),
    }));

  return { years, unknownCount, earliestDay, latestDay, categoryCounts, total: events.length };
}

function readQQMessageDetail(qqDbPath, sourceId) {
  if (!qqDbPath || !existsSync(qqDbPath) || typeof sourceId !== 'string') return null;
  const parts = sourceId.split(':');
  if (parts.length < 4) return null;
  const [account, kind, peer, ...idParts] = parts;
  const id = idParts.join(':');
  let db;
  try {
    db = new DatabaseSync(qqDbPath, { open: true, readOnly: true, timeout: 1000 });
    const row = db.prepare(`
      SELECT b.at, b.sender, b.text, b.answer, b.display, r.status
      FROM qq_bodies b
      JOIN qq_receipts r USING(account, kind, peer, id)
      WHERE b.account=? AND b.kind=? AND b.peer=? AND b.id=? AND r.status <> 'recalled'
    `).get(account, kind, peer, id);
    if (!row) return null;
    const context = db.prepare(`
      SELECT b.id, b.at, b.sender, b.text, b.answer
      FROM qq_bodies b
      JOIN qq_receipts r USING(account, kind, peer, id)
      WHERE b.account=? AND b.kind=? AND b.peer=? AND r.status <> 'recalled' AND b.at BETWEEN ? AND ?
      ORDER BY b.at ASC
      LIMIT 12
    `).all(account, kind, peer, row.at - 1800_000, row.at + 1800_000);
    return { row, context };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/**
 * @param {{
 *   memory: any,
 *   owner: string,
 *   assets?: any,
 *   world?: any,
 *   cycle?: any,
 *   dataRoot?: string | null,
 *   qqDbPath?: string | null,
 *   now?: () => number,
 *   onChanged?: (() => void) | null,
 *   readOnly?: boolean,
 * }} options
 */
export function openTimelineService({
  memory,
  owner,
  assets = null,
  world = null,
  cycle = null,
  dataRoot = null,
  qqDbPath = null,
  now = Date.now,
  onChanged = null,
  readOnly = false,
}) {
  const store = openTimelineStore({ memory, owner, now, readOnly });
  const resolvedQqDb = qqDbPath ?? (dataRoot ? join(dataRoot, 'qx-qq-receipts.sqlite') : null);
  const skillsDir = dataRoot ? join(dataRoot, 'skills') : null;
  const textMetaCache = new Map();

  let snapshot = null;

  function computeStamp() {
    const worldSnap = typeof world?.snapshot === 'function' ? world.snapshot() : null;
    const worldKey = worldSnap
      ? `${worldSnap.activities?.length ?? 0}:${worldSnap.events?.[0]?.id ?? ''}:${worldSnap.diaries?.length ?? 0}:${worldSnap.lastRunAt ?? 0}`
      : '0';
    return [
      store.dataStamp(),
      sqliteStamp(assets?.db),
      worldKey,
      fileStamp(resolvedQqDb),
      fileStamp(skillsDir),
    ].join('|');
  }

  function ensureSnapshot() {
    const stamp = computeStamp();
    if (snapshot && snapshot.stamp === stamp) return snapshot;
    const marks = store.listMarks();
    const events = projectTimeline({
      memoryDb: store.db,
      owner,
      assets,
      world,
      qqDbPath: resolvedQqDb,
      dataRoot,
      marks,
      textMetaCache,
      now,
    });
    for (const ev of events) {
      ev._search = buildSearchBlob(ev);
    }
    const desc = [...events].sort((a, b) => compareTimelineEvents(a, b, 'desc'));
    let asc = null;
    const byId = new Map();
    const byDay = new Map();
    const getAsc = () => {
      if (!asc) asc = [...events].sort((a, b) => compareTimelineEvents(a, b, 'asc'));
      return asc;
    };
    for (const ev of desc) {
      byId.set(ev.id, ev);
      if (!byDay.has(ev.dayKey)) byDay.set(ev.dayKey, []);
      byDay.get(ev.dayKey).push(ev);
    }
    snapshot = { stamp, desc, getAsc, byId, byDay };
    return snapshot;
  }

  function queryEvents(options = {}) {
    const snap = ensureSnapshot();
    const mode = VALID_MODES.has(options.mode) ? options.mode : 'life';
    const sort = options.sort === 'asc' ? 'asc' : 'desc';
    const offset = Number.isSafeInteger(options.offset) && options.offset >= 0 ? options.offset : 0;
    const limit = Number.isSafeInteger(options.limit) && options.limit > 0
      ? Math.min(MAX_LIMIT, options.limit)
      : 40;
    const rawQuery = typeof options.query === 'string' ? options.query.trim().slice(0, 160) : '';
    const terms = rawQuery ? folded(rawQuery).split(/\s+/u).filter(Boolean) : [];
    const category = TIMELINE_CATEGORIES.includes(options.category) ? options.category : '';

    const filterOpts = {
      mode,
      category,
      from: typeof options.from === 'string' ? options.from.trim() : '',
      to: typeof options.to === 'string' ? options.to.trim() : '',
      date: typeof options.date === 'string' ? options.date.trim() : '',
      yearMonth: typeof options.yearMonth === 'string' ? options.yearMonth.trim() : '',
      includeHistory: options.includeHistory === true,
      includeGroup: options.includeGroup === true,
      onlyPinned: options.onlyPinned === true,
      onlyUnknown: options.onlyUnknown === true,
      subject: typeof options.subject === 'string' ? options.subject.trim() : '',
      world: typeof options.world === 'string' ? options.world.trim() : '',
      originEra: typeof options.originEra === 'string' ? options.originEra.trim() : '',
      terms,
    };

    const ordered = filterOpts.date && !filterOpts.query && sort === 'desc'
      ? (snap.byDay.get(filterOpts.date) ?? [])
      : (sort === 'asc' ? snap.getAsc() : snap.desc);
    const matched = [];
    for (const ev of ordered) {
      if (matchesFilter(ev, filterOpts)) matched.push(ev);
    }

    const slice = matched.slice(offset, offset + limit).map(publicEvent);
    const groups = [];
    const groupMap = new Map();
    for (const ev of slice) {
      let group = groupMap.get(ev.dayKey);
      if (!group) {
        group = { dayKey: ev.dayKey, heading: formatDayHeading(ev.dayKey), items: [] };
        groupMap.set(ev.dayKey, group);
        groups.push(group);
      }
      group.items.push(ev);
    }

    return {
      mode,
      sort,
      total: matched.length,
      offset,
      limit,
      hasMore: offset + slice.length < matched.length,
      nextOffset: offset + slice.length < matched.length ? offset + slice.length : null,
      items: slice,
      groups,
    };
  }

  function calendar(options = {}) {
    const snap = ensureSnapshot();
    const mode = VALID_MODES.has(options.mode) ? options.mode : 'life';
    const includeHistory = options.includeHistory === true;
    const includeGroup = options.includeGroup === true;
    const filtered = snap.desc.filter((ev) => matchesFilter(ev, { mode, includeHistory, includeGroup }));
    return buildCalendarSummary(filtered);
  }

  function readRelated(idOrDay, { limit = 12 } = {}) {
    const snap = ensureSnapshot();
    const max = Number.isSafeInteger(limit) && limit > 0 ? Math.min(40, limit) : 12;
    const target = snap.byId.get(idOrDay) ?? null;

    if (!target) {
      const dayItems = (snap.byDay.get(idOrDay) ?? [])
        .filter((ev) => ev.scope !== 'group' && ev.importance !== 'raw')
        .slice(0, max)
        .map(publicEvent);
      return { anchor: null, dayKey: idOrDay, sameDay: dayItems, linked: [] };
    }

    const sameDay = target.dayKey !== 'unknown'
      ? (snap.byDay.get(target.dayKey) ?? [])
        .filter((ev) => ev.id !== target.id && ev.scope !== 'group' && ev.importance !== 'raw')
        .slice(0, max)
        .map(publicEvent)
      : [];

    const linkedIds = new Set();
    for (const memId of target.related?.memories ?? []) linkedIds.add(`mem:${memId}`);
    if (target.related?.diary) {
      linkedIds.add(`pdiary:${target.related.diary}`);
      linkedIds.add(`vdiary:${target.related.diary}`);
      linkedIds.add(`wdiary:${target.related.diary}`);
    }
    if (target.source?.kind === 'memory') {
      const hist = memory.history(target.source.id);
      for (const pred of hist?.predecessors ?? []) linkedIds.add(`mem:${pred}`);
      for (const succ of hist?.successors ?? []) linkedIds.add(`mem:${succ}`);
    }
    linkedIds.delete(target.id);

    const linked = [];
    for (const lid of linkedIds) {
      const found = snap.byId.get(lid);
      if (found) linked.push(publicEvent(found));
      if (linked.length >= max) break;
    }

    return { anchor: publicEvent(target), dayKey: target.dayKey, sameDay, linked };
  }

  function readEventDetail(eventId, { letterAccess = null, recallPaused = false } = {}) {
    const snap = ensureSnapshot();
    const ev = snap.byId.get(eventId);
    if (!ev) return null;

    const result = {
      event: publicEvent(ev),
      body: null,
      history: null,
      chatContext: null,
      galleryItem: null,
      links: {},
      related: readRelated(eventId, { limit: 8 }),
      restricted: null,
    };

    const src = ev.source;
    if (ev.category === 'letter') {
      if (recallPaused) {
        result.restricted = '记忆召回当前已暂停，暂不展开信件正文。';
        return result;
      }
      if (letterAccess?.stop || letterAccess?.inventoryOnly) {
        result.restricted = '本轮不展开信件正文。';
        return result;
      }
      if (src.id && holdsLetter(letterAccess?.hold, src.id)) {
        result.restricted = '主人要求暂不展开这封信。';
        return result;
      }
      result.links.letters = '../assets.html#letters';
    }

    if (src.kind === 'memory') {
      const hist = memory.history(src.id);
      if (hist) {
        result.body = hist.record.text;
        result.history = {
          version: hist.record.version,
          changes: hist.changes.map((c) => ({
            version: c.version,
            action: c.action,
            at: toBeijingIso(c.at),
            actor: c.actor,
            reason: c.reason,
            successor: c.successor ? `mem:${c.successor}` : null,
          })),
          predecessors: (hist.predecessors ?? []).map((pid) => {
            const p = memory.history(pid)?.record;
            return { id: `mem:${pid}`, text: p?.text ?? '', status: p?.status ?? 'superseded' };
          }),
          successors: (hist.successors ?? []).map((sid) => {
            const s = memory.history(sid)?.record;
            return { id: `mem:${sid}`, text: s?.text ?? '', status: s?.status ?? 'current' };
          }),
        };
      }
      result.links.starmap = `../starmap/starmap.html#focus=${encodeURIComponent(src.id)}`;
      result.links.memory = '../life.html#memory';
      return result;
    }

    if (src.kind === 'private-diary') {
      const row = store.db.prepare(
        "SELECT day, body, attempted_at FROM qx_private_diary WHERE day=? AND state='saved' AND body IS NOT NULL",
      ).get(src.id);
      result.body = row?.body ?? ev.summary;
      result.links.diary = `../life.html#journal-day=${encodeURIComponent(src.id)}`;
      result.links.starmap = `../starmap/starmap.html#focus=${encodeURIComponent('private-diary-' + src.id)}`;
      return result;
    }

    if (src.kind === 'world-diary') {
      const diary = world?.snapshot?.()?.diaries?.find((d) => d.date === src.id && d.state === 'active');
      result.body = diary?.body ?? ev.summary;
      result.links.diary = `../life.html#journal-day=${encodeURIComponent(src.id)}`;
      return result;
    }

    if (src.assetId && assets?.vault) {
      try {
        const text = assets.vault.read(src.assetId, 128 * 1024).toString('utf8');
        result.body = text.length > MAX_READ_CHARS
          ? text.slice(0, MAX_READ_CHARS) + '\n\n（原文较长，已截断展示前 16000 字。）'
          : text;
      } catch {
        result.body = ev.summary || '该原档暂时不可读。';
      }
      if (src.kind === 'vault-diary') {
        result.links.diary = `../life.html#journal-day=${encodeURIComponent(ev.dayKey)}`;
      }
      result.links.starmap = `../starmap/starmap.html#focus=${encodeURIComponent(ev.title)}`;
      return result;
    }

    if ((src.kind === 'notebook' || src.kind === 'letter') && assets?.notebook) {
      const kind = src.notebookKind || (src.kind === 'letter' ? 'letter' : 'thought');
      try {
        const entry = assets.notebook.findEntry(kind, src.id, () => true);
        if (entry) {
          result.body = entry.body || entry.title;
        }
      } catch {
        result.body = ev.summary;
      }
      result.links.notebook = kind === 'letter' ? '../assets.html#letters' : '../assets.html#notebook';
      return result;
    }

    if (src.kind === 'gallery' && assets?.gallery) {
      try {
        result.galleryItem = assets.gallery.get(src.id);
        result.body = result.galleryItem?.description || ev.summary || '';
      } catch {
        result.body = ev.summary;
      }
      result.links.gallery = `../assets.html#art=${src.id}.${src.ref}`;
      return result;
    }

    if (src.kind === 'desktop-chat') {
      const row = store.db.prepare(
        'SELECT seq, session, kind, happened, entry FROM qx_dialogue_rows WHERE owner=? AND id=?',
      ).get(owner, src.id);
      if (row) {
        try {
          const parsed = JSON.parse(row.entry);
          result.body = parsed.text ?? ev.title;
        } catch {
          result.body = ev.title;
        }
        const around = store.db.prepare(`
          SELECT id, kind, happened, entry
          FROM qx_dialogue_rows
          WHERE owner=? AND session=? AND eligible=1 AND kind IN ('user', 'assistant')
            AND seq BETWEEN ? AND ?
          ORDER BY seq ASC
          LIMIT 10
        `).all(owner, row.session, Math.max(0, row.seq - 4), row.seq + 4);
        result.chatContext = around.map((item) => {
          let text = '';
          try { text = JSON.parse(item.entry)?.text ?? ''; } catch { text = ''; }
          return {
            id: item.id,
            speaker: item.kind === 'user' ? '千夏' : '千星',
            at: toBeijingIso(item.happened),
            text,
            current: item.id === src.id,
          };
        });
      }
      result.links.chat = '/#chat';
      return result;
    }

    if (src.kind === 'qq-chat') {
      const detail = readQQMessageDetail(resolvedQqDb, src.id);
      if (detail) {
        result.body = detail.row.answer
          ? `对方：${detail.row.text}\n\n千星：${detail.row.answer}`
          : detail.row.text;
        result.chatContext = detail.context.map((item) => ({
          id: item.id,
          speaker: ev.scope === 'group' ? `群成员 ${item.sender}` : '千夏',
          at: toBeijingIso(item.at),
          text: item.text,
          answer: item.answer ?? null,
        }));
      }
      result.links.qq = '../qq.html';
      return result;
    }

    if (src.kind === 'skill' && skillsDir) {
      const full = join(skillsDir, `${src.id}.md`);
      if (existsSync(full)) {
        try {
          const text = readFileSync(full, 'utf8');
          result.body = text.slice(0, MAX_READ_CHARS);
        } catch {
          result.body = ev.summary;
        }
      }
      return result;
    }

    if (src.kind === 'cottage') {
      result.body = ev.title + (ev.summary ? '\n' + ev.summary : '');
      result.links.room = '../assets.html#room';
      return result;
    }

    result.body = ev.summary || ev.title;
    return result;
  }

  function mark(input) {
    const snap = ensureSnapshot();
    if (!snap.byId.has(input.eventId)) {
      throw Object.assign(Error('找不到这条时间线事件，可能已被撤回或变更。'), { statusCode: 404 });
    }
    const saved = store.setMark(input);
    snapshot = null;
    const updated = ensureSnapshot().byId.get(input.eventId);
    return { mark: saved, event: updated ? publicEvent(updated) : null };
  }

  function add(input) {
    const saved = store.recordEvent(input);
    snapshot = null;
    onChanged?.();
    const created = ensureSnapshot().byId.get(saved.eventId);
    return { ...saved, event: created ? publicEvent(created) : null };
  }

  function revise({ eventId, text, reason, expectedVersion }) {
    if (typeof eventId !== 'string' || !eventId.startsWith('mem:')) {
      throw Object.assign(Error('目前只支持修订记忆账本中的认识或补记事件。'), { statusCode: 400 });
    }
    const memId = eventId.slice(4);
    const hist = memory.history(memId);
    if (!hist?.record) {
      throw Object.assign(Error('找不到要修订的记录。'), { statusCode: 404 });
    }
    const version = expectedVersion ?? hist.record.version;
    const next = memory.correct(memId, {
      text,
      reason: reason || '修正之前的认识',
      expectedVersion: version,
    });
    snapshot = null;
    onChanged?.();
    const newEventId = `mem:${next.id}`;
    return {
      previousEventId: eventId,
      eventId: newEventId,
      event: ensureSnapshot().byId.get(newEventId) ? publicEvent(ensureSnapshot().byId.get(newEventId)) : null,
    };
  }

  /**
   * 为未来千星自传系统预留的只读时间切片查询接口：
   * 直接复用同一时间线投影，按时间段、主题或关系阶段输出真实可溯源的经历序列。
   */
  function autobiographySlice({
    from = '',
    to = '',
    category = '',
    subject = '',
    onlyImportant = false,
    includeHistory = true,
    limit = 100,
  } = {}) {
    const res = queryEvents({
      mode: onlyImportant ? 'important' : 'life',
      sort: 'asc',
      from,
      to,
      category,
      subject,
      includeHistory,
      limit,
    });
    return {
      from: from || null,
      to: to || null,
      total: res.total,
      events: res.items,
      hasMore: res.hasMore,
    };
  }

  return Object.freeze({
    list: queryEvents,
    search: queryEvents,
    calendar,
    read: readEventDetail,
    related: readRelated,
    mark,
    add,
    revise,
    autobiographySlice,
    invalidate() { snapshot = null; },
  });
}
