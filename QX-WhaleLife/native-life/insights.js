/** 上下文洞察前端：直接读取 /plugins/qx-life/continuity(cacheView) 真实本机指标，零伪造数据、纯 SVG 图表与完整分页。 */
import { buildPageRange } from './pager-ui.js';

const $ = id => document.getElementById(id);

const ACTIVITY_LABELS = {
  desktop: '桌面私聊',
  'qq-dm': 'QQ 主人私聊',
  'qq-group': 'QQ 群聊',
  world: '自主唤醒',
  memory: '记忆整理',
  compression: '会话压缩',
  art: '绘图',
  video: '视频',
  engineering: '工程',
};

const POLICY_LABELS = {
  balanced: '均衡',
  quality: '质量优先',
  saving: '省流优先',
  custom: '自定义',
};

const SLICE_COLORS = [
  'var(--blue)',
  'var(--amber)',
  'var(--green)',
  'var(--violet)',
  'var(--orange)',
  'var(--cyan)',
  'var(--teal)',
  'var(--indigo)',
  'var(--rose)',
  'var(--slate)',
];

const state = {
  session: null,
  period: '30d',
  activity: '',
  model: '',
  page: 1,
  pageSize: 20,
  heatMetric: 'tokens',
  rightMode: 'timing',
  latest: null,
  requestId: 0,
};

function fmtCompact(value) {
  if (!Number.isFinite(value) || value < 0) return '—';
  if (value >= 1e9) return (value / 1e9).toFixed(2).replace(/\.?0+$/u, '') + 'B';
  if (value >= 1e6) return (value / 1e6).toFixed(1).replace(/\.0$/u, '') + 'M';
  if (value >= 1e3) return (value / 1e3).toFixed(1).replace(/\.0$/u, '') + 'K';
  return Math.round(value).toLocaleString('zh-CN');
}

function fmtDuration(ms) {
  if (!Number.isFinite(ms)) return '—';
  if (ms === 0) return '0s';
  if (ms < 1000) return Math.round(ms) + 'ms';
  const totalSec = Math.round(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return `${hours}h${mins}m`;
  if (mins > 0) return `${mins}m${secs}s`;
  return `${secs}s`;
}

function fmtMoney(amount, currency = 'CNY') {
  if (!Number.isFinite(amount) || amount < 0) return '—';
  const sym = { USD: '$', CNY: '¥' }[currency] ?? currency + ' ';
  if (amount === 0) return sym + '0.00';
  if (amount < 0.01) return sym + amount.toFixed(4);
  return sym + amount.toFixed(2);
}

function costLabel(cost) {
  return (cost.basis === 'reported' ? '实报 ' : '估算 ') + cost.currency;
}

function costRange({ min, max, currency }) {
  const low = fmtMoney(min, currency);
  return min === max ? low : low + '–' + fmtMoney(max, currency);
}

function fmtPercent(ratio) {
  if (!Number.isFinite(ratio)) return '—';
  return (ratio * 100).toFixed(2) + '%';
}

function fmtStamp(ms) {
  if (!Number.isFinite(ms)) return '—';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ms));
}

function setStatus(text, isError = false) {
  const el = $('ins-status');
  el.textContent = text;
  el.dataset.error = isError ? 'true' : 'false';
}

function showTooltip(event, text) {
  const tip = $('ins-tooltip');
  tip.textContent = text;
  tip.hidden = false;
  const x = Math.min(window.innerWidth - tip.offsetWidth - 14, event.clientX + 14);
  const y = Math.min(window.innerHeight - tip.offsetHeight - 14, event.clientY + 14);
  tip.style.left = Math.max(8, x) + 'px';
  tip.style.top = Math.max(8, y) + 'px';
}

function hideTooltip() {
  $('ins-tooltip').hidden = true;
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(data.error || `请求失败（HTTP ${response.status}）`);
  return data;
}

async function resolveSession() {
  const res = await fetch('/api/session/current');
  if (!res.ok) throw Error('请先在千星工作台打开桌面私聊会话。');
  const data = await res.json();
  if (!data?.id) throw Error('未检测到当前私聊会话。');
  state.session = data.id;
}

function syncSelect(select, values, current, labelFn, allLabel) {
  const opts = [`<option value="">${allLabel}</option>`];
  for (const val of values) {
    const selected = val === current ? ' selected' : '';
    opts.push(`<option value="${val.replaceAll('"', '&quot;')}"${selected}>${labelFn(val)}</option>`);
  }
  select.innerHTML = opts.join('');
}

