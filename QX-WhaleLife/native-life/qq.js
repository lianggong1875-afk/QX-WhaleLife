/**
 * QQ 面板（qq.html）浏览器端脚本：负责本机接入点选择、会话浏览与消息渲染、本机留存只读查看、
 * 头像与“潮汐”面板。所有连接与设置变更均通过 POST `qq` 接口提交，不直接联系 QQ 或模型。
 */

const $ = (selector) => document.querySelector(selector);

const form = $('#connect');
const fields = form.elements;
const feed = $('#feed');
const nav = $('nav');
const stop = $('#stop');
const dialog = $('#confirm-clear');

const bound = new URLSearchParams(location.hash.slice(1));
const single = bound.get('room');
const compact = matchMedia('(max-width:690px)');
const avatarPrefix = 'data:image/webp;base64,';

const modes = { listen: '只听', mention: '@ 拟稿', reply: '私聊回复' };
const mediaLabels = { image: '图片', file: '文件', 'image,file': '图片和文件' };
const states = {
  off: '未连接',
  connecting: '正在验证',
  ready: '已连接',
  disconnected: '等待重连',
  'account-mismatch': '账号不符，已断开',
  offline: 'QQ 已离线',
  'status-unverified': '未能确认在线',
  'storage-error': '记录不可用，已断开',
  'local-config-changed': '本机 QQ 配置已变化，已断开',
};
const receipts = {
  recalled: '已撤回',
  answer_recalled: '千星的回复已撤回',
  noted: '念头已记下 · 未发送',
  actions_only: '回复只有动作描写，按设置未发送',
  accepted: '等待处理',
  generating: '正在生成',
  waiting_send: '等待发送',
  draft: '千星的拟稿 · 未发送',
  generation_failed: '回复生成出错',
  no_visible_reply: '没有可发送的正文',
  interrupted: '连接已结束 · 未发送',
  not_sent: '发送前中止 · 未提交给 QQ',
  send_rejected: 'QQ 桥拒绝发送',
  submitting: '等待发送回执',
  uncertain: '送达未确认 · 不重发',
  sent: '千星 · 已发送',
};

let session;
let connection = null;
let status = { state: 'off', rooms: [] };
let view = 'messages';
let source = 'live';
let kindFilter = 'all';

let liveKey = single;
let savedKey = null;
let archives = [];
let savedDetail = null;
let shown = '';
let revision = -1;
let menu = '';
let checked = false;
let poll;
let serial = 0;
let lastFailure;

let livePictures = {};
let pictureTarget = null;
let pictureRevision = 0;
let relocate = false;
let localChoice = null;

const pictureDialog = $('#edit-picture');
const pictureFile = $('#picture-file');
const pictureError = $('#picture-error');

const causes = {
  paused: '已暂停回复，此回合不继续发送。',
  budget_exhausted: '已达到这次连接设置的调用次数。',
  model_unavailable: '当前选定的模型不可用。',
  invalid_tool: '模型返回的工具请求无效，本轮没有继续执行。',
  output_limit: '模型达到输出上限，没有返回可发送的正文。',
  model_stopped: '模型结束了生成，没有返回可发送的正文。',
  generation_cancelled: '生成已取消，没有提交 QQ 消息。',
  generation_timeout: '生成回合超时，没有提交 QQ 消息。',
  generation_error: '生成回合返回错误，没有提交 QQ 消息。',
  protocol_only: '最后一次模型返回只有协议标记，没有可发送的正文。',
  empty_body: '最后一次模型返回没有可见正文，未提交给 QQ。',
  bridge_rejected: 'OneBot 返回否定回执。',
  invalid_receipt: '桥返回了应答，但没有有效的成功回执与消息编号。',
  no_confirmation: '没有收到可确认这次提交的回执，不能判断对方是否收到。',
  binding_unverified: '发送前未能重新核对当前连接账号。',
  transport_unavailable: '发送前连接已不可用。',
  delivery_changed: '继续发送前，原会话或这次回复的有效状态已经变化。',
  turn_changed: '发送前复核不通过，原回复不再适用于本回合。',
  'account-mismatch': '桥返回的账号与本次连接设置不符。',
  'local-config-changed': '本地连接配置已经改变。',
  'status-unverified': '发送前不能确认账号在线。',
  offline: '桥报告账号已经离线。',
};
const clockTime = value => clock.format(new Date(value));
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' });
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });

if (single) document.body.classList.add('solo');

function node(tag, text, style = '') {
  const element = document.createElement(tag);
  element.className = style;
  element.textContent = text;
  return element;
}

function roomLabel(kind, peer) {
  return (kind === 'group' ? '群聊 ' : '私聊 ') + peer;
}

function roomName(room) {
  return room.name || roomLabel(room.kind, room.peer);
}

function liveRoom(room) {
  const [kind, peer] = room.key.split(':');
  return { ...room, kind, peer, picture: livePictures[room.key] };
}

function visibleRooms() {
  return source === 'saved' ? archives : status.rooms.map(liveRoom);
}

function current() {
  const key = source === 'saved' ? savedKey : liveKey;
  return visibleRooms().find((room) => room.key === key);
}

