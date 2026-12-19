/** 千星本机生活面板：渲染作息/约定/记忆/作品等视图，并把桌面操作转发到 ./world 等本机接口。 */

import { mountNovelPanel } from './novel-ui.js';
import { createPrivatePanel } from './private-ui.js';
import { createCapabilityPanel } from './registry-ui.js';
import { thoughtPane } from './thought-ui.js';

function cstMinute(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(value)) return null;
  const at = Date.parse(value + ':00+08:00');
  if (!Number.isFinite(at)) return null;
  const local = new Date(at + 8 * 3600000).toISOString().slice(0, 16);
  return local === value ? at : null;
}

const $ = (id) => document.getElementById(id);

const stateNames = {
  scheduled: '尚未到时间',
  due: '已到时间',
  missed: '已错过',
  completed: '已确认完成',
  cancelled: '已取消',
};

const reviewOutcomes = {
  'local-action-completed': '已自动整理活动回顾',
  'local-action-missed': '已错过，未整理回顾',
  'local-action-already-reviewed': '今天已有活动回顾，未重复整理',
  'local-action-no-evidence': '没有可回顾的活动，未整理',
  'local-action-review-withdrawn': '今天的活动回顾已撤回，未重新整理',
};

const eventNames = {
  'owner-scheduled': '记下约定',
  'owner-rescheduled': '修改约定',
  'owner-cancelled': '取消约定',
  'owner-completed': '你确认完成',
  'became-due': '约定到期',
  'became-missed': '错过约定',
  'local-review': '完成本地回顾',
  'diary-withdrawn': '撤回一则日记',
  ...reviewOutcomes,
};

let worldRequest = 0;
let writing = false;
let policyRev = null;
let editing = null;
let view = 'today';

const thoughts = thoughtPane($('view-thoughts'));
const policyForm = $('policy-form');
policyForm.inert = true;

function label(tag, text, style) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (style) node.className = style;
  return node;
}

function control(text, run) {
  const node = label('button', text, 'text-button');
  node.type = 'button';
  node.onclick = run;
  return node;
}

function empty(el, msg) {
  el.replaceChildren(label('li', msg, 'empty'));
}

