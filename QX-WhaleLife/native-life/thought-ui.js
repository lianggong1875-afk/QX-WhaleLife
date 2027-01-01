/** 随手念头前端视图，负责展示状态、流转操作与主动联系开关；不转化为日程提醒，状态读写经由父级 API。 */
// A note can wait or be let go; it never becomes a reminder from this view.
export function thoughtPane(root) {
  const $ = id => root.querySelector('#'+id);
  const when = v => new Intl.DateTimeFormat('zh-CN', {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).format(v);
  const why = {off: '只留到下次聊天', waiting: '暂时没有新进展', limit: '今天的条数或本次模型额度已用完',
    quiet: '安静时段，留到醒来再想', warmup: '刚刚启动，稍等一会儿', cooldown: '刚聊过，先不打扰',
    unanswered: '上次说过了，等你回来', paused: '已暂停', resting: '正在休息或生活已暂停', busy: '你们正在聊天',
    thinking: '千星在想这件事', silent: '这次想先不说', decided: '千星重新整理了念头', sent: 'QQ 已收到发送回执',
    saved: '已写进选定的桌面对话', changed: '有人说话或会话有变化，先不发', failed: '本次没有完成，未发送', unknown: '没有确认送达，不重复发送'};
  const progress = {new: '新留言', edit: '改过了', later: '稍后再想', covered: '已聊', drop: '已放下', keep: '留到下次',
    confirmed: '已有进展', merge: '合在了一起', sent: '已送达 QQ', saved: '已存入对话', expired: '已到期',
    withdrawn: '来源已撤回', merged: '已合并', unknown: '送达待确认', dropped: '已放下'};
  const element = (tag, content, style) => {
    const el = document.createElement(tag); el.textContent = content; if (style)el.className = style; return el;
  };
  let current = null, seq = 0, writing = false;
  function card(item) {
    const li = document.createElement('li');
    const line = element('div', '', 'thought-line');
    const origin = {web: '桌面私聊', qq: 'QQ 私聊', world: '生活回顾', owner: '留言'}[item.origin];
    line.append(element('span', (item.author === 'owner' ? '千夏' : '千星')+' · '+origin, 'thought-by'),
      element('time', when(item.updated)));
    li.append(line, element('p', item.text ?? (item.visibility === 'self' ? '千星留给自己。' : '原来的消息撤回了。'), 'thought-body'));
    const state = item.status === 'open' ? item.progress : item.status;
    const extra = item.afterAt>Date.now() && item.status === 'open' ? ' · '+when(item.afterAt)+' 后再想' : '';
    const meta = [item.visibility === 'share' ? '可以主动聊' : item.visibility === 'next' ? '下次见面' : '私藏', item.when && '等到「'+item.when+'」',
      (extra ? extra.slice(3) : progress[state] ?? '留着')].filter(Boolean);
    li.append(element('small', meta.join(' · '), 'thought-meta'));
    if (item.status === 'open' && item.visibility !== 'self') {
      const bar = element('div', '', 'thought-choices');
      for (const [action, label] of [['later', '一小时后再想'], ['covered', '已聊'], ['drop', '放下']]) {
        const btn = element('button', label);
        btn.type = 'button';
        btn.onclick = () => update({action: 'change', change: {id: item.id, rev: item.rev, action, ...(action === 'later' ? {minutes: 60} : {})}});
        bar.append(btn);
      }
      li.append(bar);
    }
    return li;
  }
  const channel = $('thought-channel'), status = $('thought-alert'), form = $('thought-config');
  function render(value) {
    current = value;
    channel.value = value.channel;
    channel.options[1].disabled = !value.qq;
    const {items, contact} = value;
    $('thought-list').replaceChildren(...items.map(card));
    $('thought-empty').hidden = items.length>0;
    $('thought-why').textContent = why[contact.reason] ?? '还没到合适的时候';
    $('thought-policy').textContent = value.channel === 'web' ? '桌面私聊' : '绑定的 QQ 私聊';
    $('thought-pause').textContent = contact.pausedUntil>Date.now() ? '继续联系' : '暂停六小时';
    $('thought-pause').hidden = !contact.settings.enabled;
    for (const [key, value] of Object.entries(contact.settings)) {
      const input = form.elements.namedItem(key);
      if (input.type === 'checkbox')input.checked = value; else input.value = value;
    }
    status.textContent = '';
  }
  async function update(action = {action: 'read'}) {
    if (writing)return;
    const id = ++seq;
    writing = action.action !== 'read';
    const route = writing ? {scope: current.scope, session: current.session, channel: current.channel} : {channel: channel.value};
    if (!writing) {current = null; $('thought-list').replaceChildren(); $('thought-empty').hidden = true;}
    $('thought-content').inert = true; channel.disabled = writing;
    status.textContent = writing ? '正在保存…' : '正在翻开…';
    try {
      const response = await fetch('thoughts', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({...route, ...action})});
      const body = await response.json();
      if (id !== seq)return;
      if (!response.ok)throw Error(body.error);
      render(body);
      if (action.action === 'contact')status.textContent = '设置已保存。';
      if (action.change?.action === 'add') {$('thought-compose').reset(); status.textContent = '留言已留下。';}
    } catch (error) {
      if (id === seq)status.textContent = error.message || '请刷新后再试。';
    } finally {
      if (id === seq) {writing = false; channel.disabled = false; $('thought-content').inert = !current;}
    }
  }
  channel.onchange = () => {$('thought-compose').reset(); update();};
  $('thought-reload').onclick = () => update();
  $('thought-compose').onsubmit = e => {
    e.preventDefault();
    const text = $('thought-line').value.trim();
    if (text && current)update({action: 'change', change: {action: 'add', text, visibility: $('thought-sharing').checked ? 'share' : 'next'}});
  };
  form.onsubmit = e => {
    e.preventDefault(); if (!current)return;
    const settings = {};
    for (const key of Object.keys(current.contact.settings)) {
      const input = form.elements.namedItem(key);
      settings[key] = input.type === 'checkbox' ? input.checked : input.valueAsNumber;
    }
    update({action: 'contact', settings, rev: current.contact.rev});
  };
  $('thought-pause').onclick = () => current && update({action: 'contact', rev: current.contact.rev,
    pauseMinutes: current.contact.pausedUntil>Date.now() ? 0 : 360});
  function tab(contact) {
    $('thought-compose').hidden = $('thought-log').hidden = contact;
    $('thought-config').hidden = !contact;
    $('thought-inbox').setAttribute('aria-pressed', String(!contact));
    $('thought-preferences').setAttribute('aria-pressed', String(contact));
  }
  $('thought-inbox').onclick = () => tab(false);
  $('thought-preferences').onclick = () => tab(true);
  return {open(showPolicy = false) {tab(showPolicy); update();}, refresh: () => update(), close() {
    seq++; current = null; writing = false; $('thought-list').replaceChildren(); $('thought-compose').reset();
    $('thought-content').inert = true;
  }};
}
