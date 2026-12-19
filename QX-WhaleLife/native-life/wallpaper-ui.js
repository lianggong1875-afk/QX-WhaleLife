/**
 * 应用外观面板（本机壁纸）：渲染外观对话框、管理本机壁纸列表并按账号状态切换背景。
 * 边界：只读写 /plugins/qx-life/wallpaper 与页面内样式，不触碰系统桌面，零 Node 依赖。
 */

const path = '/plugins/qx-life/wallpaper';

const frameStyle = `
#qx-appearance-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--accent);
  width: auto;
  min-width: 36px;
  padding-inline: 7px;
  flex: none;
  gap: 5px;
  white-space: nowrap;
}
#qx-appearance-button[hidden] {
  display: none;
}
#qx-appearance-button svg {
  display: block;
  width: 19px;
  height: 19px;
  flex: none;
}
#shell.qx-wallpaper-active .workspace {
  background: #eae7f2;
  position: relative;
  background-image: linear-gradient(var(--qx-wall-veil), var(--qx-wall-veil)), var(--qx-wall-photo);
  background-position: center;
  background-size: var(--qx-wall-fit);
  background-repeat: no-repeat;
  background-attachment: fixed;
}
#shell.qx-wallpaper-active #content > .chat-panel {
  background: var(--qx-wall-surface);
}
#shell.qx-wallpaper-active #content > .chat-panel .messages {
  background: transparent;
}
#shell.qx-wallpaper-active #content > .chat-panel :is(.chat-header, .composer) {
  background: rgba(253, 252, 255, 0.96);
}
#qx-wallpaper-dialog {
  color: #26223b;
  background: #fbfaff;
  border: 1px solid #dbd5f0;
  border-radius: 22px;
  width: min(660px, calc(100% - 24px));
  max-width: none;
  max-height: min(860px, calc(100dvh - 24px));
  padding: 0;
  box-shadow: 0 22px 80px #1f153964;
  margin: auto;
  overflow: auto;
}
#qx-wallpaper-dialog::backdrop {
  background: #2018338c;
}
#qx-wallpaper-dialog * {
  box-sizing: border-box;
}
#qx-wallpaper-dialog [hidden] {
  display: none !important;
}
#qx-wallpaper-dialog button,
#qx-wallpaper-dialog select {
  font: inherit;
  color: inherit;
}
#qx-wallpaper-dialog button {
  cursor: pointer;
}
#qx-wallpaper-dialog button:focus-visible,
#qx-wallpaper-dialog select:focus-visible {
  outline: 2px solid #6c4cbb;
  outline-offset: 3px;
}
#qx-wallpaper-dialog [disabled] {
  cursor: default;
  opacity: .55;
}
.qx-wall-inner {
  padding: clamp(16px, 3.8vw, 28px);
  display: grid;
  gap: 15px;
}
.qx-wall-head,
.qx-wall-actions,
.qx-wall-card-footer {
  display: flex;
  align-items: center;
  gap: 10px;
  justify-content: space-between;
  flex-wrap: wrap;
}
.qx-wall-head {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: start;
}
.qx-wall-head div {
  min-width: 0;
}
#qx-wallpaper-dialog h2 {
  font-size: clamp(20px, 4vw, 27px);
  line-height: 1.2;
  margin: 2px 0 5px;
  color: #2b224a;
}
#qx-wallpaper-dialog p {
  margin: 0;
  line-height: 1.5;
}
.qx-wall-subtitle {
  font-size: 12px;
  color: #655979;
}
.qx-wall-preview {
  position: relative;
  height: clamp(108px, 23dvh, 192px);
  border-radius: 15px;
  border: 1px solid #ded7ef;
  background-color: #e6e0f2;
  background-image: linear-gradient(145deg, #f7f3ff, #e1d7f2, #d9e4f6);
  background-position: center;
  background-repeat: no-repeat;
  display: flex;
  align-items: flex-end;
  overflow: hidden;
  padding: 12px;
}
.qx-wall-preview span {
  max-width: 98%;
  background: #fbf9ffe8;
  border-radius: 12px;
  padding: 4px 9px;
  color: #3c3153;
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.qx-wall-basic {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 11px;
}
.qx-wall-basic label {
  display: grid;
  gap: 5px;
  color: #5a4f6e;
  font-size: 12px;
}
.qx-wall-basic select {
  width: 100%;
  min-width: 0;
  border: 1px solid #dcd5ea;
  background: #fff;
  border-radius: 9px;
  padding: 8px;
}
.qx-wall-actions {
  justify-content: flex-start;
  gap: 8px;
}
.qx-wall-button {
  min-height: 36px;
  max-width: 100%;
  border: 1px solid #dcd5ea;
  border-radius: 9px;
  background: #fff;
  padding: 6px 10px;
}
#qx-wallpaper-dialog .qx-wall-file {
  background: #5e43a5;
  color: white;
  border-color: #5e43a5;
}
#qx-wallpaper-dialog .qx-wall-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 126px), 1fr));
  gap: 9px;
  max-height: 260px;
  overflow: auto;
  padding: 3px;
  margin: -3px;
}
.qx-wall-card {
  border: 1px solid #e5def0;
  background: #fff;
  border-radius: 11px;
  min-width: 0;
  overflow: hidden;
}
.qx-wall-card[data-selected=true] {
  border-color: #8262c5;
  box-shadow: inset 0 0 0 1px #8262c5;
}
.qx-wall-thumb {
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  background: #eae5f6;
  height: 73px;
  border-radius: 10px 10px 0 0;
  overflow: hidden;
}
.qx-wall-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.qx-wall-card-footer {
  gap: 2px;
  flex-wrap: nowrap;
  padding: 4px 5px 4px 7px;
}
.qx-wall-card-footer span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}
.qx-wall-card-footer button {
  flex: none;
  font-size: 11px;
  border: 0;
  background: #f4effb;
  padding: 4px;
  border-radius: 5px;
}
#qx-wallpaper-status {
  min-height: 1.5em;
}
#qx-wallpaper-status[data-issue=true] {
  color: #842a4d;
}
@media (max-width: 520px) {
  #qx-appearance-button span {
    display: none;
  }
  #qx-wallpaper-dialog .qx-wall-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  #qx-wallpaper-dialog .qx-wall-card-footer button {
    min-height: 30px;
  }
}
@media (max-width: 340px) {
  .qx-wall-head {
    gap: 7px;
  }
  .qx-wall-head .qx-wall-button {
    padding-inline: 6px;
  }
}
@media (prefers-contrast: more) {
  #shell.qx-wallpaper-active #content > .chat-panel {
    background: #fff;
  }
}
`;

