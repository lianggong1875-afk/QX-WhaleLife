/** 私人记录面板负责分类、编辑草稿、正文预览和原档引用；存取沿用生活资产的会话接口。 */

const shelfText = {
  thought: ['记一个念头', '想法可以先留着，三十天没碰会淡出，不会自动变成任务。'],
  wish: ['记一项愿望', '采纳只是记录一项决定，不会创建开发任务或发消息。'],
  letter: ['写一封私人草稿', '只保存你明确写下的作品。继续编辑归档信件后，会回到草稿。'],
  diary: ['写一篇私人日记', '只有本机的私人日记，不会自动提供给聊天或模型日记。'],
};
const bookLabels = {
  open: '留着', deferred: '暂缓', abandoned: '已放弃', completed: '已完成', faded: '已淡出',
  discussing: '讨论中', adopted: '已采纳', draft: '草稿', archived: '已归档',
  reference: '只读引用', unavailable: '原档暂不可读', saved: '已保存',
};

function bookStamps(item, nice) {
  const created = nice(item.createdAt);
  const updated = nice(item.updatedAt);
  const stamps = [
    item.source ?? '本机',
    item.readOnly ? '关联于 ' + nice(item.linkedAt ?? item.createdAt) : '创建于 ' + created,
  ];
  if (updated !== created) stamps.push('更新于 ' + updated);
  return stamps.join(' · ');
}

function appendBookBody(article, body, node) {
  if (body.length > 600) {
    const details = node('details');
    details.append(node('summary', '展开正文'), node('pre', body));
    article.append(details);
  } else if (body) {
    article.append(node('pre', body));
  }
}

function appendBookDiscussion(article, discussion, node, nice) {
  if (!discussion?.length) return;
  const notes = node('ol');
  for (const reply of discussion) {
    const li = node('li');
    li.append(node('small', nice(reply.at)), node('pre', reply.note));
    notes.append(li);
  }
  article.append(node('strong', '讨论记录'), notes);
}

function bookArticle(item, { node, nice, button, edit, change }) {
  const article = node('article');
  const header = node('div');
  const badge = node('small', bookLabels[item.status] ?? '私人记录');
  header.className = 'section-line';
  badge.className = 'badge';
  header.append(node('h3', item.title), badge);
  article.append(header, node('small', bookStamps(item, nice)));
  if (item.issue) article.append(node('p', item.issue.message));
  if (item.readOnly) {
    article.append(node('p', '这里只关联原档，不能修改。取消引用不影响原文件。'));
  }
  const body = item.body ?? '';
  appendBookBody(article, body, node);
  appendBookDiscussion(article, item.discussion, node, nice);

  const actions = node('div');
  actions.className = 'actions';
  article.append(actions);
  const allow = (action, text, prompt) => actions.append(button(text, () => change(item, action, prompt)));
  const editable = !item.readOnly;
  if (editable) actions.append(button('继续编辑', () => edit(item)));
  if (editable && item.kind === 'thought') {
    if (['deferred', 'faded', 'abandoned', 'completed'].includes(item.status)) allow('recall', '重新想起');
    if (item.status === 'open') allow('defer', '先搁置');
    if (['open', 'deferred', 'faded'].includes(item.status)) {
      allow('complete', '已完成');
      allow('abandon', '放弃');
    }
  }
  if (editable && item.kind === 'wish') {
    const deferred = item.status === 'deferred';
    allow(deferred ? 'recall' : 'defer', deferred ? '恢复讨论' : '暂缓');
    allow('discuss', '记一条讨论');
    if (item.status !== 'adopted') allow('adopt', '采纳（不创建任务）');
  }
  if (item.kind === 'letter' && item.status !== 'unavailable') {
    if (editable && item.status === 'draft') allow('archive', '归档');
    if (editable && item.status === 'archived') allow('recall', '还原为草稿');
    allow('share', '本机分享预览', '打开一份本机预览，不会发送给任何人。');
    if (editable) allow('diary', '转为私人日记', '移到私人日记？会从信匣移出，不会自动发送。');
  }
  const deleteLabel = editable ? '删除私人记录' : '取消档案引用';
  const deletePrompt = editable ? '删除这份本机记录？' : '取消这个引用，原档不受影响。';
  allow('delete', deleteLabel, deletePrompt);
  return article;
}