function renderKpis(cache) {
  const ins = cache.insights;
  const t = ins.totals;
  $('ins-range-label').textContent = `${ins.range.fromDay} → ${ins.range.toDay}`;
  $('ins-policy-badge').textContent = `缓存策略：${POLICY_LABELS[cache.policy?.mode] || '均衡'}`;

  $('kpi-sessions').textContent = t.sessions.toLocaleString('zh-CN');
  $('kpi-sessions-sub').textContent = `轮次 ${fmtCompact(t.turns)} · 请求 ${fmtCompact(t.requests)}`;

  const coverage = cache.summary.coverage;
  const known = coverage.prompt_tokens + coverage.completion_tokens;
  const partial = known < t.requests * 2;
  $('kpi-tokens').textContent = t.requests && !known ? '—' : fmtCompact(t.totalTokens);
  const input = coverage.prompt_tokens ? fmtCompact(t.promptTokens) : '—';
  const output = coverage.completion_tokens ? fmtCompact(t.completionTokens) : '—';
  $('kpi-tokens-sub').textContent = (partial ? '已知用量 · ' : '') + '输入 ' + input + ' · 输出 ' + output;

  const costCard = $('kpi-cost');
  costCard.classList.toggle('multiple', t.costs.length > 1);
  costCard.textContent = t.costs.map(cost => costLabel(cost) + ' ' + costRange(cost)).join('\n') || '未计价';
  $('kpi-cost-sub').textContent = t.costs.map(cost =>
    costLabel(cost) + ' ' + cost.requests + '/' + t.requests + ' 次'
  ).join(' · ') || '已计价 0/' + t.requests + ' 次请求';

  $('kpi-cache').textContent = fmtPercent(t.cacheHitRatio);
  const saveText = t.cacheSavings?.max > 0 ? ` · 约省 ${fmtMoney((t.cacheSavings.min + t.cacheSavings.max) / 2)}` : '';
  $('kpi-cache-sub').textContent = `覆盖 ${t.cacheCoveredRequests}/${t.requests} 次请求${saveText}`;

  $('kpi-tools').textContent = t.requests && !t.toolCoverage ? '—' : fmtCompact(t.toolRequests);
  const average = t.toolRequests ? ' · 均 ' + t.avgToolDefinitions + ' 项工具' : '';
  $('kpi-tools-sub').textContent = `覆盖 ${t.toolCoverage}/${t.requests} · 多轮 ${t.multiRoundTurns} 轮` + average;

  const timed = coverage.total_ms || coverage.turn_ms;
  $('kpi-duration').textContent = t.requests && !timed ? '—' : fmtDuration(t.totalMs);
  const tpsText = Number.isFinite(t.avgTps) ? `${Math.round(t.avgTps)} tok/s` : '—';
  const ttftText = Number.isFinite(t.ttftAvgMs) ? fmtDuration(t.ttftAvgMs) : '—';
  $('kpi-duration-sub').textContent = `速度 ${tpsText} · 首字 ${ttftText}`;
  $('ins-speed-badge').textContent = Number.isFinite(t.avgTps) ? `输出速度 ${Math.round(t.avgTps)} tok/s` : '输出速度 —';
}

function tokenLabel({ requests, tokenFields, tokens }) {
  if (requests && !tokenFields) return '未知';
  return (tokenFields < requests * 2 ? '已知 ' : '') + fmtCompact(tokens);
}

