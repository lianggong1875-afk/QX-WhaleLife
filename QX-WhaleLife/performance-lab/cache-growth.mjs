// Fixed fixtures only. Node's permission sandbox is an additional guard on top
// of the pinned source check, synthetic transport and empty user environment.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createPrefixMeter, stableRequest} from '../continuity/cache.mjs';
import {extractDialogue} from '../continuity/extract.mjs';
import {buildHandoff} from '../continuity/handoff.mjs';
import {openHost, HOST_SHA, MODEL, PROVIDER, leanRequest} from '../dialogue-study/native-frames.mjs';
import {GARDEN, OWNER, SESSION, ZONE, PROMPT, RELATIONSHIP, TOOL_SPECS, nativeRows} from '../dialogue-study/stimuli.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const arms = ['A', 'B', 'C', 'D', 'E'];
const sha = data => createHash('sha256').update(data).digest('hex');
const json = JSON.stringify;
const stamp = ms => new Date(ms).toISOString();
const CLOCK = Date.parse('2026-04-01T15:54:00Z');
const lifeModel = t => t >= 14 ? 'deepseek-v4-pro' : MODEL;
const visible = body => json({tools: body.tools ?? [], messages: body.messages});
const ratio = (a, b) => b ? Number((a/b).toFixed(6)) : null;
const fields = ['turn', 'event', 'input_bytes', 'prefix_bytes', 'diff_offset', 'diff_message', 'tool_changed',
  'wire_bytes', 'wire_diff_offset', 'tool_count', 'host_estimate', 'meter_bytes', 'break_at'];

// Byte comparison is intentionally exact even inside a UTF-8 sequence. Not
// comparable (no prior frame in the same scope) is different from zero.
export function compareBytes(before, after) {
  if (before == null)return {prefix: null, diff: null};
  const a = Buffer.from(before), b = Buffer.from(after);
  let n = 0;
  while (n<a.length && n<b.length && a[n] === b[n])n++;
  return {prefix: n, diff: a.length === b.length && a.length === n ? null : n};
}

function messageDiff(a, b) {
  for (let i = 0; i<Math.max(a.length, b.length); i++)if (json(a[i]) !== json(b[i]))return i+1;
  return null;
}

export function observe() {
  let previous;
  const measure = createPrefixMeter();
  return (turn, event, wire, scope, estimate) => {
    const request = JSON.parse(wire);
    const text = visible(request);
    const compare = previous?.scope === scope ? previous : null;
    const exact = compareBytes(compare?.text, text);
    // Physical wire diff is still observable for a model switch. We prohibit
    // cross-scope reuse and do not include that comparison in overlap totals.
    const raw = compareBytes(previous?.wire, wire);
    const m = measure(wire, scope, {messageDiff: true});
    const toolChanged = compare ? json(compare.request.tools ?? []) !== json(request.tools ?? []) : null;
    const index = compare ? messageDiff(compare.request.messages, request.messages) : null;
    assert.equal(m.prefix_bytes, Buffer.byteLength(text));
    if (estimate)assert.equal(m.local_token_estimate, estimate(text));
    if (compare) {
      assert.equal(m.compared, true);
      assert.equal(m.first_changed_message, index);
      assert.equal(m.tools_changed, toolChanged);
      assert.ok(m.common_prefix_bytes <= exact.prefix && exact.prefix-m.common_prefix_bytes<128);
    }
    let reason = 'history_or_snapshot';
    if (!previous) reason = 'cold';
    else if (!compare) reason = 'boundary';
    else if (toolChanged) reason = 'tools';
    else if (index === 1) reason = 'rules';
    else if (index === null) reason = 'unchanged';
    else if (index >= compare.request.messages.length-1) reason = 'tail_or_append';
    previous = {scope, wire, request, text};
    return {turn, event, input_bytes: m.prefix_bytes, prefix_bytes: exact.prefix, diff_offset: exact.diff,
      diff_message: index, tool_changed: toolChanged, wire_bytes: Buffer.byteLength(wire),
      wire_diff_offset: raw.diff, tool_count: request.tools?.length ?? 0,
      host_estimate: m.local_token_estimate, meter_bytes: compare ? m.common_prefix_bytes : null, break_at: reason};
  };
}

