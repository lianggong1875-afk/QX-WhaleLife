/**
 * 小说面板：管理本机法典/素材检索导入与 NovelAI 草案的本地预览校验。
 * 边界：只通过注入的 api、state 和 DOM 控件协作，不实际出图，零 Node 依赖。
 */

function createNovelContext({ $, api, label, control, state }) {
  return {
    api,
    label,
    control,
    state,
    novelBusy: false,
    novelDraftVersion: 0,
    novelSeed: undefined,
    novelRequestId: undefined,
    active: false,
    catalogLoaded: false,
    catalogOffset: 0,
    catalogEntry: null,
    novelStyle: null,
    catalogImport: null,
    catalogVersion: { browse: 0, import: 0 },
    novelCharacters: new Map(),
    catalogMessage: $('novel-catalog-status'),
    catalogList: $('novel-catalog-list'),
    catalogSelection: $('novel-catalog-selection'),
    catalogReset: $('novel-catalog-reset'),
    importButton: $('novel-catalog-apply'),
    importDirectory: $('novel-catalog-directory'),
    importStatus: $('novel-catalog-import-status'),
    importForm: $('novel-catalog-import'),
    catalogContent: $('novel-catalog-content'),
    catalogQuery: $('novel-catalog-query'),
    catalogKind: $('novel-catalog-kind'),
    catalogGroup: $('novel-catalog-group'),
    catalogGroupLabel: $('novel-catalog-group-label'),
    catalogForm: $('novel-catalog-form'),
    catalogPreview: $('novel-catalog-preview'),
    catalogPages: $('novel-catalog-pages'),
    catalogTitle: $('novel-catalog-title'),
    catalogNote: $('novel-catalog-note'),
    catalogUse: $('novel-catalog-use'),
    catalogPrev: $('novel-catalog-prev'),
    catalogNext: $('novel-catalog-next'),
    promptField: $('novel-prompt'),
    modelSelect: $('novel-model'),
    layoutSelect: $('novel-layout'),
    negativeField: $('novel-negative'),
    characterReview: $('novel-character-review'),
    novelStatus: $('novel-status'),
    novelForm: $('novel-preview-form'),
    novelHandoff: $('novel-approved-draft'),
    novelText: $('novel-draft-json'),
    novelCopy: $('novel-draft-copy'),
    draftReset: $('novel-draft-reset'),
    referenceOpen: $('novel-reference-open'),
  };
}

function catalogChosen(ctx) {
  const styleLabel = ctx.novelStyle ? '画风：' + ctx.novelStyle.title : '';
  const characterLabel = ctx.novelCharacters.size
    ? '独立角色：' + [...ctx.novelCharacters.keys()].join('、')
    : '';
  ctx.catalogSelection.textContent = [styleLabel, characterLabel].filter(Boolean).join(' · ');
  ctx.catalogReset.hidden = !ctx.novelStyle && !ctx.novelCharacters.size;
}

function clearNovelCatalog(ctx) {
  ctx.catalogVersion.browse++;
  ctx.catalogVersion.import++;
  ctx.catalogOffset = 0;
  ctx.catalogEntry = null;
  ctx.novelStyle = null;
  ctx.novelCharacters.clear();
  ctx.catalogImport = null;
  ctx.importButton.hidden = true;
  ctx.importDirectory.value = '';
  ctx.importStatus.textContent = '';
  ctx.active = false;
  ctx.catalogLoaded = false;
  ctx.catalogList.replaceChildren();
  ctx.catalogMessage.textContent = '';
  ctx.catalogContent.value = '';
  ctx.catalogQuery.value = '';
  ctx.catalogGroup.replaceChildren();
  ctx.catalogPreview.hidden = true;
  ctx.catalogPages.hidden = true;
  catalogChosen(ctx);
}