function paintAvatar(icon, room) {
  if (
    icon.dataset.kind === room.kind &&
    icon.dataset.picture === String(!!room.picture) &&
    (!room.picture || icon.querySelector('img')?.getAttribute('src') === avatarPrefix + room.picture)
  ) {
    return;
  }
  icon.dataset.kind = room.kind;
  icon.dataset.picture = String(!!room.picture);
  if (!room.picture) {
    icon.replaceChildren($('#' + room.kind + '-mark').content.cloneNode(true));
    return;
  }
  const image = document.createElement('img');
  image.alt = '';
  image.src = avatarPrefix + room.picture;
  icon.replaceChildren(image);
}

function avatar(room) {
  const icon = node('span', '', 'avatar');
  icon.setAttribute('aria-hidden', 'true');
  paintAvatar(icon, room);
  return icon;
}

function roomMeta(room) {
  const count = room.count + ' 条';
  if (source === 'saved') return count + ' · 账号 ' + room.account + ' · ' + room.source;
  return modes[room.mode] + ' · ' + count;
}

function layout() {
  $('#settings').hidden = view !== 'settings' || !!single;
  $('#live').hidden = view !== 'messages' && !single;
  $('#show-messages').setAttribute('aria-pressed', String(view === 'messages'));
  $('#show-settings').setAttribute('aria-pressed', String(view === 'settings'));
  $('#active-settings').hidden = !connection;
  $('#setup-area').hidden = !!connection;
  stop.hidden = !connection;
}

function quotedMessage(bubbles, id) {
  const original = bubbles.get(id);
  if (!original) {
    return node('span', original === null ? '引用的消息已撤回' : '引用的原消息不在本会话记录中', 'quote');
  }
  const excerpt = Array.from(original.textContent);
  const link = node('button', '引用：' + excerpt.slice(0, 56).join('') + (excerpt.length > 56 ? '…' : ''), 'quote');
  link.type = 'button';
  link.title = '定位原消息';
  link.addEventListener('click', () => {
    const folded = original.closest('details');
    if (folded) folded.open = true;
    original.tabIndex = -1;
    original.focus({ preventScroll: true });
    original.scrollIntoView({ block: 'nearest' });
  });
  return link;
}

function appendBubble(item, text, style, key, open, media) {
  const body = node('p', text, style);
  if (media) body.append(node('span', (text ? ' ' : '') + mediaLabels[media] + ' · 未下载，请在 QQ 查看', 'media-note'));
  if (text.length < 260 && text.split('\n').length < 7) {
    item.append(body);
    return body;
  }
  const fold = node('details', '', 'long-bubble ' + (style.includes('answer') ? 'outgoing' : ''));
  fold.dataset.panel = key;
  fold.open = open.has(key);
  const summary = node('summary', '');
  summary.append(node('span', text.slice(0, 72) + '…', 'excerpt'), node('span', '展开长消息', 'more'),
    node('span', '收起长消息', 'less'));
  fold.append(summary, body);
  item.append(fold);
  return body;
}

function deliveryDetails(row, open) {
  const display = row.display ?? {};
  const ids = row.answerId?.split(',') ?? [];
  let label = receipts[row.status] ?? '状态未知';
  if (display.reason === 'paused' && row.status !== 'uncertain') label = '已主动取消';
  if (row.status === 'uncertain' && ids.length) label = '部分已确认 · 不重发';
  const panel = node('details', '', 'receipt');
  panel.dataset.panel = row.id + ':delivery';
  panel.dataset.status = row.status;
  panel.open = open.has(panel.dataset.panel);
  panel.append(node('summary', label));
  const lines = node('dl', '', 'steps');
  const add = (term, value) => lines.append(node('dt', term), node('dd', value));
  if (display.processing) add('开始处理', clockTime(display.processing));
  if (display.prepared) add('回复已准备', clockTime(display.prepared));
  if (display.submitted) add('提交给 QQ 桥', clockTime(display.submitted));
  if (ids.length) add('成功回执', ids.length + ' 条' +
    (display.acknowledged ? ' · 最近 ' + clockTime(display.acknowledged) : ''));
  if (display.reason) add('原因', (causes[display.reason] ?? '本回合未提供进一步说明。') +
    (display.code != null ? '（返回码 ' + display.code + '）' : ''));
  else if (row.status === 'no_visible_reply') add('原因', '生成结束后没有可发送的可见正文，未向 QQ 提交。');
  else if (row.status === 'actions_only') add('原因', '按当前设置移除动作描写后，没有可发送的文字。');
  else if (row.status === 'draft') add('发送', '群聊只生成拟稿，没有发送。');
  else if (row.status === 'uncertain') add('回执', '没有完整的成功回执，不会自动重发。');
  if (ids.length > 1 && !display.ranges && row.answer) add('历史记录', '未保存分段边界，以下按原回合显示。');
  if (!lines.children.length) add('阶段', label + '；没有记录更细的原因。');
  panel.append(lines);
  return panel;
}

function appendReply(item, row, bubbles, open) {
  const ids = row.answerId?.split(',') ?? [];
  if (row.status === 'recalled' || row.status === 'answer_recalled') {
    for (const id of ids) bubbles.set(id, null);
  } else if (row.answer) {
    const style = row.status === 'draft' ? 'answer draft' : 'answer';
    const ranges = row.display?.ranges;
    if (ranges?.length === ids.length && ids.length) {
      ranges.forEach(([start, end], index) => {
        const body = appendBubble(item, row.answer.slice(start, end), style, row.id + ':out:' + index, open);
        bubbles.set(ids[index], body);
      });
    } else {
      const body = appendBubble(item, row.answer, style, row.id + ':out', open);
      for (const id of ids) bubbles.set(id, body);
    }
  }
  if (row.status !== 'observed' || row.display?.reason) item.append(deliveryDetails(row, open));
}

