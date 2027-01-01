import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export async function verifyChatLayout({cdp, evaluate, expect}, {session, png, proofDir}) {
  const measure = () => evaluate(`(()=>{
    const q=s=>document.querySelector(s),doc=document.scrollingElement,m=q('#messages');
    const rect=e=>e.getBoundingClientRect(),visible=e=>{
      const r=rect(e);
      return r.width>0&&r.height>0&&r.left>=0&&r.top>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1
        &&e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    };
    const toolbar=rect(q('.composer-footer')), send=rect(q('#send'));
    return {toolbarEndGap:Math.round(toolbar.right-send.right),toolbarHeight:Math.round(toolbar.height),
      sendHeight:Math.round(send.height), overflowX:doc.scrollWidth-doc.clientWidth, overflowY:doc.scrollHeight-doc.clientHeight,
      scrollY:doc.scrollTop,logSpace:m.clientHeight,logOverflow:m.scrollHeight-m.clientHeight,
      form:visible(q('#chat-input')),send:visible(q('#send')),attach:visible(q('.composer .attach')),
      navigation:['#menu-toggle','.chat-header [data-qx-project-lookup]','[popovertarget="composer-model"]']
        .every(s=>q(s)&&visible(q(s))),
      imageRemoval:[...q('#composer-images').querySelectorAll('button')].filter(visible).length,
      scrollParents:['.workspace','#content','.chat-panel'].map(s=>q(s).scrollHeight-q(s).clientHeight),
      hiddenByRoot:['html','body','.workspace'].some(s=>['hidden','clip'].includes(getComputedStyle(q(s)).overflowY))};
  })()`);
  async function resize(width, height) {
    await cdp('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
    await expect('innerWidth==='+width+' && innerHeight==='+height+
      " && getComputedStyle(document.querySelector('.workspace')).marginLeft===" +
      "getComputedStyle(document.body).getPropertyValue('--sidebar').trim()");
  }
  async function click(selector) {
    const point = await evaluate(`(() => {
      const target = document.querySelector(${JSON.stringify(selector)});
      const rect = target.getBoundingClientRect();
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      return target.contains(document.elementFromPoint(x, y)) ? {x, y} : null;
    })()`);
    assert.ok(point, selector + ' must be hit-testable');
    await cdp('Input.dispatchMouseEvent', {type: 'mousePressed', button: 'left', clickCount: 1, ...point});
    await cdp('Input.dispatchMouseEvent', {type: 'mouseReleased', button: 'left', clickCount: 1, ...point});
  }
  async function shot(name) {
    if (!proofDir)return;
    const {data} = await cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false});
    await writeFile(join(proofDir, name+'.png'), Buffer.from(data, 'base64'));
  }
  async function oneScroll(width, height, attached = false) {
    const m = await measure(), label = width+'×'+height+(attached ? ' 附图' : '');
    assert.equal(m.overflowY, 0, label+' document scrolls: '+JSON.stringify(m));
    assert.equal(m.overflowX, 0, label+' document overflows horizontally');
    assert.equal(m.hiddenByRoot, false, label+' does not disguise overflow by hiding a scrollbar');
    assert.deepEqual(m.scrollParents, [0, 0, 0], label+' only the message pane has vertical overflow');
    assert.ok(m.form && m.send && m.attach, label+' composer/Send/Image fully visible and hit-testable: '+JSON.stringify(m));
    assert.ok(Math.abs(m.toolbarEndGap) <= 1, label+' send must stay at the right edge (gap '+m.toolbarEndGap+'px)');
    assert.ok(m.sendHeight >= 30 && m.toolbarHeight <= 2*m.sendHeight+8, label+' send target and at most two toolbar rows: '+JSON.stringify(m));
    assert.ok(m.navigation, label+' menu/project/model controls fully visible and hit-testable: '+JSON.stringify(m));
    if (attached)assert.equal(m.imageRemoval, 4, label+' all four attachments can be removed');
    assert.ok(m.logSpace>80 && m.logOverflow>m.logSpace, label+' readable scrolling message pane: '+JSON.stringify(m));
  }
  await expect("document.querySelectorAll('#messages .message').length>=20 && document.querySelector('#chat-form')?.onsubmit");
  for (const [width, height] of [[1440, 900], [1280, 720], [960, 720], [640, 520], [320, 600]]) {
    await resize(width, height);
    await shot('native-chat-' + width);
    await click('[popovertarget="composer-attachments"]');
    await expect("document.querySelector('#composer-attachments').matches(':popover-open') && document.querySelector('[data-image-pick]')");
    const menuBounds = await evaluate("(() => { const r=document.querySelector('#composer-attachments').getBoundingClientRect(); return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight; })()");
    assert.ok(menuBounds, width + ' attachment choices stay on screen');
    await click('[popovertarget="composer-attachments"]');
    await click('#context-summary-button');
    await expect("document.querySelector('#context-summary').matches(':popover-open') && document.querySelector('#context-summary').innerText.includes('模型窗口')");
    await click('#context-summary-button');
    await click('[popovertarget="composer-model"]');
    await expect("document.querySelector('#composer-model').matches(':popover-open') && document.querySelector('#composer-model [data-choice]')?.innerText.includes('本机合成')");
    await click('[popovertarget="composer-model"]');
    await oneScroll(width, height);
    const bottom = await evaluate("(()=>{const m=document.getElementById('messages');m.scrollTo({top:m.scrollHeight,behavior:'instant'});const r=m.getBoundingClientRect();return [m.scrollTop,Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)];})()");
    await cdp('Input.dispatchMouseEvent', {type: 'mouseWheel', x: bottom[1], y: bottom[2], deltaX: 0, deltaY: -280});
    await expect("document.getElementById('messages').scrollTop<"+(bottom[0]-30)+" && document.scrollingElement.scrollTop===0");
  }
  assert.equal(await evaluate("document.querySelector('#content > .page-heading').textContent.includes("+JSON.stringify(session)+")"), false, 'an unnamed session does not show its opaque ID');
  assert.equal(await evaluate("document.querySelector('#content > .page-heading').textContent.includes('PLAYGROUND')"), false);
  await expect("!document.getElementById('send').disabled");
  await click('#chat-input');
  const draft = "document.getElementById('chat-input')";
  const originalHeight = await evaluate(draft + '.clientHeight');
  await evaluate(`(() => {
    const field = ${draft};
    field.addEventListener('keydown', event => { field.dataset.composing = String(event.isComposing); }, {once:true});
    return true;
  })()`);
  await cdp('Input.imeSetComposition', {text: '晚上好', selectionStart: 3, selectionEnd: 3});
  const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
  await cdp('Input.dispatchKeyEvent', {type: 'rawKeyDown', ...key});
  await cdp('Input.dispatchKeyEvent', {type: 'keyUp', ...key});
  await expect(draft + ".dataset.composing==='true' && " + draft + ".value==='晚上好' && document.querySelector('#stop').hidden");
  await cdp('Input.insertText', {text: '晚上好'});
  await cdp('Input.dispatchKeyEvent', {type: 'keyDown', ...key, modifiers: 8, text: '\r'});
  await cdp('Input.dispatchKeyEvent', {type: 'keyUp', ...key, modifiers: 8});
  await expect(draft + ".value.endsWith('\\n')");
  await cdp('Input.insertText', {text: '第二行\n第三行\n第四行'});
  const typed = await evaluate(draft + '.value');
  assert.ok(await evaluate(draft + '.clientHeight') > originalHeight, 'multiline draft expands without submitting');
  await click('#content > .page-heading a[href="#bindings"]');
  await expect("location.hash==='#bindings' && document.querySelector('#bindings-form')");
  await evaluate("document.querySelector('#sidebar a[data-page=chat]').click()");
  await expect(draft + "?.value === " + JSON.stringify(typed));
  await click('#chat-input');
  await evaluate(draft + '.select()');
  await cdp('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8});
  await cdp('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8});
  await expect(draft + ".value==='' && " + draft + '.clientHeight===' + originalHeight);
  const b64 = JSON.stringify(png.toString('base64'));
  await evaluate(`(()=>{
    const field=document.getElementById('image-input'), transfer=new DataTransfer();
    const bytes=Uint8Array.from(atob(${b64}),char=>char.charCodeAt(0));
    for(let i=0;i<4;i++)transfer.items.add(new File([bytes],'验收图'+i+'.png',{type:'image/png'}));
    field.files=transfer.files;field.dispatchEvent(new Event('change',{bubbles:true}));
    return true;
  })()`);
  await expect("document.querySelectorAll('#composer-images img').length===4 && Array.from(document.querySelectorAll('#composer-images img')).every(i=>i.naturalWidth>0)");
  await oneScroll(320, 600, true);
  await shot('native-chat-attachments-320');
  await resize(640, 460);
  await oneScroll(640, 460, true);
  await shot('native-chat-attachments-640');
  await evaluate("document.querySelectorAll('#composer-images button').length===4 && (document.querySelector('#composer-images button').click(),true)");
  await expect("document.querySelectorAll('#composer-images img').length===3");
  await evaluate("document.querySelector('#content > .page-heading a[href=\"#bindings\"]').click()");
  await expect("location.hash==='#bindings' && document.querySelector('#bindings-form') && !document.querySelector('#messages') && document.scrollingElement.scrollHeight>innerHeight");
  await evaluate("document.getElementById('menu-toggle').click()");
  await expect("document.body.classList.contains('sidebar-open') && !document.getElementById('sidebar-scrim').hidden");
  await evaluate("document.querySelector('#sidebar a[data-page=chat]').click()");
  await expect("location.hash==='#chat' && !document.body.classList.contains('sidebar-open') && document.getElementById('chat-input')");
  await expect("document.querySelector('#chat-context a[href=\"#session-context\"]')");
  await click('#context-summary-button');
  // Refocusing the native window refreshes live context; an open menu must survive that response.
  const resource = "performance.getEntriesByType('resource').filter(entry => entry.name.includes('/api/session/context?')).length";
  const beforeRefresh = await evaluate(resource);
  await evaluate("window.dispatchEvent(new Event('focus'))");
  await expect(resource + ' > ' + beforeRefresh);
  await expect("document.getElementById('context-summary').matches(':popover-open')");
  await click('#chat-context a[href="#session-context"]');
  await expect("location.hash==='#session-context' && document.getElementById('qx-session-context')");
  await resize(1440, 920);
  await evaluate("document.querySelector('#sidebar a[data-page=bindings]').click()");
  await expect("document.querySelector('#active-session')?.value==="+JSON.stringify(session));
  await evaluate("document.getElementById('new-session').click()");
  await expect("document.querySelector('#active-session')?.value!=="+JSON.stringify(session)+" && document.getElementById('new-session')&&!document.getElementById('new-session').disabled");
  await evaluate("document.querySelector('#sidebar a[data-page=chat]').click()");
  await expect("document.querySelector('#messages .chat-empty') && !document.getElementById('send').disabled");
  const short = await measure();
  assert.deepEqual([short.overflowX, short.overflowY, short.logOverflow], [0, 0, 0]);
  assert.ok(short.form && short.send && short.attach, 'empty session keeps the composer available');
  await evaluate("document.querySelector('#sidebar a[data-page=bindings]').click()");
  await expect("document.querySelector('#active-session')&&!document.getElementById('new-session').disabled");
  await evaluate("(()=>{const s=document.getElementById('active-session');s.value="+JSON.stringify(session)+";s.dispatchEvent(new Event('change',{bubbles:true}));document.getElementById('apply-session').click();return true})()");
  await expect("document.querySelector('#active-session')?.value==="+JSON.stringify(session)+" && document.getElementById('apply-session').disabled");
  await evaluate("document.querySelector('#sidebar a[data-page=chat]').click()");
  await expect("document.querySelectorAll('#messages .message').length>=20");
}
