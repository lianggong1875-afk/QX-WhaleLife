/** 生活页及其工作台共用的同源 JSON 请求与 DOM 显示函数。 */

export const $ = (id) => document.getElementById(id);

export function label(tag, text, style) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (style) node.className = style;
  return node;
}

export function control(text, run) {
  const node = label('button', text, 'text-button');
  node.type = 'button';
  node.onclick = run;
  return node;
}

export function empty(el, msg) {
  el.replaceChildren(label('li', msg, 'empty'));
}

export async function hasHome() {
  const response = await fetch('/api/status', { cache: 'no-store' });
  if (!response.ok) throw Error('暂时无法读取插件状态。');
  const { plugins } = await response.json();
  return plugins.some(plugin => plugin.id === 'home' && plugin.status === 'active');
}

export async function api(route, data, signal) {
  const response = await fetch('./' + route, {
    method: 'POST',
    signal,
    redirect: 'error',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const payload = await response.json().catch(() => null);
  signal?.throwIfAborted();
  if (!response.ok || !payload) {
    const noPrivateEnv = route === 'private' && response.status === 404;
    const msg = noPrivateEnv
      ? '当前窗口没有开启正式私人环境。试迁目录不会自动转为正式数据。'
      : payload?.error ?? '连接断开。请刷新，或检查千星是否仍在运行。';
    throw Object.assign(Error(msg), { status: response.status });
  }
  return payload;
}
