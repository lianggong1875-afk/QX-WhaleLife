// Stage 1 only: exact native programs, one loopback route, a frozen fictional workload.
// No provider URL/key argument, network replay, production data or paid mode.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {createPrefixMeter} from '../continuity/cache.mjs';
import {compareBytes} from '../performance-lab/cache-growth.mjs';
import {HOST_SHA} from '../dialogue-study/native-frames.mjs';
import {withNativeEdge} from './starmap-edge.mjs';

const BASE = '8d1571e68c957a386d40a377a0641d524d2dd7ac', CLOCK_RED = 'f1185b97c49a92789333bc72e0977942b2d551c4', MODEL = 'deepseek-v4.1-flash';
const FIRST = Date.parse('2026-02-14T15:52:00Z'), MIN = 60_000;
const SOURCE = '蓝石门';
const TOOL = 'qx_read_local_memory', READY = 'QX-NATIVE-READY ';
const phases = ['cold', 'warmup', 'warm', 'restart', 'rewarm', 'warm-after-restart', 'failure'];
const check = (x, code) => {if (!x)throw Error(code);};
const digest = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const main = import.meta.main;
const validN = x => Number.isSafeInteger(x) && x >= 0;
const CLOCK_SCRIPT = 'clock.ms';
const systemEnv = Object.fromEntries(['PATH', 'SYSTEMROOT', 'WINDIR', 'PATHEXT', 'COMSPEC'].map(k => [k, process.env[k]]).filter(([, v]) => v));

const dialogue = [
  ['cold', '纸舟灯挂在东窗，旧桥那张照片的名字叫蓝石门。', '是东窗的纸舟灯，照片叫蓝石门。'],
  ['warmup', '给花房留两块木牌，一块写薄荷，另一块还没决定。', '薄荷那块写好了，另一块还空着。'],
  ['warm', '到时先给木牌拍一张，不急着贴进相册。', '先拍，入册的事等你挑好再说。'],
  ['warm', '帮我查一查本机记忆里的纸舟灯，看看是不是我记错位置了。', '纸舟灯是在东窗。我还记得你提过那张旧桥照片。', 'tool'],
  ['warm', '翻翻纸舟灯的旧记录，这次别把它当成桥上的路灯。', '东窗纸舟灯和桥上的路灯是两件事。', 'tool'],
  ['warm', '后来我把空着的木牌留给茉莉了，薄荷那一块不改。', '空木牌给茉莉，薄荷那块不变。', 'missing-usage'],
  ['restart', '我重新打开了窗口。还记得那张照片叫啥吗？', '你给旧桥的照片取名蓝石门。'],
  ['rewarm', '给蓝石门另外留一行日期，今天还不算拍好了。', '日期可以留位置，没拍好的事不会记成已经做完。'],
  ['warm-after-restart', '明天再对花房的摆放，今天就聊到这儿。', '好，摆放等明天再对。'],
  ['failure', '抄一句周六的天气备注，测一下服务中断时的表现。', '', 'failure'],
];
export const workload = Object.freeze(dialogue.map(([phase, text, reply, event], i) => Object.freeze({
  turn: i+1, phase, text, reply, event: event ?? 'chat',
  minute: [0, 2, 4, 7, 1445, 1448, 1450, 1453, 1455, 1457][i],
  expectedRequests: event === 'tool' ? 2 : 1,
})));
export const WORKLOAD_SHA256 = digest({version: 1, pin: HOST_SHA, model: MODEL, workload});

/** Coverage is request-based; missing, failed, unpaired or inconsistent data
 * cannot disappear from the formal denominator. Bytes never become tokens.
 * This Stage-1 caller is always loopback; the 'provider' branch is a pure
 * calculator for future verified receipts, not a paid/network entry point. */
