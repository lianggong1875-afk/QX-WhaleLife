/** 网关验收调试前端脚本，负责对话、任务回传、笔记审核、生活世界与本机停服交互。 */
'use strict';

const pick = (selector) => document.querySelector(selector);

const make = (tag, value, css) => {
  const node = document.createElement(tag);
  if (value != null) node.textContent = String(value);
  if (css) node.className = css;
  return node;
};

const empty = (message) => make('p', message, 'empty');
const newId = (prefix) => prefix + '-' + crypto.randomUUID();
const messageOf = (err) => (err instanceof Error ? err.message : String(err));

let token = '';

async function api(url, payload) {
  const opts = {
    cache: 'no-store',
    credentials: 'same-origin',
    headers: token ? { 'X-QX-Token': token } : {},
  };
  if (payload !== undefined) {
    if (!token) await init();
    if (!token) throw new Error('网关没有提供会话令牌');
    Object.assign(opts, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-QX-Token': token },
      body: JSON.stringify(payload),
    });
  }
  const response = await fetch(url, opts);
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error('HTTP ' + response.status + (data ? ' · ' + JSON.stringify(data) : ''));
  }
  if (!data || typeof data !== 'object') throw new Error('网关未返回有效 JSON');
  return data;
}

async function init() {
  try {
    const data = await api('/api/status');
    token = typeof data.token === 'string' ? data.token : '';
    const label = typeof data.identity?.name === 'string' ? data.identity.name : '千星';
    const mode = data.mode === 'offline' ? '离线模型替身' : '已配置自选模型';
    const qq = data.qq?.state || 'disabled';
    pick('#identity').textContent = label + ' · ' + (data.version || '验收版') + ' · ' + mode + ' · QQ: ' + qq;
  } catch (err) {
    pick('#identity').textContent = '连接失败 · ' + messageOf(err);
    throw err;
  }
}

function raw(data) {
  const details = make('details');
  details.append(make('summary', '查看原始结果'), make('pre', JSON.stringify(data, null, 2)));
  return details;
}

const chat = pick('#chat');
const transcript = pick('#transcript');
chat.elements.kind.addEventListener('change', () => {
  pick('#addressed-wrap').hidden = chat.elements.kind.value !== 'group';
});

let clearGeneration = 0;
pick('#clear-chat').addEventListener('click', () => {
  clearGeneration += 1;
  transcript.replaceChildren(empty('尚未发送消息'));
});

chat.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = chat.querySelector('button');
  button.disabled = true;
  const fields = new FormData(chat);
  const kind = fields.get('kind');
  const messageId = fields.get('messageId').trim() || newId('msg');
  const packet = {
    kind,
    room: fields.get('room').trim(),
    sender: fields.get('sender').trim(),
    messageId,
    text: fields.get('text'),
    addressed: kind === 'private' || fields.get('addressed') === 'on',
  };
  const generation = clearGeneration;
  const row = make('article', null, 'row');
  row.append(
    make('small', packet.kind + ' / ' + packet.room + ' / ' + packet.sender + ' / ' + packet.messageId),
    make('p', packet.text),
  );
  try {
    const response = await api('/api/chat', packet);
    row.append(make('small', response.status ?? '未返回 status'));
    if (typeof response.text === 'string') row.append(make('p', response.text));
    row.append(raw(response));
  } catch (err) {
    row.append(make('p', messageOf(err)));
  } finally {
    if (generation === clearGeneration) {
      transcript.querySelector('.empty')?.remove();
      transcript.prepend(row);
    }
    button.disabled = false;
  }
});

const jobs = pick('#jobs');
const feedback = pick('#job-feedback');
const list = pick('#job-list');
let loadGeneration = 0;

async function loadJobs() {
  const generation = ++loadGeneration;
  const data = await api('/api/jobs');
  if (generation !== loadGeneration) return;
  if (!Array.isArray(data.jobs)) throw new Error('网关未返回有效任务列表');
  list.replaceChildren(...(data.jobs.length ? data.jobs.map(jobNode) : [empty('尚无测试任务')]));
}