function time(at, zone = 'Asia/Shanghai', full = false) {
  if (!Number.isFinite(at)) return '暂无时间';
  const monthDay = full ? { month: 'long', day: 'numeric' } : {};
  const options = { timeZone: zone, ...monthDay, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  return new Intl.DateTimeFormat('zh-CN', options).format(at);
}

function localInput(at) {
  return new Date(at + 8 * 3600000).toISOString().slice(0, 16);
}

async function api(route, data, signal) {
  const response = await fetch('./' + route, {
    method: 'POST',
    signal,
    redirect: 'error',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const payload = await response.json().catch(() => null);
  signal?.throwIfAborted();
  if (!response.ok || !payload) {
    const noPrivateEnv = route === 'private' && response.status === 404;
    const msg = noPrivateEnv
      ? '当前窗口没有开启正式私人环境。试迁目录不会自动转为正式数据。'
      : payload?.error ?? '连接断开。请刷新，或检查千星是否仍在运行。';
    throw Object.assign(Error(msg), { status: response.status });
  }
  return payload;
}

function agendaStatus(item) {
  if (reviewOutcomes[item.actionOutcome]) return reviewOutcomes[item.actionOutcome];
  if (item.nextAction) {
    if (item.state === 'missed') return '已错过，未整理回顾';
    return item.state === 'due' ? '已到期，等待整理活动回顾' : '到期自动整理活动回顾';
  }
  return stateNames[item.state] ?? item.state;
}

function renderAgenda(world, zone, session) {
  const agenda = $('agenda');
  agenda.replaceChildren();
  const pending = world.activities.filter((a) => ['scheduled', 'due', 'missed'].includes(a.state));
  if (!pending.length) empty(agenda, '暂无约定。可以直接在对话里说，也可以从这里添加。');
  for (const item of pending) {
    const li = document.createElement('li');
    const row = document.createElement('div');
    row.className = 'row-text';
    row.append(label('strong', item.title), label('span', agendaStatus(item), 'badge'));
    const actions = document.createElement('div');
    if (!item.actionOutcome) actions.append(control('修改', () => edit(item)));
    actions.append(control('取消', () => perform({ action: 'cancel', id: item.id, rev: item.rev })));
    if (!item.nextAction && (item.state === 'due' || item.state === 'missed')) {
      const completed = { action: 'complete', id: item.id, rev: item.rev, session };
      actions.prepend(control('确认完成', () => perform(completed)));
    }
    li.append(row, label('p', time(item.dueAt, zone, true), 'meta'), actions);
    agenda.append(li);
  }
}

function renderRecentEvents(world, zone) {
  const recent = $('recent');
  recent.replaceChildren();
  if (!world.events.length) empty(recent, '还没有生活记录。千星不会把计划写成已发生的事。');
  for (const event of world.events.slice(0, 6)) {
    const li = document.createElement('li');
    const related = world.activities.find((a) => a.id === event.activityId);
    const detail = [related?.title ?? '', time(event.at, zone, true)].filter(Boolean).join(' · ');
    li.append(label('strong', eventNames[event.type] ?? '本地记录'), label('p', detail, 'meta'));
    if (event.type === 'local-action-completed') {
      li.append(control('看活动回顾', () => document.querySelector('[data-view=journal]').click()));
    }
    recent.append(li);
  }
}

function renderDiaries(world) {
  const diaries = $('diaries');
  diaries.replaceChildren();
  if (!world.diaries.length) empty(diaries, '等有真实的活动凭据后再回顾。');
  for (const diary of world.diaries) {
    const li = document.createElement('li');
    li.append(label('strong', diary.date), label('p', diary.body),
      label('p', '来源：' + diary.receiptIds.length + ' 条本机活动凭据', 'meta'),
      control('撤回', () => perform({ action: 'withdraw', date: diary.date })));
    diaries.append(li);
  }
}

function render(payload) {
  const { world, session } = payload;
  const zone = world.timeZone;
  const quiet = world.state === 'quiet';
  const paused = world.state === 'paused';
  const dayFormat = new Intl.DateTimeFormat('zh-CN',
    { timeZone: zone, month: 'long', day: 'numeric', weekday: 'long' });
  $('day').textContent = dayFormat.format(world.now);
  const modeLabel = { quiet: '勿扰中', paused: '已暂停' }[world.state] ?? '本机生活';
  $('mode').textContent = payload.schedulerFault ? '暂不可用' : modeLabel;
  const active = world.activities.find((a) => a.state === 'due');
  $('current-state').textContent = active ? '约定到期' : { quiet: '休息', paused: '暂停' }[world.state] ?? '等待';
  const idleNow = quiet ? '正在安静时段' : paused ? '自动生活已暂停' : '现在没有到期约定';
  $('current').textContent = active ? active.title : idleNow;
  $('next').textContent = world.nextAt === null
    ? '有新约定时会更新这里。' : time(world.nextAt, zone, true) + ' · 下一次本地检查';
  const roomMood = quiet ? '小屋处在安静时段。'
    : paused ? '小屋待机中。'
      : active ? '现在有一项约定到期。' : '小屋亮着，暂时没有到期约定。';
  $('room-now').textContent = roomMood + '  ' + time(world.now, zone);
  renderAgenda(world, zone, session);
  renderRecentEvents(world, zone);
  renderDiaries(world);
  if (!policyForm.dataset.dirty) {
    policyRev = world.policy.rev;
    policyForm.inert = false;
    $('policy-pause').checked = world.policy.paused;
    $('quiet-start').value = world.policy.quietStart;
    $('quiet-end').value = world.policy.quietEnd;
  }
  if (payload.lastChatActionOutcome && view === 'today') {
    $('feedback').textContent = payload.lastChatActionOutcome;
  }
}

function performFeedback(body, next) {
  if (next.evidenceSaved === false) return '活动已完成；这条证据没有写入当前记忆。';
  if (body.action === 'review' && !next.world.diaries.length) {
    return '目前没有可以回顾的真实活动，或生活已暂停。';
  }
  return '生活记录已更新。';
}

async function perform(body = { action: 'read' }, silent = false) {
  if (writing) {
    if (!silent) $('feedback').textContent = '正在保存上一项，请稍后再操作。';
    return;
  }
  // 用户操作优先于轮询；迟到的读响应不能覆盖已保存状态。
  const request = ++worldRequest;
  writing = body.action !== 'read';
  const form = body.action === 'policy' ? policyForm
    : ['plan', 'reschedule'].includes(body.action) ? $('plan-form') : null;
  if (form) form.inert = true;
  try {
    const next = await api('world', body);
    if (request !== worldRequest) return;
    const policySaved = form === policyForm;
    const conflictDismissed = !writing && !silent && policyForm.dataset.dirty === 'conflict';
    if (policySaved || conflictDismissed) delete policyForm.dataset.dirty;
    render(next);
    if (writing) {
      if (form === $('plan-form')) closeEdit();
      $('feedback').textContent = performFeedback(body, next);
    } else if (!silent && !(next.lastChatActionOutcome && view === 'today')) {
      $('feedback').textContent = '已刷新。';
    }
  } catch (e) {
    if (request !== worldRequest) return;
    if (form === policyForm && e.status === 409) policyForm.dataset.dirty = 'conflict';
    $('feedback').textContent = e.message;
    $('mode').textContent = '请检查连接或操作';
  } finally {
    if (form) form.inert = false;
    if (request === worldRequest) writing = false;
  }
}

function edit(item = null) {
  editing = item;
  $('plan-form').hidden = false;
  $('plan-title').value = item?.title ?? '';
  $('plan-time').value = localInput(item?.dueAt ?? Date.now() + 3600000);
  $('plan-next-action').value = item?.nextAction ?? '';
  $('plan-next-action').disabled = Boolean(item);
  $('plan-title').focus();
}

function closeEdit() {
  editing = null;
  $('plan-form').hidden = true;
}

$('plan-form').onsubmit = (e) => {
  e.preventDefault();
  const dueAt = cstMinute($('plan-time').value);
  if (dueAt === null) {
    $('feedback').textContent = '请检查约定时间。';
    return;
  }
  const nextAction = $('plan-next-action').value;
  const extra = editing ? { id: editing.id, rev: editing.rev } : nextAction ? { nextAction } : {};
  perform({ action: editing ? 'reschedule' : 'plan', title: $('plan-title').value, dueAt, ...extra });
};

policyForm.oninput = () => {
  policyForm.dataset.dirty ||= '1';
};

policyForm.onsubmit = (e) => {
  e.preventDefault();
  if (policyRev === null) return;
  perform({
    action: 'policy',
    rev: policyRev,
    paused: $('policy-pause').checked,
    quietStart: $('quiet-start').value || '00:00',
    quietEnd: $('quiet-end').value || '00:00',
  });
};

$('new-plan').onclick = () => edit();
$('cancel-plan').onclick = closeEdit;
$('refresh').onclick = () => (view === 'thoughts' ? thoughts.refresh() : perform());
$('review').onclick = () => perform({ action: 'review' });

const memoryStates = {
  candidate: '待审',
  archived: '仅存档',
  approved: '本会话可召回',
  rejected: '已拒绝',
  forgotten: '已撤回',
  expired: '已过期',
};

let review = null;

function clearReview() {
  review = null;
  for (const id of ['memory-room', 'memory-rows', 'move-counts', 'move-history-rows']) {
    $(id).replaceChildren();
  }
  $('memory-form').reset();
  $('memory-form').inert = true;
  $('move-history').hidden = true;
  $('move-history').open = false;
  $('move-search').reset();
  $('move-search').hidden = true;
}

function memoryIndexControl(note, reviewed) {
  return control('索引到本机', async () => {
    try {
      const args = { action: 'index', session: reviewed.session, id: note.id, rev: note.rev };
      const value = await api('semantic', args);
      if (reviewed !== review) return;
      $('feedback').textContent = value.result?.indexed
        ? '本机索引已更新。' : '未建立索引，请先在设置启用本机模型。';
    } catch (e) {
      if (reviewed === review) $('feedback').textContent = e.message;
    }
  });
}

function memoryNoteRow(note, reviewed) {
  const li = document.createElement('li');
  const state = memoryStates[note.state] ?? note.state;
  li.append(label('p', note.text), label('p', state + ' · ' + note.origin, 'meta'));
  const ops = [];
  if (note.state === 'candidate' || note.state === 'archived') {
    ops.push(['approve', '选入本会话']);
    if (!note.archive) ops.push(['reject', '拒绝']);
  } else if (note.state === 'approved') {
    ops.push([note.derived ? 'forgetEvidence' : 'forget', '撤回']);
  } else if (note.state === 'forgotten' && !note.archive && !reviewed.trial) {
    ops.push(['restore', '重新启用']);
  }
  for (const [action, text] of ops) {
    li.append(control(text, () => memory(action, { id: note.id, rev: note.rev })));
  }
  if (note.state === 'approved') li.append(memoryIndexControl(note, reviewed));
  return li;
}

async function memory(action = 'read', args = {}) {
  if (action === 'read') {
    clearReview();
    review = {};
  }
  const reviewed = review;
  if (!reviewed || reviewed.busy) return;
  reviewed.busy = true;
  $('memory-form').inert = true;
  $('memory-rows').inert = true;
  let saved = false;
  try {
    let data;
    if (action === 'read') {
      const start = api('memory', { action: 'read' });
      const privateReady = privatePanel.activate('memory', start);
      data = await start;
      const bound = await privateReady;
      if (reviewed !== review) return;
      if (bound === null) {
        clearReview();
        $('feedback').textContent = '当前会话已变更，请刷新后再操作。';
        return;
      }
      reviewed.session = data.session;
      reviewed.name = data.name;
      reviewed.trial = data.trial;
      if (data.trial) void moveRead(reviewed);
    } else {
      await api('memory', { action, ...args, session: reviewed.session });
      if (reviewed !== review) return;
      saved = true;
      if (action === 'candidate') $('memory-form').reset();
      data = await api('memory', { action: 'read', session: reviewed.session });
    }
    if (reviewed !== review) return;
    const anonymous = !reviewed.name || reviewed.name.startsWith('web_');
    $('memory-room').textContent = anonymous ? '当前千星对话' : '当前对话：' + reviewed.name;
    const target = $('memory-rows');
    target.replaceChildren();
    if (!data.notes.length) empty(target, '没有需要审核的补充事实。');
    for (const note of data.notes) target.append(memoryNoteRow(note, reviewed));
    if (saved) $('feedback').textContent = '已保存。撤回不抹掉历史对话。';
  } catch (e) {
    if (reviewed !== review) return;
    if (action === 'read' || e.status === 403 || e.status === 409) clearReview();
    $('feedback').textContent = saved ? '已保存，但列表未刷新。请点“切到当前对话”核对。' : e.message;
  } finally {
    if (reviewed === review) {
      reviewed.busy = false;
      $('memory-form').inert = false;
      $('memory-rows').inert = false;
    }
  }
}

$('memory-form').onsubmit = (e) => {
  e.preventDefault();
  memory('candidate', { text: $('memory-text').value, origin: '本人在千星桌面明确补记', importance: 3 });
};

async function moveRead(reviewed) {
  const pane = $('move-history');
  const status = $('move-counts');
  try {
    const where = await api('move-status', { action: 'locate' });
    if (reviewed !== review || !where.trial) return;
    pane.hidden = false;
    if (!where.linked || where.session !== reviewed.session) {
      status.textContent = '本房间没有绑定已审核的试迁账本。';
      return;
    }
    const now = await api('move-status', { action: 'read', session: reviewed.session });
    if (reviewed !== review) return;
    $('move-search').hidden = false;
    status.textContent = now.projection?.paused
      ? '试迁资料已暂停进入模型请求；仍可手动追溯。'
      : `当前 ${now.selected} 条可按需查询的有效记录；不会启动旧提醒。`
  } catch (e) {
    if (reviewed === review) {
      pane.hidden = false;
      status.textContent = e.message;
    }
  }
}

$('move-search').onsubmit = async (e) => {
  e.preventDefault();
  const reviewed = review;
  const status = $('move-counts');
  const list = $('move-history-rows');
  if (!reviewed) return;
  list.replaceChildren();
  const request = Symbol();
  reviewed.search = request;
  try {
    const query = $('move-query').value;
    const data = await api('move-status', {
      action: 'archive', session: reviewed.session, query, confirmLocal: true,
    });
    if (reviewed !== review || reviewed.search !== request) return;
    for (const row of data.results) {
      const li = document.createElement('li');
      const meta = '旧资料 · 来源 ' + (row.provenance?.sourceId ?? '未知')
        + ' · ' + (row.observed_at ?? '时间未知');
      li.append(label('strong', row.text), label('p', meta, 'meta'));
      list.append(li);
    }
    if (!data.results.length) empty(list, '没有符合条件的旧资料。');
    status.textContent = '只读追溯已完成，历史没有写入或发给模型。';
  } catch (err) {
    if (reviewed === review && reviewed.search === request) status.textContent = err.message;
  }
};

$('memory-refresh').onclick = () => document.querySelector('[data-view="memory"]').click();

let focusNovel = false;
let studioTab = 'search';

const openNovel = () => {
  document.querySelector('[data-view="specialties"]').click();
  focusNovel = true;
  selectStudio('novel');
};
$('go-novel').onclick = openNovel;

const jump = {
  memory: () => document.querySelector('[data-view="memory"]').click(),
  novel: openNovel,
  runner: () => $('go-runner').click(),
};
for (const button of document.querySelectorAll('[data-capability-entry]')) {
  button.onclick = jump[button.dataset.capabilityEntry];
}
const capabilityPanel = createCapabilityPanel(api);

// 二级导航让同级任务保持可见，避免设置沦为一长串手风琴；权限控制的子面板各自维护 hidden/inert。
const selectedSection = { memory: 'browse', preferences: 'daily' };
let preferenceVisit = 0;

function signalSection(scope, event) {
  const pane = $(scope + '-' + selectedSection[scope]);
  if (!pane || pane.closest('[hidden]')) return;
  for (const target of pane.querySelectorAll('[data-qx-visit]')) target.dispatchEvent(new Event(event));
}

function selectSection(scope, key) {
  const nav = document.querySelector('[data-qx-nav="' + scope + '"]');
  const choice = [...nav.querySelectorAll('[data-qx-select]')]
    .find((button) => button.dataset.qxSelect === key);
  if (!choice || selectedSection[scope] === key) return;
  const previous = selectedSection[scope];
  signalSection(scope, 'qx-pane-close');
  if (scope === 'preferences') {
    preferenceVisit++;
    if (previous === 'runner') {
      closeRunnerCredentials();
      $('runner-confirm-control').checked = false;
    }
    if (previous === 'search') $('cloud-key').value = '';
  }
  selectedSection[scope] = key;
  for (const button of nav.querySelectorAll('[data-qx-select]')) {
    button.setAttribute('aria-pressed', String(button === choice));
  }
  for (const panel of $('view-' + scope).querySelectorAll('[data-qx-scope="' + scope + '"]')) {
    panel.hidden = panel.dataset.qxPane !== key;
  }
  signalSection(scope, 'qx-pane-open');
}

function openSection(scope, key) {
  selectSection(scope, key);
  if (view !== scope) document.querySelector('[data-view="' + scope + '"]').click();
  const heading = $(scope + '-' + key + '-title');
  if (heading && !heading.closest('[hidden]')) {
    heading.focus({ preventScroll: true });
    $(scope + '-' + key).scrollIntoView({ block: 'start' });
  } else {
    document.querySelector('[data-qx-nav="' + scope + '"] [aria-pressed=true]')?.focus();
  }
}

for (const nav of document.querySelectorAll('[data-qx-nav]')) {
  const scope = nav.dataset.qxNav;
  for (const button of nav.querySelectorAll('[data-qx-select]')) {
    button.addEventListener('click', () => selectSection(scope, button.dataset.qxSelect));
  }
}

const privatePanel = createPrivatePanel({
  api, $, label, control, empty, selectOptions, openSection,
  memoryReady: () => signalSection('memory', 'qx-pane-open'),
});

function renderIdeas() {
  const ideas = $('view-ideas');
  if (view !== 'ideas') {
    ideas.replaceChildren();
    return;
  }
  ideas.textContent = '正在读清单…';
  void import('./home/home.js').then(({ mountIdeas }) => {
    if (view === 'ideas') mountIdeas(ideas);
  }).catch(() => {
    if (view === 'ideas') ideas.textContent = '暂时无法打开当前私聊清单。';
  });
}

function selectView(tab) {
  if (tab.dataset.view !== view) $('feedback').textContent = '';
  if (Object.hasOwn(selectedSection, view)) signalSection(view, 'qx-pane-close');
  if (view === 'preferences') closePreferences();
  if (view === 'specialties') {
    focusNovel = false;
    specialtyRequests?.abort();
    for (const dialog of specialtyView.querySelectorAll('dialog[open]')) dialog.close();
    selectStudio('search', { sync: false });
    syncStudioLanes(false);
    novelPanel.resetCatalog();
    novelPanel.resetDraft();
  }
  view = tab.dataset.view;
  document.querySelector('.mast').hidden = view === 'memory' || view === 'specialties' || view === 'thoughts';
  for (const t of document.querySelectorAll('[data-view]')) {
    t.setAttribute('aria-pressed', String(t === tab));
  }
  for (const panel of document.querySelectorAll('.view')) {
    panel.hidden = panel.id !== 'view-' + view;
  }
  if (view === 'thoughts') thoughts.open(location.hash === '#contact');
  else thoughts.close();
  renderIdeas();
  if (view !== 'room') $('room-stage').replaceChildren();
  if (view === 'room' && !$('room-stage').firstChild) {
    const frame = document.createElement('iframe');
    frame.title = 'World Room 千星小屋';
    frame.src = './room/room.html';
    $('room-stage').append(frame);
  }
  capabilityPanel.setActive(view === 'capabilities');
  if (view !== 'memory' && review) clearReview();
  if (view === 'memory') memory();
  else {
    const privateReady = privatePanel.activate(view);
    if (view === 'preferences') {
      preferences = privateReady;
      signalSection('preferences', 'qx-pane-open');
    }
  }
  if (view === 'specialties') special();
  else if (view === 'today' || view === 'room') perform(undefined, true);
}

for (const tab of document.querySelectorAll('[data-view]')) tab.onclick = () => selectView(tab);
if (location.hash === '#memory') document.querySelector('[data-view=memory]').click();
if (['#thoughts', '#contact'].includes(location.hash)) {
  document.querySelector('[data-view=thoughts]').click();
}
if (location.hash === '#ideas') document.querySelector('[data-view=ideas]').click();
if (location.hash === '#registry-detail') document.querySelector('[data-view=capabilities]').click();

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && view !== 'memory') perform(undefined, true);
});

