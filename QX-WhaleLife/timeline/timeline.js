/** 千星人生时间线前端交互脚本：负责多视图分页、年月/日期定位、筛选搜索、懒加载作品缩略图与状态恢复。 */
import { createTimelineModals } from './timeline-modal.js';

const STORAGE_KEY = 'qx-life-timeline-state';
const PAGE_SIZE = 40;
const MAX_REP_ARTWORKS = 3;

const CATEGORIES = [
  ['', '全部经历'],
  ['milestone', '里程碑'],
  ['origin', '来路'],
  ['relationship', '关系'],
  ['diary', '日记'],
  ['creation', '创作'],
  ['letter', '信件'],
  ['commitment', '约定'],
  ['growth', '成长'],
  ['daily', '日常'],
  ['memory', '记忆'],
  ['thought', '念头'],
  ['environment', '模型与环境'],
];

const CATEGORY_MAP = Object.fromEntries(CATEGORIES);
const WORLD_LABELS = { real: '', virtual: '虚拟与小屋', dream: '梦境', creative: '创作设想' };
const SUBJECT_LABELS = { owner: '千夏', persona: '千星', joint: '两人共同', 'third-party': '他人' };
const STATUS_LABELS = {
  cancelled: '已取消',
  superseded: '历史版本',
  expired: '已过期',
  candidate: '待确认',
  completed: '已完成',
  deferred: '暂缓',
  abandoned: '已放下',
  draft: '草稿',
};
const IMPORTANCE_LABELS = {
  milestone: '里程碑',
  important: '重要经历',
  normal: '普通经历',
  raw: '原始记录',
};

const $ = (id) => document.getElementById(id);

function el(tag, text = '', className = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

const state = {
  session: null,
  mode: 'life',
  sort: 'desc',
  category: '',
  query: '',
  date: '',
  yearMonth: '',
  onlyUnknown: false,
  onlyPinned: false,
  includeHistory: false,
  offset: 0,
  total: 0,
  hasMore: false,
  items: [],
  calendar: null,
  collapsedDays: new Set(),
  pendingScrollY: null,
};

let loadSeq = 0;
const thumbObservers = [];
let thumbController = null;
const blobUrls = [];
const thumbCache = new Map();

function saveUiState() {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
      mode: state.mode,
      sort: state.sort,
      category: state.category,
      query: state.query,
      date: state.date,
      yearMonth: state.yearMonth,
      onlyUnknown: state.onlyUnknown,
      onlyPinned: state.onlyPinned,
      includeHistory: state.includeHistory,
      scrollY: window.scrollY,
      collapsedDays: [...state.collapsedDays].slice(0, 64),
    }));
  } catch {
    // Ignore storage quota / privacy mode restrictions
  }
}

function restoreUiState() {
  const params = new URLSearchParams(location.search);
  const hasUrlParams = params.has('date') || params.has('q') || params.has('mode') || params.has('category');
  if (hasUrlParams) {
    if (params.get('date')) state.date = params.get('date');
    if (params.get('q')) state.query = params.get('q');
    if (['life', 'important', 'all'].includes(params.get('mode'))) state.mode = params.get('mode');
    if (params.get('category') && Object.hasOwn(CATEGORY_MAP, params.get('category'))) {
      state.category = params.get('category');
    }
    return;
  }
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') return;
    if (['life', 'important', 'all'].includes(saved.mode)) state.mode = saved.mode;
    if (['desc', 'asc'].includes(saved.sort)) state.sort = saved.sort;
    if (typeof saved.category === 'string' && Object.hasOwn(CATEGORY_MAP, saved.category)) {
      state.category = saved.category;
    }
    if (typeof saved.query === 'string') state.query = saved.query;
    if (typeof saved.date === 'string') state.date = saved.date;
    if (typeof saved.yearMonth === 'string') state.yearMonth = saved.yearMonth;
    state.onlyUnknown = saved.onlyUnknown === true;
    state.onlyPinned = saved.onlyPinned === true;
    state.includeHistory = saved.includeHistory === true;
    if (Array.isArray(saved.collapsedDays)) {
      state.collapsedDays = new Set(saved.collapsedDays.filter((d) => typeof d === 'string'));
    }
    if (typeof saved.scrollY === 'number' && saved.scrollY > 0) {
      state.pendingScrollY = saved.scrollY;
    }
  } catch {
    // Ignore corrupt stored state
  }
}