function renderTrendChart(cache) {
  const ins = cache.insights;
  const wrap = $('ins-trend-chart');
  const titleMap = { today: '今日分时用量', '7d': '近 7 天用量', '30d': '近 30 天用量' };
  $('trend-heading-text').textContent = titleMap[state.period] || '近期用量';
  const selector = $('ins-cost-series');
  const previous = selector.value;
  selector.replaceChildren(...ins.totals.costs.map(cost => {
    const option = document.createElement('option');
    option.value = costLabel(cost);
    option.textContent = option.value + (cost.min === cost.max ? '' : '（区间中点）');
    option.selected = previous === option.value;
    return option;
  }));
  $('ins-cost-legend').hidden = !ins.totals.costs.length;
  const selected = ins.totals.costs.find(cost => costLabel(cost) === selector.value);
  const buckets = state.period === 'today' ? ins.hourly : ins.daily;
  const series = buckets.map(item => {
    const match = item.costs.find(cost => costLabel(cost) === selector.value);
    return { ...item, cost: match ? (match.min + match.max) / 2 : null };
  });
  if (!series.length || series.every(item => !item.requests)) {
    wrap.innerHTML = '<div class="ins-empty">当前筛选范围内还没有模型请求记录。发一条消息后刷新即可看到趋势。</div>';
    return;
  }

  const width = 920;
  const height = 196;
  const pad = { top: 22, right: 94, bottom: 28, left: 54 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const maxTok = Math.max(1, ...series.map(d => d.tokens));
  const maxCost = Math.max(0.0001, ...series.map(d => d.cost ?? 0));
  const hasAnyCost = series.some(d => (d.cost ?? 0) > 0);
  const slotW = plotW / series.length;
  const barW = Math.max(4, Math.min(18, slotW * 0.34));
  const labelEvery = series.length > 16 ? 3 : series.length > 10 ? 2 : 1;

  const gridLines = [0, 0.25, 0.5, 0.75, 1].map(frac => {
    const y = pad.top + plotH * (1 - frac);
    const leftLabel = frac === 0 ? '0' : fmtCompact(maxTok * frac);
    const rightLabel = !hasAnyCost ? '' : frac === 0 ? '0' : fmtMoney(maxCost * frac, selected.currency);
    return `
      <line class="ins-grid-line" x1="${pad.left}" y1="${y.toFixed(1)}" x2="${width - pad.right}" y2="${y.toFixed(1)}"/>
      <text class="ins-axis-text" x="${pad.left - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end">${leftLabel}</text>
      ${rightLabel ? `<text class="ins-axis-text" x="${width - pad.right + 8}" y="${(y + 4).toFixed(1)}" text-anchor="start">${rightLabel}</text>` : ''}
    `;
  }).join('');

  const bars = series.map((item, idx) => {
    const cx = pad.left + slotW * idx + slotW / 2;
    const tokH = item.tokens > 0 ? Math.max(3, (item.tokens / maxTok) * plotH) : 0;
    const costH = hasAnyCost && (item.cost ?? 0) > 0 ? Math.max(3, ((item.cost ?? 0) / maxCost) * plotH) : 0;
    const tokX = hasAnyCost ? cx - barW - 1.5 : cx - barW / 2;
    const costX = cx + 1.5;
    const tokY = pad.top + plotH - tokH;
    const costY = pad.top + plotH - costH;
    const showX = idx % labelEvery === 0 || idx === series.length - 1;
    const showTopVal = item.tokens > 0 && (series.length <= 10 || item.tokens === maxTok);
    const charges = item.costs.map(cost => costLabel(cost) + ' ' + costRange(cost));
    const tip = [item.day || item.label, '请求：' + item.requests + ' 次',
      'Token：' + tokenLabel(item), ...charges].join('\n');
    const safeTip = tip.replaceAll('"', '&quot;');
    return `
      <g class="ins-bar" data-tip="${safeTip}">
        ${tokH > 0 ? `<rect x="${tokX.toFixed(1)}" y="${tokY.toFixed(1)}" width="${barW.toFixed(1)}" height="${tokH.toFixed(1)}" rx="3" fill="var(--blue)"/>` : ''}
        ${costH > 0 ? `<rect x="${costX.toFixed(1)}" y="${costY.toFixed(1)}" width="${barW.toFixed(1)}" height="${costH.toFixed(1)}" rx="3" fill="var(--green)"/>` : ''}
        ${showTopVal ? `<text class="ins-bar-label" x="${(tokX + barW / 2).toFixed(1)}" y="${Math.max(12, tokY - 5).toFixed(1)}" text-anchor="middle">${fmtCompact(item.tokens)}</text>` : ''}
        ${showX ? `<text class="ins-axis-text" x="${cx.toFixed(1)}" y="${height - 8}" text-anchor="middle">${item.label}</text>` : ''}
      </g>
    `;
  }).join('');

  wrap.innerHTML = `<svg class="ins-chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="用量趋势柱状图">${gridLines}${bars}</svg>`;
  for (const node of wrap.querySelectorAll('.ins-bar')) {
    node.onmousemove = event => showTooltip(event, node.dataset.tip);
    node.onmouseleave = hideTooltip;
  }
}

function renderHeatmap(cache) {
  const cells = cache.insights.heatmap;
  const wrap = $('ins-heatmap');
  if (!cells.length) {
    wrap.innerHTML = '<div class="ins-empty">暂无近 30 天活跃记录。</div>';
    return;
  }
  const metricKey = state.heatMetric === 'turns' ? 'turns' : 'tokens';
  const maxVal = Math.max(1, ...cells.map(c => c[metricKey]));
  const firstWeekday = cells[0].weekday;
  const padded = [
    ...Array.from({ length: firstWeekday }, () => null),
    ...cells,
  ];
  const weeks = Math.ceil(padded.length / 7);
  const monthLabels = [];
  let prevMonth = null;
  for (let w = 0; w < weeks; w++) {
    const firstReal = padded.slice(w * 7, w * 7 + 7).find(Boolean);
    const label = firstReal && firstReal.month !== prevMonth ? `${firstReal.month}月` : '';
    if (firstReal) prevMonth = firstReal.month;
    monthLabels.push(`<span>${label}</span>`);
  }

  const levelOf = val => {
    if (val <= 0) return 0;
    const ratio = val / maxVal;
    if (ratio >= 0.75) return 4;
    if (ratio >= 0.5) return 3;
    if (ratio >= 0.25) return 2;
    return 1;
  };

  const cellHtml = padded.map(cell => {
    if (!cell) return '<span class="ins-heat-cell empty" aria-hidden="true"></span>';
    const val = cell[metricKey];
    const lvl = levelOf(val);
    const tip = `${cell.day} · 会话 ${cell.sessions} · 轮次 ${cell.turns} · 请求 ${cell.requests} · Token ${tokenLabel(cell)}`;
    return `<button type="button" class="ins-heat-cell" data-level="${lvl}" data-tip="${tip.replaceAll('"', '&quot;')}" aria-label="${tip.replaceAll('"', '&quot;')}"></button>`;
  }).join('');

  wrap.innerHTML = `
    <div class="ins-heat-grid">
      <div class="ins-heat-months">${monthLabels.join('')}</div>
      <div class="ins-heat-cells">${cellHtml}</div>
    </div>
  `;
  for (const btn of wrap.querySelectorAll('.ins-heat-cell[data-tip]')) {
    btn.onmouseenter = event => {
      $('ins-heatmap-hover').textContent = btn.dataset.tip;
      showTooltip(event, btn.dataset.tip);
    };
    btn.onmousemove = event => showTooltip(event, btn.dataset.tip);
    btn.onmouseleave = () => {
      hideTooltip();
      $('ins-heatmap-hover').textContent = '悬停格子查看当日统计（北京时间）';
    };
  }
}

function renderDonut(container, { centerValue, centerSub, slices }) {
  if (!slices.length) {
    container.innerHTML = '<div class="ins-empty">暂无可统计的构成数据。</div>';
    return;
  }
  const r = 62;
  const cx = 82;
  const cy = 82;
  const circumference = 2 * Math.PI * r;
  let offset = 0;
  const arcs = slices.map((slice, idx) => {
    const color = SLICE_COLORS[idx % SLICE_COLORS.length];
    const segLen = slice.share * circumference;
    const dash = `${segLen.toFixed(2)} ${circumference.toFixed(2)}`;
    const strokeOffset = (-offset).toFixed(2);
    offset += segLen;
    return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="18" stroke-dasharray="${dash}" stroke-dashoffset="${strokeOffset}" transform="rotate(-90 ${cx} ${cy})"/>`;
  }).join('');

  const list = slices.map((slice, idx) => {
    const colorClass = `dot-c${idx % SLICE_COLORS.length}`;
    return `
      <li class="ins-donut-item">
        <div>
          <div class="ins-donut-name"><i class="dot ${colorClass}"></i><span>${slice.label}</span></div>
          <div class="ins-donut-sub">${slice.detail}</div>
        </div>
        <span class="ins-donut-pct">${(slice.share * 100).toFixed(1)}%</span>
      </li>
    `;
  }).join('');

  container.innerHTML = `
    <svg class="ins-donut-svg" viewBox="0 0 164 164" role="img" aria-label="${centerSub}">
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--border)" stroke-width="18"/>
      ${arcs}
      <text class="ins-donut-center-val" x="${cx}" y="${cy - 2}" text-anchor="middle">${centerValue}</text>
      <text class="ins-donut-center-sub" x="${cx}" y="${cy + 16}" text-anchor="middle">${centerSub}</text>
    </svg>
    <ul class="ins-donut-list">${list}</ul>
  `;
}

function renderDonuts(cache) {
  const ins = cache.insights;
  $('token-basis-label').textContent = ins.tokenBreakdownBasis === 'context+usage'
    ? '按宿主上下文构成 + 模型输出'
    : '按接口缓存与输出用量';
  const tokenSlices = ins.tokenBreakdown.map(item => ({
    label: item.label,
    detail: (ins.tokenBreakdownBasis === 'context+usage' ? '≈' : '') + fmtCompact(item.tokens) + ' tokens',
    share: item.share,
  }));
  renderDonut($('ins-token-donut'), {
    centerValue: fmtCompact(ins.tokenSliceSum),
    centerSub: ins.tokenBreakdownBasis === 'context+usage' ? '估算构成' : '已知用量',
    slices: tokenSlices,
  });

  if (state.rightMode === 'timing') {
    $('right-donut-title').textContent = '耗时统计';
    const slices = ins.timingBreakdown.map(item => ({
      label: item.label,
      detail: `${fmtDuration(item.ms)} · ${item.count} 次`,
      share: item.share,
    }));
    renderDonut($('ins-timing-donut'), {
      centerValue: fmtDuration(ins.totals.totalMs),
      centerSub: '活跃时长',
      slices,
    });
  } else {
    $('right-donut-title').textContent = '任务分布';
    const totalReq = Math.max(1, ins.totals.requests);
    const slices = (cache.byActivity ?? []).map(item => ({
      label: ACTIVITY_LABELS[item.label] || item.label,
      detail: item.requests + ' 次请求 · Token ' + tokenLabel({
        requests: item.requests,
        tokenFields: item.coverage.prompt_tokens + item.coverage.completion_tokens,
        tokens: (item.prompt_tokens ?? 0) + (item.completion_tokens ?? 0),
      }),
      share: item.requests / totalReq,
    }));
    renderDonut($('ins-timing-donut'), {
      centerValue: fmtCompact(ins.totals.requests),
      centerSub: '总请求',
      slices,
    });
  }
}

function renderTable(cache) {
  const pager = cache.insights.pagination;
  state.page = pager.page;
  const tbody = $('ins-rows');
  if (!pager.items.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="ins-empty">当前筛选条件下没有请求记录。</td></tr>';
  } else {
    tbody.innerHTML = pager.items.map(row => {
      const actLabel = ACTIVITY_LABELS[row.activity] || row.activity;
      const tokensText = `${fmtCompact(row.prompt_tokens)} / ${fmtCompact(row.completion_tokens)}`;
      const cachePct = row.cache_hit_ratio != null ? Math.round(row.cache_hit_ratio * 100) : null;
      const cacheCell = cachePct != null
        ? `<span class="ins-cache-bar"><progress class="ins-cache-meter" max="100" value="${cachePct}" aria-label="缓存命中率 ${cachePct}%"></progress><span>${(row.cache_hit_ratio * 100).toFixed(1)}%</span></span>`
        : '<span class="ins-muted">—</span>';
      const timingCell = fmtDuration(row.ttft_ms) + ' / ' + fmtDuration(row.total_ms);
      let costText = '—';
      if (row.reported_cost?.total != null) {
        costText = '实报 ' + fmtMoney(row.reported_cost.total, row.reported_cost.currency);
      } else if (row.reference_cost?.total) {
        costText = '估算 ' + costRange({ ...row.reference_cost.total, currency: row.reference_cost.currency });
      }
      const diag = row.diagnoses?.[0]
        ? `<span class="ins-tag warn" title="${row.diagnoses.join('；').replaceAll('"', '&quot;')}">${row.diagnoses[0].slice(0, 18)}</span>`
        : row.ok
          ? '<span class="ins-tag ok">正常</span>'
          : '<span class="ins-tag err">未完成</span>';
      return `
        <tr>
          <td>${fmtStamp(row.at)}</td>
          <td><span class="ins-tag">${actLabel}</span></td>
          <td>${row.model || '未知'}</td>
          <td class="num">${tokensText}</td>
          <td class="num">${cacheCell}</td>
          <td class="num">${timingCell}</td>
          <td class="num">${costText}</td>
          <td>${diag}</td>
        </tr>
      `;
    }).join('');
  }

  $('ins-pager-info').textContent = `共 ${pager.total.toLocaleString('zh-CN')} 条 · 第 ${pager.page} / ${pager.totalPages} 页`;
  const btnWrap = $('ins-pager-buttons');
  const buttons = [
    `<button type="button" data-go="${pager.page - 1}" ${pager.page <= 1 ? 'disabled' : ''}>上一页</button>`,
    ...buildPageRange(pager.page, pager.totalPages).map(item =>
      item === '…'
        ? '<span class="ins-pager-dots">…</span>'
        : `<button type="button" data-go="${item}" ${item === pager.page ? 'aria-current="page"' : ''}>${item}</button>`,
    ),
    `<button type="button" data-go="${pager.page + 1}" ${pager.page >= pager.totalPages ? 'disabled' : ''}>下一页</button>`,
  ];
  btnWrap.innerHTML = buttons.join('');
  for (const btn of btnWrap.querySelectorAll('button[data-go]')) {
    btn.onclick = () => {
      const target = Number(btn.dataset.go);
      if (target >= 1 && target <= pager.totalPages && target !== state.page) {
        state.page = target;
        void load();
      }
    };
  }
}

