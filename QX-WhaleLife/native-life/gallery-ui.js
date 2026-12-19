/** 主人专属相册与本机音频播放面板，媒体字节仅走鉴权 POST 不落持久化浏览器存储；头像裁剪联动 portrait-ui。 */
// Owner panel only. No third-party embeds, remote artwork, data URLs, local
// paths or persistent browser storage. Media bytes travel via authenticated POST.
import { portraitCrop, portraitChanged } from './portrait-ui.js';

const node = (name, text = '', className = '') => {
  const el = document.createElement(name);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
};

const put = (parent, ...children) => {
  parent.append(...children);
  return parent;
};

const button = (title, run, cls = '') => Object.assign(node('button', title, cls), {
  type: 'button',
  onclick: run,
});
const hint = (text) => node('span', text, 'muted');
const field = (name, el) => put(node('label', name), el);
const box = (type, value = '', maxLength = 120) => Object.assign(node('input'), {
  type,
  value,
  maxLength,
});

const select = (dict, value = '', name = '') => {
  const list = node('select');
  for (const [key, title] of Object.entries(dict)) {
    list.add(new Option(title, key));
  }
  list.value = value;
  list.setAttribute('aria-label', name);
  return list;
};

const collections = { ordinary: '普通', featured: '精选', draft: '未完成' };
const relationKinds = { art: '作品', diary: '日记', experience: '共同经历' };
const parameterNames = { width: '宽', height: '高', steps: '步数', seed: '种子', scale: '引导强度' };
const dateLabel = (item) => item.created || (item.saved ? '收录于 ' + item.saved : '日期未填');
const pageSize = 12;
const MB = 1024 * 1024;
const message = (err) => (err.name === 'AbortError' ? '' : err.message || '未能读取这件作品。');
const initialQuery = () => ({
  search: '',
  kind: '',
  category: '',
  collection: '',
  favorite: false,
  sort: 'desc',
  offset: 0,
  limit: pageSize,
});

async function media(session, item, signal) {
  const response = await fetch('./gallery', {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    credentials: 'same-origin',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'media', session, id: item.id, ref: item.ref }),
  });
  if (!response.ok) {
    throw Error((await response.json().catch(() => null))?.error || '媒体读取失败。');
  }
  const size = Number(response.headers.get('content-length'));
  if (
    response.headers.get('content-type') !== item.mime
    || !Number.isSafeInteger(size)
    || size < 1
    || size > 64 * MB
    || (item.size != null && size !== item.size)
  ) {
    throw Error('文件信息已变化，请刷新。');
  }
  const data = await response.blob();
  if (data.size !== size) throw Error('文件传输中断。');
  return data;
}

async function thumbnail(data) {
  const image = await createImageBitmap(data);
  try {
    const ratio = Math.min(1, 420 / Math.max(image.width, image.height));
    const canvas = node('canvas');
    canvas.width = Math.max(1, Math.round(image.width * ratio));
    canvas.height = Math.max(1, Math.round(image.height * ratio));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) => canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(Error('无法生成缩略图。'))),
      'image/webp',
      0.86,
    ));
  } finally {
    image.close();
  }
}

function createThumbnails() {
  const cache = new Map();
  const originals = new Map();
  let used = 0;
  let originalBytes = 0;

  function remember(id, blob) {
    if (cache.has(id)) {
      used -= cache.get(id).size;
      cache.delete(id);
    }
    cache.set(id, blob);
    used += blob.size;
    while (cache.size > 36 || used > 6 * MB) {
      const key = cache.keys().next().value;
      used -= cache.get(key).size;
      cache.delete(key);
    }
  }

  function dropOriginal(id) {
    const entry = originals.get(id);
    if (entry) {
      originalBytes -= entry.data.size;
      originals.delete(id);
    }
    return entry;
  }

  return {
    async preview(item, session, signal) {
      const cached = cache.get(item.id);
      if (cached) {
        remember(item.id, cached);
        return cached;
      }
      const data = await media(session, item, signal);
      const blob = await thumbnail(data);
      signal.throwIfAborted();
      remember(item.id, blob);
      if (data.size <= 4 * MB) {
        dropOriginal(item.id);
        originals.set(item.id, { ref: item.ref, data });
        originalBytes += data.size;
        while (originalBytes > 4 * MB) dropOriginal(originals.keys().next().value);
      }
      return blob;
    },
    take(item) {
      // Only called after a fresh authenticated get for this exact ref.
      const entry = dropOriginal(item.id);
      return entry?.ref === item.ref ? entry.data : null;
    },
    clearOriginals() {
      originals.clear();
      originalBytes = 0;
    },
  };
}

