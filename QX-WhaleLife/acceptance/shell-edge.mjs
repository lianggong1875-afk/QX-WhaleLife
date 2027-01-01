import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

export async function fingerprintStock(upstream) {
  const entries = await Promise.all(['index.html', 'styles.css', 'models.css', 'extensions.js', 'app.js'].map(async name => [
    name, createHash('sha256').update(await readFile(join(upstream, 'core', 'ui', name))).digest('hex')
  ]));
  return Object.fromEntries(entries);
}

export async function verifyConsoleShell({cdp, evaluate, expect, shot}) {
  const q = s => 'document.querySelector('+JSON.stringify(s)+')';
  const click = s => evaluate(q(s)+'.click();true');
  const resize = async (width, height) => {
    await cdp('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
    await expect('innerWidth==='+width+' && getComputedStyle(document.querySelector(".workspace")).marginLeft==="'+(width <= 760 ? '0px' : '228px')+'"');
  };
  const down = async(key, code, modifiers = 0) => {
    await cdp('Input.dispatchKeyEvent', {type: 'keyDown', key, windowsVirtualKeyCode: code, modifiers});
    await cdp('Input.dispatchKeyEvent', {type: 'keyUp', key, windowsVirtualKeyCode: code, modifiers});
  };
  const menu = '#menu-toggle', sidebar = '#sidebar', primary = '#qx-daily-nav';
  const current = path => q(path)+'?.getAttribute("aria-current")==="page"';
  const ready = q('#shell[data-qx-shell=ready]')+' && '+q('#qx-daily-nav [data-qx-destination=qq]');
  await expect(ready);
  const layout = await evaluate("Array.from("+q(primary)+".querySelectorAll('a'),a=>[a.dataset.qxDestination,a.getAttribute('href')])");
  assert.deepEqual(layout, [
    ['chat', '#chat'], ['life', '#extension:'+encodeURIComponent('/plugins/qx-life/life.html')],
    ['memory', '#memory'], ['qq', '#extension:'+encodeURIComponent('/plugins/qx-life/qq.html')],
  ]);
  assert.deepEqual(await evaluate("Array.from("+q('#sidebar nav[aria-label="设置与管理"]')+".querySelectorAll('a'),a=>a.getAttribute('href'))"),
    ['#bindings', '#personas', '#models', '#plugins', '#logs', '#overview']);
  assert.ok(await evaluate(q(primary+" .icon")+"!==null && !!"+q('[data-qx-destination=memory] .icon')));
  assert.equal(await evaluate("document.querySelectorAll('#sidebar a[data-page]').length===new Set(Array.from(document.querySelectorAll('#sidebar a[data-page]'),a=>a.dataset.page)).size"), true);
  for (const [width, height] of [[320, 650], [640, 800], [1280, 900]]) {
    await resize(width, height);
    if (width <= 760) {
      await expect(q(sidebar)+'.inert');
      await click(menu);
      await expect("document.body.classList.contains('sidebar-open') && !"+q(sidebar)+".inert && "+q('.workspace')+".inert");
      await expect("document.activeElement.classList.contains('qx-nav-close')");
      await evaluate("Array.from("+q(sidebar)+".querySelectorAll('a[href]')).at(-1).focus();true");
      await down('Tab', 9);
      await expect("document.activeElement.classList.contains('brand') && document.getElementById('sidebar').getBoundingClientRect().left===0");
      await shot('qx-shell-drawer-'+width);
      await down('Escape', 27);
      await expect(q(sidebar)+'.inert && !'+q('.workspace')+'.inert && document.activeElement.id==="menu-toggle"');
      await click(menu);
      await expect('!'+q(sidebar)+'.inert');
    }
    // Hash navigation remains native, including switching out of a visible page.
    await click('[data-qx-destination=chat]');
    await expect("location.hash==='#chat' && "+q('#chat-input')+' && '+current('[data-qx-destination=chat]'));
    assert.ok(await evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth && "+q('#chat-input')+".getBoundingClientRect().width>0"));
    if (width <= 760)await expect(q(sidebar)+'.getBoundingClientRect().right<=0');
    await shot('qx-shell-chat-'+width);
    // Set only this renderer's online flag. The host and its local APIs stay reachable.
    const net = offline => cdp('Network.overrideNetworkState', {offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1});
    await net(true);
    await expect('!navigator.onLine && '+q('.qx-offline')+'.getBoundingClientRect().width>0 && !'+q('.breadcrumb')+'.getClientRects().length');
    assert.ok(await evaluate(q('.qx-offline')+'.title.includes("云端对话暂不可用") && document.documentElement.scrollWidth<=innerWidth'));
    await shot('qx-shell-offline-'+width);
    await net(false);
    await expect('navigator.onLine && '+q('.qx-offline')+'.hidden');
    if (width <= 760)await expect(q(sidebar)+'.inert && !'+q('.workspace')+'.inert');
    else await expect('!'+q(sidebar)+'.inert');
  }
  await click('[data-qx-destination=life]');
  await expect(current('[data-qx-destination=life]')+' && '+q('iframe[src$="/life.html"]'));
  await evaluate(q('[data-qx-destination=life]')+'.focus();true');
  await down('F10', 121, 8);
  await expect(q('.plugin-nav-menu:popover-open [role=menuitem]'));
  await click('.plugin-nav-menu [role=menuitem]');
  await expect(q('#qx-daily-nav [data-qx-destination=life] .plugin-pin-indicator'));
  assert.equal(await evaluate(q('#qx-daily-nav [data-qx-destination=life]')+'.getAttribute("aria-current")'), 'page');
  await click('[data-qx-destination=memory]');
  await expect(current('[data-qx-destination=memory]')+' && '+q('iframe[src$="/private-memory"]'));
  await click('[data-qx-destination=qq]');
  await expect(current('[data-qx-destination=qq]')+' && '+q('iframe[src$="/qq.html"]'));
  await expect("document.documentElement.scrollHeight-document.documentElement.clientHeight===0 && document.querySelector('iframe[src$=\"/qq.html\"]').getBoundingClientRect().bottom<=innerHeight");
  await shot('qx-shell-qq-1280');
  await click('a[data-page=bindings]');
  await expect('location.hash==="#bindings" && '+q('#bindings-form')+' && '+current('a[data-page=bindings]'));
  await evaluate("history.back();true");
  await expect(current('[data-qx-destination=qq]')+' && '+q('iframe[src$="/qq.html"]'));
  assert.ok(await evaluate(q('#extension-nav a[href*="starmap"]')+'!==null && '+q('#extension-nav a[href*="assets.html"]')+'!==null'));
}