function jobNode(job) {
  const row = make('article', null, 'row');
  row.append(make('small', (job.id ?? '未返回 id') + ' / ' + (job.status ?? job.state ?? '未返回 status')));
  if (typeof job.text === 'string') row.append(make('p', job.text));
  if (typeof job.result === 'string') row.append(make('p', job.result));
  row.append(raw(job));
  if (typeof job.id !== 'string') return row;
  const actions = make('form', null, 'actions');
  const cancel = make('button', '取消任务', 'secondary');
  cancel.type = 'button';
  const roomLabel = make('label', '回传房间');
  const room = make('input');
  room.name = 'room';
  room.required = true;
  room.value = typeof job.room === 'string' ? job.room : chat.elements.room.value;
  roomLabel.append(room);
  const send = make('button', '回传结果');
  actions.append(cancel, roomLabel, send);

  async function update(action, payload) {
    cancel.disabled = true;
    send.disabled = true;
    try {
      await change('/api/jobs/' + action, payload);
    } finally {
      cancel.disabled = false;
      send.disabled = false;
    }
  }

  cancel.addEventListener('click', () => update('cancel', { id: job.id }));
  actions.addEventListener('submit', (event) => {
    event.preventDefault();
    update('return', { id: job.id, room: room.value.trim() });
  });
  row.append(actions);
  return row;
}

async function change(url, payload) {
  feedback.textContent = '正在提交…';
  let response;
  try {
    response = await api(url, payload);
    const job = response.job;
    feedback.textContent = job
      ? String(job.id ?? payload.id) + ' · ' + String(job.status ?? job.state ?? '未返回 status')
      : '网关未返回 job';
  } catch (err) {
    feedback.textContent = messageOf(err);
    return;
  }
  try {
    await loadJobs();
  } catch (err) {
    feedback.textContent += '；列表刷新失败：' + messageOf(err);
  }
}

jobs.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = jobs.querySelector('button');
  submit.disabled = true;
  const data = new FormData(jobs);
  try {
    await change('/api/jobs', { id: data.get('id').trim() || newId('job'), text: data.get('text') });
  } finally {
    submit.disabled = false;
  }
});

pick('#refresh').addEventListener('click', () => loadJobs().catch((err) => {
  feedback.textContent = messageOf(err);
}));

const returns = pick('#returns');
pick('#refresh-returns').addEventListener('click', async () => {
  try {
    if (chat.elements.kind.value !== 'private') throw Error('群聊不提供工程回传收件箱');
    const data = await api('/api/returns?kind=private&room=' + encodeURIComponent(chat.elements.room.value.trim()));
    const nodes = data.returns.length
      ? data.returns.map((r) => make('p', r.id + '：' + r.result))
      : [empty('此房间暂无回传')];
    returns.replaceChildren(...nodes);
  } catch (err) {
    returns.replaceChildren(empty(messageOf(err)));
  }
});

for (const control of [chat.elements.kind, chat.elements.room]) {
  control.addEventListener('input', () => returns.replaceChildren(empty('目标变更，请重新读取')));
}

init().then(loadJobs).catch((err) => {
  list.replaceChildren(empty(messageOf(err)));
});

const noteForm = pick('#note-form');
const noteList = pick('#note-list');
const noteFeedback = pick('#note-feedback');
const currentScope = () => ({ kind: chat.elements.kind.value, room: chat.elements.room.value.trim() });
let scopeSequence = 0;

function noteActionsFor(state) {
  if (state === 'candidate') return ['approve', 'reject'];
  if (state === 'approved') return ['forget'];
  return [];
}

async function loadNotes() {
  const gen = ++scopeSequence;
  const sc = currentScope();
  const r = await api('/api/notes?' + new URLSearchParams(sc));
  if (gen !== scopeSequence) return;
  const names = { approve: '批准', reject: '拒绝', forget: '停止注入' };
  const nodes = r.notes.length
    ? r.notes.map((n) => {
      const row = make('article', null, 'row');
      row.append(make('small', n.state + ' · ' + n.origin), make('p', n.text));
      for (const action of noteActionsFor(n.state)) {
        const b = make('button', names[action], 'secondary');
        b.type = 'button';
        b.addEventListener('click', async () => {
          b.disabled = true;
          try {
            if (gen !== scopeSequence) return;
            await api('/api/notes/review', { ...sc, id: n.id, rev: n.rev, action });
            await loadNotes();
          } catch (error) {
            noteFeedback.textContent = messageOf(error);
          } finally {
            b.disabled = false;
          }
        });
        row.append(b);
      }
      return row;
    })
    : [empty('本房间暂无记录')];
  noteList.replaceChildren(...nodes);
}

pick('#refresh-notes').addEventListener('click', () => loadNotes().catch((e) => {
  noteFeedback.textContent = messageOf(e);
}));