function watchImages(cards, load, attach, signal) {
  let active = 0;
  let big = false;
  const queue = new Set();

  async function pump() {
    while (active < 2 && queue.size && !signal.aborted) {
      const target = queue.values().next().value;
      const single = cards.get(target).size > 4 * MB;
      if (big || (single && active)) return;
      big = single;
      queue.delete(target);
      watcher.unobserve(target);
      active++;
      load(cards.get(target))
        .then((blob) => {
          if (signal.aborted) return;
          const img = node('img');
          img.alt = '';
          img.src = attach(blob);
          img.decoding = 'async';
          target.replaceChildren(img);
        })
        .catch(() => {
          if (!signal.aborted) target.textContent = '暂时无法预览';
        })
        .finally(() => {
          active--;
          big = false;
          void pump();
        });
    }
  }

  const watcher = new IntersectionObserver((entries) => {
    for (const row of entries) {
      if (row.isIntersecting) queue.add(row.target);
      else queue.delete(row.target);
    }
    void pump();
  }, { rootMargin: '60px' });

  cards.forEach((_, card) => watcher.observe(card));
  signal.addEventListener('abort', () => {
    watcher.disconnect();
    queue.clear();
  }, { once: true });
}

// Queue entries are short-lived media IDs and labels, not audio buffers.
// A user click starts playback. New bytes are checked again for every track.
function createPlayer(root, session) {
  const audio = node('audio');
  const current = node('strong');
  const status = node('p', '', 'muted');
  const pending = node('ol');
  audio.controls = true;
  audio.preload = 'none';
  audio.controlsList?.add('nodownload', 'noremoteplayback');
  audio.disableRemotePlayback = true;
  const pendingList = [];
  const next = button('下一首', () => advance());
  let objectURL = null;
  let run = null;

  const release = () => {
    run?.abort();
    run = null;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    if (objectURL) URL.revokeObjectURL(objectURL);
    objectURL = null;
  };

  const stop = () => {
    release();
    pendingList.length = 0;
    pending.replaceChildren();
    current.textContent = '';
    status.textContent = '';
    root.hidden = true;
  };

  put(
    root,
    current,
    audio,
    put(node('div', '', 'actions'), next, button('停止并清空', stop)),
    pending,
    status,
  );

  function paint() {
    root.hidden = false;
    next.disabled = !pendingList.length;
    next.textContent = run ? '下一首' : '开始播放';
    audio.hidden = !run;
    if (!run) {
      current.textContent = '等待播放';
      status.textContent = '点击开始播放后才读取本机音频。';
    }
    pending.replaceChildren(...pendingList.map((entry, i) => put(
      node('li', entry.title + ' '),
      button('移除', () => {
        pendingList.splice(i, 1);
        if (!pendingList.length && !run) stop();
        else paint();
      }),
    )));
  }

  async function play(item) {
    release();
    run = new AbortController();
    current.textContent = item.title;
    status.textContent = '读取本机音频…';
    paint();
    const { signal } = run;
    try {
      const bytes = await media(session, item, signal);
      if (signal.aborted) return;
      objectURL = URL.createObjectURL(bytes);
      audio.src = objectURL;
      await audio.play();
      if (!signal.aborted) status.textContent = '本机播放，不上传音频。';
    } catch (err) {
      if (!signal.aborted) {
        status.textContent = err.name === 'NotAllowedError'
          ? '请点击播放器的播放键。'
          : '无法播放这段素材，请核对文件是否仍存在及浏览器是否支持。';
      }
    }
  }

  const advance = () => {
    if (pendingList.length) void play(pendingList.shift());
  };
  audio.onended = advance;

  return {
    play,
    stop,
    enqueue(item) {
      if (pendingList.length >= 32) {
        status.textContent = '队列已满，先移除一些音频。';
        return;
      }
      pendingList.push(item);
      paint();
    },
  };
}