function setStatus(message, isError = false) {
  const statusEl = $('tl-status');
  statusEl.textContent = message;
  if (isError) statusEl.dataset.kind = 'error';
  else delete statusEl.dataset.kind;
}

async function api(action, payload = {}) {
  const body = { action, ...payload };
  if (state.session) body.session = state.session;
  const res = await fetch('../timeline', {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    throw Error(data?.error || '暂时无法读取时间线，请刷新重试。');
  }
  if (data.session) state.session = data.session;
  return data;
}

function releaseThumbnails() {
  thumbController?.abort();
  thumbController = new AbortController();
  while (thumbObservers.length) thumbObservers.pop().disconnect();
  while (blobUrls.length) URL.revokeObjectURL(blobUrls.pop());
}

async function fetchArtworkThumb(media, signal) {
  if (thumbCache.has(media.id)) return thumbCache.get(media.id);
  const res = await fetch('../gallery', {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'media', session: state.session, id: media.id, ref: media.ref }),
  });
  if (!res.ok) throw Error('缩略图读取失败');
  const blob = await res.blob();
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, 240 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const thumbBlob = await new Promise((resolve, reject) => canvas.toBlob(
      (b) => (b ? resolve(b) : reject(Error('缩略图编码失败'))),
      'image/webp',
      0.82,
    ));
    if (thumbCache.size > 48) thumbCache.delete(thumbCache.keys().next().value);
    thumbCache.set(media.id, thumbBlob);
    return thumbBlob;
  } finally {
    bitmap.close();
  }
}

function observeThumbnails(targets) {
  if (!targets.length || !state.session) return;
  const { signal } = thumbController;
  const pending = new Map(targets);
  let active = 0;
  const queue = [];

  async function pump() {
    while (active < 2 && queue.length && !signal.aborted) {
      const box = queue.shift();
      const media = pending.get(box);
      if (!media) continue;
      pending.delete(box);
      active++;
      fetchArtworkThumb(media, signal)
        .then((blob) => {
          if (signal.aborted || !box.isConnected) return;
          const img = document.createElement('img');
          const url = URL.createObjectURL(blob);
          blobUrls.push(url);
          img.src = url;
          img.alt = '';
          img.loading = 'lazy';
          img.decoding = 'async';
          box.replaceChildren(img);
        })
        .catch(() => {
          if (!signal.aborted && box.isConnected) box.textContent = '画作';
        })
        .finally(() => {
          active--;
          void pump();
        });
    }
  }

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting && pending.has(entry.target)) {
        observer.unobserve(entry.target);
        queue.push(entry.target);
      }
    }
    void pump();
  }, { rootMargin: '120px' });

  thumbObservers.push(observer);
  for (const [box] of targets) observer.observe(box);
}

function renderCategories() {
  const wrap = $('tl-categories');
  wrap.replaceChildren();
  const counts = state.calendar?.categoryCounts ?? {};
  for (const [key, label] of CATEGORIES) {
    if (key && !counts[key] && state.category !== key) continue;
    const btn = el('button', key && counts[key] ? `${label} · ${counts[key]}` : label, 'tl-chip');
    btn.type = 'button';
    btn.dataset.category = key;
    btn.setAttribute('aria-pressed', String(state.category === key));
    btn.onclick = () => {
      state.category = key;
      state.offset = 0;
      void reloadStream();
    };
    wrap.append(btn);
  }
}

