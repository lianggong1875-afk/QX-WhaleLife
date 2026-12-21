/** 私聊工具栏前端面板，负责原话回查、海马体分组浏览与缓存指标展示；不直接读写数据，仅调用 continuity/local-quote 接口。 */
const HIPPOCAMPUS_GROUPS = {
  recent: '最近形成',
  active: '当前有效',
  cognition: '长期认识',
  shared: '共同经历',
  fading: '逐渐淡出',
  reactivated: '最近想起',
  history: '原档定位',
  revisions: '最近修订',
  conflicts: '待核对',
  thoughts: '可修订的自述',
  runs: '整理记录',
};

const SEMANTIC_FAILURE_MESSAGES = {
  output_budget_exhausted: '模型的输出预算已全部用于思考，没有返回可用的理解结果。',
  empty_reply: '模型没有返回可用的理解结果。',
  invalid_json: '模型返回的内容不是可解析的结构化结果。',
  schema_rejected: '模型返回的操作不符合记忆格式，未应用。',
  unexpected_tool_call: '模型要求调用工具，而不是提交记忆判断。',
  provider_stopped: '模型提前结束了本次理解。',
  rate_limited: '模型服务正在限流。',
  timeout: '模型请求超时。',
  provider_error: '模型服务返回错误。',
  request_rejected: '模型服务拒绝了本次理解请求。',
  cancelled: '本次理解已取消。',
  settlement_failed: '本次调用的费用未能确认。',
  source_failed: '重新核对原话时读取失败，判断未应用。',
  reply_too_long: '模型返回的内容超过可接受长度。',
};

const CACHE_NUMBER_FIELDS = [
  'contextTokens',
  'quoteChars',
  'recallCount',
  'compressionPercent',
  'consolidationHours',
  'backgroundPerDay',
];

const CACHE_VIEW_KEYS = {
  requests: '已记录请求',
  prompt_tokens: '输入 Token',
  prompt_cache_hit_tokens: '命中 Token',
  prompt_cache_miss_tokens: '未命中 Token',
  completion_tokens: '输出 Token',
  reasoning_tokens: '推理 Token',
  cache_hit_ratio: '命中比例',
  ttft_ms: '首个增量毫秒',
  first_visible_ms: '首个可见文本毫秒',
  total_ms: '响应总耗时毫秒',
  generated_tokens_per_second: '生成速度',
  reported_cost: '服务商回传费用',
  reference_cost: '按公开费率估算',
  cache_savings: '理论命中差额',
  serializedBytes: '请求字节',
  common_prefix_bytes: '本地共用前缀下界',
};

const CACHE_DETAIL_GROUPS = [
  ['byModel', '按请求模型'],
  ['byActivity', '按活动'],
  ['byOptimization', '按优化方式'],
  ['byCompression', '按压缩'],
  ['byPlugins', '按工具/插件结构'],
  ['bySwitch', '按请求模型切换'],
  ['rows', '最近实际请求结构'],
];

const isPaneVisible = (panel) => !panel.closest('[hidden]');

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text ?? '';
  return node;
}

function formatTime(ts) {
  if (ts == null) return '原始时间未知';
  return typeof ts === 'number' ? new Date(ts).toLocaleString('zh-CN') : ts;
}

async function callToolAction(ctx, action, body = {}, panel = ctx.panels.q) {
  const at = ctx.state.epoch;
  const current = ctx.currentSession();
  if (!current || !isPaneVisible(panel)) return null;
  const route = (action === 'quote' || action === 'revokeQuote') && !body.source
    ? 'local-quote'
    : 'continuity';
  const result = await ctx.api(route, { action, session: current, ...body });
  return at === ctx.state.epoch && current === ctx.currentSession() && isPaneVisible(panel)
    ? result
    : null;
}

async function runPanelAction(ctx, fn) {
  const at = ctx.state.epoch;
  try {
    await fn();
  } catch (error) {
    if (at === ctx.state.epoch) ctx.$('qx-tools-state').textContent = error.message;
  }
}

function actionButton(ctx, text, onAction) {
  const node = element('button', text);
  node.type = 'button';
  node.onclick = () => runPanelAction(ctx, onAction);
  return node;
}

function showArchiveSessions($, sessions, choice) {
  if (!Array.isArray(sessions)) return;
  const menu = $('qx-lookup-archive-session');
  menu.replaceChildren(element('option', '请选择一场已授权会话'));
  menu.firstChild.value = '';
  sessions.forEach((id, index) => {
    const option = element('option', '档案会话 ' + (index + 1) + ' · ' + id);
    option.value = id;
    menu.append(option);
  });
  if (choice && sessions.includes(choice)) menu.value = choice;
  else if (sessions.length === 1) menu.value = sessions[0];
}

