/** 共享省略号数字分页组件：供千星生活记忆页与上下文洞察明细表复用。 */

export function buildPageRange(current, total) {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1);
  const picks = new Set([1, total, current, current - 1, current + 1]);
  const sorted = [...picks].filter(page => page >= 1 && page <= total).sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) out.push('…');
    out.push(sorted[i]);
  }
  return out;
}

export function renderPageButtons(container, {
  page,
  totalPages,
  dotsClass = 'qx-pager-dots',
  datasetKey = 'pageTarget',
  valueForPage = p => String(p),
}) {
  if (!container) return;
  const nodes = [];
  for (const item of buildPageRange(page, totalPages)) {
    if (item === '…') {
      const dots = document.createElement('span');
      dots.className = dotsClass;
      dots.textContent = '…';
      nodes.push(dots);
      continue;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = String(item);
    btn.dataset[datasetKey] = valueForPage(item);
    if (item === page) btn.setAttribute('aria-current', 'page');
    nodes.push(btn);
  }
  container.replaceChildren(...nodes);
}
