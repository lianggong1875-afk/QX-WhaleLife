/** 能力插件注册表前端面板，处理安装/升级确认、启停授权与受控调用表单；不自行校验清单，依赖 registry-v10 后端接口。 */
const states = Object.freeze({
  installed: '已安装', enabled: '已启用', paused: '已暂停', disabled: '已停用',
  uninstalled: '已卸载', error: '需要检查', active: '已启用', failed: '运行异常',
});
const actionNames = Object.freeze({
  enable: '启用', pause: '暂停', disable: '停用', uninstall: '卸载',
  grant: '授权', revoke: '撤回授权', install: '安装', upgrade: '升级',
});
const transitionCandidates = Object.freeze({
  installed: ['enable', 'uninstall'], disabled: ['enable', 'uninstall'],
  enabled: ['pause', 'disable'], active: ['pause', 'disable'],
  paused: ['enable', 'disable'], uninstalled: [], error: ['enable', 'disable'],
});
const transitionNotes = Object.freeze({
  enable: '启用后，插件只使用已批准的权限。',
  pause: '暂停后不再接收新的调用。已有数据保留；恢复后需重新授权。',
  disable: '停用后不再接收新的调用。已有数据保留；启用后需重新授权。',
  uninstall: '移除此插件的使用入口，不删除作品、记忆或历史记录。',
  grant: '只授权这项能力，不会执行调用。',
  revoke: '撤回这项能力的许可，不影响其他已授权能力。',
});
const errors = Object.freeze({
  'private-scope-required': '请先打开千星的私聊，再管理能力。',
  'session-changed': '当前对话已经切换。请核对后重新确认。',
  'stale-revision': '插件状态已经变化，请重新确认。',
  'dependency-unavailable': '此插件依赖的其他插件尚未启用，或版本不匹配。',
  'active-dependent': '其他启用中的插件正在用到它，请先停用依赖方。',
  'invalid-manifest': '清单格式不受支持，请按开发者示例检查。',
  'invalid-capability': '清单包含不支持的能力声明。',
  'disable-before-upgrade': '请先暂停或停用插件，再升级。',
  'permission-required': '此能力已不可用或尚未授权。',
  'version-not-newer': '请使用比当前版本更新的清单。',
  'same-version-content-changed': '此清单与已归档的同版本不一致。',
  'unsupported-config-migration': '新版未提供可用的数据配置迁移。',
});
const describeError = (error, fallback) =>
  Object.hasOwn(errors, error?.message) ? errors[error.message] : error?.message || fallback;
const obj = value => value && typeof value === 'object' && !Array.isArray(value);
function node(tag, text, className) {
  const result = document.createElement(tag);
  if (text !== undefined) result.textContent = String(text);
  if (className) result.className = className;
  return result;
}
const hostModules = Object.freeze([
  ['surf', '网上冲浪'], ['computer', '电脑与文件'], ['qq', '官方 QQ'],
  ['qq/group', '社区 QQ 群聊'], ['studio', '社区画室'],
]);
const modulesIn = payload => Array.isArray(payload?.modules) ? payload.modules : null;
const panelSay = (ctx, message, kind = 'status') => {
  ctx.feedback.textContent = message; ctx.feedback.dataset.kind = kind;
};
const isCurrentPanel = (ctx, expected) => ctx.active && expected === ctx.epoch;
const requestPanel = (ctx, args) => ctx.api('registry', args);

function markPanelBusy(ctx, on) {
  ctx.busy = on;
  ctx.list.setAttribute('aria-busy', String(on));
  ctx.refreshButton.disabled = on;
  ctx.webLookup.disabled = on || !ctx.session;
  for (const button of ctx.panel.querySelectorAll('[data-registry-change]')) button.disabled = on || !ctx.session;
  for (const button of ctx.installForm.querySelectorAll('input,button')) button.disabled = on || !ctx.session;
}

