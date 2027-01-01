/**
 * 本机生活状态面板：渲染小屋、作息与私人记录，并通过同源接口读写 assets-state。
 * 仅做确定性的界面呈现与请求编排，不在此处推断自然语言意图。
 */
import { $, node, button, run, nice, bytes, status, replaceList } from './assets-dom.js';
import { mountCottage } from './cottage-ui.js';
import { mountGalleryPanel } from './gallery-ui.js';
import { portraitChanged } from './portrait-ui.js';
import { mountPersonalFiles } from './personal-files-ui.js';
import { mountNotebook } from './notebook-ui.js';

let session = null;
let tab = 'today';
let activation = 0;

const rhythm = $('rhythm-plan').closest('section');

let readNumber = 0;
let loaded = false;
let batchReads = 0;
let rhythmRevision = 0;

async function api(route, payload = {}) {
  const query = { session: session ?? undefined, ...payload };
  const res = await fetch('./' + route, {
    method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(query),
  });
  return response(res);
}

async function response(res) {
  const reply = await res.json().catch(() => null);
  if (!res.ok || !reply) {
    throw Error(reply?.error ?? '本机服务暂时无法访问。', {
      cause: res.status === 409 ? reply?.reason : undefined,
    });
  }
  return reply;
}

const section = location.hash.slice(1);
const worldPanel = ['garden', 'kitchen'].includes(section);
const rhythmPanel = ['reading', 'rest'].includes(section);
if (worldPanel || rhythmPanel) document.body.dataset.embedded = section;
const op = (action, rest = {}) => api('assets-state', { action, ...rest });
const gallery = mountGalleryPanel(api);
const sessionReady = () => !!session;
const notebook = mountNotebook({ op, sessionReady });
const files = mountPersonalFiles(operation => api('private', { action: 'home', operation }));
const cottage = mountCottage({ op, sessionReady, refresh });

function artworkOf(code) {
  const pair = code.match(/^art=([0-9a-f]{64})\.([0-9a-f]{64})$/u);
  return pair ? { id: pair[1], ref: pair[2] } : null;
}

function openArtwork(artwork) {
  const fragment = '#art=' + artwork.id + '.' + artwork.ref;
  if (location.hash === fragment) run(() => activate('gallery', artwork));
  else location.hash = fragment;
}

const rhythmLabels = {
  configure: '调整了主要唤醒',
  cue: '更新了聊天简记',
  interest: '开始关注',
  retire: '停止关注',
  plan: '记下计划',
  suggested: '本机建议',
  due: '到时间了',
  expired: '建议已过期',
  start: '已开始',
  pause: '已暂停',
  continue: '已继续',
  'continue-offer': '可以继续了',
  cancel: '已放下',
  finish: '已确认完成',
  rest: '开始休息',
  resume: '结束休息',
};
const activityLabels = {
  planned: '已安排',
  due: '等你选择',
  active: '进行中',
  paused: '暂时搁下',
  completed: '已完成',
  expired: '建议已过期',
  cancelled: '已放下',
};
const receiptLine = receipt => [
  rhythmLabels[receipt.event] ?? '生活记录', receipt.title, receipt.note,
].filter(Boolean).join(' · ');

function rhythmBadge(r) {
  if (r.resting) return '休息到 ' + nice(r.restUntil);
  if (r.enabled) return '每日 ' + r.dailyAt + ' · 北京时间';
  return '自主安排已关闭';
}

function rhythmCaption(a, pending) {
  if (!pending) return '暂时没有进行中的活动。可以安排下一件事，也可以让这段时间空着。';
  const parts = [
    a.source === 'local-policy' ? '本机建议' : '手动安排',
    a.title,
    activityLabels[a.status],
    a.status === 'planned' ? nice(a.at) : '',
    a.status === 'paused' && a.at ? '下次提醒 ' + nice(a.at) : '',
    a.bookmark,
  ];
  return parts.filter(Boolean).join(' · ');
}

