/** 资料与作品工作台：管理当前会话的本机资料、创作草稿与公开查询；离开时取消此页的读取。 */
import { $, label, control, empty, api } from './life-page-ui.js';
import { mountNovelPanel } from './novel-ui.js';

let studioTab = 'search';
const specialtyView = $('view-specialties');
let specialtySession = null;
let specialtyRequests = null;
let specialtyOptions = null;
const novelPanel = mountNovelPanel({
  $, api, label, control,
  state: () => ({ session: specialtySession, requests: specialtyRequests, view: specialtyView }),
});

const studioTabs = [...specialtyView.querySelectorAll('[data-studio-tab]')];

function selectStudio(selected, { focus = false } = {}) {
  studioTab = selected;
  for (const tab of studioTabs) {
    const active = tab.dataset.studioTab === selected;
    tab.tabIndex = active ? 0 : -1;
    tab.setAttribute('aria-selected', String(active));
    $(tab.getAttribute('aria-controls')).hidden = !active;
    if (active && focus) {
      tab.focus({ preventScroll: true });
      tab.scrollIntoView({ block: 'nearest' });
    }
  }
  syncStudioLanes();
}

function syncStudioLanes() {
  const visible = specialtyRequests !== null && !specialtyView.hidden && !specialtyView.inert;
  syncBiliLane(visible && studioTab === 'search' && specialtyOptions?.bili === true);
  novelPanel.setActive(visible && studioTab === 'novel' && specialtyOptions?.novel === true);
}

for (const [index, tab] of studioTabs.entries()) {
  tab.onclick = () => selectStudio(tab.dataset.studioTab);
  tab.onkeydown = (event) => {
    let target;
    if (event.key === 'Home') target = 0;
    else if (event.key === 'End') target = studioTabs.length - 1;
    else if (event.key === 'ArrowLeft') target = (index + studioTabs.length - 1) % studioTabs.length;
    else if (event.key === 'ArrowRight') target = (index + 1) % studioTabs.length;
    else return; // Enter 与 Space 保留按钮原生激活。
    event.preventDefault();
    studioTabs[target].click();
    studioTabs[target].focus();
  };
}

for (const trigger of specialtyView.querySelectorAll('[data-studio-dialog]')) {
  trigger.onclick = () => {
    if (!specialtyRequests || !specialtySession || specialtyView.inert) return;
    const dialog = $(trigger.dataset.studioDialog);
    if (!dialog.open) dialog.showModal();
  };
}

for (const closer of specialtyView.querySelectorAll('[data-studio-close]')) {
  closer.onclick = () => closer.closest('dialog')?.close();
}

const features = ['meme', 'bili', 'novel'];

function paintFeatures(enabled) {
  if (!enabled) return;
  specialtyOptions = enabled;
  for (const name of features) {
    $('feature-' + name).disabled = false;
    $('feature-' + name).checked = enabled[name];
    $('feature-box-' + name).hidden = !enabled[name];
  }
  $('feature-save').disabled = false;
  if (!enabled.meme) {
    resetPack();
    $('word-results').replaceChildren();
  }
  $('studio-search-off').hidden = enabled.meme || enabled.bili;
  for (const id of ['studio-drafts-off', 'studio-novel-off']) $(id).hidden = enabled.novel;
  $('novel-details').hidden = !enabled.novel;
  if (!enabled.novel) novelPanel.resetDraft();
}

// Both screens use the same form and the session revision returned by the tools store.
let settingsVisit;
let settingsSession;
export function showFeatureSettings(active) {
  if (!active && !settingsVisit) return;
  settingsVisit?.abort();
  $('specialty-options').inert = false;
  const container = $(active ? 'registry-studio' : 'studio-settings');
  container.append($('specialty-options'), $('feature-status'));
  settingsVisit = active ? new AbortController() : null;
  if (active) {
    settingsSession = null;
    $('feature-save').disabled = true;
    for (const name of features) $('feature-' + name).disabled = true;
    void updateSettings(settingsVisit.signal);
  }
}

async function updateSettings(signal, input) {
  const form = $('specialty-options');
  form.inert = true;
  $('feature-status').textContent = input ? '正在保存…' : '正在读取…';
  try {
    const data = await api('specialties', input
      ? { action: 'switches', session: settingsSession, input }
      : { action: 'locate' }, signal);
    if (signal.aborted) return;
    if (!input) settingsSession = data.session;
    paintFeatures(input ? data.value : data.switches);
    $('feature-status').textContent = input ? '已保存到当前会话。' : '';
  } catch (error) {
    if (!signal.aborted) $('feature-status').textContent = error.message;
  } finally {
    if (!signal.aborted) form.inert = false;
  }
}