function renderAll(cache) {
  state.latest = cache;
  syncSelect($('ins-activity'), cache.insights.availableActivities, state.activity, v => ACTIVITY_LABELS[v] || v, '全部任务');
  syncSelect($('ins-model'), cache.insights.availableModels, state.model, v => v, '全部模型');
  renderKpis(cache);
  renderTrendChart(cache);
  renderHeatmap(cache);
  renderDonuts(cache);
  renderTable(cache);
}

async function load() {
  const requestId = ++state.requestId;
  setStatus('正在同步本机上下文洞察…');
  try {
    if (!state.session) await resolveSession();
    if (requestId !== state.requestId) return;
    const payload = {
      action: 'cacheView',
      session: state.session,
      period: state.period,
      page: state.page,
      pageSize: state.pageSize,
      ...(state.activity ? { activity: state.activity } : {}),
      ...(state.model ? { model: state.model } : {}),
    };
    const { cache } = await postJson('/plugins/qx-life/continuity', payload);
    if (requestId !== state.requestId) return;
    setStatus(cache.partial_history ? '提示：已达到 30 天或条数上限，部分较早记录已自动清理。' : '');
    renderAll(cache);
  } catch (error) {
    if (requestId === state.requestId) setStatus(error.message || '读取上下文洞察失败，请刷新重试。', true);
  }
}