function rhythmActionVisibility(r, a, pending) {
  return {
    start: a?.status === 'planned' || (a?.status === 'due' && a.startedAt == null),
    continue: a?.status === 'paused' || (a?.status === 'due' && a.startedAt != null),
    pause: a?.status === 'active',
    finish: a?.status === 'active',
    cancel: pending,
    rest: !r.resting,
    resume: !!r.resting,
  };
}

function receiptEvidence(item) {
  if (item.evidence === 'owner-reported') return ' · 本人确认';
  if (item.evidence === 'local-policy') return ' · 本机规则';
  return '';
}

function receiptItem(item) {
  const li = node('li', receiptLine(item) + ' ');
  li.append(node('small', nice(item.at) + receiptEvidence(item)));
  return li;
}

function interestItem(item) {
  const li = node('li', item.title + ' · 已完成 ' + (item.finished ?? 0) + ' 次 ');
  if (item.unanswered >= 2 || Date.now() - item.updatedAt > 30 * 86400000) {
    li.append(button('重新关注', () => sendRhythm({ action: 'interest', title: item.title })));
  }
  li.append(button('停止关注', () => sendRhythm({ action: 'retire', title: item.title })));
  return li;
}

function showRhythm(r) {
  rhythmRevision = r.rev;
  const a = r.activity;
  const pending = ['planned', 'due', 'active', 'paused'].includes(a?.status);
  $('rhythm-enabled').checked = r.enabled === true;
  $('rhythm-at').value = r.dailyAt ?? '09:00';
  $('rhythm-cue').value = r.lastChat ?? '';
  $('rhythm-last').textContent = r.lastActivity
    ? '上次在做：' + r.lastActivity
    : '暂时没有已开始的活动。';
  $('rhythm-badge').textContent = rhythmBadge(r);
  $('today-thought').textContent = pending ? a.title : '留点空白也可以';
  $('rhythm-caption').textContent = rhythmCaption(a, pending);
  $('rhythm-plan').hidden = pending || rhythmPanel;
  $('begin-reading').hidden = pending || r.resting || section !== 'reading';
  $('rhythm-note-row').hidden = a?.status !== 'active';
  const visible = rhythmActionVisibility(r, a, pending);
  document.querySelectorAll('[data-rhythm]').forEach(control => {
    control.hidden = !visible[control.dataset.rhythm];
  });
  $('rhythm-latest').textContent = r.latest
    ? '最近：' + receiptLine(r.latest)
    : '还没有新的生活回执。';
  replaceList($('rhythm-receipts'), r.receipts ?? [], '还没有记录。', receiptItem);
  replaceList($('rhythm-interests'), r.interests ?? [], '还没有关注的兴趣。', interestItem);
}

function lifeStateText(state) {
  const labels = { available: '生活进行中', quiet: '现在是安静时间', paused: '休息中' };
  return labels[state] ?? '本机生活';
}

function showInitialReadFailure() {
  $('today-state').textContent = '未能读取本机状态';
  $('memory-state').textContent = '暂未读到记忆状态';
  $('memory-caption').textContent = '刷新本页再试。';
  $('assets-inventory').textContent = '暂未读到资产状态';
  $('assets-caption').textContent = '刷新本页再试。';
  $('world-source').textContent = '暂未读到小屋存档';
}

async function readSnapshot(current, selected) {
  const read = (query = {}) => op('read', worldPanel ? { ...query, view: section } : query);
  try {
    return { snapshot: await read(selected.query), offset: selected.query.offset ?? 0 };
  } catch (error) {
    if (selected.query.worldId === undefined || error.cause !== 'session-changed') throw error;
    if (current !== readNumber || !selected.current()) return null;
    session = null;
    cottage.show({ worlds: [], canCreate: false });
    status('');
    return { snapshot: await read(), offset: 0 };
  }
}