function renderLookupResults(ctx, results, query) {
  const target = ctx.$('qx-lookup-results');
  target.replaceChildren();
  if (!results.length) target.append(element('li', '没有找到这条可显示的原话。'));
  for (const row of results) {
    const container = element('li');
    const heading = element('strong', (row.role === 'user' ? '千夏' : '千星') + ' · ' + formatTime(row.ts));
    const pre = element('pre', row.text ?? '这条原话太长，先留定位，不截取。');
    pre.className = 'quote-text';
    container.append(
      heading,
      pre,
      element('small', (row.engineering ? '工程归档 · ' : '') + row.id),
      actionButton(ctx, '停止引用这条原话', async () => {
        const result = await callToolAction(ctx, 'revokeQuote', {
          id: row.id,
          source: query.source,
          sourceId: query.sourceId,
          archiveSession: query.archiveSession,
        });
        if (!result) return;
        container.remove();
        ctx.$('qx-tools-state').textContent = '已停用原话引用，原始档案未修改。';
      }),
    );
    if (row.referenceOnly) {
      container.append(actionButton(ctx, '按 ID 查看完整原话', async () => {
        const result = await callToolAction(ctx, 'quote', { ...query, query: undefined, id: row.id });
        if (result) renderLookupResults(ctx, result.results, query);
      }));
    }
    target.append(container);
  }
}

const isOldHomeSelection = (ctx) => ctx.$('qx-lookup-source').selectedOptions[0]?.dataset.oldHome === 'true';

function showQuoteScope(ctx) {
  const { $, panels } = ctx;
  const sourceMenu = $('qx-lookup-source');
  const home = isOldHomeSelection(ctx);
  const manual = sourceMenu.value !== 'whalelife' && !home;
  for (const field of panels.q.querySelectorAll('[data-quote-archive]')) {
    field.hidden = !manual;
  }
  $('qx-lookup-engineering').closest('label').hidden = home;
  $('qx-lookup-old-home-help').hidden = !home;
  $('qx-old-home-retract').hidden = !home;
}

function showQuoteSources(ctx, sources, preferred) {
  const { $ } = ctx;
  const sourceMenu = $('qx-lookup-source');
  const selected = preferred === undefined ? sourceMenu.value : preferred;
  const previous = sourceMenu.value;
  const archives = (sources ?? []).filter(
    (row) => row.source === 'world' && row.sourceId.startsWith('world-home-'),
  );
  sourceMenu.querySelector('[data-old-home-group]')?.remove();
  if (archives.length) {
    const group = document.createElement('optgroup');
    group.label = '旧家私人档案';
    group.dataset.oldHomeGroup = '';
    archives.forEach((row, index) => {
      const label = archives.length === 1 ? '旧家私档' : '旧家私档 ' + (index + 1);
      const option = new Option(label + ' · ' + row.eligible + ' 条可查', row.sourceId);
      option.dataset.oldHome = 'true';
      group.append(option);
    });
    sourceMenu.append(group);
  }
  const available = Array.from(sourceMenu.options).some((option) => option.value === selected);
  sourceMenu.value = available ? selected : 'whalelife';
  if (sourceMenu.value !== previous) $('qx-lookup-results').replaceChildren();
  showQuoteScope(ctx);
}

function quoteQueryFields(input) {
  if (!input) return {};
  return /^line-[0-9a-f]{64}$/u.test(input) ? { id: input } : { query: input };
}

function quoteSourceScope(ctx, source, home) {
  if (home) return { source: 'world', sourceId: source };
  if (source === 'whalelife') return {};
  const archiveSession = ctx.$('qx-lookup-archive-session').value;
  return {
    source,
    sourceId: ctx.$('qx-lookup-sourceid').value.trim(),
    ...(archiveSession ? { archiveSession } : {}),
  };
}