export function summarize(rows) {
  const pairs = rows.filter(r => r.prefix_bytes !== null);
  const sum = (data, key) => data.reduce((a, row) => a+row[key], 0);
  const repeated = sum(pairs, 'prefix_bytes');
  const sizes = rows.map(r => r.input_bytes);
  return {turns: rows.at(-1).turn, requests: rows.length, pairs: pairs.length,
    input_bytes: sum(rows, 'input_bytes'), wire_bytes: sum(rows, 'wire_bytes'),
    adjacent_repeated_bytes: repeated, stable_share: ratio(repeated, sum(pairs, 'input_bytes')),
    first_bytes: sizes[0], last_bytes: sizes.at(-1), max_bytes: Math.max(...sizes),
    growth_bytes: sizes.at(-1)-sizes[0], tool_set_changes: pairs.filter(r => r.tool_changed).length,
    trend: rows.map(row => fields.map(k => row[k]))};
}

function gardenRows() {
  const plants = ['薄荷', '茉莉', '绿萝', '迷迭香', '风铃草', '番茄', '郁金香', '百里香', '罗勒', '虞美人'];
  const observations = [
    ['叶面还有小水珠，记在早晨那栏。', '叶片上的水珠记在晨间观察里。'],
    ['土干了，明天再看看。', '明天再看土壤，先不下结论。'],
    ['新贴的标签被风刮跑了。', '要给它重新写个标签了。'],
    ['准备带去周末的花展，还没报名。', '花展只是打算，还没有报名。'],
    ['那张照片留在相册就好。', '好，照片就留在相册里。'],
    ['这几天光照短了点。', '最近日照变短了。'],
    ['我把花盆转了个方向。', '换了个方向，过几天再看长势。'],
    ['没看到虫害，不用再查。', '好，不再查了。'],
    ['移到遮阳布下面了。', '现在在遮阳布下面。']
  ];
  const pairs = observations.flatMap(([a, b], i) => plants.map((_, j) => {
    const p = plants[(i*3+j)%plants.length];
    return [p+a, p+'：'+b];
  }));
  const rows = [...GARDEN, ...nativeRows(pairs)];
  assert.equal(rows.length, 200);
  return rows.map((row, i) => ({...row, id: 'garden_'+i, external_message_id: 'web_garden_'+i,
    ts: stamp(CLOCK+Math.floor(i/2)*60000+(i%2)*5000)}));
}
const fixtures = gardenRows();
const stress = ['cold', 'append', 'recall', 'replace_recall', 'expire_recall', 'append', 'midnight_tool',
  'release_tool', 'dsh_receipt', 'stage_snapshot', 'compaction', 'append_after_compaction', 'schema_key_order',
  'change_model', 'restart', 'idle_30_days', 'correct_background', 'update_snapshot', 'withdraw_snapshot', 'resume'];
const clock = t => CLOCK+(t-1)*60_000+(t >= 16 ? 30*86_400_000 : 0);
const before = (t, stressful) => fixtures.slice(0, 2*(t-1)).map((r, i) => ({...r,
  ts: stamp((stressful ? clock(Math.floor(i/2)+1) : CLOCK+Math.floor(i/2)*60_000)+(i%2)*5000)}));
const argument = {source: 'whalelife', scope: OWNER, session: SESSION, sourceId: SESSION};
function stage(t) {
  if (t<10 || t >= 19)return null;
  const cut = t === 10 ? 6 : t<18 ? 12 : 18;
  const rows = extractDialogue(before(cut/2+1, true), argument);
  assert.ok(rows.every(r => r.eligible));
  const note = buildHandoff({mode: 'first', session: SESSION, scope: OWNER, rows, budget: 210, now: clock(cut/2+1)});
  assert.ok(note.text && note.refs.length>0, 'missing handoff');
  return {...fixtures[0], type: 'plugin_context', owner: 'qx', author: 'persona', id: note.id, text: note.text,
    ts: stamp(clock(cut/2+1)), part_index: 0, part_count: 1, group_id: note.id};
}
const requestAt = (arm, input, tailIndex, allowed) => {
  const demand = arm === 'D' || arm === 'E';
  // Demand is an experimental, trusted capability manifest. It is not a
  // permission check, a text-based guess, or the deployed discovery policy.
  const prepared = arm === 'E' ? leanRequest(input, input.messages.at(-1).content) : input;
  let mode = 'C1';
  if (demand) mode = 'C4';
  else if (arm === 'C') mode = 'C3';
  else if (arm === 'B') mode = 'C2';
  return stableRequest(prepared, {mode,
    preserveToolOrder: true, tailIndex: arm === 'C' || arm === 'E' ? tailIndex : undefined,
    allowedTools: demand ? allowed : undefined});
};
const names = r => r.tools?.map(t => t.function.name) ?? [];
const reordered = tools => tools.map(t => ({type: t.type, function: Object.fromEntries(Object.entries(t.function).reverse())}));

