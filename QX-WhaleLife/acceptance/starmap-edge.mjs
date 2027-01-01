import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

export async function withNativeEdge({edge, profile, url, cookie, WebSocket, webGL = true, evaluationTimeout = 8000}, exercise) {
  const child = spawn(edge, ['--headless=new', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-background-networking', '--no-first-run', '--no-default-browser-check',
    ...(webGL ? [] : ['--disable-webgl']), '--remote-debugging-port=0', '--user-data-dir='+profile, 'about:blank'], {windowsHide: true, stdio: 'ignore'});
  const exited = new Promise((ok, fail) => {child.once('exit', ok); child.once('error', fail);});
  void exited.catch(() => {});
  let ws, closeBrowser;
  try {
    let port;
    for (let i = 0; i<150 && !port; i++) {
      if (child.exitCode !== null && process.platform !== 'win32')throw Error('Edge exited before publishing a devtools port');
      const text = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => null);
      if (text)port = Number(text.split('\n')[0]); else await delay(100);
    }
    assert.ok(port);
    const pages = await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
    ws = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
    await once(ws, 'open');
    let id = 0;
    const pending = new Map(), errors = [];
    ws.on('message', raw => {
      const v = JSON.parse(String(raw));
      if (v.id && pending.has(v.id)) {const fn = pending.get(v.id); pending.delete(v.id); fn(v);}
      if (v.method === 'Runtime.exceptionThrown')errors.push(v.params.exceptionDetails.text);
    });
    function cdp(method, params = {}, sessionId) {
      const n = ++id;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {pending.delete(n); reject(Error(method+' timed out'));}, ['Runtime.evaluate', 'Page.captureScreenshot'].includes(method) ? evaluationTimeout : 8000);
        pending.set(n, r => {clearTimeout(timer); if (r.error)reject(Error(method+': '+r.error.message)); else resolve(r.result);});
        ws.send(JSON.stringify({id: n, method, params, sessionId}));
      });
    }
    closeBrowser = () => cdp('Browser.close').catch(() => {});
    await cdp('Runtime.enable');
    await cdp('Network.enable');
    const ix = cookie.indexOf('=');
    assert.equal((await cdp('Network.setCookie', {url, name: cookie.slice(0, ix), value: cookie.slice(ix+1)})).success, true);
    const evaluate = async expression => {
      const v = await cdp('Runtime.evaluate', {expression, returnByValue: true});
      assert.equal(v.exceptionDetails, undefined);
      return v.result?.value;
    };
    const expect = async expression => {
      for (let i = 0; i<140; i++) {if (await evaluate(expression))return; await delay(100);}
      throw Error('Native Edge did not reach expected browser state: '+expression);
    };
    await exercise({cdp, evaluate, expect, ws});
    assert.deepEqual(errors, []);
  } finally {
    await closeBrowser?.();
    ws?.terminate();
    if (child.exitCode === null)child.kill();
    await exited;
    for (let i = 0; i<24; i++) {
      if (!await readFile(join(profile, 'lockfile')).then(() => true, e => e.code !== 'ENOENT'))break;
      await delay(200);
    }
  }
}

