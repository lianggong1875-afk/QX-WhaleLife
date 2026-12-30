/** 桌面私聊记忆、云端同步、日记设置与档案导入前端面板；连续性子面板委托 continuity-ui 与 continuity-tools-ui。 */
import { mountContinuityTools } from './continuity-tools-ui.js';
import { createContinuityPanel } from './continuity-ui.js';
import { renderPageButtons } from './pager-ui.js';

const PRIVATE_KINDS = {
  identity: '身份',
  relationship: '关系',
  preference: '偏好',
  state: '近期状态',
  commitment: '约定',
  history: '共同经历',
  event: '事件',
  experience: '经历',
  activity: '活动',
  interest: '兴趣',
  diary: '日记',
  count: '资料概况',
  reference: '笔记',
  letter: '信件',
};

const RECALL_PATHS = {
  local: '本机记忆检索',
  semantic: '语义排序',
  workspace: '工作区摘录',
  life: '生活记录',
  summary: '状态说明',
};

const STATUS_NAMES = {
  current: '现行',
  candidate: '待确认',
  superseded: '已替代',
  expired: '已过期',
  withdrawn: '已撤回',
  rejected: '未启用',
  future: '未生效',
};

const DIARY_STATE_MESSAGES = {
  saved: '已写入今天的回顾。',
  uncertain: '本次未保存，可以重新生成。',
  paused: '自动生活已暂停。',
  'in-progress': '今天的日记正在生成，请稍候。',
  'daily-budget-used': '今天已有一则保存的日记。',
  'reselect-model': '日记模型不可用，请重新选择。',
  'no-evidence': '还没有可供回顾的记录。',
  'disabled-or-not-due': '日记未开启，或尚未到回顾时间。',
};

// 后台只上送失败分类和供应商计量，不把原始错误、隐藏推理或私人正文带到界面。
const DIARY_FAILURE_MESSAGES = {
  output_budget_exhausted: '模型已消耗全部输出预算，未返回日记正文。',
  truncated_reply: '模型输出达到长度上限，日记没有写完，未保存。',
  empty_reply: '模型没有返回可保存的日记正文。',
  unexpected_tool_call: '模型返回了工具调用，而不是日记正文。',
  provider_stopped: '模型提前停止了本次生成，未保存。',
  timeout: '模型请求超时，未保存。',
  rate_limited: '模型服务正在限流，稍后可以重新生成。',
  provider_error: '模型服务返回错误，未保存。',
  network_error: '未能连接模型服务，未保存。',
  request_rejected: '模型服务拒绝了本次请求，请检查模型设置。',
  unsafe_output: '正文包含不适合保存的敏感信息，未保存。',
  configuration_changed: '模型或设置已变更，本次结果未保存，可以重新生成。',
  cancelled: '本次生成已取消，未保存，可以重新生成。',
  capture_changed: '参考资料在生成期间已变化，本次未保存，可以重新生成。',
  interrupted: '参考资料或生活状态已变化，本次未保存，可以重新生成。',
  storage_failed: '日记已生成，但未能写入本机存储。',
};

const diaryFailureMessage = (failure, fallback = '本次未保存，可以重新生成。') =>
  DIARY_FAILURE_MESSAGES[failure?.code] || fallback;

const privateKindText = (kind) => (Object.hasOwn(PRIVATE_KINDS, kind) ? PRIVATE_KINDS[kind] : '其他');

function formatPrivateDate(value) {
  if (!Number.isFinite(value)) return '';
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '';
}

function provenanceText({ source, file, line }) {
  const location = file && file !== source ? file : '';
  const lineLabel = Number.isSafeInteger(line) && line > 0 ? '第 ' + line + ' 行' : '';
  return [source ? '来源：' + source : '', location, lineLabel].filter(Boolean).join(' · ');
}

function setStatusMessage($, id, text, error = false) {
  const element = $(id);
  element.textContent = text;
  element.dataset.state = error ? 'error' : 'status';
}

function bindFolderPicker(button, current, selected, failed) {
  const picker = window.chrome?.webview;
  if (!picker) return () => {};
  const ticket = () => crypto.randomUUID().replaceAll('-', '');
  const probe = ticket();
  let pending = null;
  const reset = () => {
    pending = null;
    button.disabled = false;
  };
  button.onclick = () => {
    const scope = current();
    if (!scope || pending) return;
    pending = { scope, request: ticket() };
    button.disabled = true;
    try {
      picker.postMessage('qx.workspace.choose:' + pending.request);
    } catch {
      reset();
      failed();
    }
  };
  picker.addEventListener('message', ({ data }) => {
    if (data?.type === 'qx.workspace.available' && data.request === probe) {
      button.hidden = false;
      return;
    }
    if (data?.type !== 'qx.workspace.folder' || !pending || pending.request !== data.request) return;
    const same = pending.scope === current();
    reset();
    if (!same) return;
    if (typeof data.directory === 'string') selected(data.directory);
    else if (data.failed) failed();
  });
  try {
    picker.postMessage('qx.workspace.probe:' + probe);
  } catch {
    /* Older shells keep manual path. */
  }
  return reset;
}

const createPrivatePanelState = () => ({
  epoch: 0,
  previewNumber: 0,
  session: null,
  previewId: null,
  waitingOnly: false,
  sources: [],
  service: null,
  busy: false,
  pageOffset: 0,
  pageSize: 0,
  daily: null,
});

function requestPrivateAction(ctx, action, input = {}) {
  if (!ctx.state.session) throw Error('请先切换到千星的本机私聊，再刷新。');
  return ctx.api('private', { action, session: ctx.state.session, ...input });
}

function setPanelBusy(ctx, value) {
  const { $, state } = ctx;
  state.busy = value;
  for (const id of ['private-content', 'cloud-content', 'diary-personal']) {
    const pane = $(id);
    pane.setAttribute('aria-busy', String(value));
    pane.inert = value;
  }
  $('cloud-refresh').disabled = value;
  $('private-refresh').disabled = value;
}

async function runPanelJob(ctx, id, job) {
  if (ctx.state.busy || !ctx.state.session) return;
  const n = ctx.state.epoch;
  ctx.setBusy(true);
  try {
    await job(n);
  } catch (error) {
    if (ctx.active(n)) ctx.say(id, error.message || '暂时无法完成，请刷新后重试。', true);
  } finally {
    if (ctx.active(n)) ctx.setBusy(false);
  }
}

