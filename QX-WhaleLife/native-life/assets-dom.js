/** 生活资产页面共用的 DOM、显示格式和操作提示。 */
export const $ = id => document.getElementById(id);

export function node(tag, text) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = String(text);
  return el;
}

export function run(fn) {
  void Promise.resolve().then(fn).catch(e => status(e?.message ?? '没有完成操作。'));
}

export function button(label, fn) {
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

export function nice(value) {
  const d = new Date(value);
  if (value == null || !Number.isFinite(d.getTime())) return '原始时间未知';
  return fmt.format(d) + ' 北京时间';
}

export function bytes(n) {
  if (!Number.isFinite(n)) return '未知';
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

let noticeTimer;

export function status(text, brief = false) {
  clearTimeout(noticeTimer);
  $('status').textContent = text;
  if (brief) noticeTimer = setTimeout(() => status(''), 3500);
}

export function replaceList(target, items, empty, render = item => node('li', item)) {
  target.replaceChildren(...(items.length ? items.map(render) : [node('li', empty)]));
}