export async function verifyStarmapWithEdge(options) {
  const {alternateNotes, url, cookie, canary, manualMemory, cacheRequestModel, dialogueRequestModel, verifyManualMemory} = options;
  const map = url+'/plugins/qx-life/starmap/starmap.html';
  await withNativeEdge(options, async({cdp, evaluate, expect, ws}) => {
    await cdp('Page.navigate', {url: map});
    await expect("window.StarMap && document.querySelector('#stateText').textContent.includes('已载入') && StarMap.debug().nodes.some(n=>n.layer==='wiki')");
    assert.ok(await evaluate("document.querySelector('canvas').width>100"));
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('#panel [data-layer]'),item=>item.dataset.layer)"), ['inner', 'middle', 'outer', 'field']);
    assert.ok(await evaluate("!document.querySelector('#gl').textContent.includes('工具卫星带')"));
    await evaluate("document.querySelector('button[data-lv=\"2\"]').click()");
    await expect("document.querySelector('#lvName').textContent.includes('中层 · 日记 / wiki') && !document.querySelector('#lvName').textContent.includes('工具')");
    const source = await fetch(url+'/plugins/qx-life/starmap/data.json', {headers: {Cookie: cookie}}).then(r => r.json());
    const memory = source.memory.find(x => x.text.includes(canary));
    assert.ok(memory);
    await evaluate("document.querySelector('button[data-k=\"reset\"]').click(); StarMap.select("+JSON.stringify(memory.id)+"); document.querySelector('#readNode').click()");
    await expect("document.querySelector('#nodeSource').textContent.includes("+JSON.stringify(canary)+")");
    await (await import('./starmap-interaction.mjs')).verifyMapInteraction({cdp, evaluate, expect, memory, canary});
    await evaluate("document.querySelector('#starmapReturn').click()");
    await expect("location.pathname === '/' && location.hash === '#chat' && document.querySelector('#chat-input')");
    await cdp('Page.navigate', {url: url+'/#session-context'});
    await expect("document.querySelector('#qx-model-state:not([hidden]) span')?.textContent.includes("+
      JSON.stringify('请求 '+dialogueRequestModel)+") && document.querySelector('#qx-model-state span')?.textContent.includes("+
      JSON.stringify('上次回答 '+dialogueRequestModel+'（未实报）')+")");
    await cdp('Page.navigate', {url: url+'/#chat'});
    await expect("document.querySelector('#chat-input') && document.querySelector('a[data-page=memory]')");
    const archivedFacts = () => fetch(url+'/api/memory/facts', {headers: {Cookie: cookie}}).then(r => r.json());
    const sharedBefore = await archivedFacts();
    assert.ok(!sharedBefore.text.includes(canary));
    await evaluate("document.querySelector('a[data-page=memory]').click()");
    await expect("location.hash==='#memory' && document.querySelector('iframe[src*=private-memory]') && !document.querySelector('#memory-facts,#extension-nav a[href*=private-memory]')");
    const inMemory = js => `(()=>{const f=document.querySelector('iframe[src*=private-memory]'),d=f?.contentDocument;if(!d)return false;const q=s=>d.querySelector(s);return (${js})})()`;
    await expect(inMemory("q('#memory-active')?.textContent==='3' && q('#workspace-state')?.textContent.includes('已挂载 1 份')"));
    await cdp('Emulation.setDeviceMetricsOverride', {width: 640, height: 940, deviceScaleFactor: 1, mobile: false});
    await expect(inMemory("f.contentWindow.innerWidth<=640 && d.documentElement.scrollWidth<=f.contentWindow.innerWidth && q('#private-search').getBoundingClientRect().bottom<Math.min(640,f.contentWindow.innerHeight)"));
    assert.ok(await evaluate(inMemory("q('#memory-manage').hidden && q('.memory-home a[href*=starmap]')?.getClientRects().length>0")));
    await evaluate(inMemory("(q('[data-qx-nav=memory] [data-qx-select=cache]').click())"));
    await expect(inMemory("q('#qx-cache-results dl')?.childElementCount>=4"));
    const modelFields = await evaluate(inMemory(
      "Object.fromEntries(Array.from(q('#qx-cache-results dl').querySelectorAll('dt'), dt=>[dt.textContent,dt.nextElementSibling?.textContent]))"));
    assert.equal(modelFields['此私聊最近成功的请求模型'], cacheRequestModel);
    assert.equal(modelFields['接入端实报的公开型号'], '未记录 · 详见会话与上下文设置');
    await evaluate(inMemory("(q('[data-qx-nav=memory] [data-qx-select=browse]').click())"));
    const visibleFacts = await evaluate(inMemory("q('#private-records').textContent"));
    assert.ok(visibleFacts.includes(canary) && visibleFacts.includes('第 2 行') && !/NO_CURRENT|GROUP_ONLY|CODE_ONLY/.test(visibleFacts));
    await evaluate(inMemory("(q('#private-sources').open=true)"));
    const provenance = await evaluate(inMemory("q('#private-hits').textContent"));
    assert.ok(provenance.includes('琉璃灯.md') && provenance.includes('第 2 行'));
    assert.ok(await evaluate(inMemory("q('#private-sources .help').textContent.includes('不证明已发送')")));
    await evaluate(inMemory("(q('#private-query').value='琉璃灯',q('#private-search').requestSubmit())"));
    await expect(inMemory("q('#private-results')?.textContent.includes('QX_WORKSPACE_PROOF_CANARY') && q('#private-results').textContent.includes('第 2 行')"));
    assert.equal(await evaluate(inMemory("q('#private-hits').textContent")), provenance);
    if (alternateNotes) {
      await evaluate(inMemory("(q('[data-qx-nav=memory] [data-qx-select=workspace]').click(),q('#workspace-directory').value="+JSON.stringify(alternateNotes)+",q('#workspace-form').requestSubmit())"));
      await expect(inMemory("q('#workspace-feedback').textContent.includes('已保存') && !q('#private-content').inert"));
      assert.ok(await evaluate(inMemory("d.documentElement.scrollWidth<=f.contentWindow.innerWidth")));
      await evaluate(inMemory("(q('[data-qx-nav=memory] [data-qx-select=browse]').click(),q('#private-query').value='琉璃灯',q('#private-search').requestSubmit())"));
      await expect(inMemory("q('#private-results').textContent.includes('WORKSPACE_ALTERNATE') && !q('#private-content').inert"));
      await evaluate(inMemory("q('[data-qx-nav=memory] [data-qx-select=workspace]').click(),q('#workspace-list').click()"));
      await expect(inMemory("q('#workspace-state').textContent.includes('原清单') && !q('#private-content').inert"));
      assert.equal(await evaluate(inMemory("q('#private-results').textContent")), '');
    }
    await evaluate(inMemory("(q('[data-qx-nav=memory] [data-qx-select=manage]').click(),q('#private-note-text').value="+JSON.stringify(manualMemory)+",q('#private-note-form').requestSubmit())"));
    await expect(inMemory("q('#private-note-status').textContent.includes('已记下') && q('#private-records').textContent.includes('QX_MANUAL_LEDGER_PROOF')"));
    await verifyManualMemory();
    await evaluate(inMemory("(q('#private-note-text').value="+JSON.stringify(manualMemory.toLowerCase())+",q('#private-note-form').requestSubmit())"));
    await expect(inMemory("/已撤回|已存在/.test(q('#private-note-status').textContent)"));
    await evaluate(inMemory("q('[data-qx-nav=memory] [data-qx-select=browse]').click(),q('a[href=\"/#chat\"]').click()"));
    await expect("location.hash==='#chat' && document.querySelector('#chat-input')");
    assert.equal((await archivedFacts()).revision, sharedBefore.revision);
    await cdp('Emulation.setDeviceMetricsOverride', {width: 1050, height: 940, deviceScaleFactor: 1, mobile: false});
    const lifeLink = "document.querySelector('#extension-nav a[href*=\"life.html\"]')";
    await expect(lifeLink+"?.textContent.includes('千星生活')");
    await evaluate(lifeLink+".click()");
    const inLife = js => `(()=>{const d=document.querySelector('iframe[src$="/life.html"]')?.contentDocument;if(!d)return false;const q=s=>d.querySelector(s);return (${js})})()`;
    await expect(inLife("typeof q('[data-view=memory]')?.onclick==='function'"));
    await evaluate(inLife("q('[data-view=memory]').click()"));
    await expect(inLife("q('#memory-active')?.textContent==='3' && q('#private-records')?.textContent.includes("+JSON.stringify(canary)+")"));
    await cdp('Page.navigate', {url: url+'/plugins/qx-life/assets.html'});
    await expect("document.querySelector('#assets-inventory')?.textContent.includes('项在家') && document.querySelector('#memory-state')?.textContent.includes('3 条可用于对话')");
    assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth"));
    await cdp('Page.navigate', {url: url+'/plugins/qx-life/assets.html#letters'});
    await expect("document.querySelector('[data-book=letter]')?.getAttribute('aria-pressed')==='true' && document.querySelector('#book-items')?.textContent.includes('合成信件')");
    // Native browser tests the UI-to-operator draft, not a remote provider.
    const outgoing = [];
    ws.on('message', raw => {const m = JSON.parse(String(raw)); if (m.method === 'Network.requestWillBeSent')outgoing.push(m.params.request.url);});
    await cdp('Page.navigate', {url: url+'/plugins/qx-life/life.html'});
    await expect("typeof document.querySelector('[data-view=specialties]')?.onclick==='function'");
    await evaluate("document.querySelector('[data-view=specialties]').click(); true");
    await expect("!document.querySelector('#view-specialties').hidden && !document.querySelector('#view-specialties').inert");
    await evaluate("document.querySelector('#studio-tab-novel').click(); document.querySelector('#novel-prompt').value='隔离验收：花灯水彩'; document.querySelector('#novel-preview-form').requestSubmit(); true");
    await expect("document.querySelector('#novel-status').textContent.includes('nai-diffusion-5-full') && !document.querySelector('#novel-approved-draft').hidden");
    const draft = JSON.parse(await evaluate("document.querySelector('#novel-draft-json').value"));
    assert.equal(draft.draft.model, 'nai-diffusion-5-full');
    assert.equal(draft.draft.prompt, '隔离验收：花灯水彩');
    assert.match(draft.requestId, /^[a-f0-9-]{36}$/u);
    assert.match(draft.requestHash, /^[a-f0-9]{64}$/u);
    await evaluate("document.querySelector('#novel-preview-form').requestSubmit(); true");
    await expect("document.querySelector('#novel-status').textContent.includes('未启用实际出图')");
    assert.deepEqual(JSON.parse(await evaluate("document.querySelector('#novel-draft-json').value")), draft);
    await evaluate("document.querySelector('#novel-draft-reset').click(); true");
    await expect("document.querySelector('#novel-status').textContent.includes('未启用实际出图')");
    assert.notEqual(JSON.parse(await evaluate("document.querySelector('#novel-draft-json').value")).requestId, draft.requestId);
    await evaluate("const p=document.querySelector('#novel-prompt'); p.value='已改动'; p.dispatchEvent(new Event('input',{bubbles:true})); true");
    assert.equal(await evaluate("document.querySelector('#novel-approved-draft').hidden && !document.querySelector('#novel-draft-json').value"), true);
    const auth = {'Content-Type': 'application/json', Cookie: cookie};
    const endpoint = url+'/plugins/qx-life/novel-art';
    const locate = await fetch(endpoint, {method: 'POST', headers: auth, body: JSON.stringify({action: 'locate'})});
    const identity = await locate.json();
    assert.equal(identity.enabled, false);
    const denied = await fetch(endpoint, {method: 'POST', headers: auth, body: JSON.stringify({action: 'run', session: identity.session, confirmed: true})});
    assert.equal(denied.status, 409);
    assert.ok(!outgoing.some(address => address.startsWith('https://image.novelai.net/')));
    await (await import('./cottage-edge.mjs')).verifyCottageInteraction({cdp, evaluate, expect, url});
  });
  await withNativeEdge({...options, profile: options.profile+'-no-webgl', webGL: false}, async args => {
    await args.cdp('Page.navigate', {url: map+'?q=low&bg=0'});
    await args.expect("window.StarMap && StarMap.debug().nodes.some(n=>n.layer==='wiki' && n.ready)");
    assert.equal(await args.evaluate("StarMap.debug().Q.bloom"), 0);
    await args.evaluate("StarMap.select(StarMap.debug().nodes.find(n=>n.layer==='wiki').id); document.querySelector('#readNode').click()");
    await args.expect("document.querySelector('#nodeSource')?.textContent.includes('第一场雪')");
    await (await import('./cottage-edge.mjs')).verifyCottageWithoutWebGL({...args, url});
  });
}
