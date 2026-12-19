/**
 * 本机生活状态面板：渲染小屋、作息与私人记录，并通过同源接口读写 assets-state。
 * 仅做确定性的界面呈现与请求编排，不在此处推断自然语言意图。
 */
import { mountGalleryPanel } from './gallery-ui.js';
import { portraitChanged } from './portrait-ui.js';

const $ = id => document.getElementById(id);

function node(tag, text) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = String(text);
  return el;
}

function run(fn) {
  void Promise.resolve().then(fn).catch(e => status(e?.message ?? '没有完成操作。'));
}

function button(label, fn) {
  const buttonEl = node('button', label);
  buttonEl.type = 'button';
  buttonEl.onclick = () => run(fn);
  return buttonEl;
}

const zone = 'Asia/Shanghai';
const fmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function nice(value) {
  const d = new Date(value);
  if (value == null || !Number.isFinite(d.getTime())) return '原始时间未知';
  return fmt.format(d) + ' 北京时间';
}

function bytes(n) {
  if (!Number.isFinite(n)) return '未知';
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

let noticeTimer;

function status(text, brief = false) {
  clearTimeout(noticeTimer);
  $('status').textContent = text;
  if (brief) noticeTimer = setTimeout(() => status(''), 3500);
}

let session = null;
let space = null;
let tab = 'today';
let book = 'thought';
let draft = null;
let next = null;
let epoch = 0;

const room = document.querySelector('[data-panel=room]');
const rhythm = $('rhythm-plan').closest('section');

let readNumber = 0;
let batchReads = 0;
let worldNumber = 0;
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

const op = (action, rest = {}) => api('assets-state', { action, ...rest });
const gallery = mountGalleryPanel(api);

function replaceList(target, items, empty, render = item => node('li', item)) {
  target.replaceChildren(...(items.length ? items.map(render) : [node('li', empty)]));
}

function artworkOf(code) {
  const pair = code.match(/^art=([0-9a-f]{64})\.([0-9a-f]{64})$/u);
  return pair ? { id: pair[1], ref: pair[2] } : null;
}

function openArtwork(artwork) {
  const fragment = '#art=' + artwork.id + '.' + artwork.ref;
  if (location.hash === fragment) run(() => activate('gallery', artwork));
  else location.hash = fragment;
}

const moveVal = {
  go: 'world-where', weather: 'world-weather', sow: 'world-species', cook: 'world-dish',
  store: 'world-item', use: 'world-item', decorate: 'world-item',
};
const weatherNames = { sunny: '晴', cloudy: '阴', rain: '雨' };
const lightNames = { dawn: '清晨', day: '白天', dusk: '黄昏', night: '夜间' };
const growthPhases = { sprout: '发芽期', growing: '成长期', ripe: '已成熟' };
let worldPage = 0;

function mountRoomView() {
  const host = $('asset-room-frame');
  const worldId = tab === 'room' && space?.cottage ? space.worldId : null;
  if (!worldId) {
    host.replaceChildren();
    return;
  }
  if (host.firstElementChild?.dataset.world === worldId) {
    host.firstElementChild.contentWindow.postMessage('qx-room-refresh', location.origin);
    return;
  }
  $('world-location-row').hidden = false;
  const frame = node('iframe');
  frame.title = '千星的三维小屋';
  frame.dataset.world = worldId;
  frame.src = './room/room.html?world=' + encodeURIComponent(worldId) + '&controls=1';
  host.replaceChildren(frame);
}

function paintWorldSelector(view, available) {
  const select = $('world-select');
  select.replaceChildren();
  if (view.selectionMissing && view.worlds.length) {
    const prompt = node('option', '请选择小屋');
    prompt.value = '';
    prompt.disabled = true;
    select.append(prompt);
  }
  for (const world of view.worlds ?? []) {
    const row = node('option', world.name + (world.needsReview ? ' · 有重名文件' : ''));
    row.value = world.id;
    select.append(row);
  }
  select.value = view.worldId ?? '';
  select.disabled = select.options.length <= 1;
  document.querySelector('[data-world=create]').hidden = !view.canCreate;
  $('world-source').textContent = available
    ? (view.mode === 'imported' ? '沿用已有小屋的存档' : '本机建立的小屋')
    : '未打开小屋';
}

function worldEmptyReason(view, available, cottageIssue) {
  if (view.selectionMissing) {
    return view.worlds.length
      ? '原选小屋已不在当前资料中，请重新选择。'
      : '原选小屋已不在当前资料中。';
  }
  if (view.issues?.some(i => i.code === 'ambiguous-world-file')) {
    return '这个家的存档有重名文件，未自动选用。可在小屋活动中核对来源，原件没有改动。';
  }
  if (cottageIssue?.message) return cottageIssue.message;
  return view.canCreate
    ? '可查看已有的本机资料，或创建一间新小屋。'
    : '已保留现有原件，请先核对下方的存档提示。';
}

function todayCropText(view, c, crop) {
  if (crop) {
    return crop.name + ' · ' + growthPhases[crop.stage] + (crop.thirsty ? '，该浇水了。' : '。');
  }
  if (c) return '菜圃空着，想种点什么？';
  return view.worldId ? '这间小屋暂未打开。' : '还没有选择小屋。';
}

function historyStatusText(item) {
  if (item.disposition === 'review-only') return '待复核';
  if (item.status === 'ok') return '';
  return item.status ?? '';
}

function worldHistoryText(item) {
  return [item.title, item.beijing ?? nice(item.utc ?? item.at), historyStatusText(item)]
    .filter(Boolean).join(' · ');
}

function worldIssueText(item) {
  if (typeof item === 'string') return item;
  if (item.message != null) return item.message;
  if (item.reason != null) return item.reason;
  return [item.code, item.source?.name].filter(Boolean).join(' · ');
}

function paintWorldLists(view, offset) {
  replaceList($('world-plans'), view.life?.plans ?? [], '没有从旧家继承的安排。', item => {
    const created = item.beijing ?? nice(item.at);
    const delivery = item.wakeDelivered ? '曾发送提醒，待核对' : '待复核';
    return node('li', item.title + ' · ' + created + ' · ' + delivery);
  });
  replaceList($('world-history'), view.history ?? [], '还没有活动凭证。', item =>
    node('li', worldHistoryText(item)),
  );
  replaceList($('world-issues'), view.issues ?? [], '没有需要显示的格式提示。', item =>
    node('li', worldIssueText(item)),
  );
  $('world-history-prev').hidden = offset === 0;
  $('world-history-next').hidden = view.nextOffset == null;
}

function clearWorldCottage() {
  const scene = $('world-scene');
  for (const id of [
    'room-spot', 'room-since', 'room-weather', 'crop-name', 'crop-start',
    'plant-art', 'crop-growth', 'crop-help', 'world-pot', 'world-laundry',
    'world-sky', 'world-inventory',
  ]) {
    $(id).replaceChildren();
  }
  $('crop-start').title = '';
  $('crop-progress').value = 0;
  delete scene.dataset.place;
}

function cropHelpText(c, crop) {
  if (c.clockBehind) return '本机时间早于存档，当前只读。';
  if (!crop) return '空地可以播种。';
  if (crop.stage === 'ripe') return '已经成熟，可以收获。';
  if (c.weather.kind === 'rain') return '雨中持续补水。';
  if (crop.thirsty) return '需要浇水才会继续生长。';
  return '土壤湿润至 ' + nice(crop.wateredUntil) + '。';
}

function paintWorldActions(c, crop) {
  const atGarden = c.at === 'garden';
  const ripe = crop?.stage === 'ripe';
  for (const destinationButton of room.querySelectorAll('[data-world-destination]')) {
    destinationButton.hidden = c.at === destinationButton.dataset.worldDestination || c.clockBehind;
  }
  room.querySelector('[data-world=water]').hidden = !atGarden || !crop || ripe;
  room.querySelector('[data-world=harvest]').hidden = !atGarden || !ripe;
  $('crop-sow').hidden = Boolean(crop) || !atGarden;
}

function potText(pot) {
  if (!pot?.dish) return '灶台空着';
  return pot.dish + ' · ' + (pot.ready ? '已烹好' : '烹饪中');
}

function laundryText(laundry) {
  if (!laundry) return '没有正在晾晒的衣服';
  if (laundry.dry) return '衣物已晾干';
  if (laundry.dryAt) return '衣物晾晒中';
  return '雨天可收回湿衣';
}

function potHelpText(c) {
  const pot = c.pot;
  if (pot) return pot.ready ? '在厨房或餐桌可以用餐。' : nice(pot.readyAt) + ' 出锅。';
  return c.at === 'kitchen' ? '做好一道菜需要 25 分钟。' : '到厨房后就可以做菜。';
}

function laundryHelpText(c) {
  const laundry = c.laundry;
  if (laundry?.dryAt && !laundry.dry) return nice(laundry.dryAt) + ' 晾干。';
  if (laundry) return '到晾衣绳旁收衣。';
  if (c.weather.kind === 'rain') return '下雨了，等雨停了再晾。';
  return '晴天或阴天，晾晒需要 3 小时。';
}

function paintWorldPotAndLaundry(c) {
  const pot = c.pot;
  const laundry = c.laundry;
  $('world-pot').textContent = potText(pot);
  $('world-laundry').textContent = laundryText(laundry);
  $('cook-row').hidden = !!pot;
  room.querySelector('[data-world=eat]').hidden = !pot;
  $('pot-help').textContent = potHelpText(c);
  room.querySelector('[data-world=hang]').hidden = !!laundry;
  room.querySelector('[data-world=collect]').hidden = !laundry;
  $('laundry-help').textContent = laundryHelpText(c);
}

function paintWorldInventory(view) {
  const items = [...view.inventory, ...view.furniture];
  $('inventory-count').textContent = view.inventory.length + ' 种物品 · '
    + view.furniture.length + ' 件家具';
  replaceList($('world-inventory'), items, '还没有物品。', entry => {
    const li = node('li');
    const label = entry.name + (
      'count' in entry
        ? ' ×' + entry.count
        : '（' + (view.places[entry.at] ?? '已摆放') + '）'
    );
    li.append(button(label, () => {
      $('world-item').value = entry.name;
      syncRoomControls();
      $('world-item').focus();
    }));
    return li;
  });
}

function paintWorldCottage(view, c, crop) {
  const scene = $('world-scene');
  const plant = $('plant-art');
  $('crop-panel').dataset.stage = plant.dataset.stage;
  $('crop-panel').dataset.sky = c.weather.kind;
  scene.dataset.sky = c.weather.kind;
  scene.dataset.light = c.light;
  scene.dataset.place = c.at;
  $('room-spot').textContent = '位置：' + c.placeName;
  $('room-since').textContent = '记录于 ' + nice(c.since);
  $('room-weather').textContent = lightNames[c.light] + ' · ' + weatherNames[c.weather.kind];
  $('crop-name').textContent = crop?.name ?? '暂无植物';
  plant.textContent = crop ? growthPhases[crop.stage] : '空地';
  $('crop-start').textContent = crop ? '原种植时间 · ' + nice(crop.sownAt) : '';
  $('crop-start').title = crop?.sownAt ?? '';
  $('crop-progress').hidden = !crop;
  $('crop-progress').value = crop?.growth ?? 0;
  const growth = crop
    ? '累计生长 ' + Math.floor(crop.growth * 10) / 10
      + ' / 48 小时 · 株龄 ' + crop.ageHours.toFixed(1) + ' 小时'
    : '';
  $('crop-growth').textContent = growth;
  $('crop-help').textContent = cropHelpText(c, crop);
  paintWorldActions(c, crop);
  paintWorldPotAndLaundry(c);
  $('world-sky').textContent = weatherNames[c.weather.kind];
  const spots = $('world-where');
  spots.replaceChildren(...Object.entries(view.places).map(([value, label]) => {
    const option = node('option', label);
    option.value = value;
    return option;
  }));
  spots.value = c.at;
  $('world-weather').value = c.weather.kind;
  paintWorldInventory(view);
  syncRoomControls();
}

function showWorld(view, offset = 0) {
  space = view;
  worldPage = offset;
  const c = view.cottage;
  const crop = c?.crop;
  const available = Boolean(c);
  $('world-empty').hidden = available;
  $('world-present').hidden = !available;
  paintWorldSelector(view, available);
  const cottageIssue = !available && view.issues?.find(
    i => i.code !== 'unmapped' && /(?:^|\/)cottage\.json$/iu.test(i.source?.name ?? ''),
  );
  $('world-empty-reason').textContent = worldEmptyReason(view, available, cottageIssue);
  $('today-crop').textContent = todayCropText(view, c, crop);
  const scene = $('world-scene');
  const plant = $('plant-art');
  scene.hidden = !available;
  paintWorldLists(view, offset);
  plant.dataset.stage = crop?.stage ?? 'empty';
  plant.dataset.thirsty = String(Boolean(crop?.thirsty));
  mountRoomView();
  if (!available) {
    clearWorldCottage();
    return;
  }
  paintWorldCottage(view, c, crop);
}

function syncRoomControls() {
  const c = space?.cottage;
  if (!c) return;
  const crop = c.crop;
  const atGarden = c.at === 'garden';
  const ripe = crop?.stage === 'ripe';
  const rain = c.weather.kind === 'rain';
  const itemName = $('world-item').value.trim();
  const hasItem = Boolean(itemName);
  const options = {
    go: $('world-where').value !== c.at,
    weather: $('world-weather').value !== c.weather.kind,
    sow: atGarden && !crop && Boolean($('world-species').value.trim()),
    water: atGarden && crop && !ripe && !rain,
    harvest: atGarden && ripe,
    cook: c.at === 'kitchen' && !c.pot && Boolean($('world-dish').value.trim()),
    eat: ['kitchen', 'table'].includes(c.at) && c.pot?.ready,
    hang: c.at === 'line' && !c.laundry && !rain,
    collect: c.at === 'line' && c.laundry && (!c.laundry.dryAt || c.laundry.dry),
    store: hasItem,
    use: space.inventory.some(item => item.name === itemName),
    decorate: hasItem && !space.furniture.some(x => x.at === c.at && x.name === itemName),
  };
  for (const [action, allowed] of Object.entries(options)) {
    room.querySelector('[data-world=' + action + ']').disabled = c.clockBehind || !allowed;
  }
}

for (const id of Object.values(moveVal)) {
  $(id).addEventListener('input', syncRoomControls);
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
  $('rhythm-plan').hidden = pending;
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
  const labels = { available: '小屋开着', quiet: '现在是安静时间', paused: '休息中' };
  return labels[state] ?? '本机生活';
}

async function refresh() {
  const current = ++readNumber;
  const batchRead = ++batchReads;
  const at = worldNumber;
  const rev = rhythmRevision;
  const worldId = space?.selectionMissing ? null : space?.worldId ?? undefined;
  let offset = worldPage;
  let s;
  try {
    s = await op('read', worldId === undefined ? {} : { worldId, offset });
  } catch (error) {
    if (worldId === undefined || error.cause !== 'session-changed') throw error;
    if (current !== readNumber || at !== worldNumber) return;
    session = null;
    offset = 0;
    showWorld({ worlds: [], canCreate: false });
    status('');
    s = await op('read');
  }
  if (current !== readNumber) return;
  session = s.session;
  if (s.world && at === worldNumber && !room.inert) {
    showWorld(s.world, s.world.worldId ? offset : 0);
  }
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

async function updateWorld(request, offset = 0) {
  if (room.inert) return;
  if (!session) throw Error('请先刷新生活状态。');
  room.inert = true;
  worldNumber++;
  try {
    const saved = (await op(request.change ? 'worldWrite' : 'world', request)).world;
    const harvested = request.change?.action === 'harvest' && space?.cottage?.crop?.name;
    showWorld(saved, offset);
    if (request.change && tab === 'room') {
      if (request.change.action === 'cook') $('world-dish').value = '';
      status(harvested ? '已保存，' + harvested + ' 已收入物品柜。' : '小屋状态已保存。', true);
    }
  } finally {
    $('world-select').value = space?.worldId ?? '';
    room.inert = false;
  }
}

$('world-select').onchange = e => run(() => updateWorld({ worldId: e.target.value, offset: 0 }));
for (const direction of ['prev', 'next']) {
  $('world-history-' + direction).onclick = () => run(() => {
    const offset = direction === 'next' ? space?.nextOffset : Math.max(0, worldPage - 100);
    if (space?.worldId && Number.isSafeInteger(offset)) {
      return updateWorld({ worldId: space.worldId, offset }, offset);
    }
  });
}

function changeWorld(action, value) {
  return updateWorld({
    change: {
      action,
      revision: space?.revision ?? 0,
      ...(space?.worldId ? { worldId: space.worldId } : {}),
      ...(value === undefined ? {} : { value }),
    },
  });
}

$('world-refresh').onclick = () => run(refresh);

window.addEventListener('message', e => {
  const frame = $('asset-room-frame').firstElementChild;
  const fromRoom = tab === 'room'
    && e.origin === location.origin
    && frame
    && e.source === frame.contentWindow
    && frame.dataset.world === space?.worldId;
  if (!fromRoom) return;
  if (e.data?.type === 'qx-room-controls' && typeof e.data.ready === 'boolean') {
    $('world-location-row').hidden = e.data.ready;
    return;
  }
  if (e.data?.type !== 'qx-room-go' || !space?.cottage || space.cottage.clockBehind) return;
  const place = e.data.place;
  if (
    typeof place === 'string'
    && Object.hasOwn(space.places, place)
    && place !== space.cottage.at
  ) {
    run(() => changeWorld('go', place));
  }
});

room.querySelectorAll('[data-world-destination]').forEach(destinationButton => {
  destinationButton.onclick = () => run(() => {
    changeWorld('go', destinationButton.dataset.worldDestination);
  });
});

document.querySelectorAll('[data-world]').forEach(control => {
  control.onclick = () => run(() => {
    const action = control.dataset.world;
    return changeWorld(action, moveVal[action] ? $(moveVal[action]).value.trim() : undefined);
  });
});

const bookTitles = {
  thought: '记一个念头',
  wish: '记一项愿望',
  letter: '写一封私人草稿',
  diary: '写一篇私人日记',
};
const bookTips = {
  thought: '想法可以先留着，三十天没碰会淡出，不会自动变成任务。',
  wish: '采纳只是记录一项决定，不会创建开发任务或发消息。',
  letter: '只保存你明确写下的作品。继续编辑归档信件后，会回到草稿。',
  diary: '只有本机的私人日记，不会自动提供给聊天或模型日记。',
};
const bookLabels = {
  open: '留着', deferred: '暂缓', abandoned: '已放弃', completed: '已完成', faded: '已淡出',
  discussing: '讨论中', adopted: '已采纳', draft: '草稿', archived: '已归档',
  reference: '只读引用', unavailable: '原档暂不可读', saved: '已保存',
};

let bookReads = 0;
let sourceReads = 0;
let bookPane = 'write';

function setBookPane(nextPane, { load = true } = {}) {
  bookPane = nextPane;
  sourceReads++;
  const archive = bookPane === 'archive';
  $('book-form').hidden = archive;
  $('book-archive').hidden = !archive;
  for (const control of document.querySelectorAll('[data-book-pane]')) {
    control.setAttribute('aria-pressed', String(control.dataset.bookPane === bookPane));
  }
  $('inherit-submit').disabled = true;
  if (archive && load) run(() => readSources());
  else $('inherit-id').replaceChildren();
}

for (const control of document.querySelectorAll('[data-book-pane]')) {
  control.onclick = () => setBookPane(control.dataset.bookPane);
}

function resetBook() {
  draft = null;
  $('book-form').reset();
  $('book-reset').hidden = true;
  $('book-mode').textContent = bookTitles[book];
  $('book-tip').textContent = bookTips[book];
  $('book-source-row').hidden = book !== 'wish';
  $('book-body').required = ['letter', 'diary'].includes(book);
  $('book-body').maxLength = $('book-body').required ? 32768 : 12000;
  setBookPane('write', { load: false });
  $('inherit-submit').disabled = true;
  if ($('book-dialog').open) $('book-dialog').close();
}

function bookStamps(item) {
  const stamps = [
    item.source ?? '本机',
    item.readOnly
      ? '关联于 ' + nice(item.linkedAt ?? item.createdAt)
      : '创建于 ' + nice(item.createdAt),
  ];
  if (nice(item.updatedAt) !== nice(item.createdAt)) {
    stamps.push('更新于 ' + nice(item.updatedAt));
  }
  return stamps.join(' · ');
}

function appendBookBody(article, body) {
  if (body.length > 600) {
    const details = node('details');
    details.append(node('summary', '展开正文'), node('pre', body));
    article.append(details);
  } else if (body) {
    article.append(node('pre', body));
  }
}

function appendBookDiscussion(article, discussion) {
  if (!discussion?.length) return;
  const notes = node('ol');
  for (const reply of discussion) {
    const li = node('li');
    li.append(node('small', nice(reply.at)), node('pre', reply.note));
    notes.append(li);
  }
  article.append(node('strong', '讨论记录'), notes);
}

function startEditBookItem(item, body) {
  setBookPane('write', { load: false });
  draft = item;
  $('book-title').value = item.title;
  $('book-body').value = body;
  $('book-source-row').hidden = true;
  $('book-reset').hidden = false;
  $('book-mode').textContent = '编辑当前记录';
  $('book-title').focus();
}

function appendWishDiscussion(actions, item) {
  actions.append(button('记一条讨论', async () => {
    const note = window.prompt('简短的讨论记录');
    if (!note?.trim()) return;
    if (Array.from(note).length > 1000) throw Error('请将讨论记录控制在 1000 字以内。');
    const at = epoch;
    await op('notebookWrite', { change: { action: 'discuss', id: item.id, rev: item.rev, note } });
    if (tab === 'notebook' && at === epoch) await readBook();
  }));
}

function appendBookItemActions(item, body, actions, allow) {
  if (!item.readOnly) {
    actions.append(button('继续编辑', () => startEditBookItem(item, body)));
  }
  if (item.kind === 'thought' && !item.readOnly) {
    if (['deferred', 'faded', 'abandoned', 'completed'].includes(item.status)) allow('recall', '重新想起');
    if (item.status === 'open') allow('defer', '先搁置');
    if (['open', 'deferred', 'faded'].includes(item.status)) {
      allow('complete', '已完成');
      allow('abandon', '放弃');
    }
  }
  if (item.kind === 'wish' && !item.readOnly) {
    if (item.status !== 'deferred') allow('defer', '暂缓');
    if (item.status === 'deferred') allow('recall', '恢复讨论');
    appendWishDiscussion(actions, item);
    if (item.status !== 'adopted') allow('adopt', '采纳（不创建任务）');
  }
  if (item.kind === 'letter' && item.status !== 'unavailable') {
    if (!item.readOnly && item.status === 'draft') allow('archive', '归档');
    if (!item.readOnly && item.status === 'archived') allow('recall', '还原为草稿');
    allow('share', '本机分享预览', { confirm: true }, '打开一份本机预览，不会发送给任何人。');
    if (!item.readOnly) {
      const diaryPrompt = '移到私人日记？会从信匣移出，不会自动发送。';
      allow('diary', '转为私人日记', { confirm: true }, diaryPrompt);
    }
  }
  const deleteLabel = item.readOnly ? '取消档案引用' : '删除私人记录';
  const deletePrompt = item.readOnly ? '取消这个引用，原档不受影响。' : '删除这份本机记录？';
  allow('delete', deleteLabel, { confirm: true }, deletePrompt);
}

function showBookItem(item) {
  const article = node('article');
  const header = node('div');
  const badge = node('small', bookLabels[item.status] ?? '私人记录');
  header.className = 'section-line';
  badge.className = 'badge';
  header.append(node('h3', item.title), badge);
  article.append(header, node('small', bookStamps(item)));
  if (item.issue) article.append(node('p', item.issue.message));
  if (item.readOnly) {
    article.append(node('p', '这里只关联原档，不能修改。取消引用不影响原文件。'));
  }
  const body = item.body ?? '';
  appendBookBody(article, body);
  appendBookDiscussion(article, item.discussion);
  const actions = node('div');
  actions.className = 'actions';
  article.append(actions);
  const allow = (action, label, options = {}, prompt) => {
    actions.append(button(label, async () => {
      if (prompt && !window.confirm(prompt)) return;
      const at = epoch;
      const result = await op('notebookWrite', {
        change: { action, id: item.id, rev: item.rev, ...options },
      });
      if (tab !== 'notebook' || at !== epoch) return;
      if (result.preview) {
        $('book-preview').textContent = result.preview.title + '\n\n' + result.preview.body;
        $('book-dialog').showModal();
      } else {
        if (draft?.id === item.id) resetBook();
        await readBook();
        if (action === 'diary') status('已移到私人日记，信匣中不保留副本。', true);
      }
    }));
  };
  appendBookItemActions(item, body, actions, allow);
  return article;
}

async function readBook(offset = 0) {
  if (tab !== 'notebook') return;
  const at = epoch;
  const kind = book;
  const request = ++bookReads;
  const v = await op('notebook', { query: { kind, offset, limit: 20 } });
  if (tab !== 'notebook' || epoch !== at || book !== kind || request !== bookReads) return;
  if (!offset) $('book-items').replaceChildren();
  $('book-items').append(...(v.items ?? []).map(showBookItem));
  if (!offset && !v.items?.length) $('book-items').append(node('p', '这里还没有记录。'));
  next = v.nextOffset ?? null;
  $('book-more').hidden = next === null;
}

function chooseBook(kind) {
  epoch++;
  book = kind;
  document.querySelectorAll('[data-book]').forEach(control => {
    control.setAttribute('aria-pressed', String(control.dataset.book === kind));
  });
  resetBook();
  $('book-items').replaceChildren();
  $('book-more').hidden = true;
}

document.querySelectorAll('[data-book]').forEach(control => {
  control.onclick = () => {
    chooseBook(control.dataset.book);
    run(() => readBook());
  };
});

$('book-form').onsubmit = e => {
  e.preventDefault();
  run(async () => {
    if ($('book-save').disabled) return;
    const at = epoch;
    const fields = { title: $('book-title').value, body: $('book-body').value };
    if (!draft && book === 'wish') fields.source = $('book-source').value.trim();
    $('book-save').disabled = true;
    $('book-form').inert = $('book-items').inert = true;
    try {
      const change = draft
        ? { action: 'edit', id: draft.id, rev: draft.rev, ...fields }
        : { action: 'create', kind: book, ...fields };
      await op('notebookWrite', { change });
      if (tab !== 'notebook' || at !== epoch) return;
      resetBook();
      await readBook();
      status('已在本机保存。', true);
    } finally {
      $('book-save').disabled = false;
      $('book-form').inert = $('book-items').inert = false;
    }
  });
};

$('book-reset').onclick = resetBook;
$('book-more').onclick = () => {
  if (next !== null) run(() => readBook(next));
};
$('book-dialog-close').onclick = () => $('book-dialog').close();
$('book-dialog').addEventListener('close', () => {
  $('book-preview').replaceChildren();
});
$('book-select').onclick = () => {
  const range = document.createRange();
  const selection = window.getSelection();
  range.selectNodeContents($('book-preview'));
  selection.removeAllRanges();
  selection.addRange(range);
};

async function readSources(offset = 0) {
  if (!session || tab !== 'notebook' || bookPane !== 'archive') return;
  const at = epoch;
  const request = ++sourceReads;
  const select = $('inherit-id');
  select.replaceChildren();
  $('inherit-submit').disabled = true;
  const page = await op('notebookSources', { query: { offset, limit: 40 } });
  if (at !== epoch || request !== sourceReads || tab !== 'notebook' || bookPane !== 'archive') return;
  const blank = node('option', page.items.length ? '选择一份原档' : '尚未继承适用的文本');
  blank.value = '';
  select.append(blank);
  for (const item of page.items) {
    const option = node('option', item.sourceId + ' · ' + item.name + '（' + bytes(item.size) + '）');
    option.value = item.id;
    option.dataset.batchId = item.batchId;
    select.append(option);
  }
  $('inherit-prev').hidden = offset === 0;
  $('inherit-prev').onclick = () => run(() => readSources(Math.max(0, offset - 40)));
  $('inherit-next').hidden = page.nextOffset == null;
  $('inherit-next').onclick = () => run(() => readSources(page.nextOffset));
}

$('inherit-id').onchange = () => {
  $('inherit-submit').disabled = !$('inherit-id').value;
};
$('book-inherit').onsubmit = e => {
  e.preventDefault();
  run(async () => {
    const at = epoch;
    const choice = $('inherit-id').selectedOptions[0];
    if (!choice?.value) return;
    await op('inherit', {
      change: { id: choice.value, batchId: choice.dataset.batchId, kind: book, confirm: true },
    });
    if (tab !== 'notebook' || at !== epoch) return;
    $('inherit-id').value = '';
    $('inherit-submit').disabled = true;
    await readBook();
    status('已保留本机档案引用。', true);
  });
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
  const change = nextTab !== tab;
  tab = nextTab;
  document.body.dataset.tab = tab;
  if (change) {
    status('');
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (tab !== 'room') mountRoomView();
  }
  for (const panel of document.querySelectorAll('[data-panel]')) {
    panel.hidden = panel.dataset.panel !== tab;
  }
  for (const link of document.querySelectorAll('nav [data-tab]')) {
    if (link.dataset.tab === tab) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (change) {
    epoch++;
    if (tab !== 'gallery') gallery.reset();
    if (tab !== 'notebook') {
      resetBook();
      $('book-items').replaceChildren();
      $('book-preview').replaceChildren();
    }
  }
  if (artwork) {
    await gallery.open(artwork);
    return;
  }
  if (!session) await refresh();
  else if (change && tab === 'room' && space?.worldId) {
    await updateWorld({ worldId: space.worldId, offset: 0 });
  }
  if (tab === 'gallery') await gallery.open();
  if (tab === 'notebook') {
    await readBook();
    if (bookPane === 'archive') await readSources();
  }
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
  const target = location.hash.slice(1) || 'today';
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
    chooseBook('letter');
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