const poll = setInterval(() => {
  if (!document.hidden && ['today', 'room', 'journal'].includes(view)) perform(undefined, true);
}, 60000);

window.addEventListener('pagehide', () => clearInterval(poll), { once: true });
perform(undefined, true);

const specialtyView = $('view-specialties');
let specialtySession = null;
let specialtyRequests = null;
let specialtyOptions = null;
const studioTabs = [...specialtyView.querySelectorAll('[data-studio-tab]')];

function selectStudio(selected, { focus = false, scroll = false, sync = true } = {}) {
  studioTab = selected;
  for (const tab of studioTabs) {
    const active = tab.dataset.studioTab === selected;
    tab.tabIndex = active ? 0 : -1;
    tab.setAttribute('aria-selected', String(active));
    $(tab.getAttribute('aria-controls')).hidden = !active;
    if (active && focus) tab.focus({ preventScroll: true });
    if (active && scroll) tab.scrollIntoView({ block: 'nearest' });
  }
  if (sync) syncStudioLanes();
}

function syncStudioLanes(visible = view === 'specialties' && !specialtyView.hidden && !specialtyView.inert) {
  syncBiliLane(visible && studioTab === 'search' && specialtyOptions?.bili === true);
  novelPanel.setActive(visible && studioTab === 'novel' && specialtyOptions?.novel === true);
}