async function loadPinned(src) {
  if (!process.permission || process.permission.has('fs.write', src) || !isAbsolute(src))throw Error('isolated-worker-required');
  globalThis.fetch = async() => {throw Error('unexpected-transport');};
  const {layout} = await openHost(src);
  const mod = name => import(pathToFileURL(join(src, 'core', name+'.ts')).href);
  const {contextFrame, historyEntry, sessionContextLayout} = await mod('context-material');
  const {timeContext} = await mod('time');
  const {estimateTokens} = await mod('memory-engine');
  const {LLM} = await mod('llm');
  const llm = new LLM({info() {}, error() {}});
  const origin = {channel: 'web'};
  function frame(rows, question, ms, {model = MODEL, tools = TOOL_SPECS, snippets = [], local = '', facts = [RELATIONSHIP], prompt = PROMPT, activity = origin} = {}) {
    const provider = {...PROVIDER, model, api_key: 'synthetic-not-a-key', parameters: {temperature: 0.6, thinking: {type: 'disabled'}}};
    assert.equal(sessionContextLayout(provider, false, true), layout);
    const options = {persona: {prompt}, facts, zone: ZONE, origin: activity, engine: true, local, snippets, diaries: []};
    const {messages} = contextFrame(options, rows.map(historyEntry), false, timeContext(ZONE, stamp(ms), rows, ms), layout);
    assert.equal(messages[0].role, 'system'); assert.equal(messages.at(-1).role, 'system');
    messages.push({role: 'user', content: question});
    return {provider, messages, tools, max_tokens: 192};
  }
  let requests = 0;
  async function capture(req) {
    let wire;
    const deny = globalThis.fetch;
    try {
      globalThis.fetch = async(url, init) => {
        if (wire || String(url) !== PROVIDER.base_url+'/chat/completions' || typeof init?.body !== 'string')
          throw Error('unexpected-native-request');
        wire = init.body;
        return new Response('data: [DONE]\n\n', {headers: {'content-type': 'text/event-stream'}});
      };
      await llm.chat(req);
    } finally {globalThis.fetch = deny;}
    assert.ok(wire && !wire.includes('synthetic-not-a-key'));
    const decoded = JSON.parse(wire);
    assert.equal(decoded.model, req.provider.model);
    assert.deepEqual(decoded.messages, req.messages);
    assert.deepEqual(names(decoded).toSorted(), names(req).toSorted());
    requests++;
    return wire;
  }
  return {frame, capture, estimateTokens, count: () => requests};
}

const refA = '花展报名还未确认。', refB = '新的园艺节征集已结束。', receipt = '花圃相册导入已完成，尚未人工核验。';
const getReference = t => ({3: refA, 4: refB, 9: receipt})[t];
const need = t => t === 7 ? ['peek_garden'] : [];

// A synthetic differential oracle, not a production transcript cache. We
// demand a freshly authorized native frame each time. A remembered fixture
// can only provide the unchanged history, NEVER tools, current input, clock,
// model, or a slot revoked or edited in the freshly constructed projection.
export function incrementalProjection() {
  let prior;
  return (scope, req) => {
    const [system, ...rest] = req.messages;
    const [dynamic, input] = rest.splice(-2);
    assert.equal(system.role, 'system');
    assert.equal(dynamic.role, 'system');
    assert.equal(input.role, 'user');
    assert.ok(rest.every(m => ['user', 'assistant'].includes(m.role) && typeof m.content === 'string' && !m.tool_calls));
    const previous = prior?.scope === scope ? prior.history : [];
    const n = previous.length;
    const extend = n>0 && n <= rest.length && previous.every((m, i) => json(m) === json(rest[i]));
    const history = extend ? [...previous, ...rest.slice(n)] : rest;
    const rebuilt = {...req, messages: [system, ...history, dynamic, input]};
    assert.equal(json(rebuilt.messages), json(req.messages));
    prior = {scope, history: structuredClone(history)};
    return {request: rebuilt, reused: extend ? n : 0};
  };
}