function renderCalendar() {
  const nav = $('tl-calendar');
  nav.replaceChildren();
  const cal = state.calendar;
  if (!cal) return;

  const spanEl = $('tl-span');
  if (cal.earliestDay && cal.latestDay) {
    spanEl.textContent = `${cal.earliestDay} 至 ${cal.latestDay} · 共 ${cal.total} 段记录`;
  } else if (cal.total > 0) {
    spanEl.textContent = `共 ${cal.total} 段记录（含待确定时间）`;
  } else {
    spanEl.textContent = '从第一份记录到今天';
  }

  const hasSubFilter = Boolean(state.date || state.yearMonth || state.onlyUnknown || state.category || state.query || state.onlyPinned);
  $('tl-reset-filters').hidden = !hasSubFilter;

  if (!cal.years.length && !cal.unknownCount) {
    nav.append(el('p', '暂无日期记录', 'tl-subtitle'));
    return;
  }

  for (const yearItem of cal.years) {
    const block = el('div', '', 'tl-year-block');
    block.append(el('div', `${yearItem.year}年`, 'tl-year-title'));
    const list = el('ul', '', 'tl-month-list');
    for (const m of yearItem.months) {
      const li = el('li');
      const btn = el('button', '', 'tl-month-btn');
      btn.type = 'button';
      btn.dataset.ym = m.ym;
      if (state.yearMonth === m.ym && !state.date && !state.onlyUnknown) {
        btn.setAttribute('aria-current', 'true');
      }
      btn.append(el('span', `${m.month}月`), el('span', String(m.count), 'tl-month-count'));
      btn.onclick = () => {
        state.date = '';
        state.onlyUnknown = false;
        state.yearMonth = state.yearMonth === m.ym ? '' : m.ym;
        $('tl-date-input').value = '';
        state.offset = 0;
        void reloadStream();
      };
      li.append(btn);
      list.append(li);
    }
    block.append(list);
    nav.append(block);
  }

  if (cal.unknownCount > 0) {
    const wrap = el('div', '', 'tl-rail-unknown');
    const btn = el('button', '', 'tl-month-btn');
    btn.type = 'button';
    if (state.onlyUnknown) btn.setAttribute('aria-current', 'true');
    btn.append(el('span', '时间待确定'), el('span', String(cal.unknownCount), 'tl-month-count'));
    btn.onclick = () => {
      state.onlyUnknown = !state.onlyUnknown;
      state.date = '';
      state.yearMonth = '';
      $('tl-date-input').value = '';
      state.offset = 0;
      void reloadStream();
    };
    wrap.append(btn);
    nav.append(wrap);
  }
}

function renderActiveFilterBanner() {
  const banner = $('tl-active-filter');
  const parts = [];
  if (state.date) parts.push(`日期：${state.date}`);
  if (state.yearMonth) parts.push(`月份：${state.yearMonth}`);
  if (state.onlyUnknown) parts.push('仅看时间待确定');
  if (state.category) parts.push(`分类：${CATEGORY_MAP[state.category] ?? state.category}`);
  if (state.query) parts.push(`搜索：「${state.query}」`);
  if (state.onlyPinned) parts.push('仅看收藏');
  if (state.includeHistory) parts.push('含历史版本');

  if (!parts.length) {
    banner.hidden = true;
    banner.replaceChildren();
    return;
  }
  banner.hidden = false;
  banner.replaceChildren(
    el('span', `${parts.join(' · ')}（共 ${state.total} 条）`),
    Object.assign(el('button', '清除筛选', 'tl-text-btn'), {
      type: 'button',
      onclick: () => resetAllFilters(),
    }),
  );
}

function sourceShortcut(ev) {
  if (ev.source?.kind === 'gallery' && ev.source.id && ev.source.ref) {
    return { label: '查看画作 ↗', href: `../assets.html#art=${ev.source.id}.${ev.source.ref}` };
  }
  if (ev.category === 'letter') {
    return { label: '私人信匣 ↗', href: '../assets.html#letters' };
  }
  if (ev.source?.kind === 'private-diary' || ev.source?.kind === 'world-diary') {
    return { label: '打开日记页 ↗', href: `../life.html#journal-day=${encodeURIComponent(ev.dayKey)}` };
  }
  if (ev.source?.kind === 'cottage') {
    return { label: '去小屋 ↗', href: '../assets.html#room' };
  }
  if (ev.source?.kind === 'memory') {
    return { label: '记忆星图 ↗', href: `../starmap/starmap.html#focus=${encodeURIComponent(ev.source.id)}` };
  }
  return null;
}