for (const [index, tab] of studioTabs.entries()) {
  tab.onclick = () => selectStudio(tab.dataset.studioTab);
  tab.onkeydown = (event) => {
    let target;
    if (event.key === 'Home') target = 0;
    else if (event.key === 'End') target = studioTabs.length - 1;
    else if (event.key === 'ArrowLeft') target = (index + studioTabs.length - 1) % studioTabs.length;
    else if (event.key === 'ArrowRight') target = (index + 1) % studioTabs.length;
    else return; // Enter 与 Space 保留按钮原生激活。
    event.preventDefault();
    studioTabs[target].click();
    studioTabs[target].focus();
  };
}

for (const trigger of specialtyView.querySelectorAll('[data-studio-dialog]')) {
  trigger.onclick = () => {
    if (view !== 'specialties' || !specialtySession || specialtyView.inert) return;
    const dialog = $(trigger.dataset.studioDialog);
    if (!dialog.open) dialog.showModal();
  };
}

for (const closer of specialtyView.querySelectorAll('[data-studio-close]')) {
  closer.onclick = () => closer.closest('dialog')?.close();
}

const features = ['meme', 'bili', 'novel'];

function paintFeatures(enabled) {
  if (!enabled) return;
  specialtyOptions = enabled;
  for (const name of features) {
    $('feature-' + name).disabled = false;
    $('feature-' + name).checked = enabled[name];
    $('feature-box-' + name).hidden = !enabled[name];
  }
  $('feature-save').disabled = false;
  if (!enabled.meme) {
    resetPack();
    $('word-results').replaceChildren();
  }
  $('studio-search-off').hidden = enabled.meme || enabled.bili;
  for (const id of ['studio-drafts-off', 'studio-novel-off']) $(id).hidden = enabled.novel;
  $('novel-details').hidden = !enabled.novel;
  if (!enabled.novel) novelPanel.resetDraft();
}

$('specialty-options').onsubmit = (e) => {
  e.preventDefault();
  if (!specialtyOptions || specialtyView.inert) return;
  const input = Object.fromEntries(features.map((name) => [name, $('feature-' + name).checked]));
  $('feature-status').textContent = '正在保存…';
  special('switches', { ...input, revision: specialtyOptions.revision });
};

const readingMaterials = {
  title: '标题', metadata: '简介', subtitle: '字幕', 'external-summary': '外部摘要',
};

async function showWordMatches(matches) {
  const target = $('word-results');
  target.replaceChildren();
  if (!matches.length) empty(target, '这份本机词典没有匹配条目。');
  for (const word of matches) {
    const li = document.createElement('li');
    li.append(label('strong', word.term), label('p', word.definition),
      label('p', '来源：' + word.source, 'meta'));
    target.append(li);
  }
}

async function albumRow(art, get) {
  const li = document.createElement('li');
  const simulated = art.stage === 'simulated';
  li.append(label('strong', art.prompt),
    label('p', simulated ? '本机技术夹具 · 零费用' : '创作草稿 · 未出图', 'meta'));
  if (!simulated) {
    li.append(control('离线验证相册', () => special('simulateArt', { id: art.id })));
    return li;
  }
  const preview = await get('previewArt', { id: art.id });
  if (/^data:image\/png;base64,[a-z0-9+/=]+$/iu.test(preview.image)) {
    const image = document.createElement('img');
    image.alt = '本机流程验证色块';
    image.width = 96;
    image.height = 64;
    image.src = preview.image;
    li.append(image);
  }
  return li;
}

async function paintSpecialtiesRows(data, get) {
  const reading = $('reading-rows');
  const album = $('art-rows');
  reading.replaceChildren();
  album.replaceChildren();
  for (const row of data.readings) {
    const material = readingMaterials[row.material] ?? '外部资料';
    const li = document.createElement('li');
    li.append(label('strong', row.title), label('p', '仅导入文字：' + material, 'meta'));
    reading.append(li);
  }
  for (const art of data.album) album.append(await albumRow(art, get));
  if (!reading.childElementCount) empty(reading, '这里还没有保存的阅读资料。');
  if (!album.childElementCount) empty(album, '还没有创作草稿。先记一句想画的画面吧。');
}

async function locateSpecialtySession(signal) {
  const { session } = await api('specialties', { action: 'locate' }, signal);
  if (specialtySession && session !== specialtySession) {
    for (const form of $('view-specialties').querySelectorAll('form')) form.reset();
    for (const id of ['word-results', 'art-rows', 'reading-rows', 'bili-results']) {
      $(id).replaceChildren();
    }
    novelPanel.resetCatalog();
    novelPanel.resetDraft();
    for (const id of ['feature-status', 'studio-term-status', 'studio-reading-status']) {
      $(id).textContent = '';
    }
    resetPack();
    biliGeneration++;
  }
  specialtySession = session;
}