function linkSelector(detail, call, changed) {
  const panel = node('details');
  const chosen = node('div', '', 'actions');
  const results = node('div', '', 'actions');
  const selected = new Map(detail.relations.map((item) => [item.id, item]));
  const kind = select(relationKinds, 'art', '关联类型');
  const term = box('search');
  const note = node('p', '', 'muted');
  term.placeholder = '用标题或日期查找';
  term.setAttribute('aria-label', '查找关联');
  let sequence = 0;

  function paint() {
    chosen.replaceChildren(...[...selected.values()].map((item) => button(
      relationKinds[item.kind] + ' · ' + item.title + ' ×',
      () => {
        selected.delete(item.id);
        paint();
        changed();
      },
    )));
    if (!selected.size) chosen.append(hint('还没有关联。'));
  }

  async function search(offset = 0) {
    const token = ++sequence;
    results.replaceChildren();
    note.textContent = '正在查找…';
    try {
      const answer = await call('links', {
        id: detail.id,
        kind: kind.value,
        search: term.value,
        offset,
      });
      if (token !== sequence) return;
      note.textContent = answer.total
        ? '点选下方项目添加，点击上方标签移除。'
        : '没有找到可关联的记录。';
      for (const item of answer.items) {
        const label = item.date && !item.title.includes(item.date)
          ? item.date + ' ' + item.title
          : item.title;
        results.append(button(label, () => {
          if (selected.size >= 32) {
            note.textContent = '最多关联 32 项。';
            return;
          }
          selected.set(item.id, item);
          paint();
          changed();
        }));
      }
      if (offset) results.append(button('上一批', () => search(offset - 20)));
      if (offset + answer.items.length < answer.total) {
        results.append(button('下一批', () => search(offset + 20)));
      }
    } catch (err) {
      if (token === sequence) note.textContent = message(err);
    }
  }

  kind.onchange = () => search();
  term.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void search();
    }
  };
  put(
    panel,
    node('summary', '关联作品、日记和共同经历'),
    chosen,
    put(node('div', '', 'actions'), kind, term, button('查找关联', () => search())),
    note,
    results,
  );
  paint();
  return { panel, read: () => [...selected.keys()] };
}

function editor(item, call, saved, changed) {
  const form = node('form', '', 'stack qg-form');
  const title = box('text', item.title, 160);
  const created = box('date', item.created);
  title.required = true;
  const description = Object.assign(node('textarea'), {
    value: item.description,
    maxLength: 1024,
    rows: 3,
  });
  const kind = select(collections, item.collection, '作品状态');
  const category = box('text', item.category, 48);
  const source = box('text', item.source, 96);
  const model = box('text', item.model, 96);
  const tags = box('text', item.tags.join('，'), 820);
  const params = node('details');
  const inputs = {};
  params.append(node('summary', '可保留的生成参数'));
  const fields = node('div', '', 'qg-fields');
  params.append(fields);
  const maxByParam = { seed: 4294967295, steps: 1000, scale: 100 };
  for (const [name, display] of Object.entries(parameterNames)) {
    const input = box('number', String(item.parameters[name] ?? ''));
    inputs[name] = input;
    input.min = ['seed', 'scale'].includes(name) ? '0' : '1';
    input.step = name === 'scale' ? 'any' : '1';
    input.max = String(maxByParam[name] ?? 16384);
    fields.append(field(display, input));
  }
  const links = linkSelector(item, call, changed);
  const status = node('p', '', 'muted');
  status.setAttribute('role', 'status');
  const submit = Object.assign(node('button', '保存资料', 'qg-primary'), { type: 'submit' });
  put(
    form,
    put(
      node('div', '', 'qg-fields'),
      field('作品标题', title),
      field('创作日期', created),
      field('作品状态', kind),
      field('分类', category),
    ),
    field('作品说明', description),
    field('标签（用逗号分隔）', tags),
    put(node('div', '', 'qg-fields'), field('创作来源', source), field('生成模型', model)),
    params,
    links.panel,
    submit,
    status,
  );
  form.addEventListener('input', changed);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const snapshot = {
      title: title.value,
      created: created.value,
      collection: kind.value,
      category: category.value,
      description: description.value,
      tags: tags.value === item.tags.join('，')
        ? item.tags
        : tags.value.split(/[，,]/u).map((x) => x.trim()).filter(Boolean),
      source: source.value,
      model: model.value,
      parameters: Object.fromEntries(
        Object.entries(inputs)
          .filter(([, el]) => el.value !== '')
          .map(([k, el]) => [k, Number(el.value)]),
      ),
      relations: links.read(),
    };
    const previous = { ...item, relations: item.relations.map((x) => x.id) };
    const patch = Object.fromEntries(
      Object.entries(snapshot).filter(([k, v]) => (
        k === 'parameters'
          ? Object.keys(parameterNames).some((name) => v[name] !== previous[k][name])
          : JSON.stringify(v) !== JSON.stringify(previous[k])
      )),
    );
    if (!Object.keys(patch).length) {
      status.textContent = '没有需要保存的改动。';
      return;
    }
    submit.disabled = true;
    status.textContent = '正在保存…';
    try {
      const result = await call('save', { id: item.id, version: item.version, patch });
      saved(result.item);
    } catch (err) {
      status.textContent = message(err);
    } finally {
      submit.disabled = false;
    }
  };
  return form;
}