function element(tag, text = '', className = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function button(text, id, cls = 'qx-wall-button') {
  const node = element('button', text, cls);
  node.type = 'button';
  if (id) node.id = id;
  return node;
}

async function raster(file) {
  const allowed = ['image/png', 'image/jpeg', 'image/webp'].includes(file.type);
  if (!allowed || file.size > 32 * 1024 * 1024) {
    throw Error('请选择不超过 32 MB 的 PNG、JPEG 或 WebP。');
  }
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width * bitmap.height > 45_000_000) {
      throw Error('像素太大。请先缩小原图。');
    }
    const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = '#ece7f4';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    let blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.89));
    if (blob?.size > 3 * 1024 * 1024) {
      blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.72));
    }
    if (blob?.type !== 'image/webp' || blob.size > 3 * 1024 * 1024) {
      throw Error('不能保存这份图片。请试另一张。');
    }
    return blob;
  } finally {
    bitmap.close();
  }
}

const tones = {
  clear: { veil: 'rgba(250,248,255,.10)', panel: 'rgba(253,252,255,.79)' },
  balanced: { veil: 'rgba(248,245,254,.24)', panel: 'rgba(253,252,255,.87)' },
  quiet: { veil: 'rgba(248,245,254,.56)', panel: 'rgba(253,252,255,.96)' },
};

async function result(res) {
  if (res.ok) return res;
  const payload = await res.json().catch(() => null);
  throw Error(payload?.error ?? '读取或保存没有完成，请重试。');
}

function queryWall(dialog, id) {
  return dialog.querySelector(`#qx-wallpaper-${id}`);
}

