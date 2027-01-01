// Real Windows Edge + real pinned WhaleLife host, disposable profile only.
// node acceptance/native-sections-edge.mjs <absolute pinned checkout> [absolute output dir]
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {withNativeEdge} from './starmap-edge.mjs';
import { verifyPersonalFiles } from './personal-files-edge.mjs';
import {DatabaseSync} from 'node:sqlite';
import {openArbiter} from '../continuity/arbiter.mjs';
import {QX_OWNER} from '../continuity/settings.mjs';
import {openCloudMemory} from '../memory/cloud.mjs';


const [upstream, output] = process.argv.slice(2), edge = process.env.QX_EDGE;
assert.ok(isAbsolute(upstream ?? '') && isAbsolute(edge ?? '') && (!output || isAbsolute(output)));
const {WebSocket} = createRequire(join(upstream, 'package.json'))('ws');
const stage = await mkdtemp(join(await realpath(tmpdir()), 'qx-nav-ui-'));
const project = fileURLToPath(new URL('..', import.meta.url));
const data = join(stage, 'data'), host = join(data, 'host');
const fixtureEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/iu.test(k)));
const within = (work, ms) => Promise.race([work, delay(ms, undefined, {ref: false}).then(() => {throw Error('fixture timeout');})]);
let proc, exited;
async function start() {
  proc = spawn(process.execPath, [join(project, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data],
    {windowsHide: true, env: {...fixtureEnv, HOME: stage, USERPROFILE: stage, TEMP: stage, TMP: stage, TMPDIR: stage}, stdio: ['pipe', 'pipe', 'inherit']});
  exited = once(proc, 'exit'); void exited.catch(() => {});
  return within(new Promise((resolve, reject) => {
    let text = '';
    proc.stdout.setEncoding('utf8').on('data', chunk => {
      text += chunk;
      for (const line of text.split('\n'))if (line.startsWith('QX-NATIVE-READY '))resolve(JSON.parse(line.slice(16)));
    });
    exited.then(() => reject(Error('native host closed before ready')), reject);
  }), 18000);
}
async function stop() {
  if (!proc || proc.exitCode !== null)return;
  proc.stdin.end('stop\n');
  try {assert.equal((await within(exited, 12000))[0], 0);}
  finally {if (proc.exitCode === null) {proc.kill(); await within(exited, 2500).catch(() => {});}}
}
const root = join(stage, 'fixture-world');
const lifeFile = join(root, 'life.json'), archiveFile = join(root, 'archive.sqlite');
let stageName = 'boot';
async function loginOn(url) {
  const login = await fetch(url+'/api/login', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{"password":""}'});
  assert.equal(login.status, 200);
  return login.headers.get('set-cookie').split(';', 1)[0];
}
const readSources = (url, cookie) => fetch(url+'/plugins/qx-life/continuity', {method: 'POST', headers: {Cookie: cookie, 'Content-Type': 'application/json'}, body: '{"action":"read"}'}).then(r => r.json());
async function oldHomeChat(url, cookie, session, text) {
  const ws = new WebSocket(url.replace(/^http:/u, 'ws:')+'/ws/chat', {headers: {Cookie: cookie, Origin: url}});
  ws.on('error', () => {});
  try {
    await within(once(ws, 'open'), 5000);
    const result = within(new Promise((resolve, reject) => {
      let answer = '';
      ws.on('message', packet => {
        const row = JSON.parse(packet.toString());
        if (row.type === 'chunk')answer += row.text;
        if (row.type === 'done')resolve(answer);
        if (row.type === 'error')reject(Error('old World quote did not finish locally'));
      });
      ws.once('close', () => reject(Error('old World quote socket closed')));
    }), 5000);
    ws.send(JSON.stringify({text, session, expectedSession: session, persona: 'qx', clientMessageId: 'web_'+randomUUID().replaceAll('-', '')}));
    return await result;
  } finally {ws.terminate();}
}
const capabilityNav = '#extension-nav a[href="#extension:' + encodeURIComponent('/plugins/qx-life/capabilities') + '"]';
const capabilityCurrent = 'document.querySelector(' + JSON.stringify(capabilityNav) + ')?.getAttribute("aria-current") === "page"';

async function clickShellControl({ cdp, evaluate, expect }, selector) {
  const control = 'document.querySelector(' + JSON.stringify(selector) + ')';
  await expect(control);
  await evaluate(control + '.scrollIntoView({ block: "nearest", behavior: "instant" })');
  const point = `(() => {
    const target = ${control};
    const bounds = target.getBoundingClientRect();
    const x = bounds.left + bounds.width / 2, y = bounds.top + bounds.height / 2;
    return target.contains(document.elementFromPoint(x, y)) && { x, y };
  })()`;
  await expect(point);
  const coordinates = await evaluate(point);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp('Input.dispatchMouseEvent', { type, ...coordinates, button: 'left', clickCount: 1 });
  }
}

// A host sidebar can cover a visible checkbox inside the plugin's iframe.
async function clickChatLookup({cdp, evaluate, expect}) {
  const frame = "document.querySelector('iframe.extension-frame')";
  const point = `(()=>{const f=${frame},d=f.contentDocument,e=d.querySelector('#registry-web-lookup');
    const r=e.getBoundingClientRect(),s=f.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
    return d.elementFromPoint(x,y)===e && document.elementFromPoint(s.x+x,s.y+y)===f && {x:s.x+x,y:s.y+y}})()`;
  await evaluate(`${frame}.contentDocument.querySelector('#registry-web-lookup').scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'})`);
  await expect(point);
  const target = await evaluate(point);
  for (const type of ['mousePressed', 'mouseReleased'])await cdp('Input.dispatchMouseEvent', {type, ...target, button: 'left', clickCount: 1});
}
try {
  await start(); await stop();
  const book = openArbiter(data, QX_OWNER);
  const records = ['海边散步', '海边散步', '读过的书。'.repeat(900), '候选条目', '身份资料'].map((text, i) =>
    JSON.stringify({id: 'ui-'+i, text, kind: i === 4 ? 'identity' : 'history', status: i === 3 ? 'candidate' : 'current'}));
  const files = [{name: '合成索引.jsonl', text: records.join('\n')}];
  book.import(files, book.preview(files).digest);
  const cloud = openCloudMemory({dir: join(data, 'qx-cloud-memory'), scope: QX_OWNER, readRecords: () => book.indexable({audit: true})});
  cloud.configure({enabled: false, fullChunks: false});
  cloud.close(); book.close();
  const configDir = join(host, 'config');
  const personas = join(host, 'memory', 'personas');
  await mkdir(configDir, {recursive: true}); await mkdir(personas, {recursive: true});
  const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
  const config = {...stock, web: {...stock.web, host: '127.0.0.1', port: 0, open_browser_on_start: false, lan_enabled: false},
    memory: {...stock.memory, root: 'memory'}, diagnostics: {enabled: false},
    providers: [], models: [], model_bindings: {}, personas: {qx: {name: '千星', file: 'memory/personas/qx.md', permission: 'ask'}},
    channels: {...stock.channels, web: {persona: 'qx', permission: 'ask'}}};
  await writeFile(join(configDir, 'config.json'), JSON.stringify(config));
  await writeFile(join(personas, 'qx.md'), '合成验收，只测试界面结构，不调用模型。');
  await mkdir(root); await writeFile(lifeFile, JSON.stringify({version: 1, homeSessionId: 'old-room'}));
  const archive = new DatabaseSync(archiveFile);
  try {
    archive.exec("CREATE TABLE records(sequence INTEGER PRIMARY KEY,body TEXT NOT NULL); CREATE TABLE sourceAdmissions(sessionId TEXT PRIMARY KEY); CREATE TABLE channelSessions(conversationKey TEXT PRIMARY KEY,sessionId TEXT NOT NULL); INSERT INTO sourceAdmissions VALUES('old-room')");
    for (const [n, role, content, extra] of [[1, 'user', '请看这张旧家的纸鸽。'], [2, 'assistant', '纸鸽留在旧家，没有寄出。'],
      [3, 'user', 'GROUP_CANARY', {channel: 'qq', conversationType: 'group', turnId: 'qq-turn'}],
      [4, 'assistant', 'GROUP_REPLY_CANARY', {turnId: 'qq-turn'}],
      [5, 'user', 'FOREIGN_SESSION_CANARY', {sourceSessionId: 'another-room'}]])
      archive.prepare('INSERT INTO records(body) VALUES(?)').run(JSON.stringify({schemaVersion: 1, recordId: 'old-'+n,
        worldId: 'fixture-world', sourceSeq: n, sourceSessionId: 'old-room', sourceMessageId: 'msg-'+n, role, turnId: 't1',
        occurredAt: '2026-02-21T00:00:00Z', status: 'complete', content, ...extra}));
  } finally {archive.close();}
  const original = await Promise.all([lifeFile, archiveFile].map(p => readFile(p)));
  const {url} = await start(), cookie = await loginOn(url);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u);
  const initial = await readSources(url, cookie), owner = initial.session;
  assert.deepEqual(initial.importedSources, []);
  const approve = (fields = {}, headers = {}) => fetch(url+'/plugins/qx-life/continuity', {
    method: 'POST', redirect: 'manual', headers: {Cookie: cookie, Origin: url, 'Content-Type': 'application/json', ...headers},
    body: JSON.stringify({action: 'importWorldHome', session: owner, directory: root, confirmed: true, ...fields})});
  assert.equal((await approve({confirmed: false})).status, 400);
  assert.equal((await approve({session: 'web_'+'e'.repeat(32)})).status, 409);
  assert.equal((await approve({homeSessionId: 'another-room'})).status, 400);
  assert.notEqual((await approve({}, {Origin: 'https://outside.invalid'})).status, 200);
  const unavailable = await approve({directory: stage});
  assert.equal(unavailable.status, 409); assert.ok(!(await unavailable.text()).includes(stage), 'must not disclose filesystem path');
  assert.deepEqual((await readSources(url, cookie)).importedSources, []);
  let sourceId;
  if (output)await mkdir(output, {recursive: true});
  const fulfilled = [];
  await withNativeEdge({edge, profile: join(stage, 'edge'), url, cookie, WebSocket, webGL: false}, async({cdp, evaluate, expect}) => {
    stageName = 'personal-files';
    await verifyPersonalFiles({ cdp, evaluate, expect, url, data, output });
    fulfilled.push('个人文件创建、编辑、改名、搜索及五档真实点击');
    const frame = "document.querySelector('iframe.extension-frame')?.contentDocument";
    const inner = expression => "(d=>{const q=s=>d?.querySelector(s), visible=s=>Boolean(q(s)&&!q(s).closest('[hidden]')&&q(s).getClientRects().length);return ("+expression+")})("+frame+")";
    const see = expression => expect(frame+" && "+inner(expression));
    const click = selector => evaluate(inner("q("+JSON.stringify(selector)+").click(),true"));
    const pane = (scope, key) => "[data-qx-nav='"+scope+"'] [data-qx-select='"+key+"']";
    const check = (scope, key, selector) => see("visible("+JSON.stringify(selector)+") && "+
      "q("+JSON.stringify(pane(scope, key))+").getAttribute('aria-pressed')==='true' && "+
      "Array.from(d.querySelectorAll("+JSON.stringify("[data-qx-scope='"+scope+"']")+")).filter(el=>!el.closest('[hidden]')).length===1");
    const fits = () => see("d.documentElement.scrollWidth<=d.documentElement.clientWidth+1");
    async function shot(name) {
      if (!output)return;
      await cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false}).then(({data}) => writeFile(join(output, name+'.png'), Buffer.from(data, 'base64')));
    }
    await cdp('Emulation.setDeviceMetricsOverride', {width: 1280, height: 900, deviceScaleFactor: 1, mobile: false});
    await cdp('Page.navigate', {url: url+'/#chat'});
    stageName = 'capability-sidebar';
    await expect('document.querySelector(' + JSON.stringify(capabilityNav) + ')?.textContent.includes("能力与插件")');
    await clickShellControl({ cdp, evaluate, expect }, capabilityNav);
    const onCapabilities = "d.location.hash === '#registry-detail' && visible('#registry-web-lookup') && " +
      "q('[data-view=capabilities]').getAttribute('aria-pressed') === 'true' && !visible('#view-today')";
    await expect(capabilityCurrent);
    await see(onCapabilities + " && !q('#registry-web-lookup').disabled && q('#registry-web-lookup').checked");
    stageName = 'feature-switches';
    await see("visible('#feature-bili') && !q('#feature-save').disabled && !q('#specialty-options').inert");
    const initialBili = await evaluate(inner("q('#feature-bili').checked"));
    await click('#feature-bili');
    await click('#feature-save');
    await see("q('#feature-status').textContent.includes('已保存')");
    await click('[data-capability-entry=search]');
    await see("visible('#view-specialties') && q('#feature-box-bili').hidden === " + initialBili);
    await click('[data-view=capabilities]');
    await see("!q('#specialty-options').inert && q('#feature-bili').checked !== " + initialBili);
    await click('#feature-bili');
    await click('#feature-save');
    await see("q('#feature-status').textContent.includes('已保存')");
    const featureToggleInputs = await evaluate(inner(`Array.from(d.querySelectorAll("input[type=checkbox][id^='feature-']")).filter(el=>!el.id.includes('-box-')).map(el=>[el.id,el.checked])`));
    assert.equal(featureToggleInputs.length, 3);
    for (const [id] of featureToggleInputs)await click('#'+id);
    await click('#feature-save');
    await see("q('#feature-status').textContent.includes('已保存')");
    await click('[data-capability-entry=search]');
    await see(`visible('#view-specialties') && ` + featureToggleInputs.map(([id, on]) => `q('#feature-box-${id.slice(8)}').hidden===${on}`).join(' && '));
    await click('[data-view=capabilities]');
    await see(`!q('#specialty-options').inert && ` + featureToggleInputs.map(([id, on]) => `q('#${id}').checked===${!on}`).join(' && '));
    for (const [id] of featureToggleInputs)await click('#'+id);
    await click('#feature-save');
    await see(`q('#feature-status').textContent.includes('已保存') && ` + featureToggleInputs.map(([id, on]) => `q('#${id}').checked===${on}`).join(' && '));
    await shot('capability-switches');
    stageName = 'chat-web-lookup-disable';
    await clickChatLookup({cdp, evaluate, expect});
    await see("!q('#registry-web-lookup').checked && q('#registry-feedback').textContent.includes('已停用')");
    await shot('chat-web-lookup-off');
    await evaluate('history.back()');
    await expect("location.hash === '#chat' && document.querySelector('#chat-input')");
    await evaluate('history.forward()');
    await expect(capabilityCurrent);
    await see(onCapabilities + " && !q('#registry-web-lookup').disabled && !q('#registry-web-lookup').checked");
    await clickShellControl({ cdp, evaluate, expect }, '[data-qx-destination=life]');
    await see("visible('#go-private') && typeof q('[data-view=memory]')?.onclick==='function'");
    await click('[data-view=capabilities]');
    await see("visible('#registry-web-lookup') && !q('#registry-web-lookup').disabled && !q('#registry-web-lookup').checked");
    for (const width of [1280, 640, 320]) {
      stageName = 'memory-'+width;
      await cdp('Emulation.setDeviceMetricsOverride', {width, height: 900, deviceScaleFactor: 1, mobile: false});
      await expect("innerWidth==="+width);
      await click('[data-view=memory]');
      await see("!q('#private-content').hidden");
      const rows = [['browse', '#private-search'], ['quotes', '#qx-lookup-form'], ['manage', '#private-note-form'], ['workspace', '#workspace-form'],
        ['continuity', '#continuity-config'], ['organize', '#qx-hip-schedule'], ['cache', '#qx-cache-form'], ['archive', '#memory-form']];
      for (const [key, selector] of rows) {
        stageName = key+'-'+width;
        await click(pane('memory', key)); await check('memory', key, selector); await fits();
        assert.equal(await evaluate(inner("q("+JSON.stringify(selector)+").closest('details')===null")), true);
        if (key === 'quotes') {
          await click('#qx-lookup-form button');
          await see("q('#qx-lookup-results').textContent.includes('没有找到')");
          if (!sourceId) {
            await see("visible('#qx-old-home-form') && !visible('#qx-old-home-choose') && !q('#qx-lookup-source option[data-old-home=true]')");
            await evaluate(inner("q('#qx-old-home-directory').value="+JSON.stringify(root)+",true"));
            assert.deepEqual((await readSources(url, cookie)).importedSources, [], 'selecting a directory must not ingest without submit');
            await click('#qx-old-home-import');
            await see("q('#qx-tools-state').textContent.includes('可查 2 条')");
            sourceId = await evaluate(inner("q('#qx-lookup-source').value"));
            assert.match(sourceId, /^world-home-[a-f0-9]{64}$/u);
            await evaluate(inner("q('#qx-old-home-directory').value="+JSON.stringify(root)+",q('#qx-old-home-form').requestSubmit(),true"));
            await see("q('#qx-tools-state').textContent.includes('没有重复写入')");
            assert.equal((await readSources(url, cookie)).importedSources[0].eligible, 2);
          }
          await see("q('#qx-lookup-source option[data-old-home=true]')?.value==="+JSON.stringify(sourceId));
          const changeSource = value => evaluate(inner("q('#qx-lookup-source').value="+JSON.stringify(value)+
            ",q('#qx-lookup-source').dispatchEvent(new Event('change',{bubbles:true})),true"));
          await changeSource(sourceId);
          await see("visible('#qx-lookup-old-home-help')&&!visible('#qx-lookup-sourceid')&&!visible('#qx-lookup-engineering')");
          await evaluate(inner("q('#qx-lookup-query').value='纸鸽',q('#qx-lookup-role').value='assistant',q('#qx-lookup-form').requestSubmit(),true"));
          await see("q('#qx-lookup-results').textContent.includes('纸鸽留在旧家，没有寄出。')"); await fits();
          if (width === 1280) {
            await evaluate(inner("q('#qx-lookup-query').value='GROUP_REPLY_CANARY',q('#qx-lookup-form').requestSubmit(),true"));
            await see("q('#qx-lookup-results').textContent.includes('没有找到')");
            await evaluate(inner("q('#qx-lookup-query').value='纸鸽',q('#qx-lookup-form').requestSubmit(),true"));
            await see("q('#qx-lookup-results').textContent.includes('纸鸽留在旧家，没有寄出。')");
          }
          await shot('memory-quotes-'+width);
          await changeSource('whalelife'); await see("!q('#qx-lookup-results').textContent");
        }
        if (key === 'continuity')await see("q('#continuity-counts').textContent.includes('身份')");
        if (key === 'organize')await see("q('#qx-hip-results').children.length>0 && !q('#qx-hip-assisted').open");
        if (key === 'cache')await see("q('#qx-cache-results dl')?.textContent.includes('输入 Token')");
      }
      stageName = 'settings-'+width;
      await click('[data-view=preferences]');
      for (const [key, selector] of [['daily', '#policy-form'], ['search', '#cloud-form'], ['planner', '#planner-form'], ['runner', '#runner-task']]) {
        await click(pane('preferences', key)); await check('preferences', key, selector); await fits();
        assert.equal(await evaluate(inner("q("+JSON.stringify(selector)+").closest('details')===null")), true);
        if (key === 'search') {
          await see("q('#cloud-progress').textContent.includes('适用 3 条记忆 · 排除 2 条') && q('#cloud-index-issues').textContent.includes('仅含首段 1')");
          await see("visible('#cloud-chunks') && !q('#cloud-chunks').checked && !q('#cloud-enabled').checked");
          await evaluate(inner("q('#cloud-summary').scrollIntoView({block:'center'}),true"));
          await shot('memory-index-'+width);
        }
        if (key === 'daily') {
          await see([
            "visible('#model-budget-form')",
            "q('#budget-diary-tokens').value===''",
            "q('#budget-memory-tokens').placeholder==='默认 8192'",
            "q('#budget-thought-tokens').placeholder==='跟随模型服务'",
          ].join(' && '));
          if (width === 1280) {
            const setDiaryBudget = (value) => evaluate(inner(
              "q('#budget-diary-tokens').value="+JSON.stringify(value)+","+
              "q('#model-budget-form').requestSubmit(),true",
            ));
            const statusSays = (text) => see(
              "q('#model-budget-status').textContent.includes("+JSON.stringify(text)+")",
            );
            await setDiaryBudget('2047');
            await statusSays('需为 2048 至 32768');
            await setDiaryBudget('4096');
            await see("q('#model-budget-status').textContent.includes('已保存') && "+
              "q('#budget-diary-tokens').value==='4096'");
            await setDiaryBudget('');
            await see("q('#model-budget-status').textContent.includes('已保存') && "+
              "q('#budget-diary-tokens').value===''");
          }
        }
        if (key === 'runner') {
          await see("q('#runner-state').textContent==='未开启' && q('#runner-dispatch').disabled && q('#runner-key').textContent==='' && q('#runner-credentials').hidden");
          await shot('settings-runner-'+width);
        }
      }
      await click('[data-view=today]'); await see("visible('#go-cloud')");
      await click('#go-cloud'); await check('preferences', 'search', '#cloud-form');
      await evaluate(inner("q('#cloud-key').value='not-a-real-secret',true"));
      await click(pane('preferences', 'daily'));
      await click(pane('preferences', 'search'));
      assert.equal(await evaluate(inner("q('#cloud-key').value")), '');
      await click('[data-view=today]');
      fulfilled.push(width);
    }
    stageName = 'assets';
    const urlAssets = url+'/plugins/qx-life/assets.html#notebook';
    await cdp('Page.navigate', {url: urlAssets});
    await expect("Boolean(document.querySelector('[data-book-pane=archive]')?.getClientRects().length)");
    await expect("document.querySelector('#book-items')?.children.length>0");
    await evaluate("document.querySelector('[data-book-pane=archive]').focus()");
    await cdp('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r'});
    await cdp('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13});
    await expect("!document.querySelector('#book-archive').hidden && document.querySelector('#book-form').hidden");
    await expect("document.querySelector('#inherit-id').children.length>0");
    assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth+1"));
    await shot('notebook-references-320');
    await evaluate("location.hash='#room';true");
    await expect("!document.querySelector('[data-panel=room]').hidden && (!document.querySelector('#world-present').hidden || !document.querySelector('#world-empty').hidden)");
    await evaluate("if(!document.querySelector('#world-empty').hidden)document.querySelector('[data-world=create]').click();true");
    await expect("Boolean(document.querySelector('#cupboard')?.getClientRects().length) && document.querySelector('#cupboard').tagName==='SECTION'");
  });
  stageName = 'world-home-index-survives-restart-and-retract';
  await stop();
  const restarted = await start(), again = await loginOn(restarted.url);
  const restored = await readSources(restarted.url, again), ask = '旧家：查你含「纸鸽」的原话';
  assert.equal(restored.importedSources[0].sourceId, sourceId);
  assert.match(await oldHomeChat(restarted.url, again, restored.session, ask), /纸鸽留在旧家，没有寄出。/u);
  await withNativeEdge({edge, profile: join(stage, 'edge-restart'), url: restarted.url, cookie: again, WebSocket, webGL: false}, async({cdp, evaluate, expect}) => {
    const frame = "document.querySelector('iframe.extension-frame')?.contentDocument";
    const script = body => "(d=>{const q=s=>d?.querySelector(s);return ("+body+")})("+frame+")";
    await cdp('Emulation.setDeviceMetricsOverride', {width: 640, height: 900, deviceScaleFactor: 1, mobile: false});
    await cdp('Page.navigate', {url: restarted.url+'/#chat'});
    stageName = 'capability-sidebar-mobile';
    await clickShellControl({ cdp, evaluate, expect }, '#menu-toggle');
    await expect("document.body.classList.contains('sidebar-open') && !document.querySelector('#sidebar').inert");
    await clickShellControl({ cdp, evaluate, expect }, capabilityNav);
    await expect(capabilityCurrent + " && document.querySelector('#sidebar').inert");
    await expect(script("d?.location.hash === '#registry-detail' && !q('#view-capabilities').hidden"));
    await expect(script("!q('#registry-chat-tools').hidden && !q('#registry-web-lookup').disabled && !q('#registry-web-lookup').checked"));
    await clickChatLookup({cdp, evaluate, expect});
    await expect(script("q('#registry-web-lookup').checked && q('#registry-feedback').textContent.includes('已启用')"));
    await evaluate(script("q('[data-view=memory]').click(),true"));
    await expect(script("!q('#private-content').hidden"));
    await evaluate(script("q('[data-qx-nav=memory] [data-qx-select=quotes]').click(),true"));
    await expect(script("Boolean(q('#qx-lookup-source option[data-old-home=true]'))"));
    await evaluate(script("q('#qx-lookup-source').value="+JSON.stringify(sourceId)+",q('#qx-lookup-source').dispatchEvent(new Event('change')),q('#qx-lookup-role').value='assistant',q('#qx-lookup-query').value='纸鸽',q('#qx-lookup-form').requestSubmit(),true"));
    await expect(script("q('#qx-lookup-results').textContent.includes('纸鸽留在旧家，没有寄出。')"));
    await evaluate(script("q('#qx-old-home-retract').click(),true"));
    await expect(script("q('#qx-tools-state').textContent.includes('已撤回该档案索引') && !q('#qx-lookup-source option[data-old-home=true]') && !q('#qx-lookup-results').textContent"));
  });
  assert.deepEqual((await readSources(restarted.url, again)).importedSources, []);
  assert.match(await oldHomeChat(restarted.url, again, restored.session, ask), /没在已接入的旧家私人档案中找到/u);
  assert.deepEqual(await Promise.all([lifeFile, archiveFile].map(p => readFile(p))), original);
  console.log(JSON.stringify({ok: true, actual: 'pinned WhaleLife + native browser via CDP', platform: process.platform, widths: fulfilled, memoryTabs: 8, settingsTabs: 4,
    checks: ['capability sidebar at 1280 and 640, back/forward and original tab', 'chat web lookup disable, restart and re-enable', 'selected pane visible', 'others hidden', 'no horizontal overflow', 'quote uses live local search', 'explicit World root import, restart reconnection and retraction', 'no writes to old World', 'lazy continuity/hippocampus/cache', 'runner read and bounded credential disclosure', 'cloud key cleared on leaving', 'keyboard notebook link', 'room inventory'], paidCalls: 0, productionData: false}));
} catch (error) {
  console.error(stageName+': '+error.message);
  throw error;
} finally {
  await stop();
  // Only this UUID-like synthetic directory created in this run, never an external tree.
  for (let i = 0; i<8; i++)try {await rm(stage, {recursive: true, force: true}); break;} catch (e) {if (i === 7)throw e; await delay(300);}
}
