/** 千星本机生活面板：渲染作息/约定/记忆/作品等视图，并把桌面操作转发到 ./world 等本机接口。 */

import { $, label, control, empty, api, hasHome } from './life-page-ui.js';
import { openStudio, closeStudio, showFeatureSettings } from './studio-ui.js';
import { createPrivatePanel } from './private-ui.js';
import { createCapabilityPanel } from './registry-ui.js';
import { thoughtPane } from './thought-ui.js';
import { mountDispatchPanel } from './dispatch-ui.js';

function cstMinute(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(value)) return null;
  const at = Date.parse(value + ':00+08:00');
  if (!Number.isFinite(at)) return null;
  const local = new Date(at + 8 * 3600000).toISOString().slice(0, 16);
  return local === value ? at : null;
}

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

const wakeModeNames = {
  wake: '到期自主唤醒',
  remind: '到期唤醒并提醒',
  record: '仅记录日程',
};

const wakeStatusNames = {
  running: '正在唤醒执行',
  completed: '已完成自主唤醒',
  quiet: '已唤醒（自主保持安静）',
  delivered: '已唤醒并送达提醒',
  failed: '唤醒执行失败',
  unknown: '唤醒结果未确认（未知）',
  skipped: '状态已变化，已跳过',
};

const notifyStatusNames = {
  none: '未外发通知',
  delivered: '已送达',
  failed: '通知未送达',
  unknown: '送达未确认',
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
  'wake-completed': '完成自主唤醒',
  'wake-quiet': '自主唤醒后保持安静',
  'wake-delivered': '到点提醒已送达',
  'wake-failed': '自主唤醒失败',
  'wake-unknown': '自主唤醒结果未确认',
  'wake-skipped': '唤醒前已取消或改期',
  ...reviewOutcomes,
};

let worldRequest = 0;
let worldLoaded = false;
let writing = false;
let policyRev = null;
let editing = null;
let agendaSession = null;
let editSession = null;
let view = 'today';

const thoughts = thoughtPane($('view-thoughts'));
const policyForm = $('policy-form');
policyForm.inert = true;

