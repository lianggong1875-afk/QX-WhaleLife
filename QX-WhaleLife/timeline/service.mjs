/** 人生时间线核心查询与写入服务：基于分层按需投影、二分定位与惰性索引的统一视图，支持多视图分页、日期定位、原文展开、关联追溯、置顶补记与自传切片预留。 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dialogueVisibleSQL } from '../continuity/extract-store.mjs';
import { folded } from '../migration/format.mjs';
import { holdsLetter } from '../migration/letter-access.mjs';
import {
  deduplicateAndApplyMarks,
  projectLifeTimeline,
  projectRawTimeline,
  TIMELINE_CATEGORIES,
} from './projection.mjs';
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
const RAW_EVENT_PREFIXES = ['chat:', 'qq:', 'wevt:'];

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

function normSortDay(dayKey) {
  return dayKey.length === 7 ? `${dayKey}-00` : dayKey;
}

/** 在降序排列的 dated 区间 [0, datedCount) 内，用 O(log N) 二分定位满足 minDay <= normSortDay <= maxDay 的闭开区间 [lo, hi)。 */
function binaryDayBoundsDesc(desc, datedCount, minDay, maxDay) {
  let lo = 0;
  let hi = datedCount;
  if (maxDay) {
    let l = 0;
    let r = datedCount;
    while (l < r) {
      const m = (l + r) >>> 1;
      if (normSortDay(desc[m].dayKey) > maxDay) l = m + 1;
      else r = m;
    }
    lo = l;
  }
  if (minDay) {
    let l = lo;
    let r = datedCount;
    while (l < r) {
      const m = (l + r) >>> 1;
      if (normSortDay(desc[m].dayKey) >= minDay) l = m + 1;
      else r = m;
    }
    hi = l;
  }
  return [lo, hi];
}

function isRawEventId(id) {
  return typeof id === 'string' && RAW_EVENT_PREFIXES.some((p) => id.startsWith(p));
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

const CASE_SENSITIVE_OR_WIDE_RE = /[a-z\u00c0-\u024f\uff01-\uff5e]/u;

function matchesTerms(ev, terms, searchCache) {
  if (!terms.length) return true;
  for (let i = 0; i < terms.length; i++) {
    const term = terms[i];
    if (!CASE_SENSITIVE_OR_WIDE_RE.test(term)) {
      const hit = ev.title.includes(term)
        || (ev.summary && ev.summary.includes(term))
        || (ev.note && ev.note.includes(term))
        || ev.dayKey.includes(term)
        || (ev.source?.label && ev.source.label.includes(term))
        || (ev.source?.assetName && ev.source.assetName.includes(term));
      if (!hit) return false;
      continue;
    }
    let hay = searchCache.get(ev);
    if (hay === undefined) {
      hay = buildSearchBlob(ev);
      searchCache.set(ev, hay);
    }
    if (!hay.includes(term)) return false;
  }
  return true;
}

function matchesFilter(ev, opts, searchCache) {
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

  return matchesTerms(ev, terms, searchCache);
}

function buildCalendarSummary(events, filterOpts) {
  const yearMap = new Map();
  const categoryCounts = {};
  let unknownCount = 0;
  let earliestDay = null;
  let latestDay = null;
  let total = 0;

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!matchesFilter(ev, filterOpts, EMPTY_SEARCH_CACHE)) continue;
    total++;
    categoryCounts[ev.category] = (categoryCounts[ev.category] ?? 0) + 1;
    if (ev.dayKey === 'unknown') {
      unknownCount++;
      continue;
    }
    const ym = yearMonthOf(ev.dayKey);
    const year = ym.slice(0, 4);
    let months = yearMap.get(year);
    if (!months) {
      months = new Map();
      yearMap.set(year, months);
    }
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

  return { years, unknownCount, earliestDay, latestDay, categoryCounts, total };
}

const EMPTY_SEARCH_CACHE = new WeakMap();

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