function mountQuoteLookupTools(ctx) {
  const { $, panels, bindFolderPicker } = ctx;
  const q = panels.q;
  const sourceMenu = $('qx-lookup-source');
  const importHome = $('qx-old-home-form');
  const oldHomePath = $('qx-old-home-directory');

  const readQuoteSources = async () => {
    const result = await callToolAction(ctx, 'read');
    if (result) showQuoteSources(ctx, result.importedSources);
  };

  ctx.resetHomePicker = bindFolderPicker(
    $('qx-old-home-choose'),
    () => {
      const current = ctx.currentSession();
      return current && isPaneVisible(q) ? current + ':' + ctx.state.epoch : null;
    },
    (directory) => {
      oldHomePath.value = directory;
      $('qx-tools-state').textContent = '已选目录，尚未读取；点“接入本机原话”开始。';
    },
    () => {
      $('qx-tools-state').textContent = '打不开目录选择器，可以粘贴旧 World 的目录。';
    },
  );

  importHome.onsubmit = (event) => {
    event.preventDefault();
    runPanelAction(ctx, async () => {
      const directory = oldHomePath.value.trim().replace(/^"(.+)"$/u, '$1');
      const submit = $('qx-old-home-import');
      submit.disabled = true;
      try {
        const result = await callToolAction(ctx, 'importWorldHome', { directory, confirmed: true });
        if (!result) return;
        importHome.reset();
        showQuoteSources(ctx, result.importedSources, result.receipt.sourceId);
        const message = result.receipt.inserted
          ? '已接入旧家私人原话，可查 ' + result.receipt.eligible + ' 条。没有请求模型。'
          : '这份旧家档案已经接入，没有重复写入。';
        $('qx-tools-state').textContent = message;
      } finally {
        submit.disabled = false;
      }
    });
  };

  $('qx-old-home-retract').onclick = () => runPanelAction(ctx, async () => {
    if (!isOldHomeSelection(ctx)) return;
    const result = await callToolAction(ctx, 'retractExamples', { sourceId: sourceMenu.value });
    if (!result) return;
    showQuoteSources(ctx, result.importedSources, 'whalelife');
    $('qx-tools-state').textContent = '已撤回该档案索引，旧 World 原件没有修改。';
  });

  q.addEventListener('qx-pane-close', () => {
    ctx.resetHomePicker();
    importHome.reset();
  });
  q.addEventListener('qx-pane-open', () => runPanelAction(ctx, readQuoteSources));

  sourceMenu.onchange = () => {
    ctx.state.epoch++;
    $('qx-lookup-results').replaceChildren();
    $('qx-tools-state').textContent = '';
    showArchiveSessions($, []);
    showQuoteScope(ctx);
  };

  $('qx-lookup-form').onsubmit = (event) => {
    event.preventDefault();
    runPanelAction(ctx, async () => {
      const input = $('qx-lookup-query').value.trim();
      const selectedSource = sourceMenu.value;
      const home = isOldHomeSelection(ctx);
      const body = {
        ...quoteQueryFields(input),
        role: $('qx-lookup-role').value,
        engineering: !home && $('qx-lookup-engineering').checked,
        ...quoteSourceScope(ctx, selectedSource, home),
      };
      const result = await callToolAction(ctx, 'quote', body);
      if (!result) return;
      showArchiveSessions($, result.sessions, body.archiveSession);
      if (result.sessions?.length === 1 && !body.archiveSession) body.archiveSession = result.sessions[0];
      renderLookupResults(ctx, result.results, body);
      $('qx-tools-state').textContent = '只在本机搜索；没有请求模型。';
    });
  };

  $('qx-engineering-file-form').onsubmit = (event) => {
    event.preventDefault();
    runPanelAction(ctx, async () => {
      const file = $('qx-engineering-file').files[0];
      const at = ctx.state.epoch;
      if (!file || file.size > 800_000) throw Error('请选择小于 800 KB 的已授权私人导出。');
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (at !== ctx.state.epoch || !isPaneVisible(q)) return;
      const source = $('qx-engineering-source').value;
      const result = await callToolAction(ctx, 'importQuoteArchive', { source, name: file.name, text });
      if (!result) return;
      $('qx-lookup-source').value = source;
      $('qx-lookup-sourceid').value = result.sourceId;
      showArchiveSessions($, result.sessions);
      $('qx-lookup-engineering').checked = true;
      showQuoteScope(ctx);
      $('qx-tools-state').textContent = '已读入工程档案。只用于明确查询，不进入表达样本。';
    });
  };
}