async function readPanelHost(ctx, expected) {
  let plugins = null;
  try {
    const response = await fetch('/api/status', { cache: 'no-store' });
    if (response.ok) {
      const data = await response.json();
      if (Array.isArray(data.plugins)) plugins = data.plugins;
    }
  } catch {
    plugins = null;
  }
  if (!isCurrentPanel(ctx, expected)) return;
  const entries = new Map(hostModules);
  for (const plugin of plugins ?? []) {
    if (!entries.has(plugin.id)) entries.set(plugin.id, plugin.name || plugin.id);
  }
  ctx.hostList.replaceChildren(...Array.from(entries, ([moduleId, title]) => {
    const plugin = plugins?.find(item => item.id === moduleId);
    let state = '已安装 · 未开启';
    if (!plugins) state = '状态未读取';
    else if (!plugin) state = '商店可选';
    else if (plugin.status === 'active') state = '已运行';
    else if (plugin.enabled) state = '待检查';
    const row = node('li');
    row.append(node('strong', title), node('span', state, 'badge'));
    return row;
  }));
}

async function reloadPanel(ctx, message = '', focusKey = '') {
  const expected = ++ctx.epoch;
  ctx.session = null;
  ctx.snapshot = null;
  ctx.list.replaceChildren();
  ctx.hostList.replaceChildren();
  ctx.chatTools.hidden = true;
  ctx.receiptsDetail.hidden = true;
  panelSay(ctx, '正在读取已注册的能力…');
  markPanelBusy(ctx, true);
  try {
    const located = await requestPanel(ctx, { action: 'locate' });
    if (!isCurrentPanel(ctx, expected)) return;
    if (typeof located?.session !== 'string' || !located.session) throw Error('请先打开有权管理能力的千星对话。');
    void readPanelHost(ctx, expected);
    const read = await requestPanel(ctx, { action: 'read', session: located.session });
    if (!isCurrentPanel(ctx, expected)) return;
    if (!modulesIn(read)) throw Error('此版本未返回能力清单。');
    ctx.session = located.session;
    ctx.chatTools.hidden = typeof located.webLookup !== 'boolean';
    ctx.webLookup.checked = located.webLookup === true;
    ctx.snapshot = read;
    renderPanel(ctx);
    const count = modulesIn(read).filter(module => module?.state !== 'uninstalled').length;
    panelSay(ctx, message || (count ? count + ' 个声明式插件' : '尚未导入自定义插件。上方内置入口照常可用。'));
  } catch (error) {
    if (isCurrentPanel(ctx, expected)) panelSay(ctx, describeError(error, '未能读取能力。'), 'error');
    return false;
  } finally {
    if (isCurrentPanel(ctx, expected)) {
      markPanelBusy(ctx, false);
      if (focusKey) {
        const target = [...ctx.list.querySelectorAll('button[data-registry-focus]')]
          .find(button => button.dataset.registryFocus === focusKey);
        const details = target?.closest('details');
        if (details) details.open = true;
        (target || ctx.refreshButton).focus();
      }
    }
  }
  return true;
}

async function confirmPanelDialog(ctx, title, message, buttonText) {
  ctx.dialogTitle.textContent = title;
  ctx.dialogBody.textContent = message;
  ctx.dialog.querySelector('button[value=confirm]').textContent = buttonText;
  ctx.dialog.returnValue = 'cancel';
  const pending = new Promise(resolve => {
    ctx.dialog.addEventListener('close', () => resolve(ctx.dialog.returnValue === 'confirm'), { once: true });
  });
  ctx.dialog.showModal();
  return pending;
}

async function changePanel(ctx, action, fields, subject, details, focusKey = '') {
  if (!ctx.active || ctx.busy || !ctx.session || ctx.submitting) return;
  const expected = ctx.epoch;
  const confirmedSession = ctx.session;
  const verb = actionNames[action] || '应用';
  ctx.submitting = true;
  try {
    const allowed = await confirmPanelDialog(ctx, verb + '「' + subject + '」？', details, verb);
    if (!allowed || !isCurrentPanel(ctx, expected) || confirmedSession !== ctx.session) return;
    markPanelBusy(ctx, true);
    panelSay(ctx, '正在' + verb + '…');
    const result = await requestPanel(ctx, {
      action, ...fields, session: confirmedSession, confirm: true,
    });
    if (!isCurrentPanel(ctx, expected)) return;
    if (result?.ok === false) throw Error(result.error || verb + '未完成。');
    await reloadPanel(ctx, '已完成：' + verb + '「' + subject + '」。', focusKey);
  } catch (error) {
    if (isCurrentPanel(ctx, expected)) {
      const reloadEpoch = ctx.epoch + 1;
      await reloadPanel(ctx, '', focusKey);
      if (isCurrentPanel(ctx, reloadEpoch)) {
        panelSay(ctx, describeError(error, '操作未完成。请刷新后检查。'), 'error');
      }
    }
  } finally {
    ctx.submitting = false;
    if (isCurrentPanel(ctx, expected)) markPanelBusy(ctx, false);
  }
}

