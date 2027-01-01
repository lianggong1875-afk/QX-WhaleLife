import assert from 'node:assert/strict';

export async function verifyMapInteraction({cdp, evaluate, expect, memory, canary}) {
  const resize = (width, height) => cdp('Emulation.setDeviceMetricsOverride', {width, height, mobile: false, deviceScaleFactor: 1});
  const state = await evaluate("StarMap.getState()");
  assert.equal(state.mode, 'idle');
  assert.deepEqual(state.calls, []);
  assert.equal(state.counts.tool, 0);
  const needle = JSON.stringify(canary);
  const openSource = "document.querySelector('#nodeSource')?.textContent.includes("+needle+")";
  assert.equal(await evaluate("window.dispatchEvent(new Event('focus')); !!document.querySelector('#nodeSource')"), false);
  await expect(openSource);
  for (const [width, height] of [[880, 490], [320, 440]]) {
    await resize(width, height);
    await expect("innerWidth==="+width+" && document.querySelector('#panel').scrollWidth<=document.querySelector('#panel').clientWidth");
    if (width === 320)await expect("document.querySelector('#panel').getBoundingClientRect().bottom < document.querySelector('#dock').getBoundingClientRect().top");
  }

  await cdp('Page.bringToFront');
  await resize(1090, 680);
  await expect("!document.querySelector('#btnRefresh').disabled && innerWidth===1090 && document.querySelector('#panel').getBoundingClientRect().left>500");
  await evaluate("document.querySelector('#back').click(); StarMap.setLevel(3); document.querySelector('[data-layer=inner]').click()");
  await expect("StarMap.debug().iso.t0<0 && !StarMap.debug().shells.inner.visible");
  const [x, y] = await evaluate("[(document.querySelector('.col-r').getBoundingClientRect().left-8)/2, innerHeight/2-14]");
  const mouse = (type, fields) => cdp('Input.dispatchMouseEvent', { type, x, y, ...fields });
  async function clickAt(point) {
    for (const type of ['mousePressed', 'mouseReleased']) await mouse(type, { button: 'left', clickCount: 1, ...point });
  }
  await clickAt();
  assert.equal(await evaluate("!!document.querySelector('#back')"), false);
  await evaluate("document.querySelector('[data-layer=inner]').click()");
  await clickAt();
  await expect("document.querySelector('#panel .tag')?.textContent.includes('人设')");

  await evaluate("document.querySelector('#tgSpin').click()");
  const reset = await evaluate(`(() => {
    const { x, y, width, height } = document.querySelector('button[data-k=reset]').getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  })()`);
  const atHome = "StarMap.getState().level === 0 && Math.abs(StarMap.getState().zoom - 1) < 0.02";
  await clickAt(reset);
  await expect(atHome);
  const home = await evaluate("StarMap.debug().view.yaw");
  await mouse('mousePressed', { button: 'left', buttons: 1 });
  await mouse('mouseMoved', { x: x + 75, y: y + 18, button: 'left', buttons: 1 });
  await mouse('mouseReleased', { x: x + 75, y: y + 18, button: 'left' });
  await mouse('mouseWheel', { deltaX: 0, deltaY: -230 });
  await expect(`StarMap.debug().view.yaw - ${home} > 0.4 && StarMap.getState().zoom > 1.2`);
  await clickAt(reset);
  await expect(atHome);
  assert.equal(await evaluate("StarMap.debug().view.yaw"), home, 'reset must restore the horizontal viewing angle');
  await evaluate("document.querySelector('#tgSpin').click()");

  await expect("!document.querySelector('#btnRefresh').disabled && StarMap.debug().nodes.length>0");
  await evaluate("StarMap.select("+JSON.stringify(memory.id)+"); document.querySelector('#readNode').click()");
  await expect(openSource);
  await verifyMapPagination({ cdp, evaluate, expect, memory, canary });
  await evaluate("StarMap.select(StarMap.debug().nodes.find(n=>n.layer==='diary').id); document.querySelector('#readNode').click()");
  await expect("document.querySelector('#nodeSource')?.textContent.includes('露珠')");
  await evaluate("document.querySelector('.rel button').click(); document.querySelector('#readNode').click()");
  await expect("document.querySelector('#nodeSource')?.textContent.includes('月亮')");
}