export function mountNotebook({ $, node, button, run, op, status, nice, bytes, sessionReady }) {
  const panel = document.querySelector('[data-panel=notebook]');
  const rows = $('book-items');
  const form = $('book-form');
  const more = $('book-more');
  const archive = $('book-archive');
  const picker = $('inherit-id');
  const inherit = $('inherit-submit');
  const dialog = $('book-dialog');
  const categories = panel.querySelectorAll('[data-book]');
  const panes = panel.querySelectorAll('[data-book-pane]');
  let kind = 'thought';
  let editing = null;
  let next = null;
  let visit = 0;
  let bookReads = 0;
  let sourceReads = 0;
  const card = { node, nice, button, edit: editRecord, change: changeRecord };

  function setPane(pane) {
    sourceReads++;
    const showArchive = pane === 'archive';
    form.hidden = showArchive;
    archive.hidden = !showArchive;
    for (const control of panes) {
      control.setAttribute('aria-pressed', String(control.dataset.bookPane === pane));
    }
    inherit.disabled = true;
    if (!showArchive) picker.replaceChildren();
  }

  function resetEditor() {
    editing = null;
    form.reset();
    $('book-reset').hidden = true;
    const [title, tip] = shelfText[kind];
    $('book-mode').textContent = title;
    $('book-tip').textContent = tip;
    $('book-source-row').hidden = kind !== 'wish';
    const body = $('book-body');
    body.required = kind === 'letter' || kind === 'diary';
    body.maxLength = body.required ? 32768 : 12000;
    setPane('write');
    if (dialog.open) dialog.close();
  }

  for (const control of panes) {
    control.onclick = () => {
      setPane(control.dataset.bookPane);
      if (!archive.hidden) run(readSources);
    };
  }

  function editRecord(item) {
    setPane('write');
    editing = item;
    $('book-title').value = item.title;
    $('book-body').value = item.body ?? '';
    $('book-source-row').hidden = true;
    $('book-reset').hidden = false;
    $('book-mode').textContent = '编辑当前记录';
    $('book-title').focus();
  }

  async function changeRecord(item, action, prompt) {
    const change = { action, id: item.id, rev: item.rev };
    if (action === 'discuss') {
      const note = window.prompt('简短的讨论记录');
      if (!note?.trim()) return;
      if (Array.from(note).length > 1000) throw Error('请将讨论记录控制在 1000 字以内。');
      change.note = note;
    }
    if (prompt) {
      if (!window.confirm(prompt)) return;
      change.confirm = true;
    }
    const at = visit;
    const { preview } = await op('notebookWrite', { change });
    if (at !== visit) return;
    if (preview) {
      $('book-preview').textContent = preview.title + '\n\n' + preview.body;
      dialog.showModal();
      return;
    }
    if (action !== 'discuss' && editing?.id === item.id) resetEditor();
    await readBook();
    if (action === 'diary') status('已移到私人日记，信匣中不保留副本。', true);
  }

  async function readBook(offset = 0) {
    if (panel.hidden) return;
    const request = ++bookReads;
    const { items, nextOffset } = await op('notebook', { query: { kind, offset, limit: 20 } });
    if (request !== bookReads) return;
    if (!offset) rows.replaceChildren();
    rows.append(...items.map(item => bookArticle(item, card)));
    if (!offset && !items.length) rows.append(node('p', '这里还没有记录。'));
    next = nextOffset;
    more.hidden = next === null;
  }

  function select(nextKind) {
    kind = nextKind;
    for (const control of categories) {
      control.setAttribute('aria-pressed', String(control.dataset.book === kind));
    }
    resetShelf();
  }

  function resetShelf() {
    // 同一标签可以在请求途中离开后重开；旧响应不能回写新一轮页面。
    visit++;
    bookReads++;
    next = null;
    resetEditor();
    rows.replaceChildren();
    more.hidden = true;
    $('book-preview').replaceChildren();
  }

  for (const control of categories) {
    control.onclick = () => {
      select(control.dataset.book);
      run(readBook);
    };
  }

  form.onsubmit = e => {
    e.preventDefault();
    run(async () => {
      if ($('book-save').disabled) return;
      const at = visit;
      const fields = { title: $('book-title').value, body: $('book-body').value };
      if (!editing && kind === 'wish') fields.source = $('book-source').value.trim();
      $('book-save').disabled = true;
      form.inert = rows.inert = true;
      try {
        const change = editing
          ? { action: 'edit', id: editing.id, rev: editing.rev, ...fields }
          : { action: 'create', kind, ...fields };
        await op('notebookWrite', { change });
        if (at !== visit) return;
        resetEditor();
        await readBook();
        status('已在本机保存。', true);
      } finally {
        $('book-save').disabled = false;
        form.inert = rows.inert = false;
      }
    });
  };

  $('book-reset').onclick = resetEditor;
  more.onclick = () => {
    if (next !== null) run(() => readBook(next));
  };
  $('book-dialog-close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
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
    if (!sessionReady() || panel.hidden || archive.hidden) return;
    const request = ++sourceReads;
    picker.replaceChildren();
    inherit.disabled = true;
    const page = await op('notebookSources', { query: { offset, limit: 40 } });
    if (request !== sourceReads) return;
    const blank = node('option', page.items.length ? '选择一份原档' : '尚未继承适用的文本');
    blank.value = '';
    picker.append(blank);
    for (const item of page.items) {
      const option = node('option', item.sourceId + ' · ' + item.name + '（' + bytes(item.size) + '）');
      option.value = item.id;
      option.dataset.batchId = item.batchId;
      picker.append(option);
    }
    $('inherit-prev').hidden = offset === 0;
    $('inherit-prev').onclick = () => run(() => readSources(Math.max(0, offset - 40)));
    $('inherit-next').hidden = page.nextOffset == null;
    $('inherit-next').onclick = () => run(() => readSources(page.nextOffset));
  }

  picker.onchange = () => {
    inherit.disabled = !picker.value;
  };
  $('book-inherit').onsubmit = e => {
    e.preventDefault();
    run(async () => {
      const at = visit;
      const choice = picker.selectedOptions[0];
      if (!choice?.value) return;
      await op('inherit', {
        change: { id: choice.value, batchId: choice.dataset.batchId, kind, confirm: true },
      });
      if (at !== visit) return;
      picker.value = '';
      inherit.disabled = true;
      await readBook();
      status('已保留本机档案引用。', true);
    });
  };

  async function open() {
    await readBook();
    if (!archive.hidden) await readSources();
  }

  return { open, close: resetShelf, select };
}