function changeButton(ctx, action, fields, subject, notes, focusKey) {
  const button = node('button', actionNames[action]);
  button.type = 'button';
  button.dataset.registryChange = '';
  button.dataset.registryFocus = focusKey;
  button.setAttribute('aria-label', actionNames[action] + ' ' + subject);
  button.onclick = () => { void changePanel(ctx, action, fields, subject, notes, focusKey); };
  return button;
}

function capabilityGranted(ctx, module, cap) {
  if (cap.granted === true) return true;
  if (cap.granted === false) return false;
  return Array.isArray(ctx.snapshot.grants) && ctx.snapshot.grants.some(grant =>
    obj(grant) && (grant.module === module.id || grant.provider === module.id || grant.moduleId === module.id) &&
    (grant.capability === cap.id || grant.capabilityId === cap.id) &&
    grant.allowed !== false && grant.state !== 'revoked');
}

function invocationForm(ctx, module, cap) {
  if (!obj(cap.inputSchema)) return null;
  const entries = Object.entries(cap.inputSchema);
  if (!entries.length || entries.length > 4 || entries.some(([key, rule]) =>
    !['query', 'text'].includes(key) || rule?.type !== 'string' ||
    !Number.isSafeInteger(rule.maxLength) || rule.maxLength < 1 || rule.maxLength > 2000)) {
    return null;
  }
  const form = node('form', undefined, 'form');
  const inputs = new Map();
  for (const [key, rule] of entries) {
    const label = node('label', key === 'text' ? '输入文字' : '查询词');
    const input = document.createElement('input');
    input.maxLength = rule.maxLength;
    input.required = true;
    label.append(input);
    form.append(label);
    inputs.set(key, input);
  }
  const trigger = node('button', '本机执行');
  trigger.type = 'submit';
  trigger.dataset.registryChange = '';
  const result = node('p', undefined, 'help');
  result.setAttribute('role', 'status');
  form.append(trigger, result);
  let retained;
  form.onsubmit = async event => {
    event.preventDefault();
    if (!ctx.active || ctx.busy || !ctx.session || ctx.submitting) return;
    const expected = ctx.epoch;
    const input = Object.fromEntries([...inputs].map(([key, box]) => [key, box.value]));
    const signature = JSON.stringify(input);
    if (retained?.signature !== signature) retained = { signature, key: globalThis.crypto.randomUUID() };
    markPanelBusy(ctx, true);
    result.textContent = '正在本机执行…';
    try {
      const data = await requestPanel(ctx, {
        action: 'invoke', session: ctx.session, capability: cap.id, provider: module.id,
        key: retained.key, input,
      });
      if (!isCurrentPanel(ctx, expected)) return;
      const receipt = data.result;
      if (receipt?.status !== 'completed') throw Error('未完成，没有可用结果。');
      const value = receipt.result;
      result.textContent = Array.isArray(value?.matches)
        ? (value.matches.length ? value.matches.join('；') : '没有匹配项。')
        : Number.isInteger(value?.codepoints)
          ? ('字符 ' + value.codepoints + ' 个，非空行 ' + value.nonemptyLines + ' 行。')
          : '已完成。';
      retained = null;
      if (Array.isArray(data.receipts)) {
        ctx.snapshot.receipts = data.receipts;
        renderReceipts(ctx);
      }
    } catch (error) {
      if (isCurrentPanel(ctx, expected)) result.textContent = describeError(error, '操作失败。');
    } finally {
      if (isCurrentPanel(ctx, expected)) markPanelBusy(ctx, false);
    }
  };
  return form;
}

