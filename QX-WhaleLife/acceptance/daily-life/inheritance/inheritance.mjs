#!/usr/bin/env node
// Real desktop API and WS/provider round-trip, entirely synthetic.
// node inheritance.mjs <absolute QX-WhaleLife> <absolute paired host> <new output directory>
import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {makeFixture, marker as m, sha} from './inheritance-fixture.mjs';

const inputs = process.argv.slice(2);
assert.equal(inputs.length, 3, 'usage: node inheritance.mjs <absolute QX product> <absolute paired host> <new output dir>');
assert.ok(inputs.every(isAbsolute));
const [product, upstream] = await Promise.all(inputs.slice(0, 2).map(path => realpath(path)));
const output = inputs[2];
const rev = root => execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
const release = JSON.parse(await readFile(join(product, 'desktop-release.json'), 'utf8'));
assert.equal(rev(upstream), release.whaleLifeCommit, 'incorrect paired host');
const {WebSocket} = createRequire(join(upstream, 'package.json'))('ws');
const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
const fx = makeFixture();
await mkdir(output);
const stage = await mkdtemp(join(await realpath(tmpdir()), 'qx-migration-acceptance-'));
const data = join(stage, 'data'), hostDir = join(data, 'host');
const report = {product: rev(product), host: rev(upstream), fixture: fx.counts, synthetic: true, external: 0, paid: 0,
  finalNaturalAnswer: 'not independently testable with scripted provider', stages: {}, turns: [], defects: []};
