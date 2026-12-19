import assert from 'node:assert/strict';

export async function verifyMapInteraction({cdp,evaluate,expect,memory,canary}){
  const resize=(width,height)=>cdp('Emulation.setDeviceMetricsOverride',{width,height,mobile:false,deviceScaleFactor:1});
  const state=await evaluate("StarMap.getState()");
  assert.equal(state.mode,'idle');
  assert.deepEqual(state.calls,[]);
  assert.equal(state.counts.tool,0);
  const needle=JSON.stringify(canary);
  const openSource="document.querySelector('#nodeSource')?.textContent.includes("+needle+")";
  assert.equal(await evaluate("window.dispatchEvent(new Event('focus')); !!document.querySelector('#nodeSource')"),false);
  await expect(openSource);
  for(const [width,height] of [[880,490],[320,440]]){
    await resize(width,height);
    await expect("innerWidth==="+width+" && document.querySelector('#panel').scrollWidth<=document.querySelector('#panel').clientWidth");
    if(width===320)await expect("document.querySelector('#panel').getBoundingClientRect().bottom < document.querySelector('#dock').getBoundingClientRect().top");
  }

  await cdp('Page.bringToFront');
  await resize(1090,680);
  await expect("!document.querySelector('#btnRefresh').disabled && innerWidth===1090 && document.querySelector('#panel').getBoundingClientRect().left>500");
  await evaluate("document.querySelector('#back').click(); StarMap.setLevel(3); document.querySelector('[data-layer=inner]').click()");
  await expect("StarMap.debug().iso.t0<0 && !StarMap.debug().shells.inner.visible");
  const [x,y]=await evaluate("[(document.querySelector('.col-r').getBoundingClientRect().left-8)/2, innerHeight/2-14]");
  async function clickCentre(){
    for(const type of ['mousePressed','mouseReleased'])await cdp('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});
  }
  await clickCentre();
  assert.equal(await evaluate("!!document.querySelector('#back')"),false);
  await evaluate("document.querySelector('[data-layer=inner]').click()");
  await clickCentre();
  await expect("document.querySelector('#panel .tag')?.textContent.includes('人设')");

  await expect("!document.querySelector('#btnRefresh').disabled && StarMap.debug().nodes.length>0");
  await evaluate("StarMap.select("+JSON.stringify(memory.id)+"); document.querySelector('#readNode').click()");
  await expect(openSource);
  // Stall one authorized older page until after the new world has loaded.
  await evaluate(`(() => {
    const fetchPage = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const address = new URL(url, location.href);
      if (!address.pathname.endsWith('/starmap/data.json') || address.searchParams.get('world') !== 'local') {
        return fetchPage(url, init);
      }
      if (address.searchParams.has('offset')) {
        return new Promise(resolve => {
          window.releaseOldStarmapPage = () => {
            window.fetch = fetchPage;
            resolve({ ok: true, json: async () => ({ memory: [], pagination: { nextOffsets: { memory: null } } }) });
            setTimeout(() => { window.oldStarmapPageReturned = true; }, 0);
          };
        });
      }
      const page = await fetchPage(url, init).then(response => response.json());
      page.truncated = true;
      page.pagination.nextOffsets = { memory: 1, diary: null, wiki: null, notes: null };
      return Response.json(page);
    };
    document.querySelector('#btnRefresh').click();
  })()`);
  await expect("!!document.querySelector('#stateText button')");
  await evaluate("document.querySelector('#stateText button').click()");
  await expect("typeof window.releaseOldStarmapPage === 'function'");
  await evaluate("(()=>{const picker=document.querySelector('#worldSelect'); picker.selectedIndex=1; picker.dispatchEvent(new Event('change'))})()");
  await expect("!document.querySelector('#btnRefresh').disabled && document.querySelector('#worldSelect').selectedIndex===1 && StarMap.getState().counts.diary>0");
  assert.equal(await evaluate("!!document.querySelector('#back') || document.body.textContent.includes("+needle+")"),false);
  const currentGraph = await evaluate("StarMap.debug().nodes.map(node => node.id)");
  const currentStatus = await evaluate("document.querySelector('#stateText').textContent");
  await evaluate("window.releaseOldStarmapPage()");
  await expect("window.oldStarmapPageReturned === true");
  assert.deepEqual(await evaluate("StarMap.debug().nodes.map(node => node.id)"), currentGraph);
  assert.equal(await evaluate("document.querySelector('#stateText').textContent"), currentStatus);
  await evaluate("StarMap.select(StarMap.debug().nodes.find(n=>n.layer==='diary').id); document.querySelector('#readNode').click()");
  await expect("document.querySelector('#nodeSource')?.textContent.includes('露珠')");
  await evaluate("document.querySelector('.rel button').click(); document.querySelector('#readNode').click()");
  await expect("document.querySelector('#nodeSource')?.textContent.includes('月亮')");
}