function renderPanel(ctx) {
  const items = modulesIn(ctx.snapshot).filter(module => obj(module) && module.state !== 'uninstalled');
  for (const module of items) {
    const title = module.name || module.id;
    const card = node('li', undefined, 'registry-module');
    const meta = node('div', undefined, 'registry-title');
    meta.append(node('h3', title), node('span', states[module.state] || '状态未知', 'badge'));
    card.append(meta);
    if (module.description) card.append(node('p', module.description));
    if (module.health === 'blocked') card.append(node('p', '缺少可用的依赖。', 'help'));
    if (module.version) card.append(node('p', '版本 ' + module.version, 'help'));
    const actions = node('div', undefined, 'registry-actions');
    const fields = { module: module.id, rev: module.rev };
    for (const action of transitionCandidates[module.state] || []) {
      if (module.builtin && action === 'uninstall') continue;
      actions.append(changeButton(ctx, action, fields, title, transitionNotes[action], module.id + ':' + action));
    }
    if (actions.childElementCount) card.append(actions);
    if (Array.isArray(module.capabilities) && module.capabilities.length) {
      const details = node('details');
      const capabilities = node('ul', undefined, 'registry-list');
      details.append(node('summary', '权限与能力（' + module.capabilities.length + '）'), capabilities);
      for (const cap of module.capabilities.filter(obj)) {
        const line = node('li');
        const subject = cap.title || cap.name || cap.id;
        line.append(node('strong', subject));
        if (cap.description) line.append(node('p', cap.description, 'help'));
        if (cap.implemented === false || cap.available === false) {
          line.append(node('p', cap.reason || '当前环境暂不可用。', 'help'));
        } else if (cap.permission === 'none' || cap.requiresGrant === false) {
          line.append(node('p', '无需额外授权。', 'help'));
        } else {
          const allowed = capabilityGranted(ctx, module, cap);
          line.append(node('p', allowed ? '已授权' : '未授权', 'help'));
          if (module.state === 'enabled' || module.state === 'active') {
            const action = allowed ? 'revoke' : 'grant';
            line.append(changeButton(
              ctx, action, { ...fields, capability: cap.id }, subject, transitionNotes[action], module.id + ':' + cap.id,
            ));
            if (allowed && cap.cost === 'free' && cap.autonomous === false && cap.permission === 'private-manual') {
              const form = invocationForm(ctx, module, cap);
              if (form) line.append(form);
            }
          }
        }
        capabilities.append(line);
      }
      card.append(details);
    }
    ctx.list.append(card);
  }
  renderReceipts(ctx);
}

function renderReceipts(ctx) {
  ctx.receipts.replaceChildren();
  for (const receipt of (Array.isArray(ctx.snapshot.receipts) ? ctx.snapshot.receipts : []).slice(0, 8)) {
    if (!obj(receipt)) continue;
    const parts = [
      receipt.title || receipt.capability || receipt.action,
      ({ completed: '完成', failed: '失败', cancelled: '已取消', pending: '处理中' })[receipt.state || receipt.status] || '状态未知',
    ].filter(part => typeof part === 'string');
    if (parts.length) ctx.receipts.append(node('li', parts.join(' · ')));
  }
  ctx.receiptsDetail.hidden = !ctx.receipts.childElementCount;
}