export async function verifyMapPagination({ cdp, evaluate, expect, memory, canary }) {
  const needle = JSON.stringify(canary);
  // Hold back parts of the real local projection for the pagination checks.
  await evaluate(`(() => {
    const fetchPage = window.fetch.bind(window);
    const pagination = window.starmapPagination = { failures: [503, 'network'], calls: [], stall: false };
    window.fetch = async (url, init) => {
      const address = new URL(url, location.href);
      if (!address.pathname.endsWith('/starmap/data.json') || address.searchParams.get('world') !== 'local') {
        return fetchPage(url, init);
      }
      if (address.searchParams.has('offset')) {
        const kind = address.searchParams.get('kind');
        pagination.calls.push([kind, Number(address.searchParams.get('offset'))]);
        if (kind === 'diary' && pagination.failures.length) {
          const failure = pagination.failures.shift();
          if (failure === 'network') throw new TypeError('Synthetic network loss');
          return new Response(null, { status: failure });
        }
        const response = await fetchPage(url, init);
        if (!pagination.stall) return response;
        return new Promise(resolve => {
          window.releaseOldStarmapPage = () => {
            window.fetch = fetchPage;
            resolve(response);
            setTimeout(() => { window.oldStarmapPageReturned = true; }, 0);
          };
        });
      }
      const page = await fetchPage(url, init).then(response => response.json());
      page.truncated = true;
      page.pagination.nextOffsets = { memory: 0, diary: 0, wiki: null, notes: null };
      page.memory = [];
      page.diary = [];
      return Response.json(page);
    };
    document.querySelector('#btnRefresh').click();
  })()`);
  const more = "document.querySelector('#stateText button')";
  async function clickMore() {
    // Chromium's compositor can lag behind the DOM hit test after replacing the status button.
    await cdp('Runtime.evaluate', {
      expression: 'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))',
      awaitPromise: true,
    });
    const point = await evaluate(`(() => {
      const button = ${more};
      const { x, y, width, height } = button.getBoundingClientRect();
      const point = { x: x + width / 2, y: y + height / 2 };
      return document.elementFromPoint(point.x, point.y) === button ? point : null;
    })()`);
    assert.ok(point, 'pager must accept real pointer input');
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    }
  }
  const mapNodes = "StarMap.debug().nodes.map(node => node.id)";
  await expect("!!" + more);
  const firstGraph = await evaluate(mapNodes);
  for (const attempt of [1, 2]) {
    await clickMore();
    await expect("window.starmapPagination.failures.length===" + (2 - attempt) + " && " +
      more + "?.textContent==='重试加载' && !" + more + "?.disabled");
    assert.deepEqual(await evaluate(mapNodes), firstGraph, 'a failed page batch must leave the displayed map unchanged');
    assert.match(await evaluate("document.querySelector('#stateText').textContent"), /加载更多失败/u);
  }
  await clickMore();
  await expect(mapNodes + ".includes(" + JSON.stringify(memory.id) + ")");
  assert.doesNotMatch(await evaluate("document.querySelector('#stateText').textContent"), /加载更多失败/u);
  assert.deepEqual(await evaluate("window.starmapPagination.calls"), [
    ['memory', 0], ['diary', 0], ['memory', 0], ['diary', 0], ['memory', 0], ['diary', 0],
  ], 'failed batches cannot consume a cursor');

  // Let an old successful page arrive only after another world is displayed.
  await evaluate("window.starmapPagination.stall = true; document.querySelector('#btnRefresh').click()");
  await expect("!!" + more);
  await clickMore();
  await expect("typeof window.releaseOldStarmapPage === 'function'");
  await evaluate("(()=>{const picker=document.querySelector('#worldSelect'); picker.selectedIndex=1; picker.dispatchEvent(new Event('change'))})()");
  await expect("!document.querySelector('#btnRefresh').disabled && document.querySelector('#worldSelect').selectedIndex===1 && StarMap.getState().counts.diary>0");
  assert.equal(await evaluate("!!document.querySelector('#back') || document.body.textContent.includes("+needle+")"), false);
  const currentGraph = await evaluate(mapNodes);
  const currentStatus = await evaluate("document.querySelector('#stateText').textContent");
  await evaluate("window.releaseOldStarmapPage()");
  await expect("window.oldStarmapPageReturned === true");
  assert.deepEqual(await evaluate(mapNodes), currentGraph);
  assert.equal(await evaluate("document.querySelector('#stateText').textContent"), currentStatus);
}
