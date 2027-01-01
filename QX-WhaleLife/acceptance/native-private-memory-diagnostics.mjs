// Real pinned WhaleLife serializer, SSE parser and opt-in native diagnostics.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, readFile, readdir, realpath, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {HOST_SHA, openHost} from '../dialogue-study/native-frames.mjs';

const [upstream] = process.argv.slice(2);
if (!upstream)throw Error('Pass the pinned WhaleLife checkout.');
process.env.QX_RUNTIME_ROOT ??= resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temp = await realpath(tmpdir()), root = await mkdtemp(join(temp, 'qx-private-model-'));
const directory = join(root, 'diagnostics');
const controls = ['ordinary', 'other-purpose'];
const privateCases = ['private-ok', 'private-malformed', 'private-http-error'];
const cases = [...controls, ...privateCases];
const marks = Object.fromEntries(cases.map(mode => [mode, Object.fromEntries(
  ['source', 'reply', 'thought', 'toolargs', 'echo'].map(name => [name, name+'_'+randomUUID()])
)]));
const usage = {prompt_tokens: 42, completion_tokens: 5, total_tokens: 47, prompt_cache_hit_tokens: 27, prompt_cache_miss_tokens: 15};
const posts = [], errors = [], stdout = [];
const write = process.stdout.write;
const frame = value => 'data: '+JSON.stringify(value)+'\n\n';