async function handleInstallSubmit(ctx, event) {
  event.preventDefault();
  const expected = ctx.epoch;
  const file = ctx.fileInput.files?.[0];
  if (ctx.busy || ctx.submitting || !ctx.session || !file) return;
  if (file.size > 32768) { panelSay(ctx, '清单必须小于或等于 32 KiB。', 'error'); return; }
  let manifest;
  try {
    manifest = JSON.parse(await file.text());
  } catch {
    if (isCurrentPanel(ctx, expected)) panelSay(ctx, '清单必须是有效的 JSON。', 'error');
    return;
  }
  if (!isCurrentPanel(ctx, expected)) return;
  if (!obj(manifest) || typeof manifest.id !== 'string' || typeof manifest.name !== 'string' ||
      typeof manifest.version !== 'string') {
    panelSay(ctx, '清单缺少插件标识、名称或版本。', 'error');
    return;
  }
  const installed = modulesIn(ctx.snapshot)?.find(item => item.id === manifest.id);
  if (installed?.state === 'enabled') { panelSay(ctx, '请先暂停或停用插件，再升级。', 'error'); return; }
  const capabilities = Array.isArray(manifest.capabilities)
    ? manifest.capabilities.flatMap(cap => obj(cap) && typeof (cap.title || cap.id) === 'string' ? [cap.title || cap.id] : [])
    : [];
  const message = '版本 ' + (installed ? installed.version + ' → ' : '') + manifest.version +
    '。\n声明的能力：' + (capabilities.slice(0, 12).join('、') || '无') +
    (capabilities.length > 12 ? ' 等 ' + capabilities.length + ' 项' : '') +
    '。\n清单会由本机检查。安装不会运行外部代码。';
  await changePanel(
    ctx,
    installed && installed.state !== 'uninstalled' ? 'upgrade' : 'install',
    { manifest, ...(installed ? { module: installed.id, rev: installed.rev } : {}) },
    manifest.name,
    message,
  );
  if (ctx.active) ctx.fileInput.value = '';
}

function setPanelActive(ctx, value) {
  if (ctx.active === value) return;
  ctx.active = value;
  if (ctx.active) { void reloadPanel(ctx); return; }
  ++ctx.epoch;
  if (ctx.dialog.open) ctx.dialog.close('cancel');
  ctx.session = null;
  ctx.snapshot = null;
  ctx.submitting = false;
  ctx.fileInput.value = '';
  ctx.list.replaceChildren();
  ctx.receipts.replaceChildren();
  panelSay(ctx, '');
  markPanelBusy(ctx, false);
}

export function createCapabilityPanel(api) {
  const $ = id => document.getElementById(id);
  const ctx = {
    api,
    panel: $('view-capabilities'),
    list: $('registry-modules'),
    feedback: $('registry-feedback'),
    dialog: $('registry-dialog'),
    dialogTitle: $('registry-dialog-title'),
    dialogBody: $('registry-dialog-body'),
    fileInput: $('registry-file'),
    hostList: $('registry-host-list'),
    refreshButton: $('registry-refresh'),
    chatTools: $('registry-chat-tools'), webLookup: $('registry-web-lookup'),
    installPanel: $('registry-install-panel'),
    installForm: $('registry-install'),
    addButton: $('registry-add'),
    closeImportButton: $('registry-close-import'),
    receipts: $('registry-receipts'),
    receiptsDetail: $('registry-receipts-detail'),
    epoch: 0, active: false, busy: false, session: undefined, snapshot: undefined, submitting: false,
  };
  ctx.webLookup.onchange = async () => {
    const expected = ctx.epoch;
    markPanelBusy(ctx, true);
    try {
      const saved = await requestPanel(ctx, { action: 'setWebLookup', session: ctx.session, enabled: ctx.webLookup.checked });
      if (isCurrentPanel(ctx, expected)) {
        ctx.webLookup.checked = saved.enabled;
        panelSay(ctx, saved.enabled ? '千星的聊天联网查询已启用。' : '千星的聊天联网查询已停用。');
      }
    } catch (error) {
      if (isCurrentPanel(ctx, expected)) {
        await reloadPanel(ctx, describeError(error, '更改未确认，请刷新查看当前状态。'));
      }
    } finally {
      if (isCurrentPanel(ctx, expected)) markPanelBusy(ctx, false);
    }
  };
  ctx.refreshButton.onclick = () => { void reloadPanel(ctx); };
  ctx.addButton.onclick = () => { ctx.installPanel.hidden = false; ctx.fileInput.focus(); };
  ctx.closeImportButton.onclick = () => { ctx.installPanel.hidden = true; ctx.addButton.focus(); };
  ctx.installForm.onsubmit = event => handleInstallSubmit(ctx, event);
  markPanelBusy(ctx, false);
  return { setActive(value) { setPanelActive(ctx, value); } };
}