for (const control of [chat.elements.kind, chat.elements.room]) {
  control.addEventListener('input', () => {
    scopeSequence++;
    noteList.replaceChildren(empty('目标变更，请重新读取'));
  });
}

noteForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = new FormData(noteForm);
  const button = noteForm.querySelector('button');
  button.disabled = true;
  try {
    await api('/api/notes', {
      ...currentScope(),
      id: newId('note'),
      origin: data.get('origin'),
      text: data.get('text'),
    });
    noteForm.reset();
    await loadNotes();
  } catch (error) {
    noteFeedback.textContent = messageOf(error);
  } finally {
    button.disabled = false;
  }
});

const wp = pick('#world-plan');
const ws = pick('#world-status');
const wl = pick('#world-list');
const wf = pick('#world-feedback');
let worldView = null;
let worldSequence = 0;

function clearWorld() {
  worldSequence++;
  worldView = null;
  ws.elements.status.value = '';
  wl.replaceChildren(empty('请选择私聊房间，再读取日程'));
}

for (const control of [chat.elements.kind, chat.elements.room]) {
  control.addEventListener('input', clearWorld);
}

function displayWorld(data, sc, generation) {
  if (generation !== worldSequence) return;
  worldView = { data, sc };
  ws.elements.status.value = data.status || '';
  const nodes = data.rows.length
    ? data.rows.map((entry) => {
      const row = make('article', null, 'row');
      const edit = make('form', null, 'actions');
      const time = make('input');
      time.type = 'time';
      time.value = entry.time;
      time.required = true;
      time.setAttribute('aria-label', '本地时间');
      const text = make('input');
      text.value = entry.label;
      text.required = true;
      text.maxLength = 120;
      text.setAttribute('aria-label', '每日事项');
      const save = make('button', '改动');
      const remove = make('button', '删除', 'secondary');
      remove.type = 'button';
      edit.append(time, text, save, remove);
      row.append(edit);
      edit.addEventListener('submit', (e) => {
        e.preventDefault();
        void changeWorld({ action: 'edit', id: entry.id, time: time.value, label: text.value });
      });
      remove.addEventListener('click', () => void changeWorld({ action: 'delete', id: entry.id }));
      return row;
    })
    : [empty('暂无每日事项')];
  wl.replaceChildren(...nodes);
  wf.textContent = '当前：私聊 / ' + sc.room + ' · 版本 ' + data.revision;
}

async function loadWorld() {
  const sc = currentScope();
  const generation = ++worldSequence;
  worldView = null;
  try {
    if (sc.kind !== 'private') throw Error('群聊不能读取生活世界');
    const r = await api('/api/world?' + new URLSearchParams(sc));
    displayWorld(r.world, sc, generation);
  } catch (e) {
    if (generation === worldSequence) wf.textContent = messageOf(e);
  }
}

async function changeWorld(action) {
  try {
    const sc = currentScope();
    if (!worldView || worldView.sc.room !== sc.room || sc.kind !== 'private') {
      throw Error('请先读取当前私聊房间');
    }
    const generation = ++worldSequence;
    const revision = worldView.data.revision;
    worldView = null;
    const r = await api('/api/world', { ...sc, revision, ...action });
    displayWorld(r.world, sc, generation);
  } catch (e) {
    wf.textContent = messageOf(e) + '（可刷新后再试）';
  }
}

pick('#world-load').addEventListener('click', () => void loadWorld());

wp.addEventListener('submit', (e) => {
  e.preventDefault();
  const fd = new FormData(wp);
  void changeWorld({ action: 'add', time: fd.get('time'), label: fd.get('label') });
});

ws.addEventListener('submit', (e) => {
  e.preventDefault();
  const status = new FormData(ws).get('status');
  void changeWorld({ action: 'status', status: status || null });
});

pick('#qx-stop').addEventListener('click', async () => {
  if (!window.confirm('停止当前本机千星服务？QQ、DSH 和其他应用不受影响。')) return;
  const stopFeedback = pick('#qx-stop-feedback');
  const button = pick('#qx-stop');
  button.disabled = true;
  try {
    await api('/api/admin/stop', { confirm: true });
    stopFeedback.textContent = '本机服务正在停止，可以在退出后更新。';
  } catch (e) {
    stopFeedback.textContent = messageOf(e);
    button.disabled = false;
  }
});