function draw(room) {
  if (!room || !Array.isArray(room.rows) || room.key !== current()?.key) return;
  const same = shown === source + room.key;
  const oldTop = feed.scrollTop;
  const nearBottom = feed.scrollHeight - oldTop - feed.clientHeight < 32;
  const open = new Set(same ? [...feed.querySelectorAll('details[open]')].map(el => el.dataset.panel) : []);
  const focused = same && document.activeElement?.closest('#feed details')?.dataset.panel;
  shown = source + room.key;
  if (source === 'live') revision = room.revision;

  const content = document.createDocumentFragment();
  const bubbles = new Map();
  let lastDay = '';
  if (!room.rows.length) {
    content.append(node('li', source === 'saved' ? '这段留存已不存在。' : '还没有新消息。', 'empty'));
  }
  for (const row of room.rows) {
    const at = new Date(row.at);
    const day = Number.isFinite(at.getTime()) ? dateFormat.format(at) : '';
    if (day && day !== lastDay) {
      const divider = node('li', '', 'day');
      divider.append(node('span', day));
      content.append(divider);
      lastDay = day;
    }
    const item = node('li', '', 'turn');
    const timeText = day ? ' · ' + clock.format(at) : '';
    if (row.id?.startsWith('life:')) {
      item.append(node('small', '千星 · 主动联系' + timeText, 'outbound-label'));
    } else {
      const recalled = row.status === 'recalled';
      item.append(node('small', (row.display?.nickname || row.sender) + timeText));
      if (row.replyTo && !recalled) item.append(quotedMessage(bubbles, row.replyTo));
      const body = appendBubble(item, recalled ? '已撤回' : row.text, '', row.id + ':in', open, !recalled && row.media);
      bubbles.set(row.id, recalled ? null : body);
    }
    appendReply(item, row, bubbles, open);
    content.append(item);
  }
  feed.replaceChildren(content);
  if (focused) [...feed.querySelectorAll('details')].find(el => el.dataset.panel === focused)
    ?.querySelector('summary').focus({ preventScroll: true });
  feed.scrollTop = !same || nearBottom ? feed.scrollHeight : oldTop;
}

function listNote(allRooms) {
  if (allRooms.length) return '没有匹配的会话。';
  if (source === 'saved') return '还没有在本机保存任何消息。';
  if (connection) return '当前连接未选择会话。';
  return '连接后，指定的私聊和群会显示在这里。';
}

function modeLabel() {
  if (source === 'saved') return '本机留存 · 不连接 QQ · 不调用模型';
  if (!connection) return '未连接 · 不接收、不发送';
  if (status.ledgerFull) return '去重回执已满，停止接收。';
  if (status.modelChanged) return '模型已停用或接收方已变化。当前只听，断开后可重新选择。';
  const keepNote = status.keepHistory ? '本机保留' : '不保存正文';
  if (status.paused) return '已暂停回复 · ' + keepNote;
  if (status.talking && status.remaining === 0) return '调用次数已用完 · ' + keepNote;
  if (status.talking) {
    const budget = status.remaining === null ? '不限调用次数' : '余 ' + status.remaining + ' 次';
    return budget + ' · 群只拟稿 · ' + keepNote;
  }
  return '仅监听 · 不调用模型 · ' + keepNote;
}

function paintEmptyState(selected) {
  if (selected) return;
  if (source === 'saved') {
    $('#empty-title').textContent = archives.length ? '查看本机留存' : '本机没有留存';
    $('#empty-note').textContent = archives.length
      ? '从左侧选择一段记录。无需登录 QQ。'
      : '只有开启留存期间收到的消息才会出现在这里。';
    return;
  }
  $('#empty-title').textContent = connection ? '请选择会话' : '还没有连接 QQ';
  $('#empty-note').textContent = connection
    ? '在左侧打开一个私聊或群。'
    : '选本机接入点开始；也可以先看本机留存。';
}

function renderRoomList(rooms, selected) {
  const focusKey = nav.contains(document.activeElement) ? document.activeElement.value : null;
  nav.replaceChildren(...rooms.map((room) => {
    const button = node('button', '');
    button.type = 'button';
    button.value = room.key;
    button.setAttribute('aria-current', String(room.key === selected?.key));

    const info = node('span', '');
    info.append(node('strong', roomName(room)), node('small', roomMeta(room)));
    button.append(avatar(room), info);

    button.onclick = () => {
      if (source === 'saved') {
        savedKey = room.key;
        savedDetail = null;
      } else {
        liveKey = room.key;
        revision = -1;
      }
      shown = '';
      feed.replaceChildren();
      document.body.dataset.pane = 'detail';
      browse();
      if (compact.matches) $('#room').focus();
      if (source === 'saved') void request('archives', { savedRoom: room.key });
      else void request('read');
    };
    return button;
  }));

  if (focusKey) {
    [...nav.children].find((button) => button.value === focusKey)?.focus({ preventScroll: true });
  }
}