function buildIndexedLayer(events) {
  events.sort((a, b) => compareTimelineEvents(a, b, 'desc'));
  let datedCount = events.length;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].precision === 'unknown' || events[i].dayKey === 'unknown') {
      datedCount = i;
    } else {
      break;
    }
  }
  let byId = null;
  const searchCache = new WeakMap();
  return {
    desc: events,
    datedCount,
    searchCache,
    getById() {
      if (!byId) {
        byId = new Map();
        for (let i = 0; i < events.length; i++) byId.set(events[i].id, events[i]);
      }
      return byId;
    },
    getDaySlice(dayKey) {
      if (dayKey === 'unknown') return events.slice(datedCount);
      const key = normSortDay(dayKey);
      const [lo, hi] = binaryDayBoundsDesc(events, datedCount, key, key);
      return lo < hi ? events.slice(lo, hi) : [];
    },
  };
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

  function ensureSnapshot(needRaw = false) {
    const stamp = computeStamp();
    if (!snapshot || snapshot.stamp !== stamp) {
      const marks = store.listMarks();
      let hasPinnedRaw = false;
      for (const [id, m] of marks) {
        if (m.pinned && isRawEventId(id)) {
          hasPinnedRaw = true;
          break;
        }
      }
      const lifeEvents = projectLifeTimeline({
        memoryDb: store.db,
        owner,
        assets,
        world,
        dataRoot,
        marks,
        textMetaCache,
        now,
      });
      snapshot = {
        stamp,
        marks,
        hasPinnedRaw,
        life: buildIndexedLayer(lifeEvents),
        full: null,
      };
    }

    if (needRaw || snapshot.hasPinnedRaw) {
      if (!snapshot.full) {
        const rawEvents = projectRawTimeline({
          memoryDb: store.db,
          owner,
          world,
          qqDbPath: resolvedQqDb,
          marks: snapshot.marks,
        });
        if (!rawEvents.length) {
          snapshot.full = snapshot.life;
        } else {
          const merged = deduplicateAndApplyMarks([...snapshot.life.desc, ...rawEvents], snapshot.marks, {
            markEarliest: false,
          });
          snapshot.full = buildIndexedLayer(merged);
        }
      }
      return snapshot.full;
    }

    return snapshot.life;
  }

  function queryEvents(options = {}) {
    const mode = VALID_MODES.has(options.mode) ? options.mode : 'life';
    const includeGroup = options.includeGroup === true;
    const layer = ensureSnapshot(mode === 'all' || includeGroup);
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
      includeGroup,
      onlyPinned: options.onlyPinned === true,
      onlyUnknown: options.onlyUnknown === true,
      subject: typeof options.subject === 'string' ? options.subject.trim() : '',
      world: typeof options.world === 'string' ? options.world.trim() : '',
      originEra: typeof options.originEra === 'string' ? options.originEra.trim() : '',
      terms,
    };

    const { desc, datedCount, searchCache } = layer;
    const pageEnd = offset + limit;
    const slice = [];
    let total = 0;

    const visit = (ev) => {
      if (!matchesFilter(ev, filterOpts, searchCache)) return;
      if (total >= offset && total < pageEnd) slice.push(ev);
      total++;
    };

    const wantsOnlyUnknown = filterOpts.onlyUnknown || filterOpts.date === 'unknown' || filterOpts.yearMonth === 'unknown';
    if (wantsOnlyUnknown) {
      for (let i = datedCount; i < desc.length; i++) visit(desc[i]);
    } else {
      // Narrow dated range via O(log N) binary search whenever date / yearMonth / from / to is specified.
      let minDay = '';
      let maxDay = '';
      if (filterOpts.date) {
        minDay = normSortDay(filterOpts.date);
        maxDay = minDay;
      } else {
        if (filterOpts.yearMonth) {
          minDay = `${filterOpts.yearMonth}-00`;
          maxDay = `${filterOpts.yearMonth}-99`;
        }
        if (filterOpts.from && (!minDay || filterOpts.from > minDay)) {
          minDay = filterOpts.from.slice(0, 7) + '-00';
        }
        if (filterOpts.to && (!maxDay || filterOpts.to < maxDay)) {
          maxDay = filterOpts.to;
        }
      }
      const [lo, hi] = (minDay || maxDay)
        ? binaryDayBoundsDesc(desc, datedCount, minDay, maxDay)
        : [0, datedCount];
      const includeUnknown = !filterOpts.date && !filterOpts.yearMonth && !filterOpts.from && !filterOpts.to;

      if (sort === 'asc') {
        for (let i = hi - 1; i >= lo; i--) visit(desc[i]);
      } else {
        for (let i = lo; i < hi; i++) visit(desc[i]);
      }
      if (includeUnknown) {
        for (let i = datedCount; i < desc.length; i++) visit(desc[i]);
      }
    }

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
      total,
      offset,
      limit,
      hasMore: offset + slice.length < total,
      nextOffset: offset + slice.length < total ? offset + slice.length : null,
      items: slice,
      groups,
    };
  }

  function calendar(options = {}) {
    const mode = VALID_MODES.has(options.mode) ? options.mode : 'life';
    const includeHistory = options.includeHistory === true;
    const includeGroup = options.includeGroup === true;
    const layer = ensureSnapshot(mode === 'all' || includeGroup);
    return buildCalendarSummary(layer.desc, { mode, includeHistory, includeGroup });
  }

  function lookupEvent(eventId) {
    const lifeLayer = ensureSnapshot(false);
    const hit = lifeLayer.getById().get(eventId);
    if (hit) return { ev: hit, layer: lifeLayer };
    if (isRawEventId(eventId)) {
      const fullLayer = ensureSnapshot(true);
      const rawHit = fullLayer.getById().get(eventId);
      if (rawHit) return { ev: rawHit, layer: fullLayer };
    }
    return { ev: null, layer: lifeLayer };
  }

  function readRelated(idOrDay, { limit = 12 } = {}) {
    const max = Number.isSafeInteger(limit) && limit > 0 ? Math.min(40, limit) : 12;
    const { ev: target, layer } = lookupEvent(idOrDay);

    if (!target) {
      const dayItems = layer.getDaySlice(idOrDay)
        .filter((ev) => ev.scope !== 'group' && ev.importance !== 'raw')
        .slice(0, max);
      return { anchor: null, dayKey: idOrDay, sameDay: dayItems, linked: [] };
    }

    const sameDay = target.dayKey !== 'unknown'
      ? layer.getDaySlice(target.dayKey)
        .filter((ev) => ev.id !== target.id && ev.scope !== 'group' && ev.importance !== 'raw')
        .slice(0, max)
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

    const byId = layer.getById();
    const linked = [];
    for (const lid of linkedIds) {
      const found = byId.get(lid);
      if (found) linked.push(found);
      if (linked.length >= max) break;
    }

    return { anchor: target, dayKey: target.dayKey, sameDay, linked };
  }

  function readEventDetail(eventId, { letterAccess = null, recallPaused = false } = {}) {
    const { ev } = lookupEvent(eventId);
    if (!ev) return null;

    const result = {
      event: ev,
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
        if (entry) result.body = entry.body || entry.title;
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
      const row = store.db.prepare(`
        SELECT r.seq, r.session, r.kind, r.happened, r.entry
        ${dialogueVisibleSQL} AND r.id = ?
      `).get(owner, src.id);
      if (row) {
        try {
          const parsed = JSON.parse(row.entry);
          result.body = parsed.text ?? ev.title;
        } catch {
          result.body = ev.title;
        }
        const around = store.db.prepare(`
          SELECT r.id, r.kind, r.happened, r.entry
          ${dialogueVisibleSQL}
            AND r.session = ? AND r.eligible = 1 AND r.kind IN ('user', 'assistant')
            AND r.seq BETWEEN ? AND ?
          ORDER BY r.seq ASC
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
          result.body = readFileSync(full, 'utf8').slice(0, MAX_READ_CHARS);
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
    const { ev } = lookupEvent(input.eventId);
    if (!ev) {
      throw Object.assign(Error('找不到这条时间线事件，可能已被撤回或变更。'), { statusCode: 404 });
    }
    const saved = store.setMark(input);
    snapshot = null;
    const { ev: updated } = lookupEvent(input.eventId);
    return { mark: saved, event: updated ?? null };
  }

  function add(input) {
    const saved = store.recordEvent(input);
    snapshot = null;
    onChanged?.();
    const { ev: created } = lookupEvent(saved.eventId);
    return { ...saved, event: created ?? null };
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
    const { ev: updated } = lookupEvent(newEventId);
    return {
      previousEventId: eventId,
      eventId: newEventId,
      event: updated ?? null,
    };
  }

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
