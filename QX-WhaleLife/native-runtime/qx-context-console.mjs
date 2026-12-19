/**
 * 千星本机上下文统计面板：生成浏览器端只读统计脚本与样式。
 * 只拼装匿名统计/回执视图，不携带对话原文，也不改写记忆、工具或缓存状态。
 */
function qxCreateFmt() {
  const num = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);
  const form = new Intl.NumberFormat('zh-CN');
  const n = (value) => (num(value) === null ? '未提供' : form.format(value));
  const date = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const fmt = (value) => {
    const usable = Number.isFinite(value) && value >= 0 && value <= 8640000000000000;
    return usable ? date.format(value) : '时间未知';
  };
  const fraction = (usage) => {
    const total = num(usage?.prompt_tokens);
    const hit = num(usage?.prompt_cache_hit_tokens);
    if (total === null || total <= 0 || hit === null) return null;
    if (usage.prompt_cache_hit_tokens > usage.prompt_tokens) return null;
    return (100 * usage.prompt_cache_hit_tokens) / usage.prompt_tokens;
  };
  const ratio = (usage) => {
    const share = fraction(usage);
    return share === null ? '未知' : share.toFixed(2) + '%';
  };
  const timing = (ms) => {
    if (!Number.isFinite(ms) || ms < 0) return '未提供';
    return ms < 1000 ? n(Math.round(ms)) + ' ms' : (ms / 1000).toFixed(2) + ' 秒';
  };
  const money = (amount, currency) => {
    if (!Number.isFinite(amount) || amount < 0) return null;
    const shown = amount > 0 && amount < 1e-8
      ? '< 0.00000001'
      : new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 8 }).format(amount);
    return shown + ' ' + currency;
  };
  const sign = (value, display) => {
    if (value === 0) return '0';
    return (value > 0 ? '+' : '−') + display(Math.abs(value));
  };
  const tile = (title, value, note) => '<div class="qx-stat-tile"><span>' + title + '</span><strong>' +
    value + '</strong><small>' + note + '</small></div>';
  const tokensWithCache = (usage) => {
    if (!usage) return '尚无返回';
    const derived = usage.cache_basis === 'derived-hit' || usage.cache_basis === 'derived-miss';
    const extra = derived ? ' · 部分按返回数据补算' : '';
    return '输入 ' + n(usage.prompt_tokens) + ' / 输出 ' + n(usage.completion_tokens) +
      ' · 命中 ' + n(usage.prompt_cache_hit_tokens) + extra;
  };
  const countText = (value) => (value === null || value === undefined ? '未知' : n(value));
  return { num, n, fmt, fraction, ratio, timing, money, sign, tile, tokensWithCache, countText };
}
function qxMemoryVocab() {
  const memoryWords = {
    unknown: '未观测到',
    admitted: '已准入',
    rejected: '未准入',
    'not-entered': '未进入',
    backlog: '已进入但有积压',
    entered: '已进入',
    'no-change': '无写入变化',
    changed: '有写入或更新',
    failed: '失败',
    skipped: '按策略跳过',
    'not-executed': '未执行',
    'zero-hits': '已执行但零命中',
    hits: '有命中',
    timeout: '超时',
    injected: '已注入',
    'not-injected': '未注入',
    completed: '已完成',
    incomplete: '未完成',
    cancelled: '已取消',
    interrupted: '已中断',
    partial: '部分结果',
    ok: '成功',
    used: '已使用',
    attempted: '已尝试',
    disabled: '未启用',
  };
  const findingWords = {
    'receive-time-unknown': '未观测到消息接收时间',
    'clock-skew': '本地时钟与宿主记录偏差较大',
    'admission-rejected': '消息未准入',
    'admission-not-admitted': '消息未正常准入',
    'formation-not-entered': '消息未进入记忆形成',
    'formation-failed': '记忆形成阶段报告失败',
    'formation-pending': '记忆形成有积压',
    'memory-write-failed': '记忆写入失败',
    'writes-unchanged': '已进入记忆形成，本轮没有写入变化（不等于故障）',
    'recall-timeout': '召回整体超时',
    'recall-skipped': '召回按策略跳过',
    'recall-selection-unavailable': '召回来源选择不可用',
    'semantic-timeout': '语义检索超时',
    'semantic-failed': '语义检索失败',
    'rerank-timeout': '重排超时',
    'rerank-failed': '重排失败',
    'recall-not-executed': '召回未执行',
    'raw-archive-missing': '原始档案不存在或不可见',
    'zero-hits': '已执行召回但零命中（可能本来没有匹配）',
    'all-hits-filtered': '命中项全部被过滤',
    'hits-explained-by-budget-trim': '召回有命中但未注入，预算裁剪足以解释',
    'hits-not-injected': '有命中但注入数为 0',
    'target-not-covered': '本轮候选未覆盖目标主题',
    'budget-trimmed': '候选被上下文预算裁剪',
    'material-not-in-input': '召回有材料但最终未进入输入',
    'tool-return-partial': '工具只返回部分结果',
    'tool-failed': '工具执行失败',
    'tool-cancelled': '工具调用被取消或中断',
    'model-request-not-sent': '最终模型请求未发送',
    'model-request-incomplete': '模型请求未完成',
    'related-material-not-in-request': '相关材料没有送达最终请求',
    'material-delivered-model-use-unknown': '相关材料已送达请求；模型是否使用无法判定',
  };
  return { findingWords, word: (code) => memoryWords[code] ?? String(code) };
}
function qxContextShellHtml() {
  return [
    '<header class="qx-stat-head"><div><p class="eyebrow">上下文 · 本机统计</p>',
    '<h2 id="qx-stat-title">模型看到了什么</h2></div>',
    '<span class="qx-stat-label">不显示原文</span></header>',
    '<p class="qx-stat-help">区分准备带入的内容、最近请求和整轮用量。这里只看统计，不改变记忆、工具或缓存。</p>',
    '<div id="qx-model-state" hidden><strong></strong><span></span><small></small></div>',
    '<div class="qx-stat-tiles"></div><div class="qx-stat-controls" hidden>',
    '<label>查看<select id="qx-stat-turn"></select></label>',
    '<label id="qx-stat-round-label">请求<select id="qx-stat-round"></select></label>',
    '<div class="qx-stat-step">',
    '<button class="btn small" type="button" id="qx-stat-back">上一次</button>',
    '<button class="btn small" type="button" id="qx-stat-next">下一次</button></div>',
    '<label id="qx-stat-compare-label">对照<select id="qx-stat-compare">',
    '<option value="request">前一个请求</option>',
    '<option value="turn">上一轮的同序请求</option></select></label></div>',
    '<p class="qx-stat-help" id="qx-stat-note" role="status"></p>',
    '<div class="qx-stat-tiles" id="qx-lifecycle" hidden></div>',
    '<p class="qx-stat-meta" hidden></p><div class="qx-stat-breakdown"></div>',
    '<section id="qx-memory-gap" class="qx-memory-gap" hidden><h3>记忆与工具 · 从回执看这轮</h3>',
    '<div class="qx-memory-findings" role="status"></div><dl class="qx-memory-grid"></dl>',
    '<div class="qx-export-actions">',
    '<button class="btn small" type="button" id="qx-export-copy">复制匿名 JSON</button>',
    '<button class="btn small" type="button" id="qx-export-json">下载 JSON</button>',
    '<button class="btn small" type="button" id="qx-export-md">下载可读摘要</button>',
    '<span id="qx-export-status" role="status"></span></div>',
    '<p class="qx-stat-help">只读已存回执；不重新召回、不调用模型。' +
      '本机视图保留关联所需字段，复制和下载只给匿名版本。</p></section>',
  ].join('');
}
function qxGapRows(diagnostics, fmt, vocab) {
  const evidence = diagnostics.evidence;
  const recall = evidence.recall;
  const candidates = evidence.candidates;
  const stageStates = diagnostics.diagnosis?.stageStates ?? {};
  const toolStatus = (tool) => tool.status ??
    (tool.ok === true ? 'ok' : tool.ok === false ? 'failed' : 'unknown');
  const toolText = evidence.tools.length
    ? evidence.tools.map((tool) => tool.name + '（' + vocab.word(toolStatus(tool)) + '）').join('、')
    : '本轮未观测到工具调用';
  const admissionDetail = evidence.admission.detail;
  const admissionNote = admissionDetail
    ? ' · ' + (typeof admissionDetail === 'string' ? admissionDetail : '见本地记录')
    : '';
  const sourceText = Array.isArray(recall.sources) && recall.sources.length
    ? recall.sources.join('、')
    : '未观测到';
  const rawArchive = evidence.archive.rawExists;
  const rawText = rawArchive === true ? '存在' : rawArchive === false ? '不存在/不可见' : '未知';
  const sent = evidence.finalRequest.sent;
  const sentText = sent === true ? '已发送' : sent === false ? '未发送' : '发送状态未知';
  return [
    ['消息准入', vocab.word(stageStates.admission) + admissionNote],
    ['记忆形成', vocab.word(stageStates.formation) + ' · 积压 ' +
      fmt.countText(evidence.formation.pending) + ' 项' + (evidence.formation.failed ? ' · 失败' : '')],
    ['记忆写入', vocab.word(stageStates.writes) + ' · 新增 ' + fmt.countText(evidence.writes.written) +
      ' / 更新 ' + fmt.countText(evidence.writes.updated) +
      ' / 失败 ' + fmt.countText(evidence.writes.failed)],
    ['召回', vocab.word(stageStates.recall) + ' · 来源 ' + sourceText],
    ['语义检索 / 重排', '语义 ' + vocab.word(recall.semantic ?? 'unknown') +
      ' / 重排 ' + vocab.word(recall.rerank ?? 'unknown')],
    ['候选与过滤', '召回命中 ' + fmt.countText(recall.hits) + ' · 命中后未注入 ' +
      fmt.countText(recall.filtered) + ' · 预算裁剪 ' + fmt.countText(candidates.budgetTrimmed)],
    ['实际注入', fmt.countText(recall.injected) + ' · 最终进入输入 ' + fmt.countText(candidates.actuallyInput)],
    ['原始档案', rawText],
    ['模型请求', sentText + ' · ' + vocab.word(stageStates.request)],
    ['工具', toolText],
  ];
}
function qxAnonymousMarkdown(anonymous, fmt, vocab) {
  const lines = [
    '# 千星本轮匿名诊断',
    '',
    '生成时间：' + anonymous.generatedAt + ' · 关联编号：' + (anonymous.turn.correlationId ?? '无'),
    '版本：千星 ' + (anonymous.versions.qx ?? '未知') +
      ' · WhaleLife ' + (anonymous.versions.whaleLife ?? '未知'),
    '渠道：' + (anonymous.turn.channelType ?? '未知') +
      ' · 模型：' + (anonymous.request.model ?? '未知'),
    '',
    '## 阶段',
    '',
  ];
  const stageLabels = [
    ['admission', '消息准入'],
    ['formation', '记忆形成'],
    ['writes', '记忆写入'],
    ['recall', '召回'],
    ['injection', '注入'],
    ['request', '模型请求'],
  ];
  for (const [key, label] of stageLabels) {
    lines.push('- ' + label + '：' + vocab.word(anonymous.memory.stages[key] ?? 'unknown'));
  }
  lines.push(
    '',
    '## 数量与耗时',
    '',
    '- 候选 ' + fmt.countText(anonymous.memory.candidates.selected) +
      ' · 命中 ' + fmt.countText(anonymous.memory.recall.hits) +
      ' · 过滤 ' + fmt.countText(anonymous.memory.recall.filtered) +
      ' · 预算裁剪 ' + fmt.countText(anonymous.memory.candidates.budgetTrimmed) +
      ' · 注入 ' + fmt.countText(anonymous.memory.recall.injected),
    '- 工具定义 ' + fmt.countText(anonymous.request.toolDefinitionCount) + ' 个 · 消息 ' +
      fmt.countText(anonymous.request.messageCount) + ' 条',
    '- 首字 ' + (anonymous.timings.firstTokenMs ?? '未知') + ' ms · 请求 ' +
      (anonymous.timings.requestMs ?? '未知') + ' ms · 整轮 ' +
      (anonymous.timings.turnMs ?? '未知') + ' ms',
    '',
  );
  const tools = anonymous.tools ?? [];
  const toolLines = tools.map((tool) => '- ' + tool.name + '：' + vocab.word(tool.status));
  lines.push('## 工具', '', tools.length ? toolLines.join('\n') : '- 未观测到工具调用', '');
  const findings = anonymous.findings ?? [];
  const findingLines = findings.map((finding) => '- ' +
    (finding.level === 'warn' ? '需排查' : '说明') + '：' +
    (vocab.findingWords[finding.code] ?? finding.code));
  lines.push('## 诊断提示', '', findings.length
    ? findingLines.join('\n')
    : '- 当前证据没有触发明确异常；未知项仍为未知。', '');
  const unknownStages = anonymous.unknownStages ?? [];
  if (unknownStages.length) lines.push('未观测项：' + unknownStages.join('、'), '');
  return lines.join('\n');
}
function qxPaintMemoryGap(target, observed, fmt, vocab) {
  const find = (selector) => target.querySelector(selector);
  const host = find('#qx-memory-gap');
  if (!host) return;
  const diagnostics = observed?.diagnostics;
  host.hidden = !diagnostics;
  if (!diagnostics) return;
  const status = find('#qx-export-status');
  status.textContent = '';
  const findingsEl = find('.qx-memory-findings');
  const grid = find('.qx-memory-grid');
  findingsEl.replaceChildren();
  const findings = diagnostics.diagnosis?.findings ?? [];
  for (const finding of findings) {
    const item = document.createElement('p');
    item.className = 'qx-memory-finding ' + finding.level;
    const prefix = finding.level === 'warn' ? '需排查：' : '说明：';
    item.textContent = prefix + (vocab.findingWords[finding.code] ?? finding.code);
    findingsEl.append(item);
  }
  const head = document.createElement('p');
  head.className = 'qx-stat-help';
  head.textContent = findings.length
    ? ''
    : (diagnostics.diagnosis
      ? '当前证据没有触发明确异常；未观测项仍为未知。'
      : '只有回执，尚无可判断的诊断。');
  findingsEl.append(head);
  grid.replaceChildren();
  for (const [label, text] of qxGapRows(diagnostics, fmt, vocab)) {
    const term = document.createElement('dt');
    term.textContent = label;
    const detail = document.createElement('dd');
    detail.textContent = text;
    grid.append(term, detail);
  }
  const anonymous = diagnostics.anonymous;
  const jsonText = anonymous ? JSON.stringify(anonymous, null, 2) : '';
  const markdownText = anonymous ? qxAnonymousMarkdown(anonymous, fmt, vocab) : '';
  const copyButton = find('#qx-export-copy');
  const saveJsonButton = find('#qx-export-json');
  const saveMdButton = find('#qx-export-md');
  for (const button of [copyButton, saveJsonButton, saveMdButton]) {
    button.disabled = !anonymous;
  }
  copyButton.onclick = async () => {
    try {
      await navigator.clipboard.writeText(jsonText);
      status.textContent = '已复制匿名 JSON';
    } catch {
      status.textContent = '剪贴板不可用，请用下载。';
    }
  };
  const download = (name, text, type) => {
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob([text], { type }));
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = '已导出 ' + name;
  };
  if (!anonymous) return;
  const suffix = anonymous.turn.correlationId ?? 'turn';
  const jsonName = 'qx-diagnostics-' + suffix + '.json';
  const mdName = 'qx-diagnostics-' + suffix + '.md';
  saveJsonButton.onclick = () => download(jsonName, jsonText, 'application/json');
  saveMdButton.onclick = () => download(mdName, markdownText, 'text/markdown;charset=utf-8');
}
function qxPaintBackground(target, rows, fmt) {
  const panel = document.createElement('details');
  panel.className = 'qx-background';
  panel.innerHTML = '<summary>后台记录 · 最近 20 条</summary><p class="qx-stat-help">' +
    '本机主人范围，日记按尝试时间显示当前状态。辅助审核显示请求结果，实际整理单列。空检查不记入。</p>';
  const labels = { saved: '已保存', attempted: '已尝试', uncertain: '结果未确认', withdrawn: '已撤回' };
  for (const row of rows) {
    const line = document.createElement('p');
    let text;
    if (row.kind === 'review') {
      text = '记忆辅助审核 · ' + (row.ok ? '请求成功' : '请求未完成') + ' · ' + fmt.timing(row.total_ms) +
        ' · 输入 ' + fmt.n(row.prompt_tokens) + ' / 输出 ' + fmt.n(row.completion_tokens);
    } else if (row.kind === 'diary') {
      text = '日记 · ' + (labels[row.state] ?? '未知');
    } else {
      text = '记忆整理 · 新增 ' + fmt.n(row.created) + ' · 更新 ' + fmt.n(row.updated) +
        ' · 归档 ' + fmt.n(row.archived);
    }
    line.textContent = fmt.fmt(row.at) + '　' + text;
    panel.append(line);
  }
  if (!rows.length) panel.append('暂无记录');
  target.querySelector('header').after(panel);
}
function qxPaintModelState(target, modelState, fmt) {
  const find = (selector) => target.querySelector(selector);
  const { current, latest, previous, change, changedAt, status, failureAt } = modelState;
  const badges = { first: '尚未回答', pending: '待首次成功', renamed: '仅改名', active: '已用于回复' };
  const modelLabel = (model) => model.reported ?? (model.requested || '未知') + '（未实报）';
  find('#qx-model-state').hidden = false;
  find('#qx-model-state strong').textContent =
    (current.name ?? current.requested ?? '当前对话') + ' · ' + badges[status];
  const lastLine = latest
    ? '　上次回答 ' + modelLabel(latest) + ' · ' + fmt.fmt(Date.parse(latest.at))
    : '';
  find('#qx-model-state span').textContent = '请求 ' + (current.requested ?? '未知') + lastLine;
  find('#qx-model-state small').textContent = [
    failureAt ? '最近请求失败 · ' + fmt.fmt(Date.parse(failureAt)) : '',
    previous ? '此前 ' + modelLabel(previous) + ' · ' + change + ' · ' +
      fmt.fmt(Date.parse(changedAt)) : '',
    '接入端可能返回别名，不代表已核实底层版本。',
  ].filter(Boolean).join('　');
}
function qxPaintLifecycle(lifecycle, view, turns, fmt, lines) {
  lines.push('当前计划不含尚未提交的输入、后续工具结果或动态检索。它不是一次实际请求。');
  const { daily, hip, life, journal, extraction } = view;
  const cards = [];
  if (daily) {
    let reason = '暂无合适的完整交流可整理';
    if (!daily.input) reason = '窗口未知，保留原文';
    else if (daily.result === 'failed') reason = '整理未成功，原档仍在';
    else if (daily.paused) reason = '已暂停';
    else if (daily.before < daily.trigger) reason = '还未触发';
    else if (daily.result === 'written') reason = '已整理';
    else if (daily.fixed >= daily.trigger) reason = '固定内容已达整理线';
    lines.push('最近一轮：' + reason + '。输入预算 ' + fmt.n(daily.input) + '，触发 ' +
      fmt.n(daily.trigger) + '，目标 ' + fmt.n(daily.target) + '；含工具和本轮检索的估算 ' +
      fmt.n(daily.before) + ' → ' + fmt.n(daily.after) + '，保留 ' + fmt.n(daily.recent) + ' 轮。');
    if (daily.covered) {
      const endHint = daily.range?.incomplete ? '（部分时间未知）' : '';
      lines.push('最近一次整理 ' + fmt.n(daily.covered) + ' 条：' +
        fmt.fmt(Date.parse(daily.range?.start)) + ' 至 ' + fmt.fmt(Date.parse(daily.range?.end)) +
        endHint + '。');
    }
  }
  if (extraction) {
    const eligibleText = extraction.failed ? '未完成' : '可查 ' + fmt.n(extraction.eligible) + ' 条';
    const checked = fmt.n(extraction.total) + ' 条 · 排除 ' +
      fmt.n(extraction.total - extraction.eligible - extraction.pending - extraction.quoteOnly) +
      ' · 仅原档 ' + fmt.n(extraction.quoteOnly) + ' · 待核对 ' + fmt.n(extraction.pending);
    cards.push(fmt.tile('交流提取 · 上轮', eligibleText, extraction.failed ? '原档仍在' : '检查 ' + checked));
  }
  if (hip) {
    const labels = {
      disabled: '已关闭',
      pending: '等待首次检查',
      due: '空闲时整理',
      unchanged: '暂无更新',
      'not-due': '未到时间',
    };
    const last = hip.success
      ? '上次 ' + fmt.fmt(hip.success) + ' · 新增或更新 ' + fmt.n(hip.changed) + ' 条'
      : '尚未整理';
    const next = hip.next ? ' · 下次 ' + fmt.fmt(hip.next) + ' 起' : '';
    cards.push(fmt.tile('海马体整理', labels[hip.status], last + next));
  }
  if (life) {
    const states = { saved: '已保存', uncertain: '未确认成功', attempted: '已发起', withdrawn: '已撤回' };
    const clock = /^\d\d:\d\d$/.test(life.daily_at) ? '每天 ' + life.daily_at : '已开启';
    const day = journal && /^\d{4}-\d\d-\d\d$/.test(journal.day) ? journal.day : '';
    const headline = life.paused ? '已暂停' : life.enabled ? clock : '未开启';
    const diaryNote = journal ? ' · ' + day + ' ' + states[journal.state] : '';
    cards.push(fmt.tile('生活日记', headline, '日常记忆' + (life.auto ? '开启' : '未开启') + diaryNote));
  }
  lifecycle.innerHTML = cards.join('');
  lifecycle.hidden = !cards.length;
  if (!view.recent) lines.push('历史已关闭，近期请求不在这里显示。');
  else if (!turns.length) lines.push('本会话暂无可显示的模型请求。');
  else if (!turns[0]?.requests?.at(-1)?.context) {
    lines.push('较早的请求只有用量回执，未保存逐项估算；可在列表切换查看。');
  }
}
function qxPaintTurnNotes(request, baseline, previous, fmt, lines) {
  lines.push(request?.ok
    ? '此处是交给模型适配层的输入结构，不是服务器分词。'
    : '请求未完成，不能据此推断没有计费。');
  if (!previous) lines.push('所选对照缺少组成，差值不补零。');
  if (request?.wireAttempts > 1) lines.push('同一请求发现多次提交；实际用量仅为最终返回。');
  else if (request?.wireAttempts !== 1) lines.push('未观测到可核对的单次线上序列。');
  if (request?.usage?.cache_basis === 'inconsistent') {
    lines.push('服务商的缓存拆分冲突，本次命中率未知。');
  }
  if (request?.modelChanged) lines.push('模型或供应商配置有变化。');
  if (fmt.num(request?.firstChangedMessage) > 0) {
    lines.push('相邻本地序列从第 ' + request.firstChangedMessage + ' 条出现变化，不能据此断定缓存变化原因。');
  }
  const oldPrompt = fmt.num(baseline?.usage?.prompt_tokens);
  const newPrompt = fmt.num(request?.usage?.prompt_tokens);
  if (oldPrompt === null || newPrompt === null) return;
  const oldRatio = fmt.fraction(baseline?.usage);
  const newRatio = fmt.fraction(request?.usage);
  const ratioNote = oldRatio !== null && newRatio !== null
    ? '，缓存 ' + fmt.sign(newRatio - oldRatio, (points) => points.toFixed(2)) + ' 个百分点。'
    : '。';
  lines.push('相对所选对照：服务商输入 ' + fmt.sign(newPrompt - oldPrompt, fmt.n) + ' token' + ratioNote);
}
function qxPaintBreakdown(target, reading, previous, isPlan, fmt) {
  const breakdown = target.querySelector('.qx-stat-breakdown');
  if (!reading) {
    breakdown.innerHTML = '<p class="qx-stat-help">本次无可核对的逐项估算。服务商用量单列在上方。</p>';
    return;
  }
  const groups = [
    ['system', '系统与人格'],
    ['history', '历史对话'],
    ['longTermMemory', '记忆与日记'],
    ['summary', '压缩摘要'],
    ['pluginReference', '插件参考资料'],
    ['toolDefinitions', '工具定义'],
    ['toolMessages', '工具调用与结果'],
    ['hostTime', '当前时间与来源'],
    ['input', '本轮已有输入'],
    ['unattributed', '未归类'],
  ];
  const values = groups.map(([key]) => fmt.num(reading.tokens?.[key]) ?? 0);
  const max = Math.max(1, ...values);
  const deltaCell = (delta) => {
    if (delta === null) return '—';
    const mark = delta > 0 ? '+' : delta < 0 ? '−' : '';
    return mark + fmt.n(Math.abs(delta));
  };
  const body = groups.map(([key, label], index) => {
    const value = values[index];
    const previousValue = fmt.num(previous?.tokens?.[key]);
    const delta = previousValue === null ? null : value - previousValue;
    const fill = Math.round((value / max) * 100);
    return '<tr><th scope="row">' + label + '</th><td>' +
      '<span class="qx-stat-bar" style="--fill:' + fill + '%" aria-hidden="true"></span>' +
      '<span>' + fmt.n(value) + '</span></td><td>' + deltaCell(delta) + '</td></tr>';
  }).join('');
  breakdown.innerHTML = '<div class="qx-stat-foot">' + fmt.n(reading.messageCount) + ' 条消息 · ' +
    fmt.n(reading.toolCount) + ' 项工具定义 · ' + fmt.n(reading.images) +
    ' 张图。分类按宿主标识估算，系统与人格未强拆；不计图片编码和协议封装，不能拿各项相加替代总用量。</div>' +
    '<table><caption>输入组成 · ' + (isPlan ? '当前计划' : '选中请求') + '</caption><thead>' +
    '<tr><th scope="col">类别</th><th scope="col">约 token</th><th scope="col">变化</th></tr></thead>' +
    '<tbody>' + body + '</tbody></table>';
}
function qxPaintTurnView(target, view, expected, limit, turns, state, detail, fmt, vocab) {
  const find = (selector) => target.querySelector(selector);
  const { ti, ri } = state;
  const compare = find('#qx-stat-compare');
  const chosen = turns[ti];
  const observed = chosen ?? turns[0];
  const request = chosen?.requests?.[ri];
  const latest = request ?? observed?.requests?.at(-1);
  let baseline;
  if (compare.value === 'turn') {
    baseline = turns[ti + 1]?.requests.find((item) => item.round === request?.round);
  } else if (ri > 0) {
    baseline = chosen?.requests[ri - 1];
  } else {
    baseline = turns[ti + 1]?.requests?.at(-1);
  }
  const isPlanView = ti === -1;
  const reading = isPlanView ? view.plan : request?.context;
  const previous = baseline?.context;
  find('#qx-stat-round-label').hidden = isPlanView;
  find('#qx-stat-compare-label').hidden = isPlanView;
  find('.qx-stat-step').hidden = isPlanView;
  find('#qx-stat-back').disabled = ri <= 0;
  find('#qx-stat-next').disabled = ri >= (chosen?.requests?.length ?? 0) - 1;
  if (detail) find('#qx-stat-compare-label').hidden = true;
  const planText = expected
    ? '输入 ' + fmt.n(expected.input_tokens) + ' · 预留输出 ' + fmt.n(expected.reserved_output_tokens)
    : '尚无计划估算';
  const fullRound = observed?.knownComplete && !observed.possibleRetries;
  let completeness = '尚无模型请求';
  if (observed) {
    const declared = fmt.num(observed.declared) !== null ? '/' + observed.declared : '';
    const retryNote = observed.possibleRetries ? ' · 存在重试，只计最终返回' : '';
    const prefix = fullRound ? '整轮 ' : '已观测 ';
    completeness = prefix + observed.requests.length + declared + ' 次' + retryNote;
  }
  let firstTile;
  if (detail) {
    const recordNote = fmt.fmt(observed.stamp) + ' · ' +
      (observed.knownComplete ? '记录完整' : '记录不完整');
    firstTile = fmt.tile('本轮请求', fmt.n(observed.requests.length), recordNote);
  } else {
    const planNote = planText + (fmt.num(limit) > 0 ? ' / 上限 ' + fmt.n(limit) : ' · 上限未知');
    firstTile = fmt.tile('当前计划 · 宿主估算', fmt.n(expected?.total_tokens), planNote);
  }
  const latestTitle = latest
    ? (ti < 0 ? '最近请求' : '选中请求') + ' · 第 ' + latest.round + ' 次缓存'
    : '请求缓存';
  const totalTitle = observed && !fullRound
    ? '已观测请求缓存 · 以输入量加权'
    : '整轮缓存 · 以输入量加权';
  const totalNote = completeness + (observed ? ' · ' + fmt.tokensWithCache(observed.totals) : '') +
    (observed?.estimatedCacheParts ? ' · 含按返回数据补算' : '');
  find('.qx-stat-tiles').innerHTML = firstTile +
    fmt.tile(latestTitle, fmt.ratio(latest?.usage), fmt.tokensWithCache(latest?.usage)) +
    fmt.tile(totalTitle, fmt.ratio(observed?.totals), totalNote);
  const meta = find('.qx-stat-meta');
  meta.hidden = !latest;
  if (latest) {
    const reported = fmt.money(latest.reportedCost?.total, latest.reportedCost?.currency);
    const reference = latest.referenceCost;
    let costText = '费用未实报';
    if (reported) {
      costText = '费用实报 ' + reported;
    } else if (reference) {
      const upper = reference.min === reference.max ? '' : ' 至 ' + fmt.money(reference.max, 'CNY');
      costText = '费用未实报 · 公开价参考 ' + fmt.money(reference.min, 'CNY') + upper;
    }
    const contextLine = latest.context
      ? '消息 ' + fmt.n(latest.context.messageCount) + ' 条 · 工具定义 ' +
        fmt.n(latest.context.toolCount) + ' 个'
      : null;
    meta.textContent = [
      '匿名统计：' + (latest.requestedModel ?? '未知') +
        (latest.responseModel ? ' / 实报 ' + latest.responseModel : ''),
      contextLine,
      latest.compression === true ? '本轮更新了压缩交接' : null,
      '该请求 ' + fmt.timing(latest.elapsedMs) + ' · 首字 ' + fmt.timing(latest.firstVisibleMs) +
        ' · ' + costText,
      observed?.elapsedMs != null ? '宿主整轮耗时 ' + fmt.timing(observed.elapsedMs) : null,
    ].filter(Boolean).join(' ｜ ');
  }
  const lines = [];
  const lifecycle = find('#qx-lifecycle');
  lifecycle.hidden = true;
  if (isPlanView) qxPaintLifecycle(lifecycle, view, turns, fmt, lines);
  else qxPaintTurnNotes(request, baseline, previous, fmt, lines);
  if (view.recent?.partial) lines.push('近期列表受保留期与条数限制。');
  find('#qx-stat-note').textContent = lines.join(' ');
  qxPaintMemoryGap(target, observed, fmt, vocab);
  qxPaintBreakdown(target, reading, previous, isPlanView, fmt);
}
async function showQxDetail(app, id) {
  const session = app.state.session;
  const box = document.createElement('dialog');
  box.className = 'qx-turn-dialog';
  box.setAttribute('aria-label', '本轮详情');
  box.innerHTML = '<form method="dialog"><button class="btn small">关闭</button></form>' +
    '<section id="qx-context-inspector">正在读取本轮统计…</section>';
  box.onclose = () => box.remove();
  document.body.append(box);
  box.showModal();
  const target = box.querySelector('section');
  try {
    const query = new URLSearchParams({ id: session, reply: id });
    const value = await api('/api/session/context?' + query);
    if (!box.open || app.state.session !== session) return box.close();
    const turns = value.qx_context?.recent?.turns;
    if (turns?.length === 1) {
      paintQxContext(target, value, true);
      return;
    }
    target.textContent = value.qx_context?.recent === null
      ? '历史已关闭。'
      : '没有可唯一对应的请求记录。旧回复、本地回答或已过期的记录可能没有详情。';
  } catch {
    target.textContent = '本轮统计读取失败，请稍后再试。';
  }
}
function paintQxContext(target, value, detail = false) {
  if (!target) return;
  const fmt = qxCreateFmt();
  const vocab = qxMemoryVocab();
  const view = value?.qx_context;
  const expected = value?.context_estimate;
  const limit = value?.model?.context_window;
  const turns = Array.isArray(view?.recent?.turns) ? view.recent.turns : [];
  target.innerHTML = qxContextShellHtml();
  const find = (selector) => target.querySelector(selector);
  const note = find('#qx-stat-note');
  const picked = find('#qx-stat-turn');
  const round = find('#qx-stat-round');
  const compare = find('#qx-stat-compare');
  if (!view) {
    note.textContent = value?.error ? '未读到当前上下文。' : '仅在当前的千星本机私人会话中显示。';
    return;
  }
  if (detail) {
    find('#qx-stat-title').textContent = '本轮详情';
    find('.qx-stat-help').textContent = '仅显示这条回复的请求与用量。各项输入为本机估算。';
    picked.parentElement.hidden = true;
  } else if (view.background) {
    qxPaintBackground(target, view.background, fmt);
  }
  if (!detail && view.dialogueModel) qxPaintModelState(target, view.dialogueModel, fmt);
  const option = (text, number) => new Option(text, String(number));
  const turnOptions = turns.map((row, index) => {
    const name = (index === 0 ? '最近一轮' : '往前 ' + index + ' 轮') + ' · ' + fmt.fmt(row.stamp);
    return option(name, index);
  });
  picked.append(option('当前计划（未发送）', -1), ...turnOptions);
  find('.qx-stat-controls').hidden = false;
  const hasContext = detail || turns[0]?.requests?.at(-1)?.context;
  const state = { ti: hasContext ? 0 : -1, ri: 0 };
  picked.value = String(state.ti);
  const paint = () => qxPaintTurnView(target, view, expected, limit, turns, state, detail, fmt, vocab);
  function selectRounds() {
    const rows = turns[state.ti]?.requests ?? [];
    const roundOptions = rows.map((row, index) =>
      option('第 ' + row.round + ' 次 · ' + fmt.fmt(row.stamp), index));
    round.replaceChildren(...roundOptions);
    state.ri = Math.max(0, rows.length - 1);
    round.value = String(state.ri);
  }
  picked.onchange = () => {
    state.ti = Number(picked.value);
    selectRounds();
    paint();
  };
  round.onchange = () => {
    state.ri = Number(round.value);
    paint();
  };
  compare.onchange = paint;
  find('#qx-stat-back').onclick = () => {
    if (state.ri <= 0) return;
    state.ri -= 1;
    round.value = String(state.ri);
    paint();
  };
  find('#qx-stat-next').onclick = () => {
    const last = (turns[state.ti]?.requests?.length ?? 0) - 1;
    if (state.ri >= last) return;
    state.ri += 1;
    round.value = String(state.ri);
    paint();
  };
  selectRounds();
  paint();
}
const css = `
#messages .qx-detail {
  display: block;
  margin: .35rem 0 0 auto;
  padding: 4px 8px;
  border: 0;
  background: transparent;
  font-size: 12px;
  color: var(--muted);
  cursor: pointer;
}
#messages .qx-detail:hover {
  color: var(--accent);
  text-decoration: underline;
}
dialog.qx-turn-dialog {
  width: min(760px, 94vw);
  max-height: 88dvh;
  overflow: auto;
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--line);
  border-radius: 18px;
  padding: 0;
}
.qx-turn-dialog::backdrop {
  background: #14203955;
}
.qx-turn-dialog form {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--surface);
  text-align: right;
  padding: 10px 14px 0;
}
#qx-context-inspector .qx-background {
  margin: 10px 0;
  padding: 12px;
  border-radius: 10px;
  background: var(--bg);
  font-size: 13px;
  line-height: 1.8;
}
.qx-background summary {
  cursor: pointer;
  color: var(--accent);
}
#qx-context-inspector {
  padding: clamp(12px, 2.5vw, 20px);
  margin-bottom: 14px;
  min-width: 0;
  overflow-wrap: anywhere;
}
#qx-context-inspector :is(h2, p) {
  margin: 0;
}
#qx-context-inspector .qx-stat-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
#qx-context-inspector h2 {
  font-size: 20px;
  margin: .2rem 0 0;
}
#qx-context-inspector .eyebrow,
#qx-context-inspector .qx-stat-help {
  color: var(--muted);
  font-size: 12px;
}
#qx-model-state:not([hidden]) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 16px;
  margin-bottom: 12px;
  padding: 12px 14px;
  background: color-mix(in srgb, var(--primary, #5b54bd) 7%, var(--bg));
  border-radius: 12px;
  overflow-wrap: anywhere;
  font-size: 13px;
}
#qx-model-state small {
  flex-basis: 100%;
  color: var(--muted);
}
#qx-context-inspector .qx-stat-label {
  font-size: 11px;
  padding: 3px 7px;
  background: var(--accent-soft);
  color: var(--accent);
  border-radius: 99px;
}
#qx-context-inspector :is(.qx-stat-help, .qx-stat-foot) {
  margin-block: 7px 10px;
}
#qx-context-inspector :is(.qx-stat-foot, .qx-stat-meta) {
  font-size: 12px;
  color: var(--muted);
}
#qx-context-inspector .qx-stat-meta {
  margin: 9px 0;
  padding: 8px 10px;
  background: var(--bg);
  border-radius: 8px;
}
#qx-context-inspector .qx-stat-tiles {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 10px;
}
#qx-context-inspector .qx-stat-tile {
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--bg);
  display: grid;
  gap: 2px;
}
#qx-context-inspector .qx-stat-tile > span {
  color: var(--muted);
  font-size: 12px;
}
#qx-context-inspector .qx-stat-tile > strong {
  font-size: clamp(18px, 2vw, 25px);
  line-height: 1.3;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}
#qx-context-inspector .qx-stat-tile > small {
  font-size: 11px;
}
#qx-context-inspector #qx-lifecycle strong {
  font-size: 16px;
  color: var(--accent);
}
#qx-context-inspector :is(.qx-stat-controls, .qx-stat-step) {
  display: flex;
  align-items: end;
  gap: 8px;
  flex-wrap: wrap;
}
#qx-context-inspector [hidden] {
  display: none !important;
}
#qx-context-inspector .qx-stat-controls label {
  display: grid;
  flex: 1 1 9rem;
  gap: 3px;
  color: var(--text);
  min-width: 0;
  font-size: 12px;
}
#qx-context-inspector .qx-stat-controls select {
  width: 100%;
  min-height: 36px;
  padding: 6px 8px;
}
#qx-context-inspector :is(button, select):focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
#qx-context-inspector table {
  width: 100%;
  border-spacing: 0;
  table-layout: fixed;
  text-align: left;
  font-variant-numeric: tabular-nums;
}
#qx-context-inspector caption {
  text-align: left;
  font-size: 13px;
  font-weight: 650;
  padding: 6px 0;
}
#qx-context-inspector table :is(th, td) {
  border-bottom: 1px solid var(--line);
  padding: 5px 6px;
  font-size: 12px;
}
#qx-context-inspector thead th {
  color: var(--muted);
  font-weight: 550;
}
#qx-context-inspector table th:first-child {
  width: 43%;
}
#qx-context-inspector table :is(th:last-child, td:last-child) {
  width: 23%;
  text-align: right;
}
#qx-context-inspector tbody th {
  font-weight: 550;
}
#qx-context-inspector tbody td:nth-child(2) {
  position: relative;
  text-align: right;
  isolation: isolate;
}
#qx-context-inspector .qx-stat-bar {
  position: absolute;
  z-index: -1;
  left: 4px;
  top: 5px;
  height: calc(100% - 10px);
  width: var(--fill);
  max-width: calc(100% - 8px);
  border-radius: 5px;
  background: var(--accent-soft);
}
#qx-context-inspector .qx-memory-gap {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}
#qx-context-inspector .qx-memory-gap h3 {
  font-size: 15px;
  margin: 0 0 8px;
}
#qx-context-inspector .qx-memory-finding {
  margin: 4px 0;
  padding: 5px 8px;
  border-radius: 7px;
  font-size: 12px;
  background: var(--bg);
}
#qx-context-inspector .qx-memory-finding.warn {
  background: color-mix(in srgb, #d9822b 14%, var(--bg));
}
#qx-context-inspector .qx-memory-grid {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 5px 12px;
  margin: 8px 0;
  font-size: 12px;
}
#qx-context-inspector .qx-memory-grid dt {
  color: var(--muted);
}
#qx-context-inspector .qx-memory-grid dd {
  margin: 0;
  overflow-wrap: anywhere;
}
#qx-context-inspector .qx-export-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin: 10px 0 6px;
}
#qx-context-inspector .qx-export-actions span {
  font-size: 12px;
  color: var(--muted);
}
@media (max-width: 620px) {
  #qx-context-inspector .qx-stat-tiles {
    grid-template-columns: minmax(0, 1fr);
  }
  #qx-context-inspector .qx-stat-tile {
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 2px 6px;
  }
  #qx-context-inspector .qx-stat-tile small {
    grid-column: 1 / -1;
  }
}
`;
const consoleFunctions = [
  qxCreateFmt,
  qxMemoryVocab,
  qxContextShellHtml,
  qxGapRows,
  qxAnonymousMarkdown,
  qxPaintMemoryGap,
  qxPaintBackground,
  qxPaintModelState,
  qxPaintLifecycle,
  qxPaintTurnNotes,
  qxPaintBreakdown,
  qxPaintTurnView,
  showQxDetail,
  paintQxContext,
];
export const contextConsole = 'const qxContextStyle = document.createElement("style");\n'
  + 'qxContextStyle.textContent = ' + JSON.stringify(css) + ';\n'
  + 'document.head.append(qxContextStyle);\n'
  + consoleFunctions.map((fn) => fn.toString()).join('\n') + '\n';