async function catalogAction(ctx, action, options, paint, status = ctx.catalogMessage) {
  const { session, requests, view } = ctx.state();
  if (!session || !requests || view.inert || !ctx.active) return;
  const { signal } = requests;
  const lane = status === ctx.catalogMessage ? 'browse' : 'import';
  const version = ++ctx.catalogVersion[lane];
  const current = () =>
    !signal.aborted
    && version === ctx.catalogVersion[lane]
    && session === ctx.state().session;
  try {
    const result = await ctx.api('novel-art', { action, session, ...options }, signal);
    if (current()) paint(result);
  } catch (error) {
    if (current()) status.textContent = error.message;
  }
}

function readNovelCatalog(ctx) {
  if (!ctx.active) return;
  catalogAction(ctx, 'catalog', {}, result => {
    ctx.catalogLoaded = true;
    ctx.catalogGroup.replaceChildren(
      ...result.groups.map(group => new Option(group.name + ' · ' + group.count, group.id)),
    );
    ctx.catalogMessage.textContent = result.available
      ? '已带入 ' + result.counts.codex + ' 条法典、' + result.counts.tags + ' 个单标签、'
        + result.counts.characters + ' 个角色和 ' + result.counts.styles + ' 个画风。'
      : '还没有导入法典和素材。往期图片可在「生活资产 → 作品与相册」查看。';
  });
}

function setActive(ctx, next) {
  if (ctx.active === next) return;
  ctx.active = next;
  if (ctx.active && !ctx.catalogLoaded) readNovelCatalog(ctx);
}

function onImportDirectoryInput(ctx) {
  ctx.catalogImport = null;
  ctx.importButton.hidden = true;
  ctx.importStatus.textContent = '';
}

function onImportSubmit(ctx, event) {
  event.preventDefault();
  const directory = ctx.importDirectory.value.trim();
  ctx.catalogImport = null;
  ctx.importButton.hidden = true;
  ctx.importStatus.textContent = '正在核对本机资料…';
  catalogAction(ctx, 'catalogImportPreview', { directory }, result => {
    if (directory !== ctx.importDirectory.value.trim()) return;
    ctx.catalogImport = { directory, digest: result.digest };
    ctx.importStatus.textContent = result.counts.codex + ' 条法典 · '
      + result.counts.characters + ' 个角色 · ' + result.counts.styles + ' 个画风。尚未写入。';
    ctx.importButton.hidden = false;
  }, ctx.importStatus);
}

function onImportConfirm(ctx) {
  if (!ctx.catalogImport) return;
  const spec = ctx.catalogImport;
  ctx.catalogImport = null;
  ctx.importButton.hidden = true;
  ctx.importStatus.textContent = '正在保存并校验本机资料…';
  catalogAction(ctx, 'catalogImport', spec, result => {
    ctx.importStatus.textContent = result.reused
      ? '这份法典和素材已在千星，不重复复制。'
      : '法典和素材已导入，现在可以在上方查找。';
    readNovelCatalog(ctx);
  }, ctx.importStatus);
}

function catalogFilter(ctx) {
  return {
    kind: ctx.catalogKind.value,
    group: ctx.catalogGroup.value,
    query: ctx.catalogQuery.value,
  };
}

function openCatalogItem(ctx, filter, itemId) {
  catalogAction(ctx, 'catalogItem', { ...filter, item: itemId }, entry => {
    ctx.catalogEntry = entry;
    ctx.catalogTitle.textContent = entry.title;
    ctx.catalogNote.textContent = entry.note;
    ctx.catalogContent.value = entry.text;
    ctx.catalogPreview.hidden = false;
    ctx.catalogUse.hidden = entry.kind === 'templates';
  });
}

function createCatalogRow(ctx, filter, item) {
  const row = document.createElement('li');
  row.append(ctx.control(item.title || '查看原文', () => openCatalogItem(ctx, filter, item.id)));
  if (item.hint) row.append(ctx.label('p', item.hint, 'meta'));
  return row;
}

