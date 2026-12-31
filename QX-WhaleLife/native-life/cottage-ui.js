/** 小屋与菜圃面板：拥有已选存档、活动页、场景及操作回执，不自行切换宿主会话。 */
import { hasHome } from './life-page-ui.js';
import { $, node, button, run, nice, status, replaceList } from './assets-dom.js';

const room = document.querySelector('[data-panel=room]');
const actionInput = {
  go: 'world-where', weather: 'world-weather', sow: 'world-species', cook: 'world-dish',
  store: 'world-item', use: 'world-item', decorate: 'world-item',
};
const weatherNames = { sunny: '晴', cloudy: '阴', rain: '雨' };
const lightNames = { dawn: '清晨', day: '白天', dusk: '黄昏', night: '夜间' };
const growthPhases = { sprout: '发芽期', growing: '成长期', ripe: '已成熟' };

function showRoomFrame(worldId) {
  const host = $('asset-room-frame');
  if (!worldId || !room.classList.contains('legacy-room')) {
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
    const prompt = node('option', '请选择存档');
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
    ? (view.mode === 'imported' ? '沿用已有小屋的存档' : '本机建立的存档')
    : '未打开存档';
}

function worldEmptyReason(view, cottageIssue) {
  if (view.selectionMissing) {
    return view.worlds.length
      ? '原选小屋已不在当前资料中，请重新选择。'
      : '原选小屋已不在当前资料中。';
  }
  if (view.issues?.some(i => i.code === 'ambiguous-world-file')) {
    return '这个家的存档有重名文件，未自动选用。可在活动记录中核对来源，原件没有改动。';
  }
  if (cottageIssue?.message) return cottageIssue.message;
  return view.canCreate
    ? '可查看已有的本机资料，或新建菜圃存档。'
    : '已保留现有原件，请先核对下方的存档提示。';
}

function todayCropText(view, c, crop) {
  if (crop) {
    return crop.name + ' · ' + growthPhases[crop.stage] + (crop.thirsty ? '，该浇水了。' : '。');
  }
  if (c) return '菜圃空着，想种点什么？';
  return view.worldId ? '这份存档暂未打开。' : '还没有选择存档。';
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
    if (room.classList.contains('home-active')) {
      li.textContent = label;
      return li;
    }
    li.append(button(label, () => {
      $('world-item').value = entry.name;
      syncRoomControls(view);
      $('world-item').focus();
    }));
    return li;
  });
}

async function loadCropModels() {
  const group = $('crop-glbs');
  try {
    const response = await fetch('/plugins/home/furniture', { cache: 'no-store', redirect: 'error' });
    if (!response.ok) throw Error('家素材库暂不可用');
    const { assets } = await response.json();
    const options = new Map();
    for (const { name, model, id } of assets) {
      if (!model || model.builtin || id.startsWith('material-')) continue;
      options.set(model.hash, new Option(name, 'glb:' + model.hash));
    }
    const select = $('crop-style');
    const selected = select.value;
    group.replaceChildren(...options.values());
    group.hidden = !options.size;
    $('crop-model-error').hidden = true;
    select.value = selected;
    if (select.selectedIndex < 0) select.value = '';
  } catch (error) {
    $('crop-model-error').hidden = false;
    console.warn('无法更新庭院 GLB 选项，仍可使用内置外观', error);
  }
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
  const styles = $('crop-presets');
  if (view.cropOptions && !styles.childElementCount) {
    for (const [id, label] of Object.entries(view.cropOptions)) styles.append(new Option(label, id));
  }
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
  syncRoomControls(view);
}

function paintWorld(view, offset) {
  const c = view.cottage;
  const crop = c?.crop;
  const available = Boolean(c);
  $('world-empty').hidden = available;
  $('world-present').hidden = !available;
  paintWorldSelector(view, available);
  const cottageIssue = !available && view.issues?.find(
    i => i.code !== 'unmapped' && /(?:^|\/)cottage\.json$/iu.test(i.source?.name ?? ''),
  );
  $('world-empty-reason').textContent = worldEmptyReason(view, cottageIssue);
  $('today-crop').textContent = todayCropText(view, c, crop);
  const scene = $('world-scene');
  const plant = $('plant-art');
  scene.hidden = !available;
  paintWorldLists(view, offset);
  plant.dataset.stage = crop?.stage ?? 'empty';
  plant.dataset.thirsty = String(Boolean(crop?.thirsty));
  showRoomFrame(!room.hidden && available ? view.worldId : null);
  if (!available) {
    clearWorldCottage();
    return;
  }
  paintWorldCottage(view, c, crop);
}

