/** 记忆星图右侧详情面板、悬停浮卡与原文读取模块。 */

const LAYER_NAMES = {
  memory: '内核 · 归档条',
  diary: '中层 · 日记',
  wiki: '中层 · wiki',
  note: '外环 · 笔记',
};

export function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function trunc(s, n) {
  const str = String(s);
  return str.length > n ? str.slice(0, n - 1) + '…' : str;
}

export function layerName(n) {
  return LAYER_NAMES[n.layer] || '内核 · 人设';
}

export function titleOf(n) {
  const d = n.data || {};
  return d.title || d.text || d.name || d.id || '';
}

export function bodyOf(n) {
  const d = n.data || {};
  return d.text || d.summary || '';
}

function renderOverviewHtml(core, shells, counts) {
  return '<h2>星图概览</h2>' +
    '<p>三层同心球壳的记忆星图：内核、中层、外环。展示这个世界的近期归档、日记、认识页和笔记。更早的记录请回原档；连线只表示图上的邻近位置。</p>' +
    '<ul class="layers">' +
    '<li data-layer="inner" class="' + (shells.inner.visible ? '' : 'off') + '"><i style="--c:var(--memory)"></i><div><b>内核 · 人设与归档</b><span>角色设定「' + esc(core.data.name) + '」+ ' + counts.memory + ' 条总记忆归档条（近期摘录）</span></div></li>' +
    '<li data-layer="middle" class="' + (shells.middle.visible ? '' : 'off') + '"><i style="--c:var(--mid)"></i><div><b>中层 · 日记 / wiki</b><span>' + counts.diary + ' 篇日记 + ' + counts.wiki + ' 篇 wiki，沉淀过程与结论</span></div></li>' +
    '<li data-layer="outer" class="' + (shells.outer.visible ? '' : 'off') + '"><i style="--c:var(--note)"></i><div><b>外环 · 笔记</b><span>' + counts.note + ' 条随手笔记，灵感、思考与随手记录</span></div></li>' +
    '<li data-layer="field" class="' + (shells.field.visible ? '' : 'off') + '"><i style="--c:#b9a2ff"></i><div><b>星野 · 游离记忆</b><span>' + counts.field + ' 条记忆散落在三层之外，只在全景显示</span></div></li>' +
    '</ul>' +
    '<p class="dim">点任意节点查看内容（会自动推进到它所在的那一层）；点上面任一层可单独开关。滚轮放大逐层递进，拖拽旋转，双击复位，键盘 0-3 切层。</p>';
}

function renderNodeHtml(n, core) {
  const d = n.data || {};
  const rel = n.links.map((L) => (L.a === n ? L.b : L.a));
  return '<button class="back" id="back">← 返回概览</button>' +
    '<div class="tag" style="--c:' + n.color + '">' + layerName(n) + '</div>' +
    '<h2>' + esc(titleOf(n)) + '</h2>' +
    '<p class="dim">' + esc(d.date || d.id || '') + (n !== core ? ' · 星图邻点 ' + rel.length + ' 个' : ' · ' + esc(d.role || '')) + '</p>' +
    (bodyOf(n) ? '<p>' + esc(bodyOf(n)) + '</p>' : '') +
    (d.ref ? '<button type="button" class="read-node" id="readNode">读原文</button><pre class="node-source" id="nodeSource" hidden></pre>' : '') +
    (n !== core ? '<a class="read-node" href="../timeline/timeline.html?' + (d.date ? 'date=' + encodeURIComponent(d.date) + '&' : '') + 'q=' + encodeURIComponent(trunc(titleOf(n), 28)) + '">在时间线查看 ↗</a>' : '') +
    (d.traits ? '<ul class="traits">' + d.traits.map((t) => '<li><b>' + esc(t[0]) + '</b><span>' + esc(t[1]) + '</span></li>').join('') + '</ul>' : '') +
    (rel.length ? '<div class="rel"><h3>星图邻点（布局连线）</h3><ul>' + rel.map((o) => '<li><button data-id="' + esc(o.id) + '" style="--c:' + o.color + '"><i></i>' + esc(trunc(titleOf(o), 22)) + '</button></li>').join('') + '</ul></div>' : '');
}