function showNovelItems(ctx, offset = 0) {
  ctx.catalogEntry = null;
  ctx.catalogPreview.hidden = true;
  const filter = catalogFilter(ctx);
  catalogAction(ctx, 'catalogSearch', { ...filter, offset }, result => {
    ctx.catalogOffset = result.offset;
    ctx.catalogMessage.textContent = result.total
      ? result.total + ' 项 · 当前第 ' + (result.offset + 1) + '–'
        + (result.offset + result.items.length) + ' 项'
      : '没找到。可以换关键词或分类。';
    ctx.catalogList.replaceChildren(
      ...result.items.map(item => createCatalogRow(ctx, filter, item)),
    );
    ctx.catalogPages.hidden = result.total <= 16;
    ctx.catalogPrev.disabled = result.offset === 0;
    ctx.catalogNext.disabled = result.offset + 16 >= result.total;
  });
}

function useCatalogEntry(ctx) {
  const entry = ctx.catalogEntry;
  if (!entry) return;
  if (entry.kind === 'styles') {
    ctx.novelStyle = entry;
  } else if (entry.kind === 'characters') {
    if (ctx.novelCharacters.size >= 4 && !ctx.novelCharacters.has(entry.title)) {
      ctx.catalogMessage.textContent = '一份草案最多使用 4 个独立角色。';
      return;
    }
    ctx.novelCharacters.set(entry.title, entry.text.replace(/\s+/gu, ' ').trim());
  } else {
    const field = ctx.promptField;
    const piece = entry.text.replace(/\s+/gu, ' ').trim();
    const text = [field.value.trim(), piece].filter(Boolean).join(', ');
    if (text.length > field.maxLength) {
      ctx.catalogMessage.textContent = '这段原文超过一份草案的容量。请复制需要的部分；原文没有截断。';
      return;
    }
    field.value = text;
  }
  catalogChosen(ctx);
  resetNovelDraft(ctx);
  ctx.catalogMessage.textContent = '已加入草案，还没有向 NovelAI 发送。';
}

function resetCatalogSelection(ctx) {
  ctx.novelStyle = null;
  ctx.novelCharacters.clear();
  catalogChosen(ctx);
  resetNovelDraft(ctx);
}

function onReferenceOpen(ctx) {
  if (!ctx.novelText.value || ctx.novelHandoff.hidden || !ctx.state().session) return;
  window.chrome?.webview?.postMessage({
    type: 'qx.novel.reference',
    job: JSON.parse(ctx.novelText.value),
  });
}

function resetNovelDraft(ctx) {
  ctx.novelDraftVersion++;
  ctx.novelSeed = undefined;
  ctx.novelRequestId = undefined;
  ctx.novelText.value = '';
  ctx.novelHandoff.hidden = true;
  ctx.novelCopy.textContent = '复制草案';
  ctx.novelStatus.textContent = '';
}

function onDraftReset(ctx) {
  resetNovelDraft(ctx);
  ctx.novelForm.requestSubmit();
}

async function copyDraft(ctx) {
  const draft = ctx.novelText.value;
  if (!draft) return;
  try {
    await navigator.clipboard.writeText(draft);
    if (draft === ctx.novelText.value) ctx.novelCopy.textContent = '已复制';
  } catch {
    if (draft !== ctx.novelText.value) return;
    ctx.novelText.focus();
    ctx.novelText.select();
    ctx.novelCopy.textContent = '按 Ctrl+C 复制';
  }
}

function buildDraft(ctx) {
  const draft = {
    model: ctx.modelSelect.value,
    layout: ctx.layoutSelect.value,
    prompt: ctx.promptField.value,
    negativePrompt: ctx.negativeField.value,
    seed: (ctx.novelSeed ??= crypto.getRandomValues(new Uint32Array(1))[0]),
  };
  if (ctx.novelCharacters.size) draft.characters = [...ctx.novelCharacters.values()];
  return draft;
}

