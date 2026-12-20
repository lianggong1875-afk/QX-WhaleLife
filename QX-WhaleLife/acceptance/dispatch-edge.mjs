/** On the paired native host, exercise the actual controls with two disposable desktop sessions and no DSH worker. */
import assert from 'node:assert/strict';

export async function verifyDispatchPanel({ cdp, evaluate, expect, url, cookie }) {
  const post = async (path, body) => {
    const response = await fetch(url + path, {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal(response.status, 200, path);
    return response.json();
  };
  const current = fields => post('/api/session/current', fields);
  const receipt = async (session, id) =>
    (await post('/plugins/qx-life/connections', { action: 'status', session, id })).result;
  const dom = expression => "(q => (" + expression + "))(s => document.querySelector(s))";
  const read = expression => evaluate(dom(expression));
  const see = expression => expect(dom(expression));
  const click = selector => read('q(' + JSON.stringify(selector) + ').click()');
  const ready = state => see("!q('#preferences-runner').hidden && !q('#runner-detail').inert && " +
    "q('#runner-state').textContent.includes(" + JSON.stringify(state) + ")");
  const keyErased = "q('#runner-credentials').hidden && !q('#runner-credentials').open && !q('#runner-key').textContent";

  const original = (await current({})).id;
  await cdp('Page.navigate', { url: url + '/plugins/qx-life/life.html' });
  await see("typeof q('#go-runner')?.onclick === 'function'");
  await click('#go-runner');
  await ready('未开启');
  await click('#runner-start');
  await ready('等候接入');
  await see("!q('#runner-credentials').hidden && !!q('#runner-key').textContent");
  await read("q('#runner-credentials').open = true, q('#runner-confirm-control').click(), " +
    "q('#runner-title').value = '核对合成样例', q('#runner-brief').value = '没有执行端，不实际派发'");
  await click('[data-qx-nav=preferences] [data-qx-select=daily]');
  await see(keyErased + " && !q('#runner-confirm-control').checked");
  await click('[data-qx-nav=preferences] [data-qx-select=runner]');
  await ready('等候接入');
  assert.equal(await read("q('#runner-title').value"), '核对合成样例');

  await read("q('#runner-task').requestSubmit()");
  await see("!q('#runner-detail').inert && q('#runner-status').textContent.includes('已入队')");
  const id = await read("q('#runner-id').value");
  assert.equal((await receipt(original, id)).status, 'queued');
  await click('#runner-cancel-task');
  await see("q('#runner-status').textContent.includes('勾选明确确认')");
  assert.equal((await receipt(original, id)).status, 'queued');
  await click('#runner-confirm-control');
  await click('#runner-cancel-task');
  await see("!q('#runner-detail').inert && q('#runner-status').textContent.includes('已取消')");
  assert.equal((await receipt(original, id)).status, 'cancelled');
  await click('#runner-stop');
  await ready('未开启');

  await read("q('#runner-title').value = '只属于上一个窗口', q('#runner-confirm-control').click()");
  // Delay delivery, not the real HTTP request or its receipt data, until room B has rendered.
  await evaluate(`{
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const response = await originalFetch(...args);
      if (args[0] === './connections' && JSON.parse(args[1].body).action === 'dispatchView') {
        window.fetch = originalFetch;
        await new Promise(release => { window.releaseDispatchFromA = release; });
      }
      return response;
    };
  }`);
  await click('#runner-refresh');
  await see("typeof window.releaseDispatchFromA === 'function' && q('#runner-detail').inert");
  await click('[data-view=today]');
  const other = (await current({ create: true })).id;
  assert.notEqual(other, original);
  await click('#go-runner');
  await ready('未开启');
  await see(keyErased + " && !q('#runner-confirm-control').checked && !q('#runner-title').value && " +
    "!q('#runner-id').value && !q('#runner-latest').dataset.taskId && !q('#runner-status').textContent");
  const drained = await cdp('Runtime.evaluate', {
    expression: 'window.releaseDispatchFromA(); delete window.releaseDispatchFromA; ' +
      'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))', awaitPromise: true,
  });
  assert.equal(drained.exceptionDetails, undefined);
  assert.equal(await read("q('#runner-latest').dataset.taskId"), '', 'late room A receipt must not repaint room B');
  assert.equal(await receipt(other, id), null);
  await click('[data-view=today]');
  assert.equal((await current({ id: original })).id, original);
  await click('#go-runner');
  await ready('未开启');
  await see("q('#runner-latest').dataset.taskId === " + JSON.stringify(id) +
    " && q('#runner-latest').textContent.includes('已取消') && !q('#runner-confirm-control').checked");
}
