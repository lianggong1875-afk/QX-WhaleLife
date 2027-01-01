import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {mkdtemp, mkdir, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {withNativeEdge} from './starmap-edge.mjs';

const [upstream, output] = process.argv.slice(2), edge = process.env.QX_EDGE;
assert.ok(isAbsolute(upstream ?? '') && isAbsolute(edge ?? '') && (!output || isAbsolute(output)),
  'QX_EDGE=<Edge path>; node acceptance/wallpaper-edge.mjs <WhaleLife> [screenshot directory]');
const root = await realpath(tmpdir()), stage = await mkdtemp(join(root, 'qx-wallpaper-edge-'));
const project = fileURLToPath(new URL('..', import.meta.url)), data = join(stage, 'data');
const {WebSocket} = createRequire(join(upstream, 'package.json'))('ws');
const system = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/iu.test(k)));
const limit = (p, time) => Promise.race([p, delay(time, null, {ref: false}).then(() => {throw Error('Wallpaper acceptance timed out');})]);
let proc, exit;
async function start() {
  proc = spawn(process.execPath, [join(project, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data],
    {windowsHide: true, env: {...system, HOME: stage, USERPROFILE: stage, APPDATA: stage, LOCALAPPDATA: stage, TEMP: stage, TMP: stage, TMPDIR: stage},
      stdio: ['pipe', 'pipe', 'inherit']});
  exit = once(proc, 'exit');
  const {url} = await limit(new Promise((ok, bad) => {
    let text = '';
    proc.stdout.setEncoding('utf8').on('data', part => {
      text += part;
      for (const line of text.split('\n'))if (line.startsWith('QX-NATIVE-READY '))ok(JSON.parse(line.slice(16)));
    });
    exit.then(() => bad(Error('native host exited')), bad);
  }), 20000);
  const login = await fetch(url+'/api/login', {method: 'POST', headers: {Origin: url, 'Content-Type': 'application/json'}, body: '{"password":""}'});
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';', 1)[0];
  return {url, cookie};
}
async function stop() {
  if (!proc || proc.exitCode !== null)return;
  proc.stdin.end('stop\n');
  try {assert.equal((await limit(exit, 9000))[0], 0);}
  finally {if (proc.exitCode === null) {proc.kill(); await limit(exit, 3000).catch(() => {});}}
}
async function run(profile, {url, cookie}, verify) {
  const api = async (sub, payload, {origin = url, authorized = true} = {}) => fetch(url+'/plugins/qx-life/'+sub, {method: 'POST',
    headers: {Origin: origin, 'Content-Type': 'application/json', ...(authorized ? {Cookie: cookie} : {})}, body: JSON.stringify(payload)});
  await withNativeEdge({edge, profile: join(stage, profile), url, cookie, WebSocket}, async({cdp, evaluate, expect}) => {
    const query = (id) => 'document.querySelector('+JSON.stringify(id)+')';
    const click = (id) => evaluate(query(id)+'.click(),true');
    const shot = async(name) => {
      if (!output)return;
      await evaluate("if(!document.querySelector('#qx-evidence-label')){const e=document.createElement('span');e.id='qx-evidence-label';e.textContent='隔离验收 · 合成壁纸';Object.assign(e.style,{position:'fixed',bottom:'8px',right:'12px',zIndex:9999,background:'#302348',color:'#fff',padding:'4px 8px',borderRadius:'7px'});document.body.append(e);}true;");
      await writeFile(join(output, name+'.png'), Buffer.from((await cdp('Page.captureScreenshot', {format: 'png'})).data, 'base64'));
    };
    await cdp('Emulation.setDeviceMetricsOverride', {width: 1270, height: 900, deviceScaleFactor: 1, mobile: false});
    await cdp('Page.navigate', {url: url+'/#chat'});
    await expect("Boolean(document.querySelector('#qx-appearance-button:not([hidden])'))&&!!document.querySelector('.chat-panel')");
    await verify({api, cdp, evaluate, expect, click, shot, query});
  });
}
const library = "document.querySelectorAll('#qx-wallpaper-library .qx-wall-card')";
const photo = "document.querySelector('#shell').classList.contains('qx-wallpaper-active')";
const preview = name => "document.querySelector('#qx-wallpaper-preview-label')?.textContent==="+JSON.stringify(name);
const titleA = '合成薄暮山野', titleB = '合成海湾晨光';
try {
  if (output)await mkdir(output, {recursive: true});
  await run('edge-first', await start(), async({api, cdp, evaluate, expect, click, shot, query}) => {
    assert.ok([401, 403].includes((await api('wallpaper', {action: 'read'}, {authorized: false})).status));
    assert.equal((await api('wallpaper', {action: 'read'}, {origin: 'http://example.invalid'})).status, 403);
    await click('#qx-appearance-button'); await expect(query('#qx-wallpaper-dialog')+'.open');
    await expect(preview('默认外观'));
    const galleryBefore = await (await api('gallery', {action: 'list', session: null, query: {}})).json();
    assert.equal(galleryBefore.total, 0);
    const draw = async (name, top, bottom) => {
      const image = await evaluate("(()=>{const c=document.createElement('canvas');c.width=1024;c.height=576;const p=c.getContext('2d');"
        +"const a=p.createLinearGradient(0,0,0,576);a.addColorStop(0,"+JSON.stringify(top)+");a.addColorStop(1,"+JSON.stringify(bottom)+");p.fillStyle=a;p.fillRect(0,0,1024,576);"
        +"p.fillStyle='#f6eaff';p.beginPath();p.arc(720,150,55,0,7);p.fill();"
        +"for(let i=0;i<5;i++){p.beginPath();p.moveTo(0,370+i*42);p.lineTo(290,245+i*53);p.lineTo(530,385+i*37);p.lineTo(800,315+i*46);p.lineTo(1024,360+i*38);p.lineTo(1024,576);p.lineTo(0,576);p.closePath();p.fillStyle='hsla('+(230+i*13)+',43%,'+(53-i*6)+'%,.70)';p.fill();}"
        +"return c.toDataURL('image/png').slice(22);})()");
      const file = join(stage, name+'.png'); await writeFile(file, Buffer.from(image, 'base64')); return file;
    };
    const files = await Promise.all([draw(titleA, '#9a68b9', '#f2b89d'), draw(titleB, '#52a5bf', '#eeeed4')]);
    const {result:{objectId}} = await cdp('Runtime.evaluate', {expression: query('#qx-wallpaper-input')});
    try {await cdp('DOM.setFileInputFiles', {objectId, files});} finally {await cdp('Runtime.releaseObject', {objectId});}
    await expect(library+'.length===2&&'+preview(titleB)+'&&'+photo);
    const first = JSON.stringify('使用 '+titleA);
    await click('#qx-wallpaper-library [aria-label='+first+']');
    await expect(preview(titleA));
    await evaluate("document.querySelector('#qx-wallpaper-fit').value='contain';document.querySelector('#qx-wallpaper-fit').dispatchEvent(new Event('change'));true");
    await expect("document.querySelector('#shell').style.getPropertyValue('--qx-wall-fit')==='contain'");
    await evaluate("document.querySelector('#qx-wallpaper-shade').value='quiet';document.querySelector('#qx-wallpaper-shade').dispatchEvent(new Event('change'));true");
    await expect("document.querySelector('#shell').style.getPropertyValue('--qx-wall-surface')==='rgba(253,252,255,.96)'");
    await click('#qx-wallpaper-close'); await expect('!'+query('#qx-wallpaper-dialog')+'.open&&'+photo);
    await expect("getComputedStyle(document.querySelector('.workspace')).backgroundImage.includes('blob:')");
    await shot('wallpaper-chat-1270');
    await click('#qx-appearance-button'); await expect(query('#qx-wallpaper-dialog')+'.open');
    await cdp('Emulation.setDeviceMetricsOverride', {width: 360, height: 720, deviceScaleFactor: 1, mobile: false});
    await expect("innerWidth===360&&document.documentElement.scrollWidth<=360&&document.querySelector('#qx-wallpaper-dialog').scrollWidth<=336");
    await shot('wallpaper-picker-360');
    await click('#qx-wallpaper-close');
    await expect("document.querySelector('#qx-appearance-button svg').getBoundingClientRect().width>=16");
    await click('#qx-appearance-button'); await expect(query('#qx-wallpaper-dialog')+'.open');
    const galleryAfter = await (await api('gallery', {action: 'list', session: null, query: {}})).json();
    assert.equal(galleryAfter.total, 0);
  });
  await stop();
  await run('edge-restarted', await start(), async({api, evaluate, expect, click, shot, query}) => {
    await expect(photo+"&&document.querySelector('#shell').style.getPropertyValue('--qx-wall-fit')==='contain'");
    await click('#qx-appearance-button'); await expect(preview(titleA)+'&&'+library+'.length===2');
    await expect("document.querySelector('#qx-wallpaper-shade').value==='quiet'");
    await shot('wallpaper-persisted-1270');
    const before = await (await api('wallpaper', {action: 'read'})).json();
    const other = before.items.find(v => v.title === titleB)?.id;
    assert.ok(other);
    await click('#qx-wallpaper-library [aria-label='+JSON.stringify('移除 '+titleB)+']');
    await expect(preview(titleA)+'&&'+library+'.length===1&&'+photo);
    assert.equal((await api('wallpaper', {action: 'image', id: other, session: before.session})).status, 404);
    await click('#qx-wallpaper-reset');
    await expect(preview('默认外观')+'&&'+library+'.length===1&&!'+photo);
    await click('#qx-wallpaper-library [aria-label='+JSON.stringify('使用 '+titleA)+']');
    await expect(preview(titleA)+'&&'+photo);
    await click('#qx-wallpaper-library [aria-label='+JSON.stringify('移除 '+titleA)+']');
    await expect(preview('默认外观')+'&&'+library+'.length===0&&!'+photo);
  });
  console.log(JSON.stringify({ok: true, windows: process.platform === 'win32', realPinnedHost: true, realBrowser: true, localFilePicker: true,
    multiple: true, chatSurface: true, narrow360: true, restart: true, restoreAndRemove: true, photoLibraryUnchanged: true, syntheticOnly: true, vendorCalls: 0}));
} finally {
  await stop();
  const actual = await realpath(stage);
  if (actual === resolve(stage) && dirname(actual) === root && basename(actual).startsWith('qx-wallpaper-edge-'))
    await rm(actual, {recursive: true, force: true, maxRetries: 8, retryDelay: 250});
  else process.exitCode = 2;
}
