// Usage: node dsh-oem-write-edge.mjs <QX source> <pinned WhaleLife> <DSH Electron> <core.asar> <Edge> <QX git SHA> [progress]
// Fixed QX desktop -> installed DSH edit + read in a disposable workspace -> short QX receipt.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {mkdir, mkdtemp, readFile, realpath, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {createHash, randomBytes} from 'node:crypto';

const [source, upstream, exe, archive, edge, sourceCommit, mode = 'write'] = process.argv.slice(2);
assert(['write', 'progress'].includes(mode));
assert([source, upstream, exe, archive, edge].every(isAbsolute));
assert.match(sourceCommit, /^[a-f0-9]{40}$/u);
assert.equal(process.platform, 'win32');
const {withNativeEdge} = await import(pathToFileURL(join(source, 'acceptance', 'starmap-edge.mjs')).href);
const {WebSocket} = createRequire(join(upstream, 'package.json'))('ws');
const temp = await realpath(tmpdir()), stage = await mkdtemp(join(temp, 'qx-dsh-native-combined-'));
const data = join(stage, 'native-data'), host = join(data, 'host'), configDir = join(host, 'config');
const workspace = join(stage, '样例工程'), note = 'QX_EDIT_NOTE_'+randomBytes(16).toString('hex');
const oldSource = "// "+note+"\nexport const mode = 'draft';\n", newSource = oldSource.replace("'draft'", "'verified'");
const wanted = 'OEM_EDIT_VERIFIED_SHA256_'+createHash('sha256').update(newSource).digest('hex');
const fixtureProfile = join(stage, 'dsh-profile'), directRaw = 'QX_DSH_RAW_'+randomBytes(16).toString('hex');
const system = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC|SystemDrive)$/iu.test(k)));
const isolated = home => ({...system, HOME: home, USERPROFILE: home, TEMP: home, TMP: home, TMPDIR: home, APPDATA: home, LOCALAPPDATA: home});
const work = ms => delay(ms, undefined, {ref: false});
let qx, qxExit, oem, oemExit, modelCalls = 0, statusReadback = false, taskId, section = 'init', oemRuntime, recordProof, offersProjectTool = false;
const privateNote = '主人填的工程简记 QX_LOCAL_ONLY_NOTE';
const credentials = [];
const model = createServer(async(req, res) => {
  try {
    assert.equal(req.url, '/v1/chat/completions');
    let text = ''; for await(const chunk of req)text += chunk;
    const sent = JSON.parse(text), tail = sent.messages.at(-1);
    modelCalls++;
    assert(!text.includes(note) && !text.includes(directRaw) && !text.includes(wanted), 'engineering transcript or receipt reached QX');
    if (mode === 'progress' && modelCalls>2)assert(!text.includes(privateNote), 'local progress never reenters provider history');
    if (mode === 'write' && modelCalls>4)assert(!text.includes('这一笔 DSH 已完成') && !text.includes('合成验收：查 DSH 短回执'));
    assert(!credentials.some(secret => text.includes(secret)), 'runner credentials must not enter the QX model request');
    let delta = {content: '固定测试确认：已准备任务，等本人确认。'}, finish = 'stop';
    if (tail.role === 'user') {
      assert(sent.tools.some(x => x.function.name === 'qx_dsh_handoff'));
      let command;
      if (mode === 'progress') {
        const wording = String(tail.content);
        const tool = sent.tools.find(x => x.function.name === 'qx_dsh_handoff');
        offersProjectTool ||= tool.function.parameters.properties.action.enum.includes('progress');
        if (wording.includes('换个话题')) {
          delta = {content: '普通聊天正常接续。'};
          res.writeHead(200, {'Content-Type': 'text/event-stream'}).end('data: '+
            JSON.stringify({choices: [{index: 0, delta, finish_reason: 'stop'}]})+'\n\ndata: [DONE]\n\n');
          return;
        }
        assert(wording.includes('不要查，只聊聊 DSH 工程进度这个说法'));
        // If an ordinary provider ever got this text, it would put it in the durable final answer.
        command = {action: 'progress'};
      } else if (String(tail.content).includes('合成验收：请拟一项 DSH 委托')) {
        command = {action: 'prepare', title: '修改并检查样例构建模式', summary: '使用原厂 DSH 修改 build.mjs，把 mode 从 draft 改为 verified，重读检查；不联网。'};
      } else if (String(tail.content).includes('合成验收：检查不存在的文件')) {
        command = {action: 'prepare', title: '检查缺失文件并保留人工回执', summary: '仅用 DSH 检查不存在的 absent.txt，不生成、不修改文件。'};
      } else if (String(tail.content).includes('合成验收：查 DSH 短回执'))command = {action: 'status'};
      assert(command);
      delta = {tool_calls: [{index: 0, id: 'qx_proof_'+modelCalls, type: 'function', function: {
        name: 'qx_dsh_handoff', arguments: JSON.stringify(command)}}]}; finish = 'tool_calls';
    } else if (mode === 'progress' && tail.role === 'tool') {
      const result = String(tail.content);
      assert(!result.includes(workspace) && !result.includes(directRaw));
      delta = {content: result.includes(privateNote) ? '模拟模型复述：'+privateNote : '普通对话未读取工程简记。'};
    } else if (tail.role === 'tool' && JSON.parse(tail.content).result?.status === 'succeeded') {
      assert.deepEqual(JSON.parse(tail.content).result, {id: taskId, status: 'succeeded'});
      statusReadback = true;
      delta = {content: '这一笔 DSH 已完成。'};
    }
    res.writeHead(200, {'Content-Type': 'text/event-stream'}).end('data: '+
      JSON.stringify({choices: [{index: 0, delta, finish_reason: finish}]})+'\n\ndata: [DONE]\n\n');
  } catch {res.writeHead(422, {'Content-Type': 'application/json'}).end('{"error":"fixture refused"}');}
});
model.listen(0, '127.0.0.1'); await once(model, 'listening');
async function until(find, reason) {
  for (let i = 0; i<180; i++) {const x = await find(); if (x)return x; await delay(100);}
  throw Error('Timeout at '+reason);
}
function watch(proc) {
  const exited = once(proc, 'exit'); void exited.catch(() => {}); proc.stdin.on('error', () => {});
  return exited;
}
function startOem(childName) {
  const child = fileURLToPath(new URL('./'+childName, import.meta.url));
  oem = spawn(exe, [child, archive, join(source, 'services', 'dsh-adapter', 'index.mjs'), workspace], {
    cwd: fixtureProfile, windowsHide: true, env: {...isolated(fixtureProfile), ELECTRON_RUN_AS_NODE: '1',
      DSH_CORE_ARCHIVE: archive, DSH_CORE_NATIVE_CACHE: join(fixtureProfile, 'cache')}, stdio: ['pipe', 'pipe', 'ignore']});
  oemExit = watch(oem);
  const events = new Map();
  let backlog = '';
  oem.stdout.setEncoding('utf8').on('data', s => {
    backlog += s;
    for (let index; (index = backlog.indexOf('\n')) >= 0;) {
      const line = backlog.slice(0, index); backlog = backlog.slice(index+1);
      try {const info = JSON.parse(line); events.set(info.phase, info);} catch {}
    }
  });
  const signal = phase => until(() => {
    if (events.has('fault'))throw Error('OEM DSH failed: '+JSON.stringify(events.get('fault'))+' '+JSON.stringify(events.get('model-check-fault') ?? null));
    if (oem.exitCode !== null && !events.has(phase))throw Error('OEM DSH exited before '+phase);
    return events.get(phase);
  }, 'OEM '+phase);
  const sendControl = patch => oem.stdin.write(JSON.stringify(patch)+'\n');
  return {sendControl, signal, events};
}
try {
  for (const path of [configDir, join(host, 'memory', 'personas'), workspace, fixtureProfile])await mkdir(path, {recursive: true});
  await writeFile(join(data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
  await writeFile(join(workspace, 'build.mjs'), oldSource, {flag: 'wx'});
  await writeFile(join(host, 'memory', 'personas', 'qx.md'), '只做一条无付费的工程委托实测。');
  const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
  const config = {...stock, web: {...stock.web, host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
    memory: {...stock.memory, root: 'memory', history_scope: 'session'}, diagnostics: {enabled: false},
    providers: [{id: 'synthetic', name: '本机固定模型', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+model.address().port+'/v1', api_key: 'synthetic'}],
    models: [{id: 'synthetic', type: 'chat', name: '本机固定模型', model: 'synthetic', provider: 'synthetic', context_window: 32768, enabled: true}],
    model_bindings: {chat: 'synthetic'}, personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model: 'synthetic', permission: 'ask'}},
    channels: {...stock.channels, web: {persona: 'qx', permission: 'ask'}}};
  await writeFile(join(configDir, 'config.json'), JSON.stringify(config));
  if (mode === 'progress') {
    const fixture = join(host, 'plugins', 'qx-fixture-route');
    await mkdir(fixture, {recursive: true});
    await writeFile(join(fixture, 'plugin.yaml'), 'id: qx-fixture-route\nname: Local route fixture\nversion: 1.0.0\ndescription: Synthetic binding checks only\n');
    await writeFile(join(fixture, 'index.ts'), `export function apply(ctx){
      const channel=ctx.channels.register({id:'fixture-not-web',account:'fixture',persona:'qx',permission:'off',send:async()=>{}});
      ctx.web.api('/plugins/qx-fixture-route/change',async(req,res)=>{
        try{
          const chunks=[];for await(const chunk of req)chunks.push(chunk);
          const {peer,session,bind}=JSON.parse(Buffer.concat(chunks).toString());
          const result=bind?await channel.bind(peer,session):await channel.rebind(peer,{expectedSessionId:session});
          res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({result}));
        }catch(error){res.writeHead(400,{'content-type':'application/json'}).end(JSON.stringify({error:error.message}));}
      });
    }`);
  }
  section = 'native host';
  qx = spawn(process.execPath, [join(source, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data],
    {windowsHide: true, cwd: stage, env: isolated(stage), stdio: ['pipe', 'pipe', 'ignore']});
  qxExit = watch(qx);
  let ready = '', url;
  qx.stdout.setEncoding('utf8').on('data', s => {
    ready += s;
    const match = ready.match(/^QX-NATIVE-READY (.+)$/mu);
    if (match) {try {url = JSON.parse(match[1]).url;} catch {}}
  });
  await until(() => url, 'native host');
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d{1,5}$/u);
  const login = await fetch(url+'/api/login', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{"password":""}'});
  assert.equal(login.status, 200); const Cookie = login.headers.get('set-cookie').split(';', 1)[0];
  const {id:session} = await (await fetch(url+'/api/session/current', {headers: {Cookie}})).json();
  const request = async(action, values = {}, route = 'connections') => {
    const r = await fetch(url+'/plugins/qx-life/'+route, {method: 'POST', headers: {Cookie, Origin: url, 'Content-Type': 'application/json'},
      body: JSON.stringify({action, session, ...values})}); return {status: r.status, body: await r.json()};
  };
  await withNativeEdge({edge, profile: join(stage, 'edge'), url, cookie: Cookie, WebSocket}, async({cdp, evaluate, expect}) => {
    const frame = "document.querySelector('iframe.extension-frame')?.contentDocument";
    const inside = x => "(d=>{const q=s=>d?.querySelector(s);return "+x+"})("+frame+")";
    const read = x => evaluate(inside(x)), see = x => expect(frame+" && "+inside(x));
    const click = target => read('q('+JSON.stringify(target)+').click(),true');
    async function settings() {
      const pick = "document.querySelector('#extension-nav a[href*=\"life.html\"]')";
      await expect('Boolean('+pick+')'); await evaluate(pick+'.click();true');
      await see("typeof q('#go-runner')?.onclick==='function' && !q('#go-runner').disabled && q('#go-runner').getClientRects().length>0");
      await click('#go-runner');
      await see("!q('#runner-detail').inert && !q('#preferences-runner').hidden");
    }
    async function say(text) {
      await cdp('Page.navigate', {url: url+'/#chat'});
      await expect("document.querySelector('#chat-form')?.onsubmit && !document.querySelector('#send')?.disabled");
      await evaluate("(()=>{const input=document.querySelector('#chat-input');input.value="+JSON.stringify(text)+
        ";input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#chat-form').requestSubmit();return true;})()");
    }
    section = 'settings-start';
    await cdp('Emulation.setDeviceMetricsOverride', {width: 1220, height: 940, deviceScaleFactor: 1, mobile: false});
    await cdp('Page.navigate', {url: url+'/#chat'});
    await settings();
    await see("q('#runner-state').textContent==='未开启'");
    await click('#runner-start');
    await see("q('#runner-state').textContent.includes('等候接入')");
    async function connection() {
      const secret = await read("q('#runner-key').textContent");
      const endpoint = secret.match(/^QX_DSH_HANDOFF_URL=(http:\/\/127\.0\.0\.1:\d+)$/mu)?.[1];
      const token = secret.match(/^QX_DSH_HANDOFF_TOKEN=([a-f0-9]{64})$/mu)?.[1];
      assert.ok(endpoint && token);
      return {url: endpoint, token};
    }
    const original = await connection(); credentials.push(original.token);
    assert.equal(modelCalls, 0);
    if (mode === 'progress') {
      section = 'original official project registry';
      const {sendControl, signal} = startOem('dsh-oem-progress-agent.mjs');
      sendControl({...original, raw: directRaw});
      const ready = await signal('ready');
      assert.equal(ready.registeredNative, true); assert.equal(ready.beforeApprovalPosts, 0);
      assert.match(ready.version, /^0\.3\.0-rc\.[12]$/u);
      oemRuntime = ready.version;
      assert.equal((await request('dispatchView')).body.result.project, null);
      sendControl({action: 'watch'});
      let routeSequence = 0;
      const withExternalBinding = async check => {
        const peer = 'fixture-'+(++routeSequence);
        async function change(bind) {
          const r = await fetch(url+'/plugins/qx-fixture-route/change', {method: 'POST',
            headers: {Cookie, Origin: url, 'Content-Type': 'application/json'}, body: JSON.stringify({peer, session, bind})});
          assert.equal(r.status, 200, await r.clone().text());
          return (await r.json()).result;
        }
        assert.equal(await change(true), session);
        try {await check();} finally {assert.notEqual(await change(false), session);}
      };
      const offer = await until(async() => {
        const peer = (await request('dispatchView')).body.result.receiver;
        return peer?.project ? peer : null;
      }, 'DSH project approval offer');
      await click('#runner-refresh');
      await see("!q('#runner-project-approve').hidden && q('#runner-project-state').textContent.includes('样例工程') && q('#runner-dispatch').disabled");
      assert.equal((await request('approveProject', {key: offer.key, confirmOwner: false})).status, 409);
      assert.equal((await request('approveProject', {key: offer.key, confirmOwner: true, session: 'alternate-qx-session'})).status, 409);
      section = 'external-linked session cannot read or approve the project offer';
      await withExternalBinding(async() => {
        const view = await request('dispatchView');
        assert.equal(view.status, 200);
        assert.equal(view.body.result.receiver, null, 'external-linked session must not see a direct project offer');
        assert.equal((await request('receipt', {id: 'synthetic'})).status, 403);
        assert.equal(view.body.result.project, null);
        assert.equal((await request('approveProject', {key: offer.key, confirmOwner: true})).status, 403);
        assert.equal((await request('read')).body.result.runner, 'ready');
        await click('#runner-refresh');
        await see("q('#runner-project-approve').hidden && q('#runner-state').textContent.includes('等候接入')");
      });
      await click('#runner-refresh'); await see("!q('#runner-project-approve').hidden");
      await click('#runner-project-approve');
      await signal('watched'); await see("!q('#runner-project-actions').hidden");
      const project = async() => (await request('dispatchView')).body.result.project;
      const initial = await project(); assert.equal(initial.activity, null); assert.equal(initial.directory, workspace);
      assert.equal(initial.label, '合成项目甲'); assert.equal(initial.sessionHint, offer.worker.slice(-8));
      section = 'explicit DSH decision readback';
      const shareNote = 'Decision: use the blue status light.';
      const submit = button => "q('#runner-project-note').value="+JSON.stringify(shareNote)+",q('#runner-project-form').requestSubmit("+button+"),true";
      await read(submit("q('#runner-project-form button')"));
      await until(async() => {const r = await project(); return r.note === shareNote && !r.shared;}, 'private write');
      sendControl({action: 'private-decision'}); await signal('unshared');
      await read(submit("q('#runner-project-share')"));
      await until(async() => Boolean((await project()).shared), 'explicit sharing');
      sendControl({action: 'share-decision', note: shareNote});
      assert.equal((await signal('shared')).modelCalls, 1, 'reading a decision does not run a model');
      await read(submit("q('#runner-project-form button')"));
      await until(async() => !(await project()).shared, 'unshare');
      sendControl({action: 'hide-decision'}); await signal('hidden');
      section = 'owner picks existing experiences in Edge';
      const sourceMemory = async(action, fields, route = 'private') => {
        const reply = await request(action, fields, route);
        assert.equal(reply.status, 200, action+' failed: '+reply.body.error);
        return reply.body;
      };
      const a = '样例经历：试做纸风车要先压好折痕。', b = '样例经历：修纸伞时用的竹片。', c = '样例经历：更正，纸风车先对齐四角。';
      const foreign = [
        {owner: 'different-real-account'}, {sessionType: 'group', sessionId: 'Group-000'},
        {origin: {channel: 'qq', scope: 'group'}}, {source: 'letter', sourceType: 'private-letter'},
        {revoked: true}, {routing: {session_type: 'group', account: 'not-the-owner'}},
        {sender: 'non-owner'}, {source: 'chat', role: 'user', session: 'qq_group_41', account: 'other'},
        {withdrawn: true}, {status: 'candidate'}, {status: 'superseded'},
        {source: '主人手记', origin: 'owner-note', evidence: 'owner-statement'},
      ];
      const files = [{name: '私人手记.jsonl', text: foreign.map((fields, i) =>
        JSON.stringify({kind: 'history', text: '合成外来源'+i, scope: 'private', ...fields})).join('\n')}];
      const {previewId} = await sourceMemory('preview', {files});
      await sourceMemory('import', {previewId});
      const originalCandidates = (await sourceMemory('search', {query: '合成外来源'})).results;
      assert.ok(originalCandidates.length>0, 'the refusal must cover recorded imports, not just already rejected files');
      assert.deepEqual((await sourceMemory('findExperiences', {key: initial.key, query: '合成外来源'}, 'connections')).result, []);
      for (const {id, version} of originalCandidates)
        assert.equal((await request('shareExperience', {confirmOwner: true, key: initial.key, publication: 0, id, version, share: true})).status, 409);
      await evaluate("document.querySelector('a[data-page=memory]').click();true");
      await see("typeof q('#private-note-form')?.onsubmit==='function' && !q('#private-content').inert");
      await click('[data-qx-nav=memory] [data-qx-select=manage]');
      for (const body of [a, b]) {
        await read("q('#private-note-text').value="+JSON.stringify(body)+",q('#private-note-form').requestSubmit(),true");
        await see("!q('#private-content').inert && !q('#private-note-text').value && q('#private-note-status').textContent.includes('已记下')");
      }
      const ownerNotes = (await sourceMemory('search', {query: '样例经历'})).results;
      assert.equal(ownerNotes.length, 2);
      assert(ownerNotes.every(x => x.origin === 'owner-note'));
      const {batchId} = ownerNotes.find(x => x.text === a);
      await settings();
      const verifyRead = async(phase, expected, action = 'experiences') => {
        sendControl({action, phase, expected});
        await signal(phase);
      };
      async function approveAgain(phase) {
        sendControl({action: 'watch-again', phase});
        await until(async() => Boolean((await request('dispatchView')).body.result.receiver?.project), 'renewed project offer');
        await click('#runner-refresh'); await see("!q('#runner-project-approve').hidden");
        await click('#runner-project-approve'); await signal(phase);
        await see("!q('#runner-detail').inert && !q('#runner-project-actions').hidden");
        const next = await project(); assert.equal(next.shared, false); assert.deepEqual(next.experiences, []);
      }
      await verifyRead('before-publish', []);
      async function publish(query, expected) {
        await see("!q('#runner-detail').inert");
        await read("q('#runner-experience-query').value="+JSON.stringify(query)+",q('#runner-experience-form').requestSubmit(),true");
        await see("!q('#runner-detail').inert && q('#runner-experience-results button')?.getClientRects().length");
        assert.equal(await read("q('#runner-experience-results').childElementCount"), 1);
        assert.equal(await read("q('#runner-experience-results span').textContent"), expected);
        await click('#runner-experience-results button');
        await see("!q('#runner-detail').inert && q('#runner-experience-shared').textContent.includes("+JSON.stringify(expected)+")");
      }
      await publish('纸风车', a);
      await verifyRead('one-experience', [a]);
      await publish('纸伞', b);
      await verifyRead('both-experiences', [a, b]);
      const published = await project();
      assert.deepEqual(published.experiences.map(r => r.text), [a, b]);
      const [{id, version}] = published.experiences;
      const values = {key: published.key, publication: published.publication, id, version, share: false};
      assert.equal((await request('shareExperience', values)).status, 409);
      await read(submit("q('#runner-project-share')"));
      await until(async() => Boolean((await project()).shared), 'share decision before route change');
      await verifyRead('current-decision', shareNote, 'decision');
      section = 'actual host channel bind invalidates both DSH reads';
      await withExternalBinding(async() => {
        assert.equal((await request('shareExperience', {...values, confirmOwner: true})).status, 403);
        assert.equal((await request('findExperiences', {key: published.key, query: '纸风车'})).status, 403);
        const forged = await fetch(url+'/plugins/qx-life/private-note', {method: 'POST', headers: {Cookie, Origin: url,
          'Content-Type': 'application/json', 'X-QX-Checked-Desktop': session, 'X-QX-Binding-Epoch': 'initial'},
          body: JSON.stringify({session, kind: 'history', text: '伪造主人手记'})});
        assert.equal(forged.status, 403);
        await verifyRead('blocked-decision', null, 'decision');
        await verifyRead('wrong-route', null);
      });
      await verifyRead('still-revoked-experiences', null);
      await verifyRead('still-revoked-decision', null, 'decision');
      await approveAgain('approved-after-bound');
      await publish('纸风车', a);
      await verifyRead('republished-after-binding', [a]);
      // No DSH request or desktop refresh while the real binding is in place.
      await withExternalBinding(async() => {});
      await verifyRead('binding-round-trip-invalidates-grant', null);
      await approveAgain('approved-after-round-trip');
      await publish('纸风车', a); await publish('纸伞', b);
      section = 'owner corrects, explicitly re-shares and retracts source';
      await sourceMemory('correct', {id, text: c, expectedVersion: version}, 'continuity');
      await verifyRead('correction-hidden', [b]);
      await click('#runner-refresh');
      await see("!q('#runner-detail').inert && q('#runner-experience-shared').childElementCount===1");
      await publish('纸风车', c);
      await verifyRead('new-version', [b, c]);
      await click('#runner-experience-shared button');
      await see("!q('#runner-detail').inert && q('#runner-experience-shared').childElementCount===1");
      await verifyRead('manual-unpublish', [c]);
      await sourceMemory('retract', {batchId});
      await verifyRead('source-withdrawn', []);
      assert.deepEqual((await sourceMemory('search', {query: '伪造主人手记'})).results, []);
      await click('#runner-refresh');
      await see("!q('#runner-detail').inert && !q('#runner-experience-shared').childElementCount");
      const beforeDirect = await project();
      section = 'direct official turn and retry';
      sendControl({action: 'direct'});
      assert.deepEqual(await signal('first'), {phase: 'first', attempts: 2, sequence: 1, identicalRetry: true});
      const first = await project(); assert.equal(first.activity.status, 'ended'); assert.equal(first.revision, beforeDirect.revision+1);
      await click('#runner-refresh');
      await see("q('#runner-project-progress').textContent.includes('一轮已结束')");
      sendControl({action: 'out-of-scope'}); await signal('skipped'); assert.deepEqual(await project(), first);
      sendControl({action: 'direct-again'}); await signal('second');
      const second = await project(); assert.equal(second.activity.status, 'ended'); assert.equal(second.revision, first.revision+1);
      sendControl({action: 'stop-turn'}); await signal('stopped');
      await click('#runner-refresh');
      await see("q('#runner-project-progress').textContent.includes('一轮未走完')");
      const stopped = await project(); assert.equal(stopped.activity.status, 'stopped'); assert.equal(stopped.revision, second.revision+1);
      section = 'ordinary provider cannot repeat a saved project note';
      await read("q('#runner-project-note').value="+JSON.stringify(privateNote)+",q('#runner-project-form').requestSubmit(),true");
      await until(async() => {const row = await project(); return row.note === privateNote;}, 'explicit note');
      const saved = await project();
      section = 'external-linked session cannot read, edit, withdraw or revoke active project';
      await withExternalBinding(async() => {
        const view = await request('dispatchView');
        assert.equal(view.status, 200); assert.equal(view.body.result.project, null);
        const values = {key: saved.key, revision: saved.revision, confirmOwner: true};
        for (const note of ['另一个来源不能修改', null]) assert.equal((await request('editProject', {...values, note})).status, 403);
        assert.equal((await request('revokeProject', values)).status, 403);
        const looked = await fetch(url+'/plugins/qx-life/local-dsh-progress', {method: 'POST', headers: {Cookie, Origin: url,
          'Content-Type': 'application/json'}, body: JSON.stringify({session})});
        assert.equal(looked.status, 403);
        await click('#runner-refresh');
        await see("q('#runner-project-actions').hidden && !q('#runner-project-note').value");
      });
      assert.equal(await project(), null, 'desktop cannot revive an old binding generation');
      await approveAgain('approved-for-progress-view');
      assert.equal((await project()).note, saved.note, 'binding invalidation does not delete the existing project note');
      await say('不要查，只聊聊 DSH 工程进度这个说法');
      await expect("(/普通对话未读取工程简记|模拟模型复述/).test(document.querySelector('#messages')?.textContent) && !document.querySelector('#send')?.disabled && document.querySelector('#send')?.textContent.includes('发送')");
      await until(async() => {
        const rows = await (await fetch(url+'/api/session?id='+session, {headers: {Cookie}})).json();
        return rows.some(r => r.role === 'assistant' && /普通对话未读取工程简记|模拟模型复述/u.test(r.text ?? ''));
      }, 'durable ordinary reply');
      assert(!(await evaluate("document.querySelector('#messages').textContent")).includes(privateNote),
        'a provider given project data can repeat it in a durable final answer');
      assert.equal(offersProjectTool, false); assert.equal(modelCalls, 2);
      section = 'local click and natural chat lookup';
      const card = "document.querySelector('#qx-local-project-note')";
      const hasNote = card+"?.textContent.includes("+JSON.stringify(privateNote)+")";
      const clickLookup = () => evaluate("document.querySelector('[data-qx-project-lookup]').click();true");
      await expect("document.querySelector('[data-qx-project-lookup]')?.getClientRects().length>0");
      const local = await fetch(url+'/plugins/qx-life/local-dsh-progress', {method: 'POST', headers: {Cookie, Origin: url,
        'Content-Type': 'application/json', 'X-QX-Checked-Desktop': 'untrusted-header'}, body: JSON.stringify({session})});
      assert.equal(local.status, 200, await local.clone().text());
      assert.equal((await local.json()).result.note, privateNote);
      await clickLookup(); await expect(hasNote);
      assert.equal(modelCalls, 2);
      const wrong = await fetch(url+'/plugins/qx-life/local-dsh-progress', {method: 'POST', headers: {Cookie, Origin: url, 'Content-Type': 'application/json'},
        body: JSON.stringify({session: 'alternate-qx-session'})});
      assert.equal(wrong.status, 409);
      await cdp('Page.navigate', {url: url+'/#overview'});
      await expect("!"+card);
      await say('帮我看看 DSH 项目进度');
      await expect(hasNote);
      assert.equal(modelCalls, 2);
      await evaluate("document.querySelector('#dialog-close').click();true");
      // Open the actual settings iframe first; its initial keyboard focus can dismiss a prior card.
      // Its successful edits broadcast only an invalidation, never project data.
      await evaluate("(()=>{const f=document.createElement('iframe');f.id='dsh-proof-settings';f.src='/plugins/qx-life/life.html';document.body.append(f);return true;})()");
      const pane = "document.querySelector('#dsh-proof-settings')?.contentDocument";
      const within = x => "(d=>{const q=s=>d?.querySelector(s);return "+x+"})("+pane+")";
      await expect(within("q('#go-runner')?.onclick"));
      await evaluate(within("q('#go-runner').click(),true"));
      await expect(within("q('#runner-project-withdraw')&&!q('#runner-project-withdraw').disabled"));
      await clickLookup(); await expect(hasNote);
      await evaluate(within("q('#runner-project-withdraw').click(),true"));
      await expect("!"+card);
      const withdrawn = await project(); assert.equal(withdrawn.activity, null); assert.equal(withdrawn.note, '');
      assert.equal((await request('dispatchView')).body.result.latest, null);
      section = 'revocation';
      await say('DSH 的工程进度怎么样？');
      await expect(card+"?.textContent.includes('尚无可显示的回合')");
      await evaluate(within("q('#runner-project-stop').click(),true"));
      await expect("!"+card);
      assert.equal(await project(), null);
      sendControl({action: 'after-revoke'});
      const observation = await signal('done');
      assert.equal(observation.genuineDshFixedRounds, 8); assert.equal(observation.posts, 5);
      assert.equal(observation.typedOnly, true); assert.equal(observation.revokedThenQuiet, true);
      assert.equal(await project(), null);
      await clickLookup(); await expect(card+"?.textContent.includes('当前没有已授权的工程来源')");
      await evaluate("document.querySelector('#dialog-close').click();true");
      await say('换个话题：正常聊天测试');
      await expect("document.querySelector('#messages')?.textContent.includes('普通聊天正常接续') && !document.querySelector('#send')?.disabled");
      assert.equal(modelCalls, 3);
      const history = await (await fetch(url+'/api/session?id='+session, {headers: {Cookie}})).json();
      assert(!JSON.stringify(history).includes(privateNote));
      assert(!JSON.stringify(history).includes('帮我看看 DSH 项目进度'));
      assert(!JSON.stringify(history).includes('DSH 的工程进度怎么样'));
      await settings(); await click('#runner-stop');
      await see("q('#runner-state').textContent==='未开启' && q('#runner-credentials').hidden");
      recordProof = {realProjectRegistry: true, directNativeActivity: true, sharedDecisionReadbackWithoutModel: true, unsharedAndOtherWindowRejected: true, lossAndIdempotentRetry: true, differentWindowAndRelayedTurnIgnored: true,
        actualNativeCancellation: true, continuousOptIn: true, editedAndWithdrawnInEdge: true, localClickAndNaturalLookup: true,
        ordinaryProviderCannotRepeatNote: true, localViewNeverInHistory: true, routeAndRevokeClearVisibleCard: true,
        externalLinkedSessionProjectReadAndWriteRejected: true,
        ownerPublishedTwoDesktopNotes: true, correctedVersionMustBeRepublished: true, sourceWithdrawalAndUnshareStopReading: true,
        importsAndForgedDesktopNoteRejected: true, actualHostChannelRebindRevokesBothReads: true, unobservedBindingRoundTripRejected: true,
        lateReportRejected: true, rawProjectConversationNotSent: true, qxLoopbackModelRequests: modelCalls,
        dshFixedInProcessRounds: observation.genuineDshFixedRounds};
      return;
    }
    section = 'qx-draft';
    await say('合成验收：请拟一项 DSH 委托');
    await expect("document.querySelector('#messages')?.textContent.includes('固定测试确认')");
    assert.equal(modelCalls, 2);
    const draft = (await request('dispatchView')).body.result.draft;
    assert.equal(draft.title, '修改并检查样例构建模式');
    taskId = draft.id;
    assert.equal((await request('status', {id: draft.id})).body.result, null);
    section = 'oem-receive';
    const {sendControl, signal, events} = startOem('dsh-oem-write-agent.mjs');
    sendControl(original);
    const info = await signal('ready');
    assert.match(info.version, /^0\.3\.0-rc\.[12]$/u); assert.equal(info.wrongSessionRejected, true);
    oemRuntime = {version: info.version, node: info.node};
    await settings();
    await see("q('#runner-state').textContent==='接收方已就绪' && !q('#runner-dispatch').disabled");
    assert.match(await read("q('#runner-target').textContent"), /样例工程[\s\S]*qx-proof-write[\s\S]*工作区/u);
    const receiver = (await request('dispatchView')).body.result.receiver;
    assert.equal(receiver.sandbox, 'workspace-write'); assert.equal(receiver.approval, 'ask');
    const confirmation = {id: draft.id, key: receiver.key, confirmOwner: true};
    for (const tampered of [{confirmOwner: false}, {id: 'wrong-draft'}, {key: 'wrong-receiver'}, {session: 'wrong-session'}])
      assert.equal((await request('dispatch', {...confirmation, ...tampered})).status, 409);
    assert(!events.has('claimed')); assert.equal((await request('status', {id: draft.id})).body.result, null);
    assert.equal(await readFile(join(workspace, 'build.mjs'), 'utf8'), oldSource);
    section = 'owner-confirms';
    await click('#runner-dispatch');
    assert.equal((await signal('claimed')).id, draft.id);
    await see("q('#runner-status').textContent.includes('已领取')");
    assert.equal((await request('dispatch', confirmation)).status, 409);
    assert.equal((await request('status', {id: draft.id})).body.result.status, 'claimed');
    section = 'native-edit-and-check';
    assert.deepEqual(await signal('observed'), {
      phase: 'observed', id: draft.id, result: wanted, agentModelRounds: 4, oemEdit: true, oemReadBack: true
    });
    assert.equal((await request('status', {id: draft.id})).body.result.status, 'claimed');
    assert.deepEqual(await readdir(workspace), ['build.mjs']);
    const build = join(workspace, 'build.mjs');
    assert.equal(await readFile(build, 'utf8'), newSource);
    // Operator verifies the real edit independently; no second mutation and no shell tool.
    const syntax = spawn(process.execPath, ['--check', build], {windowsHide: true, cwd: workspace, env: isolated(fixtureProfile), stdio: 'ignore'});
    assert.deepEqual(await once(syntax, 'exit'), [0, null]);
    assert.equal((await import(pathToFileURL(build).href)).mode, 'verified');
    section = 'receipt-to-qx';
    sendControl({action: 'verify-and-complete'});
    assert.deepEqual(await signal('completed'), {
      phase: 'completed', id: draft.id, wrongIdRejected: true, identicalReplayAccepted: true, conflictingReplayRejected: true
    });
    const status = {id: draft.id, status: 'succeeded'};
    assert.deepEqual((await request('status', {id: draft.id})).body.result, status);
    assert.deepEqual((await request('dispatchView')).body.result.latest, status);
    const receipt = (await request('receipt', {id: draft.id})).body.result;
    assert.equal(receipt.provenance, 'runner-reported'); assert.equal(receipt.resultSummary, wanted);
    assert(!(await read("q('#runner-detail').textContent")).includes(wanted));
    await see("q('#runner-check').getClientRects().length>0");
    await read("q('#runner-check').requestSubmit(),true");
    await see("q('#runner-status').textContent.includes('OEM_EDIT_VERIFIED_SHA256_')");
    await say('合成验收：查 DSH 短回执');
    await expect("document.querySelector('#messages')?.textContent.includes('这一笔 DSH 已完成') && !document.querySelector('#send')?.disabled && document.querySelector('#send')?.textContent.includes('发送')");
    await until(async() => {
      const rows = await (await fetch(url+'/api/session?id='+session, {headers: {Cookie}})).json();
      return rows.some(row => row.role === 'assistant' && String(row.text).includes('这一笔 DSH 已完成'));
    }, 'the finished native chat reply');
    assert.equal(modelCalls, 4); assert(statusReadback);
    section = 'late-error';
    await say('合成验收：检查不存在的文件');
    const late = await until(async() => {
      const view = (await request('dispatchView')).body.result;
      return view.draft?.title === '检查缺失文件并保留人工回执' ? view.draft : null;
    }, 'new late test draft');
    await until(() => modelCalls === 6, 'late test draft reply');
    await expect("!document.querySelector('#send')?.disabled && document.querySelector('#send')?.textContent.includes('发送')");
    sendControl({action: 'receive-late'});
    await settings();
    await see("q('#runner-state').textContent==='接收方已就绪' && !q('#runner-dispatch').disabled");
    await click('#runner-dispatch');
    assert.deepEqual(await signal('on-hold'), {phase: 'on-hold', id: late.id, oemCheckFailedWithoutEdit: true});
    const claimed = (await request('status', {id: late.id})).body.result;
    assert.deepEqual(claimed, {id: late.id, status: 'claimed'});
    assert.equal((await request('receipt', {id: late.id})).body.result.outcomeKnown, false);
    await click('#runner-stop');
    await see("q('#runner-state').textContent==='未开启' && q('#runner-credentials').hidden");
    await click('#runner-start');
    await see("q('#runner-state').textContent.includes('等候接入')");
    const renewal = await connection(); credentials.push(renewal.token);
    sendControl({action: 'check-rejected-late', ...renewal});
    assert.deepEqual(await signal('finished'), {
      phase: 'finished', id: late.id, oldConnectionRejected: true, renewedConnectionRejected: true, agentModelRounds: 6
    });
    const stillPending = (await request('status', {id: late.id})).body.result;
    assert.deepEqual(stillPending, claimed);
    assert.deepEqual((await request('status', {id: draft.id})).body.result, status);
    assert.deepEqual((await request('receipt', {id: draft.id})).body.result, receipt);
    assert.equal(await readFile(join(workspace, 'build.mjs'), 'utf8'), newSource);
    recordProof = {successfulOrderIntact: true, lateOrderStillClaimed: true, lateCannotOverwrite: true,
      taskStatusIdEnumOnly: true, explicitReceiptInEdge: true, rawReceiptWithheldFromModel: true};
    await click('#runner-stop');
    await see("q('#runner-state').textContent==='未开启' && q('#runner-credentials').hidden");
  });
  assert.equal((await Promise.race([oemExit, work(6000).then(() => ['timeout'])]))[0], 0);
  if (mode === 'progress') {
    console.log(JSON.stringify({ok: true, sourceCommit, actualWindowsEdge: true, actualOriginalDsh: oemRuntime,
      ...recordProof, externalProviderCalls: 0, explicitNativeUiOwnerConfirmation: true}));
  } else console.log(JSON.stringify({ok: true, sourceCommit,
    actualWindowsEdge: true, actualOriginalDsh: oemRuntime, adapterIsolated: true, explicitNativeUiOwnerConfirmation: true,
    unboundSessionRejected: true, unconfirmedAndDuplicateDispatchRejected: true,
    oemReadEditRead: true, operatorNodeSyntaxAndBehavior: true, failedNativeReadNoEdit: true,
    manualReceiptReturnedToQx: true, duplicateReceiptIdempotent: true, wrongAndConflictingReceiptsRejected: true,
    ...recordProof, qxLoopbackModelRequests: modelCalls, dshFixedInProcessRounds: 6, externalProviderCalls: 0,
    preset: 'workspace-write + ask', receiptSha256: wanted.slice('OEM_EDIT_VERIFIED_SHA256_'.length)}));
} catch (error) {
  console.error('Proof stopped at '+section+': '+error.message);
  throw error;
} finally {
  if (oem && oem.exitCode === null) {oem.stdin.end(); await Promise.race([oemExit, work(3000)]).catch(() => {}); if (oem.exitCode === null) {oem.kill(); await oemExit.catch(() => {});}}
  if (qx && qx.exitCode === null) {qx.stdin.end('stop\n'); await Promise.race([qxExit, work(10000)]).catch(() => {}); if (qx.exitCode === null) {qx.kill(); await qxExit.catch(() => {});}}
  model.closeAllConnections(); await new Promise(resolve => model.close(resolve));
  const checked = await realpath(stage);
  assert.equal(dirname(checked), temp); assert.ok(basename(checked).startsWith('qx-dsh-native-combined-'));
  await rm(checked, {recursive: true, force: true, maxRetries: 10, retryDelay: 150});
}