function buildEventItem(ev, thumbTargets) {
  const li = el('li', '', 'tl-event');
  li.dataset.id = ev.id;
  li.dataset.importance = ev.importance;
  li.dataset.category = ev.category;
  li.dataset.world = ev.world;
  li.dataset.status = ev.status;
  if (ev.importance === 'milestone' || ev.pinned) li.dataset.milestone = 'true';

  const top = el('div', '', 'tl-event-top');
  top.append(el('span', ev.timeLabel, 'tl-event-time'));

  const titleBtn = el('button', (ev.category === 'letter' ? '✉ ' : '') + ev.title, 'tl-event-title');
  titleBtn.type = 'button';
  titleBtn.onclick = () => void openDetail(ev.id);
  top.append(titleBtn);

  const meta = el('div', '', 'tl-event-meta');
  if (ev.originEra === 'dsh') meta.append(el('span', '旧家时期', 'tl-pill tl-pill-warm'));
  if (WORLD_LABELS[ev.world]) meta.append(el('span', WORLD_LABELS[ev.world], 'tl-pill tl-pill-dream'));
  if (STATUS_LABELS[ev.status]) meta.append(el('span', STATUS_LABELS[ev.status], 'tl-pill'));
  if (ev.certainty === 'uncertain') meta.append(el('span', '待确认', 'tl-pill'));
  if (ev.hasHistory) meta.append(el('span', '有修订历史', 'tl-pill'));
  if (meta.childElementCount) top.append(meta);
  li.append(top);

  if (ev.summary) li.append(el('p', ev.summary, 'tl-event-summary'));
  if (ev.note) li.append(el('p', `感想：${ev.note}`, 'tl-event-note'));

  if (ev.media?.kind === 'image') {
    const wrap = el('div', '', 'tl-thumb-wrap');
    const box = el('div', '载入中…', 'tl-thumb');
    thumbTargets.push([box, ev.media]);
    wrap.append(box);
    if (ev.importedAt && ev.originEra === 'dsh') {
      wrap.append(el('span', `旧家作品 · 导入于 ${ev.importedAt.slice(0, 10)}`, 'tl-subtitle'));
    }
    li.append(wrap);
  }

  const actions = el('div', '', 'tl-event-actions');
  const openBtn = el('button', ev.category === 'letter' ? '阅读信件' : '展开详情');
  openBtn.type = 'button';
  openBtn.onclick = () => void openDetail(ev.id);
  actions.append(openBtn);

  const pinBtn = el('button', ev.pinned ? '★ 已收藏' : '☆ 收藏');
  pinBtn.type = 'button';
  pinBtn.onclick = async () => {
    pinBtn.disabled = true;
    try {
      await api('mark', { eventId: ev.id, pinned: !ev.pinned });
      ev.pinned = !ev.pinned;
      await refreshAll(true);
    } catch (err) {
      setStatus(err.message, true);
    } finally {
      pinBtn.disabled = false;
    }
  };
  actions.append(pinBtn);

  const shortcut = sourceShortcut(ev);
  if (shortcut) {
    const link = el('a', shortcut.label);
    link.href = shortcut.href;
    link.onclick = () => saveUiState();
    actions.append(link);
  }

  li.append(actions);
  return li;
}

function artworkRank(ev) {
  let score = 0;
  if (ev.pinned) score += 4;
  if (ev.importance === 'milestone') score += 3;
  else if (ev.importance === 'important') score += 2;
  return score;
}