function createTrigger() {
  const trigger = button('', 'qx-appearance-button', 'icon-btn');
  trigger.setAttribute('aria-label', '应用外观');
  trigger.title = '应用外观';
  trigger.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" aria-hidden="true">' +
    '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/>' +
    '<path d="m5 17 5-5 3.3 3.3 2.8-2.8 3.9 4"/>' +
    '<circle cx="15.4" cy="8.6" r="1.15"/></svg><span>外观</span>';
  return trigger;
}

function dialogMarkup() {
  return [
    '<div class="qx-wall-inner">',
    '<header class="qx-wall-head"><div>',
    '<p class="qx-wall-subtitle">千星工作台 · 仅本机</p>',
    '<h2 id="qx-wallpaper-title">应用外观</h2>',
    '<p class="qx-wall-subtitle">选择你自己的图片，不会修改原图或系统桌面。</p>',
    '</div><button type="button" class="qx-wall-button" id="qx-wallpaper-close">关闭</button></header>',
    '<div class="qx-wall-preview" id="qx-wallpaper-preview">',
    '<span id="qx-wallpaper-preview-label">默认外观</span></div>',
    '<div class="qx-wall-basic"><label>填充方式',
    '<select id="qx-wallpaper-fit"><option value="cover">铺满（会裁边）</option>',
    '<option value="contain">完整显示</option></select></label>',
    '<label>柔化强度',
    '<select id="qx-wallpaper-shade"><option value="clear">清透</option>',
    '<option value="balanced">均衡</option><option value="quiet">更易阅读</option></select></label></div>',
    '<div class="qx-wall-actions">',
    '<input id="qx-wallpaper-input" type="file" multiple accept="image/png,image/jpeg,image/webp" hidden>',
    '<button type="button" class="qx-wall-button qx-wall-file" id="qx-wallpaper-add">添加本机图片</button>',
    '<button type="button" class="qx-wall-button" id="qx-wallpaper-reset">恢复默认外观</button></div>',
    '<div class="qx-wall-grid" id="qx-wallpaper-library" aria-label="本机壁纸库"></div>',
    '<p id="qx-wallpaper-status" class="qx-wall-subtitle" role="status"></p></div>',
  ].join('');
}

function createWallpaperContext(app, shell, trigger, dialog) {
  const ctx = {
    app,
    shell,
    trigger,
    dialog,
    preview: queryWall(dialog, 'preview'),
    previewLabel: queryWall(dialog, 'preview-label'),
    library: queryWall(dialog, 'library'),
    fit: queryWall(dialog, 'fit'),
    shade: queryWall(dialog, 'shade'),
    status: queryWall(dialog, 'status'),
    input: queryWall(dialog, 'input'),
    add: queryWall(dialog, 'add'),
    reset: queryWall(dialog, 'reset'),
    close: queryWall(dialog, 'close'),
    state: null,
    busy: false,
    shown: false,
    loadId: 0,
    paintId: 0,
    assetEpoch: 0,
    images: new Map(),
    observer: null,
  };
  ctx.observer = new IntersectionObserver(
    entries => handleObserverEntries(ctx, entries),
    { root: ctx.library },
  );
  return ctx;
}

function handleObserverEntries(ctx, entries) {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    ctx.observer.unobserve(entry.target);
    const image = entry.target;
    void loadImage(ctx, image.dataset.wallpaper)
      .then(url => {
        if (url && image.isConnected) image.src = url;
      })
      .catch(() => {
        // 缩略图加载失败时保留占位底色，不打断其他卡片的懒加载。
      });
  }
}

function eligible(ctx) {
  return ctx.app.authenticated && ctx.app.state.status?.persona === 'qx';
}

function note(ctx, text, issue = false) {
  ctx.status.textContent = text;
  ctx.status.dataset.issue = String(issue);
}

function dropImage(ctx, id) {
  const image = ctx.images.get(id);
  ctx.images.delete(id);
  if (image?.url) URL.revokeObjectURL(image.url);
}

function post(ctx, action, more = {}) {
  const body = { action, session: ctx.state?.session ?? null, ...more };
  return fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then(result);
}