function paintBrowseSidebar(allRooms, rooms, selected) {
  $('#room-empty').hidden = rooms.length !== 0;
  $('#choose').hidden = !!connection || source === 'saved';
  $('#list-note').textContent = listNote(allRooms);
  const keepNote = status.keepHistory ? '本次保留正文 · 每会话至多 100 条' : '默认不保存聊天正文';
  $('#left-foot').textContent = source === 'saved' ? '只读本机副本 · 不进入模型' : keepNote;

  $('#room').textContent = selected ? roomName(selected) : '消息记录';
  $('#room-mode').textContent = selected ? [
    selected.name && roomLabel(selected.kind, selected.peer),
    source === 'saved' ? '本机留存' : states[status.state],
    (selected.account ?? status.account) && '账号 ' + (selected.account ?? status.account),
  ].filter(Boolean).join(' · ') : '';
  $('#room-details').hidden = !selected;
  if ($('#room-info').open) paintRoomInfo(selected);

  const icon = $('#room-avatar');
  icon.hidden = !selected;
  if (!selected) {
    delete icon.dataset.kind;
    delete icon.dataset.picture;
  }
  $('#avatar-settings').hidden = !selected;
  $('#avatar-settings').disabled = !!single;
  if (selected) paintAvatar(icon, selected);
  else icon.replaceChildren();

  $('#popup').hidden = !selected || source === 'saved' || !!single || !connection;
  $('#feed').hidden = !selected;
  $('#conversation-empty').hidden = !!selected;
  paintEmptyState(selected);

  $('#empty-action').hidden = !!connection || source === 'saved';
  const mode = modeLabel();
  $('#connected-status').textContent = states[status.state] + '。' + mode +
    (status.groupChanged ? '。群拟稿模型已变化，请断开后重新选择。' : '');

  if (source === 'saved' && savedDetail && shown !== 'saved' + savedDetail.key) draw(savedDetail);
}

function browse() {
  const allRooms = visibleRooms();
  const selected = current();
  const needle = $('#search').value.trim().toLowerCase();
  const rooms = allRooms.filter((room) =>
    (kindFilter === 'all' || room.kind === kindFilter) &&
    (!needle || roomLabel(room.kind, room.peer).includes(needle) || room.name?.toLowerCase().includes(needle) || room.account?.includes(needle)));

  $('#room-total').textContent = rooms.length + ' 个';
  $('#source-live').setAttribute('aria-pressed', String(source === 'live'));
  $('#source-saved').setAttribute('aria-pressed', String(source === 'saved'));
  for (const button of document.querySelectorAll('.filters button')) {
    button.setAttribute('aria-pressed', String(button.dataset.kind === kindFilter));
  }

  const listSignature = JSON.stringify([
    source,
    selected?.key,
    pictureRevision,
    rooms.map((room) => [room.key, room.count, room.mode, room.name]),
  ]);
  if (!single && listSignature !== menu) {
    menu = listSignature;
    renderRoomList(rooms, selected);
  }

  paintBrowseSidebar(allRooms, rooms, selected);
}

function show(which) {
  view = which;
  layout();
  if (which === 'settings' && connection) void request('read');
  if (which === 'settings' && !connection && !checked) void find();
  if (which === 'messages') browse();
}

const eligible = (item) => !item.ambiguous && item.array && item.tokenConfigured;

function useLocal(item) {
  localChoice = item;
  $('#local-selection').hidden = !item;
  $('#manual-token').hidden = !!item;
  fields.url.readOnly = !!item;
  fields.account.readOnly = !!item;
  fields.accessToken.disabled = !!item;
  fields.mention.disabled = !!item;
  fields.accessToken.required = !item;
  fields.accessToken.value = '';

  if (item) {
    fields.url.value = item.url;
    fields.account.value = item.account;
    $('#selected-source').textContent = item.source + ' · QQ ' + item.account;
    fields.reply.checked = true;
    fields.keepHistory.checked = true;
    fields.recall.checked = true;
    fields.calls.value = '';
    fields.owner.focus();
  }
  $('#scope-needed').hidden = true;
  fields.reply.onchange();
}

function ineligibleReason(item) {
  if (item.ambiguous) return '本机有多份不同配置';
  if (!item.array) return '消息格式不是分段数组';
  if (!item.tokenConfigured) return '没有可用的独立令牌';
  return '可用本机授权，无需手填令牌';
}

function choiceEntry(item, guide) {
  const entry = node('li', '');
  const info = node('div', '');
  info.append(node('strong', item.source), node('small', item.url + ' · QQ ' + item.account));

  const allowed = eligible(item);
  info.append(node('p', ineligibleReason(item), 'help'));
  entry.append(info);

  const pick = node('button', allowed ? '使用此入口' : '查看设置方法');
  pick.type = 'button';
  pick.onclick = () => {
    if (allowed) {
      useLocal(item);
      return;
    }
    guide.open = true;
    guide.querySelector('summary').focus();
    guide.scrollIntoView({ block: 'nearest' });
  };
  entry.append(pick);
  return entry;
}

function choices(items) {
  if (localChoice && !items.some((item) => item.id === localChoice.id && eligible(item))) {
    useLocal(null);
  }
  const guide = $('#local-help');
  guide.hidden = !items.some((item) => !eligible(item));
  $('#discover-note').textContent = items.length
    ? '这些是本机配置，不会自动连接。'
    : '没找到已知的本机配置。你仍可手动填写。';
  $('#choices').replaceChildren(...items.map((item) => choiceEntry(item, guide)));
}

