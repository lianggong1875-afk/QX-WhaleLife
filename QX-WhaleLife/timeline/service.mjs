/** 人生时间线核心查询与写入服务：基于分层按需投影、二分定位与惰性索引的统一视图，支持多视图分页、日期定位、原文展开、关联追溯、置顶补记与自传切片预留。 */
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { folded } from '../migration/format.mjs';
import {
  deduplicateAndApplyMarks,
  projectLifeTimeline,
  projectRawTimeline,
  TIMELINE_CATEGORIES,
} from './projection.mjs';
import { readTimelineEventDetail, sqliteDataStamp } from './reader.mjs';
import { resolveQQMarks } from './project-world.mjs';
import { openTimelineStore } from './store.mjs';
import {
  compareTimelineEvents,
  formatDayHeading,
  yearMonthOf,
} from './time.mjs';

const VALID_MODES = new Set(['life', 'important', 'all']);
const MAX_LIMIT = 100;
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

function parseQueryOptions(options = {}) {
  const mode = VALID_MODES.has(options.mode) ? options.mode : 'life';
  const includeGroup = options.includeGroup === true;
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
  return { mode, includeGroup, sort, offset, limit, filterOpts };
}

function paginateLayerEvents(layer, { mode, sort, offset, limit, filterOpts }) {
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

function collectRelatedEvents(layer, memory, target, idOrDay, max) {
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

function applyMemoryRevision(memory, { eventId, text, reason, expectedVersion, actor = 'owner', sourceId }) {
  if (typeof eventId !== 'string' || !eventId.startsWith('mem:')) {
    throw Object.assign(Error('目前只支持修订记忆账本中的认识或补记事件。'), { statusCode: 400 });
  }
  const memId = eventId.slice(4);
  const hist = memory.history(memId);
  if (!hist?.record) {
    throw Object.assign(Error('找不到要修订的记录。'), { statusCode: 404 });
  }
  if (actor === 'persona' && hist.record.evidence !== 'persona-timeline') {
    throw Error('这条不是千星的自记。千夏的修订请用 qx_organize_memory 按原话整理。');
  }
  const version = expectedVersion ?? hist.record.version;
  const next = memory.correct(memId, {
    sourceId,
    text,
    reason: reason || '修正之前的认识',
    expectedVersion: version,
  }, actor);
  return `mem:${next.id}`;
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
 *   warn?: (message: string) => void,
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
  warn = console.warn,
  readOnly = false,
}) {
  const store = openTimelineStore({ memory, owner, now, readOnly });
  const resolvedQqDb = qqDbPath ?? (dataRoot ? join(dataRoot, 'qx-qq-receipts.sqlite') : null);
  let aliases = new Map();
  try {
    aliases = resolveQQMarks(resolvedQqDb, store.listMarks(), warn);
    store.alignQQMarks(aliases);
  } catch {
    warn('旧 QQ 时间线标记暂时无法匹配，保留原数据。');
  }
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
      sqliteDataStamp(assets?.db),
      worldKey,
      fileStamp(resolvedQqDb),
      fileStamp(skillsDir),
    ].join('|');
  }

  function ensureSnapshot(needRaw = false) {
    const stamp = computeStamp();
    const nowMs = now();
    if (!snapshot || snapshot.stamp !== stamp || nowMs < snapshot.builtAt || nowMs >= snapshot.nextExpiry) {
      const marks = store.listMarks();
      if (readOnly) for (const [oldId, id] of aliases) marks.set(id, marks.get(oldId));
      let hasPinnedRaw = false;
      for (const [id, m] of marks) {
        if (m.pinned && isRawEventId(id)) {
          hasPinnedRaw = true;
          break;
        }
      }
      const { events, nextExpiry } = projectLifeTimeline({
        memoryDb: store.db,
        owner,
        assets,
        world,
        dataRoot,
        marks,
        textMetaCache,
        nowMs,
      });
      snapshot = {
        builtAt: nowMs, nextExpiry,
        stamp,
        marks,
        hasPinnedRaw,
        life: buildIndexedLayer(events),
        full: null,
      };
    }

    if (needRaw || snapshot.hasPinnedRaw) {
      if (!snapshot.full) {
        const rawEvents = projectRawTimeline({
          memoryDb: store.db,
          owner,
          world,
          qqDbPath: resolvedQqDb, warn,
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
    const parsed = parseQueryOptions(options);
    const layer = ensureSnapshot(parsed.mode === 'all' || parsed.includeGroup);
    return paginateLayerEvents(layer, parsed);
  }

  function calendar(options = {}) {
    const mode = VALID_MODES.has(options.mode) ? options.mode : 'life';
    const includeHistory = options.includeHistory === true;
    const includeGroup = options.includeGroup === true;
    const layer = ensureSnapshot(mode === 'all' || includeGroup);
    return buildCalendarSummary(layer.desc, { mode, includeHistory, includeGroup });
  }

  function lookupEvent(eventId) {
    eventId = aliases.get(eventId) ?? eventId;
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
    return collectRelatedEvents(layer, memory, target, idOrDay, max);
  }

  function readEventDetail(eventId, { letterAccess = null, recallPaused = false } = {}) {
    const { ev } = lookupEvent(eventId);
    if (!ev) return null;
    return readTimelineEventDetail(
      ev,
      {
        memory,
        storeDb: store.db,
        owner,
        assets,
        world,
        resolvedQqDb,
        skillsDir,
        related: readRelated(eventId, { limit: 8 }),
      },
      { letterAccess, recallPaused },
    );
  }

  function mark(input) {
    const { ev } = lookupEvent(input.eventId);
    if (!ev) {
      throw Object.assign(Error('找不到这条时间线事件，可能已被撤回或变更。'), { statusCode: 404 });
    }
    const saved = store.setMark({ ...input, eventId: ev.id });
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

  function revise(input) {
    const newEventId = applyMemoryRevision(memory, input);
    snapshot = null;
    onChanged?.();
    const { ev: updated } = lookupEvent(newEventId);
    return {
      previousEventId: input.eventId,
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