function memoryStateMessage(data) {
  if (data.recallPaused) return '资料还在。对话召回已暂停，可在设置里恢复。';
  if (data.memory.total) return '已连接本机记忆库。相关内容才会出现在对话里。';
  return '还没有迁入记忆。可以先查已挂载的工作区，或导入一批。';
}

const lifePermissionLabel = {
  'read-only': '仅可查看。可阅读自己的资料，不修改个人文件。',
  workspace: '工作区内修改。千星可整理自己的资料。',
  full: '完全权限。千星可使用本机已开放的能力。',
};
const lifePermissionMessage = permission => '当前：' + lifePermissionLabel[permission];
const savedLifePermissionMessage = permission => '已保存：' + lifePermissionLabel[permission];

const workspaceModeLabel = (mode) => ({ topic: '相关话题', explicit: '明确点名' }[mode] ?? '原清单');

function workspaceStatusMessage(workspace) {
  if (workspace?.status === '已挂载') {
    return '已挂载 ' + workspace.files + ' 份候选笔记 · ' + workspaceModeLabel(workspace.mode)
      + (workspace.partial ? ' · 部分目录未列出' : '');
  }
  return workspace?.status ?? '未核对';
}

const workspaceDirectoryMessage = (workspace) => (
  workspace?.directory ? '当前目录：' + workspace.directory : '选择一处只放生活笔记的文件夹。'
);

function pendingTitle(memory) {
  const pending = memory.candidates ?? [];
  return pending.length < memory.counts.candidate
    ? '等待确认 · ' + memory.counts.candidate + ' 条（显示最近 ' + pending.length + ' 条）'
    : '等待确认 · ' + memory.counts.candidate + ' 条';
}

const batchTitle = (batch) => (
  formatPrivateDate(batch.createdAt) + ' · ' + (batch.origin === 'owner-note' ? '手记' : batch.total + ' 条')
);

const hitTitle = (hit) => privateKindText(hit.kind) + ' · ' + (RECALL_PATHS[hit.path] ?? '参考资料');

function buildMemoryItem(item, canEdit, ctx) {
  const { label, control, active } = ctx;
  const li = document.createElement('li');
  const currentStatus = item.status === 'current' && item.expiresAt != null && item.expiresAt <= Date.now()
    ? 'expired'
    : item.status;
  let statusLabel = '';
  if (item.withdrawn) statusLabel = '已撤回';
  else if (Object.hasOwn(STATUS_NAMES, currentStatus)) statusLabel = STATUS_NAMES[currentStatus];
  const attributes = [
    privateKindText(item.kind),
    statusLabel,
    item.existing ? '已存在' : '',
    item.expiresAfterDays ? '有效 ' + item.expiresAfterDays + ' 天' : '',
    item.expiresAt ? '有效至 ' + formatPrivateDate(item.expiresAt) : '',
    provenanceText(item),
  ];
  li.append(label('p', item.text), label('p', attributes.filter(Boolean).join(' · '), 'meta'));
  if (canEdit && item.status === 'candidate') {
    li.append(
      control('确认这条记忆', () => ctx.revise(item.id, true)),
      control('不启用', () => ctx.revise(item.id, false)),
    );
  }
  if (!canEdit || !Number.isSafeInteger(item.version)) return li;
  if (currentStatus === 'current') {
    li.append(control('不再作为现行记忆', () => ctx.updateRecord(item, 'retire', '已标记为过往记录。')));
  }
  const history = document.createElement('details');
  const historyRows = document.createElement('ol');
  history.append(label('summary', '修订历史'), historyRows);
  history.addEventListener('toggle', () => {
    if (!history.open) return;
    void ctx.run('private-found', async (n) => {
      if (!ctx.state.session) return;
      const result = await ctx.api('continuity', {
        action: 'recordHistory',
        session: ctx.state.session,
        id: item.id,
      });
      if (!active(n)) return;
      historyRows.replaceChildren(...(result.history?.changes ?? []).map(
        (change) => label('li', (change.at ? formatPrivateDate(change.at) + ' · ' : '') + change.reason),
      ));
    });
  });
  li.append(history);
  if (currentStatus === 'current') {
    const edit = document.createElement('details');
    const form = document.createElement('form');
    const newText = document.createElement('textarea');
    const reason = document.createElement('input');
    form.className = 'form';
    newText.value = item.text;
    newText.maxLength = 2000;
    newText.required = true;
    newText.setAttribute('aria-label', '修正后的原文');
    reason.maxLength = 180;
    reason.placeholder = '修正原因（可不填）';
    reason.setAttribute('aria-label', '修正原因');
    form.append(newText, reason, label('button', '保存新版本'));
    edit.append(label('summary', '修正这条记录'), form);
    form.onsubmit = (event) => {
      event.preventDefault();
      void ctx.updateRecord(item, 'correct', '已保存新版本。旧结论仍可追溯。', {
        text: newText.value,
        reason: reason.value,
      });
    };
    li.append(edit);
  }
  if (item.canRestore) {
    li.append(control('恢复此结论', () => ctx.updateRecord(item, 'restore', '已经恢复。可再次查找确认。')));
  }
  return li;
}