function loadImage(ctx, id) {
  if (!id) return Promise.resolve(null);
  if (ctx.images.has(id)) return ctx.images.get(id).promise;
  const loaded = {};
  const epoch = ctx.assetEpoch;
  ctx.images.set(id, loaded);
  loaded.promise = post(ctx, 'image', { id })
    .then(response => response.blob())
    .then(blob => {
      if (!eligible(ctx) || epoch !== ctx.assetEpoch || ctx.images.get(id) !== loaded) return null;
      loaded.url = URL.createObjectURL(blob);
      return loaded.url;
    })
    .catch(error => {
      if (ctx.images.get(id) === loaded) ctx.images.delete(id);
      throw error;
    });
  return loaded.promise;
}

function createLibraryCard(ctx, row) {
  const card = element('article', '', 'qx-wall-card');
  card.dataset.selected = String(row.id === ctx.state.active);

  const pick = button('', null, 'qx-wall-thumb');
  pick.setAttribute('aria-label', '使用 ' + row.title);
  pick.setAttribute('aria-pressed', String(row.id === ctx.state.active));
  const thumb = element('img');
  thumb.alt = '';
  thumb.dataset.wallpaper = row.id;
  pick.append(thumb);

  const footer = element('div', '', 'qx-wall-card-footer');
  const title = element('span', row.title);
  title.title = row.title;
  const remove = button('移除', null, '');
  remove.setAttribute('aria-label', '移除 ' + row.title);
  remove.onclick = () => change(ctx, 'remove', { id: row.id });
  pick.onclick = () => change(ctx, 'select', { id: row.id });
  footer.append(title, remove);
  card.append(pick, footer);
  return card;
}

function renderLibrary(ctx) {
  if (!ctx.dialog.open) return;
  for (const control of [ctx.fit, ctx.shade, ctx.add, ctx.reset]) {
    control.disabled = ctx.busy || !ctx.state;
  }
  if (!ctx.state) return;
  ctx.observer.disconnect();
  const cards = ctx.state.items.map(row => createLibraryCard(ctx, row));
  ctx.library.replaceChildren(...cards);
  for (const image of ctx.library.querySelectorAll('img')) {
    ctx.observer.observe(image);
  }
  ctx.fit.value = ctx.state.fit;
  ctx.shade.value = ctx.state.shade;
  for (const control of ctx.library.querySelectorAll('button')) {
    control.disabled = ctx.busy;
  }
}

function paint(ctx) {
  const seq = ++ctx.paintId;
  const tone = tones[ctx.state?.shade] ?? tones.balanced;
  const active = ctx.state?.active;
  if (ctx.dialog.open) {
    renderLibrary(ctx);
    const activeItem = ctx.state?.items.find(row => row.id === active);
    ctx.previewLabel.textContent = activeItem?.title ?? '默认外观';
  }
  if (!active || !eligible(ctx)) {
    ctx.shell.classList.remove('qx-wallpaper-active');
    ctx.shell.style.removeProperty('--qx-wall-photo');
    ctx.preview.style.backgroundImage = '';
    return;
  }
  void loadImage(ctx, active).then(url => {
    if (seq !== ctx.paintId || !url || !eligible(ctx)) return;
    const photo = 'url("' + url + '")';
    ctx.shell.style.setProperty('--qx-wall-photo', photo);
    ctx.shell.style.setProperty('--qx-wall-veil', tone.veil);
    ctx.shell.style.setProperty('--qx-wall-surface', tone.panel);
    ctx.shell.style.setProperty('--qx-wall-fit', ctx.state.fit);
    ctx.shell.classList.add('qx-wallpaper-active');
    ctx.preview.style.backgroundImage = 'linear-gradient(' + tone.veil + ',' + tone.veil + '),' + photo;
    ctx.preview.style.backgroundSize = ctx.state.fit;
  }).catch(() => {
    if (seq === ctx.paintId && ctx.dialog.open) note(ctx, '没有载入当前壁纸。', true);
  });
}

function adopt(ctx, next) {
  ctx.state = next;
  for (const id of ctx.images.keys()) {
    if (!ctx.state.items.some(item => item.id === id)) dropImage(ctx, id);
  }
  paint(ctx);
}

