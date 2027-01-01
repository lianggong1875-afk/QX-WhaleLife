/** 在现有生活资产页浏览与编辑千星的个人文件；和聊天工具使用同一存储与授权。 */
import { $, node, button, run, nice, bytes, status } from './assets-dom.js';

export function mountPersonalFiles(request) {
  let dir = '', space = 'home', mode = 'read-only', page = null, saved = '', command = '', version = 0;
  const text = $('files-text'), list = $('files-list'), query = $('files-query');
  const relativeName = name => [dir, name].filter(Boolean).join('/');
  const writable = () => mode !== 'read-only';
  const dirty = () => page?.contentKind !== 'metadata' && !text.readOnly && text.value !== saved;
  const discard = () => !dirty() || window.confirm('离开会放弃尚未保存的修改，继续吗？');
  const call = op => request({ ...op, space });

  function closeDocument() {
    $('files-reader').hidden = true;
    $('files-command').hidden = true;
    $('files-empty').hidden = false;
    page = null;
    command = '';
    text.value = saved = '';
  }

  function breadcrumbs() {
    const root = space === 'home' ? '我的家' : '外部目录';
    const path = $('files-breadcrumb');
    path.replaceChildren(button(root, () => browse('')));
    let current = '';
    for (const name of dir.split('/').filter(Boolean)) {
      const target = current ? current + '/' + name : name;
      path.append(node('span', '›'), button(name, () => browse(target)));
      current = target;
    }
  }

  async function entries(offset = 0) {
    const ticket = ++version, key = query.value.trim();
    const result = await call(key ? { action: 'search', path: dir, query: key } : { action: 'list', path: dir, offset });
    if (ticket !== version) return;
    mode = result.permission;
    $('files-external').hidden = mode !== 'full';
    $('files-new').disabled = $('files-folder').disabled = !writable();
    if (!offset) list.replaceChildren();
    for (const entry of result.entries) {
      const label = (entry.kind === 'directory' ? '▸ ' : '') + (key ? entry.path : entry.name);
      const action = entry.kind === 'directory' ? () => browse(entry.path) : () => read(entry.path);
      const control = button(label, action);
      control.disabled = !['directory', 'file'].includes(entry.kind);
      const row = node('li');
      row.append(control);
      list.append(row);
    }
    const next = result.nextOffset;
    $('files-more').hidden = next == null;
    $('files-more').onclick = () => run(() => entries(next));
    let summary = '目录里还没有文件。';
    if (result.partial) summary = '这是部分搜索结果，可进入子目录缩小范围。';
    else if (result.skipped) summary = '未在非文本文件中搜索正文。';
    else if (list.children.length) summary = '';
    else if (key) summary = '这个范围未找到匹配项。';
    $('files-summary').textContent = summary;
  }

  async function browse(path) {
    if (!discard()) return;
    dir = path;
    query.value = '';
    closeDocument();
    breadcrumbs();
    await entries();
  }

  async function read(path, next) {
    if (next === undefined && !discard()) return;
    const ticket = ++version;
    const fresh = await call({ action: 'read', path, offset: next ?? 0 });
    if (ticket !== version) return;
    if (next !== undefined && fresh.revision !== page?.revision) {
      throw Error('阅读期间文件有更新，请重新打开，不会把两个版本拼在一起。');
    }
    mode = fresh.permission;
    page = fresh;
    $('files-command').hidden = $('files-empty').hidden = true;
    $('files-reader').hidden = false;
    $('files-title').textContent = page.name;
    $('files-meta').textContent = [page.source, bytes(page.bytes), nice(page.modifiedAt),
      page.contentKind === 'metadata' ? page.reason : page.nextOffset == null ? '完整原文' : '部分原文'].join(' · ');
    saved = (next === undefined ? '' : saved) + (page.text ?? '');
    text.value = saved;
    text.readOnly = !writable() || page.nextOffset != null || page.contentKind === 'metadata';
    $('files-next').hidden = page.nextOffset == null;
    $('files-save').disabled = true;
    $('files-move').disabled = !writable();
  }

  function showCommand(kind) {
    if (!discard()) return;
    const prior = page?.path;
    closeDocument();
    command = kind;
    const names = { move: '新的相对路径（从根目录起）', mkdir: '新目录名', write: '新笔记名' };
    $('files-command-title').textContent = names[kind];
    $('files-name').value = kind === 'move' ? prior : kind === 'write' ? '新笔记.md' : '';
    $('files-command').dataset.from = prior ?? '';
    $('files-empty').hidden = true;
    $('files-command').hidden = false;
    $('files-name').focus();
    $('files-name').select();
  }

  $('files-command').onsubmit = event => {
    event.preventDefault();
    run(async () => {
      const name = $('files-name').value.trim();
      const action = command;
      const location = relativeName(name);
      const result = await call(action === 'move' ? { action, path: $('files-command').dataset.from, to: name }
        : { action, path: location, ...(action === 'write' && { text: '' }) });
      await browse(action === 'mkdir' ? result.path : result.path.split('/').slice(0, -1).join('/'));
      if (result.kind === 'file') await read(result.path);
    });
  };
  $('files-dismiss').onclick = closeDocument;
  $('files-new').onclick = () => showCommand('write');
  $('files-folder').onclick = () => showCommand('mkdir');
  $('files-move').onclick = () => showCommand('move');
  $('files-next').onclick = () => run(() => read(page.path, page.nextOffset));
  text.oninput = () => { $('files-save').disabled = !dirty(); };
  $('files-save').onclick = () => run(async () => {
    const result = await call({ action: 'write', path: page.path, text: text.value, revision: page.revision });
    saved = text.value;
    await read(result.path);
    status('已保存。', true);
  });
  $('files-search').onsubmit = event => { event.preventDefault(); run(() => entries()); };
  $('files-space').onchange = () => run(async () => {
    if (!discard()) { $('files-space').value = space; return; }
    space = $('files-space').value;
    closeDocument();
    list.replaceChildren();
    await browse('');
  });
  return {
    open() { breadcrumbs(); return entries(); },
    close() {
      if (!discard()) return false;
      version++;
      closeDocument();
      list.replaceChildren();
      return true;
    },
  };
}