function paintMemoryView(data, ctx) {
  const { $, state } = ctx;
  const memory = data.memory;
  const batches = $('private-batches');
  const hits = $('private-hits');
  $('memory-total').textContent = memory.total;
  $('memory-active').textContent = data.recallPaused ? '已暂停' : memory.active;
  $('memory-pending').textContent = memory.counts.candidate;
  ctx.say('private-state', memoryStateMessage(data));
  const workspace = data.workspace;
  const permission = workspace?.permission ?? 'full';
  for (const input of $('life-permission-form').elements['life-permission']) {
    input.checked = input.value === permission;
  }
  ctx.say('life-permission-feedback', lifePermissionMessage(permission));
  const folder = ['topic', 'explicit'].includes(workspace?.mode);
  ctx.say('workspace-state', workspaceStatusMessage(workspace));
  ctx.say('workspace-current', workspaceDirectoryMessage(workspace));
  $('workspace-directory').value = folder ? workspace.directory : '';
  $('external-directory').value = workspace?.externalDirectory ?? '';
  $('workspace-mode').value = folder ? workspace.mode : 'explicit';
  $('workspace-list').hidden = workspace?.mode === 'list';
  $('workspace-off').hidden = workspace?.mode === 'off';
  const { items, offset, pageSize: size } = data.records;
  state.pageOffset = offset;
  state.pageSize = size;
  $('private-records').replaceChildren(...items.map((item) => ctx.memoryItem(item)));
  if (!items.length) {
    ctx.empty($('private-records'), '还没有已确认、在有效期内的记忆。待确认和旧记忆仍可在本机查找。');
  }
  $('private-pages').hidden = memory.active <= size;
  $('private-prev').disabled = !offset;
  $('private-next').disabled = offset + items.length >= memory.active;
  $('private-page').textContent = (offset + 1) + '–' + (offset + items.length) + ' / ' + memory.active;
  const pageNums = $('private-page-nums');
  if (pageNums && size > 0) {
    renderPageButtons(pageNums, {
      page: Math.floor(offset / size) + 1,
      totalPages: Math.max(1, Math.ceil(memory.active / size)),
      dotsClass: 'qx-pager-dots',
      datasetKey: 'pageTarget',
      valueForPage: p => String((p - 1) * size),
    });
  }
  ctx.say('private-page-error', '');
  batches.replaceChildren();
  hits.replaceChildren();
  const pending = memory.candidates ?? [];
  $('private-pending').hidden = !pending.length;
  $('private-pending-title').textContent = pendingTitle(memory);
  $('private-candidates').replaceChildren(...pending.map((item) => ctx.memoryItem(item, true)));
  for (const hit of data.hits ?? []) {
    const li = document.createElement('li');
    li.append(ctx.label('strong', hitTitle(hit)), ctx.label('p', provenanceText(hit) || '来源未注明', 'meta'));
    hits.append(li);
  }
  if (!hits.children.length) {
    ctx.empty(hits, '没有可显示的准备记录。当前会话可能没有匹配资料，或者尚未开始新一轮对话。');
  }
  for (const batch of memory.batches ?? []) {
    const li = document.createElement('li');
    li.append(ctx.label('strong', batchTitle(batch)));
    if (batch.withdrawnAt) {
      li.append(ctx.label('p', '已撤回 · ' + formatPrivateDate(batch.withdrawnAt), 'meta'));
    } else {
      li.append(ctx.control(
        batch.origin === 'owner-note' ? '撤回手记' : '撤回这批记忆',
        () => ctx.run('private-result', async (n) => {
          await ctx.request('retract', { batchId: batch.batchId });
          if (!ctx.active(n)) return;
          ctx.clearSearch();
          ctx.resetPreview();
          hits.replaceChildren();
          batches.replaceChildren();
          ctx.say('private-result', '已撤回，这一批不会再被召回。旧对话和已发出的请求不变。');
          await ctx.updateMemory(n);
        }),
      ));
    }
    batches.append(li);
  }
  if (!batches.children.length) ctx.empty(batches, '还没有迁入记录。');
}

function paintCloudForm(config, ctx) {
  const { $ } = ctx;
  ctx.state.service = config;
  const key = $('cloud-key');
  key.value = '';
  $('cloud-enabled').checked = config.enabled;
  $('cloud-base').value = config.baseUrl;
  key.placeholder = config.hasKey ? '密钥已保存，留空保持不变' : '填写所选服务的密钥';
  $('cloud-embed').value = config.embeddingModel;
  $('cloud-reranker').value = config.rerankModel;
  $('cloud-rerank').checked = config.rerank;
  $('cloud-auto').checked = config.autoSync;
  $('cloud-dimensions').value = config.dimensions;
  $('cloud-minutes').value = config.syncMinutes;
  $('cloud-limit').value = config.dailyLimit;
  $('cloud-state').textContent = config.enabled ? '已允许云端检索' : '云端检索已关闭';
  $('cloud-budget').textContent = `今日请求 ${config.usedToday} / ${config.dailyLimit}`;
  const last = config.lastSyncAt ? '上次同步：' + formatPrivateDate(config.lastSyncAt) : '尚未同步';
  const counts = config.coverage;
  $('cloud-progress').textContent =
    `适用 ${counts.eligible} 条记忆 · 排除 ${counts.excluded} 条。分块去重后已索引 ${config.indexed} 条，待索引 ${config.remaining} 条。${last}。`;
  const issues = [
    ['缺失', counts.missing],
    ['排队中', counts.pending],
    ['结果未知', counts.uncertain],
    ['损坏', counts.invalid],
    ['孤立', counts.orphan],
    ['撤回残留', counts.withdrawn],
    ['版本不符', counts.staleVersion],
    ['来源变化', counts.sourceChanged],
    ['定位悬空', counts.dangling + counts.unlocated],
    ['待关联', counts.unbound],
    ['仅含首段', counts.limited],
  ]
    .filter(([, count]) => count)
    .map(([title, count]) => title + ' ' + count);
  $('cloud-index-issues').textContent = issues.join(' · ');
  $('cloud-index-issues').hidden = !issues.length;
  $('cloud-upgrade').hidden = config.fullChunks === true;
  $('cloud-chunks').checked = false;
  $('cloud-alert').textContent = config.uncertain > 0
    ? '有结果未知的向量请求，重新同步可能重复计费。'
    : config.lastError || '';
  $('cloud-sync').textContent = config.uncertain > 0 ? '确认重试（可能重复计费）' : '立即同步';
  $('cloud-sync').disabled = !config.enabled;
  $('cloud-revoke').disabled = !(config.enabled || config.hasKey);
}

function readCloudSettings($, service) {
  const baseUrl = $('cloud-base').value.trim();
  const apiKey = $('cloud-key').value.trim();
  const enabled = $('cloud-enabled').checked;
  let address;
  try {
    address = new URL(baseUrl);
  } catch {
    throw Error('请填写完整的服务地址。');
  }
  const isLoopbackHttp = address.protocol === 'http:' && address.hostname === '127.0.0.1' && address.port;
  if (
    address.username
    || address.password
    || address.search
    || address.hash
    || !(address.protocol === 'https:' || isLoopbackHttp)
  ) {
    throw Error('请使用 HTTPS 地址或本机环回服务。密钥只能填写在 API Key 一栏。');
  }
  const changed = address.href.replace(/\/+$/u, '') !== service.baseUrl;
  if (!apiKey && ((service.hasKey && changed) || (enabled && address.protocol === 'https:' && !service.hasKey))) {
    throw Error(changed ? '切换服务请重新填写密钥，旧密钥不会转给新服务。' : '请先填写此服务的 API Key。');
  }
  const embeddingModel = $('cloud-embed').value.trim();
  const rerankModel = $('cloud-reranker').value.trim();
  if (![embeddingModel, rerankModel].every((model) => /^[A-Za-z0-9_][A-Za-z0-9/:._-]{0,159}$/u.test(model))) {
    throw Error('请核对向量和重排模型名称。');
  }
  return {
    enabled,
    baseUrl,
    embeddingModel,
    rerankModel,
    fullChunks: !!service.fullChunks || (enabled && $('cloud-chunks').checked),
    ...(apiKey ? { apiKey } : {}),
    dimensions: $('cloud-dimensions').valueAsNumber,
    syncMinutes: $('cloud-minutes').valueAsNumber,
    dailyLimit: $('cloud-limit').valueAsNumber,
    autoSync: $('cloud-auto').checked,
    rerank: $('cloud-rerank').checked,
  };
}