function refreshModels(models) {
  const old = fields.model.value;
  const version = fields.model.selectedOptions[0]?.dataset.version;
  const options = models.map((model) => {
    const option = new Option(model.name + ' · ' + model.provider, model.id);
    option.dataset.version = model.version;
    return option;
  });
  fields.model.replaceChildren(
    new Option(models.length ? '选择对话模型' : '尚未配置可用对话模型', ''),
    ...options,
  );
  if (models.some((model) => model.id === old && model.version === version)) {
    fields.model.value = old;
  }
}

const privateModel = $('#private-model-select');
const applyModel = $('#private-model-apply');

function paintPrivateModel(data) {
  $('#private-model').hidden = !data;
  if (!data) {
    privateModel.replaceChildren();
    delete privateModel.dataset.revision;
    for (const part of ['current', 'latest', 'note', 'badge']) {
      $('#private-model-' + part).textContent = '';
    }
    return;
  }

  const { id, current: activeModel, latest, previous } = data;
  const modelChoices = data.choices;
  $('#private-model-badge').textContent = {
    first: '尚无回复',
    pending: '待成功回复',
    active: '已用于回复',
    renamed: '仅改名',
  }[data.status];
  $('#private-model-current').textContent =
    (activeModel.name ?? id) + ' · 请求 ' + (activeModel.requested ?? '未知');

  const describe = (row) => row.reported ?? ((row.requested ?? '未知') + '（未实报）');
  const latestText = latest
    ? '上次回复 ' + describe(latest) +
      (latest.at ? ' · ' + clock.format(new Date(latest.at)) : '') +
      (previous ? '　此前 ' + describe(previous) : '')
    : '接入端回报会在回复送达后显示。';
  $('#private-model-latest').textContent = latestText;

  $('#private-model-note').textContent = modelChoices.length
    ? '仅限同一接收方，群拟稿仍用连接时的选择。更换接收方请断开后重选。'
    : '当前仅同模型续接。跨模型续接请断开后重新选择。';
  $('#private-model-actions').hidden = modelChoices.length < 2;

  // Do not reset the open menu on each connection status poll.
  const menuRevision = JSON.stringify([id, modelChoices]);
  if (privateModel.dataset.revision !== menuRevision || !privateModel.children.length) {
    privateModel.dataset.revision = menuRevision;
    privateModel.replaceChildren(...modelChoices.map((model) => {
      const option = new Option(model.name, model.id);
      option.dataset.version = model.version;
      return option;
    }));
    privateModel.value = id;
  }
  applyModel.disabled = privateModel.value === id;
}

privateModel.onchange = () => {
  applyModel.disabled = privateModel.value === status.dialogue?.id;
};

applyModel.onclick = async () => {
  applyModel.disabled = true;
  try {
    await request('switch-model', {
      model: privateModel.value,
      modelVersion: privateModel.selectedOptions[0]?.dataset.version,
    });
  } finally {
    applyModel.disabled = !status.dialogue || privateModel.value === status.dialogue.id;
  }
};

function resetReply() {
  for (const name of ['reply', 'fixed', 'recall', 'keepHistory']) {
    fields[name].checked = false;
  }
  fields.transfer.value = '';
  fields.accessToken.value = '';
  fields.reply.onchange();
}

function paintTide(tide) {
  $('#tide').hidden = !tide;
  const list = $('#tide-events');
  list.replaceChildren();
  if (!tide) return;

  $('#tide-score').textContent = tide.current;
  $('#tide-tier').textContent = tide.tier;
  $('#tide-season').textContent = tide.season.active
    ? '周期第 ' + tide.season.day + ' 天'
    : '距下次周期 ' + tide.season.daysUntil + ' 天';

  const points = tide.history.flatMap((value, index) =>
    value === null ? [] : [[6 + index * 708 / 72, 102 - value * 0.96]]);
  const line = 'M' + points.join(' L');
  $('#tide-line').setAttribute('d', line);
  $('#tide-area').setAttribute('d', line + ' V108 H' + points[0][0] + ' Z');
  $('#tide-latest').setAttribute('cy', points.at(-1)[1]);

  for (const box of document.querySelectorAll('input[data-tide]')) {
    box.checked = tide[box.dataset.tide];
  }
  const wake = $('[data-tide=wake]');
  wake.disabled = tide.wokeToday;
  wake.textContent = tide.wokeToday ? '今天已醒' : '睡醒';

  let tideStatus;
  if (!tide.enabled) {
    tideStatus = '已暂停，不再随私聊或时间变化。';
  } else {
    const prefix = tide.waking ? '刚睡醒。' : '';
    const suffix = status.talking && status.remaining !== 0
      ? '只影响本次私聊语气，群聊不参与。'
      : '只听时记录互动，不会自动回复。';
    tideStatus = prefix + suffix;
  }
  $('#tide-status').textContent = tideStatus;

  list.hidden = !tide.details;
  if (!tide.details) return;
  for (const { at, note, delta } of tide.events) {
    const item = node('li', clock.format(new Date(at)) + ' · ' + note);
    item.append(node('b', (delta > 0 ? '+' : '') + delta, delta < 0 ? 'minus' : ''));
    list.append(item);
  }
  if (!list.children.length) list.append(node('li', '还没有互动记录'));
}