function portraitEditor(item, src, call, active) {
  const panel = node('details', '', 'qg-portrait-editor');
  const form = node('form', '', 'stack');
  const status = node('p', '', 'muted');
  status.setAttribute('role', 'status');
  panel.append(node('summary', '设为千星头像'), form, status);
  const img = Object.assign(node('img'), { src, alt: '圆形头像预览' });
  const range = (min, max, value) => Object.assign(node('input'), {
    type: 'range',
    min,
    max,
    value,
    step: 1,
  });
  const inputs = { zoom: range(100, 300, 100), x: range(0, 100, 50), y: range(0, 100, 50) };
  const crop = () => Object.fromEntries(
    Object.entries(inputs).map(([key, value]) => [key, Number(value.value)]),
  );
  const refresh = () => portraitCrop(img, crop());
  const adjust = (zoom, x, y) => {
    inputs.zoom.value = zoom;
    inputs.x.value = x;
    inputs.y.value = y;
    refresh();
  };
  let revision = null;
  let ready = false;
  const save = Object.assign(node('button', '保存为头像', 'qg-primary'), {
    type: 'submit',
    disabled: true,
  });
  put(
    form,
    put(node('div', '', 'qg-portrait-preview'), img),
    put(
      node('div', '', 'actions'),
      button('居中', () => adjust(100, 50, 50)),
      button('上半部', () => adjust(215, 50, 0)),
    ),
    field('缩放', inputs.zoom),
    field('水平位置', inputs.x),
    field('垂直位置', inputs.y),
    save,
  );
  form.oninput = refresh;
  panel.ontoggle = async () => {
    if (!panel.open || ready || !active()) return;
    try {
      const settings = await call('portrait');
      if (!active()) return;
      revision = settings.revision;
      ready = true;
      save.disabled = false;
      const old = settings.portrait;
      if (old?.id === item.id && old.ref === item.ref) adjust(old.zoom, old.x, old.y);
      status.textContent = '保存后应用到千星的对话与人格页；相册原图不变。';
    } catch (error) {
      status.textContent = message(error);
    }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!ready || !active()) return;
    save.disabled = true;
    try {
      const result = await call('portraitSave', {
        revision,
        selection: { id: item.id, ref: item.ref, ...crop() },
      });
      if (!active()) return;
      revision = result.revision;
      portraitChanged();
      status.textContent = '已设为千星头像。';
    } catch (error) {
      status.textContent = message(error);
      ready = false;
    } finally {
      if (active()) save.disabled = !ready;
    }
  };
  refresh();
  return panel;
}