export function summarizeQ12(turns, basis = 'loopback-fixture') {
  check(['loopback-fixture', 'provider-receipt'].includes(basis), 'unknown-data-basis');
  const sum = (a, k) => a.reduce((n, r) => n+r[k], 0);
  const countMean = a => {
    const valid = a.filter(x => typeof x === 'number' && Number.isFinite(x) && x >= 0);
    return {count: valid.length, mean: valid.length ? valid.reduce((i, j) => i+j, 0)/valid.length : null};
  };
  function group(rows) {
    const expected = rows.reduce((n, r) => n+r.expectedRequests, 0);
    const requests = rows.flatMap(r => r.requests ?? []);
    const complete = r => r.outcome === 'completed' && r.ok === true;
    const measured = r => complete(r) && validN(r.prompt_tokens) && r.prompt_tokens>0;
    const good = requests.filter(measured);
    const byTurn = rows.map(row => (row.requests ?? []).filter(r => measured(r) &&
      ['reported', 'derived-miss', 'derived-hit'].includes(r.cache_basis) &&
      validN(r.prompt_cache_hit_tokens) && validN(r.prompt_cache_miss_tokens) &&
      r.prompt_cache_hit_tokens+r.prompt_cache_miss_tokens === r.prompt_tokens));
    // A duplicate in one turn cannot substitute for a missing receipt in another.
    const covered = rows.reduce((n, r, i) => n+Math.min(r.expectedRequests, byTurn[i].length), 0);
    const known = byTurn.flat();
    const prompts = sum(known, 'prompt_tokens'), hits = sum(known, 'prompt_cache_hit_tokens');
    const clean = expected>0 && requests.length === expected && covered === expected && rows.every(r => r.ok) &&
      validN(prompts) && validN(hits);
    const hitRatio = clean ? hits/prompts : null;
    // No true charge is computed from a published rate, reset or injected SSE.
    // Keep actual total null until a separately matched whole-batch receipt.
    return {turns: rows.length, planned: expected, attempted: requests.length, completed: requests.filter(complete).length,
      usage_requests: good.length, cache_requests: known.length, missing_cache_or_failure: expected-covered,
      coverage: expected ? covered/expected : null,
      provider_reported_requests: basis === 'provider-receipt' ? known.filter(r => r.cache_basis === 'reported').length : 0,
      derived_requests: basis === 'provider-receipt' ? known.filter(r => r.cache_basis !== 'reported').length : 0,
      actual_input_tokens: basis === 'provider-receipt' && clean ? prompts : null,
      actual_hit_tokens: basis === 'provider-receipt' && clean ? hits : null,
      actual_weighted_hit_ratio: basis === 'provider-receipt' ? hitRatio : null,
      injected_weighted_hit_ratio: basis === 'loopback-fixture' ? hitRatio : null,
      passes_99_percent: basis === 'provider-receipt' && clean ? 100n*BigInt(hits) >= 99n*BigInt(prompts) : null,
      prefix_bytes: countMean(requests.map(r => r.structure?.prefix_bytes)),
      ttft_ms: countMean(good.map(r => r.ttft_ms)), first_visible_ms: countMean(good.map(r => r.first_visible_ms)),
      decode_tok_s: countMean(good.map(r => r.generated_tokens_per_second)),
      turn_elapsed_ms: countMean(rows.filter(r => r.ok).map(r => r.turn_ms)),
      actual_total_cost: null};
  }
  return {basis, all: group(turns), phases: Object.fromEntries(phases.map(phase => [phase, group(turns.filter(r => r.phase === phase))]))};
}