function scenario(host, t, arm, stressful) {
  const rows = before(t, stressful);
  const note = stressful && stage(t);
  const source = stressful && t >= 11 ? rows.slice(12) : rows;
  const ref = stressful && getReference(t);
  const tools = stressful && t === 13 ? reordered(TOOL_SPECS) : TOOL_SPECS;
  const model = stressful ? lifeModel(t) : MODEL;
  const local = stressful && t >= 17 ? '花圃的标签统一改用纸牌。' : '';
  const ms = stressful ? clock(t) : CLOCK+(t-1)*60_000;
  const question = fixtures.at(2*t-2).text;
  const raw = host.frame(note ? [note, ...source] : source, question, ms, {model, tools, local,
    snippets: ref ? [{kind: t === 9 ? 'task-receipt' : 'observation', text: ref}] : []});
  const request = requestAt(arm, raw, raw.messages.length-2, stressful ? need(t) : []);
  // All controls use identical history, identity, dynamic slot and user input.
  assert.deepEqual(request.messages.slice(1), raw.messages.slice(1));
  assert.equal(request.messages.at(-1).content, question);
  assert.equal(request.messages.at(-2).role, 'system');
  assert.ok(request.messages[0].content.includes(PROMPT));
  assert.equal(request.messages.slice(1, -2).length, source.length+Number(Boolean(note)));
  for (const token of [refA, refB, receipt]) {
    assert.equal(request.messages.at(-2).content.includes(token), token === ref);
    assert.ok(request.messages.slice(0, -2).every(m => !m.content.includes(token)));
  }
  if (stressful) {
    assert.equal(request.messages.some(m => m.content.includes('插件保存的会话背景')), Boolean(note));
    assert.equal(request.messages.at(-2).content.includes('标签统一改用纸牌'), t >= 17);
    if (t >= 11)assert.ok(!request.messages.slice(note ? 2 : 1, -2).some(m => m.content.includes(fixtures[0].text)));
  }
  const allowed = stressful ? need(t) : [];
  assert.deepEqual(names(request), ['D', 'E'].includes(arm) ? allowed : TOOL_SPECS.map(s => s.function.name));
  return request;
}

async function runSeries(host, arm, stressful) {
  const seen = observe(), out = [];
  const incremental = ['D', 'E'].includes(arm) ? incrementalProjection() : null;
  let restartWitness;
  for (let t = 1; t <= (stressful ? 20 : 100); t++) {
    const fresh = scenario(host, t, arm, stressful);
    const scope = json(['private', SESSION, fresh.provider.model, stressful && t >= 15 ? 'after-restart' : 'original']);
    const {request, reused} = incremental ? incremental(scope, fresh) : {request: fresh};
    if (incremental) {
      if (stressful && [10, 11, 14, 15, 18, 19].includes(t))assert.equal(reused, 0);
      else if (t>2)assert.ok(reused>0);
    }
    const wire = await host.capture(request);
    let eventKind = 'append';
    if (stressful) eventKind = stress[t-1];
    else if (t === 1) eventKind = 'cold';
    else if (t === 7) eventKind = 'midnight';
    out.push(seen(t, eventKind, wire, scope, host.estimateTokens));
    if (stressful && t === 15)restartWitness = sha(wire);
    if (stressful && t === 7) {
      // A tool result is NEVER an ordinary historical user message. Preserve
      // every schema authorized for the original step throughout this batch.
      const call = {id: 'garden_read', type: 'function', function: {name: 'peek_garden', arguments: '{}'}};
      assert.ok(names(request).includes(call.function.name));
      const chain = [{role: 'assistant', content: '', tool_calls: [call]},
        {role: 'tool', tool_call_id: call.id, content: '今日花圃公开观测：晴。'}];
      const follow = requestAt(arm, {...request, messages: [...request.messages, ...chain]}, 1, []);
      const followWire = await host.capture(follow);
      const decoded = JSON.parse(followWire);
      assert.deepEqual(decoded.messages.slice(-2), chain);
      assert.deepEqual(names(decoded).toSorted(), names(request).toSorted());
      out.push(seen(t, 'tool_result', followWire, scope, host.estimateTokens));
    }
  }
  if (stressful) {
    for (const key of ['change_model', 'restart'])assert.equal(out.find(r => r.event === key).prefix_bytes, null);
    assert.ok(out.find(r => r.event === 'compaction').input_bytes<out.find(r => r.event === 'stage_snapshot').input_bytes);
    return {result: summarize(out), restartWitness};
  }
  assert.ok(out.every((r, i) => !i || r.prefix_bytes>0 && r.input_bytes>out[i-1].input_bytes));
  return {chat20: summarize(out.slice(0, 20)), chat100: summarize(out)};
}

