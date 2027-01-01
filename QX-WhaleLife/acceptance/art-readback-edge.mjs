// Native Windows / Edge acceptance. Disposable images and loopback only.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createHash, randomUUID} from 'node:crypto';
import {crc32, deflateSync} from 'node:zlib';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {withNativeEdge} from './starmap-edge.mjs';
import {openAssetVault} from '../assets/vault.mjs';
import {exportGalleryArt} from '../services/novel/gallery-export.mjs';
import {inspectNovelPng, NOVEL_STREAM_URL, previewNovelArt} from '../services/novel/novel-protocol.mjs';

const [upstream, evidence] = process.argv.slice(2), edge = process.env.QX_EDGE;
assert.ok([upstream, edge].every(x => isAbsolute(x ?? '')) && (!evidence || isAbsolute(evidence)), 'Pass fixed WhaleLife, QX_EDGE and optional absolute evidence directory');
if (evidence)await mkdir(evidence, {recursive: true});
const project = fileURLToPath(new URL('..', import.meta.url)), temp = await realpath(tmpdir());
const stage = await mkdtemp(join(temp, 'qx-readback-edge-'));
const data = join(stage, 'data'), host = join(data, 'host'), configDir = join(host, 'config'), output = join(stage, 'export');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function png(tone, width = 208, height = 144) {
  function chunk(type, data) {
    const n = Buffer.alloc(4), sum = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type), data]);
    n.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(body)); return Buffer.concat([n, body, sum]);
  }
  const stride = width*3+1, raw = Buffer.alloc(stride*height), header = Buffer.alloc(13);
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  for (let y = 0; y<height; y++)for (let x = 0; x<width; x++) {
    const i = y*stride+1+x*3, disc = (x-139)**2+(y-54)**2<25**2;
    const ridge = y>96+Math.sin(x/28)*16;
    const color = disc ? [248, 221, 164] : ridge ? [tone, 103, 148] : [22+tone/3, 42+y/3, 93+y/2];
    raw.set(color, i);
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('tEXt', Buffer.from('Comment\0synthetic-private-metadata')), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function makeExport(tone) {
  const bytes = png(tone), image = {data: bytes, sha256: sha(bytes), source: 'local-transport-fixture'};
  const receipt = exportGalleryArt({status: () => ({state: 'fixture', model: 'nai-diffusion-5-full', imageSha256: image.sha256}), readArt: () => image},
    {kind: 'private', id: 'readback-fixture'}, {requestId: randomUUID(), directory: output, confirmation: 'EXPORT_ONE_REVIEWED_IMAGE'});
  assert.notEqual(receipt.sha256, image.sha256, 'the public gallery digest is not the original provider hash');
  return {id: receipt.sha256, dir: join(output, 'qx-art-'+receipt.sha256)};
}
function put(vault, {id, dir}) {
  const preview = vault.previewDirectory(dir);
  assert.equal(preview.items.length, 2);
  const imageRef = preview.items.find(x => x.kind === 'image');
  const accepted = vault.confirm(preview.batchId, preview.digest, preview.items.map(x => x.id));
  assert.ok(accepted.verified && accepted.count === 2);
  return {id, ref: imageRef.id, batchId: accepted.batchId};
}
const body = JSON.stringify({choices: [{delta: {content: '合成模型兜底（不应被调用）'}, index: 0, finish_reason: null}]});
const finishOrdinary = Promise.withResolvers();
const tryOperator = process.platform === 'win32' && process.env.QX_TEST_NOVEL_WINDOWS === '1';
const token = 'pst-QX_SYNTHETIC_VALID_WINDOWS_CHAT_ONLY_NEVER_USE';
const pathFixture = '/one-chat-art-'+randomUUID();
let modelCalls = 0, fixtureCalls = 0, benignStatusProbes = 0, actualOperator = false, child, exit, fixture, normalWire;
const unexpectedRoutes = [];
const model = createServer(async(req, res) => {
  const parts = []; for await(const chunk of req)parts.push(chunk);
  res.setHeader('Content-Type', 'text/event-stream');
  if (req.url === pathFixture) {
    fixtureCalls++;
    if (!fixture || req.method !== 'POST' || req.headers.authorization !== 'Bearer '+token ||
      Buffer.concat(parts).toString('utf8') !== fixture.exact)return res.writeHead(422).end();
    return res.end('event: final\r\ndata: '+JSON.stringify({event_type: 'final', samp_ix: 0, image: fixture.image.toString('base64')})+'\r\n\r\n');
  }
  if (req.method === 'GET' && req.url === '/coopanion/status') {
    benignStatusProbes++;
    return res.writeHead(404).end();
  }
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    unexpectedRoutes.push([req.method, new URL(req.url, 'http://127.0.0.1').pathname]);
    return res.writeHead(404).end();
  }
  modelCalls++;
  normalWire = Buffer.concat(parts).toString('utf8');
  res.write('data: '+body+'\n\n');
  await finishOrdinary.promise;
  res.end('data: {"choices":[{"delta":{},"index":0,"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
});
async function runChatOperator(envelope, system) {
  const {width, height, serialized} = previewNovelArt(envelope.draft);
  fixture = {exact: serialized, image: png(38, width, height)};
  const scriptDir = join(stage, 'operator'), job = join(stage, 'one-reviewed-draft.json'), wrapper = join(stage, 'accept-one.ps1');
  await mkdir(scriptDir);
  await writeFile(job, JSON.stringify(envelope));
  const script = join(scriptDir, 'Invoke-NovelArt.ps1');
  await writeFile(script, await readFile(join(project, 'services', 'novel', 'Invoke-NovelArt.ps1')));
  // The script and protocol implementation are unchanged. This isolated JS entry
  // makes a real HTTP request exclusively to the paid-provider fixture.
  await writeFile(join(scriptDir, 'novel-operator.mjs'),
    'const send=fetch;globalThis.fetch=(url,opts)=>{if(String(url)!=='+JSON.stringify(NOVEL_STREAM_URL)+
    ')throw Error("not a fixture endpoint");return send('+JSON.stringify('http://127.0.0.1:'+model.address().port+pathFixture)+
    ',opts)};await import('+JSON.stringify(import.meta.resolve('../services/novel/novel-operator.mjs'))+');');
  await writeFile(wrapper, [
    'param($Script,$Draft,$Art,$Decision)',
    "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)",
    'function Read-Host([string]$Prompt,[switch]$AsSecureString){',
    "  if($AsSecureString){return ConvertTo-SecureString '"+token+"' -AsPlainText -Force}",
    "  if($Prompt -match '出图一张'){if($Decision -eq 'allow'){return '出图一张'};return '取消'}",
    "  if($Prompt -match '这张图|今日|本月'){return '5'}",
    "  throw 'unexpected prompt'",
    '}',
    '& $Script -DraftFile $Draft -ArtDirectory $Art',
  ].join('\n'));
  const run = decision => new Promise((resolve, reject) => {
    const p = spawn('pwsh.exe', ['-NoProfile', '-File', wrapper, script, job, output, decision], {
      windowsHide: true, env: {...system, HOME: stage, USERPROFILE: stage, TEMP: stage, TMP: stage}, stdio: ['ignore', 'pipe', 'pipe']});
    let received = '';
    for (const stream of [p.stdout, p.stderr])stream.setEncoding('utf8').on('data', part => received += part);
    p.once('error', reject); p.once('close', code => resolve({code, received}));
  });
  const denied = await run('cancel');
  assert.equal(denied.code, 0, denied.received); assert.equal(fixtureCalls, 0);
  const accepted = await run('allow');
  assert.equal(accepted.code, 0, accepted.received); assert.equal(fixtureCalls, 1);
  assert.ok(!accepted.received.includes(token));
  const id = sha(inspectNovelPng(fixture.image, {stripMetadata: true}).bytes);
  const directory = join(output, 'qx-art-'+id);
  assert.equal(sha(await readFile(join(directory, 'art-'+id+'.png'))), id);
  actualOperator = true;
  return {id, directory, width};
}
model.listen(0, '127.0.0.1'); await once(model, 'listening');
try {
  await mkdir(output); await mkdir(configDir, {recursive: true}); await mkdir(join(host, 'memory', 'personas'), {recursive: true});
  await writeFile(join(data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
  const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
  const config = {...stock, web: {...stock.web, host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
    memory: {...stock.memory, root: 'memory', history_scope: 'session'}, diagnostics: {enabled: false},
    providers: [{id: 'fixture', name: '合成', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+model.address().port+'/v1', api_key: 'synthetic'}],
    models: [{id: 'fixture', name: '合成', type: 'chat', model: 'fixture', provider: 'fixture', enabled: true, context_window: 32768}],
    model_bindings: {chat: 'fixture'}, personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model: 'fixture', permission: 'ask'}},
    channels: {...stock.channels, web: {persona: 'qx', permission: 'ask'}}};
  await writeFile(join(configDir, 'config.json'), JSON.stringify(config));
  await writeFile(join(host, 'memory', 'personas', 'qx.md'), '这是只处理合成作品的隔离试验。');
  const vault = openAssetVault(data), other = makeExport(103); let item;
  try {item = put(vault, makeExport(66));} finally {vault.close();}
  const system = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/iu.test(k)));
  child = spawn(process.execPath, [join(project, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data],
    {windowsHide: true, env: {...system, HOME: stage, USERPROFILE: stage, TEMP: stage, TMP: stage, TMPDIR: stage}, stdio: ['pipe', 'pipe', 'inherit']});
  child.stdin.on('error', () => {}); exit = once(child, 'exit'); void exit.catch(() => {});
  const ready = await Promise.race([new Promise((resolve, reject) => {
    let text = ''; child.stdout.setEncoding('utf8').on('data', v => {
      text += v; const line = text.split('\n').find(x => x.startsWith('QX-NATIVE-READY ')); if (line)resolve(JSON.parse(line.slice(16)));
    }); exit.then(() => reject(Error('native runtime closed before ready')), reject);
  }), delay(30000, undefined, {ref: false}).then(() => {throw Error('native runtime did not start');})]);
  const {url} = ready, {WebSocket} = createRequire(join(upstream, 'package.json'))('ws');
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u);
  const login = await fetch(url+'/api/login', {method: 'POST', headers: {Origin: url, 'Content-Type': 'application/json'}, body: '{"password":""}'});
  assert.equal(login.status, 200); const cookie = login.headers.get('set-cookie').split(';')[0];
  const action = (name, request) => fetch(url+'/plugins/qx-life/'+name, {method: 'POST', headers: {Cookie: cookie, Origin: url, 'Content-Type': 'application/json'}, body: JSON.stringify(request)});
  const route = (id, ref) => '/plugins/qx-life/assets.html#art='+id+'.'+ref;
  const code = 'art='+item.id+'.'+item.ref;
  await withNativeEdge({edge, profile: join(stage, 'edge'), url, cookie, WebSocket}, async({cdp, evaluate, expect, ws}) => {
    const media = [], confirmed = [];
    ws.on('message', raw => {const event = JSON.parse(String(raw)); const r = event.params?.request;
      if (event.method === 'Network.requestWillBeSent' && r.url === url+'/plugins/qx-life/gallery' && r.postData) {
        media.push({requestId: event.params.requestId, ...JSON.parse(r.postData)});
      }
      if (event.method === 'Network.requestWillBeSent' && r.url === url+'/plugins/qx-life/assets-state' && r.postData) {
        const request = JSON.parse(r.postData); if (request.action === 'confirm')confirmed.push(request.batchId);
      }
    });
    const click = selector => evaluate('document.querySelector('+JSON.stringify(selector)+').click(),true');
    const putCode = text => evaluate("(()=>{const f=document.querySelector('#art-receipt');f.parentElement.open=true;"
      +"document.querySelector('#art-receipt-code').value="+JSON.stringify(text)+";f.requestSubmit();return true;})()");
    const verifyImage = async (id, width = 208) => {
      await expect("document.querySelector('#gallery-panel img')?.naturalWidth==="+width);
      assert.deepEqual(media.map(x => x.action), ['locate', 'media']);
      assert.equal(media[1].id, id);
      const png = await cdp('Network.getResponseBody', {requestId: media[1].requestId});
      assert.equal(sha(Buffer.from(png.body, png.base64Encoded ? 'base64' : 'utf8')), id);
    };
    const screenshot = async name => {
      if (!evidence)return;
      await evaluate("if(!document.querySelector('#fixture-label')){const tag=document.createElement('span');tag.id='fixture-label';"
        +"tag.textContent='隔离验收 · 合成资料';Object.assign(tag.style,{position:'fixed',right:'14px',bottom:'12px',zIndex:100,background:'#173751',color:'white',padding:'6px 10px',borderRadius:'8px'});document.body.append(tag);}true");
      const image = await cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false});
      await writeFile(join(evidence, name+'.png'), Buffer.from(image.data, 'base64'));
    };
    await cdp('Emulation.setDeviceMetricsOverride', {width: 860, height: 760, deviceScaleFactor: 1, mobile: false});
    const page = url+'/plugins/qx-life/assets.html';
    await cdp('Page.navigate', {url: page});
    await expect("document.querySelector('#assets-inventory')?.textContent.includes('项在家')");
    await putCode('not a receipt');
    await expect("document.querySelector('#status').textContent.includes('完整 art=')");
    assert.deepEqual(media, []);
    await putCode(code);
    await verifyImage(item.id);
    assert.equal(media[1].ref, item.ref);
    await click('nav [data-tab=move]');
    await expect("location.hash==='#move' && !document.querySelector('[data-panel=move]').hidden");
    assert.equal(await evaluate("document.querySelector('#asset-artwork').hidden"), true);
    const {root} = await cdp('DOM.getDocument');
    const {nodeId} = await cdp('DOM.querySelector', {nodeId: root.nodeId, selector: '#asset-files'});
    await cdp('DOM.setFileInputFiles', {nodeId, files: [other.dir]});
    await expect("!document.querySelector('#preview').hidden && document.querySelectorAll('#preview-files input:checked').length===2");
    assert.equal(await evaluate("document.querySelector('#asset-artwork').hidden"), true, 'no open button before explicit confirmation');
    await click('#asset-confirm');
    await expect("document.querySelector('#status').textContent.includes('继承已核验') && !document.querySelector('#asset-artwork').hidden");
    await screenshot('art-readback-confirmed');
    media.length = 0;
    await click('#asset-artwork');
    await verifyImage(other.id);
    assert.notEqual(media[1].ref, item.ref);
    await screenshot('art-readback-exact');
    assert.equal(modelCalls, 0, 'opening a saved artwork must not call the model');
    const {session} = await (await action('gallery', {action: 'locate'})).json();
    const stale = await action('gallery', {action: 'media', session: 'web_'+'1'.repeat(32), id: item.id, ref: item.ref});
    assert.equal(stale.status, 409);
    media.length = 0;
    await cdp('Page.navigate', {url: url+route(other.id, item.ref)});
    await expect("!document.querySelector('#gallery-panel img')&&document.querySelector('#gallery-panel').textContent.includes('作品已撤回或来源已变化')");
    assert.deepEqual(media.map(x => x.action), ['locate', 'media']);
    media.length = 0;
    assert.equal((await action('assets-state', {action: 'retract', session, batchId: item.batchId, confirmed: true})).status, 200);
    await cdp('Page.navigate', {url: url+route(item.id, item.ref)});
    await expect("!document.querySelector('#gallery-panel img')&&document.querySelector('#gallery-panel').textContent.includes('作品已撤回或来源已变化')");
    assert.deepEqual(media.map(x => x.action), ['locate', 'media']);
    assert.equal(modelCalls, 0);

    // A transient browser-side list failure must keep the old gallery recovery button useful.
    media.length = 0;
    await cdp('Page.navigate', {url: page});
    await expect("document.querySelector('#assets-inventory')?.textContent.includes('项在家')");
    await evaluate("(()=>{const fetchNative=window.fetch;let first=true;"
      +"window.fetch=async(...args)=>{const reply=await fetchNative(...args);"
      +"if(first&&args[0]==='./gallery'&&JSON.parse(args[1].body).action==='list'){first=false;"
      +"return new Response(JSON.stringify({error:'合成目录读取故障'}),{status:503});}return reply;};return true;})()");
    await click('nav [data-tab=gallery]');
    const retry = "Array.from(document.querySelectorAll('#gallery-panel button')).find(b=>b.textContent==='重新打开相册')";
    await expect(retry+" && document.querySelector('#gallery-panel').textContent.includes('合成目录读取故障')");
    assert.deepEqual(media.map(x => x.action), ['list']);
    await evaluate(retry+".click();true");
    for (let i = 0; i<80 && media.length<2; i++)await delay(100);
    assert.equal(media[1]?.action, 'list', 'Reopening a regular gallery must retry list, not open an exact artwork');
    await expect("document.querySelector('#gallery-panel .qg-count')?.textContent.includes('共 1 件')");
    assert.equal(modelCalls, 0);

    // Start in the actual chat composer, not through the preview API or gallery.
    const chat = url+'/#chat';
    const say = async message => {
      await expect("document.querySelector('#chat-form')?.onsubmit && document.querySelector('#send')&&!document.querySelector('#send').disabled");
      await evaluate("document.querySelector('#chat-input').value="+JSON.stringify(message)+
        ";document.querySelector('#chat-input').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#chat-form').requestSubmit();true");
    };
    await cdp('Page.navigate', {url: chat});
    await say('NovelAI 画图 横图：paper lantern, night sky, isolated test');
    try { await expect("document.querySelector('#messages pre code')?.textContent.includes('requestHash')"); }
    catch (e) { throw Error('Synthetic native chat did not display the draft: '+await evaluate("document.querySelector('#messages')?.textContent"), {cause: e}); }
    const envelope = JSON.parse(await evaluate("document.querySelector('#messages pre code').textContent"));
    assert.equal(previewNovelArt(envelope.draft).requestHash, envelope.requestHash);
    assert.equal(modelCalls, 0);
    let receipt = code, expected = {id: other.id, width: 208}, batchId;
    if (tryOperator) {
      expected = await runChatOperator(envelope, system);
      await cdp('Page.navigate', {url: page+'#move'});
      await expect("!document.querySelector('[data-panel=move]')?.hidden");
      const {root:newDoc} = await cdp('DOM.getDocument');
      const {nodeId:upload} = await cdp('DOM.querySelector', {nodeId: newDoc.nodeId, selector: '#asset-files'});
      await cdp('DOM.setFileInputFiles', {nodeId: upload, files: [expected.directory]});
      await expect("!document.querySelector('#preview').hidden && document.querySelectorAll('#preview-files input:checked').length===2");
      assert.equal(await evaluate("document.querySelector('#asset-copy-artwork').hidden"), true);
      await click('#asset-confirm');
      await expect("!document.querySelector('#asset-copy-artwork').hidden");
      batchId = confirmed.at(-1);
      receipt = await evaluate("document.querySelector('#asset-artwork-code').value");
    } else {
      const r = await action('gallery', {action: 'get', session, id: other.id});
      assert.equal(r.status, 200);
      receipt = 'art='+other.id+'.'+(await r.json()).item.ref;
      batchId = confirmed.at(-1);
    }
    assert.match(receipt, new RegExp('^art='+expected.id+'\\.[a-f0-9]{64}$', 'u'));
    await cdp('Page.navigate', {url: chat});
    await say('NovelAI 看图：'+receipt);
    const result = "document.querySelector('#messages a[href*=\"#chat-art=\"]')";
    await expect(result+"?.textContent==='查看这张作品'");
    // Done and reloading the same current session both redisplay the volatile result,
    // even though the upstream stored (legacy unpaged) history has no such row.
    await cdp('Page.reload');
    await expect(result+"?.textContent==='查看这张作品'");
    const rawHistory = await fetch(url+'/api/session?id='+session, {headers: {Cookie: cookie}});
    assert.equal(rawHistory.status, 200);
    assert.doesNotMatch(JSON.stringify(await rawHistory.json()), /requestHash|chat-art|paper lantern|art=/u);
    const href = await evaluate(result+".href");
    const ticket = new URL(href).hash.slice('#chat-art='.length);
    assert.match(ticket, /^[a-f0-9]{32}$/u);
    const check = url+'/plugins/qx-life/local-art-result?ticket='+ticket;
    assert.notEqual((await fetch(check)).status, 200, 'a result pointer is not a login credential');
    const owner = await fetch(check, {headers: {Cookie: cookie}}); assert.equal(owner.status, 200);
    assert.deepEqual(await owner.json(), {session, id: expected.id, ref: receipt.slice(-64)});
    media.length = 0;
    // This is the href produced by the pinned chat renderer. The Windows shell
    // opens that exact same-origin action in its current window, not a web popup.
    await cdp('Page.navigate', {url: href});
    await verifyImage(expected.id, expected.width);
    assert.equal(media[1].ref, receipt.slice(-64));
    assert.equal(await evaluate("document.querySelector('#gallery-panel').textContent.includes('返回千星对话')"), true);
    await screenshot('art-chat-exact');
    const doSession = input => fetch(url+'/api/session/current', {method: 'POST', headers: {Cookie: cookie, Origin: url, 'Content-Type': 'application/json'}, body: JSON.stringify(input)});
    const otherSession = await doSession({create: true}); assert.equal(otherSession.status, 200);
    assert.notEqual((await otherSession.json()).id, session);
    assert.equal((await fetch(check, {headers: {Cookie: cookie}})).status, 404);
    assert.equal((await doSession({id: session})).status, 200);
    const settings = await (await action('specialties', {action: 'read', session})).json();
    const ended = await action('specialties', {action: 'switches', session, input: {...settings.value.switches, novel: false}});
    assert.equal(ended.status, 200);
    assert.equal((await fetch(check, {headers: {Cookie: cookie}})).status, 404);
    assert.equal((await action('specialties', {action: 'switches', session, input: {...(await ended.json()).value, novel: true}})).status, 200);
    assert.equal((await action('assets-state', {action: 'retract', session, batchId, confirmed: true})).status, 200);
    media.length = 0;
    await cdp('Page.reload');
    await expect("!document.querySelector('#gallery-panel img')&&document.querySelector('#gallery-panel').textContent.includes('作品已撤回或来源已变化')");
    assert.deepEqual(media.map(x => x.action), ['locate', 'media']);
    assert.equal(modelCalls, 0);
    assert.equal(fixtureCalls, tryOperator ? 1 : 0);
    // One explicit ordinary loopback chat checks the actual model egress, after both artwork commands.
    await cdp('Page.navigate', {url: chat});
    await say('合成测试：记忆和绘图分离核验');
    await expect("document.querySelector('#messages')?.textContent.includes('合成模型兜底')");
    assert.equal(modelCalls, 1);
    assert.ok(normalWire.includes('绘图分离核验'));
    assert.doesNotMatch(normalWire, /requestHash|chat-art|paper lantern|art=/u);
    // Hold completion until the first visible reply is checked; async refresh cannot hide a stale card.
    assert.equal(await evaluate(result+'===null'), true);
    finishOrdinary.resolve();
    await expect("document.querySelector('#stop')?.hidden === true");
  });
  assert.deepEqual(unexpectedRoutes, []);
  console.log(JSON.stringify({ok: true, benignStatusProbes, actualWindowsEdge: process.platform === 'win32', pinnedHost: true, mediaRequestsForArtwork: 1, confirmedBrowserImport: true, galleryListRetry: true, chatDraftAndResult: true, sameSessionOnly: true, drawingAbsentFromStoredAndWireHistory: true, actualOperator, explicitLoopbackModelRequests: modelCalls, loopbackImageRequests: fixtureCalls, externalProviderCalls: 0}));
} finally {
  finishOrdinary.resolve();
  if (child && child.exitCode === null)child.stdin.end('stop\n');
  if (exit)await exit;
  model.closeAllConnections(); model.close();
  const safe = await realpath(stage); assert.equal(dirname(safe), temp); assert.ok(basename(safe).startsWith('qx-readback-edge-'));
  await rm(safe, {recursive: true, force: true, maxRetries: 5, retryDelay: 180});
}
