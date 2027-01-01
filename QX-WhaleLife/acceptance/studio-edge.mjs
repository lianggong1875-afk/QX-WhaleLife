// Real WhaleLife + Windows Edge in a disposable trial root. No real account or provider.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {withNativeEdge} from './starmap-edge.mjs';
import {fingerprintStock, verifyConsoleShell} from './shell-edge.mjs';

const [upstream, evidence] = process.argv.slice(2), edge = process.env.QX_EDGE;
assert.ok([edge, upstream].every(x => isAbsolute(x ?? '')) && (!evidence || isAbsolute(evidence)),
  'Set QX_EDGE to msedge.exe; pass the absolute pinned WhaleLife directory and optional screenshot directory.');
const temp = await realpath(tmpdir()), stage = await mkdtemp(join(temp, 'qx-studio-edge-'));
const data = join(stage, 'data'), project = fileURLToPath(new URL('..', import.meta.url));
if (evidence)await mkdir(evidence, {recursive: true});
const stock = await fingerprintStock(upstream);
const {WebSocket} = createRequire(join(upstream, 'package.json'))('ws');
const system = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/iu.test(k)));
const child = spawn(process.execPath, [join(project, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data],
  {env: {...system, HOME: stage, USERPROFILE: stage, TMP: stage, TEMP: stage, TMPDIR: stage}, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit']});
child.stdin.on('error', () => {});
const exit = once(child, 'close');
const step = [];
try {
  const {url} = await new Promise((resolve, reject) => {
    let output = ''; const timer = setTimeout(() => reject(Error('native startup timed out')), 30000);
    void exit.then(() => {clearTimeout(timer); reject(Error('native process stopped'))}, reject);
    child.stdout.on('data', buf => {
      output += buf.toString(); let n; while ((n = output.indexOf('\n')) >= 0) {
        const line = output.slice(0, n); output = output.slice(n+1); if (!line.startsWith('QX-NATIVE-READY '))continue;
        clearTimeout(timer); resolve(JSON.parse(line.slice('QX-NATIVE-READY '.length)));
      }
    });
  });
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u);
  const catalog = join(stage, 'synthetic-library');
  await mkdir(join(catalog, 'codex'), {recursive: true});
  for (const [name, value] of Object.entries({
    'library.json': {styles: [{id: 'dusk', name: '合成晚霞水彩', tags: 'dusk watercolor'}], characters: [], templates: []},
    'codex/index.json': {total: 1, uniqueTags: 1, groups: [{slug: 'scene', name: '场景', count: 1}]},
    'codex/scene.json': {group: 'scene', items: [{title: '晚霞测试词', tags: 'dusk'}]},
    'codex/tags.json': {total: 1, items: [{tag: 'dusk', count: 1}]},
  }))await writeFile(join(catalog, name), JSON.stringify(value), 'utf8');
  const api = (path, body, cookie) => fetch(url+path, {method: 'POST', headers: {Origin: url, 'Content-Type': 'application/json', ...(cookie ? {Cookie: cookie} : {})}, body: JSON.stringify(body)});
  const login = await api('/api/login', {password: ''}); assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  await withNativeEdge({edge, profile: join(stage, 'edge'), url, cookie, WebSocket, webGL: false}, async({cdp, evaluate, expect, ws}) => {
    const outbound = [], requests = [];
    ws.on('message', raw => {
      const v = JSON.parse(String(raw));
      if (v.method !== 'Network.requestWillBeSent')return;
      const {url:to, postData} = v.params.request;
      if (!to.startsWith(url+'/') && !to.startsWith('data:'))outbound.push(to);
      if (postData && to.startsWith(url+'/plugins/qx-life/'))requests.push({to, body: JSON.parse(postData)});
    });
    await cdp('Network.setBlockedURLs', {urls: ['https://*']});
    const resize = (width, height = 900) => cdp('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
    const shot = async name => {if (evidence)await writeFile(join(evidence, name+'.png'),
      Buffer.from((await cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false})).data, 'base64'));};
    const selector = s => 'document.querySelector('+JSON.stringify(s)+')';
    const click = (s, focus = false) => evaluate(`${focus ? selector(s)+'.focus();' : ''}${selector(s)}.click();true`);
    const visible = s => `${selector(s)}?.getClientRects().length>0`;
    const content = (s, text) => `${selector(s)}?.textContent.includes(${JSON.stringify(text)})`;
    const submit = (form, fields) => evaluate(Object.entries(fields).map(([s, v]) => `${selector(s)}.value=${JSON.stringify(v)};`).join('')+
      `${selector(form)}.requestSubmit();true`);
    function sizeCheck(width, panel) {
      return evaluate(`(()=>{const p=document.querySelector('#studio-${panel}'),t=document.querySelector('.studio-tabs'),r=e=>e.getBoundingClientRect();
        const controls=[...p.querySelectorAll('input:not([type=checkbox]),select,textarea,button')].filter(e=>r(e).width>0);
        return {width:innerWidth,overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,
          noAccordions:document.querySelectorAll('#view-specialties details').length,
          fit:(r(t).left>=0&&r(t).right<=innerWidth+1)&&controls.every(e=>r(e).left>=0&&r(e).right<=innerWidth+1),
          tabs:[...t.querySelectorAll('[role=tab]')].filter(e=>e.getAttribute('aria-selected')==='true').map(e=>e.dataset.studioTab)
        }})()`).then(result => assert.deepEqual(result, {width, overflow: 0, noAccordions: 0, fit: true, tabs: [panel]}));
    }
    const key = async k => {const windowsVirtualKeyCode = ({Escape: 27, ArrowRight: 39, End: 35})[k]; await cdp('Input.dispatchKeyEvent', {type: 'keyDown', key: k, windowsVirtualKeyCode}); await cdp('Input.dispatchKeyEvent', {type: 'keyUp', key: k, windowsVirtualKeyCode});};
    await cdp('Page.navigate', {url: url+'/plugins/qx-life/life.html#specialties'});
    await expect(visible('#word-form')+' && !document.querySelector("#bili-query").disabled');
    const ids = await evaluate("(()=>{const ids=[...document.querySelectorAll('[id]')].map(e=>e.id);return ids.filter((id,i)=>ids.indexOf(id)!==i)})()");
    assert.deepEqual(ids, []);
    for (const [width, height] of [[320, 850], [640, 850], [1280, 900]]) {
      await resize(width, height); await sizeCheck(width, 'search'); await shot('studio-search-'+width);
    }
    step.push('default search, labels, no stacked accordions, no overflow at 320/640/1280');
    const authQuery = () => requests.filter(x => /^bili(?:Search|Metadata)$/u.test(x.body.action)).length;
    // Attempted form submit without the required per-use permission must not send a query.
    await submit('#bili-form', {'#bili-query': 'BV1xx411c7mD'});
    assert.equal(authQuery(), 0);
    await click('[data-studio-dialog=studio-public]', true);
    await expect(visible('#studio-public'));
    await key('Escape');
    await expect("!document.querySelector('#studio-public').open && document.activeElement.dataset.studioDialog==='studio-public'");
    await click('[data-studio-dialog=studio-term]', true);
    await expect(visible('#studio-term'));
    await submit('#term-form', {'#term-word': '合成词', '#term-meaning': '只用于 UI 验收', '#term-source': '本机夹具'});
    await expect(content('#studio-term-status', '已保存'));
    await click('#studio-term [data-studio-close]');
    await submit('#word-form', {'#word-query': '合成词'});
    await expect(content('#word-results', '只用于 UI 验收'));
    await click('[data-studio-dialog=studio-pack]');
    await submit('#word-pack-form', {'#word-pack-text': '{"银灯":"验收释义"}'});
    await expect(content('#word-pack-summary', '计划新增 1 条'));
    await click('#word-pack-apply');
    await expect(content('#word-pack-summary', '已新增 1 条'));
    await click('#studio-pack [data-studio-close]');
    await click('[data-studio-dialog=studio-reading]');
    await submit('#reading-form', {'#reading-id': 'BV1xx411c7mD', '#reading-title': '合成阅读笔记', '#reading-text': '示例片段'});
    await expect(content('#studio-reading-status', '已保存'));
    await click('#studio-reading [data-studio-close]');
    await expect(content('#reading-rows', '合成阅读笔记'));
    await click('[data-studio-dialog=studio-reading]');
    // Let the real write commit, then lose only the list refresh. The UI must not invite another write.
    await evaluate(`(() => {
      const request = window.fetch;
      window.fetch = (url, options) => {
        if (url === './specialties' && JSON.parse(options.body).action === 'read') {
          window.fetch = request;
          return Promise.resolve(new Response('{}', {status: 503}));
        }
        return request(url, options);
      };
      return true;
    })()`);
    await submit('#reading-form', {'#reading-id': 'BV1xx411c7mE', '#reading-title': '合成刷新失败笔记', '#reading-text': '第二段'});
    await expect(content('#studio-reading-status', '已保存，但列表未刷新'));
    await click('#studio-reading [data-studio-close]');
    await click('[data-view=today]');
    await click('[data-view=specialties]');
    await expect(content('#reading-rows', '合成刷新失败笔记'));
    assert.equal(requests.filter(({body}) => body.action === 'reading' && body.input.title === '合成刷新失败笔记').length, 1);
    step.push('write acknowledged despite list refresh failure; reopening reads the saved note with no resubmit');
    step.push('dialogs, Escape and focus restoration, term lookup and safe import, Bili consent gate and local save');
    await evaluate("document.querySelector('#studio-tab-search').focus();true");
    await key('ArrowRight');
    await expect(visible('#art-form')+" && document.activeElement.id==='studio-tab-drafts'");
    await submit('#art-form', {'#art-prompt': '雨后窗台的黄灯'});
    await expect(content('#art-rows', '雨后窗台的黄灯'));
    await sizeCheck(1280, 'drafts'); await shot('studio-drafts-1280');
    await evaluate("document.querySelector('#studio-tab-drafts').focus();true");
    await key('End');
    await expect(visible('#novel-preview-form')+" && document.activeElement.id==='studio-tab-novel'");
    await expect(content('#novel-catalog-status', '还没有导入'));
    for (const [width, height] of [[320, 850], [640, 850], [1280, 900]]) {
      await resize(width, height); await sizeCheck(width, 'novel');
    }
    await submit('#novel-preview-form', {'#novel-prompt': 'quiet amber lamp', '#novel-negative': 'blurry'});
    await expect(visible('#novel-approved-draft')+' && '+content('#novel-status', '没有网络请求'));
    const art = JSON.parse(await evaluate(selector('#novel-draft-json')+'.value'));
    assert.equal(art.draft.prompt, 'quiet amber lamp'); assert.match(art.requestHash, /^[a-f0-9]{64}$/u);
    await shot('studio-novel-1280');
    await click('[data-studio-dialog=studio-catalog-import]');
    await submit('#novel-catalog-import', {'#novel-catalog-directory': catalog});
    await expect(content('#novel-catalog-import-status', '尚未写入'));
    await assert.rejects(readFile(join(data, 'qx-novel-library-v1', 'manifest.json')), {code: 'ENOENT'});
    await click('#novel-catalog-apply');
    await expect(content('#novel-catalog-import-status', '已导入'));
    await click('#studio-catalog-import [data-studio-close]');
    await evaluate("(()=>{const q=document.querySelector('#novel-catalog-kind');q.value='styles';q.dispatchEvent(new Event('change'));return true})()");
    await expect(content('#novel-catalog-list', '合成晚霞水彩'));
    await click('#novel-catalog-list button');
    await expect(visible('#novel-catalog-preview'));
    await click('#novel-catalog-use');
    await expect(content('#novel-catalog-selection', '合成晚霞水彩')+' && !('+visible('#novel-approved-draft')+')');
    step.push('keyboard tabs, persisted draft, visible catalog, NovelAI local preview with no run');
    await click('#studio-options');
    await click('#feature-novel');
    await click('#feature-save');
    await expect(content('#feature-status', '已保存'));
    await click('#studio-settings [data-studio-close]');
    await expect(visible('#studio-novel-off')+' && !('+visible('#novel-preview-form')+')');
    await click('#studio-options');
    await click('#feature-novel');
    await click('#feature-save');
    await expect(content('#feature-status', '已保存'));
    await click('#studio-settings [data-studio-close]');
    await expect(visible('#novel-preview-form'));
    await click('[data-view=today]');
    await click('#go-novel');
    await expect(visible('#novel-preview-form')+" && document.activeElement.id==='studio-tab-novel'");
    await expect("!document.querySelector('#studio-settings').open");
    const newSession = await api('/api/session/current', {create: true}, cookie); assert.equal(newSession.status, 200);
    const {id:sessionId} = await newSession.json(); assert.match(sessionId, /^web_[a-f0-9]{32}$/u);
    await cdp('Page.navigate', {url: url+'/#chat'});
    const studioLink = "Array.from(document.querySelectorAll('a')).find(a=>a.textContent.trim()==='千星生活')";
    await expect(studioLink); await evaluate(studioLink+'.click();true');
    const frame = "document.querySelector('iframe.extension-frame')?.contentDocument";
    await expect(frame+"?.querySelector('[data-view=specialties]')?.onclick");
    await evaluate(frame+".querySelector('[data-view=specialties]').click();true");
    await expect(frame+"?.querySelector('#word-form')?.getClientRects().length>0");
    await evaluate(frame+".querySelector('#studio-tab-drafts').click();true");
    await expect(frame+"?.querySelector('#art-rows')?.textContent.includes('还没有创作草稿')");
    await shot('studio-native-1280');
    await verifyConsoleShell({cdp, evaluate, expect, shot});
    const names = [null, '普通会话', '房间$$2', '项目$&'];
    const headings = [];
    for (const name of names) {
      if (name !== null) {
        const renamed = await api('/api/memory/session/rename', {id: sessionId, name}, cookie);
        assert.equal(renamed.status, 200);
        assert.equal((await renamed.json()).name, name);
      }
      await cdp('Page.navigate', {url: url+'/api/session/current'});
      await expect('location.pathname==="/api/session/current"');
      await cdp('Page.navigate', {url: url+'/#chat'});
      await expect('document.querySelector("#chat-form")?.onsubmit');
      headings.push(await evaluate('(()=>{const a=document.querySelector("#content > .page-heading .heading-actions a");return [a.textContent.trim(),a.querySelector("span")?.title,Boolean(a.querySelector("svg"))]})()'));
    }
    assert.deepEqual(headings, names.map(name => {
      const caption = name === null ? '会话设置' : '当前会话：'+name;
      return [caption, caption, true];
    }));
    step.push('literal Unicode and dollar-pair session names including the unnamed default');
    assert.equal(authQuery(), 0);
    assert.equal(requests.filter(x => x.body.action === 'run').length, 0);
    assert.deepEqual(outbound, []);
    step.push('per-chat switch reversible, local catalog import, real desktop-shell entry on fresh scope, zero vendor requests');
  });
  assert.deepEqual(await fingerprintStock(upstream), stock);
  step.push('native shell groups, responsive drawer/focus, preserved pin/deep links, stock bytes unchanged');
  console.log(JSON.stringify({ok: true, actualWindowsEdge: process.platform === 'win32', actualNativeHost: true, viewports: [320, 640, 1280], vendorRequests: 0, steps: step}));
} finally {
  if (child.exitCode === null)child.stdin.end('stop\n');
  await exit;
  const verified = await realpath(stage);
  if (dirname(verified) === temp && /^qx-studio-edge-[A-Za-z0-9]+$/u.test(basename(verified)))
    await rm(verified, {recursive: true, force: true, maxRetries: 8, retryDelay: 180});
}