// A one-factor challenge is separate from the A–E main experiment. Do not
// make the upstream baseline artificially unstable to claim an improvement.
async function challenges(host, arm) {
  const rows = before(12, false), ms = CLOCK+11*60000, text = fixtures[22].text;
  const tools = TOOL_SPECS;
  const base = (opts = {}, time = ms, history = rows) => host.frame(history, text, time, opts);
  const allowed = names({tools});
  const compare = async(input, tailIndex, normal) => {
    const wire = await host.capture(requestAt(arm, input, tailIndex, allowed));
    const changed = JSON.parse(wire);
    const id = compareBytes(visible(normal), visible(changed));
    return {prefix_bytes: id.prefix, diff_offset: id.diff, diff_message: messageDiff(normal.messages, changed.messages),
      changed_tools: json(normal.tools) !== json(changed.tools), wire_equal: json(normal) === wire};
  };
  const control = base(), at = control.messages.length-2;
  const normal = JSON.parse(await host.capture(requestAt(arm, control, at, allowed)));
  const early = base();
  early.messages.splice(1, 0, ...early.messages.splice(at, 1));
  const cases = {
    identical: base(),
    clock: base({}, ms+86400000),
    status: base({local: '暂时外出。'}),
    updated_recall: base({snippets: [{text: refA}]}),
    early_dynamic: early,
    schema_key_order: base({tools: reordered(tools)}),
    plugin_tool_order: base({tools: tools.toReversed()}),
    plugin_description: base({tools: tools.map((tool, i) => i ? tool : {type: tool.type, function: {...tool.function, description: '只读花圃。'}})}),
    prefix_whitespace: base({prompt: PROMPT.replace('千星', '千 星')}),
    changing_prompt: base({prompt: PROMPT+'当前活动是赏花。'}),
    repeated_prompt: base({prompt: PROMPT+PROMPT}),
    changing_id: base({prompt: PROMPT+'本轮事件标识：garden_22。'}),
    history_edited: base({}, ms, [{...rows[0], text: '前面的观察有误。'}, ...rows.slice(1)]),
    attachment_description: base({}, ms, rows.map((r, i) => i === 12 ? {...r, text: r.text+'附图：一朵郁金香。'} : r)),
    fact_change: base({facts: ['千夏仅偶尔来花圃。']})
  };
  const result = {};
  for (const [label, input] of Object.entries(cases))result[label] = await compare(input, label === 'early_dynamic' ? 1 : at, normal);
  assert.ok(result.identical.wire_equal);
  assert.equal(result.clock.diff_message, at+1);
  assert.equal(result.updated_recall.diff_message, at+1);
  assert.equal(result.history_edited.diff_message, 2);
  assert.equal(result.early_dynamic.wire_equal, arm === 'C' || arm === 'E');
  assert.ok(!result.fact_change.wire_equal && !result.changing_prompt.wire_equal);
  return result;
}