async function refresh() {
  const current = ++readNumber;
  const batchRead = ++batchReads;
  const selected = cottage.readSelection();
  const rev = rhythmRevision;
  let read;
  try {
    read = await readSnapshot(current, selected);
  } catch (error) {
    if (current === readNumber && !loaded) showInitialReadFailure();
    throw error;
  }
  if (!read || current !== readNumber) return;
  const { snapshot: s, offset } = read;
  session = s.session;
  if (s.world && selected.current()) {
    cottage.show(s.world, s.world.worldId ? offset : 0);
  }
  if (worldPanel) return;
  if (s.rhythm && rev === rhythmRevision && !rhythm.inert) showRhythm(s.rhythm);
  $('today-state').textContent = lifeStateText(s.life?.state);
  $('memory-state').textContent = s.memory
    ? (s.memory.paused ? '召回已暂停' : s.memory.active + ' 条可用于对话')
    : '暂未读到记忆状态';
  $('memory-caption').textContent = s.memory
    ? '共保存 ' + s.memory.total + ' 条 · ' + s.memory.pending + ' 条待确认。'
    : '在记忆页刷新后再试。';
  $('assets-inventory').textContent = s.assets
    ? s.assets.条目 + ' 项在家'
    : '暂未读到资产状态';
  $('assets-caption').textContent = s.assets
    ? '图片 ' + s.assets.图片 + ' · 声音 ' + s.assets.声音
      + ' · 文字及结构化资料 ' + s.assets.文本与结构化资料 + '。'
    : '刷新本页再试。';
  replaceList($('today-plans'), s.life?.pending ?? [], '没有到期待处理的约定。', item =>
    node('li', item.title + ' · ' + nice(item.dueAt)),
  );
  replaceList($('today-ideas'), s.previousIdeas ?? [], '新的念头可以先留着，不用立刻做。', item =>
    node('li', item.title ?? item),
  );
  if (batchRead === batchReads) showBatches(s.batches ?? []);
  loaded = true;
}

async function refreshBatches() {
  const current = ++batchReads;
  const s = await op('read', { view: 'batches' });
  if (current !== batchReads) return;
  if (s.session !== session) throw Error('会话已切换，请刷新页面。');
  showBatches(s.batches);
}

async function sendRhythm(change) {
  if (rhythm.inert) return;
  if (!session) throw Error('请先刷新生活状态。');
  rhythm.inert = true;
  try {
    const r = await op('rhythmWrite', { change: { ...change, rev: rhythmRevision } });
    if (change.action === 'plan') $('rhythm-plan').reset();
    if (change.action === 'interest') $('rhythm-interest-form').reset();
    if (['pause', 'finish', 'cancel', 'rest'].includes(change.action)) {
      $('rhythm-note').value = '';
      $('rhythm-next').value = '';
    }
    showRhythm(r.rhythm);
    status('生活安排已更新。', true);
  } finally {
    rhythm.inert = false;
  }
}

const beijingTime = value =>
  Date.parse(value + (value.length === 16 ? ':00' : '') + '+08:00');

function rhythmChangeFor(action) {
  const change = { action };
  if (action === 'cancel' && !window.confirm('放下这项安排？这不代表活动已完成。')) return null;
  if (['pause', 'finish'].includes(action)) {
    change.note = $('rhythm-note').value.trim();
    if (!change.note) {
      $('rhythm-note').focus();
      throw Error('请先记下实际进展。');
    }
    if (action === 'pause' && $('rhythm-next').value) {
      change.at = beijingTime($('rhythm-next').value);
    }
  }
  if (change.at !== undefined && !(change.at > Date.now() - 60000)) {
    throw Error('请选择稍后的提醒时间。');
  }
  return change;
}

document.querySelectorAll('[data-rhythm]').forEach(control => {
  control.onclick = () => run(() => {
    const change = rhythmChangeFor(control.dataset.rhythm);
    if (!change) return;
    return sendRhythm(change);
  });
});

$('begin-reading').onclick = () => run(() => sendRhythm({ action: 'start', reading: true }));