async function special(action = 'read', input = {}) {
  if (action === 'read') {
    specialtyView.hidden = true;
    specialtyRequests = new AbortController();
  } else if (specialtyView.inert) return;
  if (!specialtyRequests) return;
  const { signal } = specialtyRequests;
  const readingStatus = $('studio-reading').open ? 'studio-reading-status' : null;
  const dialogStatus = { addTerm: 'studio-term-status', reading: readingStatus }[action];
  if (dialogStatus) $(dialogStatus).textContent = '正在保存…';
  specialtyView.inert = true;
  try {
    if (action === 'read') await locateSpecialtySession(signal);
    const session = specialtySession;
    const get = (name, args) => api('specialties', { action: name, session, input: args }, signal)
      .then((x) => x.value);
    if (action === 'lookup') {
      await showWordMatches(await get(action, input));
      return;
    }
    if (action !== 'read') await get(action, input);
    const data = await get('read');
    paintFeatures(data.switches);
    specialtyView.hidden = false;
    if (action === 'switches') $('feature-status').textContent = '本会话设置已保存。';
    await paintSpecialtiesRows(data, get);
    if (action !== 'read') $(dialogStatus ?? 'feedback').textContent = '已保存到当前会话。';
  } catch (e) {
    if (signal.aborted) return;
    $(dialogStatus ?? 'feedback').textContent = e.message;
    if (action === 'switches') $('feature-status').textContent = '保存失败，请重新打开资料与作品。';
  } finally {
    if (!signal.aborted) {
      specialtyView.inert = false;
      if (action === 'read' && focusNovel && view === 'specialties') {
        focusNovel = false;
        if (!specialtyView.hidden) selectStudio('novel', { focus: true, scroll: true });
      }
      syncStudioLanes();
    }
  }
}

$('word-form').onsubmit = (e) => {
  e.preventDefault();
  special('lookup', { query: $('word-query').value });
};

let termsReview = null;
let termsBusy = false;
const packText = $('word-pack-text');
const packApply = $('word-pack-apply');
const packSummary = $('word-pack-summary');
const packRows = $('word-pack-preview');
const packActions = { add: '新增', unchanged: '已存在且一致', 'keep-existing': '同名：保留原条目' };

const resetPack = () => {
  termsReview = null;
  packApply.disabled = true;
  packRows.replaceChildren();
  packSummary.textContent = '';
};
packText.oninput = resetPack;

$('word-pack-form').onsubmit = async (event) => {
  event.preventDefault();
  if (termsBusy) return;
  resetPack();
  termsBusy = true;
  const text = packText.value;
  const session = specialtySession;
  const { signal } = specialtyRequests;
  try {
    const args = { action: 'termPackPreview', session, input: { text } };
    const { value } = await api('specialties', args, signal);
    if (packText.value !== text) return;
    for (const item of value.rows) {
      const li = document.createElement('li');
      li.append(label('strong', item.term),
        label('p', packActions[item.action] + ' · ' + item.source, 'meta'));
      packRows.append(li);
    }
    packSummary.textContent = value.exceedsCapacity ? '剩余空间不足，未写入。'
      : `计划新增 ${value.adds} 条；同名条目不覆盖。`
    if (!value.exceedsCapacity && value.adds > 0) {
      termsReview = { session, text, fingerprint: value.fingerprint };
      packApply.disabled = false;
    }
  } catch (err) {
    if (!signal.aborted) packSummary.textContent = err.message;
  } finally {
    termsBusy = false;
  }
};

packApply.onclick = async () => {
  if (termsBusy || !termsReview || termsReview.text !== packText.value) return;
  termsBusy = true;
  const { session, text, fingerprint } = termsReview;
  const { signal } = specialtyRequests;
  resetPack();
  try {
    const args = { action: 'termPackImport', session, input: { text, fingerprint, confirmed: true } };
    const { value } = await api('specialties', args, signal);
    packSummary.textContent = `已新增 ${value.added} 条，保留 ${value.kept} 条；只写入之前预览的会话。`
  } catch (err) {
    if (!signal.aborted) packSummary.textContent = err.message;
  } finally {
    termsBusy = false;
  }
};

$('term-form').onsubmit = (e) => {
  e.preventDefault();
  special('addTerm', {
    term: $('term-word').value, meaning: $('term-meaning').value, source: $('term-source').value,
  });
};

$('reading-form').onsubmit = (e) => {
  e.preventDefault();
  special('reading', {
    videoId: $('reading-id').value, title: $('reading-title').value,
    material: $('reading-kind').value, text: $('reading-text').value,
  });
};

$('art-form').onsubmit = (e) => {
  e.preventDefault();
  special('planArt', { prompt: $('art-prompt').value, model: $('art-model').value });
};

let preferences = null;

function closePreferences() {
  preferences = null;
  preferenceVisit++;
  runnerDraft = null;
  clearDispatch();
  paintRunnerLatest(null);
  for (const prefix of ['runner', 'planner', 'semantic']) {
    const panel = $(prefix + '-detail');
    panel.inert = false;
    for (const form of panel.querySelectorAll('form')) form.reset();
    $(prefix + '-status').textContent = '';
  }
  for (const id of ['planner-rows', 'planner-model', 'semantic-rows', 'semantic-embed', 'semantic-rerank']) {
    $(id).replaceChildren();
  }
  closeRunnerCredentials();
  $('runner-confirm-control').checked = false;
}

async function scoped(route, action, data = {}) {
  const scope = preferences;
  const visit = preferenceVisit;
  const session = await scope;
  if (!session || scope !== preferences || visit !== preferenceVisit) throw Error('请重新打开设置。');
  const result = await api(route, { action, session, ...data });
  if (scope !== preferences || visit !== preferenceVisit) throw Error('已离开此设置页面。');
  return result;
}

const novelPanel = mountNovelPanel({
  $, api, label, control,
  state: () => ({ session: specialtySession, requests: specialtyRequests, view: specialtyView }),
});

function selectOptions(el, items, selected) {
  el.replaceChildren(new Option('未选择', ''), ...items.map((item) => new Option(item.name, item.id)));
  el.value = selected ?? '';
}

let plannerRev = 0;
const plannerRunMessages = {
  proposed: '建议已保存，尚未执行。',
  budget: '本月或今日预算已达上限。',
  'no-evidence': '目前没有足够的真实回执。',
  invalid: '模型回复不是有效建议；未执行。',
  uncertain: '这次调用未确认，不会自动重试。',
  disabled: '本机模型规划尚未启用。',
};

function plannerRow(proposal) {
  const li = document.createElement('li');
  li.append(label('strong', proposal.kind === 'plan' ? '本地计划建议' : '回顾草案'));
  if (proposal.proposal.type === 'local-plan-draft') {
    for (const [index, row] of proposal.proposal.actions.entries()) {
      const when = time(proposal.createdAt + row.delayMinutes * 60000, 'Asia/Shanghai', true);
      li.append(label('p', row.title + ' · 建议时间 ' + when));
      if (proposal.status === 'accepted') {
        const schedule = () => panelAction('planner-status',
          () => plannerPage('scheduleAccepted', { id: proposal.id, index }),
          '已把此项写成待办，未标为完成。');
        li.append(control('将这项加入安排', schedule));
      }
    }
  } else {
    li.append(label('p', '模型推测（未确认为事实）：' + proposal.proposal.modelReflection));
    li.append(label('p', '引用 ' + proposal.proposal.receipts.length + ' 条本机回执', 'meta'));
  }
  if (proposal.status === 'proposed') {
    for (const [decision, text] of [['accept', '接受建议'], ['reject', '拒绝']]) {
      li.append(control(text, () => panelAction('planner-status',
        () => plannerPage('review', { id: proposal.id, revision: proposal.revision, decision }))));
    }
  }
  return li;
}