function paintLifeSettings(life, ctx) {
  const { $, state } = ctx;
  state.daily = life;
  $('private-life').hidden = !life;
  if (!life) return;
  $('life-auto-memory').checked = life.autoMemory;
  $('life-auto-diary').checked = life.enabled;
  $('life-pause-recall').checked = life.recallPaused;
  $('life-diary-time').value = life.dailyAt;
  const followLabel = life.modelMode === 'follow-main' && life.effectiveModelName
    ? `跟随千星主对话模型（当前：${life.effectiveModelName}）`
    : '跟随千星主对话模型';
  ctx.selectOptions($('life-diary-model'), life.models ?? [], life.modelId ?? '', followLabel);
  const unresolved = life.callsToday && ['uncertain', 'attempted'].includes(life.diaryAttempt?.status);
  const attempts = life.diaryAttemptsToday ?? life.callsToday;
  const parts = [attempts > 0 ? `今天已发起 ${attempts} 次生成。` : '今天还没有生成日记。'];
  if (life.modelMode === 'follow-main') {
    parts.push(`日记模型：跟随主模型（${life.effectiveModelName || '未配置'}）。`);
  } else if (life.modelId) {
    parts.push(`日记模型：独立绑定（${life.effectiveModelName || life.modelId}）。`);
  }
  if (life.nextScheduledAt) parts.push(`下次计划：${life.nextScheduledAt}。`);
  if (life.notesToday?.length) parts.push(`今日随手记：${life.notesToday.length} 条（不挡晚间成稿）。`);
  if (life.diaryGenerating) parts.push('正在生成，尚未保存。');
  else if (unresolved) parts.push(diaryFailureMessage(life.diaryFailure));
  else if (life.diaryAttempt?.status === 'saved') parts.push('今天已保存。');
  if (life.lastCheck) {
    const checkStatus = DIARY_STATE_MESSAGES[life.lastCheck.status] ?? life.lastCheck.status;
    const reasonText = life.lastCheck.reason
      ? (DIARY_FAILURE_MESSAGES[life.lastCheck.reason] ?? life.lastCheck.reason)
      : '';
    parts.push(`上次检查（${formatPrivateDate(life.lastCheck.at)}）：${checkStatus}${reasonText ? ' · ' + reasonText : ''}`);
  }
  if (life.enabled && life.modelReady === false) {
    parts.push(
      life.modelMode === 'follow-main'
        ? '当前千星主对话模型不可用，自动日记暂不执行。'
        : '独立绑定的日记模型配置已变化，自动日记不会执行；请重新选择或切为跟随主模型。',
    );
  }
  $('life-diary-usage').textContent = parts.join(' ');
  $('life-diary-now').disabled = !life.enabled || !life.diaryCanWrite;
  const last = life.latestDiary;
  $('life-diary-latest').hidden = !last;
  $('life-diary-text').textContent = last ? last.day + ' · ' + last.text : '';
}

const budgetInputs = {
  diary: 'budget-diary-tokens',
  memory: 'budget-memory-tokens',
  planner: 'budget-planner-tokens',
  thought: 'budget-thought-tokens',
};

function paintBudgetSettings(budget, ctx) {
  const { $, state } = ctx;
  state.budget = budget;
  for (const [task, id] of Object.entries(budgetInputs)) {
    const spec = budget.tasks[task];
    const input = $(id);
    input.value = spec.override ?? '';
    input.placeholder = spec.defaultOutputTokens === null
      ? '跟随模型服务'
      : '默认 ' + spec.defaultOutputTokens;
  }
}

function readBudgetSettings(ctx) {
  const { $, state } = ctx;
  const tasks = {};
  for (const [task, id] of Object.entries(budgetInputs)) {
    const spec = state.budget.tasks[task];
    const raw = $(id).value.trim();
    if (!raw) {
      tasks[task] = null;
      continue;
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < spec.min || value > spec.max) {
      throw Error(spec.label + '需为 ' + spec.min + ' 至 ' + spec.max + ' 的整数 token。');
    }
    tasks[task] = value;
  }
  return { revision: state.budget.revision, tasks };
}

function resetImportPreview(ctx) {
  const { $, state } = ctx;
  state.previewNumber++;
  state.previewId = null;
  state.waitingOnly = false;
  $('private-check').disabled = false;
  $('private-preview').hidden = true;
  $('private-confirm').hidden = true;
  $('private-confirm').disabled = true;
  for (const tag of ['private-rows', 'private-warnings', 'private-kinds']) {
    $(tag).replaceChildren();
  }
  $('private-inspect').open = false;
  $('private-issues').open = false;
  ctx.say('private-result', '');
}

function clearImportFiles(ctx) {
  const { $, state } = ctx;
  resetImportPreview(ctx);
  $('private-folder').value = '';
  $('private-files').value = '';
  state.sources = [];
  $('private-source-files').replaceChildren();
  $('private-file-review').hidden = false;
  $('private-selection').hidden = true;
}

function clearImportSearch(ctx) {
  const { $ } = ctx;
  $('private-query').value = '';
  $('private-results').replaceChildren();
  ctx.say('private-found', '');
}