$('specialty-options').onsubmit = (e) => {
  e.preventDefault();
  if (!specialtyOptions || (!settingsVisit && specialtyView.inert)) return;
  const input = Object.fromEntries(features.map((name) => [name, $('feature-' + name).checked]));
  input.revision = specialtyOptions.revision;
  if (settingsVisit) void updateSettings(settingsVisit.signal, input);
  else special('switches', input);
};

const readingMaterials = {
  title: '标题', metadata: '简介', subtitle: '字幕', 'external-summary': '外部摘要',
};

function showWordMatches(matches) {
  const target = $('word-results');
  target.replaceChildren();
  if (!matches.length) empty(target, '这份本机词典没有匹配条目。');
  for (const word of matches) {
    const li = document.createElement('li');
    li.append(label('strong', word.term), label('p', word.definition),
      label('p', '来源：' + word.source, 'meta'));
    target.append(li);
  }
}

async function albumRow(art, get) {
  const li = document.createElement('li');
  const simulated = art.stage === 'simulated';
  li.append(label('strong', art.prompt),
    label('p', simulated ? '本机技术夹具 · 零费用' : '创作草稿 · 未出图', 'meta'));
  if (!simulated) {
    li.append(control('离线验证相册', () => special('simulateArt', { id: art.id })));
    return li;
  }
  const preview = await get('previewArt', { id: art.id });
  if (/^data:image\/png;base64,[a-z0-9+/=]+$/iu.test(preview.image)) {
    const image = document.createElement('img');
    image.alt = '本机流程验证色块';
    image.width = 96;
    image.height = 64;
    image.src = preview.image;
    li.append(image);
  }
  return li;
}

async function paintSpecialtiesRows(data, get) {
  const reading = $('reading-rows');
  const album = $('art-rows');
  reading.replaceChildren();
  album.replaceChildren();
  for (const row of data.readings) {
    const material = readingMaterials[row.material] ?? '外部资料';
    const li = document.createElement('li');
    li.append(label('strong', row.title), label('p', '仅导入文字：' + material, 'meta'));
    reading.append(li);
  }
  for (const art of data.album) album.append(await albumRow(art, get));
  if (!reading.childElementCount) empty(reading, '这里还没有保存的阅读资料。');
  if (!album.childElementCount) empty(album, '还没有创作草稿。先记一句想画的画面吧。');
}

async function locateSpecialtySession(signal) {
  const { session } = await api('specialties', { action: 'locate' }, signal);
  if (specialtySession && session !== specialtySession) {
    for (const form of specialtyView.querySelectorAll('form')) form.reset();
    for (const id of ['word-results', 'art-rows', 'reading-rows', 'bili-results']) {
      $(id).replaceChildren();
    }
    novelPanel.resetCatalog();
    novelPanel.resetDraft();
    for (const id of ['feature-status', 'studio-term-status', 'studio-reading-status']) {
      $(id).textContent = '';
    }
    resetPack();
    biliGeneration++;
  }
  specialtySession = session;
}

export async function openStudio(tab) {
  specialtyView.hidden = true;
  const visit = new AbortController();
  specialtyRequests = visit;
  selectStudio(tab);
  await special('read');
  if (tab === 'novel' && !visit.signal.aborted && !specialtyView.hidden) {
    selectStudio('novel', { focus: true });
  }
}

export function closeStudio() {
  specialtyRequests?.abort();
  specialtyRequests = null;
  for (const dialog of specialtyView.querySelectorAll('dialog[open]')) dialog.close();
  syncStudioLanes();
  novelPanel.resetCatalog();
  novelPanel.resetDraft();
}

async function special(action, input = {}) {
  if (!specialtyRequests || (specialtyView.inert && action !== 'read')) return;
  const { signal } = specialtyRequests;
  const readingStatus = $('studio-reading').open ? 'studio-reading-status' : null;
  const panelStatus = { addTerm: 'studio-term-status', reading: readingStatus, switches: 'feature-status' }[action];
  const status = $(panelStatus ?? 'feedback');
  if (panelStatus) status.textContent = '正在保存…';
  let saved = false;
  specialtyView.inert = true;
  try {
    if (action === 'read') await locateSpecialtySession(signal);
    const session = specialtySession;
    const get = (name, args) => api('specialties', { action: name, session, input: args }, signal)
      .then((x) => x.value);
    if (action === 'lookup') {
      showWordMatches(await get(action, input));
      return;
    }
    if (action !== 'read') {
      await get(action, input);
      saved = true;
    }
    const data = await get('read');
    paintFeatures(data.switches);
    specialtyView.hidden = false;
    await paintSpecialtiesRows(data, get);
    if (saved) status.textContent = '已保存到当前会话。';
  } catch (e) {
    if (signal.aborted) return;
    status.textContent = saved ? '已保存，但列表未刷新。请重新打开资料与作品核对，不必再提交。' : e.message;
  } finally {
    if (!signal.aborted) {
      specialtyView.inert = false;
      syncStudioLanes();
    }
  }
}