function buildArtTile(ev, thumbTargets) {
  const tile = el('button', '', 'tl-art-tile');
  tile.type = 'button';
  tile.dataset.eventId = ev.id;
  const thumb = el('span', '', 'tl-thumb tl-art-tile-thumb');
  thumb.append(el('span', '加载中…', 'tl-thumb-placeholder'));
  thumbTargets.push([thumb, ev.media]);
  const cap = el('span', ev.title.replace(/^画作：/u, ''), 'tl-art-tile-cap');
  tile.append(thumb, cap);
  if (ev.pinned || ev.importance === 'important' || ev.importance === 'milestone') {
    tile.dataset.featured = 'true';
  }
  tile.onclick = () => void openDetail(ev.id);
  return tile;
}

function buildArtworkCluster(artworks, thumbTargets) {
  const ranked = artworks
    .map((ev, idx) => ({ ev, idx, rank: artworkRank(ev) }))
    .sort((a, b) => b.rank - a.rank || a.idx - b.idx);
  const reps = ranked.slice(0, MAX_REP_ARTWORKS).map((x) => x.ev);
  const repIds = new Set(reps.map((x) => x.id));
  const rest = artworks.filter((ev) => !repIds.has(ev.id));

  const li = el('li', '', 'tl-event tl-art-cluster');
  li.dataset.category = 'creation';
  li.dataset.world = 'creative';
  if (reps.some((ev) => ev.pinned || ev.importance === 'important' || ev.importance === 'milestone')) {
    li.dataset.importance = 'important';
  }

  const top = el('div', '', 'tl-event-top');
  top.append(
    el('span', '画作合集', 'tl-event-time'),
    el('span', `当日共 ${artworks.length} 幅画作（展示 ${reps.length} 幅代表作）`, 'tl-art-cluster-title'),
  );
  li.append(top);

  const strip = el('div', '', 'tl-art-strip');
  for (const ev of reps) strip.append(buildArtTile(ev, thumbTargets));
  li.append(strip);

  const extraStrip = el('div', '', 'tl-art-strip tl-art-strip-extra');
  extraStrip.hidden = true;
  let extraRendered = false;
  li.append(extraStrip);

  const actions = el('div', '', 'tl-event-actions');
  const toggleBtn = el('button', `展开其余 ${rest.length} 幅 ▾`, 'tl-link-btn');
  toggleBtn.type = 'button';
  toggleBtn.onclick = () => {
    const opening = extraStrip.hidden;
    if (opening && !extraRendered) {
      extraRendered = true;
      const moreTargets = [];
      for (const ev of rest) extraStrip.append(buildArtTile(ev, moreTargets));
      observeThumbnails(moreTargets);
    }
    extraStrip.hidden = !opening;
    toggleBtn.textContent = opening ? '收起其余画作 ▴' : `展开其余 ${rest.length} 幅 ▾`;
  };
  const galleryLink = el('a', '去相册看全部 ↗', 'tl-link-btn');
  galleryLink.href = '../assets.html#gallery';
  galleryLink.onclick = () => saveUiState();
  actions.append(toggleBtn, galleryLink);
  li.append(actions);
  return li;
}