/* ------------------------- gallery panel state + helpers ------------------ */

let ctxHolder = null; // kept for clarity; not used outside mountGalleryPanel

function galleryClear(ctx) {
  ctx.epoch++;
  ctx.controller?.abort();
  ctx.controller = new AbortController();
  for (const url of ctx.urls) URL.revokeObjectURL(url);
  ctx.urls = [];
  ctx.body.replaceChildren();
  ctx.info.textContent = '';
  return ctx.epoch;
}

function galleryReset(ctx) {
  galleryClear(ctx);
  ctx.player?.stop();
  ctx.player = null;
  ctx.loader = null;
  ctx.queue.replaceChildren();
  ctx.queue.hidden = true;
  ctx.session = null;
  ctx.query = null;
  ctx.page = null;
  ctx.root.replaceChildren();
}

const callApi = (ctx, action, data = {}) => ctx.api('gallery', {
  action,
  session: ctx.session,
  ...data,
});

function attachUrl(ctx, blob) {
  const url = URL.createObjectURL(blob);
  ctx.urls.push(url);
  return url;
}

function reportError(ctx, err, token) {
  if (token === ctx.epoch) ctx.info.textContent = message(err);
}

function favoriteButton(ctx, item, token, updated) {
  const star = button(item.favorite ? '★' : '☆', async () => {
    star.disabled = true;
    try {
      const result = await callApi(ctx, 'save', {
        id: item.id,
        version: item.version,
        patch: { favorite: !item.favorite },
      });
      if (ctx.epoch === token) updated(result.item);
    } catch (err) {
      reportError(ctx, err, token);
    } finally {
      star.disabled = false;
    }
  }, 'qg-star');
  star.setAttribute('aria-label', (item.favorite ? '取消收藏' : '收藏') + ' ' + item.title);
  star.setAttribute('aria-pressed', String(item.favorite));
  return star;
}

function listenActions(ctx, item) {
  return put(
    node('div', '', 'actions'),
    button('本机播放', () => ctx.player.play(item), 'qg-primary'),
    button('加入播放队列', () => ctx.player.enqueue(item)),
  );
}

async function paintOriginal(ctx, art, bytes, title, token, signal) {
  if (token !== ctx.epoch) return;
  const image = Object.assign(node('img'), { alt: title, src: attachUrl(ctx, bytes) });
  await image.decode();
  if (token !== ctx.epoch) return;
  const dialog = node('dialog', '', 'qg-overlay');
  const close = button('返回详情', () => dialog.close());
  const zoom = button('', () => dialog.showModal(), 'qg-zoom');
  zoom.setAttribute('aria-label', '放大查看 ' + title);
  zoom.append(image);
  dialog.setAttribute('aria-label', '放大查看');
  put(dialog, put(node('div', '', 'section-line'), node('strong', title), close), image.cloneNode());
  signal.addEventListener('abort', () => dialog.close(), { once: true });
  art.replaceChildren(zoom, dialog);
  return image.src;
}

function bindNavigation(ctx, { token, signal, arrows, guard, back, index }) {
  const position = ctx.page.offset + index;
  const move = async (offset) => {
    if (offset < 0 || offset >= ctx.page.total || !guard()) return;
    try {
      const nextPage = Math.floor(offset / pageSize) * pageSize;
      if (nextPage !== ctx.page.offset) {
        const list = await callApi(ctx, 'list', { query: { ...ctx.query, offset: nextPage } });
        if (ctx.epoch !== token) return;
        ctx.page = list;
        ctx.query.offset = nextPage;
      }
      const next = ctx.page.items[offset - nextPage];
      if (next) void showItem(ctx, next.id, offset - nextPage);
      else void browseGallery(ctx);
    } catch (err) {
      reportError(ctx, err, token);
    }
  };
  const prev = button('上一件', () => move(position - 1));
  const next = button('下一件', () => move(position + 1));
  prev.disabled = position <= 0;
  next.disabled = position + 1 >= ctx.page.total;
  arrows.append(prev, hint((position + 1) + ' / ' + ctx.page.total), next);
  document.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.target.closest('dialog,form,input,select,textarea,audio')) {
      return;
    }
    if (e.key === 'ArrowLeft') prev.click();
    if (e.key === 'ArrowRight') next.click();
    if (e.key === 'Escape') back.click();
  }, { signal });
}