function renderImportPreview(preview, ctx) {
  const { $, state } = ctx;
  const inserts = preview.pendingInsert ?? preview.total;
  const previewId = inserts > 0 && !preview.withdrawn && typeof preview.previewId === 'string'
    ? preview.previewId
    : null;
  state.previewId = previewId;
  $('private-preview').hidden = false;
  $('private-confirm').hidden = !previewId;
  $('private-confirm').disabled = !previewId;
  $('private-confirm').textContent = '确认导入 ' + inserts + ' 条';
  const counts = preview.counts;
  state.waitingOnly = counts.candidate > 0 && !counts.current;
  let summary = `共 ${preview.total} 条：${counts.current} 条现行，${counts.candidate} 条待确认，${counts.superseded} 条已替代。`;
  if (counts.expired) summary += '另有 ' + counts.expired + ' 条已过期。';
  $('private-summary').textContent = summary;
  $('private-kinds').replaceChildren(
    ...Object.entries(preview.kinds)
      .filter(([, count]) => count > 0)
      .map(([kind, count]) => ctx.label('span', privateKindText(kind) + ' ' + count, 'badge')),
  );
  $('private-rows').replaceChildren(...preview.items.map((item) => ctx.memoryItem(item)));
  $('private-inspect').hidden = !preview.items.length;
  const warnings = preview.warnings ?? [];
  const skipped = preview.skipped ?? [];
  $('private-issues').hidden = !warnings.length && !skipped.length;
  $('private-issue-summary').textContent = `${warnings.length} 条提示，${skipped.length} 项跳过`;
  $('private-issues').open = skipped.length > 0 && preview.total === 0;
  const issue = (prefix, row) => ctx.label(
    'li',
    [prefix, row.file, row.line ? '第 ' + row.line + ' 行' : '', row.message].filter(Boolean).join(' · '),
  );
  $('private-warnings').replaceChildren(
    ...warnings.map((row) => issue('提示', row)),
    ...skipped.map((row) => issue('跳过', row)),
  );
  $('private-notice').hidden = !previewId;
  if (preview.total && !inserts) {
    ctx.say('private-result', preview.withdrawn ? '这批记忆已撤回，未重新启用。' : '这批资料已存在，没有重复写入。');
    return;
  }
  const cloud = preview.semanticDestination
    ? '已开启云端检索，符合条件的记忆可同步到 ' + preview.semanticDestination + '。'
    : '';
  if (preview.total) ctx.say('private-result', '预览完成，尚未写入。' + cloud, false);
  else ctx.say('private-result', '没有识别到可迁入的记忆。请检查文件或重新选择。', true);
}

function pickedImportFiles(ctx) {
  const { $, state } = ctx;
  const indices = [...$('private-source-files').querySelectorAll('input:checked')]
    .map((input) => Number(input.value));
  $('private-file-summary').textContent = `已选 ${indices.length} / ${state.sources.length} 份资料 · 调整范围`;
  return indices.map((index) => state.sources[index]);
}

async function previewImportFiles(ctx) {
  const { $, state } = ctx;
  resetImportPreview(ctx);
  const chosen = pickedImportFiles(ctx);
  const rev = state.previewNumber;
  const n = state.epoch;
  const tooMany = '每批最多 24 份，传入本机的预览内容不能超过 2 MiB。请减选后重新预览。';
  const totalBytes = chosen.reduce((sum, source) => sum + source.file.size, 0);
  if (!chosen.length || chosen.length > 24 || totalBytes > 2 * 1024 * 1024) {
    const message = !chosen.length ? '没有自动勾选的记忆。请核对文件，勾选后点“重新预览”。' : tooMany;
    ctx.say('private-result', message, true);
    return;
  }
  const current = () => ctx.active(n) && rev === state.previewNumber;
  ctx.say('private-result', '正在本机识别记忆…');
  $('private-check').disabled = true;
  try {
    const files = [];
    for (const { file, name } of chosen) {
      if (!current()) return;
      const bytes = await file.arrayBuffer();
      files.push({ name, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) });
    }
    if (!current()) return;
    const payload = new TextEncoder().encode(JSON.stringify({ action: 'preview', session: state.session, files }));
    if (payload.length > 2 * 1024 * 1024) throw Error(tooMany);
    const preview = await ctx.request('preview', { files });
    if (current()) renderImportPreview(preview, ctx);
  } catch (error) {
    if (!current()) return;
    const message = error instanceof TypeError
      ? '请检查文件是否为 UTF-8，或检查本机连接后重试。'
      : error.message;
    ctx.say('private-result', message, true);
  } finally {
    if (current()) $('private-check').disabled = false;
  }
}

function selectImportFiles(input, ctx) {
  const { $, state } = ctx;
  const entries = [...input.files];
  if (!entries.length || state.busy || !state.session) return;
  clearImportFiles(ctx);
  // Never read an unrelated document, answer key or chat example by default.
  // An explicitly selected file still goes through a local-only preview.
  const folder = input.id === 'private-folder';
  const allow = /\.(?:jsonl|ndjson|json|txt|md|markdown)$/iu;
  const companion = /盲测|评分|题库|试题|验收|样例|样本|示例|报告|问题|提示词|计划书|交接|需求|\b(?:prompt|examples?|samples?|evaluation|rubric|tests?)\b/iu;
  const memory = /记忆|回忆|共同经历|关系|自我认识|偏好|约定|身份|近况|memory|memories|identity|history|preference/iu;
  const structured = /\.(?:jsonl|ndjson)$/iu;
  state.sources = entries
    .filter((file) => allow.test(file.name) && !/(^|\/)\./u.test(file.webkitRelativePath || file.name))
    .map((file) => ({
      file,
      name: file.webkitRelativePath || file.name,
      selected: !folder || (!companion.test(file.name) && (structured.test(file.name) || memory.test(file.name))),
    }));
  if (!state.sources.length) {
    ctx.say('private-result', '未找到可读取的记忆。支持 JSONL、NDJSON、JSON、TXT 或 Markdown。', true);
    return;
  }
  $('private-selection').hidden = false;
  const list = $('private-source-files');
  for (const [index, source] of state.sources.entries()) {
    const li = document.createElement('li');
    const row = ctx.label('label', '', 'check');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = String(index);
    box.checked = source.selected;
    box.onchange = () => {
      resetImportPreview(ctx);
      pickedImportFiles(ctx);
      ctx.say('private-result', '选择有变化，请重新预览。');
    };
    row.append(box, ctx.label('span', source.name));
    li.append(row);
    list.append(li);
  }
  void previewImportFiles(ctx);
}

function importReceiptMessage(receipt, pending) {
  const base = receipt.replayed ? '这批资料已导入，没有重复写入。' : '已导入 ' + receipt.inserted + ' 条。';
  return receipt.verified === true
    ? base + (pending ? '已放到「等待确认」，核对后再用于对话。' : '核对通过。')
    : base + '请刷新记忆，核对这批资料的状态。';
}

const existingNoteMessage = (withdrawn) => (
  withdrawn ? '这条记忆已撤回，没有重新启用。' : '这条记忆已存在，没有重复写入。'
);

const savedNoteMessage = (inUse) => (inUse ? '已记下，可用于私人对话。' : '已保存为待确认记忆。');