// Test-only script and notes do not change the shipped program. Reject any
// other dirty/untracked content in the candidate, including extra native
// assets. The pin and startup integrity check are also enforced by start.mjs.
async function exactProgram(dir) {
  check(isAbsolute(dir || ''), 'absolute-program-required');
  const cwd = await realpath(dir);
  const git = (...args) => execFileSync('git', ['-C', cwd, ...args], {
    stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, encoding: 'utf8', timeout: 12000,
    env: {...systemEnv, GIT_OPTIONAL_LOCKS: '0'}}).trim();
  const head = git('rev-parse', '--verify', 'HEAD');
  check(/^[0-9a-f]{40}$/u.test(head), 'invalid-checkout');
  const clean = git('status', '--porcelain=v1', '--untracked-files=all', '--', '.', ':(exclude)acceptance/cache-ab-benchmark.mjs',
    ':(exclude)acceptance/cache-ab-benchmark.test.mjs', ':(exclude)continuity/cache.md');
  check(clean === '', 'unclean-native-program');
  return {cwd, head};
}
const timed = async(work, ms, code) => Promise.race([work, delay(ms, undefined, {ref: false}).then(() => {throw Error(code);})]);
const sse = {headers: {'Content-Type': 'text/event-stream'}};
const choice = (delta, finish_reason = null) => 'data: '+JSON.stringify({choices: [{index: 0, delta, finish_reason}]})+'\n\n';
const dataLine = v => 'data: '+JSON.stringify({choices: [], usage: v})+'\n\n';
const toJson = buf => JSON.parse(buf.toString('utf8'));
const displayTime = n => new Date(n+8*60*MIN).toISOString().slice(0, 16).replace('T', ' ');
function structure(previous, current) {
  const views = [previous, current].map(r => r && JSON.stringify({tools: r.tools ?? [], messages: r.messages}));
  const exact = compareBytes(...views);
  let first = null;
  if (previous) {
    const n = Math.max(previous.messages.length, current.messages.length);
    for (let i = 0; i<n; i++)if (JSON.stringify(previous.messages[i]) !== JSON.stringify(current.messages[i])) {first = i+1; break;}
  }
  const pair = previous?.messages.every((row, i) => JSON.stringify(row) === JSON.stringify(current.messages[i]));
  return {prefix_bytes: exact.prefix, first_changed_byte: exact.diff, first_changed_message: first,
    tool_count: current.tools?.length ?? 0, tools_changed: previous ? JSON.stringify(previous.tools ?? []) !== JSON.stringify(current.tools ?? []) : null,
    same_previous_message_prefix: previous ? pair : null,
    tool_protocol: current.messages.some(x => x.role === 'tool'),
    earlier_source_visible: current.messages.slice(0, -1).some(x => typeof x.content === 'string' && x.content.includes(SOURCE))};
}
const numericFields = ['prompt_tokens', 'prompt_cache_hit_tokens', 'prompt_cache_miss_tokens', 'completion_tokens', 'reasoning_tokens',
  'ttft_ms', 'first_visible_ms', 'total_ms', 'generated_tokens_per_second', 'cache_hit_ratio'];
function maskRequest(metric, stream, round) {
  const out = {round, outcome: stream.outcome, ok: metric?.ok ?? false, wire_bytes: stream.wire_bytes,
    structure: stream.structure, cache_basis: metric?.cache_basis ?? 'unavailable'};
  for (const name of numericFields)out[name] = typeof metric?.[name] === 'number' && Number.isFinite(metric[name]) ? metric[name] : null;
  return out;
}

