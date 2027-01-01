// Default is offline. This compares frozen synthetic final requests, not a live memory lifecycle.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {request} from 'node:http';
import {anchorBaseline, anchorHost, captureSchema, cases, sha256} from './semantic-matrix.mjs';

const [file, mode = '--plan', endpoint, model, count, repeat = '1', seed = 'qx-semantic-v1', ...extra] = process.argv.slice(2);
assert(file && !extra.length && ['--plan', '--send'].includes(mode) &&
 (mode === '--send' || endpoint === undefined),
 'node acceptance/semantic-replay.mjs <synthetic.json> [--plan | --send http://127.0.0.1:PORT/v1/chat/completions MODEL MAX_CALLS [REPEATS [SEED]]]');
const root = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/u, ''));
assert.equal(root.schema, captureSchema); assert.equal(root.sourcePin, anchorBaseline); assert.equal(root.hostPin, anchorHost);
assert(root.candidatePin === null || /^[a-f0-9]{40}$/u.test(root.candidatePin));
const integer = x => Number.isSafeInteger(Number(x)) && String(Number(x)) === x ? Number(x) : 0;
const repeats = integer(repeat);
assert(repeats >= 1 && repeats <= 4);
const groups = ['A', 'B', 'C', 'D', 'E0', 'E', 'F', 'G', 'H'];
assert.deepEqual(root.groups.map(g => g.layer), groups, 'use an intact matrix capture');
const present = root.groups.filter(g => g.synthetic === true);
assert.deepEqual(present.map(g => g.layer), root.candidatePin ? groups : groups.slice(0, -1));
const labels = cases.map(([id,, input, expect]) => [id, input, expect]);
for (const g of present) {
 assert.deepEqual(g.cases.map(c => [c.id, c.input, c.expected]), labels, 'fixed synthetic questions only');
 for (const c of g.cases) {
  const bytes = Buffer.from(JSON.stringify(c.request));
  assert.equal(sha256(bytes), c.sha256);
  assert.equal(bytes.length, c.bytes);
  assert.equal(c.request.model, 'audit-compat');
  assert.equal(c.request.temperature, 0.1);
  assert.equal(c.request.messages.at(-1)?.role, 'user');
  assert.equal(c.request.messages.at(-1)?.content, c.input);
  assert(c.request.messages.every(m => typeof m.content === 'string' && ['system', 'assistant', 'user', 'tool'].includes(m.role)),
    'only the text-dialogue fixtures may be replayed');
 }
}
const jobs = [];
for (let round = 1; round <= repeats; round++)for (const [id] of cases) {
 jobs.push(...present.map(g => {
  const shot = g.cases.find(c => c.id === id);
  const blind = sha256(JSON.stringify([seed, round, g.layer, id])).slice(0, 16);
  return {group: g.layer, round, case: id, blind, shot};
 }).sort((a, b) => a.blind.localeCompare(b.blind)));
}
const plan = {baseline: root.sourcePin, candidate: root.candidatePin, host: root.hostPin,
 conditions: present.map(g => ({layer: g.layer, governance: g.governance})),
 pending: root.groups.filter(g => !present.includes(g)).map(g => g.layer), repeat: repeats, plannedMaximum: jobs.length,
 toolExecution: false, billing: 'unknown'};
if (mode === '--plan') {
 console.log(JSON.stringify({...plan, ok: true, attempted: 0, network: 'none'}, null, 2));
} else {
 const url = new URL(endpoint);
 assert.equal(url.href, endpoint, 'use the canonical decimal IPv4 loopback URL');
 assert(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && url.pathname === '/v1/chat/completions' &&
   !url.username && !url.password && !url.search && !url.hash, 'only the explicitly named operator-controlled loopback gateway is allowed');
 assert(typeof model === 'string' && /^[\w.-]{1,100}(?:\/[\w.-]{1,100})?$/u.test(model), 'provide one fixed model name');
 const limit = integer(count);
 assert(limit>0 && limit <= 160 && limit <= jobs.length, 'choose a positive request cap within the studied matrix');
 const observed = [], gradeKey = [];
 for (const job of jobs.slice(0, limit)) {
  const result = await replay(url, model, job);
  observed.push(result);
  gradeKey.push({blind: job.blind, group: job.group, round: job.round, case: job.case, expected: job.shot.expected, captureSha256: job.shot.sha256});
  if (result.error)break;
 }
 const ok = observed.length === limit && !observed.some(x => x.error);
 console.log(JSON.stringify({...plan, ok, operatorInitiated: true, requestCap: limit, attempted: observed.length,
   usageCoverage: observed.filter(x => x.usage?.input != null).length, observed, gradeKey}, null, 2));
 if (!ok)process.exitCode = 1;
}