function searchResultMessage(memoryCount, noteCount, workspace) {
  if (memoryCount + noteCount) {
    return '找到 ' + memoryCount + ' 条已迁记忆、' + noteCount + ' 条工作区摘录。';
  }
  let message = '这次没有找到对应内容。可换一个关键词。';
  if (workspace?.status === '未挂载') message += ' 工作区笔记尚未挂载。';
  return message;
}

function workspaceSavedMessage(mode) {
  if (mode === 'off') return '工作区已关闭。';
  return mode === 'list' ? '已切回原文件清单。' : '目录已保存。可在下方用关键词试查。';
}

function emptyJournalMessage(before, enabled) {
  if (before) return '没有更早的日记。';
  return enabled ? '还没有留下日记。' : '还没有开启自动日记。';
}

async function showJournalEntries(n, before, ctx) {
  const { $, api, state } = ctx;
  const data = await api('private', {
    action: 'read',
    view: 'journal',
    ...(state.session ? { session: state.session } : {}),
    ...(before ? { before } : {}),
  });
  if (!ctx.active(n)) return;
  state.session = data.session;
  const { entries, enabled, nextBefore } = data.life;
  const rows = $('diary-personal-entries');
  rows.replaceChildren();
  if (!entries.length) ctx.empty(rows, emptyJournalMessage(before, enabled));
  for (const { day, text } of entries) {
    const li = document.createElement('li');
    const withdraw = ctx.control('撤回', () => ctx.run('diary-personal-status', async (current) => {
      await ctx.request('diaryWithdraw', { day });
      if (!ctx.active(current)) return;
      ctx.say('diary-personal-status', '已撤回 ' + day + ' 的日记。');
      await showJournalEntries(current, before, ctx);
    }));
    withdraw.setAttribute('aria-label', '撤回 ' + day + ' 的日记');
    li.append(ctx.label('strong', day), ctx.label('p', text), withdraw);
    rows.append(li);
  }
  const latest = $('diary-latest');
  const older = $('diary-older');
  latest.hidden = !before;
  older.hidden = !nextBefore;
  latest.onclick = () => ctx.run('diary-personal-status', (current) => showJournalEntries(current, null, ctx));
  older.onclick = () => ctx.run('diary-personal-status', (current) => showJournalEntries(current, nextBefore, ctx));
  $('diary-personal').hidden = false;
}

function releasePanel(ctx) {
  const { $, state } = ctx;
  state.epoch++;
  state.busy = false;
  state.session = null;
  state.service = null;
  $('cloud-key').value = '';
  ctx.clearFiles();
  ctx.clearSearch();
  $('private-note-form').reset();
  ctx.say('private-note-status', '');
  ctx.continuityPanel.reset();
  ctx.continuityTools.reset();
  $('workspace-form').reset();
  $('life-permission-form').reset();
  $('external-directory-form').reset();
  ctx.say('external-directory-feedback', '');
  ctx.resetWorkspacePicker();
  for (const id of ['workspace-state', 'workspace-current', 'workspace-feedback']) {
    ctx.say(id, '');
  }
  ctx.say('life-permission-feedback', '');
  $('private-hits').replaceChildren();
  $('private-batches').replaceChildren();
  $('private-records').replaceChildren();
  $('private-pages').hidden = true;
  state.pageOffset = 0;
  state.pageSize = 0;
  ctx.say('private-page-error', '');
  $('private-pending').hidden = true;
  $('private-candidates').replaceChildren();
  $('diary-personal').hidden = true;
  $('diary-personal').inert = false;
  $('diary-personal-entries').replaceChildren();
  ctx.say('diary-personal-status', '');
  $('private-content').hidden = true;
  $('cloud-content').hidden = true;
  $('private-life').hidden = true;
  $('cloud-form').reset();
  ctx.say('cloud-status', '');
  state.daily = null;
  $('life-auto-form').reset();
  $('life-diary-text').textContent = '';
  $('life-diary-latest').open = false;
  $('life-diary-model').replaceChildren();
  ctx.say('life-auto-status', '');
  state.budget = null;
  $('model-budget-form').reset();
  ctx.say('model-budget-status', '');
  $('private-sources').open = false;
  $('cloud-key').placeholder = '';
  $('cloud-alert').textContent = '';
}

async function activatePrivatePanel(ctx, target, legacyOpening) {
  const { $, state } = ctx;
  releasePanel(ctx);
  if (target === 'journal') {
    const rev = state.epoch;
    try {
      await ctx.showJournal(rev);
    } catch (error) {
      if (ctx.active(rev) && error.status !== 404) {
        ctx.say('feedback', '私人日记读取失败：' + error.message, true);
      }
    }
    return;
  }
  const where = {
    memory: 'private-state',
    preferences: 'cloud-availability',
    capabilities: 'capability-diary-state',
  }[target];
  if (!where) return;
  const n = state.epoch;
  const mem = target === 'memory';
  ctx.say(where, target === 'capabilities' ? '正在读取日记开关…' : '正在读取私人设置…');
  ctx.setBusy(true);
  try {
    const opened = mem ? await legacyOpening : null;
    if (!ctx.active(n)) return;
    if (opened?.trial) {
      ctx.say(where, '试迁目录只显示独立账本，不会转为正式私人记忆。');
      return;
    }
    const data = await ctx.api('private', {
      action: 'read',
      view: target,
      ...(mem ? { session: opened.session } : {}),
    });
    if (!ctx.active(n)) return;
    if (!data.available || !data.session || data.mode !== 'private') {
      throw Error('当前窗口不是千星的正式私人环境。请先切换到千星的桌面私聊。');
    }
    if (target === 'capabilities') {
      ctx.say(where, data.diaryEnabled ? '开关已开启' : '开关已关闭');
      return;
    }
    state.session = data.session;
    if (mem) {
      ctx.paintMemory(data);
      $('private-content').hidden = false;
      ctx.memoryReady();
    } else {
      ctx.paintCloud(data.semantic);
      ctx.paintLife(data.life);
      if (data.budget) ctx.paintBudget(data.budget);
      $('cloud-content').hidden = false;
      ctx.say(where, '');
    }
    return state.session;
  } catch (error) {
    if (ctx.active(n)) ctx.say(where, error.message || '请先打开千星的桌面私聊，再刷新。', true);
    if (error.status === 403 || error.status === 409) return null;
  } finally {
    if (ctx.active(n)) ctx.setBusy(false);
  }
}