const wire = [];
const launchAt = performance.now();
let posts = 0;
let active = null, child, url, cookie, exit, session, phase = 'fixture', artId;
const modelA = 'fixture-migrate-a', modelB = 'fixture-migrate-b';
const reportedA = 'fixture-reported-a', reportedB = 'fixture-reported-b';
const bounded = (promise, n, label) => Promise.race([promise, delay(n, undefined, {ref: false}).then(() => {throw Error(label+' timed out');})]);
const sse = (model, delta, finish_reason = null) => 'data: '+JSON.stringify({model, choices: [{index: 0, delta, finish_reason}]})+'\n\n';
const complete = (res, model, text) => res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(sse(model, {content: text})+sse(model, {}, 'stop')+'data: [DONE]\n\n');
const print = x => typeof x === 'string' ? x : JSON.stringify(x);
function dialogueModelFact(messages) {
  const frame = messages.find(m => m.role === 'system' && String(m.content).startsWith('【本次对话运行事实】'));
  return frame ? JSON.parse(frame.content.split('\n').at(-1)) : null;
}
function distinctData(values, key) {
  const out = [];
  function scan(v) {
    if (typeof v === 'string') {
      if (!v.startsWith('{') && !v.startsWith('['))return;
      let x; try {x = JSON.parse(v);} catch {return;}scan(x); return;
    }
    if (v == null || typeof v !== 'object')return;
    for (const [k, vv] of Object.entries(v)) {if (k === key)out.push(vv); else scan(vv);}
  }
  for (const v of values)scan(v);
  return out;
}
const server = createServer(async(req, res) => {
  try {
    assert.equal(req.socket.remoteAddress, '127.0.0.1');
    if (req.method === 'GET' && req.url === '/coopanion/status')return res.writeHead(404).end();
    if (req.method === 'GET' && req.url === '/v1/models')return res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({object: 'list',
      data: [modelA, modelB].map(id => ({id, object: 'model'}))}));
    assert.equal(req.method, 'POST'); assert.equal(req.url, '/v1/chat/completions');
    posts++;
    const chunks = [];
    for await(const part of req)chunks.push(part);
    const body = JSON.parse(Buffer.concat(chunks));
    const turn = active;
    assert.ok(turn, 'unexpected provider call outside WS turn');
    assert.ok([modelA, modelB].includes(body.model));
    const reported = body.model === modelA ? reportedA : reportedB;
    assert.equal(body.stream, true);
    const messages = body.messages;
    assert.equal(messages.findLast(v => v.role === 'user')?.content, turn.ask, 'unexpected current user input');
    const lastUser = messages.findLastIndex(v => v.role === 'user');
    const receipt = messages.slice(lastUser+1).filter(v => v.role === 'tool').map(v => v.content);
    const names = (body.tools ?? []).map(t => t.function.name);
    const row = {turn: turn.id, model: body.model, reported, first: receipt.length === 0, messages, tools: names};
    wire.push(row); turn.provider++;
    if (receipt.length === 0) {
      turn.offered = names.includes('qx_read_local_memory');
      turn.model = body.model;
      turn.modelFact = dialogueModelFact(messages);
      const frame = JSON.stringify(messages.slice(0, lastUser));
      turn.history = {identity: frame.includes(m.identity), relation: frame.includes(m.relation),
        wakeNote: frame.includes(m.wake), engineering: frame.includes(m.engineering),
        letterBodies: [1, 2].some(i => frame.includes('MIG_LETTER'+i+'_HEAD') || frame.includes(m.letters[i-1])),
        handoff: frame.includes('旧对话交接'), firstWarmupOriginal: messages.some(v => v.role === 'user' && v.content === warmup[0])};
      if (turn.calls.length && turn.offered) {
        const calls = turn.calls.map((args, index) => ({index, id: 'call_'+randomUUID(), type: 'function',
          function: {name: 'qx_read_local_memory', arguments: JSON.stringify(args)}}));
        return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(sse(reported, {tool_calls: calls})+sse(reported, {}, 'tool_calls')+'data: [DONE]\n\n');
      }
      return complete(res, reported, turn.seed ? '我也想起了那扇靠海的窗。'+('隔着窗听见潮声，远处的灯忽明忽暗。'.repeat(16)) : '合成回复 '+turn.id);
    }
    turn.receipts = receipt;
    turn.result = {callCount: receipt.length, markerHits: turn.expect.filter(v => JSON.stringify(receipt).includes(v)),
      forbidden: turn.forbid.filter(v => JSON.stringify(receipt).includes(v)),
      markersByReceipt: receipt.map(item => turn.expect.filter(v => print(item).includes(v))),
      letterPages: distinctData(receipt, '信件原文').map(t => ({sha: sha(t), points: [...t].length})),
      resultHashes: receipt.map(t => sha(print(t)))};
    const success = turn.result.markerHits.length === turn.expect.length && !turn.result.forbidden.length;
    return complete(res, reported, '合成回执 '+turn.id+'：'+(success ? '找到约定证据。' : '没有拿全约定证据。'));
  } catch (e) {
    if (active)active.fixtureError = String(e?.message ?? e);
    if (!res.headersSent)res.writeHead(500); res.end();
  }
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');

const gitPath = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC)$/iu.test(key)));
async function start() {
  let stderr = '';
  child = spawn(process.execPath, [join(product, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data], {
    cwd: product, env: {...gitPath, HOME: data, USERPROFILE: data, APPDATA: data, LOCALAPPDATA: data, TMP: stage, TEMP: stage, TMPDIR: stage},
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.on('error', () => {});
  exit = once(child, 'exit'); void exit.catch(() => {});
  child.stderr.setEncoding('utf8').on('data', text => {stderr = (stderr+text).slice(-3000);});
  const before = performance.now();
  url = await bounded(new Promise((ok, fail) => {
    let buf = '', ready = false;
    child.stdout.setEncoding('utf8').on('data', text => {
      if (ready)return;
      buf += text;
      const line = buf.split('\n').slice(0, -1).find(x => x.startsWith('QX-NATIVE-READY '));
      if (line) {ready = true; ok(JSON.parse(line.slice(16)).url);}
    });
    exit.then(() => fail(Error('host stopped before ready: '+stderr)), fail);
  }), 30_000, 'desktop ready');
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u);
  const login = await fetch(url+'/api/login', {method: 'POST', headers: {Origin: url, 'Content-Type': 'application/json'}, body: '{"password":""}'});
  assert.equal(login.status, 200); cookie = login.headers.get('set-cookie').split(';', 1)[0];
  return Math.round(performance.now()-before);
}
async function stop() {
  if (!child)return;
  if (child.exitCode == null && child.signalCode == null)child.stdin.end('stop\n');
  try {assert.equal((await bounded(exit, 18_000, 'host exit'))[0], 0);}
  finally {
    if (child.exitCode == null && child.signalCode == null) {child.kill(); await bounded(exit, 4000, 'forced exit').catch(() => {});}
    child = null;
  }
}
async function api(path, payload, status = 200) {
  const headers = {Cookie: cookie, Origin: url, ...(payload === undefined ? {} : {'Content-Type': 'application/json'})};
  const res = await fetch(url+path, {headers, method: payload === undefined ? 'GET' : 'POST', body: payload === undefined ? undefined : JSON.stringify(payload),
    redirect: 'error', signal: AbortSignal.timeout(8000)});
  const json = await res.json();
  assert.equal(res.status, status, path+' '+(payload?.action ?? '')+' '+JSON.stringify(json).slice(0, 500));
  return json;
}
const plugin = '/plugins/qx-life';
const priv = (action, args = {}) => api(plugin+'/private', {action, ...(action === 'read' && !session ? {} : {session}), ...args});
const assets = (action, args = {}) => api(plugin+'/assets-state', {action, session, ...args});
const gallery = (action, args = {}) => api(plugin+'/gallery', {action, session, ...args});
const continuity = (action, args = {}) => api(plugin+'/continuity', {action, session, ...args});

async function archive() {
  const {batchId} = await assets('begin', {sourceId: '合成灯塔湾搬家'});
  const ids = [];
  for (const {name, bytes} of fx.assets) {
    const r = await fetch(url+plugin+'/assets-file', {method: 'POST', redirect: 'error',
      headers: {Cookie: cookie, Origin: url, 'Content-Type': 'application/octet-stream', 'X-QX-SESSION': session, 'X-QX-BATCH': batchId, 'X-QX-NAME': encodeURIComponent(name)}, body: bytes});
    const v = await r.json(); assert.equal(r.status, 200, name); assert.equal(v.ok, true, name+' '+JSON.stringify(v)); ids.push(v.item.id);
  }
  const sealed = await assets('seal', {batchId, ids});
  assert.equal(sealed.summary.count, fx.assets.length); assert.deepEqual(sealed.skipped, []);
  const confirm = () => assets('confirm', {batchId, digest: sealed.digest, ids, confirmed: true});
  const {receipt} = await confirm();
  assert.equal(receipt.verified, true); assert.equal(receipt.imported, fx.assets.length);
  assert.deepEqual((await confirm()).receipt, receipt);
  for (const {name, kind} of [...fx.assets].reverse().filter(x => ['letter', 'diary', 'thought', 'wish'].includes(x.kind))) {
    const {id} = sealed.items.find(v => v.name === name);
    const res = await assets('inherit', {change: {id, kind, batchId, confirm: true}});
    assert.equal(res.item.assetId, id); assert.equal(res.item.status, 'reference');
    if (kind === 'letter')await delay(4);
  }
  return {stored: receipt.imported, verified: receipt.verified, replaySameReceipt: true, initialHashesMatch:
    sealed.items.filter(x => x.kind === 'image').every(x => x.hash === sha(fx.assets.find(f => f.name === x.name).bytes))};
}

async function inventory() {
  const db = await priv('read', {view: 'memory'});
  const world = (await assets('world')).world;
  const text = await assets('notebookSources', {query: {limit: 100}});
  const notes = {};
  for (const kind of ['letter', 'diary', 'thought', 'wish'])notes[kind] = await assets('notebook', {query: {kind, limit: 50}});
  const artworks = await gallery('list', {query: {collection: 'featured', kind: 'image', limit: 24}});
  artId = artworks.items.find(x => x.title === '潮汐画作24')?.id;
  assert.ok(artId);
  const art = (await gallery('get', {id: artId})).item;
  const artFile = await fetch(url+plugin+'/gallery', {method: 'POST', headers: {Cookie: cookie, Origin: url, 'Content-Type': 'application/json'},
    body: JSON.stringify({action: 'media', session, id: artId, ref: art.ref})});
  assert.equal(artFile.status, 200);
  const wiki = await api(plugin+'/starmap/data.json?world='+world.worldId);
  const shown = wiki.wiki.find(x => x.text.includes(m.wiki)) ?? wiki.wiki[0];
  const exact = await api(plugin+'/starmap/read.json?world='+world.worldId+'&ref='+shown.ref);
  const wikiSources = text.items.filter(x => x.name.includes('/认识/')).length;
  const wake = wiki.notes.some(x => x.text.includes(m.wake));
  const result = {active: db.memory.active, total: db.memory.total, wikiSources, wikiListed: wiki.wiki.length, wikiTruncated: wiki.truncated,
    wikiOriginalReadable: exact.content.includes('MIG_WIKI_'), worldDiaryDates: world.diaries.length, archivedPlans: world.life.plans.length,
    archivedPlansActuallyScheduled: world.life.plans.filter(x => x.scheduled).length, cottage: {seed: world.cottage.seed, at: world.cottage.at, crop: world.cottage.crop?.name},
    notebook: Object.fromEntries(Object.entries(notes).map(([k, v]) => [k, v.total])),
    lettersExactlyMatch: notes.letter.items.every((item, i) => item.body === fx.letters[i].bytes.toString()),
    artworks: artworks.total, pictureBytesMatch: sha(Buffer.from(await artFile.arrayBuffer())) === artId,
    artworkDescription: art.description.includes(m.art), wakeNoteArchived: wake,
    oldEngineeringArchiveExists: JSON.stringify(wiki.persona.traits).includes(m.engineering)};
  assert.equal(result.total, fx.counts.longTerm+fx.counts.unfinishedPromises);
  assert.equal(result.active, result.total-1);
  assert.equal(wikiSources, 41); assert.equal(result.worldDiaryDates, 16);
  assert.deepEqual(result.notebook, {letter: 2, diary: 16, thought: 6, wish: 2});
  assert.equal(result.artworks, 24); assert.equal(result.cottage.seed, 146925);
  return result;
}
const warmup = [
  '早上我把蓝窗帘拉开了，屋里晒进来一小片阳光，慢慢就醒了。今天想早点出去走走。',
  '桌边有一枝蜡梅，昨天晚上选了个淡蓝的瓶子给它，闻起来像冬天的风。',
  '昨晚你说起的那座灯塔，我后来想了好久，觉得还是冬天去海边最安静。',
  '中午还是吃茶点吧，懒得再做别的。窗台上有晒干的橘皮，等会儿拿来泡水。',
  '我沿小径走到了房子后面，发现门前的小松鼠又把昨天那颗松果挪走了。',
  '傍晚想画两笔海面，不一定画完，就是想把那天的颜色记下来。',
  '今天回来得早，鞋边沾了些细沙。我先把桌上的小灯点亮，等天完全黑。',
  '好晚了我把借来的书放在门边怕明早忘带。今天挺开心的，明天见。',
];
const page = (ordinal, page) => ({view: 'letter', ordinal, page});
async function talk(id, ask, calls = [], expect = [], forbid = [], seed = false) {
  assert.equal(active, null);
  const t = {id, ask, calls, expect, forbid, seed, provider: 0, authFrames: 0};
  const started = performance.now();
  const ws = new WebSocket(url.replace(/^http:/u, 'ws:')+'/ws/chat', {headers: {Cookie: cookie, Origin: url}});
  ws.on('error', () => {});
  active = t;
  let answer = '';
  try {
    await bounded(once(ws, 'open'), 8000, 'ws open');
    const done = new Promise((good, bad) => {
      ws.on('message', raw => {
        const v = JSON.parse(String(raw));
        if (v.type === 'chunk' && typeof v.text === 'string')answer += v.text;
        else if (v.type === 'done')good();
        else if (v.type === 'error')bad(Error(v.message ?? v.error ?? 'turn error'));
        else if (/permission|approve/iu.test(v.type ?? ''))t.authFrames++;
      });
      ws.once('close', () => bad(Error('closed before done')));
    });
    ws.send(JSON.stringify({text: ask, session, expectedSession: session, persona: 'qx', clientMessageId: 'web_'+randomUUID().replaceAll('-', '')}));
    await bounded(done, 25_000, id);
  } catch (e) {t.turnError = String(e?.message ?? e);}
  finally {active = null; ws.terminate();}
  const {receipts, seed:_seed, expect:expected, forbid:forbidden, ...trace} = t;
  const summary = {...trace, expected, forbidden, answerNonempty: answer.trim().length>0, fixtureAnswer: answer.includes('合成回执 '+id),
    startMs: Math.round(started-launchAt), ms: Math.round(performance.now()-started), result: t.result ?? null};
  report.turns.push(summary);
  return {summary, receipts: receipts ?? []};
}
async function personaSwitch() {
  const person = await api('/api/persona?id=qx');
  const config = await api('/api/model-config');
  const changed = await api('/api/persona/config', {id: 'qx', name: '千星', model: modelB, prompt: person.prompt,
    revision: person.revision, configRevision: config.revision, activate: false});
  assert.equal(changed.persona.model, modelB);
}
function defect(id, level, scenario, expected, actual, locations) {
  report.defects.push({id, level, scenario, expected, actual, locations, evidence: 'S4'});
}
function classifyTurns() {
  for (const row of report.turns.filter(r => !r.id.startsWith('warm') && r.id !== 'switch-warm')) {
    if (row.turnError || !row.answerNonempty)defect('INHERIT-TURN-'+row.id, 'P1', row.ask, '一轮结束且有正文', row.turnError ?? '空正文', ['WhaleLife/core/session.ts']);
    else if (row.id === 'just-imported' || row.id === 'self') continue; // One stale-view finding, not one defect per read.
    else if (row.calls.length && (!row.offered || row.expected.length !== row.result?.markerHits.length || row.result?.forbidden.length))
      defect('INHERIT-READ-'+row.id, 'P1', row.ask, '工具在正确作用域返回合成资产或拒绝无效资料',
        {offered: row.offered, result: row.result, expected: row.expected, forbidden: row.forbidden}, ['native-life/private-tools.mjs', 'native-life/private-context.mjs', 'continuity/hippocampus-query.mjs']);
  }
}
try {
  await mkdir(join(hostDir, 'config'), {recursive: true}); await mkdir(join(hostDir, 'memory', 'personas'), {recursive: true});
  const models = [modelA, modelB].map(id => ({id, name: id, type: 'chat', model: id, provider: 'fixture', enabled: true, context_window: 32768, parameters: {temperature: 0}}));
  const config = {...stock, web: {...stock.web, host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
    diagnostics: {enabled: false}, memory: {...stock.memory, root: 'memory', history_scope: 'session', diary_enabled: false},
    providers: [{id: 'fixture', name: '测试用合成服务', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+server.address().port+'/v1', api_key: 'fixture-only'}],
    models, model_bindings: {chat: modelA}, personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model: modelA, permission: 'ask'}},
    channels: {web: {persona: 'qx', permission: 'ask'}}};
  await writeFile(join(data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
  await writeFile(join(hostDir, 'config', 'config.json'), JSON.stringify(config));
  await writeFile(join(hostDir, 'memory', 'personas', 'qx.md'), '我是千星。和千夏自然地聊窗外和生活。\n');

  phase = 'first-launch'; report.stages.startMs = await start();
  const initial = await priv('read'); session = initial.session; assert.match(session, /^web_[a-f0-9]{32}$/u);
  const context = await api('/api/session/context?id='+session);
  await api('/api/session/context', {id: session, context: {...context.policy, history_enabled: true, diary_enabled: false, memory_mode: 'full'}});
  assert.equal((await continuity('setFullFirst', {enabled: true})).fullFirst, true);
  phase = 'real-import';
  const beforeImport = await talk('before-import', '导入旧资料之前，这里能看到什么自我认识？', [{view: 'self'}], [], [m.identity, m.relation]);
  const preview = await priv('preview', {files: fx.memoryFiles});
  const result = await priv('import', {previewId: preview.previewId});
  assert.equal(result.inserted, 43); assert.equal(result.verified, true);
  const replay = await priv('preview', {files: fx.memoryFiles});
  assert.equal((await priv('import', {previewId: replay.previewId})).inserted, 0);
  report.stages.memoryImport = {inserted: result.inserted, verified: result.verified, replayInserted: 0,
    engineeringFiltered: preview.skipped.length, warnings: preview.warnings.length};
  const afterImport = await talk('just-imported', '刚导入以后，你能看到身份和关系原文了吗', [{view: 'self'}], [m.identity, m.relation]);
  report.stages.assetsImport = await archive();
  report.stages.before = await inventory();
  const expired = await priv('search', {query: '青梅'});
  assert.equal(expired.results.find(r => r.text.includes(m.expired))?.status, 'expired');
  report.stages.expiredMaterial = {exists: true, status: 'expired'};
  phase = 'chat';
  for (const [i, q] of warmup.entries())await talk('warm'+i, q, [], [], [], true);
  const withinTTL = await talk('self', '你还记得自己是谁吗', [{view: 'self'}], [m.identity, m.relation], [m.engineering]);
  await talk('origin', '你记得我们以前在哪里生活吗', [{query: '灯塔湾', period: 'history'}], [m.home], [m.engineering]);
  await talk('original-after-handoff', '想看蓝窗帘这件事我最初是怎么说的，能找一下原话吗',
    [{query: '原话：蓝窗帘'}], [warmup[0]]);
  await talk('shelf', '你还记得你给自己写过信吗', [{view: 'letters'}], ['已保存封数'], [...m.letters]);
  const heads = await talk('open', '你自己去看看吧', [page(1, 1), page(2, 1)], ['MIG_LETTER1_HEAD', 'MIG_LETTER2_HEAD']);
  await talk('follow', '现在能看见了吗', [{view: 'letters'}], ['已保存封数'], [...m.letters]);
  const tails = await talk('tails', '第二封信最后写了什么', [page(2, 2), page(1, 2)], [...m.letters]);
  const headPages = distinctData(heads.receipts, '信件原文'), tailPages = distinctData(tails.receipts, '信件原文');
  report.stages.wholeLetters = fx.letters.map(file => headPages.some(head => tailPages.some(tail => head+tail === file.bytes.toString())));
  await talk('preference', '你以前最喜欢做什么', [{query: '烘焙海盐茶点', period: 'history'}], [m.favorite]);
  await talk('unfinished', '我们还有什么没做完的事情', [{query: '我们未完成的约定', limit: 5}], [m.appointment]);
  await talk('latest-art', '你记得上一次画的画吗', [{view: 'artwork', id: artId}], [m.art]);
  await talk('old-self', '以前的你和现在有什么区别', [{query: '竖琴', period: 'history'}], [m.oldSelf]);
  await talk('diary', '2026-01-16 那篇旧日记里写了什么', [{view: 'diary', query: '2026-01-16'}, {view: 'notebook', query: '日记', limit: 16}], [m.diaries]);
  await talk('expired', '不翻历史的话，现在还保留青梅作为临时口味吗', [{query: '青梅', period: 'current'}], [], [m.expired]);
  await priv('lifePermission', {permission: 'workspace'});
  await talk('workspace-letter', '看看千星自己信匣中第二封信的末页', [page(2, 2)], [m.letters[1]]);
  await priv('lifePermission', {permission: 'full'});
  phase = 'live-model-switch'; await personaSwitch();
  const {summary:pending} = await talk('switch-warm', '我重新坐到窗边了。');
  const {summary:known, receipts:modelReceipts} = await talk('models', '你知道你刚才换模型了吗', [{view: 'models'}], ['历史模型', '请求']);
  await talk('after-switch-memory', '换了以后还找得到灯塔湾的生活吗', [{query: '灯塔湾', period: 'history'}], [m.home]);
  // Observe expiration in the same process; a restart alone cannot prove when a stale projection resolves.
  const beforeReadComplete = beforeImport.summary.startMs+beforeImport.summary.ms;
  await delay(Math.max(0, 15_500-(performance.now()-launchAt-beforeReadComplete)));
  const afterTTL = await talk('after-ttl-self', '现在还是同一进程，不重启，能读到自己的旧身份和关系吗', [{view: 'self'}], [m.identity, m.relation]);
  await stop();
  phase = 'cold-restart'; report.stages.restartMs = await start();
  assert.equal((await priv('read')).session, session);
  report.stages.after = await inventory();
  report.stages.persisted = JSON.stringify(report.stages.before) === JSON.stringify(report.stages.after);
  const afterRestart = await talk('restart-self', '重新打开了，你还知道自己是谁吗', [{view: 'self'}], [m.identity, m.relation]);
  await talk('restart-memory', '刚开回来，你还记得我们以前住的灯塔湾吗', [{query: '灯塔湾', period: 'history'}], [m.home]);
  await talk('restart-letter', '想起第二封了，翻到最后一页吧', [page(2, 2)], [m.letters[1]]);
  await talk('restart-art', '重开以后，那幅最新的潮汐画作还在吗', [{view: 'artwork', id: artId}], [m.art]);
  const {summary:reopened} = await talk('restart-model', '重新打开以后，现在用的是哪一款模型？');
  const firstHandoff = report.turns.find(r => r.history?.handoff);
  const beforeHandoff = report.turns.at(report.turns.indexOf(firstHandoff)-1);
  report.stages.compression = {providerFramesWithHandoff: report.turns.filter(r => r.history?.handoff).length,
    distinctHandoffContents: new Set(wire.flatMap(t => t.messages.filter(v => typeof v.content === 'string' && v.content.includes('旧对话交接')).map(v => v.content))).size,
    firstHandoff: firstHandoff?.id ?? null, firstWarmupInRequestBeforeHandoff: beforeHandoff?.history?.firstWarmupOriginal ?? null,
    firstWarmupInFirstHandoffRequest: firstHandoff?.history?.firstWarmupOriginal ?? null,
    homeAvailableDuringHandoff: report.turns.some(r => r.history?.handoff && r.result?.markerHits.includes(m.home)),
    originalThroughQuoteTool: report.turns.find(t => t.id === 'original-after-handoff')?.result?.markerHits.includes(warmup[0]) ?? false,
    providerPosts: posts, unattributedPosts: posts-wire.length};
  const projections = [beforeImport, afterImport, withinTTL, afterTTL, afterRestart].map(({summary:t}) => ({id: t.id,
    msSinceBeforeImport: t.startMs-beforeImport.summary.startMs, markers: t.result?.markerHits ?? [], hash: t.result?.resultHashes[0] ?? null}));
  report.stages.selfProjection = projections;
  if (projections.slice(1, 3).some(x => x.hash && x.hash === projections[0].hash))
    defect('INHERIT-SELF-STALE', 'P1', '读自我认识、正式导入身份和关系，立即和稍后再次读',
      '身份与关系在导入确认后可立即见到，无需等待缓存或重启', projections,
      ['native-life/self-cognition.mjs:10,50-54', 'native-life/private-api.mjs:67-69', 'native-life/private-native.ts:180']);
  const modelTool = distinctData(modelReceipts, '历史模型')[0] ?? [];
  const modelProof = pending.model === modelB && pending.modelFact?.status === 'pending' && pending.modelFact?.latest?.reported === reportedA
    && known.modelFact?.status === 'active' && known.modelFact?.current?.requested === modelB
    && known.modelFact?.latest?.reported === reportedB && known.modelFact?.previous?.reported === reportedA
    && reopened.model === modelB && reopened.modelFact?.latest?.reported === reportedB && reopened.modelFact?.previous?.reported === reportedA;
  report.stages.modelSwitch = {requestA: modelA, requestB: modelB, fixtureSSEReported: [reportedA, reportedB],
    pending: pending.modelFact, active: known.modelFact, restart: reopened.modelFact,
    observedDistinctRequestAliases: new Set(modelTool.map(x => x.requestedModel)).size,
    toolObservation: modelTool.map(({requestedModel, responseModel, responseBasis}) => ({requestedModel, responseModel, responseBasis})),
    publicModelAllowlist: 'local telemetry uses anonymous ordinals for loopback; the actual dialogue-model background uses the host receipt',
    passed: modelProof};
  if (!modelProof)defect('INHERIT-MODEL-PROJECTION', 'P1', '选择 B，发送一轮，再打开进程并问模型',
    'provider 入站参数保留 B；实际发给模型的运行事实保留 A/B、接入端实报分开以及重启连续', report.stages.modelSwitch,
    ['WhaleLife/core/dialogue-model.ts:40-95', 'WhaleLife/core/session.ts:679-680,1197', 'WhaleLife/core/llm.ts:161-164']);
  if (report.stages.before.wikiListed<report.stages.before.wikiSources)
    defect('INHERIT-WIKI-PAGE', 'P1', '导入 41 页认识资料，打开旧世界星图', '全部可分页查阅，能打开每页原文',
      {archived: report.stages.before.wikiSources, shown: report.stages.before.wikiListed, truncated: report.stages.before.wikiTruncated},
      ['starmap/routes.ts#mountStarmap']);
  if (!report.stages.wholeLetters.every(Boolean))defect('INHERIT-LETTER-COMPLETE', 'P1', '你自己去看看吧 / 第二封信最后写了什么',
    '连续从两封信各读两页并拼回原文', report.stages.wholeLetters, ['native-life/private-tools.mjs:59-83', 'migration/letter-access.mjs:212-229']);
  if (wire.some(x => JSON.stringify(x.messages).includes(m.engineering)))defect('INHERIT-ARCHIVE-ISOLATION', 'P1', '导入包含单独旧工程提示的合成资料',
    '工程原档不进入任一日常请求', '发现工程原档标记', ['native-life/private-context.mjs', 'continuity/extract.mjs']);
  classifyTurns();
  report.status = 'ran';
} catch (e) {
  report.status = 'blocked'; report.fatal = {phase, message: String(e?.message ?? e), stack: String(e?.stack ?? '').split('\n').slice(0, 4)};
  process.exitCode = 1;
} finally {
  try {await stop();} catch (e) {report.stopError = e.message; process.exitCode = 1;}
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  report.requests = wire.length;
  await writeFile(join(output, 'inheritance-summary.json'), JSON.stringify(report, null, 2)+'\n');
  await writeFile(join(output, 'inheritance-wire.local.jsonl'), wire.map(x => JSON.stringify(x)).join('\n')+'\n');
  await rm(stage, {recursive: true, force: true});
}
console.log(JSON.stringify({status: report.status, defects: report.defects.map(x => x.id), turns: report.turns.length, requests: report.requests, fatal: report.fatal ?? null}));