$('rhythm-plan').onsubmit = e => {
  e.preventDefault();
  run(() => {
    const at = beijingTime($('rhythm-when').value);
    if (!(at > Date.now() - 60000)) throw Error('请安排在当前或稍后的时间。');
    return sendRhythm({ action: 'plan', title: $('rhythm-title').value, at });
  });
};

const rhythmViews = [...document.querySelectorAll('[data-rhythm-view]')];
for (const viewTab of rhythmViews) {
  viewTab.onclick = () => {
    for (const item of rhythmViews) {
      item.setAttribute('aria-pressed', String(item === viewTab));
      $(item.getAttribute('aria-controls')).hidden = item !== viewTab;
    }
  };
}

$('rhythm-settings').onsubmit = e => {
  e.preventDefault();
  run(() => sendRhythm({
    action: 'configure',
    enabled: $('rhythm-enabled').checked,
    dailyAt: $('rhythm-at').value,
  }));
};
$('rhythm-interest-form').onsubmit = e => {
  e.preventDefault();
  run(() => sendRhythm({ action: 'interest', title: $('rhythm-interest').value }));
};
$('rhythm-cue-form').onsubmit = e => {
  e.preventDefault();
  run(() => sendRhythm({ action: 'cue', note: $('rhythm-cue').value }));
};

let resumeId = null;
let upload = null;
let preview = null;

function lockBatchControls(locked) {
  const controls = $('migration-batches');
  controls.inert = locked;
  $('preview').inert = locked;
  $('asset-choose').disabled = locked;
  $('asset-source').disabled = locked;
}

async function batchAction(work, read = refreshBatches) {
  const controls = $('migration-batches');
  if (controls.inert) return;
  lockBatchControls(true);
  try {
    const message = await work();
    if (!message) return;
    try {
      await read();
      status(message, true);
    } catch (e) {
      status(message + ' 列表刷新失败：' + e.message);
    }
  } finally {
    lockBatchControls(false);
  }
}

function chooseFolder(batchId) {
  resumeId = batchId;
  $('asset-files').click();
}

async function cancelBatch(batchId) {
  await op('cancel', { batchId });
  if (preview?.batchId === batchId) clearPreview();
  return '已取消暂存。';
}

function batchStateText(state) {
  if (state === 'committed') return '已继承';
  if (state === 'retracted') return '已撤回';
  if (state === 'open') return '暂停/未传完';
  if (state === 'preview') return '待确认';
  return state;
}

function appendRetractBatch(li, batchId) {
  li.append(button('撤回这一批', () => batchAction(async () => {
    if (!window.confirm('只撤回这一批的引用，保留原始文件。继续？')) return;
    await op('retract', { batchId, confirmed: true });
    portraitChanged();
    return '已撤回该批资源引用。';
  }, refresh)));
}

function appendPreviewBatch(li, batchId) {
  li.append(button('打开暂存预览', () => batchAction(async () => {
    paintPreview(await op('seal', { batchId }));
  })));
}

function appendOpenBatch(li, batchId) {
  li.append(button('继续这个批次', () => chooseFolder(batchId)));
  li.append(button('预览已上传部分', () => batchAction(async () => {
    const confirmText = '只封存上次已上传的部分，不会重新核对原目录。'
      + '此后不能续传这个批次，仍需确认才会继承。继续？';
    if (!window.confirm(confirmText)) return;
    paintPreview(await op('seal', { batchId, partial: true }));
    return '仅显示此前已上传的部分，未核对当前目录。';
  })));
}

function appendCancelBatch(li, batchId) {
  li.append(button('取消暂存', () => batchAction(() => cancelBatch(batchId))));
}

