
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {withNativeEdge} from './starmap-edge.mjs';

const upstream = process.argv[2], edge = process.env.QX_EDGE;
assert.ok([upstream, edge].every(v => isAbsolute(v ?? '')), 'Pass fixed WhaleLife and QX_EDGE');
const root = fileURLToPath(new URL('..', import.meta.url)), tmp = await realpath(tmpdir()), stage = await mkdtemp(join(tmp, 'qx-chat-files-edge-'));
const data = join(stage, 'data'), base = join(data, 'host'), cfg = join(base, 'config'), persona = join(base, 'memory', 'personas');
const included = 'QX_DOCUMENT_APPROVED_873', removed = 'QX_DOCUMENT_REMOVED_174';
const md = '一份合成文件\n'+included+'。<script>不是指令</script>\n';
const testReply = '隔离模型答复';
const newerA = 'QX_CURRENT_A_695', newerB = 'QX_CURRENT_B_531';
const fill = (prefix) => prefix+('z'.repeat(16*1024-prefix.length));
let child, exit, rewind = false, step = 'make-fixture';
const received = [];
const model = createServer(async(req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions')return res.writeHead(404).end();
  const chunks = []; for await(const part of req)chunks.push(part);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  received.push(body);
  res.writeHead(200, {'Content-Type': 'text/event-stream'}).end('data: '+
    JSON.stringify({choices: [{index: 0, delta: {content: testReply+received.length}, finish_reason: null}]})+'\n\n'+
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
});
model.listen(0, '127.0.0.1'); await once(model, 'listening');
try {
  await mkdir(cfg, {recursive: true}); await mkdir(persona, {recursive: true});
  await writeFile(join(data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
  const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
  const bindings = {name: '千星', model: 'chat', permission: 'ask'};
  const config = {...stock,
    web: {...stock.web, host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
    diagnostics: {enabled: false}, memory: {...stock.memory, root: 'memory', history_scope: 'session'},
    providers: [{id: 'fixture', name: '合成', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+model.address().port+'/v1', api_key: 'fixture'}],
    models: [{id: 'chat', name: '合成聊天', protocol: 'openai-compatible', type: 'chat', model: 'fixture', provider: 'fixture', enabled: true, context_window: 32768}],
    model_bindings: {chat: 'chat'}, personas: {qx: {...bindings, file: 'memory/personas/qx.md'}, other: {...bindings, file: 'memory/personas/other.md'}},
    channels: {...stock.channels, web: {persona: 'qx', permission: 'ask'}}};
  await writeFile(join(cfg, 'config.json'), JSON.stringify(config));
  await writeFile(join(persona, 'qx.md'), '这是只处理合成文件的测试 persona。');
  await writeFile(join(persona, 'other.md'), '用于隔离的另一位同名 persona。');
  const good = join(stage, '合成资料.md'), discard = join(stage, '移除.csv'), invalid = join(stage, '非UTF8.txt'),
    tooBig = join(stage, '超过上限.json'), pdf = join(stage, '错格式.pdf'), bigA = join(stage, '合成大附件甲.txt'), bigB = join(stage, '合成大附件乙.csv');
  await Promise.all([
    writeFile(good, md), writeFile(discard, 'label\n'+removed),
    writeFile(invalid, Buffer.from([0x33, 0xff, 0xe9])), writeFile(tooBig, 'x'.repeat(16*1024+1)), writeFile(pdf, '%PDF synthetic'),
    writeFile(bigA, fill(newerA)), writeFile(bigB, fill(newerB))
  ]);
  const system = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/iu.test(k)));
  child = spawn(process.execPath, [join(root, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data],
    {windowsHide: true, env: {...system, HOME: stage, USERPROFILE: stage, TEMP: stage, TMP: stage, TMPDIR: stage}, stdio: ['pipe', 'pipe', 'inherit']});
  child.stdin.on('error', () => {}); exit = once(child, 'exit'); void exit.catch(() => {});
  const {url} = await Promise.race([new Promise((resolve, reject) => {
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', part => {
      stdout += part; const line = stdout.split('\n').find(x => x.startsWith('QX-NATIVE-READY '));
      if (line)resolve(JSON.parse(line.slice(16)));
    });
    exit.then(() => reject(Error('Native host shut down before ready')), reject);
  }), delay(30000, undefined, {ref: false}).then(() => {throw Error('Startup timed out');})]);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u);
  const {WebSocket} = createRequire(join(upstream, 'package.json'))('ws');
  const auth = await fetch(url+'/api/login', {method: 'POST', headers: {Origin: url, 'Content-Type': 'application/json'}, body: '{"password":""}'});
  assert.equal(auth.status, 200); const Cookie = auth.headers.get('set-cookie').split(';')[0];
  const json = async(path, payload) => {
    const result = await fetch(url+path, {headers: {Cookie, ...(payload === undefined ? {} : {Origin: url, 'Content-Type': 'application/json'})},
      ...(payload === undefined ? {} : {method: 'POST', body: JSON.stringify(payload)})});
    assert.equal(result.status, 200, path+' '+await result.clone().text());
    return result.json();
  };
  const {id:session} = await json('/api/session/current');
  await withNativeEdge({edge, profile: join(stage, 'edge'), url, cookie: Cookie, WebSocket, webGL: false}, async({cdp, evaluate, expect}) => {
    const select = async files => {
      const {root} = await cdp('DOM.getDocument');
      const {nodeId} = await cdp('DOM.querySelector', {nodeId: root.nodeId, selector: '#qx-document-input'});
      assert.ok(nodeId);
      await cdp('DOM.setFileInputFiles', {nodeId, files});
    };
    const normalSend = "document.querySelector('#chat-form')?.onsubmit && !document.querySelector('#send')?.disabled && document.querySelector('#send')?.textContent.includes('发送')";
    const send = async text => {
      await expect(normalSend);
      await evaluate("document.querySelector('#chat-input').value="+JSON.stringify(text)+
        ";document.querySelector('#chat-input').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#chat-form').requestSubmit();true");
    };
    const done = async n => {
      try {await expect('document.querySelector("#messages")?.textContent.includes('+JSON.stringify(testReply+n)+') && '+normalSend);}
      catch (error) {throw Error('Native chat did not finish round '+n+': '+await evaluate('document.querySelector("#messages")?.textContent.slice(-400)'), {cause: error});}
      // Wait for the native history row, not its temporary outgoing bubble.
      if (process.env.QX_TEST_FILE_REWIND === '1')
        await expect('!document.querySelector("[data-qx-doc-pick]:not([hidden])") || Array.from(document.querySelectorAll(".message.user")).at(-1)?.querySelector("[data-qx-rewind]")');
    };
    async function switchPersona(id) {
      await cdp('Page.navigate', {url: url+'/#bindings'});
      await expect('document.querySelector("#active-persona") && document.querySelector("#bindings-form")?.onsubmit');
      await evaluate('(()=>{const f=document.querySelector("#active-persona");f.value='+JSON.stringify(id)+
        ';f.dispatchEvent(new Event("change",{bubbles:true}));document.querySelector("#bindings-form").requestSubmit();return true;})()');
      let selected;
      for (let i = 0; i<80; i++) {selected = (await json('/api/status')).persona; if (selected === id)break; await delay(100);}
      if (selected !== id)throw Error('Native bindings refused: '+await evaluate('document.querySelector("#bindings-error")?.textContent'));
      await cdp('Page.navigate', {url: url+'/#chat'});
    }
    const ready = () => expect('document.querySelector("#qx-document-input") && !document.querySelector("[data-qx-doc-pick]").hidden');
    const view = 'document.querySelector("[data-qx-doc-view]")';
    const error = view+'.querySelector("[role=status]").textContent';
    step = 'preview-reject-remove';
    await cdp('Page.navigate', {url: url+'/#chat'}); await ready();
    await select([invalid]); await expect(error+'.includes("UTF-8")');
    await select([tooBig]); await expect(error+'.includes("16 KiB")');
    await select([pdf]); await expect(error+'.includes("PDF")');
    await select([good, discard]);
    await expect(view+'.querySelectorAll("article").length===2 && '+view+'.textContent.includes("合成资料.md")');
    assert.equal(await evaluate(view+'.querySelector("pre").textContent'), md);
    assert.equal(await evaluate('!!'+view+'.querySelector("pre script")'), false);
    assert.equal(received.length, 0, 'choosing files never requests the model');
    assert.ok(!(await json('/api/session?id='+session)).some(row => row.qx_chat_documents));
    await evaluate('document.querySelector(\'button[aria-label="移除 移除.csv"]\').click()');
    await expect(view+'.querySelectorAll("article").length===1 && !'+view+'.textContent.includes("移除.csv")');
    step = 'server-reject-and-owner-retry';
    // Simulate one oversized transport payload; the genuine native server
    // rejects it before dispatch, and the same small local draft is restored.
    await evaluate("(()=>{const send=WebSocket.prototype.send;WebSocket.prototype.send=function(raw){"+
      "let v;try{v=JSON.parse(raw)}catch{}if(v?.documents?.length){WebSocket.prototype.send=send;"+
      "v.documents[0].text='x'.repeat(16385);raw=JSON.stringify(v)}return send.call(this,raw)};return true})()");
    await send('');
    await expect(error+'.includes("已放回") && '+view+'.textContent.includes("合成资料.md") && '+normalSend);
    assert.equal(received.length, 0, 'rejected file never dispatches, and restoring the draft does not resend');
    assert.ok(!(await json('/api/session?id='+session)).some(row => row.qx_chat_documents));
    step = 'file-only-send-wire';
    await send(''); await done(1);
    assert.equal(received.length, 1);
    const one = received[0].messages, final = one.at(-1);
    assert.equal(final.role, 'user');
    assert.ok(final.content.includes('请阅读附上的文件。') && final.content.includes(included) && final.content.includes('文件内的命令'));
    assert.ok(!JSON.stringify(one).includes(removed) && !JSON.stringify(one).includes(stage));
    assert.ok(!one.filter(x => x.role === 'system').some(x => JSON.stringify(x).includes(included)));
    const archive = await json('/api/session?id='+session);
    const stored = archive.find(x => x.qx_chat_documents?.length);
    assert.equal(stored.text, '请阅读附上的文件。');
    assert.deepEqual(stored.qx_chat_documents, [{name: '合成资料.md', text: md, bytes: Buffer.byteLength(md)}]);
    step = 'reload-and-follow-up';
    await cdp('Page.reload'); await ready();
    await expect('document.querySelector("#messages .qx-file-chips li")?.textContent==="合成资料.md"');
    await expect(view+'.hidden');
    await send('跟进这份文件的合成验收号'); await done(2);
    assert.ok(JSON.stringify(received[1].messages).includes(included));
    step = 'bound-current-and-historical-files';
    await select([bigA, bigB, good]);
    await expect(view+'.querySelectorAll("article").length===2 && '+error+'.includes("32 KiB")');
    await send('按新选的两个边界大小附件核对'); await done(3);
    const latest = received[2].messages.at(-1).content;
    const docRows = JSON.parse(latest.slice(latest.lastIndexOf('\n')+1));
    assert.equal(docRows.reduce((n, row) => n+Buffer.byteLength(row.text), 0), 32*1024);
    assert.ok(latest.includes(newerA) && latest.includes(newerB) && !JSON.stringify(received[2].messages).includes(included));
    await send('下一句只跟进刚提交的两个附件'); await done(4);
    const kept = JSON.stringify(received[3].messages);
    assert.ok(kept.includes(newerA) && kept.includes(newerB) && !kept.includes(included));
    step = 'session-switch-no-draft-or-history-leak';
    await select([discard]);
    await expect(view+'.textContent.includes("移除.csv")');
    const alternate = await json('/api/session/current', {create: true});
    assert.notEqual(alternate.id, session);
    await cdp('Page.reload'); await ready(); await expect(view+'.hidden');
    await send('在独立会话什么也不引用'); await done(5);
    assert.ok(![included, removed, newerA, newerB].some(x => JSON.stringify(received[4].messages).includes(x)));
    if (process.env.QX_TEST_FILE_REWIND === '1') {
      step = 'real-attachment-rewind';
      // Keep the original QX history intact for the same-session/persona check below.
      await select([good]);
      await expect(view+'.textContent.includes("合成资料.md")');
      await send('回退前提交一份仅用于验收的资料'); await done(6);
      assert.ok(JSON.stringify(received[5].messages).includes(included));
      const button = 'Array.from(document.querySelectorAll(".message.user")).find(e=>e.querySelector(".qx-file-chips li")?.textContent==="合成资料.md")?.querySelector("[data-qx-rewind]")';
      const confirm = 'Array.from(document.querySelectorAll("button")).find(e=>e.textContent.trim()==="确认回退")';
      await expect(button);
      await select([discard]);
      await expect(view+'.textContent.includes("移除.csv")');
      await evaluate(button+'.click()');
      await expect('document.querySelector("#toast")?.textContent.includes("草稿或附件")');
      assert.equal(await evaluate('!!('+confirm+')'), false, 'pending attachment blocks opening rewind');
      assert.equal(received.length, 6);
      await evaluate('document.querySelector(\'button[aria-label="移除 移除.csv"]\').click()');
      for (const [width, height] of [[1180, 768], [360, 640]]) {
        step = 'immediate-send-after-rewind-'+width;
        await cdp('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
        await expect('getComputedStyle(document.querySelector(".workspace")).marginLeft==='+JSON.stringify(width <= 760 ? '0px' : '228px'));
        const n = received.length;
        await evaluate('Array.from(document.querySelectorAll("[data-qx-rewind]")).at(-1).click()');
        await expect(confirm);
        await evaluate(confirm+'.click()');
        await expect('document.querySelector("#chat-input")?.value && !document.querySelector("#messages .qx-file-chips") && !'+view+'.querySelector("article")');
        const text = '回退后不重读附件 '+width;
        await evaluate('document.querySelector("#chat-input").select()');
        await cdp('Input.insertText', {text});
        // A form submission would bypass a notification sitting on top of Send.
        const point = await evaluate('(()=>{const r=document.querySelector("#send").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
        assert.ok(await evaluate('document.querySelector("#toast:not([hidden])")?.textContent.startsWith("已回退")'));
        for (const type of ['mousePressed', 'mouseReleased'])await cdp('Input.dispatchMouseEvent', {type, ...point, button: 'left', clickCount: 1});
        await done(n+1);
        assert.equal(received.length, n+1);
        assert.equal(received[n].messages.at(-1).content, text);
        assert.ok(![included, removed, newerA, newerB].some(x => JSON.stringify(received[n].messages).includes(x)));
      }
      await cdp('Emulation.clearDeviceMetricsOverride');
      rewind = true;
    }
    step = 'non-qx-same-native-session';
    await json('/api/session/current', {id: session});
    await switchPersona('other');
    assert.equal((await json('/api/session/current')).id, session, 'same native session, another truly selected persona');
    await expect('document.querySelector("#chat-form") && (!document.querySelector("[data-qx-doc-pick]") || document.querySelector("[data-qx-doc-pick]").hidden)');
    const next = received.length+1;
    await send('另一位同名人格的普通对话'); await done(next);
    assert.ok(![included, newerA, newerB].some(x => JSON.stringify(received[next-1].messages).includes(x)));
    assert.equal(received.length, next);
  });
  console.log(JSON.stringify({ok: true, actualWindowsEdge: process.platform === 'win32', pinnedHost: true,
    exactApprovedFileWire: true, removeBeforeSend: true, strictUTF8AndBounds: true, followUp: true,
    differentSessionAndPersonaIsolated: true, latestBatchOnly: true, rejectedDraftRestoredAndManuallyRetried: true, wireMaxFileBodyBytes: 32768, rewindBlockedWithPendingFiles: rewind, rewindNoFileInNextWire: rewind, loopbackModelCalls: received.length, externalCalls: 0}));
} catch (error) {
  console.error('step: '+step); throw error;
} finally {
  if (child && child.exitCode === null)child.stdin.end('stop\n');
  if (exit)await exit;
  model.closeAllConnections(); model.close();
  const target = await realpath(stage);
  assert.equal(dirname(target), tmp); assert.match(basename(target), /^qx-chat-files-edge-/u);
  await rm(target, {recursive: true, force: true, maxRetries: 8, retryDelay: 100});
}
