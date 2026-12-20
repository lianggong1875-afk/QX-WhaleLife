/** Actual installed assets page: one save, a returning shelf, and a late private preview. */
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';

export async function verifyNotebookPanel({ cdp, evaluate, expect, ws, url, cookie }) {
  const endpoint = url + '/plugins/qx-life/assets-state';
  const headers = { Cookie: cookie, 'Content-Type': 'application/json' };
  const current = await (await fetch(url + '/api/session/current', { headers })).json();
  const originalTitle = '合成旧信';
  const updatedTitle = '已更新的合成信';
  const secondTitle = '合成续信';
  const writes = [];
  let onConfirm;
  const observe = raw => {
    const { method, params } = JSON.parse(String(raw));
    if (method === 'Page.javascriptDialogOpening' && params.type === 'confirm') {
      onConfirm?.(cdp('Page.handleJavaScriptDialog', { accept: true }));
    }
    const request = params?.request;
    if (method === 'Network.requestWillBeSent' && request?.url === endpoint && request.postData) {
      const call = JSON.parse(request.postData);
      if (call.action === 'notebookWrite' && call.change.action === 'create') writes.push(call.change.title);
    }
  };
  const post = async (action, payload) => {
    const response = await fetch(endpoint, {
      method: 'POST', headers, body: JSON.stringify({ session: current.id, action, ...payload }),
    });
    assert.equal(response.status, 200, action);
    return response.json();
  };
  const dom = expression => "(q => (" + expression + "))(s => document.querySelector(s))";
  const read = expression => evaluate(dom(expression));
  const see = expression => expect(dom(expression));
  const click = selector => read('q(' + JSON.stringify(selector) + ').click()');
  const shows = title => "q('#book-items').textContent.includes(" + JSON.stringify(title) + ")";
  const shelfOpen = "q('[data-panel=notebook]')?.hidden === false && " +
    "q('[data-book=letter]')?.getAttribute('aria-pressed') === 'true'";
  const previewEmpty = "!q('#book-dialog').open && !q('#book-preview').textContent";
  const save = async (title, text) => {
    await read("q('#book-title').value = " + JSON.stringify(title) + ", q('#book-body').value = " +
      JSON.stringify(text) + ", q('#book-save').click()");
    await see(shows(title) + " && !q('#book-save').disabled");
  };
  const leave = async () => {
    await click('nav [data-tab=today]');
    await see("q('[data-panel=notebook]').hidden && !q('#book-items').textContent && !q('#book-title').value && " +
      previewEmpty);
  };
  const reopen = async title => {
    await click('nav [data-tab=notebook]');
    await see(shelfOpen + " && " + shows(title));
  };

  // Preserve the real host response; only reorder its delivery to the page.
  const hold = action => evaluate(`{
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const request = args[0] === './assets-state' && JSON.parse(args[1].body);
      const response = await originalFetch(...args);
      if ((request?.change?.action ?? request?.action) !== ${JSON.stringify(action)}) return response;
      window.fetch = originalFetch;
      const body = await response.json();
      response.json = async () => body;
      await new Promise(release => { window.releaseNotebook = release; });
      return response;
    };
  }`);
  const release = async () => {
    const result = await cdp('Runtime.evaluate', {
      expression: 'window.releaseNotebook(); delete window.releaseNotebook; ' +
        'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))', awaitPromise: true,
    });
    assert.equal(result.exceptionDetails, undefined);
  };
  async function openPreview() {
    const confirmed = new Promise(resolve => { onConfirm = resolve; });
    await Promise.all([
      read("Array.from(q('#book-items').querySelectorAll('button')).find(b => b.textContent === '本机分享预览').click()"),
      Promise.race([confirmed, delay(5000, undefined, { ref: false }).then(() => {
        throw Error('The local preview did not ask for the existing confirmation');
      })]),
    ]);
    onConfirm = null;
  }

  await cdp('Page.enable');
  ws.on('message', observe);
  try {
    await cdp('Page.navigate', { url: url + '/plugins/qx-life/assets.html#letters' });
    await see(shelfOpen + " && q('#book-items').textContent.includes('这里还没有记录')");
    await save(originalTitle, '合成正文，不对外发送。');
    const { items: [letter] } = await post('notebook', { query: { kind: 'letter' } });

    await hold('notebook');
    await click('[data-book=letter]');
    await see("typeof window.releaseNotebook === 'function'");
    await leave();
    await post('notebookWrite', {
      change: { action: 'edit', id: letter.id, rev: letter.rev, title: updatedTitle, body: '已更新的合成正文。' },
    });
    await reopen(updatedTitle);
    await release();
    assert.equal(await read(shows(updatedTitle) + ' && !(' + shows(originalTitle) + ')'), true, 'old shelf read');

    await hold('share');
    await openPreview();
    await see("typeof window.releaseNotebook === 'function'");
    await leave();
    await reopen(updatedTitle);
    await release();
    assert.equal(await read(previewEmpty), true, 'a preview from the previous visit must stay closed');
    await openPreview();
    await see("q('#book-dialog').open && q('#book-preview').textContent.includes('已更新的合成正文。')");
    await click('#book-dialog-close');
    await see(previewEmpty);

    await save(secondTitle, '重复打开标签后仍只提交一次。');
    assert.deepEqual(writes, [originalTitle, secondTitle]);
    const { items } = await post('notebook', { query: { kind: 'letter' } });
    assert.deepEqual(items.map(item => item.title).sort(), [updatedTitle, secondTitle].sort());
  } finally {
    ws.off('message', observe);
  }
}