$('word-form').onsubmit = (e) => {
  e.preventDefault();
  special('lookup', { query: $('word-query').value });
};

let termsReview = null;
let termsBusy = false;
const packText = $('word-pack-text');
const packApply = $('word-pack-apply');
const packSummary = $('word-pack-summary');
const packRows = $('word-pack-preview');
const packActions = { add: '新增', unchanged: '已存在且一致', 'keep-existing': '同名：保留原条目' };

const resetPack = () => {
  termsReview = null;
  packApply.disabled = true;
  packRows.replaceChildren();
  packSummary.textContent = '';
};
packText.oninput = resetPack;

$('word-pack-form').onsubmit = async (event) => {
  event.preventDefault();
  if (termsBusy) return;
  resetPack();
  termsBusy = true;
  const text = packText.value;
  const session = specialtySession;
  const { signal } = specialtyRequests;
  try {
    const args = { action: 'termPackPreview', session, input: { text } };
    const { value } = await api('specialties', args, signal);
    if (packText.value !== text) return;
    for (const item of value.rows) {
      const li = document.createElement('li');
      li.append(label('strong', item.term),
        label('p', packActions[item.action] + ' · ' + item.source, 'meta'));
      packRows.append(li);
    }
    packSummary.textContent = value.exceedsCapacity ? '剩余空间不足，未写入。'
      : `计划新增 ${value.adds} 条；同名条目不覆盖。`
    if (!value.exceedsCapacity && value.adds > 0) {
      termsReview = { session, text, fingerprint: value.fingerprint };
      packApply.disabled = false;
    }
  } catch (err) {
    if (!signal.aborted) packSummary.textContent = err.message;
  } finally {
    termsBusy = false;
  }
};

packApply.onclick = async () => {
  if (termsBusy || !termsReview || termsReview.text !== packText.value) return;
  termsBusy = true;
  const { session, text, fingerprint } = termsReview;
  const { signal } = specialtyRequests;
  resetPack();
  try {
    const args = { action: 'termPackImport', session, input: { text, fingerprint, confirmed: true } };
    const { value } = await api('specialties', args, signal);
    packSummary.textContent = `已新增 ${value.added} 条，保留 ${value.kept} 条；只写入之前预览的会话。`
  } catch (err) {
    if (!signal.aborted) packSummary.textContent = err.message;
  } finally {
    termsBusy = false;
  }
};

$('term-form').onsubmit = (e) => {
  e.preventDefault();
  special('addTerm', {
    term: $('term-word').value, meaning: $('term-meaning').value, source: $('term-source').value,
  });
};

$('reading-form').onsubmit = (e) => {
  e.preventDefault();
  special('reading', {
    videoId: $('reading-id').value, title: $('reading-title').value,
    material: $('reading-kind').value, text: $('reading-text').value,
  });
};

$('art-form').onsubmit = (e) => {
  e.preventDefault();
  special('planArt', { prompt: $('art-prompt').value, model: $('art-model').value });
};

// 公开查询的持续授权属于桌面主人；不要把待确认的查询或策略更新迁移到另一个选中的会话。
let biliGrant = null;
let biliGeneration = 0;
let biliBusy = false;
let publicSession = null;

function syncBiliLane(active) {
  const session = active ? specialtySession : null;
  if (session !== publicSession) {
    publicSession = session;
    void loadPublic();
  }
}

function paintPublicGrant(grant) {
  biliGrant = grant;
  $('bili-enabled').checked = grant.enabled;
  $('bili-limit').value = grant.dailyLimit;
  $('bili-once').hidden = grant.enabled;
  $('bili-agree').checked = false;
  $('bili-agree').disabled = grant.enabled;
  $('bili-agree').required = !grant.enabled;
  const mode = grant.enabled ? '持续授权已开启' : '当前仅支持单次授权';
  $('bili-usage').textContent = mode + ' · 今日已用 ' + grant.usedToday + ' / ' + grant.dailyLimit
    + ' 次。按北京时间重置，单次查询也计入额度。';
}

function accessPublic(busy) {
  biliBusy = busy;
  $('bili-agree').disabled = busy || !biliGrant || biliGrant.enabled;
  for (const id of ['bili-submit', 'bili-save', 'bili-enabled', 'bili-limit', 'bili-query']) {
    $(id).disabled = busy || !biliGrant;
  }
}

