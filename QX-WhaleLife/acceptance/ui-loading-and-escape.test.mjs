/** 浏览器 UI 回归测试：覆盖星图属性转义、首屏加载失败占位恢复、QQ 非 JSON/按钮解锁与头像频道清理。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function createClassList() {
  const names = new Set();
  return {
    add: (...items) => items.forEach((item) => names.add(item)),
    remove: (...items) => items.forEach((item) => names.delete(item)),
    contains: (item) => names.has(item),
    toggle: (item, force) => {
      const next = force === undefined ? !names.has(item) : Boolean(force);
      if (next) names.add(item);
      else names.delete(item);
      return next;
    },
  };
}

function createCanvasContext() {
  const gradient = { addColorStop() {} };
  return new Proxy({}, {
    get(_target, prop) {
      if (prop === 'createRadialGradient' || prop === 'createLinearGradient') {
        return () => gradient;
      }
      if (prop === 'measureText') return () => ({ width: 20 });
      return () => {};
    },
  });
}

class FakeElement {
  constructor(tag = 'div', id = '') {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.type = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.inert = false;
    this.open = false;
    this.required = false;
    this.readOnly = false;
    this.tabIndex = 0;
    this.src = '';
    this.href = '';
    this.title = '';
    this.alt = '';
    this.className = '';
    this.textContent = '';
    this.innerHTML = '';
    this.max = 1;
    this.width = 128;
    this.height = 128;
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.clientHeight = 0;
    this.offsetWidth = 100;
    this.offsetHeight = 40;
    this.readyState = 0;
    this.error = null;
    this.isConnected = true;
    this.paused = true;
    this.muted = true;
    this.currentTime = 0;
    this.videoWidth = 640;
    this.videoHeight = 360;
    this.dataset = {};
    this.files = [];
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.classList = createClassList();
    this.style = {
      setProperty() {},
      removeProperty() {},
      overflow: '',
      borderRadius: '',
    };
    this.content = { cloneNode: () => new FakeElement('svg') };
    this._formFields = new Map();
    this.elements = new Proxy({}, {
      get: (_target, prop) => {
        if (typeof prop !== 'string') return undefined;
        if (!this._formFields.has(prop)) {
          const field = new FakeElement('input');
          field.name = prop;
          this._formFields.set(prop, field);
        }
        return this._formFields.get(prop);
      },
    });
  }

  get firstChild() { return this.children[0] ?? null; }
  get firstElementChild() { return this.children[0] ?? null; }
  get childElementCount() { return this.children.length; }
  get options() { return this.children; }
  get selectedOptions() {
    const matched = this.children.find((item) => item.value === this.value);
    return matched ? [matched] : [];
  }

  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  hasAttribute(name) { return this.attributes.has(name); }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(handler);
  }
  removeEventListener(type, handler) { this.listeners.get(type)?.delete(handler); }
  dispatchEvent(event) {
    for (const handler of [...(this.listeners.get(event.type) ?? [])]) handler(event);
    return true;
  }

  append(...items) {
    for (const item of items) {
      if (item && typeof item === 'object' && Array.isArray(item._fragmentChildren)) {
        this.children.push(...item._fragmentChildren);
      } else if (item && typeof item === 'object') {
        this.children.push(item);
      }
    }
  }
  prepend(...items) { this.children.unshift(...items); }
  after() {}
  remove() {}
  replaceChildren(...items) {
    this.children = [];
    this.append(...items);
  }

  querySelector(selector) {
    if (!this._scoped) this._scoped = new Map();
    if (!this._scoped.has(selector)) this._scoped.set(selector, new FakeElement('div'));
    return this._scoped.get(selector);
  }
  querySelectorAll() { return []; }
  closest() { return new FakeElement('div'); }
  contains() { return false; }
  focus() {}
  blur() {}
  click() { this.onclick?.({ preventDefault() {} }); }
  scrollIntoView() {}
  reset() {}
  select() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
  reportValidity() { return true; }
  getBoundingClientRect() { return { left: 0, right: 0, top: 700, bottom: 740, width: 0, height: 40 }; }
  getContext() { return createCanvasContext(); }
  pause() { this.paused = true; }
  play() { this.paused = false; return Promise.resolve(); }
  load() {}
}

class FakeOption extends FakeElement {
  constructor(text = '', value = '', _defaultSelected = false, selected = false) {
    super('option');
    this.textContent = String(text);
    this.value = String(value);
    this.selected = Boolean(selected);
  }
}

class FakeFormData {
  constructor(form) {
    this._entries = [];
    if (form?._formFields) {
      for (const [name, field] of form._formFields.entries()) {
        this._entries.push([name, field.value ?? '']);
      }
    }
  }
  [Symbol.iterator]() { return this._entries[Symbol.iterator](); }
}

function createDomEnvironment({ initialText = {}, selectors = {}, hash = '' } = {}) {
  const byId = new Map();
  const bySelector = new Map(Object.entries(selectors));
  const docListeners = new Map();
  const winListeners = new Map();

  const getById = (id) => {
    if (!byId.has(id)) {
      const el = new FakeElement('div', id);
      if (Object.hasOwn(initialText, id)) el.textContent = initialText[id];
      byId.set(id, el);
    }
    return byId.get(id);
  };

  for (const [id, text] of Object.entries(initialText)) {
    getById(id).textContent = text;
  }

  const document = {
    hidden: false,
    activeElement: null,
    body: new FakeElement('body'),
    getElementById: getById,
    querySelector(selector) {
      if (selector.startsWith('#') && !/[\s.[>:]/.test(selector)) {
        return getById(selector.slice(1));
      }
      if (!bySelector.has(selector)) bySelector.set(selector, new FakeElement('div'));
      return bySelector.get(selector);
    },
    querySelectorAll(selector) {
      const existing = bySelector.get('all:' + selector);
      return existing ?? [];
    },
    createElement(tag) { return new FakeElement(tag); },
    createDocumentFragment() {
      const fragment = {
        _fragmentChildren: [],
        append(...items) { this._fragmentChildren.push(...items); },
      };
      return fragment;
    },
    addEventListener(type, handler) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(handler);
    },
    removeEventListener(type, handler) { docListeners.get(type)?.delete(handler); },
    dispatchEvent(event) {
      for (const handler of [...(docListeners.get(event.type) ?? [])]) handler(event);
      return true;
    },
  };

  const window = {
    document,
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    location: { hash, search: '', origin: 'http://127.0.0.1' },
    scrollTo() {},
    confirm: () => true,
    prompt: () => '',
    matchMedia: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
    addEventListener(type, handler, options) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      const entry = { handler, once: Boolean(options?.once) };
      winListeners.get(type).add(entry);
    },
    dispatchEvent(event) {
      for (const entry of [...(winListeners.get(event.type) ?? [])]) {
        if (entry.once) winListeners.get(event.type).delete(entry);
        entry.handler(event);
      }
      return true;
    },
  };

  return { document, window, byId, getById };
}

async function withGlobals(overrides, run) {
  const saved = new Map();
  for (const [key, value] of Object.entries(overrides)) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      value,
      writable: true,
      configurable: true,
      enumerable: true,
    });
  }
  try {
    return await run();
  } finally {
    for (const [key, descriptor] of saved.entries()) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

const flushMicrotasks = async (turns = 8) => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 10));
};

test('starmap.js esc() escapes &, <, >, double and single quotes in HTML attributes', async () => {
  const source = readFileSync(join(ROOT, 'starmap', 'starmap.js'), 'utf8');
  const match = source.match(/function esc\(s\)\s*\{[\s\S]*?\n\}/u);
  assert.ok(match, 'starmap.js must define esc(s)');
  const esc = new Function(`${match[0]}; return esc;`)();
  assert.equal(
    esc(`a&b<c>d"e'f`),
    'a&amp;b&lt;c&gt;d&quot;e&#39;f',
  );

  // Also verify live panel.innerHTML attribute interpolation through real starmap.js.
  const dom = createDomEnvironment();
  dom.getById('worldSelect').value = 'local';
  const payload = {
    world: 'local',
    worlds: [{ id: 'local', name: '本机私聊与笔记' }],
    persona: { name: `千星"<'&>`, role: '测试', summary: '', traits: [] },
    memory: [
      { id: 'mem-1', title: '主节点', text: '正文', ref: 'r1' },
      { id: 'mem-field', title: '星野节点', text: '星野', ref: 'rf' },
      { id: `bad" onclick="evil('x')`, title: `邻点<script>&'`, text: '邻点正文', ref: 'r2' },
    ],
    diary: [],
    wiki: [],
    notes: [],
    pagination: { nextOffsets: { memory: null, diary: null, wiki: null, notes: null } },
  };
  await withGlobals({
    window: dom.window,
    document: dom.document,
    location: dom.window.location,
    Option: FakeOption,
    requestAnimationFrame: () => 1,
    fetch: async () => ({ ok: true, status: 200, json: async () => payload }),
  }, async () => {
    await import(pathToFileURL(join(ROOT, 'starmap', 'starmap.js')).href);
    await flushMicrotasks();
    dom.window.StarMap.select('mem-1');
    const html = dom.getById('panel').innerHTML;
    assert.match(html, /data-id="bad&quot; onclick=&quot;evil\(&#39;x&#39;\)"/u);
    assert.equal(html.includes('onclick="evil'), false, 'attribute quote breakout must be impossible');
    assert.match(html, /邻点&lt;script&gt;&amp;&#39;/u);
    dom.window.dispatchEvent(new Event('pagehide'));
  });
});

test('life.js clears initial loading placeholders on failure without wiping loaded data later', async () => {
  const dom = createDomEnvironment({
    initialText: {
      day: '正在同步时间',
      mode: '正在连接',
      'current-state': '等待同步',
      current: '正在打开生活档案…',
    },
  });
  let mode = 'fail-initial';
  const requests = [];
  const sampleWorld = {
    session: 'web_11111111111111111111111111111111',
    world: {
      now: Date.parse('2026-12-25T09:00:00+08:00'),
      timeZone: 'Asia/Shanghai',
      state: 'available',
      nextAt: null,
      activities: [],
      events: [],
      diaries: [],
      policy: { rev: 1, paused: false, quietStart: '23:00', quietEnd: '07:00' },
    },
    scheduler: { state: 'idle', nextRunAt: null, lastFailure: null },
  };
  await withGlobals({
    window: dom.window,
    document: dom.document,
    location: dom.window.location,
    Option: FakeOption,
    fetch: async (_, options) => {
      if (options?.body) requests.push(JSON.parse(options.body));
      if (mode === 'fail-initial') {
        return { ok: false, status: 503, json: async () => ({ error: '本机服务暂时不可用' }) };
      }
      if (mode === 'succeed') {
        return { ok: true, status: 200, json: async () => sampleWorld };
      }
      return { ok: false, status: 500, json: async () => ({ error: '后续刷新失败' }) };
    },
  }, async () => {
    try {
      await import(pathToFileURL(join(ROOT, 'native-life', 'life.js')).href);
      await flushMicrotasks();

      // 1) Initial failure must replace stuck loading placeholders.
      assert.notEqual(dom.getById('day').textContent, '正在同步时间');
      assert.notEqual(dom.getById('current-state').textContent, '等待同步');
      assert.notEqual(dom.getById('current').textContent, '正在打开生活档案…');
      assert.equal(dom.getById('mode').textContent, '请检查连接或操作');
      assert.equal(dom.getById('feedback').textContent, '本机服务暂时不可用');

      // 2) Subsequent refresh succeeds and renders live snapshot.
      mode = 'succeed';
      dom.getById('refresh').click();
      await flushMicrotasks();
      const loadedDay = dom.getById('day').textContent;
      const loadedCurrent = dom.getById('current').textContent;
      assert.match(loadedDay, /12月25日/u);
      assert.equal(loadedCurrent, '现在没有到期约定');
      assert.equal(dom.getById('mode').textContent, '本机生活');

      // A poll may observe a new session while the form is still open.
      const original = sampleWorld.session;
      dom.getById('new-plan').click();
      sampleWorld.session = 'web_' + '2'.repeat(32);
      dom.getById('refresh').click();
      await flushMicrotasks();
      dom.getById('plan-title').value = 'synthetic';
      dom.getById('plan-next-action').value = 'remind';
      dom.getById('plan-form').onsubmit({ preventDefault() {} });
      await flushMicrotasks();
      assert.equal(requests.find(row => row.action === 'plan')?.session, original);

      // 3) Later refresh failure must preserve already-rendered live data.
      mode = 'fail-later';
      dom.getById('refresh').click();
      await flushMicrotasks();
      assert.equal(dom.getById('day').textContent, loadedDay);
      assert.equal(dom.getById('current').textContent, loadedCurrent);
      assert.equal(dom.getById('current-state').textContent, '等待');
      assert.equal(dom.getById('feedback').textContent, '后续刷新失败');
      assert.equal(dom.getById('mode').textContent, '请检查连接或操作');
    } finally {
      dom.window.dispatchEvent(new Event('pagehide'));
    }
  });
});

test('assets.js clears initial placeholders on failure and preserves rendered state later', async () => {
  const dom = createDomEnvironment({
    initialText: {
      'today-state': '等待本机状态',
      'memory-state': '正在核对记忆',
      'assets-inventory': '正在查看作品',
      'world-source': '正在读取小屋存档…',
    },
  });
  let mode = 'fail-initial';
  const snapshot = {
    session: 'web_22222222222222222222222222222222',
    life: { state: 'available', pending: [] },
    memory: { paused: false, active: 7, total: 10, pending: 1 },
    assets: { 条目: 5, 图片: 2, 声音: 1, 文本与结构化资料: 2 },
    previousIdeas: [],
    batches: [],
    world: {
      worldId: 'home-1',
      mode: 'native',
      worlds: [{ id: 'home-1', name: '千星小屋' }],
      canCreate: false,
      places: { garden: '菜圃', kitchen: '厨房', line: '晾衣绳' },
      inventory: [],
      furniture: [],
      history: [],
      issues: [],
      cottage: {
        at: 'garden',
        placeName: '菜圃',
        since: '2026-12-25T00:00:00Z',
        light: 'day',
        weather: { kind: 'sunny' },
        crop: null,
        pot: null,
        laundry: null,
        clockBehind: false,
      },
    },
  };
  await withGlobals({
    window: dom.window,
    document: dom.document,
    location: dom.window.location,
    history: { replaceState() {} },
    navigator: {},
    Option: FakeOption,
    fetch: async () => {
      if (mode === 'fail-initial') {
        return { ok: false, status: 500, json: async () => ({ error: '初始化读取失败' }) };
      }
      if (mode === 'succeed') {
        return { ok: true, status: 200, json: async () => snapshot };
      }
      return { ok: false, status: 503, json: async () => ({ error: '后续网络抖动' }) };
    },
  }, async () => {
    await import(pathToFileURL(join(ROOT, 'native-life', 'assets.js')).href);
    await flushMicrotasks();

    // 1) Initial load failure updates all stuck placeholders cleanly.
    assert.notEqual(dom.getById('today-state').textContent, '等待本机状态');
    assert.notEqual(dom.getById('memory-state').textContent, '正在核对记忆');
    assert.notEqual(dom.getById('assets-inventory').textContent, '正在查看作品');
    assert.notEqual(dom.getById('world-source').textContent, '正在读取小屋存档…');
    assert.equal(dom.getById('status').textContent, '初始化读取失败');

    // 2) Subsequent refresh succeeds and renders live state.
    mode = 'succeed';
    dom.getById('refresh').click();
    await flushMicrotasks();
    assert.equal(dom.getById('today-state').textContent, '生活进行中');
    assert.equal(dom.getById('memory-state').textContent, '7 条可用于对话');
    assert.equal(dom.getById('assets-inventory').textContent, '5 项在家');
    assert.equal(dom.getById('world-source').textContent, '本机建立的存档');

    // 3) Later refresh failure preserves already-rendered snapshot data.
    mode = 'fail-later';
    dom.getById('refresh').click();
    await flushMicrotasks();
    assert.equal(dom.getById('today-state').textContent, '生活进行中');
    assert.equal(dom.getById('memory-state').textContent, '7 条可用于对话');
    assert.equal(dom.getById('assets-inventory').textContent, '5 项在家');
    assert.equal(dom.getById('world-source').textContent, '本机建立的存档');
    assert.equal(dom.getById('status').textContent, '后续网络抖动');
    dom.window.dispatchEvent(new Event('pagehide'));
  });
});

test('qq.js handles initial non-409/non-JSON failures cleanly and always restores disabled buttons', async () => {
  const dom = createDomEnvironment({
    initialText: { state: '读取中' },
  });
  let fetchHandler = async () => ({
    ok: false,
    status: 502,
    json: async () => { throw new SyntaxError("Unexpected token '<', \"<html>502\" is not valid JSON"); },
  });

  const locatedPayload = {
    session: 'web_33333333333333333333333333333333',
    connection: 'conn-1',
    state: 'ready',
    rooms: [{ key: 'private:10001', count: 1, mode: 'reply', name: '千夏' }],
    paused: false,
    talking: true,
    remaining: 10,
    keepHistory: true,
    dialogue: {
      id: 'model-a',
      status: 'active',
      current: { name: 'Model A', requested: 'model-a' },
      choices: [
        { id: 'model-a', name: 'Model A', version: '1' },
        { id: 'model-b', name: 'Model B', version: '2' },
      ],
    },
  };

  await withGlobals({
    window: dom.window,
    document: dom.document,
    location: dom.window.location,
    matchMedia: dom.window.matchMedia,
    Option: FakeOption,
    FormData: FakeFormData,
    fetch: async (...args) => fetchHandler(...args),
  }, async () => {
    await import(pathToFileURL(join(ROOT, 'native-life', 'qq.js')).href);
    await flushMicrotasks();

    // 1) Non-JSON 502 on initial locate updates #state and shows readable error instead of SyntaxError.
    assert.equal(dom.getById('state').textContent, '读取失败');
    assert.match(dom.getById('error').textContent, /HTTP 502/u);
    assert.equal(dom.getById('error').textContent.includes('Unexpected token'), false);
    assert.equal(dom.getById('notice').hidden, false);
    assert.equal(dom.getById('retry').hidden, false);

    // 2) Malformed non-JSON on HTTP 200 also produces a readable format error.
    fetchHandler = async () => ({
      ok: true,
      status: 200,
      json: async () => { throw new SyntaxError("Unexpected token '<'"); },
    });
    dom.getById('retry').click();
    await flushMicrotasks();
    assert.equal(dom.getById('state').textContent, '读取失败');
    assert.match(dom.getById('error').textContent, /返回格式异常/u);

    // 3) Network error and 403 JSON error on initial locate both keep #state out of 读取中.
    fetchHandler = async () => { throw new TypeError('Failed to fetch'); };
    dom.getById('retry').click();
    await flushMicrotasks();
    assert.equal(dom.getById('state').textContent, '读取失败');
    assert.equal(dom.getById('error').textContent, 'Failed to fetch');

    fetchHandler = async () => ({
      ok: false,
      status: 403,
      json: async () => ({ error: '当前会话无权访问' }),
    });
    dom.getById('retry').click();
    await flushMicrotasks();
    assert.equal(dom.getById('state').textContent, '读取失败');
    assert.equal(dom.getById('error').textContent, '当前会话无权访问');

    // 4) Recovery via retry loads session & state; later non-locate failure preserves #state.
    fetchHandler = async () => ({
      ok: true,
      status: 200,
      json: async () => locatedPayload,
    });
    dom.getById('retry').click();
    await flushMicrotasks();
    assert.equal(dom.getById('state').textContent, '已连接');
    assert.equal(dom.getById('notice').hidden, true);

    // Switch to settings view so #private-model gets populated with choices.
    dom.getById('show-settings').click();
    await flushMicrotasks();

    // 5) applyModel button must not remain permanently disabled when switch-model fails,
    // and stays disabled once switch succeeds and matches active dialogue.id.
    const modelSelect = dom.getById('private-model-select');
    const applyButton = dom.getById('private-model-apply');
    modelSelect.value = 'model-b';
    modelSelect.onchange();
    assert.equal(applyButton.disabled, false);

    fetchHandler = async () => ({
      ok: false,
      status: 500,
      json: async () => ({ error: '切换失败' }),
    });
    await applyButton.onclick();
    assert.equal(applyButton.disabled, false, 'applyModel must re-enable after failed switch');
    assert.equal(dom.getById('state').textContent, '已连接', 'non-locate failure must keep existing #state');

    fetchHandler = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ...locatedPayload,
        dialogue: { ...locatedPayload.dialogue, id: 'model-b' },
      }),
    });
    await applyButton.onclick();
    assert.equal(applyButton.disabled, true, 'applyModel stays disabled after switching to active model');

    // 6) Action buttons restore disabled=false on failure or unexpected throw.
    const stopButton = dom.getById('stop');
    const pauseButton = dom.getById('pause');
    const reconnectButton = dom.getById('reconnect');
    const discoverButton = dom.getById('discover');
    const connectForm = dom.getById('connect');
    const submitButton = connectForm.querySelector('button.primary');

    fetchHandler = async () => ({ ok: false, status: 500, json: async () => ({ error: '临时错误' }) });
    await stopButton.onclick();
    assert.equal(stopButton.disabled, false);
    await pauseButton.onclick();
    assert.equal(pauseButton.disabled, false);
    await reconnectButton.onclick();
    assert.equal(reconnectButton.disabled, false);
    discoverButton.click();
    await flushMicrotasks();
    assert.equal(discoverButton.disabled, false);

    // Force an unexpected synchronous throw inside form.onsubmit to verify try/finally restoration.
    const prevFormData = globalThis.FormData;
    globalThis.FormData = class BrokenFormData {
      constructor() { throw new Error('unexpected form error'); }
    };
    try {
      await assert.rejects(() => connectForm.onsubmit({ preventDefault() {} }), /unexpected form error/);
      assert.equal(submitButton.disabled, false, 'form submit button must re-enable via finally');
    } finally {
      globalThis.FormData = prevFormData;
    }

    // Stop polling timers cleanly before test exits.
    dom.document.hidden = true;
    fetchHandler = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ...locatedPayload, connection: null, state: 'off', rooms: [] }),
    });
    await stopButton.onclick();
  });
});

test('portrait-ui.js closes BroadcastChannel on pagehide and guards repeated pagehide safely', async () => {
  const dom = createDomEnvironment();
  const opened = [];
  class FakeBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      this.closeCount = 0;
      opened.push(this);
    }
    postMessage() {}
    close() {
      this.closeCount++;
    }
  }

  await withGlobals({
    window: dom.window,
    document: dom.document,
    BroadcastChannel: FakeBroadcastChannel,
  }, async () => {
    const { mountNativePortrait } = await import(
      pathToFileURL(join(ROOT, 'native-life', 'portrait-ui.js')).href + '?case=pagehide'
    );
    const app = {
      authenticated: false,
      state: { page: 'chat', session: null, status: { persona: 'qx' } },
      content: dom.document.createElement('div'),
      toast() {},
    };
    mountNativePortrait(app);
    assert.equal(opened.length, 1);
    assert.equal(opened[0].name, 'qx-private-portrait');
    assert.equal(typeof opened[0].onmessage, 'function');
    assert.equal(opened[0].closeCount, 0);

    dom.window.dispatchEvent(new Event('pagehide'));
    assert.equal(opened[0].closeCount, 1);
    assert.equal(opened[0].onmessage, null);

    // Repeated pagehide must be a safe no-op.
    assert.doesNotThrow(() => dom.window.dispatchEvent(new Event('pagehide')));
    assert.equal(opened[0].closeCount, 1);
  });
});