for (const control of document.querySelectorAll('[data-tide]')) {
  control.addEventListener(control.type === 'checkbox' ? 'change' : 'click', async () => {
    const option = control.dataset.tide;
    const input = $('#tide-value');
    if (option === 'value' && !input.reportValidity()) return;
    const value = option === 'value' ? input.valueAsNumber : control.checked;
    const panel = $('#tide');
    panel.inert = true;
    try {
      if (!(await request('tide', { option, value }))) {
        paintTide(status.tide);
      } else if (option === 'value') {
        input.value = '';
      }
    } finally {
      panel.inert = false;
    }
  });
}

$('#tide-value').onkeydown = (event) => {
  if (event.key === 'Enter') $('[data-tide=value]').click();
};

function adopt(data, action) {
  const singleMismatch = single && (
    bound.get('session') !== data.session ||
    bound.get('connection') !== data.connection ||
    !data.rooms.some((room) => room.key === single)
  );
  if (singleMismatch) throw Error('这个分窗的连接已结束。');

  const previous = connection;
  session = data.session;
  connection = data.connection;
  status = data;

  if (!single) paintTide(view === 'settings' ? status.tide : null);
  paintPrivateModel(!single && view === 'settings' ? data.dialogue : null);
  if (data.models) refreshModels(data.models);
  if (data.choices) choices(data.choices);
  if (data.pictures) {
    livePictures = data.pictures;
    pictureRevision++;
  }
  if (data.archives) {
    pictureRevision++;
    archives = data.archives;
    if (!archives.some((room) => room.key === savedKey)) {
      savedKey = null;
      savedDetail = null;
    }
  }
  if (data.savedRoom && data.savedRoom.key === savedKey) savedDetail = data.savedRoom;
  if (action === 'clear') {
    archives = [];
    savedKey = null;
    savedDetail = null;
    shown = '';
    feed.replaceChildren();
  }
  if (!connection && previous) {
    liveKey = null;
    revision = -1;
    livePictures = {};
    pictureRevision++;
    $('#windows').replaceChildren();
    resetReply();
    if (source === 'live') {
      shown = '';
      feed.replaceChildren();
      document.body.dataset.pane = 'list';
    }
  }
  if (connection && !status.rooms.some((room) => room.key === liveKey)) {
    liveKey = single ?? status.rooms[0]?.key ?? null;
    revision = -1;
  }
  if (action === 'connect' || action === 'connect-local') {
    source = 'live';
    view = 'messages';
  }

  $('#state').textContent = action === 'clear' ? '已清除留存' : states[data.state] ?? data.state;
  $('#state').dataset.state = data.state;

  const pause = $('#pause');
  const reconnect = $('#reconnect');
  pause.hidden = !connection;
  reconnect.hidden = !connection;
  if (connection) {
    pause.textContent = data.paused ? '继续回复' : '暂停回复';
    pause.setAttribute('aria-pressed', String(!!data.paused));
    reconnect.hidden = !data.retrying &&
      !['connecting', 'disconnected', 'offline', 'status-unverified'].includes(data.state);
  }

  layout();
  browse();
  if (source === 'live') draw(data.room);
}

function schedule() {
  if (!connection || document.hidden) return;
  const delay = view === 'messages' && source === 'live' && revision < 0 ? 80 : 1550;
  poll = setTimeout(() => void request('read'), delay);
}

async function request(action, extra = {}) {
  if (action !== 'locate' && (relocate || (!session && !(await request('locate'))))) {
    return false;
  }
  const ticket = ++serial;
  clearTimeout(poll);
  let scopeChanged = false;

  try {
    const payload = {
      action,
      session,
      connection,
      room: view === 'messages' && source === 'live' ? liveKey ?? undefined : undefined,
      revision,
      inspectRoom: $('#room-info').open && view === 'messages' && source === 'live' || undefined,
      singleRoom: single ?? undefined,
      ...extra,
    };
    const res = await fetch('qq', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => null);
    if (ticket !== serial) return false;
    if (!res.ok || !data || typeof data !== 'object' || Array.isArray(data)) {
      scopeChanged = res.status === 409;
      const statusFallback = res.status ? `没有读到（HTTP ${res.status}），请重试。` : '没有读到，请重试。';
      const fallback = res.ok ? '返回格式异常，请重试。' : statusFallback;
      throw Error(data?.error || fallback);
    }
    adopt(data, action);
    if (action === 'locate') relocate = false;
    $('#notice').hidden = true;
    lastFailure = undefined;
    schedule();
    return true;
  } catch (error) {
    return handleRequestFailure(action, extra, ticket, scopeChanged, error);
  }
}