async function showItem(ctx, id, index) {
  const token = galleryClear(ctx);
  const { signal } = ctx.controller;
  ctx.info.textContent = '正在打开作品…';
  const back = button('返回相册', () => browseGallery(ctx));
  ctx.body.append(back);
  try {
    const { item } = await callApi(ctx, 'get', { id });
    if (ctx.epoch !== token) return;
    ctx.info.textContent = '';
    const panel = node('div', '', 'qg-detail');
    const art = node('div', '', 'qg-large');
    const meta = node('div', '', 'qg-meta');
    const nav = node('div', '', 'section-line');
    const arrows = node('div', '', 'actions');
    let dirty = false;
    const guard = () => !dirty || window.confirm('有尚未保存的改动，仍要离开这件作品吗？');
    back.onclick = () => {
      if (guard()) void browseGallery(ctx);
    };
    nav.append(back, arrows);
    if (index !== null) bindNavigation(ctx, { token, signal, arrows, guard, back, index });
    const labels = [collections[item.collection], item.category, dateLabel(item)]
      .filter(Boolean)
      .join(' · ');
    const edit = node('details');
    edit.append(node('summary', '编辑资料与关联'));
    const star = favoriteButton(ctx, item, token, (updated) => showItem(ctx, updated.id, index));
    put(meta, put(node('div', '', 'section-line'), node('h2', item.title), star), hint(labels));
    if (item.description) meta.append(node('p', item.description, 'qg-body'));
    if (item.tags.length) meta.append(node('p', item.tags.map((t) => '#' + t).join('  '), 'qg-tags'));
    if (item.source || item.model) {
      meta.append(node('p', [item.source, item.model].filter(Boolean).join(' · ')));
    }
    const settings = Object.entries(item.parameters)
      .map(([key, value]) => parameterNames[key] + ' ' + value)
      .join(' · ');
    if (settings) meta.append(node('p', settings, 'muted'));
    if (item.saved && item.created) meta.append(node('p', '旧相册收录日期：' + item.saved, 'muted'));
    if (item.relations.length) {
      const list = node('div', '', 'actions');
      for (const link of item.relations) {
        const title = relationKinds[link.kind] + ' · ' + link.title;
        list.append(
          link.kind === 'art'
            ? button(title, () => {
              if (guard()) void showItem(ctx, link.id, null);
            })
            : hint(title),
        );
      }
      meta.append(list);
    }
    const call = (action, data) => callApi(ctx, action, data);
    edit.append(editor(
      item,
      call,
      (updated) => {
        if (token === ctx.epoch) void showItem(ctx, updated.id, index);
      },
      () => {
        dirty = true;
        star.disabled = true;
      },
    ));
    const sources = put(
      node('details'),
      node('summary', '原始来源 · ' + item.fileCount + ' 处'),
      ...item.files.map((f) => node('p', f.source + ' / ' + f.name, 'muted')),
    );
    if (item.fileCount > item.files.length) {
      sources.append(hint('先显示 40 处，所有原始引用仍在本机资产库中。'));
    }
    meta.append(edit, sources);
    if (item.kind === 'audio') put(art, node('span', '♫', 'qg-note-icon'), listenActions(ctx, item));
    panel.append(art, meta);
    ctx.body.replaceChildren(nav, panel);
    back.focus({ preventScroll: true });
    nav.scrollIntoView({ block: 'start' });
    if (item.kind === 'image') {
      art.textContent = '载入原图…';
      try {
        const bytes = ctx.loader.take(item) ?? await media(ctx.session, item, signal);
        const src = await paintOriginal(ctx, art, bytes, item.title, token, signal);
        if (src && item.size <= 6 * MB && token === ctx.epoch) {
          meta.insertBefore(portraitEditor(item, src, call, () => token === ctx.epoch), edit);
        }
      } catch (err) {
        if (token === ctx.epoch) art.textContent = message(err) || '图片解码失败。';
      }
    }
  } catch (err) {
    reportError(ctx, err, token);
  }
}