function initTheme() {
  const saved = localStorage.getItem('qx.insights.theme') || 'dark';
  const applyTheme = theme => {
    document.documentElement.dataset.theme = theme;
    $('ins-theme-label').textContent = theme === 'dark' ? '日间模式' : '夜间深海';
    localStorage.setItem('qx.insights.theme', theme);
  };
  applyTheme(saved === 'light' ? 'light' : 'dark');
  $('ins-theme-toggle').onclick = () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
  };
}

function bindEvents() {
  $('ins-cost-series').onchange = () => renderTrendChart(state.latest);
  for (const btn of document.querySelectorAll('[data-period]')) {
    btn.onclick = () => {
      state.period = btn.dataset.period;
      state.page = 1;
      for (const sibling of document.querySelectorAll('[data-period]')) {
        sibling.setAttribute('aria-pressed', String(sibling === btn));
      }
      void load();
    };
  }
  for (const btn of document.querySelectorAll('[data-heat]')) {
    btn.onclick = () => {
      state.heatMetric = btn.dataset.heat;
      for (const sibling of document.querySelectorAll('[data-heat]')) {
        sibling.setAttribute('aria-pressed', String(sibling === btn));
      }
      if (state.latest) renderHeatmap(state.latest);
    };
  }
  for (const btn of document.querySelectorAll('[data-right]')) {
    btn.onclick = () => {
      state.rightMode = btn.dataset.right;
      for (const sibling of document.querySelectorAll('[data-right]')) {
        sibling.setAttribute('aria-pressed', String(sibling === btn));
      }
      if (state.latest) renderDonuts(state.latest);
    };
  }
  $('ins-activity').onchange = () => {
    state.activity = $('ins-activity').value;
    state.page = 1;
    void load();
  };
  $('ins-model').onchange = () => {
    state.model = $('ins-model').value;
    state.page = 1;
    void load();
  };
  $('ins-page-size').onchange = () => {
    state.pageSize = Number($('ins-page-size').value) || 20;
    state.page = 1;
    void load();
  };
  $('ins-refresh').onclick = () => void load();
}

initTheme();
bindEvents();
void load();