function mountMemoryPanel(panel) {
  const { $, state } = panel;
  panel.updateMemory = async (n) => {
    try {
      const data = await panel.request('read', { view: 'memory', offset: state.pageOffset });
      if (panel.active(n)) panel.paintMemory(data);
    } catch {
      if (panel.active(n)) panel.say('private-state', '列表暂未刷新。请点“刷新记忆”核对最新状态。', true);
    }
  };
  panel.paintMemory = (data) => paintMemoryView(data, panel);
  panel.revise = (id, approved) => panel.run('private-result', async (n) => {
    await panel.request('review', { id, approved });
    if (!panel.active(n)) return;
    panel.clearSearch();
    panel.resetPreview();
    $('private-candidates').replaceChildren();
    panel.say('private-result', approved ? '已确认，可用于私人对话。' : '已保留记录，不用于对话。');
    await panel.updateMemory(n);
  });
  panel.updateRecord = (item, action, message, changes = {}) => panel.run('private-found', async (n) => {
    await panel.api('continuity', {
      action,
      session: state.session,
      id: item.id,
      expectedVersion: item.version,
      ...changes,
    });
    if (!panel.active(n)) return;
    panel.resetPreview();
    $('private-results').replaceChildren();
    panel.say('private-found', message);
    await panel.updateMemory(n);
  });
  const showPage = (offset) => panel.run('private-page-error', async (n) => {
    const data = await panel.request('read', { view: 'memory', offset });
    if (!panel.active(n)) return;
    panel.paintMemory(data);
    $('private-records').scrollTop = 0;
  });
  $('private-prev').onclick = () => showPage(state.pageOffset - state.pageSize);
  $('private-next').onclick = () => showPage(state.pageOffset + state.pageSize);
  const pageNumsEl = $('private-page-nums');
  if (pageNumsEl) {
    pageNumsEl.onclick = (event) => {
      const btn = event.target?.closest?.('button[data-page-target]');
      if (!btn || btn.getAttribute('aria-current') === 'page') return;
      const targetOffset = Number(btn.dataset.pageTarget);
      if (Number.isSafeInteger(targetOffset) && targetOffset >= 0) showPage(targetOffset);
    };
  }
  const setWorkspace = (mode) => panel.run('workspace-feedback', async (n) => {
    const directory = $('workspace-directory').value.trim().replace(/^"(.+)"$/u, '$1');
    const extra = ['topic', 'explicit'].includes(mode) ? { directory } : {};
    await panel.request('workspace', { mode, ...extra });
    if (!panel.active(n)) return;
    panel.clearSearch();
    await panel.updateMemory(n);
    if (!panel.active(n)) return;
    panel.say('workspace-feedback', workspaceSavedMessage(mode));
  });
  panel.resetWorkspacePicker = bindFolderPicker(
    $('workspace-choose'),
    () => (state.session && !state.busy ? state.session + ':' + state.epoch : null),
    (directory) => {
      $('workspace-directory').value = directory;
      panel.say('workspace-feedback', '已选目录，点“使用此目录”保存。');
    },
    () => panel.say('workspace-feedback', '打不开目录选择器，可以直接粘贴路径。', true),
  );
  $('workspace-form').onsubmit = (event) => {
    event.preventDefault();
    void setWorkspace($('workspace-mode').value);
  };
  $('workspace-list').onclick = () => {
    void setWorkspace('list');
  };
  $('workspace-off').onclick = () => {
    void setWorkspace('off');
  };
  $('external-directory-form').onsubmit = event => {
    event.preventDefault();
    const directory = $('external-directory').value.trim();
    void panel.run('external-directory-feedback', async n => {
      await panel.request('externalDirectory', { directory });
      if (!panel.active(n)) return;
      await panel.updateMemory(n);
      if (panel.active(n)) {
        panel.say('external-directory-feedback', directory ? '已保存外部目录。' : '已解除外部目录。');
      }
    });
  };
  const setLifePermission = (permission) => panel.run('life-permission-feedback', async (n) => {
    const saved = await panel.request('lifePermission', { permission });
    if (!panel.active(n)) return;
    await panel.updateMemory(n);
    if (panel.active(n)) panel.say('life-permission-feedback', savedLifePermissionMessage(saved.permission));
  });
  $('life-permission-form').onchange = (event) => {
    if (event.target.name === 'life-permission') void setLifePermission(event.target.value);
  };
}

function mountImportPanel(panel) {
  const { $, state } = panel;
  $('private-choose').onclick = () => $('private-folder').click();
  $('private-select').onclick = () => $('private-files').click();
  $('private-native-fact-preview').onclick = () => panel.run('private-result', async (n) => {
    clearImportFiles(panel);
    panel.say('private-result', '正在核对本会话的旧事实…');
    const preview = await panel.request('preview', { source: 'whalelife-local' });
    if (!panel.active(n)) return;
    $('private-selection').hidden = false;
    $('private-file-review').hidden = true;
    renderImportPreview(preview, panel);
    $('private-inspect').open = true;
  });
  for (const input of [$('private-folder'), $('private-files')]) {
    input.onchange = () => selectImportFiles(input, panel);
  }
  $('private-clear').onclick = panel.clearFiles;
  $('private-check').onclick = () => {
    void previewImportFiles(panel);
  };
  $('private-confirm').onclick = () => panel.run('private-result', async (n) => {
    const previewId = state.previewId;
    if (!previewId) return;
    const pending = state.waitingOnly;
    panel.say('private-result', '正在写入并核对记忆…');
    let receipt;
    try {
      receipt = await panel.request('import', { previewId });
    } catch (error) {
      if (panel.active(n)) resetImportPreview(panel);
      throw error;
    }
    if (!panel.active(n)) return;
    clearImportFiles(panel);
    const good = receipt.verified === true;
    panel.say('private-result', importReceiptMessage(receipt, pending), !good);
    await panel.updateMemory(n);
  });
  $('private-note-form').onsubmit = (event) => {
    event.preventDefault();
    const text = $('private-note-text').value.trim();
    if (!text) {
      panel.say('private-note-status', '请先写下想记住的内容。', true);
      return;
    }
    void panel.run('private-note-status', async (n) => {
      resetImportPreview(panel);
      const { inserted, active: inUse, withdrawn } = await panel.api('private-note', {
        session: state.session,
        kind: $('private-note-kind').value,
        text,
      });
      if (!panel.active(n)) return;
      if (!inserted) {
        panel.say('private-note-status', existingNoteMessage(withdrawn));
        return;
      }
      $('private-note-form').reset();
      state.pageOffset = 0;
      panel.say('private-note-status', savedNoteMessage(inUse));
      await panel.updateMemory(n);
    });
  };
  $('private-search').onsubmit = (event) => {
    event.preventDefault();
    const query = $('private-query').value.trim();
    if (!query) return;
    $('private-results').replaceChildren();
    panel.say('private-found', '正在本机查找…');
    void panel.run('private-found', async (n) => {
      const { results, workspace } = await panel.request('search', { query });
      if (!panel.active(n)) return;
      const notes = (workspace?.items ?? []).map((item) => {
        const li = document.createElement('li');
        li.append(
          panel.label('p', item.text),
          panel.label('p', '工作区笔记 · ' + item.file + ' · 第 ' + item.line + ' 行', 'meta'),
        );
        return li;
      });
      $('private-results').replaceChildren(...results.map((item) => panel.memoryItem(item, true)), ...notes);
      panel.say('private-found', searchResultMessage(results.length, notes.length, workspace));
    });
  };
}

