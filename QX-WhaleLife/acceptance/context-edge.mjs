// Actual pinned WhaleLife + the supplied Chromium-family browser. Writes only an isolated temporary fixture.
// The chat provider is a one-process loopback imitation, never the owner's provider.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {withNativeEdge} from './starmap-edge.mjs';

const [upstream, proof] = process.argv.slice(2), edge = process.env.QX_EDGE;
assert.ok([upstream, edge].every(x => isAbsolute(x ?? '')) && (!proof || isAbsolute(proof)), 'Pass pinned WhaleLife checkout, QX_EDGE and optional evidence directory');
const path = fileURLToPath(new URL('..', import.meta.url)), temp = await realpath(tmpdir()), stage = await mkdtemp(join(temp, 'qx-context-edge-'));
const data = join(stage, 'data'), cfg = join(data, 'host', 'config'), persona = join(data, 'host', 'memory', 'personas');
const {estimateTokens} = await import(pathToFileURL(join(upstream, 'core', 'memory-engine.ts')).href);
const wireInputs = [];
const ticks = [[3137, 0], [3657, 3072], [4104, 1152], [9231, 3100]];
let calls = 0, proc, exit;
const unique = 'EXCLUSIVE_CONTEXT_QUOTE_753', reply = '隔离回执已完成。';
const errors = [];
const stream = (delta, finish_reason = null, usage = null) => 'data: '+JSON.stringify({model: 'local-echo.1', choices: [{index: 0, delta, finish_reason}], usage})+'\n\n';
const provider = createServer(async(req, res) => {
  try {
    assert.equal(req.url, '/v1/chat/completions');
    let body = ''; for await(const part of req)body += part;
    const parsed = JSON.parse(body), last = parsed.messages.at(-1);
    wireInputs.push(estimateTokens(JSON.stringify({tools: parsed.tools ?? [], messages: parsed.messages})));
    const code = ++calls;
    if (code<3) {
      assert.ok(parsed.tools.some(t => t.function.name === 'qx_read_local_memory'), 'native safe tool must be offered');
      if (code === 2)assert.equal(last.role, 'tool');
    }
    if (code === 3)assert.equal(last.role, 'tool');
    const [prompt, hit] = ticks[code-1];
    const delta = code<3 ? {tool_calls: [{index: 0, id: 'synthetic_'+code, type: 'function',
      function: {name: 'qx_read_local_memory', arguments: JSON.stringify({query: '合成花圃 '+code})}}]} : {content: reply+code};
    const usage = {prompt_tokens: prompt, prompt_cache_hit_tokens: hit, prompt_cache_miss_tokens: prompt-hit, completion_tokens: 14, total_tokens: prompt+14,
      ...(code === 2 ? {cost: 0, cost_currency: 'CNY'} : {})};
    res.writeHead(200, {'Content-Type': 'text/event-stream'});
    res.end(stream({role: 'assistant'})+stream(delta)+stream({}, code<3 ? 'tool_calls' : 'stop', usage)+'data: [DONE]\n\n');
  } catch (e) {errors.push(e.message); res.writeHead(400).end('{}');}
});
provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
const within = (p, ms) => Promise.race([p, delay(ms, undefined, {ref: false}).then(() => {throw Error('Fixture timed out');})]);
let check = 'boot';
try {
  await mkdir(cfg, {recursive: true}); await mkdir(persona, {recursive: true});
  await writeFile(join(data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
  const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
  const config = {...stock,
    web: {...stock.web, host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
    diagnostics: {enabled: false}, memory: {root: 'memory', history_scope: 'session', diary_enabled: false},
    providers: [{id: 'test', name: '本机合成', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+provider.address().port+'/v1', api_key: 'not-a-real-key'}],
    models: [{id: 'chat', name: '本机合成', type: 'chat', model: 'synthetic', provider: 'test', context_window: 32768, enabled: true}],
    model_bindings: {chat: 'chat'}, personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model: 'chat', permission: 'ask'}},
    channels: {...stock.channels, web: {persona: 'qx', permission: 'ask'}}};
  await writeFile(join(cfg, 'config.json'), JSON.stringify(config)); await writeFile(join(persona, 'qx.md'), '用于隔离测试。'+unique);
  const system = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/iu.test(k)));
  proc = spawn(process.execPath, [join(path, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data],
    {windowsHide: true, env: {...system, HOME: stage, USERPROFILE: stage, TEMP: stage, TMP: stage, TMPDIR: stage}, stdio: ['pipe', 'pipe', 'inherit']});
  proc.stdin.on('error', () => {}); exit = once(proc, 'close');
  const {url} = await within(new Promise((ok, fail) => {
    let out = ''; proc.stdout.setEncoding('utf8').on('data', p => {
      out += p; const line = out.split('\n').find(x => x.startsWith('QX-NATIVE-READY '));
      if (line)ok(JSON.parse(line.slice('QX-NATIVE-READY '.length)));
    });
    exit.then(() => fail(Error('Native fixture stopped before ready')), fail);
  }), 22000);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u);
  const login = await fetch(url+'/api/login', {method: 'POST', headers: {Origin: url, 'Content-Type': 'application/json'}, body: '{"password":""}'});
  assert.equal(login.status, 200); const cookie = login.headers.get('set-cookie').split(';')[0];
  const api = async(route, body) => {
    const r = await fetch(url+route, {headers: {Cookie: cookie, ...(body === undefined ? {} : {Origin: url, 'Content-Type': 'application/json'})},
      ...(body === undefined ? {} : {method: 'POST', body: JSON.stringify(body)}), signal: AbortSignal.timeout(6000)});
    assert.equal(r.status, 200, route+' '+await r.clone().text());
    return r.json();
  };
  const {id:session} = await api('/api/session/current');
  const status = id => api('/api/session/context?id='+encodeURIComponent(id));
  const start = await status(session);
  assert.ok(start.qx_context?.plan, 'current composition must come from the native preview');
  assert.equal(start.qx_context.plan.tokens.input, 0);
  assert.equal(start.qx_context.recent.turns.length, 0); assert.equal(calls, 0);
  const {WebSocket} = createRequire(join(upstream, 'package.json'))('ws');
  if (proof)await mkdir(proof, {recursive: true});
  await withNativeEdge({edge, profile: join(stage, 'edge'), url, cookie, WebSocket, webGL: false}, async({cdp, evaluate, expect, ws}) => {
    const external = [];
    ws.on('message', raw => {const v = JSON.parse(String(raw)); if (v.method === 'Network.requestWillBeSent' && !v.params.request.url.startsWith(url+'/'))external.push(v.params.request.url);});
    await cdp('Network.setBlockedURLs', {urls: ['https://*']});
    const q = id => 'document.getElementById('+JSON.stringify(id)+')', sent = 'document.querySelector("#chat-form")?.onsubmit && !'+q('send')+'?.disabled';
    const shoot = async(text, ending) => {
      await cdp('Page.navigate', {url: url+'/#chat'});
      await expect(sent); await evaluate(q('chat-input')+'.value='+JSON.stringify(text)+';'+q('chat-input')+
        ".dispatchEvent(new Event('input',{bubbles:true}));"+q('chat-form')+'.requestSubmit();true');
      await expect(q('messages')+'?.textContent.includes('+JSON.stringify(reply+ending)+') && '+sent);
    };
    check = 'empty-context-card';
    await cdp('Page.navigate', {url: url+'/#session-context'});
    await expect(q('qx-context-inspector')+'?.textContent.includes("本会话暂无可显示的模型请求") && '+
      q('qx-context-inspector')+'?.textContent.includes("尚无模型请求")');
    check = 'saved-input-budget';
    await expect(q('qx-input-budget')+' && !'+q('context-diary-enabled')+'.checked');
    await evaluate(q('context-diary-enabled')+'.click();'+q('qx-input-budget')+'.value="65536";'+
      q('qx-input-budget')+'.dispatchEvent(new Event("change"));'+
      'window.firstForm='+q('context-form')+';window.firstForm.requestSubmit();true');
    await expect(q('context-form')+'!==window.firstForm && '+q('qx-input-budget')+'?.value==="65536"');
    const saved = (await status(session)).policy;
    assert.deepEqual([saved.diary_enabled, saved.budget_tokens, saved.compression_trigger_percent,
      saved.compression_target_percent], [true, 65536, 75, 45]);
    if (proof) {
      await evaluate(q('qx-input-budget')+'.scrollIntoView({block:"center",behavior:"instant"});true');
      await writeFile(join(proof, 'context-budget.png'),
        Buffer.from((await cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false})).data, 'base64'));
    }
    check = 'native-three-round-turn';
    await shoot('你记得之前说过的合成花圃是什么吗？'+unique, 3);
    // The browser receives the final text before the native post-turn
    // extraction finishes. Read the completed snapshot, not that race window.
    let sampled;
    for (let i = 0; i<60; i++) {
      sampled = (await status(session)).qx_context;
      if (sampled?.daily && sampled.extraction)break;
      await delay(75);
    }
    assert.equal(sampled.daily.requested, 65536);
    assert.equal(sampled.daily.input, 32768-start.context_estimate.reserved_output_tokens);
    assert.equal(sampled.daily.trigger, Math.ceil(sampled.daily.input*0.75));
    assert.ok(sampled.hip?.status && sampled.life && sampled.extraction?.eligible >= 1);
    assert.equal(sampled.recent.turns.length, 1);
    const t = sampled.recent.turns[0]; assert.equal(t.knownComplete, true); assert.equal(t.declared, 3);
    assert.deepEqual(t.requests.map(r => r.usage.prompt_cache_hit_tokens), [0, 3072, 1152]);
    assert.deepEqual(t.requests.map(r => r.usage.prompt_tokens), [3137, 3657, 4104]);
    assert.deepEqual(t.requests.map(r => r.wireInputEstimate), wireInputs);
    const preflight = (await status(session)).request_plan;
    assert.equal(preflight.round, 3);
    assert.equal(preflight.diary.trigger, sampled.daily.trigger);
    assert.equal(preflight.input_limit, 32768-start.context_estimate.reserved_output_tokens);
    assert.equal(t.requests[1].reportedCost?.total, 0); assert.equal(t.requests[2].reportedCost, null);
    assert.ok(t.requests[1].context.tokens.toolMessages>0, 'native tool material must contribute to request composition');
    assert.ok(t.requests[1].context.tokens.toolDefinitions>0);
    assert.equal(t.totals.prompt_tokens, 10898); assert.equal(t.totals.prompt_cache_hit_tokens, 4224);
    // Tool identities are visible in the activity receipt, not in the numeric request breakdown.
    assert.deepEqual(t.diagnostics.evidence.tools.map(x => x.name), ['qx_read_local_memory', 'qx_read_local_memory']);
    assert.doesNotMatch(JSON.stringify(t.requests), /qx_read_local_memory/);
    assert.doesNotMatch(JSON.stringify(sampled), new RegExp(unique+'|127\\.0\\.0\\.1|not-a-real-key|合成花圃|web_[a-f0-9]{32}'));
    await expect('document.querySelector("#chat-context a[href=\\\"#session-context\\\"]")');
    await evaluate('document.querySelector("#chat-context a[href=\\\"#session-context\\\"]").click();true');
    await expect(q('qx-context-inspector')+'?.textContent.includes("28.07%") && '+q('qx-context-inspector')+'?.textContent.includes("38.76%")');
    assert.equal(sampled.dialogueModel.latest.reported, 'local-echo.1');
    await expect(q('qx-model-state')+'?.textContent.includes("本机合成 · 已用于回复") && '+
      q('qx-model-state')+'?.textContent.includes("上次回答 local-echo.1") && '+
      q('qx-context-inspector')+'?.textContent.includes("费用未实报") && '+
      q('qx-context-inspector')+'?.textContent.includes("服务商输入 +447 token")');
    await expect(q('qx-stat-note')+'?.textContent.includes('+JSON.stringify('最终出站文本估算 '+wireInputs[2].toLocaleString('zh-CN')+'；服务商实报输入 4,104')+')');
    const back = 'document.getElementById("qx-stat-back")', next = 'document.getElementById("qx-stat-next")';
    await evaluate(back+'.click();true');
    await expect(q('qx-context-inspector')+'?.textContent.includes("84.00%") && '+
      q('qx-context-inspector')+'?.textContent.includes("费用实报 0 CNY")');
    await evaluate(next+'.click();true');
    await expect(q('qx-context-inspector')+'?.textContent.includes("28.07%")');
    for (const width of [320, 640, 1280]) {
      await cdp('Emulation.setDeviceMetricsOverride', {width, height: 900, deviceScaleFactor: 1, mobile: false});
      // Native sidebar margin animates on a mobile-to-desktop resize.
      // Capture only after the workspace has fully cleared the sidebar.
      await expect('innerWidth==='+width+' && document.documentElement.scrollWidth<=document.documentElement.clientWidth'+
        " && Math.abs(parseFloat(getComputedStyle(document.querySelector('.workspace')).marginLeft)-"+
        (width <= 760 ? "0" : "document.querySelector('#sidebar').getBoundingClientRect().width")+")<0.5");
      if (proof)await writeFile(join(proof, 'context-'+width+'.png'),
        Buffer.from((await cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false})).data, 'base64'));
    }
    await expect('document.querySelector(".qx-background summary")?.textContent.includes("后台记录")');
    check = 'lifecycle-status';
    if (proof) {
      await evaluate(q('qx-model-state')+'.scrollIntoView({block:"center",behavior:"instant"});true');
      await writeFile(join(proof, 'dialogue-model.png'),
        Buffer.from((await cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false})).data, 'base64'));
    }
    await evaluate(q('qx-stat-turn')+'.value="-1";'+q('qx-stat-turn')+'.dispatchEvent(new Event("change"));true');
    await expect(q('qx-lifecycle')+'.children.length===3 && !'+q('qx-lifecycle')+'.hidden && '+
      q('qx-stat-note')+'.textContent.includes("30,720")');
    if (proof) {
      await evaluate(q('qx-lifecycle')+'.scrollIntoView({block:"center",behavior:"instant"});true');
      await writeFile(join(proof, 'context-lifecycle.png'),
        Buffer.from((await cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false})).data, 'base64'));
    }
    check = 'second-turn-and-session-scope';
    await shoot('现在继续聊近况。', 4);
    const after = (await status(session)).qx_context;
    assert.deepEqual(after.recent.turns.map(row => row.requests.length), [1, 3]);
    await cdp('Page.navigate', {url: url+'/#session-context'});
    await expect(q('qx-stat-compare')+' && '+q('qx-stat-round')+'.value==="0"');
    await evaluate(q('qx-stat-compare')+'.value="turn";'+q('qx-stat-compare')+
      '.dispatchEvent(new Event("change",{bubbles:true}));true');
    await expect(q('qx-context-inspector')+'?.textContent.includes("服务商输入 +6,094 token")');
    const other = (await api('/api/session/current', {create: true})).id;
    assert.notEqual(other, session); assert.equal((await status(session)).qx_context, undefined);
    assert.deepEqual((await status(other)).qx_context.recent.turns, []);
    const hidden = await api('/api/session/context', {id: other, context: {diary_enabled: false, history_enabled: false, history_scope: 'session', include_facts: false}});
    assert.equal(hidden.id, other); assert.equal((await status(other)).qx_context.recent, null);
    assert.deepEqual(external, []);
  });
  assert.equal(calls, 4); assert.deepEqual(errors, []);
  console.log(JSON.stringify({ok: true, actualNativeHost: true, browserPlatform: process.platform,
    WindowsEdge: process.platform === 'win32' && /^msedge(?:\.exe)?$/i.test(basename(edge)), wireInputs, viewports: [320, 640, 1280],
    turnRequests: [3, 1], checkedRequestCache: '28.07%', checkedTurnCache: '38.76%', emptyUi: true,
    comparisonRequestDelta: 447, comparisonTurnDelta: 6094, reportMissingOrZero: true,
    postTransitionWidths: true, independentInputBudget: true, outputReservedOnce: true, lifecycleStatus: true, vendorRequests: 0, rawPersistedByStats: false}));
} catch (e) {console.error('Fixture step:', check, 'loopback probe errors:', errors); throw e;}
finally {
  if (proc && proc.exitCode === null) {proc.stdin.end('stop\n'); try {await within(exit, 12000);} finally {
    if (proc.exitCode === null) {proc.kill(); await within(exit, 3000).catch(() => {});}
  }}
  provider.close(); provider.closeAllConnections();
  const safe = await realpath(stage);
  if (dirname(safe) === temp && /^qx-context-edge-[A-Za-z0-9]+$/u.test(basename(safe)))await rm(safe, {recursive: true, force: true, maxRetries: 8, retryDelay: 180});
}