async function readHippocampus(ctx) {
  const result = await callToolAction(ctx, 'hipRead', {}, ctx.panels.h);
  if (!result) return;
  renderHippocampusMemory(ctx, result.memory);
  const pending = result.semantic?.pending ?? 0;
  const conflicts = result.semantic?.conflict ?? 0;
  const latest = result.memory?.reviews?.[0];
  let status = pending || conflicts
    ? '待理解 ' + pending + ' 条，另有 ' + conflicts + ' 条待核对。原话仍在原会话。'
    : '没有待理解的原话。';
  if (latest?.failure) {
    const detail = SEMANTIC_FAILURE_MESSAGES[latest.failure] ?? '模型结果未被采用，原话仍保留。';
    status += ' 上次后台理解未完成：' + detail;
  } else if (latest?.status === 'uncertain') {
    status += ' 上次后台理解没有产生可应用的结果，原话仍保留。';
  }
  ctx.$('qx-hip-queue').textContent = status;
}

function renderHippocampusMemory(ctx, memory) {
  const { $, panels } = ctx;
  const h = panels.h;
  ctx.state.thoughts = new Map((memory.thoughts ?? []).map((row) => [row.id, row.version]));
  const host = $('qx-hip-results');
  host.replaceChildren();
  for (const [key, title] of Object.entries(HIPPOCAMPUS_GROUPS)) {
    const rows = memory[key];
    if (!Array.isArray(rows) || !rows.length) continue;
    const section = element('details');
    section.append(element('summary', title + ' · ' + rows.length));
    for (const row of rows.slice(0, 8)) {
      const article = element('article');
      article.append(element(
        'p',
        row.text ?? row.title ?? row.message ?? row.kind ?? row.status ?? row.id ?? '本机整理',
      ));
      if (row.id) {
        article.append(actionButton(ctx, '查看依据', async () => {
          const result = await callToolAction(ctx, 'hipExplain', { id: row.id }, h);
          if (!result) return;
          let detail = '没有可显示的证据。';
          if (result.trace) {
            const evidence = (result.trace.evidence ?? []).map(
              (item) => (item.source ?? '本机证据') + ' · ' + formatTime(item.at) + ' · ' + (item.text ?? item.id),
            );
            detail = [result.trace.why, ...evidence].filter(Boolean).join('\n');
          }
          $('qx-hip-detail').textContent = detail;
        }));
      }
      if (row.id && key === 'thoughts') {
        article.append(actionButton(ctx, '在新版本中修订', () => {
          $('qx-hip-thought-replaces').value = row.id;
          $('qx-hip-thought-text').value = row.text ?? '';
          $('qx-hip-thought-evidence').value = (row.evidence ?? []).join('\n');
          $('qx-hip-thought-text').focus();
        }));
      }
      if (row.id && key === 'cognition') {
        article.append(actionButton(ctx, '撤回这条认识', async () => {
          await callToolAction(ctx, 'hipRevise', {
            id: row.id,
            change: { action: 'retire', reason: '主人明确撤回', expectedVersion: row.version },
          }, h);
          await readHippocampus(ctx);
        }));
      }
      if (row.id && ['cognition', 'thoughts'].includes(key) && Number.isSafeInteger(row.version)) {
        const box = element('details');
        const form = element('form');
        const input = element('textarea');
        input.value = row.text ?? '';
        input.maxLength = 300;
        input.setAttribute('aria-label', '修订后的内容');
        form.className = 'form';
        form.append(input, element('button', '保存有来源的新版本'));
        form.onsubmit = (event) => {
          event.preventDefault();
          runPanelAction(ctx, async () => {
            await callToolAction(ctx, 'hipRevise', {
              id: row.id,
              change: {
                action: 'correct',
                text: input.value,
                reason: '主人从管理面板修订',
                expectedVersion: row.version,
              },
            }, h);
            await readHippocampus(ctx);
          });
        };
        box.append(element('summary', '修订这条认识'), form);
        article.append(box);
      }
      if (row.id && key === 'history' && row.status === 'retired') {
        article.append(actionButton(ctx, '恢复认识', async () => {
          await callToolAction(ctx, 'hipRevise', {
            id: row.id,
            change: { action: 'restore', reason: '主人明确恢复', expectedVersion: row.version },
          }, h);
          await readHippocampus(ctx);
        }));
      }
      section.append(article);
    }
    host.append(section);
  }
  if (!host.childNodes.length) host.append(element('p', '还没有可显示的整理记录。'));
  const config = memory.config ?? {};
  if (Number.isInteger(config.revision)) $('qx-hip-schedule').dataset.rev = String(config.revision);
  $('qx-hip-enabled').checked = config.enabled === true;
  for (const key of ['dailyDays', 'weeklyDays', 'monthlyDays']) {
    if (Number.isSafeInteger(config[key])) $('qx-hip-' + key).value = String(config[key]);
  }
}