async function plannerPage(action = 'read', data = {}) {
  const result = await scoped('planner', action, data);
  if (action === 'run') {
    const status = result.result?.status;
    $('planner-status').textContent = plannerRunMessages[status] ?? '已查询建议状态。';
    return plannerPage();
  }
  plannerRev = result.settings.rev;
  $('planner-enabled').checked = result.settings.enabled;
  $('planner-automatic').checked = result.automatic;
  selectOptions($('planner-model'), result.models, result.model);
  const list = $('planner-rows');
  list.replaceChildren();
  for (const proposal of result.proposals.slice(0, 8)) {
    if (!proposal.proposal) continue;
    list.append(plannerRow(proposal));
  }
}

async function panelAction(id, work, success) {
  const output = $(id);
  const panel = output.closest('[data-qx-visit]');
  const scope = preferences;
  const visit = preferenceVisit;
  const current = () => scope === preferences && visit === preferenceVisit;
  if (panel.inert) return;
  panel.inert = true;
  delete output.dataset.kind;
  try {
    await work();
    if (current() && success) output.textContent = success;
  } catch (e) {
    if (current()) {
      output.dataset.kind = 'error';
      output.textContent = e instanceof TypeError ? '未收到有效应答，请先核对当前状态。' : e.message;
    }
  } finally {
    if (scope === preferences) {
      panel.inert = false;
      if (visit !== preferenceVisit && !panel.closest('[hidden]')) {
        panel.dispatchEvent(new Event('qx-pane-open'));
      }
    }
  }
}

$('planner-detail').addEventListener('qx-pane-open', () => {
  panelAction('planner-status', () => plannerPage());
});

$('planner-form').onsubmit = (e) => {
  e.preventDefault();
  panelAction('planner-status', () => plannerPage('configure', {
    enabled: $('planner-enabled').checked,
    automatic: $('planner-automatic').checked,
    model: $('planner-model').value,
    rev: plannerRev,
    confirmLocal: $('planner-enabled').checked,
  }), '规划设置已保存。');
};

$('planner-run').onclick = () => panelAction('planner-status', () => plannerPage('run', { kind: 'plan' }));
$('planner-diary').onclick = () => panelAction('planner-status', () => plannerPage('run', { kind: 'diary' }));

async function semanticPage(action = 'read', data = {}) {
  const response = await scoped('semantic', action, data);
  selectOptions($('semantic-embed'), response.models.embedding, response.settings?.embedding);
  selectOptions($('semantic-rerank'), response.models.rerank, response.settings?.rerank);
  $('semantic-auto').checked = response.settings?.ambient ?? false;
  if (action !== 'search') return;
  const results = $('semantic-rows');
  results.replaceChildren();
  for (const row of response.result?.ranked ?? []) results.append(label('li', row.text));
  if (!results.children.length) empty(results, '没有相关记忆。');
  $('semantic-status').textContent = response.result?.audit?.semanticStatus === 'used'
    ? '查了当前会话的本机向量索引。' : '仅用当前可用的文本通道。';
}

$('semantic-detail').addEventListener('qx-pane-open', () => {
  panelAction('semantic-status', () => semanticPage());
});

$('semantic-form').onsubmit = (e) => {
  e.preventDefault();
  panelAction('semantic-status', () => semanticPage('configure', {
    enabled: true,
    confirmLocal: true,
    embedding: $('semantic-embed').value,
    rerank: $('semantic-rerank').value,
    ambient: $('semantic-auto').checked,
  }), '本机检索设置已保存。');
};

$('semantic-off').onclick = () => panelAction('semantic-status',
  () => semanticPage('configure', { enabled: false }), '已关闭语义模型，保留本机词法检索。');

$('semantic-search').onsubmit = (e) => {
  e.preventDefault();
  panelAction('semantic-status', () => semanticPage('search', { text: $('semantic-query').value }));
};

// 公开查询的持续授权属于桌面主人；不要把待确认的查询或策略更新迁移到另一个选中的会话。
let biliGrant = null;
let biliGeneration = 0;
let biliBusy = false;
let publicSession = null;

function syncBiliLane(active) {
  const session = active ? specialtySession : null;
  if (session !== publicSession) {
    publicSession = session;
    void loadPublic();
  }
}

function paintPublicGrant(grant) {
  biliGrant = grant;
  $('bili-enabled').checked = grant.enabled;
  $('bili-limit').value = grant.dailyLimit;
  $('bili-once').hidden = grant.enabled;
  $('bili-agree').checked = false;
  $('bili-agree').disabled = grant.enabled;
  $('bili-agree').required = !grant.enabled;
  const mode = grant.enabled ? '持续授权已开启' : '当前仅支持单次授权';
  $('bili-usage').textContent = mode + ' · 今日已用 ' + grant.usedToday + ' / ' + grant.dailyLimit
    + ' 次。按北京时间重置，单次查询也计入额度。';
}

function accessPublic(busy) {
  biliBusy = busy;
  $('bili-agree').disabled = busy || !biliGrant || biliGrant.enabled;
  for (const id of ['bili-submit', 'bili-save', 'bili-enabled', 'bili-limit', 'bili-query']) {
    $(id).disabled = busy || !biliGrant;
  }
}

async function loadPublic() {
  const gen = ++biliGeneration;
  biliGrant = null;
  accessPublic(true);
  $('bili-agree').checked = false;
  $('bili-results').replaceChildren();
  $('bili-query').value = '';
  $('bili-status').textContent = '';
  $('bili-policy-status').textContent = '';
  $('bili-usage').textContent = publicSession ? '正在读取公开查询授权…' : '';
  if (!publicSession || view !== 'specialties') return;
  try {
    const { result } = await api('connections', { action: 'biliGrant', session: specialtySession });
    if (gen !== biliGeneration) return;
    paintPublicGrant(result);
  } catch (e) {
    if (gen === biliGeneration) {
      $('bili-usage').textContent = e.message;
      $('bili-policy-status').textContent = e.message;
    }
  } finally {
    if (gen === biliGeneration) accessPublic(false);
  }
}

$('bili-policy').onsubmit = async (e) => {
  e.preventDefault();
  if (biliBusy || !biliGrant || !specialtySession) return;
  const gen = biliGeneration;
  accessPublic(true);
  try {
    const args = {
      action: 'biliConfigure', session: specialtySession,
      enabled: $('bili-enabled').checked,
      dailyLimit: $('bili-limit').valueAsNumber,
      revision: biliGrant.revision,
    };
    const { result } = await api('connections', args);
    if (gen !== biliGeneration) return;
    paintPublicGrant(result);
    $('bili-policy-status').textContent = '查询设置已保存。';
  } catch (err) {
    if (gen === biliGeneration) $('bili-policy-status').textContent = err.message;
  } finally {
    if (gen === biliGeneration) accessPublic(false);
  }
};

function biliRequestArgs(input, session, once) {
  const isVideo = /^(?:BV[a-z0-9]{10}|av[0-9]+)$/i.test(input) || input.includes('://');
  return isVideo
    ? { action: 'biliMetadata', session, videoId: input, confirmPublic: once }
    : { action: 'biliSearch', session, query: input, confirmPublic: once };
}