function syncRoomControls(view) {
  const c = view?.cottage;
  if (!c) return;
  const crop = c.crop;
  const atGarden = c.at === 'garden';
  $('garden-consent').hidden = !atGarden || c.clockBehind;
  const ripe = crop?.stage === 'ripe';
  const rain = c.weather.kind === 'rain';
  const itemName = $('world-item').value.trim();
  const hasItem = Boolean(itemName);
  for (const destinationButton of room.querySelectorAll('[data-world-destination]')) {
    destinationButton.hidden = c.at === destinationButton.dataset.worldDestination || c.clockBehind;
  }
  room.querySelector('[data-world=water]').hidden = !atGarden || !crop || ripe;
  room.querySelector('[data-world=harvest]').hidden = !atGarden || !ripe;
  $('crop-sow').hidden = Boolean(crop) || !atGarden;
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
    use: view.inventory.some(item => item.name === itemName),
    decorate: hasItem && !view.furniture.some(x => x.at === c.at && x.name === itemName),
  };
  for (const [action, allowed] of Object.entries(options)) {
    room.querySelector('[data-world=' + action + ']').disabled = c.clockBehind || !allowed;
  }
}

function showSaveStatus(harvested, evidenceSaved) {
  const message = harvested ? harvested + ' 已收入物品柜。' : '存档已更新。';
  if (evidenceSaved === false) return status(message + '未能确认记忆凭据，请在记忆页核对。');
  status(message + (evidenceSaved ? '已记入当前私聊。' : ''), true);
}

function bindLegacyRoom(current, changeWorld) {
  window.addEventListener('message', e => {
    const space = current();
    const frame = $('asset-room-frame').firstElementChild;
    const fromRoom = !room.hidden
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
}

export function mountCottage({ op, sessionReady, refresh }) {
  let space = null;
  let worldPage = 0;
  let selectionRevision = 0;
  let dishTimer;

  function show(view, offset = 0) {
    $('garden-remember').checked = false;
    space = view;
    worldPage = offset;
    paintWorld(view, offset);
    clearTimeout(dishTimer);
    const pot = view.cottage?.pot;
    if (location.hash === '#kitchen' && pot && !pot.ready && !view.cottage.clockBehind) {
      const delay = Date.parse(pot.readyAt) - view.now;
      dishTimer = setTimeout(() => run(refresh), Math.min(delay + 100, 2147483647));
    }
  }

  // A late dashboard read must not replace a newer selection or an in-flight move.
  function readSelection() {
    const whenRequested = selectionRevision;
    const worldId = space?.selectionMissing ? null : space?.worldId ?? undefined;
    return {
      query: worldId === undefined ? {} : { worldId, offset: worldPage },
      current: () => whenRequested === selectionRevision && !room.inert,
    };
  }

  async function open() {
    const kitchen = location.hash === '#kitchen';
    const active = kitchen || location.hash === '#garden' || await hasHome();
    if (room.hidden) return;
    room.classList.toggle('home-active', active);
    room.classList.toggle('legacy-room', !active);
    $('room-heading').textContent = active ? '菜圃与旧存档' : '小屋与菜圃';
    if (kitchen) {
      $('room-heading').textContent = '厨房与餐桌';
      room.querySelector('[data-world=create]').textContent = '新建生活存档';
    }
    if (active) showRoomFrame(null);
    if (active && !kitchen) void loadCropModels();
    if (space?.cottage) paintWorldInventory(space);
    if (space?.worldId) await updateWorld({ worldId: space.worldId, offset: 0 });
  }

  for (const id of new Set(Object.values(actionInput))) {
    $(id).addEventListener('input', () => syncRoomControls(space));
  }

  async function updateWorld(request, offset = 0) {
    if (room.inert) return;
    if (!sessionReady()) throw Error('请先刷新生活状态。');
    room.inert = true;
    selectionRevision++;
    try {
      const result = await op(request.change ? 'worldWrite' : 'world', request);
      const saved = result.world;
      const harvested = request.change?.action === 'harvest' && space?.cottage?.crop?.name;
      show(saved, offset);
      if (request.change && !room.hidden) {
        if (request.change.action === 'sow') $('crop-style').value = '';
        if (request.change.action === 'cook') $('world-dish').value = '';
        showSaveStatus(harvested, result.evidenceSaved);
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
    const remember = $('garden-remember').checked && ['sow', 'water', 'harvest'].includes(action);
    $('garden-remember').checked = false;
    return updateWorld({
      ...(remember ? { remember: true } : {}),
      change: {
        action,
        revision: space?.revision ?? 0,
        ...(action === 'sow' && $('crop-style').value ? { style: $('crop-style').value } : {}),
        ...(space?.worldId ? { worldId: space.worldId } : {}),
        ...(value === undefined ? {} : { value }),
      },
    });
  }

  $('world-refresh').onclick = () => run(refresh);

  if (!['#garden', '#kitchen'].includes(location.hash)) {
    bindLegacyRoom(() => space, changeWorld);
  }

  room.querySelectorAll('[data-world-destination]').forEach(destinationButton => {
    destinationButton.onclick = () => run(() => changeWorld('go', destinationButton.dataset.worldDestination));
  });

  document.querySelectorAll('[data-world]').forEach(control => {
    control.onclick = () => run(() => {
      const action = control.dataset.world;
      return changeWorld(action, actionInput[action] ? $(actionInput[action]).value.trim() : undefined);
    });
  });

  return { readSelection, show, open, close: () => showRoomFrame(null) };
}