async function submitNovelPreview(ctx, event) {
  event.preventDefault();
  if (ctx.novelBusy || !ctx.state().session || ctx.state().view.inert) return;
  ctx.novelBusy = true;
  event.submitter?.setAttribute('disabled', 'disabled');
  const revision = ctx.novelDraftVersion;
  const session = ctx.state().session;
  const { signal } = ctx.state().requests;
  ctx.novelHandoff.hidden = true;
  ctx.novelText.value = '';
  ctx.novelStatus.textContent = '正在核对草案…';
  try {
    const draft = buildDraft(ctx);
    const styleOption = ctx.novelStyle?.id ? { styleId: ctx.novelStyle.id } : {};
    const result = await ctx.api('novel-art', { action: 'preview', session, draft, ...styleOption }, signal);
    if (signal.aborted || revision !== ctx.novelDraftVersion) return;
    ctx.novelText.value = JSON.stringify({
      draft: result.draft ?? draft,
      requestHash: result.requestHash,
      requestId: (ctx.novelRequestId ??= crypto.randomUUID()),
    });
    ctx.characterReview.replaceChildren(
      ...(result.characters ?? []).map(
        (text, index) => ctx.label('li', '角色 ' + (index + 1) + '：' + text),
      ),
    );
    ctx.referenceOpen.hidden = !window.chrome?.webview || !result.model.startsWith('nai-diffusion-5');
    ctx.novelHandoff.hidden = false;
    ctx.novelCopy.textContent = '复制草案';
    const negative = result.negative || '无';
    const summary = `${result.model} · ${result.width} × ${result.height} · ${result.steps} 步 · `
      + `种子 ${result.seed} · 正面：${result.input} · 负面：${negative}。未启用实际出图，没有网络请求。`
    ctx.novelStatus.textContent = summary;
  } catch (error) {
    if (!signal.aborted && revision === ctx.novelDraftVersion) {
      ctx.novelStatus.textContent = error.message;
    }
  } finally {
    ctx.novelBusy = false;
    event.submitter?.removeAttribute('disabled');
  }
}

function bindNovelCatalogEvents(ctx) {
  ctx.importDirectory.oninput = () => onImportDirectoryInput(ctx);
  ctx.importButton.onclick = () => onImportConfirm(ctx);
  ctx.importForm.onsubmit = event => onImportSubmit(ctx, event);
  ctx.catalogForm.onsubmit = event => {
    event.preventDefault();
    showNovelItems(ctx);
  };
  ctx.catalogKind.onchange = () => {
    ctx.catalogGroupLabel.hidden = ctx.catalogKind.value !== 'codex';
    showNovelItems(ctx);
  };
  ctx.catalogGroup.onchange = () => showNovelItems(ctx);
  ctx.catalogPrev.onclick = () => showNovelItems(ctx, Math.max(0, ctx.catalogOffset - 16));
  ctx.catalogNext.onclick = () => showNovelItems(ctx, ctx.catalogOffset + 16);
  ctx.catalogUse.onclick = () => useCatalogEntry(ctx);
  ctx.catalogReset.onclick = () => resetCatalogSelection(ctx);
}

function bindNovelDraftEvents(ctx) {
  ctx.referenceOpen.onclick = () => onReferenceOpen(ctx);
  ctx.novelForm.oninput = () => resetNovelDraft(ctx);
  ctx.draftReset.onclick = () => onDraftReset(ctx);
  ctx.novelCopy.onclick = () => {
    void copyDraft(ctx);
  };
  ctx.novelForm.onsubmit = event => {
    void submitNovelPreview(ctx, event);
  };
}

export function mountNovelPanel({ $, api, label, control, state }) {
  const ctx = createNovelContext({ $, api, label, control, state });
  bindNovelCatalogEvents(ctx);
  bindNovelDraftEvents(ctx);
  return {
    resetDraft: () => resetNovelDraft(ctx),
    resetCatalog: () => clearNovelCatalog(ctx),
    setActive: next => setActive(ctx, next),
  };
}