function mountCloudPanel(panel) {
  const { $, state } = panel;
  const paintCloud = (config) => paintCloudForm(config, panel);
  panel.paintCloud = paintCloud;
  const cloudAction = (action, input = {}) => panel.run('cloud-status', async (n) => {
    panel.say('cloud-status', action === 'sync' ? '正在同步…' : '正在保存…');
    const data = await panel.request(action, { ...input, revision: state.service.revision });
    if (!panel.active(n)) return;
    paintCloud(data.semantic);
    if (action === 'sync') {
      const error = data.semantic.lastError;
      panel.say('cloud-status', error || `同步完成，本次新增 ${data.result?.added ?? 0} 条索引。`, !!error);
    } else if (action === 'revoke') {
      panel.say('cloud-status', '授权已撤销。已移除保存的服务密钥。');
    } else {
      const suffix = data.semantic.enabled ? '新请求将按以上授权执行。' : '不会再发起云端语义请求。';
      panel.say('cloud-status', '设置已保存。' + suffix);
    }
  });
  $('cloud-form').onsubmit = (event) => {
    event.preventDefault();
    try {
      const settings = readCloudSettings($, state.service);
      $('cloud-key').value = '';
      void cloudAction('configure', { settings });
    } catch (error) {
      panel.say('cloud-status', error.message, true);
    }
  };
  $('cloud-sync').onclick = () => cloudAction(
    'sync',
    state.service?.uncertain > 0 ? { retryUncertain: true } : {},
  );
  $('cloud-revoke').onclick = () => {
    $('cloud-key').value = '';
    void cloudAction('revoke');
  };
}

function mountLifePanel(panel) {
  const { $, state } = panel;
  const paintLife = (life) => paintLifeSettings(life, panel);
  panel.paintLife = paintLife;
  panel.paintBudget = (budget) => paintBudgetSettings(budget, panel);
  $('model-budget-form').onsubmit = (event) => {
    event.preventDefault();
    let settings;
    try {
      settings = readBudgetSettings(panel);
    } catch (error) {
      panel.say('model-budget-status', error.message, true);
      return;
    }
    void panel.run('model-budget-status', async (n) => {
      const data = await panel.request('budgetSettings', { settings });
      if (!panel.active(n)) return;
      panel.paintBudget(data.budget);
      panel.say('model-budget-status', '后台输出预算已保存，下一份请求生效。');
    });
  };
  $('life-auto-form').onsubmit = (event) => {
    event.preventDefault();
    const settings = {
      revision: state.daily?.revision,
      enabled: $('life-auto-diary').checked,
      modelId: $('life-diary-model').value,
      autoMemory: $('life-auto-memory').checked,
      recallPaused: $('life-pause-recall').checked,
      dailyAt: $('life-diary-time').value,
    };
    if (settings.enabled && !settings.modelId && !(state.daily?.models?.length)) {
      panel.say('life-auto-status', '请先在“模型服务”中添加可用的模型，再开启自动日记。', true);
      return;
    }
    void panel.run('life-auto-status', async (n) => {
      const data = await panel.request('lifeSettings', { settings });
      if (!panel.active(n)) return;
      paintLife(data.life);
      panel.say('life-auto-status', '日常设置已保存。');
    });
  };
  $('life-diary-now').onclick = () => panel.run('life-auto-status', async (n) => {
    panel.say('life-auto-status', '正在回顾今天…');
    const data = await panel.request('diaryNow');
    if (!panel.active(n)) return;
    paintLife(data.life);
    const outcome = data.result?.status === 'uncertain'
      ? diaryFailureMessage({ code: data.result.reason })
      : DIARY_STATE_MESSAGES[data.result?.status] || '请刷新后查看日记状态。';
    panel.say('life-auto-status', outcome, data.result?.status === 'uncertain');
  });
}

export function createPrivatePanel({ api, $, label, control, empty, selectOptions, openSection, memoryReady }) {
  const state = createPrivatePanelState();
  const active = (n) => state.epoch === n;
  const say = (id, text, error = false) => setStatusMessage($, id, text, error);
  const continuityPanel = createContinuityPanel(api, () => state.session);
  const continuityTools = mountContinuityTools(api, () => state.session, bindFolderPicker);
  const panel = {
    api,
    $,
    label,
    control,
    empty,
    selectOptions,
    memoryReady,
    state,
    active,
    say,
    continuityPanel,
    continuityTools,
    resetWorkspacePicker: () => {},
  };
  panel.request = (action, input = {}) => requestPrivateAction(panel, action, input);
  panel.run = (id, job) => runPanelJob(panel, id, job);
  panel.setBusy = (value) => setPanelBusy(panel, value);
  panel.resetPreview = () => resetImportPreview(panel);
  panel.clearFiles = () => clearImportFiles(panel);
  panel.clearSearch = () => clearImportSearch(panel);
  panel.memoryItem = (item, canEdit = false) => buildMemoryItem(item, canEdit, panel);
  const openTab = (target) => document.querySelector('[data-view=' + target + ']').click();
  $('go-private').onclick = () => openSection('memory', 'browse');
  const openCloudSection = () => openSection('preferences', 'search');
  $('go-cloud').onclick = openCloudSection;
  $('private-cloud-link').onclick = openCloudSection;
  mountMemoryPanel(panel);
  mountImportPanel(panel);
  mountCloudPanel(panel);
  mountLifePanel(panel);
  panel.showJournal = (n, before = null) => showJournalEntries(n, before, panel);
  const release = () => releasePanel(panel);
  $('private-refresh').onclick = () => openTab('memory');
  $('cloud-refresh').onclick = () => openTab('preferences');
  window.addEventListener('pagehide', release);
  return { activate: (target, legacyOpening) => activatePrivatePanel(panel, target, legacyOpening) };
}