async function loadWallpaperState(ctx) {
  const ticket = ++ctx.loadId;
  try {
    const response = await post(ctx, 'read');
    const next = await response.json();
    if (ticket === ctx.loadId && eligible(ctx)) {
      if (!ctx.state && ctx.dialog.open) note(ctx, '');
      adopt(ctx, next);
    }
  } catch (error) {
    if (ticket === ctx.loadId && ctx.dialog.open) note(ctx, error.message, true);
  }
}

async function work(ctx, fn, done) {
  if (ctx.busy || !ctx.state || !eligible(ctx)) return;
  ++ctx.loadId;
  ctx.busy = true;
  renderLibrary(ctx);
  note(ctx, '');
  try {
    await fn();
    if (eligible(ctx)) note(ctx, done);
  } catch (error) {
    if (ctx.dialog.open) note(ctx, error.message, true);
  } finally {
    ctx.busy = false;
    renderLibrary(ctx);
  }
}

const changeMessages = {
  remove: '已移除这份应用内副本。',
  reset: '已恢复默认，收藏的壁纸仍在。',
};

function change(ctx, action, more) {
  const done = changeMessages[action] ?? '已保存外观。';
  void work(ctx, async () => {
    const response = await post(ctx, action, more);
    const next = await response.json();
    if (eligible(ctx)) adopt(ctx, next);
  }, done);
}

async function uploadFiles(ctx, files) {
  for (const file of files) {
    const blob = await raster(file);
    const title = file.name
      .replace(/\.[^.]+$/u, '')
      .replace(/[\p{C}\u2028\u2029]/gu, '')
      .trim();
    const label = Array.from(title).slice(0, 96).join('') || '本机壁纸';
    const response = await fetch(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'image/webp',
        'X-QX-Session': ctx.state.session,
        'X-QX-Wallpaper-Title': encodeURIComponent(label),
      },
      body: blob,
    });
    const res = await result(response);
    const next = await res.json();
    if (!eligible(ctx)) return;
    adopt(ctx, next);
  }
}

function handleFilesChange(ctx) {
  const selected = Array.from(ctx.input.files);
  ctx.input.value = '';
  if (!selected.length) return;
  void work(ctx, () => uploadFiles(ctx, selected), '已添加本机壁纸。');
}

function openWallpaperDialog(ctx) {
  ctx.dialog.showModal();
  if (!ctx.state) note(ctx, '正在读取本机外观…');
  paint(ctx);
  void loadWallpaperState(ctx);
}

function syncWallpaper(ctx) {
  const current = eligible(ctx);
  ctx.trigger.hidden = !current;
  if (current === ctx.shown) return;
  ctx.shown = current;
  if (current) {
    void loadWallpaperState(ctx);
    return;
  }
  ++ctx.loadId;
  ++ctx.assetEpoch;
  ctx.state = null;
  if (ctx.dialog.open) ctx.dialog.close();
  for (const id of ctx.images.keys()) dropImage(ctx, id);
  paint(ctx);
}

function bindWallpaperEvents(ctx) {
  ctx.input.onchange = () => handleFilesChange(ctx);
  ctx.add.onclick = () => ctx.input.click();
  ctx.reset.onclick = () => change(ctx, 'reset', {});
  const updateView = () => change(ctx, 'view', { fit: ctx.fit.value, shade: ctx.shade.value });
  ctx.fit.onchange = updateView;
  ctx.shade.onchange = updateView;
  ctx.trigger.onclick = () => openWallpaperDialog(ctx);
  ctx.close.onclick = () => ctx.dialog.close();
  ctx.dialog.addEventListener('close', () => {
    ctx.observer.disconnect();
    ctx.trigger.focus({ preventScroll: true });
  });
}

export function mountWallpaperConsole(app) {
  const shell = document.getElementById('shell');
  const top = shell.querySelector('.topbar-right');
  document.head.append(element('style', frameStyle));

  const trigger = createTrigger();
  top.prepend(trigger);

  const dialog = element('dialog');
  dialog.id = 'qx-wallpaper-dialog';
  dialog.setAttribute('aria-labelledby', 'qx-wallpaper-title');
  dialog.innerHTML = dialogMarkup();
  document.body.append(dialog);

  const ctx = createWallpaperContext(app, shell, trigger, dialog);
  bindWallpaperEvents(ctx);

  return {
    sync() {
      syncWallpaper(ctx);
    },
  };
}