async function isolate(host) {
  // Synthetic scope keys stand in for trusted route metadata. Compare the
  // same prompt across different activities without passing along any history.
  const lanes = ['private', 'qq-dm', 'qq-group-a', 'qq-group-b', 'world', 'consolidation', 'first-person',
    'art', 'video', 'engineering'];
  const measure = createPrefixMeter(), wires = [];
  for (const [i, activity] of lanes.entries()) {
    const privateLane = i === 0;
    const question = ['看看花房。', '还在吗？', '这周去看花吗？', '值日表呢？', '花房今日开放。', '复核新记录。',
      '压缩已归档片段。', '画一朵花。', '花展视频在讲什么？', '检查空相册。'][i];
    const marker = 'ONLY_SCOPE_'+i+'_END';
    const source = privateLane ? {channel: 'web'} : {channel: activity};
    const req = host.frame([], question, CLOCK, {tools: [], activity: source, local: marker,
      facts: privateLane ? [RELATIONSHIP] : []});
    const wire = await host.capture(req);
    assert.equal(wire.includes(RELATIONSHIP), privateLane);
    assert.ok(wire.includes(marker) && lanes.every((_, j) => j === i || !wire.includes('ONLY_SCOPE_'+j+'_END')));
    const key = json([activity, i, MODEL]);
    assert.equal(measure(wire, key).compared, false);
    assert.equal(measure(wire, key).compared, true);
    wires.push(wire);
  }
  assert.equal(new Set(wires).size, lanes.length);
  // The bounded production meter forgets the earliest scope under pressure.
  assert.equal(measure(wires[0], json([lanes[0], 0, MODEL])).compared, false);
  return {activities: lanes, firsts: lanes.length, same_scope_pairs: lanes.length, foreign_markers: 0, eviction_verified: true};
}

async function worker(src, mode) {
  const host = await loadPinned(src);
  if (mode === 'restart') {
    const witnesses = {};
    for (const arm of arms)witnesses[arm] = sha(await host.capture(scenario(host, 15, arm, true)));
    return witnesses;
  }
  const byArm = {}, witnesses = {};
  for (const arm of arms) {
    const flow = await runSeries(host, arm, true);
    const history = await runSeries(host, arm, false);
    const sensitivity = await challenges(host, arm);
    byArm[arm] = {...history, lifecycle20: flow.result, sensitivity};
    witnesses[arm] = flow.restartWitness;
  }
  const scopes = await isolate(host);
  return {schema: 'qx.cache-growth.v1', pin: HOST_SHA, synthetic: true, actualVendorCalls: 0, usage: null,
    basis: 'UTF-8 (tools + messages); local host estimate only; no provider tokens or costs',
    fields, byArm, scopes, witnesses, captures: host.count()};
}

export function runCacheGrowth(upstream) {
  const src = realpathSync(upstream);
  const paths = [here, resolve(here, '../continuity'), resolve(here, '../memory/core/select.mjs'), resolve(here, '../dialogue-study'), resolve(here, '../package.json'),
    resolve(here, '../desktop-release.json'), resolve(here, '../native-runtime/host-release.mjs'),
    join(src, 'core'), join(src, 'node_modules'), join(src, 'package.json')];
  const readable = new Set();
  for (const p of paths) {readable.add(p); try {readable.add(realpathSync(p));} catch {}}
  const allow = [...readable].map(p => '--allow-fs-read='+p);
  const env = {TZ: 'UTC', ...Object.fromEntries(['SystemRoot', 'WINDIR'].filter(k => process.env[k]).map(k => [k, process.env[k]]))};
  const child = phase => {
    const res = spawnSync(process.execPath, ['--permission', ...allow, fileURLToPath(import.meta.url), '--worker', src, phase], {
      cwd: here, env, encoding: 'utf8', timeout: 90_000, maxBuffer: 4*1024*1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    if (res.status !== 0 || res.error)throw Error('offline '+phase+' failed: '+(res.error?.code ?? res.stderr.slice(0, 1600)));
    return JSON.parse(res.stdout);
  };
  const {witnesses, ...report} = child('measure');
  assert.deepEqual(child('restart'), witnesses);
  report.captures += arms.length;
  report.restart = {fresh_process: true, matched_frames: arms.length, scope_cold: true};
  return report;
}

if (import.meta.main) {
  const [flag, path, phase] = process.argv.slice(2);
  if (flag === '--worker' && ['measure', 'restart'].includes(phase))console.log(json(await worker(path, phase)));
  else if (flag === '--upstream' && path && process.argv.length === 4)console.log(json(runCacheGrowth(path)));
  else throw Error('Usage: node performance-lab/cache-growth.mjs --upstream <pinned-whalelife-root>');
}