function renderStream() {
  releaseThumbnails();
  const container = $('tl-stream');
  container.replaceChildren();
  renderActiveFilterBanner();

  if (!state.items.length) {
    const emptyBox = el('div', '', 'tl-empty');
    emptyBox.append(
      el('p', state.query || state.date || state.category
        ? '当前条件下没有找到相关经历，可以放宽筛选或切到「完整记录」看看。'
        : '这里还没有可展示的时间线记录。你可以先补记一件值得记住的事，或完成记忆与资料导入。'),
    );
    container.append(emptyBox);
    $('tl-load-more').hidden = true;
    return;
  }

  const grouped = [];
  const byDay = new Map();
  for (const ev of state.items) {
    let g = byDay.get(ev.dayKey);
    if (!g) {
      g = { dayKey: ev.dayKey, heading: ev.dayKey === 'unknown' ? '时间待确定' : formatDayTitle(ev.dayKey), items: [] };
      byDay.set(ev.dayKey, g);
      grouped.push(g);
    }
    g.items.push(ev);
  }

  const allowCluster = !state.query && state.category !== 'creation' && !state.onlyPinned;
  const thumbTargets = [];
  for (const group of grouped) {
    const section = el('section', '', 'tl-day-group');
    section.dataset.day = group.dayKey;

    const collapsed = state.collapsedDays.has(group.dayKey);
    const head = el('div', '', 'tl-day-head');
    const toggle = el('button', '', 'tl-day-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.append(
      el('span', group.heading, 'tl-day-heading'),
      el('span', `${group.items.length} 条`, 'tl-day-count'),
    );
    head.append(toggle);

    const list = el('ol', '', 'tl-day-events');
    list.hidden = collapsed;
    const artworks = allowCluster ? group.items.filter((ev) => ev.media?.kind === 'image') : [];
    const shouldCluster = artworks.length > MAX_REP_ARTWORKS;
    let clusterInserted = false;
    for (const ev of group.items) {
      if (shouldCluster && ev.media?.kind === 'image') {
        if (!clusterInserted) {
          clusterInserted = true;
          list.append(buildArtworkCluster(artworks, thumbTargets));
        }
        continue;
      }
      list.append(buildEventItem(ev, thumbTargets));
    }

    toggle.onclick = () => {
      const nextCollapsed = !list.hidden;
      list.hidden = nextCollapsed;
      toggle.setAttribute('aria-expanded', String(!nextCollapsed));
      if (nextCollapsed) state.collapsedDays.add(group.dayKey);
      else state.collapsedDays.delete(group.dayKey);
      saveUiState();
    };

    section.append(head, list);
    container.append(section);
  }

  $('tl-load-more').hidden = !state.hasMore;
  observeThumbnails(thumbTargets);

  if (state.pendingScrollY !== null) {
    const y = state.pendingScrollY;
    state.pendingScrollY = null;
    requestAnimationFrame(() => window.scrollTo({ top: y, behavior: 'instant' }));
  }
}

function formatDayTitle(dayKey) {
  if (/^\d{4}-\d{2}$/u.test(dayKey)) {
    const [y, m] = dayKey.split('-');
    return `${y}年${Number(m)}月（约）`;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(dayKey)) return dayKey;
  const ms = Date.parse(`${dayKey}T00:00:00+08:00`);
  const [y, m, d] = dayKey.split('-');
  const wk = Number.isFinite(ms)
    ? new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', weekday: 'long' }).format(ms)
    : '';
  return `${y}年${Number(m)}月${Number(d)}日${wk ? ' · ' + wk : ''}`;
}

function syncControlsFromState() {
  for (const btn of document.querySelectorAll('[data-mode]')) {
    btn.setAttribute('aria-selected', String(btn.dataset.mode === state.mode));
  }
  $('tl-query').value = state.query;
  $('tl-clear-search').hidden = !state.query;
  $('tl-date-input').value = state.date;
  $('tl-sort-toggle').textContent = state.sort === 'asc' ? '最早在前' : '最新在前';
  $('tl-sort-toggle').setAttribute('aria-pressed', String(state.sort === 'asc'));
  $('tl-history-toggle').checked = state.includeHistory;
  $('tl-pinned-toggle').checked = state.onlyPinned;
}

function currentQueryPayload(offset = 0) {
  return {
    mode: state.mode,
    sort: state.sort,
    category: state.category || undefined,
    query: state.query || undefined,
    date: state.date || undefined,
    yearMonth: state.yearMonth || undefined,
    onlyUnknown: state.onlyUnknown || undefined,
    onlyPinned: state.onlyPinned || undefined,
    includeHistory: state.includeHistory || undefined,
    offset,
    limit: PAGE_SIZE,
  };
}

async function reloadStream(append = false) {
  const token = ++loadSeq;
  syncControlsFromState();
  setStatus(append ? '正在加载更多记录…' : '正在整理时间线…');
  try {
    const res = await api(state.query ? 'search' : 'list', currentQueryPayload(append ? state.offset : 0));
    if (token !== loadSeq) return;
    state.total = res.total;
    state.hasMore = res.hasMore;
    state.offset = res.nextOffset ?? (append ? state.items.length + res.items.length : res.items.length);
    state.items = append ? [...state.items, ...res.items] : res.items;
    renderStream();
    renderCalendar();
    renderCategories();
    setStatus('');
    saveUiState();
  } catch (err) {
    if (token === loadSeq) setStatus(err.message, true);
  }
}