function handleRequestFailure(action, extra, ticket, scopeChanged, error) {
  if (ticket !== serial) return false;

  if (scopeChanged) {
    relocate = true;
    status = { ...status, rooms: [], tide: undefined, dialogue: undefined };
    paintTide();
    paintPrivateModel();
    livePictures = {};
    archives = [];
    pictureRevision++;
    liveKey = null;
    savedKey = null;
    savedDetail = null;
    if (pictureDialog.open) pictureDialog.close();
    browse();
    $('#state').textContent = '会话已切换';
  } else if (!session || action === 'locate') {
    $('#state').textContent = '读取失败';
    delete $('#state').dataset.state;
  }

  $('#error').textContent = error.message;
  $('#notice').hidden = false;

  const retry = $('#retry');
  retry.textContent = relocate ? '更新会话' : '重新读取';
  retry.hidden = !!single || (!relocate && !['locate', 'read', 'discover', 'archives'].includes(action));
  if (retry.hidden) {
    lastFailure = undefined;
  } else if (relocate) {
    lastFailure = () => void request('locate');
  } else {
    lastFailure = () => void request(action, extra);
  }

  if (scopeChanged || action === 'read' || single) {
    $('#windows').replaceChildren();
    feed.replaceChildren();
    shown = '';
    revision = -1;
    if (single) $('#live').hidden = true;
  }
  return false;
}

async function find() {
  checked = true;
  $('#discover').disabled = true;
  $('#discover-note').textContent = '正在查看本机配置…';
  try {
    if (!(await request('discover'))) {
      $('#discover-note').textContent = '未能看清本机配置，请重试或手动填写。';
      checked = false;
    }
  } finally {
    $('#discover').disabled = false;
  }
}

function useSource(value) {
  source = value;
  shown = '';
  feed.replaceChildren();
  document.body.dataset.pane = 'list';
  if (value === 'saved') {
    savedKey = null;
    savedDetail = null;
  } else {
    revision = -1;
  }
  browse();
  void request(value === 'saved' ? 'archives' : 'read');
}

$('#show-messages').onclick = () => {
  show('messages');
  if (source === 'live' && connection) void request('read');
  if (source === 'saved' && savedKey && !savedDetail) void request('archives', { savedRoom: savedKey });
};

for (const id of ['show-settings', 'choose', 'empty-action']) {
  $('#' + id).onclick = () => show('settings');
}

$('#discover').onclick = () => void find();
$('#manual-mode').onclick = () => {
  useLocal(null);
  fields.accessToken.focus();
};
$('#source-live').onclick = () => useSource('live');
$('#source-saved').onclick = () => useSource('saved');
$('#search').oninput = browse;
for (const button of document.querySelectorAll('.filters button')) {
  button.onclick = () => {
    kindFilter = button.dataset.kind;
    browse();
  };
}
function paintRoomInfo(room) {
  const dialog = $('#room-info');
  if (!room) {
    dialog.close();
    return;
  }
  $('#info-title').textContent = roomName(room);
  const fields = $('#info-fields');
  const line = (title, value) => [node('dt', title), node('dd', value)];
  const live = source === 'live';
  const account = room.account ?? status.account;
  const mode = status.paused || !status.talking || status.remaining === 0 ? '仅监听' : modes[room.mode];
  const features = live && room.kind === 'private' && status.roomFeatures;
  let memory = '历史记录不代表当前授权';
  if (live && room.kind === 'group') memory = '不读取主人私聊记忆';
  if (live && room.kind === 'private') memory = !features ? '正在核对' : features.recall
    ? '允许按需查阅' : '未共享或已暂停';
  const enabled = features ? [
    features.thoughts && '念头', features.appointments && '日程', features.tide && '潮汐联动',
  ].filter(Boolean).join('、') : '';
  fields.replaceChildren(
    ...line('会话', roomLabel(room.kind, room.peer)),
    ...line('连接账号', live && status.accountName ? status.accountName + ' · ' + account : account),
    ...line('来源', live ? '当前连接 · ' + states[status.state] : '本机留存 · 不连接 QQ'),
    ...line('回复', live ? mode : '历史副本，不运行会话功能'),
    ...line('记忆', memory),
    ...(enabled ? line('已配置能力', enabled) : []),
    ...line('留存与调用', modeLabel()),
  );
  $('#info-settings').hidden = !live || !!single;
}
$('#room-details').onclick = () => {
  paintRoomInfo(current());
  $('#room-info').showModal();
  if (source === 'live') void request('read');
};
$('#info-close').onclick = () => $('#room-info').close();
$('#info-settings').onclick = () => {
  $('#room-info').close();
  show('settings');
};
$('#back').onclick = () => {
  document.body.dataset.pane = 'list';
  nav.querySelector('[aria-current=true]')?.focus();
};
$('#popup').onclick = () => {
  const room = current();
  if (!room || source !== 'live' || !connection) return;
  const id = 'win-' + room.key;
  let pane = document.getElementById(id);
  if (!pane) {
    pane = document.createElement('article');
    pane.id = id;
    const close = node('button', '关闭分窗');
    close.onclick = () => pane.remove();
    const frame = document.createElement('iframe');
    frame.title = roomLabel(room.kind, room.peer);
    frame.src = 'qq.html#' + new URLSearchParams({ room: room.key, connection, session });
    pane.append(close, frame);
    $('#windows').append(pane);
  }
  pane.scrollIntoView({ block: 'nearest' });
};
$('#retry').onclick = () => lastFailure?.();
$('#avatar-settings').onclick = () => {
  const room = current();
  if (!room) return;
  pictureTarget = source === 'saved' ? { savedRoom: room.key } : { liveRoom: room.key };
  paintAvatar($('#picture-preview'), room);
  $('#picture-title').textContent = roomLabel(room.kind, room.peer) + ' · 头像';
  $('#remove-picture').hidden = !room.picture;
  pictureError.textContent = '';
  pictureFile.value = '';
  $('#apply-picture').disabled = true;
  pictureDialog.showModal();
};
pictureFile.onchange = () => {
  $('#apply-picture').disabled = !pictureFile.files.length;
  pictureError.textContent = '';
};
$('#cancel-picture').onclick = () => pictureDialog.close();