function paintBiliResult(result, session, gen) {
  if (!result.ok) {
    const reasons = {
      'budget-exhausted': '今日公开查询额度已用完。',
      revoked: '授权已撤销，请刷新查询设置。',
    };
    $('bili-status').textContent = reasons[result.reason] ?? '没有取得公开资料。未登录或自动补发。';
    return;
  }
  $('bili-status').textContent = '取得的是公开文字资料，不代表观看。';
  const target = $('bili-results');
  for (const row of result.results ?? [result.result]) {
    const sections = (row.chapters ?? []).map((chapter) => 'P' + chapter.page + ' · ' + chapter.title);
    const material = [row.description, ...sections].filter(Boolean).join('\n') || row.title;
    const li = document.createElement('li');
    li.append(label('strong', row.title), label('p', row.description), label('p', row.source, 'meta'));
    if (sections.length > 1) {
      const detail = document.createElement('details');
      detail.append(label('summary', '公开分集标题（最多 24 条）'));
      for (const section of sections) detail.append(label('p', section));
      li.append(detail);
    }
    li.append(control('保存这条资料', () => {
      if (session !== specialtySession || gen !== biliGeneration) return;
      special('reading', { videoId: row.videoId, title: row.title, text: material, material: 'metadata' });
    }));
    target.append(li);
  }
}

async function refreshPublicGrant(session, gen) {
  try {
    const { result } = await api('connections', { action: 'biliGrant', session });
    if (gen === biliGeneration) paintPublicGrant(result);
  } catch (err) {
    if (gen === biliGeneration) {
      biliGrant = null;
      $('bili-policy-status').textContent = err.message;
    }
  }
  if (gen === biliGeneration) accessPublic(false);
}

$('bili-form').onsubmit = async (e) => {
  e.preventDefault();
  if (biliBusy || !biliGrant || !specialtySession) return;
  const input = $('bili-query').value.trim();
  const session = specialtySession;
  const gen = biliGeneration;
  const once = !biliGrant.enabled && $('bili-agree').checked;
  if (!input || (!biliGrant.enabled && !once)) return;
  $('bili-agree').checked = false;
  accessPublic(true);
  $('bili-status').textContent = '查询中…';
  $('bili-results').replaceChildren();
  try {
    const { result } = await api('connections', biliRequestArgs(input, session, once));
    if (gen !== biliGeneration) return;
    paintBiliResult(result, session, gen);
  } catch (err) {
    if (gen === biliGeneration) $('bili-status').textContent = err.message;
  } finally {
    if (gen === biliGeneration) await refreshPublicGrant(session, gen);
  }
};

let dispatchPreview = null;
let projectPreview = null;
let activeProject = null;

function invalidateLocalProjectView() {
  const changes = new BroadcastChannel('qx-local-dsh-progress');
  changes.postMessage('changed');
  changes.close();
}

function closeRunnerCredentials() {
  $('runner-credentials').open = false;
  $('runner-credentials').hidden = true;
  $('runner-key').textContent = '';
  $('runner-key').hidden = true;
}

function clearDispatch() {
  dispatchPreview = null;
  paintRunnerProject(null, null);
  $('runner-dispatch').disabled = true;
  $('runner-target').textContent = '正在核对工程会话…';
  $('runner-proposal').textContent = '正在核对草案…';
}

function paintRunnerLatest(latest) {
  const display = $('runner-latest');
  display.dataset.taskId = latest?.id ?? '';
  display.textContent = latest ? latest.id + '\n' + runnerReceiptText(latest) : '没有已登记的工程任务。';
  if (latest && !$('runner-id').value) $('runner-id').value = latest.id;
}

const projectActivityLabels = { ended: '一轮已结束', failed: '一轮遇到错误', stopped: '一轮未走完' };

function runnerProjectStateText(project, receiver) {
  if (project) {
    return [project.label, project.directory, 'DSH 窗口 ' + project.sessionHint,
      '已授权，只显示最近观察到的回合。不表示 DSH 当前在线或工程完成。'].join('\n');
  }
  if (receiver?.project) {
    return [receiver.project.label, receiver.directory, 'DSH 窗口 ' + receiver.worker.slice(-8),
      '确认后只同步回合状态，不同步工程对话。'].join('\n');
  }
  return '未选择工程来源。在已绑定的 DSH 项目会话输入 /qx-handoff watch 项目简称，然后刷新这里。';
}

function paintRunnerProject(project, receiver) {
  activeProject = project;
  $('runner-experience-form').reset();
  paintExperiences();
  projectPreview = receiver?.project ? receiver.key : null;
  $('runner-project-approve').hidden = !projectPreview;
  $('runner-project-actions').hidden = !project;
  $('runner-project-state').textContent = runnerProjectStateText(project, receiver);
  const activity = project?.activity;
  $('runner-project-progress').textContent = activity
    ? projectActivityLabels[activity.status] + ' · ' + time(activity.at)
    : '尚无可显示的进度。';
  $('runner-project-note').value = project?.note ?? '';
  const shareStatus = project?.shared
    ? '已共享；在绑定的 DSH 会话输入 /qx-handoff decision。读取后会留在该会话历史。'
    : '简记未共享。选择分享后，仅此 DSH 会话可读取，读出的内容会留在该会话历史。';
  $('runner-project-share-status').textContent = shareStatus;
  $('runner-project-withdraw').disabled = !project?.activity && !project?.note;
}

function toggleExperience(item, remove, matches) {
  return panelAction('runner-status', async () => {
    const { key, publication } = activeProject;
    const { id, version } = item;
    const args = { key, publication, id, version, share: !remove, confirmOwner: true };
    const { result } = await scoped('connections', 'shareExperience', args);
    activeProject.publication = result.publication;
    activeProject.experiences = result.experiences;
    paintExperiences(matches);
    $('runner-status').textContent = '';
  });
}

function paintExperiences(matches = []) {
  const shared = activeProject?.experiences ?? [];
  const available = $('runner-experience-results');
  $('runner-experience-count').textContent = shared.length + ' / 3';
  const experienceRow = (item, remove) => {
    const li = document.createElement('li');
    const button = control(remove ? '停止分享' : '分享给此会话',
      () => toggleExperience(item, remove, matches));
    button.disabled = !remove && shared.length >= 3;
    li.append(label('span', item.text), button);
    return li;
  };
  $('runner-experience-shared').replaceChildren(...shared.map((item) => experienceRow(item, true)));
  const remaining = matches.filter((item) => !shared.some((kept) => kept.id === item.id));
  available.replaceChildren(...remaining.map((item) => experienceRow(item, false)));
}

$('runner-experience-query').oninput = () => $('runner-experience-results').replaceChildren();

$('runner-experience-form').onsubmit = (e) => {
  e.preventDefault();
  panelAction('runner-status', async () => {
    const query = $('runner-experience-query').value.trim();
    paintExperiences();
    if (!query || !activeProject) return;
    const { result } = await scoped('connections', 'findExperiences', { key: activeProject.key, query });
    paintExperiences(result);
    if (!result.length) {
      empty($('runner-experience-results'),
        '未找到可分享的经历。请在记忆管理中写一条「共同经历」手记，单行最多 240 字。');
    }
  });
};

const sandboxLabels = {
  'read-only': '只读', 'workspace-write': '工作区可写', 'danger-full-access': '完全访问', custom: '自定义',
};