function time(at, zone = 'Asia/Shanghai', full = false) {
  if (!Number.isFinite(at)) return '暂无时间';
  const monthDay = full ? { month: 'long', day: 'numeric' } : {};
  const options = { timeZone: zone, ...monthDay, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  return new Intl.DateTimeFormat('zh-CN', options).format(at);
}

function localInput(at) {
  return new Date(at + 8 * 3600000).toISOString().slice(0, 16);
}

function agendaStatus(item) {
  if (reviewOutcomes[item.actionOutcome]) return reviewOutcomes[item.actionOutcome];
  if (item.nextAction) {
    if (item.state === 'missed') return '已错过，未整理回顾';
    return item.state === 'due' ? '已到期，等待整理活动回顾' : '到期自动整理活动回顾';
  }
  if (item.lastWake) return wakeStatusNames[item.lastWake.status] ?? item.lastWake.status;
  return stateNames[item.state] ?? item.state;
}

function wakeSummaryLine(item, zone) {
  const sourceLabel = item.source === 'owner' ? '千夏的约定' : '千星自己的计划';
  const modeLabel = wakeModeNames[item.wakeMode ?? 'record'] ?? '仅记录日程';
  const parts = [time(item.dueAt, zone, true), zone, sourceLabel, modeLabel];
  if (item.lastWake) {
    const notifyText = notifyStatusNames[item.lastWake.notifyStatus] ?? item.lastWake.notifyStatus;
    const when = time(item.lastWake.finishedAt ?? item.lastWake.startedAt, zone, true);
    const detail = item.lastWake.error || item.lastWake.summary || '';
    parts.push(`上次唤醒：${when}（${notifyText}${detail ? ' · ' + detail : ''}）`);
  } else if (item.state === 'due' || item.state === 'missed') {
    parts.push('上次唤醒：未知（无唤醒回执）');
  }
  return parts.join(' · ');
}

function renderAgenda(world, zone, session) {
  const agenda = $('agenda');
  agenda.replaceChildren();
  const pending = world.activities.filter((a) => ['scheduled', 'due', 'missed'].includes(a.state));
  const recentWoken = world.activities.filter((a) => a.state === 'completed' && a.lastWake).slice(0, 6);
  const shown = [...pending, ...recentWoken];
  if (!shown.length) empty(agenda, '暂无约定。可以直接在对话里说，也可以从这里添加。');
  for (const item of shown) {
    const li = document.createElement('li');
    const row = document.createElement('div');
    row.className = 'row-text';
    row.append(label('strong', item.title), label('span', agendaStatus(item), 'badge'));
    const actions = document.createElement('div');
    if (['scheduled', 'due', 'missed'].includes(item.state)) {
      if (!item.actionOutcome) actions.append(control('修改', () => edit(item)));
      actions.append(control('取消', () => perform({ action: 'cancel', id: item.id, rev: item.rev })));
      if (!item.nextAction && (item.state === 'due' || item.state === 'missed')) {
        const completed = { action: 'complete', id: item.id, rev: item.rev, session };
        actions.prepend(control('确认完成', () => perform(completed)));
      }
    }
    li.append(row, label('p', wakeSummaryLine(item, zone), 'meta'), actions);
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

function schedulerDescription(scheduler, zone) {
  let summary;
  if (scheduler.state === 'retrying') {
    summary = `自动生活本轮未完成，将在 ${time(scheduler.retryAt, zone)} 重试。`;
  } else if (scheduler.state === 'executing') {
    summary = '自动生活正在检查到期事项。';
  } else if (scheduler.state === 'stopped') {
    summary = '自动生活已停止，不再执行定时检查。';
  } else if (scheduler.nextRunAt === null) {
    summary = '自动生活运行正常，目前没有待执行的定时检查。';
  } else {
    summary = `自动生活运行正常，下次检查：${time(scheduler.nextRunAt, zone)}。`;
  }
  if (!scheduler.lastFailure) return summary;
  return `${summary} 最近一次失败：${time(scheduler.lastFailure.at, zone)} · ${scheduler.lastFailure.message}`;
}

function render(payload) {
  const { world, session, scheduler } = payload;
  const zone = world.timeZone;
  const quiet = world.state === 'quiet';
  const paused = world.state === 'paused';
  const dayFormat = new Intl.DateTimeFormat('en', {
    timeZone: zone, month: 'numeric', day: 'numeric', weekday: 'short',
  });
  const parts = Object.fromEntries(dayFormat.formatToParts(world.now).map(({ type, value }) => [type, value]));
  const weekdays = { Sun: '日', Mon: '一', Tue: '二', Wed: '三', Thu: '四', Fri: '五', Sat: '六' };
  $('day').textContent = parts.month + '月' + parts.day + '日星期' + weekdays[parts.weekday];
  const modeLabel = { quiet: '勿扰中', paused: '已暂停' }[world.state] ?? '本机生活';
  $('mode').textContent = { retrying: '等待重试', stopped: '已停止', executing: '正在检查' }[scheduler.state] ?? modeLabel;
  $('scheduler-detail').textContent = schedulerDescription(scheduler, zone);
  const active = world.activities.find((a) => a.state === 'due');
  $('current-state').textContent = active ? '约定到期' : { quiet: '休息', paused: '暂停' }[world.state] ?? '等待';
  const idleNow = quiet ? '正在安静时段' : paused ? '自动生活已暂停' : '现在没有到期约定';
  $('current').textContent = active ? active.title : idleNow;
  const lastWakeText = world.lastWake
    ? `上次唤醒：${time(world.lastWake.finishedAt ?? world.lastWake.startedAt, zone, true)} · ` +
      `${wakeStatusNames[world.lastWake.status] ?? world.lastWake.status}` +
      `${world.lastWake.error ? '（' + world.lastWake.error + '）' : ''}`
    : '';
  const nextBase = world.nextAt === null
    ? '有新约定时会更新这里。' : time(world.nextAt, zone, true) + ' · 下一次唤醒检查（' + zone + '）';
  $('next').textContent = lastWakeText ? `${nextBase} | ${lastWakeText}` : nextBase;
  let roomMood = '小屋亮着，暂时没有到期约定。';
  if (quiet) roomMood = '小屋处在安静时段。';
  else if (paused) roomMood = '小屋待机中。';
  else if (active) roomMood = '现在有一项约定到期。';
  $('room-now').textContent = roomMood + '  ' + time(world.now, zone);
  agendaSession = session;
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
  worldLoaded = true;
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
    if (!worldLoaded) {
      $('day').textContent = '暂未同步时间';
      $('current-state').textContent = '未能同步';
      $('current').textContent = '暂时未能打开生活档案，请点击刷新重试。';
    }
  } finally {
    if (form) form.inert = false;
    if (request === worldRequest) writing = false;
  }
}

function edit(item = null) {
  editing = item;
  editSession = agendaSession;
  $('plan-form').hidden = false;
  $('plan-title').value = item?.title ?? '';
  $('plan-time').value = localInput(item?.dueAt ?? Date.now() + 3600000);
  $('plan-next-action').value = item?.nextAction ?? (item?.wakeMode && item.wakeMode !== 'record' ? item.wakeMode : '');
  $('plan-next-action').disabled = Boolean(item?.nextAction);
  if ($('plan-note')) $('plan-note').value = item?.note ?? '';
  $('plan-title').focus();
}

function closeEdit() {
  editing = null;
  editSession = null;
  $('plan-form').hidden = true;
}

$('plan-form').onsubmit = (e) => {
  e.preventDefault();
  const dueAt = cstMinute($('plan-time').value);
  if (dueAt === null) {
    $('feedback').textContent = '请检查约定时间。';
    return;
  }
  const choice = $('plan-next-action').value;
  const note = ($('plan-note')?.value ?? '').trim();
  const wakeMode = choice === 'wake' || choice === 'remind' ? choice : 'record';
  const nextAction = choice === 'world-review' ? 'world-review' : undefined;
  const extra = editing
    ? { id: editing.id, rev: editing.rev, wakeMode, ...(note ? { note } : {}) }
    : { ...(nextAction ? { nextAction } : { wakeMode }), ...(note ? { note } : {}) };
  perform({
    action: editing ? 'reschedule' : 'plan', session: editSession,
    title: $('plan-title').value, dueAt, ...extra,
  });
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

const openNovel = () => selectView(document.querySelector('[data-view="specialties"]'), 'novel');
$('go-novel').onclick = openNovel;

const jump = {
  search: () => document.querySelector('[data-view="specialties"]').click(),
  settings: () => openSection('preferences', 'daily'),
  cloud: () => openSection('preferences', 'search'),
  memory: () => document.querySelector('[data-view="memory"]').click(),
  diary: openDiarySettings,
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

async function openDiarySettings() {
  openSection('preferences', 'daily');
  const opened = preferences;
  if (!await opened || opened !== preferences || selectedSection.preferences !== 'daily') return;
  const heading = $('life-auto-title');
  heading.scrollIntoView({ block: 'start' });
  heading.focus({ preventScroll: true });
}

$('go-diary').onclick = openDiarySettings;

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

function selectView(tab, studioTab = 'search') {
  if (tab.dataset.view !== view) $('feedback').textContent = '';
  if (Object.hasOwn(selectedSection, view)) signalSection(view, 'qx-pane-close');
  if (view === 'preferences') closePreferences();
  if (view === 'specialties') closeStudio();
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
    const stage = $('room-stage');
    const pending = label('p', '正在连接房间…');
    stage.append(pending);
    void hasHome().then(active => {
      if (!pending.isConnected) return;
      if (active) {
        const studio = '/plugins/home/studio';
        if (location.hash === '#room') location.replace(studio);
        else location.assign(studio);
        return;
      }
      const frame = document.createElement('iframe');
      frame.title = 'World Room 千星小屋';
      frame.src = './room/room.html';
      pending.replaceWith(frame);
    }).catch(() => { pending.textContent = '暂时无法读取插件状态，请重新打开家。'; });
  }
  showFeatureSettings(view === 'capabilities');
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
  if (view === 'specialties') void openStudio(studioTab);
  else if (view === 'today' || view === 'room') perform(undefined, true);
}

for (const tab of document.querySelectorAll('[data-view]')) tab.onclick = () => selectView(tab);
if (location.hash === '#room') document.querySelector('[data-view=room]').click();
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

let preferences = null;
const resetDispatch = mountDispatchPanel({ $, label, control, empty, time, scoped, panelAction });

function closePreferences() {
  preferences = null;
  preferenceVisit++;
  resetDispatch();
  for (const prefix of ['planner', 'semantic']) {
    const panel = $(prefix + '-detail');
    panel.inert = false;
    for (const form of panel.querySelectorAll('form')) form.reset();
    $(prefix + '-status').textContent = '';
  }
  for (const id of ['planner-rows', 'planner-model', 'semantic-rows', 'semantic-embed', 'semantic-rerank']) {
    $(id).replaceChildren();
  }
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

function selectOptions(el, items, selected, emptyLabel = '未选择') {
  el.replaceChildren(new Option(emptyLabel, ''), ...items.map((item) => new Option(item.name, item.id)));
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

const openRunner = () => openSection('preferences', 'runner');
$('go-runner').onclick = openRunner;

if (location.hash === '#dsh') openRunner();
if (location.hash === '#memory-quotes') openSection('memory', 'quotes');
if (location.hash === '#settings-search') openSection('preferences', 'search');
if (location.hash === '#novel') openNovel();
if (location.hash === '#specialties') document.querySelector('[data-view=specialties]').click();
if (location.hash === '#journal' || location.hash.startsWith('#journal-day=')) {
  document.querySelector('[data-view=journal]').click();
  if (location.hash.startsWith('#journal-day=')) {
    const targetDay = decodeURIComponent(location.hash.slice('#journal-day='.length));
    $('feedback').textContent = '已打开日记页（定位日期：' + targetDay + '）。';
  }
}