function cardHtml(n) {
  const d = n.data || {};
  const s = bodyOf(n) || titleOf(n);
  const meta = layerName(n) + (d.date ? ' · ' + d.date : d.id ? ' · ' + d.id : '');
  return '<b>' + esc(trunc(titleOf(n), 40)) + '</b>' +
    '<p>' + esc(trunc(s, 58)) + '</p>' +
    '<span>' + esc(meta) + '</span>';
}

export function createStarmapPanel({
  $,
  panel,
  hcard,
  core,
  shells,
  frameState,
  clamp,
  getSelected,
  getById,
  getCounts,
  isDragging,
  select,
}) {
  let hTimer = 0;
  let hPending = null;
  let hNode = null;
  let hx = 0;
  let hy = 0;

  function renderPanel() {
    const n = getSelected();
    panel.innerHTML = n ? renderNodeHtml(n, core) : renderOverviewHtml(core, shells, getCounts());
    panel.closest('.col-r').classList.toggle('inspecting', !!n);
  }

  async function readSource(readerTop, panelTop) {
    const source = $('#nodeSource');
    const node = getSelected();
    const b = $('#readNode');
    b.disabled = true;
    source.hidden = false;
    source.textContent = '读取中…';
    try {
      const res = await fetch(
        './read.json?world=' + encodeURIComponent($('#worldSelect').value) + '&ref=' + encodeURIComponent(node.data.ref),
        { cache: 'no-store' },
      );
      const body = await res.json();
      if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : '读取失败，请刷新记忆');
      if (node !== getSelected() || !source.isConnected) return;
      source.textContent = body.content + (body.nextOffset ? '\n\n（仅展示开头，完整内容请到原档阅读。）' : '');
      if (readerTop !== undefined) {
        source.scrollTop = readerTop;
        panel.scrollTop = panelTop;
      }
    } catch (err) {
      if (source.isConnected) source.textContent = String(err.message || err);
    } finally {
      if (b.isConnected) b.disabled = false;
    }
  }

  function placeCard() {
    const w = hcard.offsetWidth;
    const h = hcard.offsetHeight;
    hcard.style.left = clamp(hx + 8, 8, frameState.W - w - 8) + 'px';
    hcard.style.top = clamp(hy + 8, 8, frameState.H - h - 8) + 'px';
  }

  function hideCard() {
    hPending = null;
    if (hTimer) {
      clearTimeout(hTimer);
      hTimer = 0;
    }
    hNode = null;
    if (hcard) {
      hcard.classList.remove('show');
      hcard.textContent = '';
    }
  }

  /* 悬停 500ms 后才弹卡片；卡片跟着鼠标走，偏移 8px */
  function hoverAt(n, x, y) {
    hx = x;
    hy = y;
    if (n !== hPending) {
      hPending = n;
      if (hTimer) {
        clearTimeout(hTimer);
        hTimer = 0;
      }
      if (!n) {
        hNode = null;
        if (hcard) hcard.classList.remove('show');
        return;
      }
      hTimer = setTimeout(() => {
        hTimer = 0;
        if (hPending !== n || isDragging() || !hcard) return;
        hNode = n;
        hcard.innerHTML = cardHtml(n);
        placeCard();
        hcard.classList.add('show');
      }, 500);
    }
    if (n && hNode === n) placeCard();
  }

  panel.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    const li = e.target.closest('li[data-layer]');
    if (li) {
      const shell = shells[li.dataset.layer];
      shell.visible = !shell.visible;
      li.classList.toggle('off', !shell.visible);
      return;
    }
    if (!b) return;
    if (b.id === 'back') select(null);
    else if (b.id === 'readNode' && getSelected()?.data.ref) void readSource();
    else if (b.dataset.id) select(getById()[b.dataset.id] || null);
  });

  return { renderPanel, readSource, hideCard, hoverAt, placeCard };
}