function fixedTransport() {
  let active;
  const faults = [];
  const server = createServer(async(req, res) => {
    try {
      check(req.method === 'POST' && req.url === '/v1/chat/completions', 'unexpected-provider-path');
      const st = active;
      check(st && st.calls.length<st.plan.expectedRequests, 'unexpected-attempt');
      const chunks = []; let bytes = 0;
      for await(const part of req) {bytes += part.length; check(bytes<96*1024, 'fixture-body-too-large'); chunks.push(part);}
      const raw = Buffer.concat(chunks).toString('utf8'), body = JSON.parse(raw);
      check(body.model === MODEL && Array.isArray(body.messages) && body.stream === true, 'unexpected-model-frame');
      const n = st.calls.length;
      check(body.messages.some(x => x.role === 'user' && typeof x.content === 'string' && x.content.includes(st.plan.text)), 'wrong-current-input');
      const proof = structure(st.previous, body);
      const advanced = st.plan.event === 'tool' && n === 1;
      const date = displayTime(FIRST+(st.plan.minute+(advanced ? 2 : 0))*MIN);
      proof.controlled_clock = body.messages.some(row => typeof row.content === 'string' && row.content.includes('当前 '+date));
      check(proof.controlled_clock, 'fixture-clock-not-applied');
      if (st.previous) {
        const m = st.meter(raw, 'one-trusted-fixture', {messageDiff: true});
        check(m.compared && m.common_prefix_bytes <= proof.prefix_bytes && proof.prefix_bytes-m.common_prefix_bytes<128,
          'projection-and-meter-disagree');
        check(m.first_changed_message === proof.first_changed_message, 'wrong-message-index');
      } else st.meter(raw, 'one-trusted-fixture', {messageDiff: true});
      st.previous = body;
      const row = {structure: proof, wire_bytes: Buffer.byteLength(raw), outcome: 'completed'};
      st.calls.push(row);
      if (st.plan.event === 'failure') {
        row.outcome = 'failed-http';
        res.writeHead(500, {'Content-Type': 'application/json'}).end('{"error":{"message":"fixture-failure"}}');
        return;
      }
      const tool = st.plan.event === 'tool' && n === 0;
      if (tool) {
        check(body.tools?.some(t => t.function?.name === TOOL), 'read-only-fixture-tool-missing');
        await writeFile(st.clock, String(FIRST+(st.plan.minute+2)*MIN));
      }
      if (st.plan.event === 'tool' && n === 1)check(proof.tool_protocol, 'tool-result-not-replayed');
      // Uncorrelated sentinels prove the runtime parses/tallies fields, not
      // that a provider would produce these values or this latency.
      const prompt = 1000+st.plan.turn*169+n*10, hit = st.plan.phase === 'cold' || st.plan.phase === 'restart' ? 0 : Math.floor(prompt*0.89);
      const usage = {prompt_tokens: prompt, completion_tokens: tool ? 18 : 31,
        ...(st.plan.event === 'missing-usage' ? {} : {prompt_cache_hit_tokens: hit, prompt_cache_miss_tokens: prompt-hit})};
      const content = tool ? choice({reasoning_content: '本机合成只读查询。', tool_calls: [{index: 0,
        id: 'qx_bench_tool_'+st.plan.turn, type: 'function', function: {name: TOOL, arguments: '{"query":"纸舟灯"}'}}]}) :
        choice({content: st.plan.reply});
      res.writeHead(200, sse.headers).end(content+choice({}, tool ? 'tool_calls' : 'stop')+dataLine(usage)+'data: [DONE]\n\n');
    } catch (e) {faults.push(e instanceof Error && /^[a-z-]+$/u.test(e.message) ? e.message : 'fixture-protocol'); res.destroy();}
  });
  return {server, faults, select(v) {active = v;}};
}