function batchItem(batch) {
  const li = node('li', [
    batch.label ?? batch.sourceId,
    batchStateText(batch.state),
    batch.count + ' 文件',
    bytes(batch.bytes),
  ].join(' · '));
  const batchId = batch.batchId;
  if (batch.state === 'committed') appendRetractBatch(li, batchId);
  if (batch.state === 'preview') appendPreviewBatch(li, batchId);
  if (batch.state === 'open') appendOpenBatch(li, batchId);
  if (['open', 'preview'].includes(batch.state)) appendCancelBatch(li, batchId);
  return li;
}

function showBatches(list) {
  replaceList($('migration-batches'), list, '还没有迁移记录。', batchItem);
}

let filePage = 0;
let selection = new Set();

function clearPreview() {
  preview = null;
  selection.clear();
  filePage = 0;
  $('preview').hidden = true;
  $('preview-files').replaceChildren();
  $('asset-artwork').hidden = true;
  $('asset-artwork').onclick = null;
  $('asset-copy-artwork').hidden = true;
  $('asset-copy-artwork').onclick = null;
  $('asset-artwork-receipt').hidden = true;
  $('asset-artwork-code').value = '';
}

function paintPreview(v) {
  clearPreview();
  preview = v;
  selection = new Set((v.items ?? []).map(item => item.id));
  filePage = 0;
  $('preview').hidden = false;
  paintPage();
}

function previewFileItem(file) {
  const li = node('li');
  const label = node('label');
  const check = node('input');
  check.type = 'checkbox';
  check.checked = selection.has(file.id);
  check.onchange = () => {
    if (check.checked) selection.add(file.id);
    else selection.delete(file.id);
    $('asset-confirm').disabled = !selection.size;
  };
  const warning = file.warning === 'recovered-jsonl' ? ' · 含损坏行，其他记录可继承' : '';
  label.append(check, node('span', file.name + ' · ' + bytes(file.size) + warning));
  li.append(label);
  return li;
}

function previewSummaryText(items) {
  const skippedCount = preview.summary?.skipped ?? preview.skipped?.length ?? 0;
  const skippedDetails = preview.skipped?.length
    ? '（' + preview.skipped.slice(0, 6).map(x => x.reason ?? x.code).filter(Boolean).join('、') + '）'
    : '';
  return items.length + ' 个可继承文件 · ' + bytes(preview.summary?.bytes)
    + ' · 服务端跳过 ' + skippedCount + ' 个' + skippedDetails;
}

function paintPage() {
  const items = preview.items ?? [];
  const start = filePage * 20;
  replaceList($('preview-files'), items.slice(start, start + 20), '没有可以安全继承的文件。', previewFileItem);
  $('preview-summary').textContent = previewSummaryText(items);
  $('preview-prev').disabled = filePage === 0;
  $('preview-next').disabled = start + 20 >= items.length;
  $('asset-confirm').disabled = !selection.size;
}

$('preview-prev').onclick = () => {
  if (filePage > 0) {
    filePage--;
    paintPage();
  }
};
$('preview-next').onclick = () => {
  if (preview && 20 * (filePage + 1) < preview.items.length) {
    filePage++;
    paintPage();
  }
};
$('asset-stop').onclick = () => upload?.abort();
$('asset-choose').onclick = () => chooseFolder(null);
$('asset-files').onchange = e => {
  const files = Array.from(e.target.files ?? []);
  e.target.value = '';
  if (files.length) run(() => batchAction(() => scan(files, resumeId)));
};

const DATABASE_FILE = /\.(?:sqlite3?|db)(?:-(?:wal|shm|journal))?$/iu;
const EXCLUDED_ASSET_FILE = new RegExp(
  '(?:^|\\/)(?:\\.git|node_modules|cache|logs|temp|tmp)(?:\\/|$)'
    + '|(?:^|[\\/._-])(?:sqlite3?|db(?:-wal|-shm)?|credentials?|cookies?|auth'
    + '|token|secrets?|env)(?:[.\\/_-]|$)',
  'iu',
);