async function refreshAll(keepScroll = false) {
  const prevScroll = keepScroll ? window.scrollY : null;
  const token = ++loadSeq;
  syncControlsFromState();
  setStatus('正在同步千星的时间线…');
  try {
    const [calRes, listRes] = await Promise.all([
      api('calendar', { mode: state.mode, includeHistory: state.includeHistory }),
      api(state.query ? 'search' : 'list', currentQueryPayload(0)),
    ]);
    if (token !== loadSeq) return;
    state.calendar = calRes.calendar;
    state.total = listRes.total;
    state.hasMore = listRes.hasMore;
    state.offset = listRes.nextOffset ?? listRes.items.length;
    state.items = listRes.items;
    if (prevScroll !== null) state.pendingScrollY = prevScroll;
    renderCalendar();
    renderCategories();
    renderStream();
    setStatus('');
    saveUiState();
  } catch (err) {
    if (token === loadSeq) setStatus(err.message, true);
  }
}

function resetAllFilters() {
  state.category = '';
  state.query = '';
  state.date = '';
  state.yearMonth = '';
  state.onlyUnknown = false;
  state.onlyPinned = false;
  state.offset = 0;
  void reloadStream();
}

const { openDetail, bindAddDialog } = createTimelineModals({
  $,
  el,
  api,
  refreshAll,
  saveUiState,
  setStatus,
  labels: { CATEGORY_MAP, IMPORTANCE_LABELS, SUBJECT_LABELS, WORLD_LABELS },
});

/* ===== 事件绑定 ===== */

for (const tab of document.querySelectorAll('[data-mode]')) {
  tab.onclick = () => {
    if (state.mode === tab.dataset.mode) return;
    state.mode = tab.dataset.mode;
    state.offset = 0;
    void refreshAll();
  };
}

$('tl-search-form').onsubmit = (e) => {
  e.preventDefault();
  state.query = $('tl-query').value.trim();
  state.offset = 0;
  void reloadStream();
};

$('tl-clear-search').onclick = () => {
  state.query = '';
  state.offset = 0;
  void reloadStream();
};

$('tl-date-input').onchange = () => {
  state.date = $('tl-date-input').value;
  state.yearMonth = '';
  state.onlyUnknown = false;
  state.offset = 0;
  void reloadStream();
};

$('tl-jump-today').onclick = () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(Date.now());
  state.date = '';
  state.yearMonth = '';
  state.onlyUnknown = false;
  state.sort = 'desc';
  $('tl-date-input').value = '';
  state.offset = 0;
  setStatus(`已回到最新时间线（今天：${today}）。`);
  void reloadStream();
};

$('tl-jump-earliest').onclick = () => {
  state.date = '';
  state.yearMonth = '';
  state.onlyUnknown = false;
  state.sort = 'asc';
  $('tl-date-input').value = '';
  state.offset = 0;
  void reloadStream();
};

$('tl-sort-toggle').onclick = () => {
  state.sort = state.sort === 'desc' ? 'asc' : 'desc';
  state.offset = 0;
  void reloadStream();
};

$('tl-history-toggle').onchange = () => {
  state.includeHistory = $('tl-history-toggle').checked;
  state.offset = 0;
  void refreshAll();
};

$('tl-pinned-toggle').onchange = () => {
  state.onlyPinned = $('tl-pinned-toggle').checked;
  state.offset = 0;
  void reloadStream();
};

$('tl-reset-filters').onclick = () => resetAllFilters();
$('tl-load-more').onclick = () => void reloadStream(true);
bindAddDialog();

window.addEventListener('pagehide', () => {
  saveUiState();
  releaseThumbnails();
});

restoreUiState();
void refreshAll();
