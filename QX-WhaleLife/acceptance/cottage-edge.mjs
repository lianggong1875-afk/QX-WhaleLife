import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';

// The host keeps an open plugin iframe when another window changes the current private session.
export async function verifyCottageSessionSwitch({cdp, read, see, click, url, session, selectedId, defaultId}) {
  await read("(()=>{const w=d.defaultView,original=w.fetch,p=w.qxSessionProbe={rows:[],restore:()=>{w.fetch=original;}};"
    +"w.fetch=async(...args)=>{const body=args[0]==='./assets-state'?JSON.parse(args[1].body):null;"
    +"const res=await original.apply(w,args);if(body){const value=await res.clone().json();"
    +"p.rows.push([body.action,body.session??null,body.worldId??null,res.status,value.reason??null,value.session??null]);}return res;};return true;})()");
  const {targetId} = await cdp('Target.createTarget', {url: url+'/#bindings', newWindow: true});
  const {sessionId} = await cdp('Target.attachToTarget', {targetId, flatten: true});
  const other = async expression => {
    const response = await cdp('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}, sessionId);
    assert.equal(response.exceptionDetails, undefined, JSON.stringify(response.exceptionDetails));
    return response.result?.value;
  };
  const selectSession = async input => other("fetch('/api/session/current',{method:'POST',headers:{'Content-Type':'application/json'},body:"
    +JSON.stringify(JSON.stringify(input))+"}).then(async r=>{if(!r.ok)throw Error('Unable to switch acceptance session');return (await r.json()).id;})");
  let switched = false;
  try {
    for (let n = 0; n<100 && !await other("location.origin==="+JSON.stringify(url)); n++)await new Promise(r => setTimeout(r, 65));
    const second = await selectSession({create: true});
    switched = true;
    assert.match(second, /^web_[a-f0-9]{32}$/u);
    assert.notEqual(second, session);
    await cdp('Page.bringToFront');
    assert.ok(await read("!!d.defaultView.qxSessionProbe && $('world-select').value==="+JSON.stringify(selectedId)),
      'The same extension iframe must still hold the previously selected cottage');
    const originalSpot = await read("$('room-spot').textContent");
    assert.match(originalSpot, /^位置：.+/u);
    await click('[data-world-destination=kitchen]');
    await see("d.defaultView.qxSessionProbe.rows.length===1 && !q('[data-panel=room]').inert && $('status').textContent.includes('会话已切换')");
    assert.deepEqual(await read('d.defaultView.qxSessionProbe.rows'), [['worldWrite', session, null, 409, null, null]],
      'A stale write must be rejected and must not retry');
    assert.equal(await read("$('room-spot').textContent"), originalSpot,
      'A rejected shortcut must keep showing the last saved location');
    await click('#world-refresh');
    await see("d.defaultView.qxSessionProbe.rows.length===3 && !$('status').textContent && $('world-select').value==="+JSON.stringify(defaultId));
    assert.deepEqual(await read('d.defaultView.qxSessionProbe.rows'), [
      ['worldWrite', session, null, 409, null, null],
      ['read', session, selectedId, 409, 'session-changed', null],
      ['read', null, null, 200, null, second],
    ], 'Only a stale selected read may restart once, discarding the old cottage and session');
    await click('#world-refresh');
    await see("d.defaultView.qxSessionProbe.rows.length===4");
    assert.deepEqual((await read('d.defaultView.qxSessionProbe.rows')).at(-1), ['read', second, defaultId, 200, null, second]);
    assert.equal(await selectSession({id: session}), session);
    switched = false;
    await click('#world-refresh');
    await see("d.defaultView.qxSessionProbe.rows.length===6 && !$('status').textContent");
    assert.deepEqual((await read('d.defaultView.qxSessionProbe.rows')).at(-1), ['read', null, null, 200, null, session]);
  } finally {
    if (switched)await selectSession({id: session});
    await cdp('Target.closeTarget', {targetId});
    await read("d.defaultView.qxSessionProbe?.restore(),true");
  }
}

export async function verifyCottageInteraction({cdp, evaluate, expect, url}) {
  const run = async expression => {
    const result = await cdp('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
    assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
    return result.result?.value;
  };
  // Gain no capability beyond the regular authenticated import. Use disposable state and synthetic crops.
  const fixture = await run("(async()=>{const stamp=h=>new Date(Date.now()+h*3600000).toISOString();"
    +"const post=(action,detail)=>fetch('./assets-state',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...detail})}).then(async r=>{const v=await r.json();if(!r.ok)throw Error(v.error);return v;});"
    +"const {session}=await post('read',{});const {batchId}=await post('begin',{session,sourceId:'菜圃浏览器合成验收'});"
    +"const now={seed:61923,generator:1,at:'desk',since:stamp(-2),changes:{},crop:{name:'合成番茄',sownAt:stamp(-60),countedAt:stamp(-50),wateredUntil:stamp(-1),growth:0}};"
    +"const put=async(name,value,batch=batchId)=>{const file=await fetch('./assets-file',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-QX-Session':session,'X-QX-Batch':batch,'X-QX-Name':encodeURIComponent(name+'/cottage.json')},body:JSON.stringify(value)}).then(r=>r.json());"
    +"if(!file.ok)throw Error(JSON.stringify(file));return file.item.id;};"
    +"const ids=[await put('合成小屋',now),await put('边界院门',{...now,at:'gate',crop:null}),await put('边界信箱',{...now,at:'mailbox',crop:null})];"
    +"const preview=await post('seal',{session,batchId,ids});await post('confirm',{session,batchId,digest:preview.digest,ids,confirmed:true});"
    +"const contrasts=[];for(const name of ['刷新对照甲','刷新对照乙']){const {batchId:batch}=await post('begin',{session,sourceId:'小屋验收 '+name});"
    +"const ids=[await put(name,{...now,crop:{...now.crop,name:name+'的植物'}},batch)];const preview=await post('seal',{session,batchId:batch,ids});"
    +"await post('confirm',{session,batchId:batch,digest:preview.digest,ids,confirmed:true});contrasts.push({name,batch});}"
    +"const {world}=await post('world',{session});const find=name=>world.worlds.find(w=>w.name===name).id;"
    +"const contrast=contrasts.map(x=>({...x,id:find(x.name)})).find(x=>x.id!==world.worldId);"
    +"return {session,contrast,defaultId:world.worldId,sownAt:now.crop.sownAt,house:find('合成小屋'),gate:find('边界院门'),mailbox:find('边界信箱')};})()");
  await cdp('Emulation.setDeviceMetricsOverride', {width: 1220, height: 940, deviceScaleFactor: 1, mobile: false});
  await cdp('Page.navigate', {url: url+'/#chat'});
  const panel = "document.querySelector('iframe.extension-frame')?.contentDocument";
  await expect("Array.from(document.querySelectorAll('a')).some(a=>a.textContent.trim()==='千星·生活资产')");
  await evaluate("Array.from(document.querySelectorAll('a')).find(a=>a.textContent.trim()==='千星·生活资产').click()");
  await expect(panel+"?.querySelector('#assets-inventory')?.textContent.includes('项在家')");
  const frame = program => "(d=>{const $=id=>d.getElementById(id),q=s=>d.querySelector(s);return "+program+";})("+panel+")";
  const read = program => evaluate(frame(program));
  const see = program => expect(panel+"?.querySelector('#assets-inventory') && "+frame(program));
  const click = selector => read('q('+JSON.stringify(selector)+').click(),true');
  async function saveScreenshot(name) {
    if (!process.env.QX_HOME_SCREENSHOTS)return;
    await run("document.fonts.ready.then(()=>true)");
    const out = await cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false});
    await writeFile(join(process.env.QX_HOME_SCREENSHOTS, name+'.png'), Buffer.from(out.data, 'base64'));
  }
  await saveScreenshot('home-1220');
  await click('.welcome [data-tab=room]');
  await see("d.location.hash==='#room' && q('nav [data-tab=room]').getAttribute('aria-current')==='page'");
  await click('nav [data-tab=room]');
  await see("!q('[data-panel=room]').inert && $('world-select').options.length>=3");
  const selectWorld = id => read("($('world-select').value="+JSON.stringify(id)+",$('world-select').dispatchEvent(new Event('change')),true)");
  // A non-default source stays open across both refresh buttons; a withdrawn one never silently falls back.
  const other = JSON.stringify(fixture.contrast.id), otherCrop = JSON.stringify(fixture.contrast.name+'的植物');
  const otherOpen = "$('world-select').value==="+other+" && $('crop-name').textContent==="+otherCrop+" && !q('[data-panel=room]').inert";
  async function refreshWorld(selector, id, ready) {
    await read("(()=>{const w=d.defaultView,original=w.fetch,probe=w.qxRefreshProbe={requests:[],done:false,restore:()=>{w.fetch=original;}};"
      +"w.fetch=async(...args)=>{const request=args[0]==='./assets-state'?JSON.parse(args[1].body):null;"
      +"const tracked=['read','world'].includes(request?.action);if(tracked)probe.requests.push([request.action,request.worldId,request.offset]);"
      +"const r=await original.apply(w,args);if(tracked)probe.done=r.ok;return r;};return true;})()");
    await click(selector);
    await see("d.defaultView.qxRefreshProbe.done && ("+ready+")");
    assert.deepEqual(await read("d.defaultView.qxRefreshProbe.requests"), [['read', id, 0]]);
    await read("d.defaultView.qxRefreshProbe.restore(),true");
  }
  await selectWorld(fixture.contrast.id);
  await see(otherOpen);
  await refreshWorld('#world-refresh', fixture.contrast.id, otherOpen);
  await click('nav [data-tab=today]');
  await see("d.location.hash==='#today' && !q('[data-panel=today]').hidden");
  await refreshWorld('#refresh', fixture.contrast.id, otherOpen+" && $('today-crop').textContent.startsWith("+otherCrop+")");
  await click('nav [data-tab=room]');
  await see("d.location.hash==='#room' && "+otherOpen);
  await verifyCottageSessionSwitch({cdp, read, see, click, url, session: fixture.session, selectedId: fixture.contrast.id, defaultId: fixture.defaultId});
  await selectWorld(fixture.contrast.id);
  await see(otherOpen);
  const retract = JSON.stringify({action: 'retract', session: fixture.session, batchId: fixture.contrast.batch, confirmed: true});
  assert.equal(await run(frame("d.defaultView.fetch('./assets-state',{method:'POST',headers:{'Content-Type':'application/json'},body:"
    +JSON.stringify(retract)+"}).then(r=>r.ok)")), true);
  const noFallback = "!$('world-empty').hidden && $('world-scene').hidden && !$('asset-room-frame').firstElementChild && $('world-select').value===''"
    +" && !$('world-select').disabled && $('world-empty-reason').textContent.includes('重新选择') && !q('[data-panel=room]').inert";
  await refreshWorld('#world-refresh', fixture.contrast.id, noFallback);
  await click('nav [data-tab=today]');
  await see("d.location.hash==='#today' && !q('[data-panel=today]').hidden");
  await click('nav [data-tab=room]');
  await see("d.location.hash==='#room' && "+noFallback);
  await refreshWorld('#world-refresh', null, noFallback);
  await selectWorld(fixture.house);
  await see("!$('world-scene').hidden && $('room-spot').textContent==='位置：书桌' && $('plant-art').dataset.stage==='ripe'");
  assert.equal(await read("$('crop-start').title"), fixture.sownAt);
  assert.equal(await read("$('crop-progress').value"), 48);
  assert.equal(await read("q('[data-world=harvest]').disabled"), true);
  assert.equal(await read("$('room-spot').textContent"), '位置：书桌');
  const room = "q('#asset-room-frame iframe')?.contentDocument?.getElementById('room')";
  await see(room+"?.dataset.drawn==='true' && "+room+"?.dataset.place==='desk' && "+room+"?.dataset.plant==='ripe'");
  assert.equal(await read("q('#asset-room-frame iframe').contentDocument.location.pathname"), '/plugins/qx-life/room/room.html');
  assert.ok(await read(room+".getContext('webgl2')!==null"));
  await see(room+"?.dataset.portrait==='visible'");
  const scene = "q('#asset-room-frame iframe').contentDocument";
  const inScene = selector => scene+'.querySelector('+JSON.stringify(selector)+')';
  const sceneClick = selector => read(inScene(selector)+'.click(),true');
  await see('!'+inScene('#open-places')+'.disabled && !'+inScene('#open-avatar')+'.disabled && $("world-location-row").hidden');
  const [x, y] = await read("(()=>{const a=d.defaultView.frameElement.getBoundingClientRect(),b=q('#asset-room-frame iframe').getBoundingClientRect(),c="+room+".getBoundingClientRect();return [a.left+b.left+c.left+c.width*.25,a.top+b.top+c.top+c.height*.56];})()");
  await cdp('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1});
  await cdp('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1});
  await see(room+".dataset.focusPlace==='kitchen' && !"+inScene('#place-card')+'.hidden');
  await sceneClick('#leave-place');
  const walk = async(place, facing) => {
    await sceneClick('#open-places');
    await see(inScene('#places-menu')+'.open');
    const saved = await read(room+'.dataset.place');
    await sceneClick('[data-place='+place+']');
    await see(room+'.dataset.focusPlace==='+JSON.stringify(place)+' && !'+inScene('#save-place')+'.disabled');
    assert.equal(await read(room+'.dataset.place'), saved, 'taking a look does not write the saved position');
    await sceneClick('#save-place');
    await see(room+"?.dataset.place==="+JSON.stringify(place)+" && (/^[1-4]$/u).test("+room+".dataset.poseFrame) && "+room+".dataset.facing==="+JSON.stringify(facing));
    const seen = new Set();
    for (let i = 0; i<16; i++) {
      const pose = await read("["+room+".dataset.poseFrame,"+room+".dataset.facing]");
      if (/^[1-4]$/u.test(pose[0]) && pose[1] === facing)seen.add(pose[0]);
      if (seen.size >= 2)break;
      await new Promise(resolve => setTimeout(resolve, 85));
    }
    assert.ok(seen.size >= 2, 'the actual painted scene must show different walk cells while moving '+facing);
    await see(room+"?.dataset.motion==='idle' && !q('[data-panel=room]').inert");
  };
  await walk('room', 'left');
  await walk('desk', 'right');
  const snapshotRequest = JSON.stringify({action: 'world', session: fixture.session, worldId: fixture.house});
  const snapshot = () => run("fetch('/plugins/qx-life/assets-state',{method:'POST',headers:{'Content-Type':'application/json'},body:"
    +JSON.stringify(snapshotRequest)+"}).then(async r=>{if(!r.ok)throw Error('fixture snapshot unavailable');const {world}=await r.json();"
    +"return [world.cottage.at,world.revision,world.historyCount];})");
  const worldPolicy = more => run(frame("d.defaultView.fetch('/plugins/qx-life/world',{method:'POST',headers:{'Content-Type':'application/json'},body:"
    +JSON.stringify(JSON.stringify(more ? {action: 'policy', ...more} : {action: 'read'}))+"}).then(async r=>{if(!r.ok)throw Error('fixture world policy unavailable');return (await r.json()).world;})"));
  const {policy:originalPolicy, now, timeZone} = await worldPolicy();
  let rev = originalPolicy.rev;
  const setPolicy = async (quietStart, quietEnd, paused = false) => {
    const value = await worldPolicy({rev, quietStart, quietEnd, paused});
    rev = value.policy.rev;
    await click('#world-refresh');
    return value.state;
  };
  const local = offset => new Intl.DateTimeFormat('en-GB', {timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).format(now+offset*3600000);
  // The baseline runs at any local hour. First prove actual quiet hours block
  // motion, then use the ordinary owner policy for the positive control.
  assert.equal(await setPolicy(local(-1), local(1)), 'quiet');
  await see(inScene('#avatar-wander')+'.disabled && '+inScene('#activity-state')+".textContent.includes('安静时段')");
  assert.equal(await setPolicy('00:00', '00:00'), 'available');
  const beforeWalk = await snapshot();
  await see('!'+inScene('#avatar-wander')+'.disabled');
  await sceneClick('#avatar-wander');
  await see(room+".dataset.ambientPlace==='window' && (/^[1-4]$/u).test("+room+".dataset.poseFrame) && "+room+".dataset.place==='desk'");
  assert.deepEqual(await snapshot(), beforeWalk, 'walking in the view never adds a real movement or activity receipt');
  await sceneClick('#avatar-wander');
  await see(room+".dataset.ambientPlace==='' && "+room+".dataset.motion==='idle'");
  await sceneClick('#avatar-wander');
  await click('nav [data-tab=today]');
  await see("!q('#asset-room-frame iframe')");
  await click('nav [data-tab=room]');
  await see(room+"?.dataset.drawn==='true' && "+inScene('#avatar-wander')+'.checked && !'+inScene('#avatar-wander')+'.disabled');
  await sceneClick('#avatar-wander');
  assert.deepEqual(await snapshot(), beforeWalk, 'leaving the scene and returning never writes an activity');
  await cdp('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]});
  await see(inScene('#avatar-wander')+'.disabled && '+inScene('#activity-state')+".textContent.includes('减少动态效果')");
  await cdp('Emulation.setEmulatedMedia', {features: []});
  await see('!'+inScene('#avatar-wander')+'.disabled');
  if (process.env.QX_HOME_SCREENSHOTS) {
    await evaluate("(()=>{const tag=document.createElement('span');tag.id='cottage-proof';tag.textContent='小屋合成验收';"
      +"Object.assign(tag.style,{position:'fixed',right:'12px',bottom:'10px',zIndex:9000,background:'#18394e',color:'#fff',padding:'4px 9px',borderRadius:'6px'});document.body.append(tag);return true;})()");
    await saveScreenshot('cottage-controls-desktop');
  }
  await setPolicy(originalPolicy.quietStart, originalPolicy.quietEnd, originalPolicy.paused);
  for (const width of [640, 320]) {
    await cdp('Emulation.setDeviceMetricsOverride', {width, height: 940, deviceScaleFactor: 1, mobile: false});
    await expect('innerWidth==='+width+" && getComputedStyle(document.querySelector('.workspace')).marginLeft==='0px'");
    await see(scene+'.documentElement.scrollWidth<='+scene+'.documentElement.clientWidth');
    await sceneClick('#open-places');
    await see(inScene('#places-menu')+'.open && '+inScene('#places-menu')+'.getBoundingClientRect().width<='+scene+'.documentElement.clientWidth');
    assert.equal(await read(scene+".querySelectorAll('#place-options button').length"), 15);
    await saveScreenshot('cottage-controls-'+width);
    await sceneClick('#places-menu button[aria-label]');
    await see('!'+inScene('#places-menu')+'.open');
  }
  await cdp('Emulation.setDeviceMetricsOverride', {width: 1220, height: 940, deviceScaleFactor: 1, mobile: false});
  await see(room+"?.dataset.drawn==='true' && $('world-location-row').hidden && !q('[data-panel=room]').inert && !q('[data-world-destination=garden]').hidden");
  await click('[data-world-destination=garden]');
  try {
    await see("$('room-spot').textContent==='位置：菜圃' && !q('[data-world=harvest]').disabled && !q('[data-panel=room]').inert");
  } catch (error) {
    throw Error(error.message+' · '+JSON.stringify(await read("[$('status').textContent,$('room-spot').textContent,$('crop-help').textContent,q('[data-panel=room]').inert,q('[data-world=harvest]').disabled,q('[data-world-destination=garden]').hidden]")));
  }
  await see(room+"?.dataset.place==='garden'");
  assert.equal(await read("$('room-spot').textContent"), '位置：菜圃');
  await see("q('#seedling .fruit').getBoundingClientRect().width>0 && q('[data-world=harvest]').getBoundingClientRect().bottom<=d.documentElement.clientHeight");
  if (process.env.QX_HOME_SCREENSHOTS) {
    await see("!$('status').textContent");
    // The full outdoor path is longer than the normal UI polling window on software WebGL.
    const until = Date.now()+60000;
    while (Date.now()<until && await read(room+"?.dataset.motion") !== 'idle')await new Promise(r => setTimeout(r, 350));
    assert.equal(await read(room+"?.dataset.motion"), 'idle');
  }
  await saveScreenshot('cottage-1220');
  await click('[data-world=harvest]');
  await see("$('plant-art').dataset.stage==='empty' && $('crop-name').textContent==='暂无植物'");
  assert.match(await read("$('world-inventory').textContent"), /合成番茄 ×1/u);
  await see(room+"?.dataset.plant==='empty'");
  await see("q('#seedling .seed').getBoundingClientRect().width===0 && q('[data-world=use]').disabled");
  await see("q('#cupboard').tagName==='SECTION' && q('#world-inventory').getClientRects().length>0");
  await click('#world-inventory button');
  await see("$('world-item').value==='合成番茄' && !q('[data-world=use]').disabled");
  await see("q('#cupboard').tagName==='SECTION' && q('#world-inventory').getClientRects().length>0");
  await click('[data-world=sow]');
  await see("$('plant-art').dataset.stage==='sprout' && $('crop-name').textContent==='番茄'");
  await see(room+"?.dataset.plant==='sprout'");
  await click('[data-world=water]');
  await see("!q('[data-panel=room]').inert && $('world-history').textContent.includes('给菜圃浇水')");
  await read("($('world-weather').value='rain',$('world-weather').dispatchEvent(new Event('input')),true)");
  await click('[data-world=weather]');
  await see("$('room-weather').textContent.includes('雨') && q('[data-world=water]').disabled && $('crop-help').textContent.includes('雨中')");
  const narrowView = async width => {
    await cdp('Emulation.setDeviceMetricsOverride', {width, height: 940, deviceScaleFactor: 1, mobile: false});
    // The pinned host animates the sidebar margin for .2s. Measure the settled drawer layout.
    await expect("innerWidth==="+width+" && getComputedStyle(document.querySelector('.workspace')).marginLeft==='0px'");
    await see("$('world-scene').clientWidth>0");
    const extent = await read("[d.documentElement.clientWidth,d.documentElement.scrollWidth]");
    assert.ok(extent[1] <= extent[0], 'Cottage overflows within a '+width+'px console: '+extent.join(' / '));
  };
  await narrowView(640);
  await see("q('#seedling .raindrops').getBoundingClientRect().width>0 && q('#seedling .fruit').getBoundingClientRect().width===0");
  if (process.env.QX_HOME_SCREENSHOTS)await see("!$('status').textContent && (d.defaultView.scrollTo(0,0),true)");
  await saveScreenshot('cottage-640');
  await narrowView(320);
  await saveScreenshot('cottage-320');
  // Reopening the real page must read the persisted crop, the rain and the same garden location.
  await cdp('Page.navigate', {url: url+'/plugins/qx-life/assets.html'});
  await expect("document.querySelector('#assets-inventory')?.textContent.includes('项在家')");
  await evaluate("document.querySelector('nav [data-tab=room]').click()");
  await expect("document.querySelector('#world-select').options.length>=3 && !document.querySelector('[data-panel=room]').inert");
  await evaluate("(q=>{q.value="+JSON.stringify(fixture.house)+";q.dispatchEvent(new Event('change'));})(document.querySelector('#world-select'))");
  await expect("document.querySelector('#room-spot')?.textContent==='位置：菜圃' && document.querySelector('#plant-art')?.dataset.stage==='sprout'");
  assert.match(await evaluate("document.querySelector('#room-weather').textContent"), /雨/u);

  await cdp('Emulation.setDeviceMetricsOverride', {width: 1080, height: 880, deviceScaleFactor: 1, mobile: false});
  await cdp('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: 'dark'}]});
  await expect("document.querySelector('#asset-room-frame iframe')?.contentDocument?.querySelector('#room')?.dataset.portrait==='visible'");
  await saveScreenshot('cottage-dark');
  await cdp('Emulation.setEmulatedMedia', {features: []});
  await evaluate("document.querySelector('[data-world-destination=kitchen]').click()");
  await expect("document.querySelector('#room-spot').textContent==='位置：厨房' && !document.querySelector('[data-panel=room]').inert");
  await evaluate("(q=>{q.value='茄子烧豆腐';q.dispatchEvent(new Event('input'));})(document.querySelector('#world-dish'))");
  await evaluate("document.querySelector('[data-world=cook]').click()");
  await expect("document.querySelector('#world-pot').textContent.includes('茄子烧豆腐 · 烹饪中') && document.querySelector('[data-world=eat]').disabled");
  await evaluate("document.querySelector('[data-world-destination=line]').click()");
  await expect("document.querySelector('#room-spot').textContent==='位置：晾衣绳' && document.querySelector('[data-world=hang]').disabled && document.querySelector('#laundry-help').textContent.includes('下雨')");
  await cdp('Page.navigate', {url: url+'/plugins/qx-life/life.html'});
  await expect("document.querySelector('#day')?.textContent.includes('月')");
  await saveScreenshot('today-1080');
  await evaluate("document.querySelector('.quick-links a[href=\"assets.html#room\"]').click()");
  await expect("document.querySelector('nav [data-tab=room]')?.getAttribute('aria-current')==='page' && document.querySelector('#world-select').options.length>=3");
  async function showCanvas(worldId, destination, blank) {
    await cdp('Network.setBlockedURLs', {urls: blank ? [url+'/plugins/qx-life/cottage-persona.png'] : []});
    await cdp('Page.navigate', {url: url+'/plugins/qx-life/room/room.html?world='+worldId+'&withoutArt='+blank});
    await expect("document.querySelector('#room')?.dataset.drawn==='true' && document.querySelector('#room')?.dataset.place==="
      +JSON.stringify(destination)+(blank ? " && document.querySelector('#portrait-error')?.textContent.includes('形象')" : " && document.querySelector('#room')?.dataset.portrait==='visible'"));
    await settledFrame();
    return shot();
  }
  const settledFrame = () => run("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
  const shot = async() => (await cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false})).data;
  const difference = (a, b) => run('('+((async(a, b) => {
    const pen = new OffscreenCanvas(innerWidth, innerHeight).getContext('2d', {willReadFrequently: true});
    async function unpack(image) {
      const bytes = Uint8Array.from(atob(image), x => x.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], {type: 'image/png'}));
      pen.drawImage(bitmap, 0, 0); bitmap.close();
      return pen.getImageData(0, 0, innerWidth, innerHeight).data;
    }
    const before = await unpack(a), after = await unpack(b);
    let n = 0, l = innerWidth, r = 0;
    for (let y = 55; y<innerHeight-65; y++)for (let x = 0; x<innerWidth; x++) {
      const i = (y*innerWidth+x)*4;
      if (Math.abs(before[i]-after[i])+Math.abs(before[i+1]-after[i+1])+Math.abs(before[i+2]-after[i+2])>80) {
        n++; l = Math.min(l, x); r = Math.max(r, x);
      }
    }
    return {n, l, r};
  }).toString())+')('+JSON.stringify(a)+','+JSON.stringify(b)+')');
  await cdp('Emulation.setDeviceMetricsOverride', {width: 900, height: 710, deviceScaleFactor: 1, mobile: false});
  await showCanvas(fixture.house, 'line', false);
  const setPose = value => evaluate("(()=>{document.querySelector('#open-avatar').click();const s=document.querySelector('#avatar-pose');s.value="+JSON.stringify(value)+";s.dispatchEvent(new Event('change',{bubbles:true}));return true})()");
  const expectedPose = clip => expect("document.querySelector('#room')?.dataset.avatarView==="+JSON.stringify(clip)+" && document.querySelector('#room').dataset.portrait==='visible'");
  const mark = () => evaluate("document.querySelector('#room').dataset.place");
  const beforePreview = await snapshot();
  // Check immediately when the real snapshot is applied, before another frame can hide a flicker.
  const refreshPose = () => run("new Promise(resolve=>{const room=document.querySelector('#room'),label=document.querySelector('#location');"
    +"const observer=new MutationObserver(()=>{observer.disconnect();resolve([room.dataset.avatarView,room.dataset.portrait,label.getClientRects().length>0,label.textContent]);});"
    +"observer.observe(room,{attributes:true,attributeFilter:['data-state']});window.postMessage('qx-room-refresh',location.origin);})");
  await setPose('turn');
  await expectedPose('front');
  let previous = await shot();
  for (const v of ['front-quarter', 'back-quarter', 'back', 'back-quarter', 'front-quarter', 'front']) {
    await evaluate("document.querySelector('#avatar-turn').click()");
    await expectedPose(v);
    assert.equal(await mark(), 'line', 'orientation preview must not change saved place');
    const current = await shot();
    assert.ok((await difference(previous, current)).n>450, 'adjacent view did not paint a different angle: '+v);
    if (v === 'back' && process.env.QX_HOME_SCREENSHOTS)await writeFile(join(process.env.QX_HOME_SCREENSHOTS, 'avatar-back.png'), Buffer.from(current, 'base64'));
    previous = current;
  }
  for (const clip of ['reading', 'sitting', 'sleeping']) {
    await setPose(clip);
    await expectedPose(clip);
    assert.equal(await mark(), 'line', 'pose preview must leave the real cottage untouched');
    const label = await evaluate("document.querySelector('#location').textContent");
    assert.match(label, /^动作预览/u);
    assert.deepEqual(await refreshPose(), [clip, 'visible', true, label], 'snapshot refresh must keep the visible action preview');
    if (process.env.QX_HOME_SCREENSHOTS)await writeFile(join(process.env.QX_HOME_SCREENSHOTS, 'avatar-'+clip+'.png'), Buffer.from(await shot(), 'base64'));
  }
  await setPose('');
  await expectedPose('front');
  assert.equal(await mark(), 'line');
  const savedView = "document.querySelector('#room')?.dataset.place==='line' && document.querySelector('#avatar-pose')?.value==='' && document.querySelector('#location')?.textContent==='位置：晾衣绳'";
  assert.ok(await evaluate(savedView));
  const oldDocument = await evaluate('performance.timeOrigin');
  await cdp('Page.reload');
  await expect('performance.timeOrigin!=='+oldDocument+' && '+savedView);
  assert.deepEqual(await snapshot(), beforePreview, 'pose changes, refresh and reload never write a movement or activity receipt');
  for (const width of [640, 860]) {
    await cdp('Emulation.setDeviceMetricsOverride', {width, height: 490, deviceScaleFactor: 1, mobile: false});
    for (const place of ['gate', 'mailbox']) {
      const saved = fixture[place], blank = await showCanvas(saved, place, true), full = await showCanvas(saved, place, false);
      const pixels = await difference(blank, full);
      assert.ok(pixels.n>1200 && pixels.l >= 15 && pixels.r<width-15, 'the real '+place+' sprite is clipped or absent at '+width+': '+JSON.stringify(pixels));
      await cdp('Input.dispatchMouseEvent', {type: 'mouseWheel', x: width/2, y: 220, deltaX: 0, deltaY: -270});
      await settledFrame();
      const zoom = await difference(full, await shot());
      assert.ok(zoom.n>width*490*.035, 'manual zoom did not change the real room frame');
      await evaluate("document.querySelector('#reset').click()");
      await settledFrame();
      const reset = await shot(), base = await difference(full, reset), portrait = await difference(blank, reset);
      assert.ok(base.n<width*490*.008 && portrait.n>1200 && portrait.l >= 15 && portrait.r<width-15, 'reset lost the sprite at '+place+' / '+width);
      const x = width/2, y = 220;
      await cdp('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1});
      await cdp('Input.dispatchMouseEvent', {type: 'mouseMoved', x: x+50, y: y+21, button: 'left', buttons: 1});
      await cdp('Input.dispatchMouseEvent', {type: 'mouseReleased', x: x+50, y: y+21, button: 'left', buttons: 0, clickCount: 1});
      await settledFrame();
      assert.ok((await difference(full, await shot())).n>width*490*.02, 'the drag did not change the actual orbit');
      await evaluate("document.querySelector('#reset').click()");
      await settledFrame();
      const afterDrag = await shot();
      assert.ok((await difference(full, afterDrag)).n<width*490*.008, 'reset after drag misplaced the lens at '+place+' / '+width);
    }
  }
}

export async function verifyCottageWithoutWebGL({cdp, evaluate, expect, url}) {
  await cdp('Page.navigate', {url: url+'/plugins/qx-life/assets.html#room'});
  const select = "document.querySelector('#world-select')";
  const house = "Array.from("+select+"?.options??[]).find(o=>o.textContent==='合成小屋')";
  await expect('Boolean('+house+')');
  await evaluate('(()=>{const s='+select+';s.value='+house+'.value;s.dispatchEvent(new Event("change"));return true;})()');
  const frame = "document.querySelector('#asset-room-frame iframe')?.contentDocument";
  await expect(frame+"?.querySelector('#fault')?.textContent.includes('WebGL2') && "+frame+"?.querySelector('#cottage-dock')?.hidden"
    +" && !document.querySelector('#world-location-row').hidden && !document.querySelector('[data-panel=room]').inert");
  assert.equal(await evaluate(frame+".querySelector('canvas').getContext('webgl2')===null"), true);
  await evaluate("(()=>{const s=document.querySelector('#world-where');s.value=s.value==='room'?'desk':'room';s.dispatchEvent(new Event('input'));return true;})()");
  const picked = await evaluate("document.querySelector('#world-where').selectedOptions[0].textContent");
  await evaluate("document.querySelector('#world-location-row button').click()");
  await expect("document.querySelector('#room-spot').textContent==="+JSON.stringify('位置：'+picked)+" && !document.querySelector('[data-panel=room]').inert");
  const oldDocument = await evaluate('performance.timeOrigin');
  await cdp('Page.reload');
  await expect('performance.timeOrigin!=='+oldDocument+' && Boolean('+house+')');
  await evaluate('(()=>{const s='+select+';s.value='+house+'.value;s.dispatchEvent(new Event("change"));return true;})()');
  await expect("document.querySelector('#room-spot').textContent==="+JSON.stringify('位置：'+picked)+" && !document.querySelector('#world-location-row').hidden");
}