function makeFilters(ctx) {
  const query = ctx.query;
  const page = ctx.page;
  const form = node('form', '', 'qg-filters');
  const text = box('search', query.search);
  text.placeholder = '标题、说明、模型或标签';
  text.setAttribute('aria-label', '搜索相册');
  const submit = Object.assign(node('button', '搜索', 'qg-primary'), { type: 'submit' });
  const favorite = button('只看收藏', () => {
    query.favorite = !query.favorite;
    apply();
  });
  favorite.setAttribute('aria-pressed', String(query.favorite));
  const categoryOptions = Object.fromEntries([
    ['', '全部分类'],
    ...[...new Set([...page.categories, query.category].filter(Boolean))].map((k) => [k, k]),
  ]);
  const fields = {
    kind: select({ '': '全部类型', image: '图片', audio: '音频' }, query.kind, '媒体类型'),
    collection: select({ '': '全部状态', ...collections }, query.collection, '作品状态'),
    category: select(categoryOptions, query.category, '筛选分类'),
    sort: select({ desc: '最新在前', asc: '最早在前' }, query.sort, '时间排序'),
  };
  function apply() {
    query.search = text.value;
    query.offset = 0;
    for (const [key, input] of Object.entries(fields)) {
      query[key] = input.value;
    }
    void browseGallery(ctx);
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    apply();
  };
  for (const input of Object.values(fields)) input.onchange = apply;
  fields.category.hidden = !page.categories.length && !query.category;
  put(form, put(node('div', '', 'qg-search'), text, submit), ...Object.values(fields), favorite);
  return form;
}

function makePager(ctx) {
  const pager = node('div', '', 'actions qg-pager');
  const turn = (delta) => {
    ctx.query.offset += delta;
    void browseGallery(ctx);
    ctx.root.scrollIntoView({ block: 'start' });
  };
  const previous = button('上一页', () => turn(-pageSize));
  const next = button('下一页', () => turn(pageSize));
  previous.disabled = !ctx.query.offset;
  next.disabled = ctx.query.offset + pageSize >= ctx.page.total;
  pager.append(
    previous,
    hint((ctx.query.offset / pageSize + 1) + ' / ' + Math.ceil(ctx.page.total / pageSize)),
    next,
  );
  return pager;
}

function paintGrid(ctx, token, signal) {
  let month = null;
  let grid;
  const cards = new Map();
  ctx.page.items.forEach((item, i) => {
    const label = (item.created || item.saved).slice(0, 7) || '日期未填';
    if (label !== month) {
      month = label;
      grid = node('div', '', 'qg-grid');
      const heading = label === '日期未填' ? label : label.replace('-', ' 年 ') + ' 月';
      ctx.body.append(node('h3', heading, 'qg-month'), grid);
    }
    const card = node('article', '', 'qg-card');
    const preview = button('', () => showItem(ctx, item.id, i), 'qg-preview');
    preview.setAttribute('aria-label', '查看 ' + item.title);
    if (item.kind === 'image') cards.set(preview, item);
    else preview.append(node('span', '♫', 'qg-note-icon'));
    const title = button(item.title, () => showItem(ctx, item.id, i), 'qg-title');
    const star = favoriteButton(ctx, item, token, () => browseGallery(ctx));
    const captionMeta = [
      item.collection !== 'ordinary' ? collections[item.collection] : '',
      item.category,
      item.kind === 'audio' ? '音频' : '',
      dateLabel(item),
    ].filter(Boolean).join(' · ');
    const tail = put(
      node('div', '', 'qg-caption'),
      put(node('div', '', 'qg-line'), title, star),
      hint(captionMeta),
    );
    card.append(preview, tail);
    grid.append(card);
  });
  watchImages(
    cards,
    (item) => ctx.loader.preview(item, ctx.session, signal),
    (blob) => attachUrl(ctx, blob),
    signal,
  );
}