async function pickPicture(file) {
  const allowedTypes = ['image/png', 'image/jpeg', 'image/webp'];
  if (!file || file.size > 8 * 1024 * 1024 || !allowedTypes.includes(file.type)) {
    throw Error('请选择不超过 8 MB 的 PNG、JPEG 或 WebP。');
  }
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 96;
    const ctx = canvas.getContext('2d', { alpha: false });
    const side = Math.min(bitmap.width, bitmap.height);
    ctx.fillStyle = '#eef4fd';
    ctx.fillRect(0, 0, 96, 96);
    ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 96, 96);
    const url = canvas.toDataURL('image/webp', 0.8);
    if (!url.startsWith(avatarPrefix) || url.length > 12023) {
      throw Error('这张图没能转换成头像，请换一张。');
    }
    return url.slice(avatarPrefix.length);
  } finally {
    bitmap.close();
  }
}

async function updatePicture(remove) {
  const target = pictureTarget;
  const save = $('#apply-picture');
  const reset = $('#remove-picture');
  const cancel = $('#cancel-picture');
  save.disabled = true;
  reset.disabled = true;
  cancel.disabled = true;
  pictureFile.disabled = true;

  try {
    const image = remove ? null : await pickPicture(pictureFile.files[0]);
    if (!pictureDialog.open || target !== pictureTarget) return;
    if (!(await request('set-picture', { ...target, image }))) {
      throw Error('没有保存头像。请确认会话还在，再试一次。');
    }
    pictureDialog.close();
  } catch (error) {
    pictureError.textContent = error.message;
  } finally {
    save.disabled = !pictureFile.files.length;
    reset.disabled = false;
    cancel.disabled = false;
    pictureFile.disabled = false;
  }
}

$('#apply-picture').onclick = () => void updatePicture(false);
$('#remove-picture').onclick = () => void updatePicture(true);
pictureDialog.addEventListener('cancel', (event) => {
  if (pictureFile.disabled) event.preventDefault();
});
pictureDialog.addEventListener('close', () => {
  pictureFile.value = '';
  pictureTarget = null;
});

function replyButtonLabel(replying) {
  if (localChoice) return replying ? '保存并启用本机 QQ' : '保存并只听';
  return replying ? '连接并启用自动回复' : '开始监听';
}

fields.reply.onchange = () => {
  const replying = fields.reply.checked;
  $('#reply-setup').hidden = !replying;
  $('#reply-setup').disabled = !replying;
  form.querySelector('button.primary').textContent = replyButtonLabel(replying);
};
fields.reply.onchange();

function groupRules(input, mode) {
  return input.value
    .split(/[\s,，、]+/)
    .filter(Boolean)
    .map((id) => ({ id, mode }));
}

form.onsubmit = async (event) => {
  event.preventDefault();
  const submit = form.querySelector('button.primary');
  submit.disabled = true;
  try {
    const config = Object.fromEntries(new FormData(form));
    config.mode = fields.reply.checked ? 'reply' : 'observe';
    if (fields.reply.checked) {
      config.modelVersion = fields.model.selectedOptions[0]?.dataset.version;
      const transfer = fields.transfer.value;
      config.transfer = transfer === 'conversation' ? 'conversation' : transfer === 'model';
    }
    config.groups = [...groupRules(fields.listen, 'listen'), ...groupRules(fields.mention, 'mention')];
    for (const field of ['fixed', 'recall', 'keepHistory']) config[field] = fields[field].checked;

    const calls = fields.calls.value.trim();
    if (calls === '') delete config.calls;
    else config.calls = Number(calls);
    fields.accessToken.value = '';

    if (localChoice) {
      const owner = fields.owner.value.trim();
      if (config.mode === 'reply' && (!owner || !config.modelVersion)) {
        $('#scope-needed').hidden = false;
        (owner ? fields.model : fields.owner).focus();
        return;
      }
      if (!owner && !config.groups.length) {
        $('#scope-needed').hidden = false;
        fields.owner.focus();
        return;
      }
      $('#scope-needed').hidden = true;
      await request('connect-local', { ...config, choice: localChoice.id, owner, resilient: true });
      return;
    }

    await request('connect', config);
  } finally {
    submit.disabled = false;
  }
};

stop.onclick = async () => {
  stop.disabled = true;
  try {
    await request('stop');
  } finally {
    stop.disabled = false;
  }
};

$('#pause').onclick = async () => {
  const button = $('#pause');
  button.disabled = true;
  try {
    await request(status.paused ? 'resume' : 'pause');
  } finally {
    button.disabled = false;
  }
};

$('#reconnect').onclick = async () => {
  const button = $('#reconnect');
  button.disabled = true;
  try {
    await request('reconnect');
  } finally {
    button.disabled = false;
  }
};

$('#clear').onclick = () => dialog.showModal();
$('#cancel-clear').onclick = () => dialog.close();
$('#apply-clear').onclick = async () => {
  dialog.close();
  await request('clear', { confirmed: true });
};

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && connection) void request('read');
});

browse();
void request('locate');