function hippocampusPlanMessage(result) {
  const done = result ?? {};
  const messages = {
    applied: '已核对 ' + done.applied + ' 条；' + done.conflicts + ' 条有歧义，未生效。',
    pending: '原话或相关记录已有变化；这次没有应用旧判断。',
    uncertain: '结果未确认，原话仍保留。',
    budget: '没有可用预算。',
    'cached-or-limited': '今天已处理或尝试过这批材料。',
    'no-evidence': '此范围没有待整理的原话。',
    disabled: '未开启整理。',
  };
  return messages[done.status] ?? '已结束。';
}

function mountHippocampusTools(ctx) {
  const { $, panels } = ctx;
  const h = panels.h;
  const consent = $('qx-hip-plan-consent');
  const model = $('qx-hip-model');
  const assisted = $('qx-hip-assisted');

  h.addEventListener('qx-pane-open', () => {
    if (isPaneVisible(h)) runPanelAction(ctx, () => readHippocampus(ctx));
  });

  $('qx-hip-run').onclick = () => runPanelAction(ctx, async () => {
    await callToolAction(ctx, 'hipRun', {}, h);
    await readHippocampus(ctx);
    $('qx-tools-state').textContent = '本机整理完毕。';
  });

  $('qx-hip-schedule').onsubmit = (event) => {
    event.preventDefault();
    runPanelAction(ctx, async () => {
      const config = Object.fromEntries(
        ['dailyDays', 'weeklyDays', 'monthlyDays'].map((key) => [key, Number($('qx-hip-' + key).value)]),
      );
      await callToolAction(ctx, 'hipConfig', {
        config: {
          revision: Number($('qx-hip-schedule').dataset.rev ?? 0),
          enabled: $('qx-hip-enabled').checked,
          ...config,
        },
      }, h);
      await readHippocampus(ctx);
    });
  };

  $('qx-hip-thought').onsubmit = (event) => {
    event.preventDefault();
    runPanelAction(ctx, async () => {
      const evidence = $('qx-hip-thought-evidence').value.trim().split(/[\s,，]+/u).filter(Boolean);
      const previousId = $('qx-hip-thought-replaces').value.trim();
      const result = await callToolAction(ctx, 'hipReflect', {
        thought: {
          text: $('qx-hip-thought-text').value.trim(),
          evidence,
          ...(previousId ? { previousId, expectedVersion: ctx.state.thoughts.get(previousId) } : {}),
        },
      }, h);
      if (result) {
        $('qx-hip-thought').reset();
        await readHippocampus(ctx);
      }
    });
  };

  model.onchange = () => {
    consent.checked = false;
  };

  assisted.addEventListener('toggle', () => {
    consent.checked = false;
    model.replaceChildren();
    if (!assisted.open) return;
    runPanelAction(ctx, async () => {
      const result = await callToolAction(ctx, 'hipModels', {}, h);
      if (!result || !assisted.open) return;
      model.replaceChildren();
      consent.checked = false;
      for (const choice of result.choices) {
        const item = element('option', choice.label + (choice.paid ? ' · 可能扣费' : ' · 本机端口'));
        item.value = choice.id;
        item.dataset.revision = choice.revision;
        model.append(item);
      }
      if (!result.choices.length) $('qx-hip-plan-state').textContent = '未配置受支持的模型。';
    });
  });

  $('qx-hip-plan').onsubmit = (event) => {
    event.preventDefault();
    if (!consent.checked || !model.value) return;
    const modelId = model.value;
    const revision = model.selectedOptions[0].dataset.revision;
    consent.checked = false;
    runPanelAction(ctx, async () => {
      const result = await callToolAction(ctx, 'hipPlan', { modelId, revision, confirmed: true }, h);
      if (!result) return;
      $('qx-hip-plan').reset();
      $('qx-hip-plan-state').textContent = hippocampusPlanMessage(result.result);
      await readHippocampus(ctx);
    });
  };
}

function cacheMetricValue(value) {
  if (value == null) return '未知';
  if (Array.isArray(value) && !value.length) return '未知';
  if (typeof value === 'object') return JSON.stringify(value);
  if (typeof value === 'number' && !Number.isInteger(value)) return Number(value.toPrecision(5)).toString();
  return String(value);
}