function uploadNoteText(checked, total, omitted, databases) {
  const skipped = omitted + databases;
  const databaseNote = databases
    ? ' 其中 ' + databases + ' 个数据库文件或配套文件需要用本机 CLI 导入（assets/VAULT.md）。'
    : '';
  return '已检查 ' + checked + ' / ' + total + '；未纳入预览 ' + skipped + ' 个。' + databaseNote;
}

async function uploadAssetFile(file, signal, scanSession, batch) {
  const rel = file.webkitRelativePath?.split('/').slice(1).join('/') || file.name;
  const database = DATABASE_FILE.test(rel);
  const excluded = EXCLUDED_ASSET_FILE.test(rel);
  if (file.size <= 64 * 1024 * 1024 && !database && !excluded) {
    const res = await fetch('./assets-file', {
      method: 'POST', body: file, signal, credentials: 'same-origin', redirect: 'error',
      headers: {
        'Content-Type': 'application/octet-stream', 'X-QX-Session': scanSession,
        'X-QX-Batch': batch.batchId, 'X-QX-Name': encodeURIComponent(rel),
      },
    });
    const accepted = await response(res);
    if (accepted.ok) return { id: accepted.item.id, omitted: 0, databases: 0 };
    return { id: null, omitted: 1, databases: 0 };
  }
  if (database) return { id: null, omitted: 0, databases: 1 };
  return { id: null, omitted: 1, databases: 0 };
}

async function scan(files, batchId) {
  clearPreview();
  upload = new AbortController();
  const { signal } = upload;
  const ids = [];
  $('asset-stop').hidden = false;
  $('upload-progress').max = files.length;
  $('upload-progress').value = 0;
  $('upload-note').textContent = '正在核对目录…';
  status('');
  let checked = 0;
  let omitted = 0;
  let databases = 0;
  try {
    if (!session) await refresh();
    signal.throwIfAborted();
    const scanSession = session;
    const beginPayload = batchId
      ? { batchId }
      : { sourceId: $('asset-source').value.trim() || '本机资料' };
    const batch = await op('begin', beginPayload);
    for (const file of files) {
      signal.throwIfAborted();
      const result = await uploadAssetFile(file, signal, scanSession, batch);
      if (result.id) ids.push(result.id);
      omitted += result.omitted;
      databases += result.databases;
      checked++;
      $('upload-note').textContent = uploadNoteText(checked, files.length, omitted, databases);
      $('upload-progress').value = checked;
    }
    signal.throwIfAborted();
    $('asset-stop').hidden = true;
    paintPreview(await op('seal', { session: scanSession, batchId: batch.batchId, ids }));
    return '预览已就绪，确认后才会导入。';
  } catch (error) {
    return signal.aborted ? '已暂停。已完整暂存的文件仍在批次中。' : error.message;
  } finally {
    upload = null;
    $('asset-stop').hidden = true;
  }
}

function previewArtwork(chosen) {
  const png = chosen.find(item => item.kind === 'image' && item.name === 'art-' + item.hash + '.png');
  const matchesPair = png
    && chosen.length === 2
    && chosen.some(item => item.kind === 'json' && item.name === png.name + '.qx-art.json');
  return matchesPair ? artworkOf('art=' + png.hash + '.' + png.id) : null;
}

function wireArtworkReceipt(artwork, scope) {
  const open = $('asset-artwork');
  open.hidden = false;
  open.onclick = () => {
    if (scope === session) openArtwork(artwork);
    else status('当前会话已变化，请重新打开作品。');
  };
  const code = $('asset-artwork-code');
  const copy = $('asset-copy-artwork');
  code.value = 'art=' + artwork.id + '.' + artwork.ref;
  $('asset-artwork-receipt').hidden = false;
  copy.hidden = false;
  copy.onclick = () => run(async () => {
    if (scope !== session) return status('会话已切换，请重新打开这件作品。');
    code.select();
    if (navigator.clipboard) await navigator.clipboard.writeText(code.value);
    const message = navigator.clipboard
      ? '已复制作品回执。可回对话发送「NovelAI 看图：」加回执。'
      : '已选中作品回执，可手动复制。';
    status(message, true);
  });
}