function paintDispatch({ draft, receiver, latest, project = null }) {
  // dispatchView 在监听已开启但无人等候时返回 receiver: null。
  const ready = receiver !== undefined;
  const canDispatch = Boolean(draft && receiver && !receiver.project);
  const sandbox = sandboxLabels[receiver?.sandbox] ?? '权限请在 DSH 核对';
  $('runner-state').textContent = receiver ? '接收方已就绪' : ready ? '已开启 · 等候接入' : '未开启';
  $('runner-start').hidden = ready;
  $('runner-stop').hidden = !ready;
  $('runner-refresh').hidden = false;
  $('runner-refresh').classList.toggle('primary', ready && !canDispatch);
  if (receiver) {
    const approval = receiver.approval === 'ask' ? '按需审批' : '不询问';
    $('runner-target').textContent = [receiver.directory, receiver.preset,
      sandbox + ' · ' + approval, '等候至 ' + time(receiver.until)].join('\n');
  } else {
    $('runner-target').textContent = ready ? '目前没有工程会话在等候。' : '此私聊没有打开接收端。';
  }
  $('runner-guide').textContent = receiver ? '请核对工作区和权限。'
    : ready ? '在已绑定的 DSH 会话输入 /qx-handoff receive，再回这里刷新。' : '打开接收端不会派发任务。';
  $('runner-proposal').textContent = draft
    ? draft.title + '\n' + draft.summary : '在桌面私聊里，请千星拟一项工程委托。';
  $('runner-proposal').classList.toggle('has-draft', Boolean(draft));
  if (latest !== undefined) paintRunnerLatest(latest);
  dispatchPreview = canDispatch ? { id: draft.id, key: receiver.key } : null;
  $('runner-dispatch').disabled = !canDispatch;
  $('runner-dispatch').classList.toggle('primary', canDispatch);
  paintRunnerProject(project, receiver);
}

async function previewDispatch() {
  clearDispatch();
  const { result } = await scoped('connections', 'dispatchView');
  paintDispatch(result);
  if (result.receiver === undefined) closeRunnerCredentials();
}

$('runner-detail').addEventListener('qx-pane-open', () => panelAction('runner-status', previewDispatch));
$('runner-refresh').onclick = () => panelAction('runner-status', previewDispatch);

$('runner-dispatch').onclick = () => panelAction('runner-status', async () => {
  if (!dispatchPreview) return;
  const selected = dispatchPreview;
  const project = activeProject;
  clearDispatch();
  $('runner-id').value = selected.id;
  $('runner-confirm-control').checked = false;
  const { result } = await scoped('connections', 'dispatch', { ...selected, confirmOwner: true });
  paintDispatch({ receiver: null, latest: result, project });
  showRunnerReceipt(result);
});

$('runner-project-approve').onclick = () => panelAction('runner-status', async () => {
  if (!projectPreview) return;
  await scoped('connections', 'approveProject', { key: projectPreview, confirmOwner: true });
  invalidateLocalProjectView();
  await previewDispatch();
});

$('runner-project-stop').onclick = () => panelAction('runner-status', async () => {
  if (!activeProject) return;
  await scoped('connections', 'revokeProject', { key: activeProject.key, confirmOwner: true });
  invalidateLocalProjectView();
  await previewDispatch();
});

function editRunnerProject(note, share = false) {
  return panelAction('runner-status', async () => {
    if (!activeProject) return;
    const { key, revision } = activeProject;
    const args = { key, revision, note, share, confirmOwner: true };
    const { result } = await scoped('connections', 'editProject', args);
    invalidateLocalProjectView();
    paintRunnerProject(result, null);
  });
}

$('runner-project-form').onsubmit = (e) => {
  e.preventDefault();
  editRunnerProject($('runner-project-note').value.trim(), e.submitter === $('runner-project-share'));
};

$('runner-project-withdraw').onclick = () => editRunnerProject(null);

$('runner-start').onclick = () => panelAction('runner-status', async () => {
  const { result } = await scoped('connections', 'startRunner', { confirmRunner: true });
  paintDispatch({ receiver: null });
  $('runner-key').textContent = [
    'QX_DSH_HANDOFF_URL=' + result.url,
    'QX_DSH_HANDOFF_TOKEN=' + result.token,
    'QX_DSH_HANDOFF_SESSION=目标工程会话 ID',
    '独立 CLI 变量：QX_RUNNER_URL 和 QX_RUNNER_TOKEN',
  ].join('\n');
  $('runner-key').hidden = false;
  $('runner-credentials').hidden = false;
}, '接收端已开启。没有派发任务。');

$('runner-stop').onclick = () => panelAction('runner-status', async () => {
  await scoped('connections', 'stopRunner');
  invalidateLocalProjectView();
  paintDispatch({});
  closeRunnerCredentials();
}, '接收端已停止。');

function openRunner() {
  openSection('preferences', 'runner');
}
$('go-runner').onclick = openRunner;

let runnerDraft = null;

$('runner-task').oninput = () => {
  runnerDraft = null;
};

$('runner-task').onsubmit = (e) => {
  e.preventDefault();
  panelAction('runner-status', async () => {
    // 先生成回执号；同一草稿丢失应答后可查询或原号重试。
    runnerDraft ??= crypto.randomUUID();
    $('runner-id').value = runnerDraft;
    $('runner-confirm-control').checked = false;
    const args = { id: runnerDraft, title: $('runner-title').value, summary: $('runner-brief').value };
    const { result } = await scoped('connections', 'submit', args);
    runnerDraft = null;
    $('runner-task').reset();
    showRunnerReceipt(result);
  });
};

function runnerReceiptText(result) {
  const names = {
    queued: '已入队，等待 DSH 领取',
    claimed: 'DSH 已领取，尚无处理结果',
    cancelled: '未领取已取消',
    uncertain: '结果未知，不自动重派',
    completed: '执行端已回传',
    succeeded: '执行端报告成功',
    failed: '执行端报告失败',
  };
  return result ? names[result.status] ?? result.status : '没有这条回执。';
}

function showRunnerReceipt(result) {
  if (result?.id === $('runner-latest').dataset.taskId) paintRunnerLatest(result);
  const receipt = $('runner-status');
  const summary = result?.resultSummary ? '。DSH 回执：' + result.resultSummary : '';
  receipt.textContent = runnerReceiptText(result) + summary;
  receipt.scrollIntoView({ block: 'nearest' });
}

$('runner-check').onsubmit = (e) => {
  e.preventDefault();
  panelAction('runner-status', async () => {
    const { result } = await scoped('connections', 'receipt', { id: $('runner-id').value });
    showRunnerReceipt(result);
  });
};

$('runner-id').oninput = () => {
  $('runner-confirm-control').checked = false;
  $('runner-status').textContent = '';
};

for (const [buttonId, action] of [['runner-cancel-task', 'cancel'], ['runner-freeze-task', 'markUncertain']]) {
  $(buttonId).onclick = () => panelAction('runner-status', async () => {
    if (!$('runner-confirm-control').checked) throw Error('请先核对回执编号，再勾选明确确认。');
    $('runner-confirm-control').checked = false;
    const { result } = await scoped('connections', action, { id: $('runner-id').value, confirmOwner: true });
    showRunnerReceipt(result);
  });
}

if (location.hash === '#dsh') openRunner();
if (location.hash === '#memory-quotes') openSection('memory', 'quotes');
if (location.hash === '#settings-search') openSection('preferences', 'search');
if (location.hash === '#novel') openNovel();
if (location.hash === '#specialties') document.querySelector('[data-view=specialties]').click();