async function loadPublic() {
  const gen = ++biliGeneration;
  biliGrant = null;
  accessPublic(true);
  $('bili-agree').checked = false;
  $('bili-results').replaceChildren();
  $('bili-query').value = '';
  $('bili-status').textContent = '';
  $('bili-policy-status').textContent = '';
  $('bili-usage').textContent = publicSession ? '正在读取公开查询授权…' : '';
  if (!publicSession) return;
  try {
    const { result } = await api('connections', { action: 'biliGrant', session: specialtySession });
    if (gen !== biliGeneration) return;
    paintPublicGrant(result);
  } catch (e) {
    if (gen === biliGeneration) {
      $('bili-usage').textContent = e.message;
      $('bili-policy-status').textContent = e.message;
    }
  } finally {
    if (gen === biliGeneration) accessPublic(false);
  }
}

$('bili-policy').onsubmit = async (e) => {
  e.preventDefault();
  if (biliBusy || !biliGrant || !specialtySession) return;
  const gen = biliGeneration;
  accessPublic(true);
  try {
    const args = {
      action: 'biliConfigure', session: specialtySession,
      enabled: $('bili-enabled').checked,
      dailyLimit: $('bili-limit').valueAsNumber,
      revision: biliGrant.revision,
    };
    const { result } = await api('connections', args);
    if (gen !== biliGeneration) return;
    paintPublicGrant(result);
    $('bili-policy-status').textContent = '查询设置已保存。';
  } catch (err) {
    if (gen === biliGeneration) $('bili-policy-status').textContent = err.message;
  } finally {
    if (gen === biliGeneration) accessPublic(false);
  }
};

function biliRequestArgs(input, session, once) {
  const isVideo = /^(?:BV[a-z0-9]{10}|av[0-9]+)$/i.test(input) || input.includes('://');
  return isVideo
    ? { action: 'biliMetadata', session, videoId: input, confirmPublic: once }
    : { action: 'biliSearch', session, query: input, confirmPublic: once };
}

function paintBiliResult(result, session, gen) {
  if (!result.ok) {
    const reasons = {
      'budget-exhausted': '今日公开查询额度已用完。',
      revoked: '授权已撤销，请刷新查询设置。',
    };
    $('bili-status').textContent = reasons[result.reason] ?? '没有取得公开资料。未登录或自动补发。';
    return;
  }
  $('bili-status').textContent = '取得的是公开文字资料，不代表观看。';
  const target = $('bili-results');
  for (const row of result.results ?? [result.result]) {
    const sections = (row.chapters ?? []).map((chapter) => 'P' + chapter.page + ' · ' + chapter.title);
    const material = [row.description, ...sections].filter(Boolean).join('\n') || row.title;
    const li = document.createElement('li');
    li.append(label('strong', row.title), label('p', row.description), label('p', row.source, 'meta'));
    if (sections.length > 1) {
      const detail = document.createElement('details');
      detail.append(label('summary', '公开分集标题（最多 24 条）'));
      for (const section of sections) detail.append(label('p', section));
      li.append(detail);
    }
    li.append(control('保存这条资料', () => {
      if (session !== specialtySession || gen !== biliGeneration) return;
      special('reading', { videoId: row.videoId, title: row.title, text: material, material: 'metadata' });
    }));
    target.append(li);
  }
}

async function refreshPublicGrant(session, gen) {
  try {
    const { result } = await api('connections', { action: 'biliGrant', session });
    if (gen === biliGeneration) paintPublicGrant(result);
  } catch (err) {
    if (gen === biliGeneration) {
      biliGrant = null;
      $('bili-policy-status').textContent = err.message;
    }
  }
  if (gen === biliGeneration) accessPublic(false);
}

$('bili-form').onsubmit = async (e) => {
  e.preventDefault();
  if (biliBusy || !biliGrant || !specialtySession) return;
  const input = $('bili-query').value.trim();
  const session = specialtySession;
  const gen = biliGeneration;
  const once = !biliGrant.enabled && $('bili-agree').checked;
  if (!input || (!biliGrant.enabled && !once)) return;
  $('bili-agree').checked = false;
  accessPublic(true);
  $('bili-status').textContent = '查询中…';
  $('bili-results').replaceChildren();
  try {
    const { result } = await api('connections', biliRequestArgs(input, session, once));
    if (gen !== biliGeneration) return;
    paintBiliResult(result, session, gen);
  } catch (err) {
    if (gen === biliGeneration) $('bili-status').textContent = err.message;
  } finally {
    if (gen === biliGeneration) await refreshPublicGrant(session, gen);
  }
};