async function pulse(url, options = {}) {
  const resp = await fetch(url, {...options, signal: AbortSignal.timeout(5000)});
  check(resp.ok, 'native-api-failed'); return resp;
}
async function native(upstream, program, root, port) {
  const data = join(root, 'data'), host = join(data, 'host'), config = join(host, 'config'), persona = join(host, 'memory', 'personas');
  const clock = join(root, CLOCK_SCRIPT), entry = join(root, 'test-entry.mjs'), stock = toJson(await readFile(join(upstream, 'config.example.json')));
  const api = 'http://127.0.0.1:'+port+'/v1';
  const route = {...stock, web: {...stock.web, password: '', host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
    diagnostics: {enabled: false}, memory: {...stock.memory, root: 'memory', history_scope: 'session', memory_mode: 'legacy'},
    providers: [{id: 'fixture', name: '闭环测试', protocol: 'openai-compatible', base_url: api, api_key: 'synthetic-no-secret'}],
    models: [{id: 'fixture', name: '固定模型', provider: 'fixture', model: MODEL, type: 'chat', context_window: 32768,
      enabled: true, parameters: {max_tokens: 192}}],
    channels: {web: {persona: 'qx', permission: 'ask'}}, model_bindings: {chat: 'fixture'},
    personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model: 'fixture', permission: 'ask'}}};
  await mkdir(config, {recursive: true}); await mkdir(persona, {recursive: true});
  await writeFile(join(data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n', {flag: 'wx'});
  await writeFile(join(config, 'config.json'), JSON.stringify(route), {flag: 'wx'});
  await writeFile(join(persona, 'qx.md'), '你是本机合成测试中的千星，交流简短自然。', {flag: 'wx'});
  await writeFile(clock, String(FIRST), {flag: 'wx'});
  await writeFile(entry, [
    'import {readFileSync} from "node:fs";',
    'const path='+JSON.stringify(clock)+';',
    'const realNow=Date.now.bind(Date);Date.now=()=>new Error().stack?.includes("at timeContext (")?Number(readFileSync(path,"utf8")):realNow();',
    'const net=globalThis.fetch;globalThis.fetch=(url,opts)=>{const u=new URL(url);if(u.origin!=='+JSON.stringify(api.replace(/\/v1$/u, ''))+'){process.stdout.write("Q12-OUTBOUND-REFUSED\\n");throw Error("fixture transport only");}return net(url,opts);};',
    'await import('+JSON.stringify(pathToFileURL(join(program.cwd, 'native-runtime', 'start.mjs')).href)+');',
  ].join('\n'), {flag: 'wx'});
  const env = {...systemEnv, HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root, QX_NATIVE_AUDIT: '1'};
  let child, exited, external = 0;
  const {WebSocket} = createRequire(join(upstream, 'package.json'))('ws');
  async function launch() {
    child = spawn(process.execPath, [entry, '--upstream', upstream, '--data', data], {env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']});
    child.stdin.on('error', () => {});
    exited = once(child, 'close'); void exited.catch(() => {});
    const url = await timed(Promise.race([exited.then(() => {throw Error('native-exited-during-startup');}), new Promise((resolve, reject) => {
      let buffer = '';
      child.stdout.setEncoding('utf8').on('data', s => {
        buffer += s;
        if (buffer.length>65_536) {reject(Error('invalid-start-frame')); return;}
        for (let i; (i = buffer.indexOf('\n')) !== -1;) {
          const line = buffer.slice(0, i); buffer = buffer.slice(i+1);
          if (line === 'Q12-OUTBOUND-REFUSED')external++;
          if (line.startsWith(READY))try {let r = JSON.parse(line.slice(READY.length));
            assert.equal(r.pid, child.pid); assert.match(r.url, /^http:\/\/127\.0\.0\.1:\d+$/u); resolve(r.url);
          } catch {reject(Error('invalid-start-frame'));}
        }
      });
    })]), 22000, 'native-start-timeout');
    const login = await pulse(url+'/api/login', {method: 'POST', headers: {Origin: url, 'Content-Type': 'application/json'}, body: '{"password":""}'});
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const session = (await (await pulse(url+'/api/session/current', {headers: {Cookie: cookie}})).json()).id;
    check(/^web_[0-9a-f]{32}$/u.test(session), 'native-private-session');
    return {url, cookie, session, WebSocket};
  }
  async function stop() {
    if (!child)return;
    if (child.exitCode === null && child.signalCode === null)child.stdin.end('stop\n');
    try {const [code] = await timed(exited, 10000, 'native-stop-timeout'); check(code === 0, 'native-stop-failed');}
    finally {if (child.exitCode === null && child.signalCode === null) {child.kill(); await timed(exited, 4000, 'native-kill-timeout');}child = null;}
  }
  async function audit(n, previousTurn, planIndex) {
    let hint;
    for (let i = 0; i<120; i++) {
      const rows = await readFile(join(data, 'request-audit.json')).then(toJson).then(v => v.rows).catch(() => []);
      const finish = rows.filter(r => r.stage === 'private-turn' && r.turn>previousTurn).at(-1);
      const outgoing = rows.filter(r => r.stage === 'provider-http-json' && r.turn === finish?.turn);
      const usage = rows.filter(r => r.stage === 'provider-usage' && r.turn === finish?.turn);
      hint = [rows.length, finish?.turn ?? 0, outgoing.length, usage.length].join('-');
      if (finish && outgoing.length >= n && usage.length >= n) {
        check(outgoing.length === n && usage.length === n && finish.rounds === n &&
          outgoing.every((post, i) => post.seq === usage[i].seq && post.round === i+1), 'native-wire-usage-not-paired');
        return {finish, usage, outgoing};
      }
      await delay(60);
    }
    throw Error('native_audit_gap:'+planIndex+':'+previousTurn+':'+n+':'+hint);
  }
  return {launch, stop, clock, audit, resetAudit: () => unlink(join(data, 'request-audit.json')), external: () => external};
}

async function wsTurn({url, cookie, session, WebSocket}, plan) {
  const ws = new WebSocket(url.replace(/^http:/u, 'ws:')+'/ws/chat', {headers: {Cookie: cookie, Origin: url}});
  ws.on('error', () => {});
  try {
    await timed(once(ws, 'open'), 5000, 'ws-open-timeout');
    const result = timed(new Promise((resolve, reject) => {
      let text = '';
      ws.on('message', raw => {try {
        const row = toJson(raw);
        if (row.type === 'chunk')text += row.text;
        else if (row.type === 'done')resolve({ok: true, match: text === plan.reply});
        else if (row.type === 'error')resolve({ok: false, match: false});
      } catch {reject(Error('bad-ws-frame'));}});
      ws.once('close', () => reject(Error('ws-closed-early')));
    }), 13000, 'ws-turn-timeout');
    ws.send(JSON.stringify({text: plan.text, session, expectedSession: session, persona: 'qx',
      clientMessageId: 'web_'+randomBytes(16).toString('hex')}));
    return await result;
  } finally {ws.terminate();}
}

async function runArm(upstream, program, root, transport, port, edge) {
  const driver = await native(upstream, program, root, port);
  let browserIndex = 0, ready, results = [], turnIndex = 0, sameSessionAfterRestart = false;
  let state = {previous: null, meter: createPrefixMeter()};
  async function execute(plan, send) {
    Object.assign(state, {plan, clock: driver.clock, calls: []});
    transport.select(state);
    await writeFile(driver.clock, String(FIRST+plan.minute*MIN));
    const t0 = performance.now();
    const visible = await send(plan);
    const elapsed = performance.now()-t0;
    check(transport.faults.length === 0, transport.faults[0] ?? 'fixture-transport');
    const success = plan.event !== 'failure';
    check(visible.ok === success && visible.match === success && state.calls.length === plan.expectedRequests, 'unexpected-chat-result:'+plan.turn+':'+Number(visible.ok)+':'+Number(visible.match)+':'+state.calls.length);
    const observed = await driver.audit(plan.expectedRequests, turnIndex, plan.turn);
    turnIndex = observed.finish.turn;
    check(observed.finish.ok === success, 'native-turn-status');
    for (let i = 0; i<observed.outgoing.length; i++)check(state.calls[i].wire_bytes === observed.outgoing[i].serializedBytes, 'native-wire-not-matched');
    const rows = state.calls.map((call, i) => maskRequest(observed.usage[i], call, i+1));
    check(rows.length>0 && (plan.turn === 1 || rows[0].structure.earlier_source_visible), 'earlier-source-not-carried');
    results.push({turn: plan.turn, phase: plan.phase, event: plan.event, expectedRequests: plan.expectedRequests, ok: success,
      original_check: visible.match, turn_ms: observed.finish.total_ms, client_ms: elapsed, requests: rows});
  }
  async function segment(plans) {
    if (!edge) {for (const p of plans)await execute(p, plan => wsTurn(ready, plan)); return;}
    await withNativeEdge({...ready, edge, profile: join(root, 'edge'+(++browserIndex)), webGL: false}, async({cdp, evaluate, expect}) => {
      await cdp('Page.navigate', {url: ready.url+'/#chat'});
      const form = "document.querySelector('#chat-form')?.onsubmit && !document.querySelector('#send')?.disabled";
      for (const plan of plans)await execute(plan, async p => {
        await expect(form);
        await evaluate("document.querySelector('#chat-input').value="+JSON.stringify(p.text)+
          ";document.querySelector('#chat-input').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#chat-form').requestSubmit();true");
        if (p.event === 'failure') {
          await expect(form+" && (document.body.innerText.includes('回复中断') || document.body.innerText.includes('fixture-failure'))");
          return {ok: false, match: false};
        }
        await expect(form+" && document.querySelector('#messages')?.textContent.includes("+JSON.stringify(p.reply)+")");
        return {ok: true, match: true};
      });
    });
  }
  try {
    ready = await driver.launch();
    const first = ready.session;
    const settings = await pulse(ready.url+'/plugins/qx-life/continuity', {method: 'POST', headers: {
      Cookie: ready.cookie, Origin: ready.url, 'Content-Type': 'application/json'}, body: JSON.stringify({action: 'setup',
      session: first, policy: {revision: 0, mode: 'native', samples: false, cache: true, lean: false}})});
    check((await settings.json()).policy.cache === true, 'native-test-cache-disabled');
    const split = workload.findIndex(v => v.phase === 'restart');
    await segment(workload.slice(0, split)); await driver.stop(); await driver.resetAudit();
    state = {previous: null, meter: createPrefixMeter()}; turnIndex = 0;
    ready = await driver.launch();
    sameSessionAfterRestart = ready.session === first;
    check(sameSessionAfterRestart, 'restart-changed-session');
    await segment(workload.slice(split)); await driver.stop();
    check(driver.external() === 0, 'unexpected-native-background-call');
    check(results.length === workload.length && results.filter(r => r.event === 'tool').every(r =>
      r.requests.length === 2 && r.requests[1].structure.tool_protocol), 'tool-chain-fixture-not-covered');
    const totals = summarizeQ12(results);
    return {commit: program.head, turns: results, sameSessionAfterRestart, totals};
  } finally {transport.select(null); await driver.stop();}
}

async function runQ12({upstream, old, newer, edge, control = false, clockRegression = false} = {}) {
  check(isAbsolute(upstream || '') && (!edge || isAbsolute(edge)), 'absolute-local-source-required');
  const source = await realpath(upstream);
  const a = await exactProgram(old), b = await exactProgram(newer);
  check(a.head === (clockRegression ? CLOCK_RED : BASE), 'wrong-archived-baseline');
  check(!(control && clockRegression), 'conflicting-comparison-modes');
  check(control || a.cwd !== b.cwd && a.head !== b.head, 'require-two-distinct-exact-revisions');
  check(!control || a.head === b.head, 'control-must-match');
  const temp = await realpath(tmpdir()), root = await mkdtemp(join(temp, 'qx-q12-ab-'));
  const net = fixedTransport();
  net.server.listen(0, '127.0.0.1'); await once(net.server, 'listening');
  try {
    const port = net.server.address().port;
    const previous = await runArm(source, a, join(root, 'old'), net, port, edge);
    const candidate = await runArm(source, b, join(root, 'new'), net, port, edge);
    check(net.faults.length === 0, 'fixture-transport-failed');
    const tool_prefix = ({turns}) => turns.filter(r => r.event === 'tool').map(r => r.requests.at(-1).structure.same_previous_message_prefix);
    if (clockRegression) {
      check(tool_prefix(previous).every(x => x === false) && tool_prefix(candidate).every(x => x === true),
        'clock-regression-did-not-reproduce');
    }
    return {schema: 'qx.q12.ab.v1', stage: 'same-route-loopback', fixed_host: HOST_SHA, fixed_workload: WORKLOAD_SHA256,
      reader: edge ? 'headless-edge' : 'native-websocket', control, clockRegression, real_provider_calls: 0, provider_receipt: null,
      synthetic: true, retained_after_restart: [previous.sameSessionAfterRestart, candidate.sameSessionAfterRestart],
      within_tool_step_unchanged: [tool_prefix(previous), tool_prefix(candidate)], previous, candidate,
      acceptance_99_percent: null};
  } finally {
    net.server.closeAllConnections(); await new Promise(r => net.server.close(r));
    const real = await realpath(root);
    check(dirname(real) === temp && real === root && /^qx-q12-ab-/u.test(basename(real)), 'unexpected-cleanup-target');
    await rm(real, {recursive: true, force: true, maxRetries: 8, retryDelay: 150});
  }
}
if (main) {
  try {
    const {values} = parseArgs({options: {upstream: {type: 'string'}, old: {type: 'string'}, new: {type: 'string'}, edge: {type: 'string'}, control: {type: 'boolean'}, 'clock-regression': {type: 'boolean'}}});
    console.log(JSON.stringify(await runQ12({upstream: values.upstream, old: values.old, newer: values.new, edge: values.edge, control: values.control, clockRegression: values['clock-regression']})));
  } catch (e) {
    const code = typeof e?.message === 'string' && /^[a-z0-9_:-]{1,64}$/u.test(e.message) ? e.message : 'q12-fixture-incomplete';
    const lines = String(e?.stack ?? '').split('\n').flatMap(line => {const v = /([^/\\]+\.mjs):(\d+):\d+/u.exec(line); return v ? [v[1]+':'+v[2]] : [];}).slice(0, 5);
    console.error(JSON.stringify({ok: false, code, debug: lines, real_provider_calls: 0})); process.exitCode = 1;
  }
}