function valid(n) {return Number.isSafeInteger(n) && n >= 0 ? n : null;}
function usageOf(v) {
 const input = valid(v.prompt_tokens), output = valid(v.completion_tokens);
 const hit = valid(v.prompt_cache_hit_tokens ?? v.prompt_tokens_details?.cached_tokens);
 const explicit = valid(v.prompt_cache_miss_tokens);
 const miss = explicit ?? (input !== null && hit !== null && hit <= input ? input-hit : null);
 const coherent = input !== null && hit !== null && miss !== null && hit+miss === input;
 return {input, output, cacheHit: coherent ? hit : null, cacheMiss: coherent ? miss : null};
}
function eventStream(url, body, signal) {
 // New single connection, one POST, and no automatic redirects or retry.
 return new Promise((ok, fail) => {
  const req = request(url, {method: 'POST', agent: false, signal, headers: {
    'content-type': 'application/json', 'content-length': Buffer.byteLength(body)}}, ok);
  req.once('error', fail);
  req.end(body);
 });
}
async function replay(url, model, {blind, shot}) {
 const {max_completion_tokens:ignored, ...captured} = shot.request;
 const body = JSON.stringify({...captured, model, stream: true, stream_options: {include_usage: true}, temperature: 0.1, max_tokens: 256});
 const line = {blind, question: shot.input, status: null, gatewayReportedModel: null, answer: '', finishReason: null,
  toolRequested: false, usage: null, firstTextMs: null, totalMs: null, outboundBytes: Buffer.byteLength(body), sha256: sha256(body)};
 const start = performance.now(), signal = AbortSignal.timeout(60_000);
 let res;
 try {
  res = await eventStream(url, body, signal); line.status = res.statusCode;
  if (line.status !== 200) {line.error = 'gateway-http'; return line;}
  assert.match(res.headers['content-type'] ?? '', /^text\/event-stream\b/iu);
  let used = 0, tail = '', done = false, disagrees = false; const decoder = new TextDecoder('utf-8', {fatal: true});
  function row(raw) {
   if (!raw.startsWith('data:'))return;
   const data = raw.slice(5).trim();
   if (data === '[DONE]') {done = true; return;}
   if (!data)return;
   const frame = JSON.parse(data);
   assert(!frame.error, 'gateway emitted error');
   const reported = frame.model;
   if (typeof reported === 'string' && /^[\w./-]{1,160}$/u.test(reported)) {
    if (line.gatewayReportedModel && line.gatewayReportedModel !== reported)disagrees = true;
    line.gatewayReportedModel = reported;
   }
   if (frame.usage)line.usage = usageOf(frame.usage);
   const choice = frame.choices?.[0], delta = choice?.delta;
   if (delta?.tool_calls?.length)line.toolRequested = true;
   if (typeof delta?.content === 'string' && delta.content) {
    line.firstTextMs ??= Math.round(performance.now()-start); line.answer += delta.content;
   }
   if (typeof choice?.finish_reason === 'string')line.finishReason = choice.finish_reason;
  }
  for await(const part of res) {
   used += part.byteLength; assert(used <= 1_048_576, 'oversized response');
   const lines = (tail+decoder.decode(part, {stream: true})).split('\n'); tail = lines.pop() ?? '';
   for (const raw of lines)row(raw);
  }
  row(tail+decoder.decode());
  if (disagrees)line.gatewayReportedModel = null;
  if (!done || !line.finishReason || line.finishReason === 'length' || (!line.answer.trim() && !line.toolRequested))line.error = 'gateway-incomplete';
 } catch {line.error = signal.aborted ? 'deadline' : 'transport-or-protocol';}
 finally {res?.destroy(); line.totalMs = Math.round(performance.now()-start);}
 return line;
}