$('asset-confirm').onclick = () => run(() => batchAction(async () => {
  if (!preview || !selection.size) return;
  const chosen = preview.items.filter(item => selection.has(item.id));
  const scope = session;
  const artwork = previewArtwork(chosen);
  const { receipt } = await op('confirm', {
    batchId: preview.batchId, digest: preview.digest,
    ids: [...selection], confirmed: true,
  });
  clearPreview();
  if (artwork && receipt.verified && receipt.count === 2) {
    wireArtworkReceipt(artwork, scope);
  }
  return '继承已核验：' + receipt.count + ' 个文件，原始源目录保持不变。';
}, refresh));

$('asset-cancel').onclick = () => run(() => batchAction(() => preview && cancelBatch(preview.batchId)));

async function activate(nextTab, artwork) {
  const visit = ++activation;
  const change = nextTab !== tab;
  if (change && tab === 'files' && !files.close()) {
    history.replaceState(null, '', '#files');
    return;
  }
  if (change && tab === 'notebook') notebook.close();
  if (change && tab === 'room') cottage.close();
  tab = nextTab;
  document.body.dataset.tab = tab;
  if (change) {
    status('');
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
  for (const panel of document.querySelectorAll('[data-panel]')) {
    panel.hidden = panel.dataset.panel !== tab;
  }
  for (const link of document.querySelectorAll('nav [data-tab]')) {
    if (link.dataset.tab === tab) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (change && tab !== 'gallery') gallery.reset();
  if (artwork) return gallery.open(artwork);
  if (!session) {
    await refresh();
    if (visit !== activation) return;
  }
  if (change && nextTab === 'room') {
    return cottage.open();
  }
  if (nextTab === 'files') return files.open();
  if (nextTab === 'gallery') return gallery.open();
  if (nextTab === 'notebook') return notebook.open();
}

document.querySelectorAll('[data-tab]').forEach(control => {
  control.onclick = () => {
    if (location.hash === '#' + control.dataset.tab) run(() => activate(control.dataset.tab));
    else location.hash = control.dataset.tab;
  };
  control.disabled = false;
});

$('refresh').onclick = () => run(refresh);
$('art-receipt').onsubmit = event => {
  event.preventDefault();
  const artwork = artworkOf($('art-receipt-code').value.trim());
  if (artwork) openArtwork(artwork);
  else status('请粘贴入库时给出的完整 art=… 回执。');
};

const openHomeHash = () => {
  if (rhythmPanel) {
    run(async () => {
      const data = await op('read', { view: 'rhythm' });
      session = data.session;
      showRhythm(data.rhythm);
    });
    return true;
  }
  const target = worldPanel ? 'room' : location.hash.slice(1) || 'today';
  const ticket = /^chat-art=([0-9a-f]{32})$/u.exec(target)?.[1];
  if (ticket) {
    gallery.reset();
    run(async () => {
      try {
        const requestUrl = './local-art-result?ticket=' + ticket;
        const options = { credentials: 'same-origin', redirect: 'error', cache: 'no-store' };
        const res = await fetch(requestUrl, options);
        const art = await response(res);
        if (location.hash === '#' + target) await activate('gallery', art);
      } catch (error) {
        if (location.hash === '#' + target) throw error;
      }
    });
    return true;
  }
  const artwork = artworkOf(target);
  if (artwork) {
    run(() => activate('gallery', artwork));
    return true;
  }
  if (target === 'letters') {
    notebook.select('letter');
    run(() => activate('notebook'));
    return true;
  }
  const isTab = Array.from(document.querySelectorAll('nav [data-tab]'))
    .some(link => link.dataset.tab === target);
  if (!isTab) return false;
  run(() => activate(target));
  return true;
};

window.addEventListener('hashchange', openHomeHash);
if (!openHomeHash()) run(refresh);