async function browseGallery(ctx) {
  const token = galleryClear(ctx);
  const { signal } = ctx.controller;
  ctx.loader.clearOriginals();
  ctx.info.textContent = '正在读取作品目录…';
  try {
    const data = await callApi(ctx, 'list', { query: ctx.query });
    if (token !== ctx.epoch) return;
    ctx.page = data;
    if (ctx.session === null) {
      ctx.session = data.session;
      ctx.player = createPlayer(ctx.queue, ctx.session);
    }
    if (ctx.query.offset >= ctx.page.total && ctx.query.offset) {
      ctx.query.offset = Math.max(0, Math.floor((ctx.page.total - 1) / pageSize) * pageSize);
      return browseGallery(ctx);
    }
    ctx.info.textContent = ctx.page.warnings
      ? '有 ' + ctx.page.warnings + ' 份历史说明无法匹配或解析。原始文件没有改动。'
      : '';
    ctx.body.append(makeFilters(ctx));
    const count = put(
      node('div', '', 'section-line qg-count'),
      hint('共 ' + ctx.page.total + ' 件 · 按北京时间排列'),
      button('刷新', () => browseGallery(ctx)),
    );
    ctx.body.append(count);
    if (!ctx.page.total) {
      const filtered = ctx.query.search
        || ctx.query.favorite
        || ctx.query.collection
        || ctx.query.category
        || ctx.query.kind;
      const empty = node('div', '', 'qg-empty');
      empty.append(node(
        'p',
        filtered ? '没有符合这些条件的作品。' : '还没有作品。可从「资料管理」选择图片、音频和配套说明。',
      ));
      empty.append(
        filtered
          ? button('清除筛选', () => {
            ctx.query = initialQuery();
            void browseGallery(ctx);
          })
          : button('选择资料夹', () => document.querySelector('nav [data-tab="move"]').click()),
      );
      ctx.body.append(empty);
      return;
    }
    paintGrid(ctx, token, signal);
    if (ctx.page.total > pageSize) ctx.body.append(makePager(ctx));
  } catch (err) {
    reportError(ctx, err, token);
    if (token === ctx.epoch) ctx.body.append(button('重新打开相册', () => openGallery(ctx)));
  }
}

async function openGallery(ctx, artwork) {
  galleryReset(ctx);
  ctx.root.append(ctx.queue, ctx.info, ctx.body);
  if (!artwork) {
    ctx.loader = createThumbnails();
    ctx.query = initialQuery();
    await browseGallery(ctx);
    return;
  }
  const token = galleryClear(ctx);
  const { signal } = ctx.controller;
  const title = '相册原图';
  const art = node('div', '', 'qg-large');
  const navAction = artwork.session
    ? button('返回千星对话', () => {
      window.top.location.assign('/#chat');
    })
    : button('返回相册', () => {
      location.hash = 'gallery';
    });
  ctx.body.append(put(node('div', '', 'section-line'), node('h3', title), navAction), art);
  ctx.info.textContent = '正在读取这件作品…';
  try {
    const current = await callApi(ctx, 'locate');
    if (token !== ctx.epoch) return;
    if (artwork.session && artwork.session !== current.session) {
      throw Error('会话已切换，请从原对话重新打开这件作品。');
    }
    const bytes = await media(current.session, { id: artwork.id, ref: artwork.ref, mime: 'image/png' }, signal);
    await paintOriginal(ctx, art, bytes, title, token, signal);
    if (token === ctx.epoch) ctx.info.textContent = '';
  } catch (error) {
    reportError(ctx, error, token);
  }
}

export function mountGalleryPanel(api) {
  const root = document.getElementById('gallery-panel');
  const body = node('div');
  const info = node('p', '', 'qg-note');
  const queue = node('section', '', 'panel qg-player');
  info.setAttribute('role', 'status');
  queue.setAttribute('aria-label', '本机播放队列');
  const ctx = {
    api,
    root,
    body,
    info,
    queue,
    epoch: 0,
    controller: null,
    urls: [],
    player: null,
    loader: null,
    session: null,
    query: null,
    page: null,
  };
  const reset = () => galleryReset(ctx);
  window.addEventListener('pagehide', reset);
  return { open: (artwork) => openGallery(ctx, artwork), reset };
}