const server = createServer(async(req, res) => {
  try {
    assert.equal(req.socket.remoteAddress, '127.0.0.1');
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/v1/chat/completions');
    let input = ''; for await(const chunk of req)input += chunk.toString();
    const body = JSON.parse(input), mode = cases[posts.length];
    assert.ok(mode, 'unexpected model request');
    const m = marks[mode];
    assert.equal(body.messages.at(-1).content, m.source);
    assert.equal(body.stream, true);
    assert.equal(body.tools, undefined, 'background lane did not enable tools');
    posts.push(mode);
    if (mode === 'private-http-error') {
      res.writeHead(422, {'content-type': 'application/json', 'x-fixture-echo': m.echo});
      return res.end(JSON.stringify({error: {message: 'synthetic rejection', echo: m.echo}}));
    }
    res.writeHead(200, {'content-type': 'text/event-stream', 'x-fixture-echo': m.echo});
    res.write(frame({choices: [{delta: {reasoning_content: m.thought}}]}));
    if (mode === 'private-malformed') {
      // A provider can still send or echo a tool delta even with no tools advertised.
      res.write(frame({choices: [{delta: {tool_calls: [{index: 0, id: 'fixture-tool',
        function: {name: 'fixture', arguments: JSON.stringify({evidence: m.toolargs})}}]}}]}));
      return res.end('data: not-json '+m.echo+'\n\n');
    }
    res.end(frame({choices: [{delta: {content: JSON.stringify({draft: m.reply})}, finish_reason: 'stop'}],
      usage: {...usage, vendor_echo: m.echo}})+'data: [DONE]\n\n');
  } catch (error) {
    errors.push(error);
    if (!res.headersSent)res.writeHead(500);
    res.end();
  }
});
let diagnostic;
try {
  await openHost(upstream); // Verify the exact upstream core digest before importing it.
  const load = name => import(pathToFileURL(join(upstream, 'core', name+'.ts')).href);
  const [{LLM}, {Diagnostics}, {Logger}] = await Promise.all([load('llm'), load('diagnostics'), load('logger')]);
  const logDir = join(root, 'logs'), logger = new Logger(logDir, {level: 'info'});
  // Keep synthetic marker values out of the reported receipt; retain native disk logging.
  process.stdout.write = (chunk, encoding, callback) => {
    stdout.push(String(chunk));
    const done = typeof encoding === 'function' ? encoding : callback;
    if (done)queueMicrotask(done);
    return true;
  };
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const provider = {id: 'probe-local', model: 'fixture-model', base_url: 'http://127.0.0.1:'+server.address().port+'/v1',
    protocol: 'openai-compatible', timeout_seconds: 5};
  diagnostic = new Diagnostics(join(root, 'app'), {enabled: true, directory}, logger, () => []);
  await diagnostic.initialize();
  assert.equal(diagnostic.enabled, true, 'native diagnostic capture really enabled');
  const llm = new LLM(logger); llm.diagnostics = diagnostic;
  const call = mode => diagnostic.run({purpose: mode}, () => llm.chat({provider, qxPromptChannel: mode === 'other-purpose' ? 'diary' : 'memory',
    privateTaskData: mode !== 'ordinary', messages: [{role: 'user', content: marks[mode].source}],
    tools: [], tool_choice: 'none', signal: AbortSignal.timeout(6_000)}));
  for (const mode of [...controls, 'private-ok']) {
    const result = await call(mode);
    assert.equal(result.finish_reason, 'stop');
    assert.equal(JSON.parse(result.text).draft, marks[mode].reply);
    assert.equal(result.reasoning_content, marks[mode].thought);
    assert.deepEqual(result.usage, {...usage, vendor_echo: marks[mode].echo});
  }
  await assert.rejects(call('private-malformed'), /无效的流式数据/u);
  await assert.rejects(call('private-http-error'), /HTTP 422/u);
  assert.equal(errors.length, 0, 'loopback caught an unexpected request');
  assert.deepEqual(posts, cases, 'one POST per action with no implicit retry');
  await diagnostic.flush();
  assert.equal(diagnostic.status().dropped_events, 0, 'diagnostic archive lacked entries');
  const dumps = await Promise.all((await readdir(directory)).filter(f => f.endsWith('.jsonl'))
    .map(f => readFile(join(directory, f), 'utf8')));
  const disk = dumps.join(''), events = disk.split('\n').filter(Boolean).map(line => JSON.parse(line));
  const forMode = (mode, kind) => events.filter(e => e.purpose === mode && e.kind === kind);
  for (const mode of controls) {
    const ordinary = forMode(mode, 'request.start');
    assert.equal(ordinary.length, 1);
    assert.equal(ordinary[0].data.body.messages[0].content, marks[mode].source);
    assert.ok(disk.includes(marks[mode].reply) && disk.includes(marks[mode].thought),
      'ordinary opted-in diagnostics stopped recording');
  }
  assert.equal(logger.fileStatus.state, 'ready');
  const logFiles = (await readdir(logDir)).filter(f => f.endsWith('.log'));
  assert.ok(logFiles.length, 'the ordinary logger did not write to disk');
  const ordinaryLogs = (await Promise.all(logFiles.map(f => readFile(join(logDir, f), 'utf8')))).join('');
  const consoleLog = stdout.join(''), webLog = logger.lines.join('\n');
  for (const mode of controls)
    assert.ok([ordinaryLogs, consoleLog, webLog].every(s => s.includes(marks[mode].echo)),
      'ordinary logs did not reach their expected sinks');
  const leaks = (text) => privateCases.flatMap(mode => Object.entries(marks[mode])
    .filter(([, value]) => text.includes(value)).map(([key]) => mode+'/'+key));
  const escaped = leaks(disk), ordinaryLeaks = leaks(ordinaryLogs);
  assert.deepEqual(escaped, [], 'private payload leaked into model diagnostics');
  assert.deepEqual(ordinaryLeaks, [], 'private payload leaked into ordinary disk logs');
  assert.deepEqual(leaks(consoleLog+webLog), [], 'private payload leaked into ordinary visible logs');
  const completionLogs = ordinaryLogs.split('\n').flatMap(line => {
    const part = line.split(' LLM 完成 ')[1];
    return part ? [JSON.parse(part).usage] : [];
  });
  assert.deepEqual(completionLogs, [...controls.map(mode => ({...usage, vendor_echo: marks[mode].echo})), usage]);
  for (const [index, mode] of privateCases.entries()) {
    const start = forMode(mode, 'request.start'), end = forMode(mode, 'request.end');
    assert.equal(start.length, 1); assert.equal(end.length, 1);
    assert.equal(start[0].data.body, undefined);
    assert.equal(start[0].data.body_omitted, 'private_memory');
    assert.equal(end[0].data.transport_started, true);
    assert.equal(end[0].data.http_status, index === 2 ? 422 : 200);
    assert.equal(end[0].data.status, index === 0 ? 'completed' : 'failed');
    if (index)assert.equal(end[0].data.error, '私有记忆请求未完成');
    assert.equal(forMode(mode, 'response.chunk').length, 0);
  }
  assert.deepEqual(forMode('private-ok', 'request.usage').at(-1)?.data.usage, usage);
  assert.deepEqual(await readdir(join(directory, 'attachments')), []);
  process.stdout.write = write;
  console.log(JSON.stringify({ok: true, syntheticOnly: true, nativeDiagnostics: true, pinnedHost: HOST_SHA, providerLoopback: true,
    posts: posts.length, privatePayloadLeaks: escaped.length,
    privateOrdinaryLogLeaks: ordinaryLeaks.length, ordinaryLogControls: controls.length, ordinaryRawCapture: true,
    terminalStatus: [200, 200, 422], failedWithoutRetry: 2, diagnosticUsage: true, ordinaryLogUsage: true}));
} finally {
  process.stdout.write = write;
  server.closeAllConnections();
  if (server.listening)await new Promise(resolve => server.close(resolve));
  if (diagnostic)await diagnostic.close();
  const target = await realpath(root);
  if (dirname(target) !== temp || !basename(target).startsWith('qx-private-model-'))
    throw Error('Unexpected fixture cleanup target.');
  await rm(target, {recursive: true, force: true});
}