async function readCacheView(ctx) {
  const { $, state } = ctx;
  const requestId = ++state.cacheRead;
  const session = ctx.currentSession();
  const result = await callToolAction(ctx, 'cacheView', { period: $('qx-cache-period').value }, ctx.panels.c);
  if (!result || requestId !== state.cacheRead || session !== ctx.currentSession()) return;
  const cache = result.cache;
  const target = $('qx-cache-results');
  target.replaceChildren();
  const table = element('dl');
  table.append(
    element('dt', '此私聊最近成功的请求模型'),
    element('dd', cacheMetricValue(cache.modelState?.requestedModel)),
    element('dt', '接入端实报的公开型号'),
    element('dd', cache.modelState?.responseModel ?? '未记录 · 详见会话与上下文设置'),
  );
  for (const [key, title] of Object.entries(CACHE_VIEW_KEYS)) {
    table.append(element('dt', title), element('dd', cacheMetricValue(cache.summary?.[key])));
  }
  target.append(table);
  for (const [key, title] of CACHE_DETAIL_GROUPS) {
    const value = cache[key];
    if (!value || (Array.isArray(value) && !value.length)) continue;
    const details = element('details');
    const pre = element('pre', JSON.stringify(value, null, 2));
    pre.className = 'quote-text';
    details.append(element('summary', title), pre);
    target.append(details);
  }
  if (cache.policy?.mode) $('qx-cache-policy').value = cache.policy.mode;
  for (const field of CACHE_NUMBER_FIELDS) {
    if (Number.isSafeInteger(cache.policy?.[field])) $('qx-cache-' + field).value = String(cache.policy[field]);
  }
  if (cache.policy?.tools) $('qx-cache-tools').value = cache.policy.tools;
  if (Number.isInteger(cache.policy?.revision)) {
    $('qx-cache-policy').dataset.rev = String(cache.policy.revision);
  }
}

function mountCacheTools(ctx) {
  const { $, panels } = ctx;
  panels.c.addEventListener('qx-pane-open', () => {
    if (isPaneVisible(panels.c)) runPanelAction(ctx, () => readCacheView(ctx));
  });
  $('qx-cache-period').onchange = () => runPanelAction(ctx, () => readCacheView(ctx));
  $('qx-cache-form').onsubmit = (event) => {
    event.preventDefault();
    runPanelAction(ctx, async () => {
      const mode = $('qx-cache-policy').value;
      const numeric = Object.fromEntries(
        CACHE_NUMBER_FIELDS.map((field) => [field, Number($('qx-cache-' + field).value)]),
      );
      const custom = mode === 'custom' ? { ...numeric, tools: $('qx-cache-tools').value } : {};
      await callToolAction(ctx, 'cachePolicy', {
        policy: { mode, revision: Number($('qx-cache-policy').dataset.rev ?? 0), ...custom },
      }, panels.c);
      await readCacheView(ctx);
    });
  };
}

function resetContinuityTools(ctx) {
  const { $, state } = ctx;
  state.epoch++;
  state.thoughts.clear();
  ctx.resetHomePicker();
  $('qx-old-home-form').reset();
  $('qx-hip-assisted').open = false;
  $('qx-hip-model').replaceChildren();
  $('qx-lookup-source').querySelector('[data-old-home-group]')?.remove();
  $('qx-lookup-archive-session').replaceChildren(new Option('当前私聊或先选择档案', ''));
  for (const id of [
    'qx-lookup-results',
    'qx-tools-state',
    'qx-hip-results',
    'qx-hip-detail',
    'qx-hip-plan-state',
    'qx-cache-results',
  ]) {
    $(id).replaceChildren();
  }
  for (const id of [
    'qx-lookup-form',
    'qx-hip-schedule',
    'qx-hip-thought',
    'qx-hip-plan',
    'qx-cache-form',
    'qx-engineering-file-form',
  ]) {
    $(id).reset();
  }
  showQuoteScope(ctx);
}

export function mountContinuityTools(api, currentSession, bindFolderPicker) {
  const $ = (id) => document.getElementById(id);
  const panels = { q: $('qx-lookup'), h: $('qx-hippocampus'), c: $('qx-cache') };
  const state = { epoch: 0, cacheRead: 0, thoughts: new Map() };
  const ctx = { api, $, panels, state, currentSession, bindFolderPicker };
  for (const panel of Object.values(panels)) {
    panel.addEventListener('qx-pane-close', () => {
      state.epoch++;
      $('qx-tools-state').textContent = '';
      if (panel === panels.h) $('qx-hip-assisted').open = false;
    });
  }
  mountQuoteLookupTools(ctx);
  mountHippocampusTools(ctx);
  mountCacheTools(ctx);
  return { reset: () => resetContinuityTools(ctx) };
}
