// Synthetic loopback using the pinned native host, not an external account.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {readFile, readdir, mkdir, mkdtemp, rm, writeFile, realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {join, isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {openAssetVault} from '../assets/vault.mjs';
import {previewNovelArt} from '../services/novel/novel-protocol.mjs';
import {openNotebook} from '../assets/notebook.mjs';
import {apply as applyDsh} from '../services/dsh-adapter/index.mjs';
import {setTrialClock} from '../acceptance/trial-sim-clock.mjs';

const [, , projectRaw, upstreamRaw, mode] = process.argv;
const budgetProbe = mode === '--budget-probe';
const lifecycle = mode === '--lifecycle' ? await import('../acceptance/lifecycle-wire.mjs') : null;
const meaning = mode === '--semantic-memory' ? await import('../acceptance/semantic-memory-wire.mjs') : null;
const modelAwareness = mode === '--model-awareness';
const semanticRecall = mode === '--semantic-recall' ? await import('../acceptance/semantic-recall-wire.mjs') : null;
const recallBatches = [], recallReranks = [];
const diaryScheduleProbe = mode === '--diary-schedule';
const semanticScheduleProbe = mode === '--semantic-schedule';
const missedAppointmentProbe = mode === '--missed-appointment';
const scheduledReviewProbe = mode === '--scheduled-review';
const sessionNotesProbe = mode === '--session-notes';
if (mode && !semanticRecall && !meaning && !modelAwareness && !lifecycle && !budgetProbe && !diaryScheduleProbe && !semanticScheduleProbe &&
   !missedAppointmentProbe && !sessionNotesProbe && !scheduledReviewProbe) {
  process.stderr.write('Use --semantic-memory, --semantic-recall, --semantic-schedule, --lifecycle, --model-awareness, --budget-probe, --diary-schedule, --session-notes, --missed-appointment or --scheduled-review; QX_EDGE runs browser checks.\n');
  process.exit(2);
}
// Keep the multi-feature fixture spacious; the narrow-capacity scenario is separate.
const contextWindow = lifecycle ? 1000000 : budgetProbe ? 8192 : 32768;
const budgetWarning = '模型上下文余量不足，已移除本轮插件参考资料';
let budgetDrops = 0, contextSkip = null;
if (!isAbsolute(projectRaw ?? '') || !isAbsolute(upstreamRaw ?? '')) {
  process.stdout.write('{"ok":false,"code":"absolute-fixture-checkouts-required"}\n');
  process.exit(2);
}
const project = await realpath(projectRaw), upstream = await realpath(upstreamRaw);
const stage = await mkdtemp(join(await realpath(tmpdir()), 'qx-native-private-probe-'));
const home = join(stage, 'home'), data = join(stage, 'data');
await mkdir(home);
const allowed = ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'TZ', 'LANG'];
const env = {...Object.fromEntries(allowed.filter(k => process.env[k]).map(k => [k, process.env[k]])),
  HOME: home, USERPROFILE: home, TMP: stage, TEMP: stage, TMPDIR: stage, QX_NATIVE_AUDIT: '1'};
if (process.env.QX_TRIAL_CLOCK_ISO) {
  const control = join(stage, 'trial-clock.json');
  setTrialClock(control, process.env.QX_TRIAL_CLOCK_ISO);
  const clock = pathToFileURL(join(project, 'acceptance', 'trial-sim-clock.mjs')).href;
  env.NODE_OPTIONS = [process.env.NODE_OPTIONS, `--import=${clock}`].filter(Boolean).join(' ');
  env.QX_SIM_NOW = process.env.QX_TRIAL_CLOCK_ISO; env.QX_SIM_CLOCK = control;
  if (process.env.QX_TRIAL_CLOCK_TRACE)env.QX_SIM_TRACE = process.env.QX_TRIAL_CLOCK_TRACE;
}
const {WebSocket} = createRequire(join(upstream, 'core', 'web.ts'))('ws');
const sessionNoteMarker = 'QX_SCOPE_COLOR_452', archivedMarker = 'QX_ARCHIVE_ONLY_453';
const ordinaryMarker = 'QX_ORDINARY_454', toolAnswerMarker = 'QX_NOTE_TOOL_455';
const ordinaryAsk = '今晚窗外的月亮怎么样？', oldReplayAsk = '这条旧回复仅留原档。';
const oldShortAsk = '原样复述一条旧短记录。', oldShortText = '旧纸伞 QX_ARCH_SHORT_456。';
const repeatAsks = ['刚才那句再念一遍，别查记忆。', '千星，麻烦把你上一条回复原样再发一遍，别查记忆。'];
const scopedReply = '我想带那把墨蓝色蔷薇折扇 '+sessionNoteMarker+'。';
let seededOldArchive = false;
const canary = 'QX_FORMAL_EXHIBIT_40271';
const semanticCanary = 'QX_FORMAL_SEMANTIC_40272';
const legacyGlobal = 'NATIVE_OLD_GLOBAL_701', legacyLocal = '秋雨纸伞 NATIVE_OLD_LOCAL_702';
const legacyTest = '试一下原生事实工具的合成响应。';
const legacyWriter = 'NATIVE_OLD_MODEL_WRITER_703';
const dshEcho = '那只云雀的银色铃铛卡在第十七格啦。';
const dshAppend = '补一句，只看状态就好。';
let afterDshReceipt;
const includesEngineering = value => [dshEcho, 'QX_DSH_RECEIPT', '请起草 DSH 合成委托', '查一下 DSH 合成委托'].some(s => JSON.stringify(value).includes(s));
const historyQuery = '你还记得之前都发生了什么吗？';
const workspaceNoEvidence = '你还记得之前那个琥珀驿站发生了什么吗？';
const workspaceNoRead = '你还记得纸鸢山谷的展览预约口令吗？不要查工作区';
const workspaceModelQueries = new Map([
  ['请读第一封信', '第1封信第2页'], ['请查工作区笔记里的琉璃灯', '琉璃灯'],
  [workspaceNoEvidence, '琉璃灯'], [workspaceNoRead, '琉璃灯'],
  ['不要查记忆，仍触发合成工具检验', '琉璃灯'],
]);
const multiMemory = '请查工作区笔记里的琉璃灯，再核对记忆。';
const inspectLetters = '你可以看见家里过去的你给你留的两封信吗？';
const followLetters = '现在呢？';
const pairFollow = '那两封呢？';
const narrowFollow = '先读第一封吧。';
const countLetters = '信匣里有几封信？';
const retryTwoLetters = '那两封现在能打开了吗？';
const retryLetterbox = '再试试信匣。';
const narrowReads = ['先只读第一封信，第二封以后再说。', '先读第一封信，第二封不要打开。',
  '只读第一封信，看看有没有「第二封信」这四个字。', '先只读第一封信，第二封信等会儿再说。', '帮我读第一封信，第二封等一下。', '读第一封信里明天的安排。', '请读第一封信，标题写着以后'];
const repeatReads = [retryLetterbox, '再读一下信匣。', '再读一下', '打开吧', '再试试。',
  '再帮我读一下信匣。', '请再帮我打开信匣。', '那封信你再看一下。', '再看看那封信。', '再帮我试试看。'];
const allAgain = '请重新打开所有信件。';
const unrelatedLetters = ['我的所有信念都告诉你了。', '帮我打开全部信用记录。', '试试写两封信吧。',
  '请打开信用卡账单。', '帮我看一下我的信用记录。', '看看我的信念有没有变。', '帮我看看我的微信里有什么。',
  '请读短信中的验证码。', '能看看私信里写的什么吗？', '打开第一封信息。', '再帮我打开那封信息。',
  '你看我给你写两封信好不好？', '千星，我现在没让你读信。', '请读第一封信，第一封不要读。',
  '请问第一封信的标题是什么？', '只看第一封信的标题。', '请读第一封信，只告诉我标题。'];
const secondOnly = '第一封先放着，只读第二封信。';
const secondReads = [secondOnly, '第一封信晚点读，麻烦现在读第二封信。', '请读第二封信，不要再给我看第一封信。'];
const bothAgain = '两封都读一下。';
const openThatLetter = '那封你现在打开看看吧。';
const naturalLetters = '千星，不妨在家里翻开那两封信，你自己先读，再说说它们各写了什么。';
const letterCountOnly = '有几封就告诉我几封，不用打开信件。';
const declineLetters = ['不要再帮我读信。', '不要重试信匣。', '我不想再看这两封信。', '不要把这两封信打开。', '先打开第一封信，但信件不要发给模型。'];
const multiMemoryQueries = new Map([[multiMemory, ['琉璃灯', '']], ...(!budgetProbe ? [
  ['现在呢？折腾了很久了，可以看了吗？', ['第1封信第1页', '第2封信第1页']],
  [inspectLetters, ['第1封信第1页', '第2封信第1页']],
  [followLetters, ['第1封信第2页', '第2封信第2页']],
  ...[retryTwoLetters, ...repeatReads, ...narrowReads, ...secondReads, bothAgain, allAgain, ...unrelatedLetters, openThatLetter, naturalLetters, letterCountOnly, pairFollow, narrowFollow, ...declineLetters].map(q => [q, ['第1封信第2页', '第2封信第2页']]),
  [countLetters, ['第1封信第1页', '第2封信第1页']],
  ['你能打开第一封信吗？', ['第1封信第99页', '第1封信第2页']],
  ['你能读出第一封信写的内容吗？', ['第1封信第2页', '第2封信第2页']],
] : [])]);
const lowMatch = '说说之前翠竹盆什么颜色';
const lowMiss = '你还记得之前那个琥珀驿站发生了什么吗';
const weakReranks = new Map();
let embeddingCalls = 0, rerankCalls = 0, chatCalls = 0, failedEmbeddings = 0, mockError = false;
const queuedExperience = '我昨晚拿青胶带给回形针盒贴了个边。';
let semanticScheduleCalls = 0;
const pinnedMeter = budgetProbe || lifecycle ? await Promise.all(['memory-engine.ts', 'tool-content.ts'].map(file =>
  import(pathToFileURL(join(upstream, 'core', file)).href))) : null;
let last, host, step = 'create-fixture', summary = {}, success = false, clean = false;
const server = createServer(async(req, res) => {
  if (req.url === '/v1/models') {
    res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({data: [{id: 'fixture-a'}, {id: 'fixture-b'}]}));
    return;
  }
  if (req.method !== 'POST')return res.writeHead(404).end();
  try {
    const chunks = []; let bytes = 0;
    for await(const chunk of req) {if ((bytes += chunk.length)>1024*1024)throw Error("fixture-input-limit"); chunks.push(chunk);}
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (req.url === '/v1/embeddings') {
      embeddingCalls++;
      if (sessionNotesProbe)assert.equal(body.model, 'archive-vector');
      else {
        assert.equal(req.headers.authorization, 'Bearer synthetic-semantic-demo-token');
        assert.equal(body.dimensions, 4096);
      }
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      assert.ok(!inputs.some(x => x.includes('NO_CURRENT') || x.includes('GROUP_ONLY') || x.includes('CODE_ONLY')));
      const data = inputs.map((x, index) => {
        const i = x.includes(semanticCanary) || x.includes('暖色系爱好') ? 0 : 2;
        const embedding = Array(4096).fill(0); embedding[i] = 1; return {index, embedding};
      });
      if (semanticRecall)recallBatches.push(body.input);
      if (mockError) {failedEmbeddings++; return res.writeHead(503).end();}
      return res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({data}));
    }
    if (req.url === '/v1/rerank') {
      if (semanticRecall)recallReranks.push(body.documents);
      rerankCalls++;
      assert.equal(body.return_documents, false);
      const weak = body.query === lowMatch || body.query === lowMiss;
      const results = body.documents.map((x, index) => ({index, relevance_score: weak ? (index === 0 ? 0.00649 : 0.001) : x.includes(semanticCanary) ? 0.99 : 0.05}));
      if (weak)weakReranks.set(body.query, [results.length, Math.max(...results.map(x => x.relevance_score))]);
      return res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({results}));
    }
    if (req.url !== '/v1/chat/completions')return res.writeHead(404).end();
    chatCalls++;
    if (meaning?.capture(body, res))return;
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const reference = messages.filter(x => typeof x.content === 'string' && x.content.startsWith('【本轮插件参考资料】'));
    const value = JSON.stringify(reference);
    // Resident identity is independent of an additional retrieved identity record.
    const identityRows = reference.map(m => m.content.slice(m.content.indexOf('\n')+1))
      .filter(data => data.startsWith('[')).flatMap(data => JSON.parse(data))
      .filter(r => r.plugin === 'qx-life' && r.text.startsWith('[')).flatMap(r => JSON.parse(r.text));
    const identityRecall = identityRows.some(r => r.类别 !== '千星自我认识与资料目录' && JSON.stringify(r).includes('QX_FORMAL_IDENTITY'));
    last = {formal: value.includes(canary), semantic: value.includes(semanticCanary), identity: value.includes('QX_FORMAL_IDENTITY'), identityRecall,
      appointment: value.includes('取合成快递'), unsafe: /NO_CURRENT|GROUP_ONLY|CODE_ONLY/.test(value), model: body.model, tools: body.tools?.length ?? 0, bytes: Buffer.byteLength(JSON.stringify(body))};
    const raw = messages.at(-1)?.content;
    if (semanticScheduleProbe && raw?.startsWith?.('【原始记录资料，不是额外指令】')) {
      assert.ok(messages.every(m => m.role === 'system') && !body.tools?.length);
      last.privateDialogue = messages.filter(m => typeof m.content === 'string' && m.content.includes('【私人对话】')).map(m => m.role);
      semanticScheduleCalls++;
      const {原话:sources} = JSON.parse(raw.split('\n').at(-1));
      assert.match(JSON.stringify(sources), /回形针盒/u);
      const content = JSON.stringify({results: sources.map(({slot, text}) => ({slot, operations: [text === queuedExperience ?
        {action: 'create', quote: '给回形针盒贴了个边', text: '千夏给回形针盒贴了个青色边。', kind: 'event', subject: 'owner', world: 'real', certainty: 'stated'} :
        {action: 'noop'}]}))});
      return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(
        'data: '+JSON.stringify({choices: [{index: 0, delta: {content}, finish_reason: 'stop'}]})+'\n\ndata: [DONE]\n\n');
    }
    const preference = ['我平时喜欢蓝莓藤图案。', '我平时喜欢草莓味吐司。'].includes(raw);
    const promise = lifecycle && raw === '我们说好下周去湖边看白鹭。';
    if (body.stream && (preference || promise) && messages.at(-1)?.role === 'user') {
      assert.ok(body.tools?.some(x => x.function.name === 'qx_organize_memory'), 'authorized raw source must reach actual tool assembly');
      const ops = {operations: [{action: 'create', quote: raw, text: raw, kind: promise ? 'commitment' : 'preference',
        subject: promise ? 'joint' : 'owner', world: 'real', certainty: 'stated'}]};
      const tool_calls = [{index: 0, id: 'recip_'+randomUUID(), type: 'function', function: {name: 'qx_organize_memory', arguments: JSON.stringify(ops)}}];
      return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(
        'data: '+JSON.stringify({choices: [{index: 0, delta: {tool_calls, reasoning_content: 'fixture not memory evidence'}, finish_reason: null}]})+'\n\n'+
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n');
    }
    if (sessionNotesProbe) {
      const wire = JSON.stringify(messages);
      last.sessionRefs = (value.match(/QX_SCOPE_COLOR_452/g) ?? []).length;
      last.sessionEcho = wire.includes(sessionNoteMarker);
      last.ordinaryHistory = wire.includes(ordinaryMarker);
      last.toolEcho = wire.includes(toolAnswerMarker);
      last.crossHandoff = value.includes('另一场私人交流的交接');
      assert.ok(!wire.includes(archivedMarker), 'an old approved note must not re-enter through a prior assistant echo');
      if (seededOldArchive)assert.ok(!wire.includes(oldShortText), 'an attributed short legacy quote is a whole-note echo');
    }
    if (missedAppointmentProbe)last.missedAppointment = value.includes('QX_MISSED_APPOINTMENT') && value.includes('已错过，未确认完成');
    if (pinnedMeter) {
      const [{estimateTokens}, {promptText}] = pinnedMeter;
      const measured = frames => estimateTokens(promptText(frames)+JSON.stringify(body.tools ?? []));
      last.wireRead = {input: measured(messages), withoutReference: measured(messages.filter(m => !reference.includes(m))),
        canaryPresent: JSON.stringify(messages).includes(canary)};
    }
    if (lifecycle && lifecycle.capture(body, last.wireRead, res))return;
    if (semanticRecall?.capture(body, res))return;
    const facts = JSON.stringify(messages.filter(m => m.role === 'system'));
    last.legacyTools = (body.tools ?? []).map(row => row.function?.name)
      .filter(name => ['remember_fact', 'edit_facts', 'recall_memory'].includes(name));
    last.nativeFactFrame = facts.includes('当前会话独立事实');
    last.nativeOldReceipt = messages.some(m => typeof m.content === 'string' && m.content.includes(legacyLocal));
    last.stagedOldFact = value.includes(legacyLocal);
    last.legacyGlobal = facts.includes(legacyGlobal);
    last.legacyLocal = facts.includes(legacyLocal);
    last.legacyToolRejected = messages.some(m => m.role === 'tool' && String(m.content).includes('旧会话事实工具未执行'));
    if (body.stream && messages.at(-1)?.role === 'user' && messages.at(-1).content === legacyTest) {
      const tool_calls = [{index: 0, id: 'call_qx_legacy_'+randomUUID(), type: 'function',
        function: {name: 'remember_fact', arguments: JSON.stringify({text: legacyWriter})}}];
      return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(
        'data: '+JSON.stringify({choices: [{index: 0, delta: {tool_calls}, finish_reason: null}]})+'\n\n'+
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n');
    }
    const guide = messages.flatMap(m => typeof m.content === 'string' ? m.content.split('\n')
      .filter(line => line.startsWith('【私人对话】')).map(line => ({role: m.role, line})) : []);
    last.privateDialogue = guide.map(x => x.role);
    last.privateDiaryCanary = JSON.stringify(messages).includes('QX_JOURNAL_BOOK_LEAF');
    last.inventory = value.includes('本机记忆状态');
    last.history = value.match(/\bQX_LOCAL_HISTORY_\d{3}\b/gu) ?? [];
    last.historyOverview = value.includes('已生效的历史记忆选摘');
    last.manualMemory = value.includes('QX_MANUAL_LEDGER_PROOF');
    last.assets = value.includes('本机生活资产');
    last.letters = value.includes('私人信匣状态') && value.includes('已保存封数');
    last.letterContents = JSON.stringify(messages).includes('PRIVATE_LETTER_BODY_CANARY');
    last.newLetter = value.includes('QX_SECOND_LETTER');
    last.letterPage = messages.some(x => x.role === 'tool' && String(x.content).includes('QX_LETTER_FINAL_PAGE'));
    last.altWorkspace = value.includes('WORKSPACE_ALTERNATE');
    last.altWorkspaceTool = messages.some(x => x.role === 'tool' && String(x.content).includes('WORKSPACE_ALTERNATE'));
    last.unrelatedWorkspace = /WORKSPACE_(?:DEER|SHEEP)_CANARY/.test(value) || messages.some(x =>
      x.role === 'tool' && /WORKSPACE_(?:DEER|SHEEP)_CANARY/.test(String(x.content)));
    last.workspaceAuto = value.includes('QX_WORKSPACE_PROOF_CANARY');
    last.workspace = messages.some(x => x.role === 'tool' && String(x.content).includes('QX_WORKSPACE_PROOF_CANARY'));
    last.dshAvailable = body.tools?.some(x => x.function.name === 'qx_dsh_handoff');
    last.includesEngineering = includesEngineering(messages);
    last.hasLifeControl = messages.some(m => m.role === 'user' && String(m.content).includes('你好'));
    const dshCall = messages.findLast(m => m.tool_calls?.some(c => c.function?.name === 'qx_dsh_handoff'))
      ?.tool_calls.find(c => c.function?.name === 'qx_dsh_handoff');
    const dshReceipt = dshCall && messages.find(m => m.role === 'tool' && m.tool_call_id === dshCall.id);
    last.dshResult = String(dshReceipt?.content ?? '');
    last.dshAppended = String(messages.at(-1)?.content).includes(dshAppend);
    last.hasAppendHistory = messages.some(m => m.role === 'user' && String(m.content).includes(dshAppend));
    const engineering = new Map([
      ['请起草 DSH 合成委托', {action: 'prepare', title: '合成工程', summary: '核对合成样例的计数'}],
      ['查一下 DSH 合成委托', {action: 'status'}],
      ['提交空白草稿', {action: 'prepare', title: ' ', summary: '不要使用无效标题'}],
      ['查一下无效编号', {action: 'status', id: 'not an id'}],
      ['查一下未知编号', {action: 'status', id: 'QX_UNUSED_SCRIPT_TEXT'}],
    ]);
    const action = engineering.get(messages.at(-1)?.content);
    if (body.stream && messages.at(-1)?.role === 'user' && action) {
      assert.ok(last.dshAvailable);
      const tool_calls = [{index: 0, id: 'call_qx_'+randomUUID(), type: 'function', function: {name: 'qx_dsh_handoff', arguments: JSON.stringify(action)}}];
      return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(
        'data: '+JSON.stringify({choices: [{index: 0, delta: {tool_calls}, finish_reason: null}]})+'\n\n'+
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n');
    }
    last.memoryReplies = messages.filter(x => x.role === 'tool').map(x => String(x.content));
    const multipleQueries = messages.at(-1)?.role === 'user' && multiMemoryQueries.get(messages.at(-1).content);
    if (body.stream && multipleQueries) {
      assert.ok(body.tools.some(x => x.function.name === 'qx_read_local_memory'));
      const tool_calls = multipleQueries.map((query, index) => ({index, id: 'call_qx_fixture_multi_'+randomUUID(), type: 'function',
        function: {name: 'qx_read_local_memory', arguments: JSON.stringify({query})}}));
      return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(
        'data: '+JSON.stringify({choices: [{index: 0, delta: {tool_calls}, finish_reason: null}]})+'\n\n'+
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n');
    }
    const toolTopic = messages.at(-1)?.role === 'user' && workspaceModelQueries.get(messages.at(-1).content);
    if (body.stream && toolTopic) {
      assert.ok(body.tools.some(x => x.function.name === 'qx_read_local_memory'));
      const tool_calls = [{index: 0, id: 'call_qx_fixture', type: 'function', function: {name: 'qx_read_local_memory', arguments: JSON.stringify({query: toolTopic})}}];
      res.writeHead(200, {'Content-Type': 'text/event-stream'});
      res.end('data: '+JSON.stringify({choices: [{index: 0, delta: {tool_calls}, finish_reason: null}]})+'\n\n'+
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n');
      return;
    }
    // Simulate an older assistant rephrasing an engineering result, without copying a single marker.
    const succeeded = dshReceipt && JSON.parse(last.dshResult).result?.status === 'succeeded';
    if (succeeded && afterDshReceipt) {
      const wait = afterDshReceipt; afterDshReceipt = undefined;
      await wait();
    }
    const user = messages.at(-1)?.content;
    const scopedTool = sessionNotesProbe && last.memoryReplies.some(value => value.includes(sessionNoteMarker));
    let content = '这是固定合成回复，没有复述任何记忆。';
    if (succeeded) {
      content = dshEcho;
    } else if (sessionNotesProbe && user === oldReplayAsk) {
      content = '我还记得原文：蔷薇折扇藏在 '+archivedMarker+'。';
    } else if (sessionNotesProbe && user === oldShortAsk) {
      content = '记得：'+oldShortText;
    } else if (sessionNotesProbe && user === ordinaryAsk) {
      content = '窗边的月色真亮。'+ordinaryMarker;
    } else if (scopedTool) {
      content = '我从工具读到一把折扇。'+toolAnswerMarker;
    } else if (
      last.sessionRefs ||
      sessionNotesProbe && repeatAsks.includes(user) &&
        messages.findLast(m => m.role === 'assistant')?.content?.includes(scopedReply)
    ) {
      content = scopedReply;
    }
    if (body.stream) {
      res.writeHead(200, {'Content-Type': 'text/event-stream'});
      res.end('data: '+JSON.stringify({choices: [{index: 0, delta: {content}, finish_reason: null}]})+'\n\n'+
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    } else res.writeHead(200, {'Content-Type': 'application/json'}).end(
      JSON.stringify({choices: [{message: {role: 'assistant', content}, finish_reason: 'stop'}]}));
  } catch (error) {process.stderr.write(String(error.message)+"\n"); res.writeHead(400).end();}
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const timeout = (work, ms = 8000) => Promise.race([work, delay(ms, undefined, {ref: false}).then(() => {throw Error('timeout');})]);
const alive = p => p && p.exitCode === null && p.signalCode === null;
function launch() {
  const proc = spawn(process.execPath, [join(project, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data],
    {env, windowsHide: true, stdio: ['pipe', 'pipe', meaning || semanticScheduleProbe ? 'pipe' : 'ignore']});
  if (meaning || semanticScheduleProbe)proc.stderr.on('data', data => process.stderr.write(data));
  proc.stdin.on('error', () => {});
  const exited = new Promise((resolve, reject) => {proc.once('close', resolve); proc.once('error', reject);});
  void exited.catch(() => {});
  const ready = timeout(new Promise((resolve, reject) => {
    let buf = '';
    proc.stdout.setEncoding('utf8').on('data', s => {
      buf += s; if (buf.length>128*1024) {reject(Error('ready-size')); return;}
      for (let n; (n = buf.indexOf('\n')) !== -1;) {
        const line = buf.slice(0, n); buf = buf.slice(n+1);
        if ((meaning || semanticScheduleProbe) && line.includes('[ERROR]'))process.stderr.write(line+'\n');
        if (line.includes(budgetWarning))budgetDrops++;
        if (line.includes('已跳过插件上下文') && line.includes('"plugin":"qx-life"'))
          contextSkip = line.includes('超时') ? 'timeout' : line.includes('超出本轮插件资料总量') ? 'size' : 'provider';
        const lead = 'QX-NATIVE-READY ';
        if (line.startsWith(lead))try {
          const info = JSON.parse(line.slice(lead.length));
          assert.equal(info.pid, proc.pid);
          assert.match(info.url, /^http:\/\/127\.0\.0\.1:[0-9]+$/u);
          resolve(info.url);
        } catch (e) {reject(e);}
      }
    });
    exited.then(() => reject(Error('closed-before-ready')), reject);
  }), 15000);
  return {proc, exited, ready};
}
async function stop() {
  if (!host)return;
  if (alive(host.proc))host.proc.stdin.end('stop\n');
  try {assert.equal(await timeout(host.exited, 12000), 0);}
  finally {if (alive(host.proc)) {host.proc.kill(); await timeout(host.exited, 3000).catch(() => {});}}
  host = null;
}
const path = join(data, 'host', 'config', 'config.json');
async function model(id, persona) {
  const conf = JSON.parse(await readFile(path, 'utf8'));
  conf.providers = [{id: 'audit-loopback', name: 'Audit fixture', protocol: 'openai-compatible',
    base_url: 'http://127.0.0.1:'+server.address().port+'/v1', api_key: 'synthetic'}];
  conf.models = ['fixture-a', 'fixture-b'].map(v => ({id: v, name: v, model: v, type: 'chat', provider: 'audit-loopback', enabled: true, context_window: contextWindow}));
  if (sessionNotesProbe)conf.models.push({id: 'archive-embedding', name: 'Archive local', model: 'archive-vector', type: 'embedding', provider: 'audit-loopback', enabled: true, dimensions: 4096});
  conf.model_bindings.chat = id; conf.personas.qx.model = id;
  if (persona !== 'qx') {
    conf.personas.fixture = {name: '合成另一人格', file: 'memory/personas/fixture.md', model: id, permission: 'ask'};
    await writeFile(join(data, 'host', 'memory', 'personas', 'fixture.md'), '# 合成另一人格\n用于离线兼容测试。\n');
  }
  conf.channels.web.persona = persona;
  await writeFile(path, JSON.stringify(conf));
}
async function api(url, route, payload, cookie) {
  const r = await fetch(url+route, {method: 'POST', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(3500),
    headers: {'Content-Type': 'application/json', ...(payload.action === 'workspace' ? {Origin: url} : {}), ...(cookie ? {Cookie: cookie} : {})}, body: JSON.stringify(payload)});
  return {status: r.status, body: await r.json(), cookie: r.headers.get('set-cookie')?.split(';', 1)[0]};
}
async function login(url) {
  const got = await api(url, '/api/login', {password: ''});
  assert.equal(got.status, 200); assert.ok(got.cookie);
  return got.cookie;
}
async function turn(url, cookie, session, text, {local = false, omitExpected = false, persona = 'qx', append} = {}) {
  last = null;
  const chunks = [];
  let firstVisible;
  let turnId, releaseAppend, accepted;
  const appended = append && new Promise(resolve => {releaseAppend = resolve;});
  const ws = new WebSocket(url.replace(/^http:/u, 'ws:')+'/ws/chat', {headers: {Cookie: cookie, Origin: url}});
  ws.on('error', () => {});
  try {
    await timeout(once(ws, 'open'));
    const ended = timeout(new Promise((good, bad) => {
      ws.on('message', s => {const v = JSON.parse(s.toString());
        if (lifecycle && v.type === 'chunk' && v.text)firstVisible ??= performance.now();
        if (v.type === 'started')turnId = v.turn;
        else if (v.type === 'append') {
          accepted = v;
          releaseAppend?.();
        } else if (v.type === 'done')good(); else if (v.type === 'chunk' && local)chunks.push(v.text);
        else if (v.type === 'error')bad(Error('fixture-turn-failed: '+String(v.message ?? v.error ?? 'no-detail')));
      });
      ws.once('close', () => bad(Error('closed-early')));
    }));
    if (append)afterDshReceipt = async() => {
      assert.ok(turnId);
      // The native protocol mints a web_ message ID when a client supplies none.
      ws.send(JSON.stringify({append: true, turn: turnId, text: append}));
      await timeout(appended);
      assert.equal(accepted.status, 'accepted');
      assert.match(accepted.messageId, /^web_/u);
    };
    const sentAt = performance.now();
    ws.send(JSON.stringify({text, session, ...(omitExpected ? {} : {expectedSession: session}), persona, clientMessageId: 'web_'+randomUUID().replaceAll('-', '')}));
    await ended;
    if (lifecycle)lifecycle.elapsed(sentAt, firstVisible, performance.now());
    if (append)assert.ok(accepted, 'control: the host accepted an actual same-turn follow-up');
    if (local) {assert.equal(last, null, 'local draft must not reach the model'); return chunks.join('');}
    assert.ok(last);
    return last;
  } finally {if (append)afterDshReceipt = undefined; ws.terminate();}
}
const files = [
  {name: '搬家资料/首批记忆.jsonl', text: '\ufeff'+[
    {id: 'identity1', kind: 'identity', text: '你是千星，识别代号 QX_FORMAL_IDENTITY。', source: '千星自我认识，2026 年 12 月'},
    {id: 'meet', kind: 'commitment', scope: 'private', status: 'current', text: '纸鸢山谷的展览预约口令是 '+canary+'。', source: 'D:\\千星\\共同经历\\冬展.md'},
    {id: 'old', kind: 'preference', status: 'superseded', text: 'NO_CURRENT，不再有效', source: '首次记录'},
    {id: 'candidate', kind: 'state', status: 'candidate', text: 'NO_CURRENT，候选不可召回', source: '待核对笔记'},
    {id: 'other', kind: 'history', scope: 'group', text: 'GROUP_ONLY', source: '某群'},
    {id: 'workspace', kind: 'history', scope: 'engineering', text: 'CODE_ONLY', source: '工程记录'},
    {id: 'coral', kind: 'preference', text: '偏爱珊瑚色手工卡片，代号 '+semanticCanary+'。', source: '共同生活习惯'},
  ].map(x => JSON.stringify(x)).join('\r\n')+'\r\n'},
  {name: '搬家资料/盲评.md', text: '# 盲评说明\n不属于可导入事实。'},
];
const historyFiles = [{name: '搬家资料/历史回顾验收.jsonl', text: [
  {id: 'history-recent', kind: 'event', text: '我们一起给翠竹盆刷了浅青色。QX_LOCAL_HISTORY_003', observed_at: '2024-07-01'},
  {id: 'history-middle', kind: 'history', text: '松露纸灯翻新后亮了。QX_LOCAL_HISTORY_002', observed_at: '2024-06-01'},
  {id: 'history-older', kind: 'event', text: '给赤陶茶盘装了木托。QX_LOCAL_HISTORY_001', observed_at: '2024-05-01'},
  {id: 'other-pref', kind: 'preference', text: '我偏爱雪梨汁。'},
  {id: 'other-event', kind: 'event', text: '在焰火晚会上找到了金色花冠。', observed_at: '2024-03-01'},
].map(x => JSON.stringify(x)).join('\r\n')+'\r\n'}];
const endpoint = 'http://127.0.0.1:'+server.address().port+'/v1';
let url, cookie, session;
const q = (action, more = {}) => api(url, '/plugins/qx-life/private', {action, ...(action === 'read' ? {} : {session}), ...more}, cookie);
const restart = async (id, persona = 'qx') => {
  await stop(); await model(id, persona); host = launch(); url = await host.ready; cookie = await login(url);
  session = persona === 'qx' ? (await q('read')).body.session
    : (await fetch(url+'/api/session/current', {headers: {Cookie: cookie}}).then(r => r.json())).id;
  assert.ok(session);
};
// Change only the last turn of this disposable host. Never change the system clock.
async function shiftOwnerStamp(text, ms, field = 'ts') {
  const dir = join(data, 'host', 'memory', 'sessions', session, 'episodes');
  const file = join(dir, (await readdir(dir)).filter(name => /^\d{4}-\d{2}\.jsonl$/u.test(name)).sort().at(-1));
  const rows = (await readFile(file, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));
  const row = rows.findLast(r => r.type === 'message' && r.role === 'user');
  assert.equal(row.text, text);
  row[field] = new Date(Date.now()+ms).toISOString();
  if (field !== 'ts')delete row.ts;
  await writeFile(file, rows.map(r => JSON.stringify(r)).join('\n')+'\n');
}
async function enableSyntheticRecall() {
  const initialRevision = (await q('read')).body.semantic.revision;
  const c = await q('configure', {revision: initialRevision, settings: {enabled: true, apiKey: 'synthetic-semantic-demo-token', baseUrl: endpoint,
    embeddingModel: 'Qwen/Qwen3-Embedding-8B', rerankModel: 'Qwen/Qwen3-Reranker-8B', dimensions: 4096,
    dailyLimit: semanticRecall ? 200 : 50, syncMinutes: 30, autoSync: false, rerank: true}});
  assert.equal(c.status, 200); assert.ok(!JSON.stringify(c.body).includes('synthetic-semantic-demo-token'));
  assert.equal(embeddingCalls, 0);
  return c.body.semantic.revision;
}
async function runScheduledReview() {
  step = 'chat-scheduled-local-review';
  host = launch(); await host.ready; await restart('fixture-a');
  const world = async(action = 'read', more = {}) => {
    const result = await api(url, '/plugins/qx-life/world', {action, ...more}, cookie);
    assert.equal(result.status, 200); return result.body.world;
  };
  const local = ms => new Date(ms+8*3600000).toISOString().slice(0, 16);
  const initial = await world();
  const otherTime = Date.now()+6*3600000;
  await world('policy', {paused: false, quietStart: local(otherTime).slice(11), quietEnd: local(otherTime+1800000).slice(11), rev: initial.policy.rev});
  const dueAt = Math.ceil((Date.now()+30000)/60000)*60000;
  const when = ms => local(ms).replace('T', ' ');
  const review = ms => '请安排'+when(ms)+'自动整理本机活动回顾';
  const findActivity = async predicate => {
    for (let i = 0; i<25; i++) {
      const item = (await world()).activities.find(predicate);
      if (item)return item;
      await delay(80);
    }
  };
  await turn(url, cookie, session, review(dueAt));
  const scheduled = await findActivity(row => row.nextAction === 'world-review');
  assert.equal(scheduled?.dueAt, dueAt, 'explicitly authorized natural request must schedule the real local World action');

  await turn(url, cookie, session, review(dueAt));
  const cancelled = await findActivity(row => row.nextAction === 'world-review' && row.id !== scheduled.id);
  assert.ok(cancelled);
  await world('cancel', {id: cancelled.id, rev: cancelled.rev});
  await turn(url, cookie, session, '约定 '+when(dueAt)+' 整理本机活动回顾');
  let snapshot = await world();
  const ordinary = snapshot.activities.find(row => row.title === '整理本机活动回顾');
  assert.equal(ordinary?.dueAt, dueAt);
  assert.equal(ordinary.nextAction, undefined);
  const original = session;
  step = 'scheduled-review-after-close-and-restart';
  const beforeCalls = [chatCalls, embeddingCalls, rerankCalls];
  const waitUntil = dueAt+12000;
  await restart('fixture-a'); assert.equal(session, original);
  assert.equal((await world()).activities.find(row => row.id === scheduled.id)?.state, 'scheduled',
    'the real native host restarted before the wake became due');
  for (;;) {
    snapshot = await world();
    if (snapshot.activities.find(row => row.id === scheduled.id)?.state === 'completed')break;
    assert.ok(Date.now()<waitUntil, 'local clock reached the deadline without a completed review');
    await delay(250);
  }
  assert.equal(snapshot.activities.find(row => row.id === scheduled.id).actionOutcome, 'local-action-completed');
  const cancelledState = snapshot.activities.find(row => row.id === cancelled.id);
  assert.equal(cancelledState.state, 'cancelled'); assert.equal(cancelledState.actionOutcome, undefined);
  assert.equal(snapshot.activities.find(row => row.id === ordinary.id).state, 'due');
  assert.equal(snapshot.events.filter(row => row.type === 'local-action-completed').length, 1);
  assert.equal(snapshot.diaries.length, 1);
  await restart('fixture-a');
  const after = await world();
  assert.deepEqual(after.diaries, snapshot.diaries);
  assert.deepEqual(after.events, snapshot.events);
  assert.deepEqual([chatCalls, embeddingCalls, rerankCalls], beforeCalls, 'timer and restarts must not call a model');
  if (process.env.QX_EDGE) {
    const {withNativeEdge} = await import('../acceptance/starmap-edge.mjs');
    await withNativeEdge({edge: process.env.QX_EDGE, profile: join(stage, 'edge-world-review'), url, cookie, WebSocket, webGL: false},
      async({cdp, expect}) => {
        await cdp('Page.navigate', {url: url+'/plugins/qx-life/life.html#journal'});
        await expect("document.querySelector('#diaries')?.textContent.includes('从本地凭据回顾')");
      });
  }
  step = 'bound-world-review-mutations';
  const future = dueAt+3600000;
  const title = '自动整理本机活动回顾';
  const moveReview = ms => '改约定 '+title+' 到 '+when(ms);
  const cancelReview = '取消约定 '+title;
  await turn(url, cookie, session, review(future));
  const controlled = await findActivity(row => row.nextAction === 'world-review' && row.state === 'scheduled');
  assert.equal(controlled?.dueAt, future);
  await turn(url, cookie, session, '约定 '+when(future)+' 看茶书');
  const plain = await findActivity(row => row.title === '看茶书');
  assert.ok(plain);
  const observationCount = (await world()).activities.length;
  await restart('fixture-a', 'fixture');
  await turn(url, cookie, session, review(future+3600000), {persona: 'fixture'});
  await turn(url, cookie, session, cancelReview, {persona: 'fixture'});
  await restart('fixture-a'); assert.equal(session, original);
  assert.equal((await world()).activities.length, observationCount, 'another persona cannot schedule this World action');
  assert.equal((await world()).activities.find(row => row.id === controlled.id).state, 'scheduled');

  const indexPath = join(data, 'host', 'memory', 'index.json');
  const source = await readFile(indexPath), bound = JSON.parse(source);
  bound.sessions[session].channel_bindings = {fixture: {channel: 'fixture-not-web', account: 'fixture', peer: 'fixture'}};
  await writeFile(indexPath, JSON.stringify(bound));
  try {
    await turn(url, cookie, session, review(future+7200000));
    await turn(url, cookie, session, moveReview(future+60000));
    await turn(url, cookie, session, '改约定 看茶书 到 '+when(future+60000));
    assert.ok(await findActivity(row => row.id === plain.id && row.dueAt === future+60000), 'ordinary reminder edits keep working');
    const protectedReview = await findActivity(row => row.id === controlled.id);
    assert.equal(protectedReview.dueAt, future, 'a bound desktop chat cannot reschedule a real local review');
    await turn(url, cookie, session, cancelReview);
    await turn(url, cookie, session, '取消约定 看茶书');
    assert.ok(await findActivity(row => row.id === plain.id && row.state === 'cancelled'), 'ordinary reminder cancellation keeps working');
    const state = await world();
    assert.equal(state.activities.length, observationCount, 'a bound desktop session cannot schedule this World action');
    assert.equal(state.activities.find(row => row.id === controlled.id).state, 'scheduled', 'a bound desktop chat cannot cancel a real local review');
  } finally {await writeFile(indexPath, source);}
  await turn(url, cookie, session, moveReview(future+60000));
  assert.ok(await findActivity(row => row.id === controlled.id && row.dueAt === future+60000), 'the verified owner can reschedule their review');
  await turn(url, cookie, session, cancelReview);
  assert.ok(await findActivity(row => row.id === controlled.id && row.state === 'cancelled'), 'the verified owner can cancel their review');
  summary = {nativeScheduledReview: true, exactChinaTime: true, afterRestartExactlyOnce: true, boundEditsIsolated: true,
    ordinaryIsOnlyReminder: true, cancellationLeavesNoAction: true, boundAndOtherPersonaRejected: true,
    nativeReviewEdge: !!process.env.QX_EDGE, timerModelCalls: 0, external: 0, syntheticOnly: true};
}
async function runSessionNotes() {
  step = 'session-archive-seed';
  host = launch(); await host.ready; await restart('fixture-a');
  const original = session, scope = {kind: 'private', id: session, persona: 'qx'};
  const spec = {kind: 'private', scopeId: session, persona: 'qx'};
  const text = '蔷薇折扇的颜色是墨蓝色 '+sessionNoteMarker+'。'+'去年的暮春，我们在江南的湖边买下它。'.repeat(15);
  const query = '你还记得上次蔷薇折扇的颜色吗？', toolQuestion = '请查一条本机记忆。';
  workspaceModelQueries.set(toolQuestion, '蔷薇折扇');
  assert.ok([...oldShortText].length<24);
  await turn(url, cookie, session, oldShortAsk);
  await turn(url, cookie, session, oldReplayAsk);
  await stop();
  const {openContinuitySettings} = await import('../continuity/settings.mjs');
  function setMode(mode) {
    const continuity = openContinuitySettings(data);
    try {continuity.update({...continuity.read(), mode});} finally {continuity.close();}
  }
  setMode('first');
  const episodes = join(data, 'host', 'memory', 'sessions', session, 'episodes');
  const history = async() => (await Promise.all((await readdir(episodes)).filter(name => name.endsWith('.jsonl'))
    .map(async name => (await readFile(join(episodes, name), 'utf8')).trimEnd().split('\n').map(JSON.parse)))).flat();
  const oldRows = await history();
  assert.ok(oldRows.some(r => r.role === 'assistant' && r.text.includes(archivedMarker) && !r.qx_note_sources));
  assert.ok(oldRows.some(r => r.role === 'assistant' && r.text.endsWith(oldShortText) && !r.qx_note_sources));
  const {createScopedMemory} = await import('../memory/core/store.mjs');
  const {openScopedVectorIndex} = await import('../memory/hybrid/index.mjs');
  const {createMemoryProvider} = await import('../memory/hybrid/providers.mjs');
  const file = join(data, 'host', 'qx-reviewed-memory.sqlite'), archive = createScopedMemory(file);
  const vectors = openScopedVectorIndex(join(data, 'host', 'qx-vectors-v07.sqlite'));
  try {
    archive.candidate(spec, {id: 'archive-a', text, origin: '旧会话 A'});
    const record = archive.review(spec, {action: 'approve', id: 'archive-a', rev: 1});
    archive.candidate(spec, {id: 'archive-b', text: '蔷薇折扇藏在 QX_ARCHIVE_ONLY_453。', origin: '旧会话 B'});
    archive.review(spec, {action: 'approve', id: 'archive-b', rev: 1});
    archive.candidate(spec, {id: 'archive-short', text: oldShortText, origin: '旧会话 C'});
    archive.review(spec, {action: 'approve', id: 'archive-short', rev: 1});
    const {providerKey} = createMemoryProvider({enabled: true, embedding: {url: endpoint+'/embeddings', model: 'archive-vector', dimensions: 4096}});
    const vector = Array(4096).fill(0); vector[2] = 1;
    assert.ok(vectors.put({scope, record, providerKey, vector}));
    assert.equal(vectors.candidates({scope, records: [record], providerKey, dimensions: 4096}).length, 1);
  } finally {vectors.close(); archive.close();}
  const originalBytes = await readFile(file);
  seededOldArchive = true;
  await restart('fixture-a');
  const request = (action, args = {}) => api(url, '/plugins/qx-life/memory', {action, session, ...args}, cookie);
  const semantic = (action, args = {}) => api(url, '/plugins/qx-life/semantic', {action, session, ...args}, cookie);
  const notes = async() => (await request('read')).body.notes;
  const current = async() => (await notes()).find(r => r.text === text && r.state !== 'rejected');
  const count = async() => (await turn(url, cookie, session, query)).sessionRefs;
  const edit = (action, r) => request(action, {id: r.id, rev: r.rev});
  step = 'session-archive-is-not-active';
  const old = await current();
  assert.equal(old.state, 'archived');
  assert.equal((await semantic('configure', {enabled: true, confirmLocal: true, ambient: true, embedding: 'archive-embedding'})).status, 200);
  assert.equal((await semantic('index', {id: old.id, rev: old.rev})).status, 409);
  assert.deepEqual((await semantic('search', {text: '蔷薇折扇'})).body.result.ranked, []);
  assert.equal(await count(), 0);
  assert.equal((await request('candidate', {text, origin: '合成同文草稿'})).status, 200);
  const rejectedTwin = (await notes()).find(row => row.text === text && row.state === 'candidate');
  assert.equal((await edit('reject', rejectedTwin)).status, 200);
  step = 'session-archive-select';
  if (process.env.QX_EDGE) {
    const {withNativeEdge} = await import('../acceptance/starmap-edge.mjs');
    await withNativeEdge({edge: process.env.QX_EDGE, profile: join(stage, 'edge-archive'), url, cookie, WebSocket, webGL: false},
      async({cdp, expect, evaluate}) => {
        await cdp('Page.navigate', {url: url+'/plugins/qx-life/life.html#memory'});
        await expect("document.querySelector('#memory-rows')?.textContent.includes('仅存档')");
        await evaluate("document.querySelector('[data-qx-nav=memory] [data-qx-select=archive]').click()");
        const li = "Array.from(document.querySelectorAll('#memory-rows li')).find(el=>el.textContent.includes('QX_SCOPE_COLOR_452')&&!el.textContent.includes('已拒绝'))";
        await expect(li+"?.getClientRects().length>0");
        await evaluate(li+".querySelector('button').click()");
        await expect(li+"?.textContent.includes('本会话可召回')");
      });
  } else assert.equal((await edit('approve', old)).status, 200);
  const active = await current();
  assert.equal(active.state, 'approved');
  assert.equal((await edit('approve', old)).status, 409);
  const timeline = [await count()];
  assert.equal((await semantic('index', {id: active.id, rev: active.rev})).body.result.indexed, true);
  assert.equal((await semantic('search', {text: '蔷薇折扇'})).body.result.ranked[0].text, text);
  const beforeIndexLookup = embeddingCalls;
  const viaIndex = await turn(url, cookie, session, '能说说我珍惜的物件吗？');
  assert.equal(viaIndex.sessionRefs, 1, 'the actual model request must contain the scoped synonym result exactly once');
  assert.equal(embeddingCalls, beforeIndexLookup+1, 'one local embedding query, none on tool refresh');
  step = 'session-archive-coexists-with-owner';
  const p = await q('preview', {files: [{name: 'sample/fixture.jsonl', text: JSON.stringify({id: 'owner-note', kind: 'history', text: '昨天下雨了。'})+'\n'}]});
  assert.equal(p.status, 200);
  const imported = await q('import', {previewId: p.body.previewId});
  assert.equal(imported.status, 200);
  timeline.push(await count());
  assert.equal((await semantic('configure', {enabled: true, confirmLocal: true, ambient: false, embedding: 'archive-embedding'})).status, 200);
  const beforeOptOut = embeddingCalls;
  for (const ask of repeatAsks) {
    const repeat = await turn(url, cookie, session, ask);
    assert.equal(repeat.sessionRefs, 0);
    assert.equal(repeat.sessionEcho, true, 'a live linked answer remains available to its original session');
  }
  assert.equal(embeddingCalls, beforeOptOut, 'opted-out turns must not query the local index');
  const viaTool = await turn(url, cookie, session, toolQuestion);
  assert.equal(viaTool.sessionRefs, 0, 'tool-round provenance is not covered by the first context frame');
  assert.equal(viaTool.memoryReplies.join('').split(sessionNoteMarker).length-1, 1, 'tool must send the note only once');
  await turn(url, cookie, session, ordinaryAsk);
  const archiveRows = await history();
  const referenced = archiveRows.filter(r => r.role === 'assistant' && (r.text.includes(sessionNoteMarker) || r.text.includes(toolAnswerMarker)));
  assert.ok(referenced.some(r => r.text.includes(toolAnswerMarker)));
  const copied = referenced.filter(r => !r.qx_note_sources);
  assert.equal(copied.length, repeatAsks.length);
  assert.ok(copied.every(r => r.text === scopedReply));
  assert.ok(referenced.filter(r => r.qx_note_sources).every(r => r.qx_note_sources.length === 1 && r.qx_note_sources[0] === active.id));
  assert.ok(archiveRows.some(r => r.role === 'assistant' && r.text.includes(ordinaryMarker) && !r.qx_note_sources));
  const alternate = await api(url, '/api/session/current', {create: true}, cookie);
  session = alternate.body.id; assert.notEqual(session, original);
  assert.deepEqual(await notes(), []);
  assert.equal((await edit('forget', active)).status, 409);
  const elsewhere = await turn(url, cookie, session, '想接着聊刚才的话题。');
  timeline.push(elsewhere.sessionRefs);
  assert.equal(elsewhere.sessionEcho, false);
  assert.equal(elsewhere.toolEcho, false);
  assert.equal(elsewhere.crossHandoff, true, 'an unassociated ordinary exchange can still appear in the handoff');
  assert.equal((await turn(url, cookie, session, toolQuestion)).sessionEcho, false);
  assert.equal((await api(url, '/api/session/current', {id: original}, cookie)).status, 200);
  session = original;
  assert.equal((await q('retract', {batchId: imported.body.batchId})).status, 200);
  timeline.push(await count());
  await restart('fixture-b'); assert.equal(session, original);
  timeline.push(await count());
  assert.deepEqual(timeline, [1, 1, 0, 1, 1]);
  step = 'session-archive-withdraw-restore';
  assert.equal((await edit('forget', active)).status, 200);
  assert.deepEqual((await semantic('search', {text: '蔷薇折扇'})).body.result.ranked, []);
  await restart('fixture-b');
  const withdrawn = await current(); assert.equal(withdrawn.state, 'forgotten');
  const after = await turn(url, cookie, session, query);
  assert.equal(after.sessionRefs, 0);
  assert.equal(after.sessionEcho, false);
  assert.equal(after.toolEcho, false);
  assert.equal(after.ordinaryHistory, true);
  assert.ok((await history()).some(r => r.role === 'assistant' && r.text.includes(toolAnswerMarker)), 'the source row remains archived');
  assert.equal((await edit('restore', withdrawn)).status, 200);
  assert.equal(await count(), 1);
  const restored = await current();
  assert.equal((await semantic('index', {id: restored.id, rev: restored.rev})).body.result.indexed, true);
  step = 'session-archive-mixed-binding';
  setMode('native');
  const hostIndex = join(data, 'host', 'memory', 'index.json');
  const originalIndex = await readFile(hostIndex), mixed = JSON.parse(originalIndex);
  mixed.sessions[session].channel_bindings = {fixture: {channel: 'fixture-not-web', account: 'fixture', peer: 'fixture'}};
  try {
    await writeFile(hostIndex, JSON.stringify(mixed));
    assert.equal((await request('read')).status, 403);
    assert.equal((await edit('forget', restored)).status, 403);
    assert.equal((await semantic('search', {text: '蔷薇折扇'})).status, 403);
    const mixedTurn = await turn(url, cookie, session, query);
    assert.equal(mixedTurn.sessionRefs, 0);
    assert.equal(mixedTurn.sessionEcho, false);
    const mixedTool = await turn(url, cookie, session, toolQuestion);
    assert.equal(mixedTool.sessionEcho, false);
    assert.equal(mixedTool.toolEcho, false);
    const before = chatCalls;
    setMode('first');
    await assert.rejects(() => turn(url, cookie, session, query), /私人交流条件/);
    assert.equal(chatCalls, before);
  } finally {await writeFile(hostIndex, originalIndex); setMode('native');}
  assert.equal((await request('candidate', {text: '雪梨配方 QX_ARCHIVE_ONLY_453。', origin: '合成候选'})).status, 200);
  const pending = (await notes()).find(n => n.state === 'candidate');
  assert.equal((await edit('reject', pending)).status, 200);
  assert.ok((await notes()).some(n => n.id === pending.id && n.state === 'rejected'));
  assert.deepEqual(await readFile(file), originalBytes);
  summary = {sessionArchiveTimeline: timeline, oldArchiveUnchanged: true, archiveEdge: !!process.env.QX_EDGE,
    staleVectorExcluded: true, scopedTool: true, mixedBindingExcluded: true, reversibleWithdrawal: true,
    sourceLinkedReplies: true, localIndexLinked: true, legacyExactEchoExcluded: true, shortQuoteExcluded: true,
    rejectedTwinNotLinked: true, verbatimFollowUpExcluded: true, crossHandoffExcluded: true, ordinaryHistoryPreserved: true, syntheticOnly: true, paidRequests: 0};
}
async function runBudgetProbe() {
  const question = '还记得那次纸鸢山谷的展览预约口令吗？';
  const context = () => fetch(url+'/api/session/context?id='+encodeURIComponent(session), {headers: {Cookie: cookie}}).then(r => r.json());
  const newFullSession = async() => {
    const previous = session;
    const made = await api(url, '/api/session/current', {create: true}, cookie);
    assert.equal(made.status, 200); session = made.body.id; assert.notEqual(session, previous);
    const initial = await context();
    assert.equal(initial.stored_messages, 0);
    assert.equal(initial.model.context_window, 8192);
    assert.equal(initial.context_estimate.reserved_output_tokens, 2048);
    const saved = await api(url, '/api/session/context', {id: session,
      context: {...initial.policy, history_enabled: true, diary_enabled: false}}, cookie);
    assert.equal(saved.status, 200);
    const current = await context();
    assert.equal(current.policy.diary_enabled, false);
    return current.context_estimate.input_tokens;
  };
  host = launch(); await host.ready; await restart('fixture-a');
  step = '8192-reference-positive-control';
  const controlEmpty = await newFullSession();
  const preview = await q('preview', {files});
  assert.equal(preview.status, 200);
  const imported = await q('import', {previewId: preview.body.previewId});
  assert.equal(imported.status, 200);
  const revision = await enableSyntheticRecall();
  const synced = await q('sync', {revision});
  assert.equal(synced.status, 200); assert.ok(synced.body.semantic.indexed>0);
  const seed = n => '无关的合成容量标尺：'+'桥'.repeat(n);
  const calibrationLength = 192;
  await turn(url, cookie, session, seed(calibrationLength));
  const calibrated = (await context()).context_estimate.input_tokens;
  const beforeControl = {budgetDrops, embeddingCalls, failedEmbeddings};
  mockError = true;
  let control;
  try {control = await turn(url, cookie, session, question);} finally {mockError = false;}
  assert.equal(embeddingCalls, beforeControl.embeddingCalls+1);
  assert.equal(failedEmbeddings, beforeControl.failedEmbeddings+1);
  assert.equal(budgetDrops, beforeControl.budgetDrops);
  assert.ok(control.formal && control.wireRead.canaryPresent, 'same 503/local note reaches the provider when it fits');
  const referenceCost = control.wireRead.input-control.wireRead.withoutReference;
  assert.ok(referenceCost >= 32);
  const cap = 8192-2048, spare = Math.floor(referenceCost/2);

  step = '8192-reference-drop-with-diary-off';
  const probeEmpty = await newFullSession();
  // Only the length of one ordinary unrelated prior turn changes. Aim halfway
  // across the observed reference cost, keeping the current question identical.
  const increase = cap-spare-control.wireRead.withoutReference+controlEmpty-probeEmpty;
  const length = calibrationLength+2*Math.floor(increase/pinnedMeter[0].estimateTokens('桥桥'));
  assert.ok(Number.isSafeInteger(length) && length>calibrationLength && length<4000);
  await turn(url, cookie, session, seed(length));
  const loaded = await context();
  assert.equal(loaded.stored_messages, 2); assert.equal(loaded.diary.count, 0);
  const projected = control.wireRead.withoutReference+loaded.context_estimate.input_tokens-calibrated;
  assert.ok(projected <= cap && projected+referenceCost>cap,
    'the held-out question fits without the real reference and overflows with it');
  const beforeFallback = {budgetDrops, embeddingCalls, failedEmbeddings, chatCalls};
  last = null; mockError = true;
  try {
    if (process.env.QX_EDGE) {
      const {withNativeEdge} = await import('../acceptance/starmap-edge.mjs');
      await withNativeEdge({edge: process.env.QX_EDGE, profile: join(stage, 'edge-budget'), webGL: false, url, cookie, WebSocket},
        async({cdp, evaluate, expect}) => {
          await cdp('Page.navigate', {url: url+'/#chat'});
          const complete = '#messages .message:not(.user,.error,[data-thinking],[data-streaming])';
          await expect("document.querySelector('#send') && !document.querySelector('#send').disabled && document.querySelectorAll("+JSON.stringify(complete)+").length===1");
          await evaluate("(()=>{const box=document.querySelector('#chat-input');box.value="+JSON.stringify(question)+
            ";box.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#chat-form').requestSubmit();return true})()");
          await expect("document.querySelectorAll("+JSON.stringify(complete)+").length===2 && Array.from(document.querySelectorAll('#messages .message.user')).some(el=>el.textContent.includes("+JSON.stringify(question)+"))");
        });
    } else await turn(url, cookie, session, question);
  } finally {mockError = false;}
  const fallback = last;
  assert.ok(fallback);
  assert.equal(embeddingCalls, beforeFallback.embeddingCalls+1, 'the offline 503 must actually be exercised');
  assert.equal(failedEmbeddings, beforeFallback.failedEmbeddings+1);
  const state = (await q('read', {view: 'memory'})).body;
  const meet = state.records.items.find(row => row.text.includes(canary));
  assert.ok(meet && state.hits.some(hit => hit.id === meet.id && hit.path === 'local'), 'exact commitment was selected locally');
  assert.equal(fallback.formal, false, 'insufficient host capacity omits the selected note from the provider request');
  assert.equal(budgetDrops, beforeFallback.budgetDrops+1, budgetWarning);
  assert.equal(chatCalls, beforeFallback.chatCalls+1, 'no maintenance request or retry in this test');
  assert.equal(fallback.model, control.model); assert.equal(fallback.tools, control.tools);
  assert.equal(fallback.wireRead.canaryPresent, false, 'the note did not leak into another provider frame');
  assert.ok(fallback.wireRead.input <= cap && fallback.wireRead.input+referenceCost>cap);
  assert.equal((await context()).stored_messages, 4, 'only the two test exchanges belong to this session');
  summary = {nativeBudgetProbe: true, contextWindow, cap, positiveControlReachedProvider: true, semantic503: true,
    hostDropWarning: true, localFallbackSelected: true, providerReceived: false, diaryDisabled: true,
    referenceEstimate: referenceCost, wireInputEstimate: fallback.wireRead.input, nativeChatEdge: !!process.env.QX_EDGE, syntheticOnly: true};
}
async function runMissedAppointment() {
  step = 'missed-appointment-plan-while-paused';
  host = launch(); await host.ready;
  await restart('fixture-b');
  const world = async(action, more = {}) => {
    const result = await api(url, '/plugins/qx-life/world', {action, ...more}, cookie);
    assert.equal(result.status, 200);
    return result.body.world;
  };
  const initial = await world('read');
  const policy = await world('policy', {rev: initial.policy.rev, paused: true, quietStart: '00:00', quietEnd: '00:00'});
  // Approach the existing 24-hour boundary through the real scheduling API.
  const age = 86_400_000, dueAt = Date.now()-age+5000, title = 'QX_MISSED_APPOINTMENT';
  const plans = await world('plan', {title, dueAt});
  const item = plans.activities.find(r => r.title === title);
  assert.equal(item?.state, 'scheduled');
  await stop();
  await delay(Math.max(0, dueAt+age-Date.now()+250));
  step = 'missed-appointment-resume-after-restart';
  await restart('fixture-b');
  assert.equal((await world('read')).policy.paused, true);
  await world('policy', {rev: policy.policy.rev, paused: false, quietStart: '00:00', quietEnd: '00:00'});
  let persisted;
  for (let i = 0; i<60; i++) {
    persisted = (await world('read')).activities.find(r => r.id === item.id);
    if (persisted?.state === 'missed')break;
    await delay(150);
  }
  assert.equal(persisted?.state, 'missed');
  if (process.env.QX_EDGE) {
    const {withNativeEdge} = await import('../acceptance/starmap-edge.mjs');
    await withNativeEdge({edge: process.env.QX_EDGE, profile: join(stage, 'edge-missed-appointment'), url, cookie, WebSocket},
      async({cdp, expect}) => {
        await cdp('Page.navigate', {url: url+'/plugins/qx-life/life.html'});
        await expect("Array.from(document.querySelectorAll('#agenda li')).some(li=>li.textContent.includes('QX_MISSED_APPOINTMENT')&&li.textContent.includes('已错过'))");
      });
  }
  step = 'missed-appointment-chat-and-completion';
  assert.equal((await turn(url, cookie, session, '我还有哪些待办？')).missedAppointment, true);
  assert.equal((await turn(url, cookie, session, '我接下来有哪些安排？')).missedAppointment, false);
  // Full future queue exhausts the ordinary three-row projection; asking
  // what was missed or left unfinished must still pick up the old reminder.
  for (let i = 1; i <= 3; i++)await world('plan', {title: '合成未来事项 '+i, dueAt: Date.now()+i*120_000});
  assert.equal((await turn(url, cookie, session, '我还有哪些待办？')).missedAppointment, false);
  assert.equal((await turn(url, cookie, session, '我错过了什么？')).missedAppointment, true);
  assert.equal((await turn(url, cookie, session, '我还没做完什么？')).missedAppointment, true);
  const cstDay = ms => Math.floor((ms+8*3600_000)/age);
  for (const q of ['昨天我错过了什么？', '我昨天还没做完什么？']) {
    const yesterday = cstDay(Date.now())-1;
    assert.equal((await turn(url, cookie, session, q)).missedAppointment, cstDay(dueAt) === yesterday, q);
  }
  assert.equal((await turn(url, cookie, session, '我今天错过了什么？')).missedAppointment, false);
  await world('complete', {id: persisted.id, rev: persisted.rev, session});
  assert.equal((await turn(url, cookie, session, '我还有哪些待办？')).missedAppointment, false);
  summary = {missedAfterRestart: true, missedAgendaEdge: !!process.env.QX_EDGE, privateChatEvidence: true, upcomingExcluded: true,
    explicitMissedAndUnfinished: true, datedMissedAndUnfinished: true, completedExcluded: true, syntheticOnly: true, paidRequests: 0};
}
async function changeDiaryFromCapability(enabled, preservedText) {
  const { withNativeEdge } = await import('../acceptance/starmap-edge.mjs');
  const width = enabled ? 640 : 1280;
  await withNativeEdge({
    edge: process.env.QX_EDGE, profile: join(stage, 'edge-diary-capability-' + enabled),
    url, cookie, WebSocket, webGL: false,
  }, async ({ cdp, evaluate, expect }) => {
    const frame = "document.querySelector('iframe.extension-frame')";
    const inside = expression => `((d,q=id=>d.querySelector(id))=>d && (${expression}))(${frame}?.contentDocument)`;
    const see = expression => expect(inside(expression));
    async function clickAt(selector) {
      const select = JSON.stringify(selector);
      await see(`q(${select})?.getClientRects().length`);
      await evaluate(inside(`(q(${select}).scrollIntoView({block:'nearest',behavior:'instant'}),true)`));
      const hit = `(()=>{const f=${frame},d=f.contentDocument,e=d.querySelector(${select});
        const r=e.getBoundingClientRect(),s=f.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
        return e.contains(d.elementFromPoint(x,y)) && document.elementFromPoint(s.x+x,s.y+y)===f && {x:s.x+x,y:s.y+y}})()`;
      await expect(hit);
      const point = await evaluate(hit);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await cdp('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
      }
    }
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp('Page.navigate', { url: url + '/#chat' });
    const lifeLink = "Array.from(document.querySelectorAll('#extension-nav a')).find(a=>a.textContent.includes('千星生活'))";
    await expect('Boolean(' + lifeLink + ')');
    await evaluate(lifeLink + '.click();true');
    await see("typeof q('[data-view=capabilities]')?.onclick==='function'");
    await clickAt('[data-view=capabilities]');
    const state = "'#capability-diary-state'";
    await see(`q(${state}).textContent === '${enabled ? '开关已关闭' : '开关已开启'}'`);
    await clickAt('[data-capability-entry=diary]');
    await see("d.activeElement===q('#life-auto-title') && !q('#private-life').hidden");
    await see(`q('#life-auto-diary').checked === ${!enabled}`);
    await clickAt('#life-auto-diary');
    await clickAt('#life-auto-save');
    await see("q('#life-auto-status').textContent === '日常设置已保存。'");
    await see(`q('#life-diary-now').disabled === ${!enabled}`);
    await clickAt('[data-view=capabilities]');
    await see(`q(${state}).textContent === '${enabled ? '开关已开启' : '开关已关闭'}'`);
    if (!enabled) {
      if (process.env.QX_HOME_SCREENSHOTS) {
        const shot = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        await writeFile(join(process.env.QX_HOME_SCREENSHOTS, 'capability-diary-off.png'), Buffer.from(shot.data, 'base64'));
      }
      await clickAt('[data-view=journal]');
      await see("q('#diary-personal-entries').textContent.includes(" + JSON.stringify(preservedText) + ")");
      await clickAt('#go-diary');
      await see("d.activeElement===q('#life-auto-title') && !q('#life-auto-diary').checked");
    }
  });
}

async function exerciseDiaryOff(trialNow, beijing, journal) {
  const priorTime = trialNow - 86_400_000;
  const prior = { day: beijing.format(new Date(priorTime)), status: 'saved', text: '前一天保存的合成日记。' };
  const db = new DatabaseSync(join(data, 'qx-memory.sqlite'));
  try {
    db.prepare("INSERT INTO qx_private_diary VALUES(?, 'saved', ?, ?)").run(prior.day, prior.text, priorTime);
  } finally {
    db.close();
  }
  const options = (await q('read', { view: 'preferences' })).body.life;
  async function change(enabled) {
    if (process.env.QX_EDGE) {
      await changeDiaryFromCapability(enabled, prior.text);
    } else {
      const { revision, autoMemory, recallPaused, modelId, dailyAt } = (await q('read', { view: 'preferences' })).body.life;
      assert.equal((await q('lifeSettings', {
        settings: { revision, enabled, autoMemory, recallPaused, modelId, dailyAt },
      })).status, 200);
    }
    assert.deepEqual((await q('read', { view: 'capabilities' })).body,
      { available: true, mode: 'private', session, diaryEnabled: enabled });
    const current = (await q('read', { view: 'preferences' })).body.life;
    for (const key of ['autoMemory', 'recallPaused', 'modelId', 'dailyAt']) {
      assert.equal(current[key], options[key], key + ' must not change');
    }
  }
  step = 'diary-capability-disable';
  await change(false);
  const before = chatCalls;
  await restart('fixture-b');
  step = 'diary-remains-off-after-restart-and-scheduler-tick';
  await delay(61_000);
  assert.equal(chatCalls - before, 0, 'no diary generation with due evidence while disabled');
  assert.equal((await q('diaryNow')).body.result.status, 'disabled-or-not-due');
  assert.equal(chatCalls - before, 0, 'manual request while disabled also cannot generate');
  assert.deepEqual((await journal()).body.life.entries, [prior]);
  step = 'diary-capability-re-enable';
  await change(true);
  return prior;
}

async function runDiarySchedule() {
  step = 'diary-schedule-configure';
  const beijing = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Shanghai'});
  const trialNow = process.env.QX_TRIAL_CLOCK_ISO ? Date.parse(process.env.QX_TRIAL_CLOCK_ISO) : Date.now();
  const expectedDay = beijing.format(new Date(trialNow));
  // Keep the evidence and the first minute tick on the same calendar day.
  const untilMidnight = Date.parse(expectedDay+'T00:00:00+08:00')+86_400_000-trialNow;
  if (untilMidnight<85_000)await delay(untilMidnight+10);
  host = launch(); await host.ready;
  await restart('fixture-b');
  const world = (action, more = {}) => api(url, '/plugins/qx-life/world', {action, ...more}, cookie);
  const policy = (await world('read')).body.world.policy;
  assert.equal((await world('policy', {rev: policy.rev, paused: false, quietStart: '00:00', quietEnd: '00:00'})).status, 200);
  const settings = (await q('read')).body.life;
  const save = await q('lifeSettings', {settings: {revision: settings.revision, enabled: true, autoMemory: true, recallPaused: false,
    modelId: 'fixture-b', dailyAt: '00:00'}});
  assert.equal(save.status, 200);
  await turn(url, cookie, session, '我平时喜欢草莓味吐司。');
  if (semanticScheduleProbe) {
    await turn(url, cookie, session, queuedExperience);
    assert.ok(!(await q('search', {query: '回形针盒'})).body.results.some(x => x.status === 'current'));
  }
  const journal = () => q('read', {view: 'journal'});
  assert.deepEqual((await journal()).body.life.entries, []);
  const prior = diaryScheduleProbe ? await exerciseDiaryOff(trialNow, beijing, journal) : null;
  const before = chatCalls;
  step = 'diary-automatic-after-host-restart';
  await restart('fixture-b');
  let diary;
  const deadline = Date.now()+75_000;
  while (Date.now()<deadline) {
    diary = (await journal()).body.life.entries.find(entry => entry.day === expectedDay);
    if (diary && (!semanticScheduleProbe ||
      (await q('search', {query: '回形针盒'})).body.results.some(x => x.status === 'current')))break;
    await delay(1000);
  }
  assert.equal(chatCalls-before, semanticScheduleProbe ? 2 : 1, 'native timer sends only due work, with no open chat or manual request');
  if (semanticScheduleProbe) {
    assert.equal(semanticScheduleCalls, 1);
    assert.ok((await q('search', {query: '回形针盒'})).body.results.some(x => x.status === 'current'));
  }
  assert.ok(diary?.text && diary.status === 'saved');
  assert.deepEqual(last.privateDialogue, []);
  const saved = chatCalls;
  step = 'saved-diary-read-in-edge-after-restart';
  await restart('fixture-b');
  assert.deepEqual((await journal()).body.life.entries, prior ? [diary, prior] : [diary]);
  const map = await fetch(url+'/plugins/qx-life/starmap/data.json', {headers: {Cookie: cookie}}).then(r => r.json());
  assert.ok(map.diary.some(r => r.date === diary.day && r.text === diary.text));
  if (process.env.QX_EDGE) {
    const {withNativeEdge} = await import('../acceptance/starmap-edge.mjs');
    await withNativeEdge({edge: process.env.QX_EDGE, profile: join(stage, 'edge-auto-diary'), url, cookie, WebSocket},
      async({cdp, evaluate, expect}) => {
        await cdp('Page.navigate', {url: url+'/plugins/qx-life/life.html'});
        const go = 'document.querySelector("[data-view=journal]")';
        await expect(go+'?.onclick');
        await evaluate(go+'.click()');
        await expect('document.querySelector("#diary-personal-entries")?.textContent.includes('+JSON.stringify(diary.text)+')');
        if (process.env.QX_HOME_SCREENSHOTS) {
          const out = await cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false});
          await writeFile(join(process.env.QX_HOME_SCREENSHOTS, 'diary-schedule.png'), Buffer.from(out.data, 'base64'));
        }
      });
  }
  step = 'daily-limit-after-second-host-restart';
  await delay(61_000);
  assert.equal(chatCalls, saved, 'first timer after second restart must not send another request');
  const after = (await q('read')).body.life;
  assert.deepEqual(after.latestDiary, diary);
  assert.equal(after.callsToday, Number(diary.day === expectedDay));
  summary = {automaticDiaryAfterRestart: true, automaticDiaryStarmap: true, journalEdge: !!process.env.QX_EDGE, repeatedTimerSuppressed: true,
    requests: chatCalls-before, ...(semanticScheduleProbe && {semanticSchedule: true, semanticScheduleCalls, emptyNextTimer: true}),
    ...(prior && { capabilityEntryEdge: Boolean(process.env.QX_EDGE), disabledAutomaticRequests: 0,
      disabledManualRequests: 0, olderDiaryPreserved: true }),
    syntheticOnly: true, paidRequests: 0};
}
async function run() {
  host = launch(); await host.ready;
  step = 'empty-qx-does-not-inherit-native-facts';
  await restart('fixture-a', 'fixture');
  const oldShared = await fetch(url+'/api/memory/facts', {headers: {Cookie: cookie}}).then(r => r.json());
  const oldRoom = await fetch(url+'/api/memory/local-facts?id='+encodeURIComponent(session), {headers: {Cookie: cookie}}).then(r => r.json());
  assert.equal((await api(url, '/api/memory/facts', {text: '# facts\n- '+legacyGlobal, revision: oldShared.revision}, cookie)).status, 200);
  assert.equal((await api(url, '/api/memory/local-facts', {id: session, text: legacyLocal, revision: oldRoom.revision}, cookie)).status, 200);
  const sameRoom = session;
  await restart('fixture-a');
  assert.equal(session, sameRoom);
  assert.equal((await q('read')).body.memory.total, 0);
  const empty = await turn(url, cookie, session, '还记得那把秋雨纸伞吗？');
  assert.ok(!empty.nativeOldReceipt && !empty.legacyGlobal && !empty.legacyLocal && !empty.nativeFactFrame && empty.legacyTools.length === 0);
  assert.equal((await q('read')).body.memory.total, 0);
  step = 'native-chat-without-import';
  const baseline = await turn(url, cookie, session, '你好');
  assert.equal(baseline.formal, false);
  assert.ok(baseline.bytes>0);
  step = 'native-model-to-synthetic-dsh-and-back';
  assert.equal(baseline.dshAvailable, false);
  const connect = (action, more = {}) => api(url, '/plugins/qx-life/connections', {action, session, ...more}, cookie);
  const started = (await connect('startRunner', {confirmRunner: true})).body.result;
  let command, dispose, expectedStatus;
  const instance = {session: {id: 'qx-fixture'}, status: 'idle', turns: [], followup(message) {this.turns.push(message);}};
  const invoke = rawInput => command.handler({agent: instance, rawInput, attachments: [], signal: AbortSignal.timeout(5000)});
  const names = ['QX_DSH_HANDOFF_SESSION', 'QX_DSH_HANDOFF_URL', 'QX_DSH_HANDOFF_TOKEN'];
  const original = names.map(name => process.env[name]);
  try {
    names.forEach((key, i) => {process.env[key] = [instance.session.id, started.url, started.token][i];});
    applyDsh({commands: {register(def) {command = def; return () => {};}}, effect(fn) {dispose = fn();},
      inject(_, fn) {fn({effect: f => f(), workingDirectory: {host: () => undefined, get: () => stage},
        permissionPresets: {current: () => 'fixture', resolve: () => ({sandbox: 'read-only'})}, approval: {overrideOf: () => 'ask'}});}}, {enabled: true});
  } finally {names.forEach((name, i) => {if (original[i] === undefined)delete process.env[name]; else process.env[name] = original[i];});}
  try {
    step = 'dsh-bad-draft-must-not-fault-plugin';
    for (const prompt of ['提交空白草稿', '查一下无效编号', '查一下未知编号']) {
      const reply = JSON.parse((await turn(url, cookie, session, prompt)).dshResult);
      assert.deepEqual(reply.result, {status: prompt === '查一下未知编号' ? 'not-found' : 'invalid'});
      assert.equal((await q('read')).status, 200);
    }
    assert.equal((await connect('dispatchView')).body.result.draft, undefined);
    step = 'native-model-to-synthetic-dsh-and-back';
    const draftTurn = await turn(url, cookie, session, '请起草 DSH 合成委托');
    assert.match(draftTurn.dshResult, /待主人确认/);
    const draft = (await connect('dispatchView')).body.result.draft;
    assert.equal(draft.title, '合成工程');
    assert.equal((await connect('status', {id: draft.id})).body.result, null);
    const waiting = invoke('receive');
    let receiver;
    for (let i = 0; i<40 && !receiver; i++) {
      receiver = (await connect('dispatchView')).body.result.receiver;
      if (!receiver)await delay(20);
    }
    assert.equal(receiver.directory, stage);
    const confirmed = {id: draft.id, key: receiver.key, confirmOwner: true};
    for (const changed of [{confirmOwner: false}, {id: 'other'}, {key: 'other'}, {session: 'other'}])
      assert.equal((await connect('dispatch', {...confirmed, ...changed})).status, 409);
    assert.equal(instance.turns.length, 0);
    assert.equal((await connect('dispatch', confirmed)).body.result.status, 'claimed');
    assert.equal((await connect('dispatch', confirmed)).status, 409);
    const reply = await waiting;
    assert.equal(instance.turns.length, 1);
    assert.match(instance.turns[0].content[0].text, /核对合成样例的计数/);
    const claim = /complete (\S+) /u.exec(reply.text)[1];
    assert.match((await turn(url, cookie, session, '查一下 DSH 合成委托')).dshResult, /claimed/);
    assert.equal((await invoke('complete '+claim+' '+draft.id+' succeeded QX_DSH_RECEIPT')).kind, 'success');
    expectedStatus = {id: draft.id, status: 'succeeded'};
    const appendedTurn = await turn(url, cookie, session, '查一下 DSH 合成委托', {append: dshAppend});
    assert.deepEqual(JSON.parse(appendedTurn.dshResult).result, expectedStatus);
    assert.ok(appendedTurn.dshAppended, 'control: same request was continued with the accepted follow-up');
    assert.deepEqual((await connect('dispatchView')).body.result.latest, expectedStatus);
    assert.equal((await connect('receipt', {id: draft.id})).body.result.resultSummary, 'QX_DSH_RECEIPT');
  } finally {dispose(); await connect('stopRunner');}
  step = 'dsh-turn-not-replayed-as-life';
  {
    const archive = await (await fetch(url+'/api/session?id='+session, {headers: {Cookie: cookie}})).json();
    assert.ok(archive.some(row => row.role === 'assistant' && row.text === dshEcho), 'control: the synthetic paraphrase was saved in native chat');
    const episodes = join(data, 'host', 'memory', 'sessions', session, 'episodes');
    const episode = (await readdir(episodes)).filter(name => name.endsWith('.jsonl')).sort().at(-1);
    const rows = (await readFile(join(episodes, episode), 'utf8')).trimEnd().split('\n').map(JSON.parse);
    const ticketIndex = rows.findLastIndex(row => row.name === 'qx_dsh_handoff');
    const [ticket, addition, echo] = rows.slice(ticketIndex, ticketIndex+3);
    assert.equal(ticket.origin.plugin, 'qx-life');
    assert.deepEqual(ticket.result, expectedStatus);
    assert.equal(addition.text, dshAppend);
    assert.match(addition.external_message_id, /^web_/u);
    assert.equal(echo.text, dshEcho);
    const primary = rows[ticketIndex-1];
    assert.equal(primary.text, '查一下 DSH 合成委托');
    assert.ok([primary, ticket, addition, echo].every(row => row.qx_turn === primary.id), 'native same-turn relation survives archive');
    const current = session;
    for (const text of ['已停止工程连接', '早上的风好舒服']) {
      if (text === '早上的风好舒服')await restart('fixture-a');
      assert.equal(session, current);
      const followUp = await turn(url, cookie, session, text);
      assert.equal(followUp.dshAvailable, false);
      assert.equal(followUp.includesEngineering, false, 'same-turn DSH paraphrase must not reenter later life chat');
      assert.equal(followUp.hasLifeControl, true);
      assert.equal(followUp.hasAppendHistory, true, 'the owner’s own addition remains life history');
      const preview = await api(url, '/plugins/qx-life/continuity', {action: 'preview', session}, cookie);
      assert.equal(preview.status, 200);
      assert.ok(preview.body.rows.some(row => row.text === '你好'));
      assert.equal(includesEngineering(preview.body), false);
      assert.equal((await q('read')).body.memory.total, 0);
    }
  }
  step = 'local-novelai-chat-draft';
  const drawCommand = 'NovelAI 画图 横图：paper lantern, moonlight, watercolor';
  const countsBeforeDraw = [chatCalls, embeddingCalls, rerankCalls];
  const draftText = await turn(url, cookie, session, drawCommand, {local: true});
  assert.match(draftText, /未出图或扣费/u);
  const envelope = JSON.parse(draftText.match(/```json\n(.+)\n```/u)[1]);
  const knownDraft = previewNovelArt(envelope.draft);
  assert.equal(envelope.requestHash, knownDraft.requestHash);
  assert.deepEqual([knownDraft.model, knownDraft.width, knownDraft.height, knownDraft.generationCount], ['nai-diffusion-5-full', 1216, 832, 1]);
  const panel = await api(url, '/plugins/qx-life/novel-art', {action: 'preview', session, draft: envelope.draft}, cookie);
  assert.equal(panel.status, 200);
  assert.equal(panel.body.requestHash, envelope.requestHash);
  const features = (action, input) => api(url, '/plugins/qx-life/specialties', {action, session, input}, cookie);
  const switches = (await features('read')).body.value.switches;
  const disabledNovel = await features('switches', {...switches, novel: false});
  assert.equal(disabledNovel.status, 200);
  assert.match(await turn(url, cookie, session, drawCommand, {local: true}), /停用/u);
  assert.equal((await features('switches', {...disabledNovel.body.value, novel: true})).status, 200);
  const another = await api(url, '/api/session/current', {create: true}, cookie);
  assert.equal(another.status, 200);
  assert.notEqual(another.body.id, session);
  await assert.rejects(turn(url, cookie, session, drawCommand, {local: true, omitExpected: true}), /会话或授权已变化/u);
  assert.equal((await api(url, '/api/session/current', {id: session}, cookie)).status, 200);
  assert.deepEqual([chatCalls, embeddingCalls, rerankCalls], countsBeforeDraw);
  step = 'preview-confirm-and-replay';
  const nativeFacts = () => fetch(url+'/api/memory/facts', {headers: {Cookie: cookie}}).then(r => r.json());
  const originalFacts = (await nativeFacts()).text;
  assert.equal(typeof originalFacts, 'string');
  assert.equal((await q('read')).body.memory.total, 0);
  assert.deepEqual((await q('read', {view: 'memory'})).body.records.items, []);
  const p = await q('preview', {files});
  assert.equal(p.status, 200);
  assert.ok(p.body.previewId);
  assert.equal((await q('read')).body.memory.total, 0);
  assert.equal((await q('import', {previewId: p.body.previewId, session: 'web_'+'f'.repeat(32)})).status, 409);
  const imported = await q('import', {previewId: p.body.previewId});
  assert.equal(imported.status, 200); assert.ok(imported.body.batchId);
  const batchId = imported.body.batchId;
  assert.equal((await q('import', {previewId: p.body.previewId})).body.batchId, batchId);
  assert.equal((await q('read')).body.memory.batches.length, 1);
  step = 'confirmed-ledger-browse';
  const callCount = chatCalls;
  const {memory:checked, records} = (await q('read', {view: 'memory'})).body;
  assert.equal(checked.active, 3);
  assert.equal(records.items.length, 3);
  assert.ok(records.items.some(x => x.text.includes(canary) && x.file.endsWith('首批记忆.jsonl') && x.line === 2));
  assert.doesNotMatch(JSON.stringify(records), /NO_CURRENT|GROUP_ONLY|CODE_ONLY/);
  assert.equal((await q('read', {view: 'memory', offset: -1})).status, 400);
  assert.deepEqual((await q('read', {view: 'memory', offset: 36})).body.records, records);
  assert.equal((await q('read', {view: 'memory', session: 'web_'+'f'.repeat(32)})).status, 409);
  const anonymous = await fetch(url+'/plugins/qx-life/private', {redirect: 'manual', method: 'POST',
    headers: {'Content-Type': 'application/json'}, body: JSON.stringify({action: 'read', view: 'memory'})});
  assert.equal(anonymous.ok, false);
  assert.doesNotMatch(await anonymous.text(), /QX_FORMAL/);
  assert.equal((await nativeFacts()).text, originalFacts);
  assert.equal(chatCalls, callCount);
  step = 'starmap-shares-the-migrated-ledger';
  const vault = openAssetVault(data, 'native-desktop-owner');
  try {
    const assets = vault.previewFiles([{name: '合成归档/认识/雪.md', bytes: Buffer.from('窗外落了第一场雪。')}], 'archive-fixture');
    vault.confirm(assets.batchId, assets.digest);
    const fixtureLetter = vault.previewFiles([{name: '私人信件/合成信件.md', bytes: Buffer.from('# 合成信件\nPRIVATE_LETTER_BODY_CANARY '+ '杉'.repeat(3070)+'QX_OTHER_LETTER_TAIL')}], 'letter-fixture');
    vault.confirm(fixtureLetter.batchId, fixtureLetter.digest);
    const book = openNotebook({db: vault.db, vault});
    book.inherit({kind: 'letter', id: fixtureLetter.items[0].id, confirm: true});
    const world = vault.previewFiles([
      {name: 'life.json', bytes: Buffer.from('{"version":1}')},
      {name: 'diary/2026-12-14.md', bytes: Buffer.from('# 合成旧世界日记\n只在这个世界显示的露珠。')},
      {name: 'room/认识/月.md', bytes: Buffer.from('只在这个世界显示的月亮。')},
      {name: 'conversations/2026-12-14.jsonl', bytes: Buffer.from('{"role":"user","content":"UNSCOPED_STARMAP_CANARY"}\n')},
    ], 'world-fixture');
    vault.confirm(world.batchId, world.digest);
  } finally {vault.close();}
  const mapPath = '/plugins/qx-life/starmap/';
  const getMap = part => fetch(url+mapPath+part, {headers: {Cookie: cookie}, signal: AbortSignal.timeout(3000)});
  assert.equal(await (await fetch(url+mapPath+'data.json', {redirect: 'manual'})).json().then(x => x.world ?? null, () => null), null);
  assert.equal((await getMap('starmap.html')).status, 200);
  const stars = await (await getMap('data.json')).json();
  assert.equal(stars.world, 'local');
  assert.equal(stars.wiki.length, 1);
  assert.match(stars.wiki[0].text, /第一场雪/);
  const worldKey = stars.worlds.find(x => x.id !== 'local')?.id;
  assert.ok(worldKey);
  const oldWorld = await (await getMap('data.json?world='+worldKey)).json();
  assert.match(oldWorld.diary[0].text, /露珠/);
  assert.match(oldWorld.wiki[0].text, /月亮/);
  assert.equal(oldWorld.coverage, 'partial');
  assert.doesNotMatch(JSON.stringify(oldWorld), /UNSCOPED_STARMAP_CANARY|第一场雪|QX_FORMAL/);
  assert.equal((await getMap('read.json?ref='+oldWorld.diary[0].ref)).status, 404);
  const star = stars.memory.find(x => x.text.includes(canary));
  assert.ok(star);
  assert.equal(stars.memory.some(x => x.text.includes('NO_CURRENT')), false);
  assert.ok((await (await getMap('read.json?ref='+star.ref)).json()).content.includes(canary));
  step = 'formal-memory-and-ambient-request';
  const explicit = await turn(url, cookie, session, '还记得那次纸鸢山谷的展览预约口令吗？');
  assert.equal(explicit.formal, true); assert.equal(explicit.unsafe, false);
  const {hits} = (await q('read', {view: 'memory'})).body;
  assert.ok(hits.some(x => x.kind === 'commitment' && x.source.endsWith('冬展.md') && x.file.endsWith('首批记忆.jsonl') && x.line === 2));
  assert.doesNotMatch(JSON.stringify(hits), /QX_FORMAL/);
  const plain = await turn(url, cookie, session, '你好');
  assert.equal(plain.formal, false); assert.equal(plain.semantic, false);
  assert.equal(plain.tools, baseline.tools);
  step = 'grounded-adult-topics-in-ordinary-private-chat';
  const adult = await turn(url, cookie, session, '想聊聊成年人自愿的亲密关系和性健康。');
  assert.deepEqual(adult.privateDialogue, []);
  assert.equal(adult.model, baseline.model);
  assert.equal(adult.tools, baseline.tools);
  assert.equal(adult.formal || adult.semantic || adult.identityRecall || adult.unsafe || adult.workspaceAuto || adult.assets, false);
  const engineering = await turn(url, cookie, session, '检查工程仓库的接口文档。');
  assert.deepEqual(engineering.privateDialogue, []);
  step = 'migration-inventory-and-live-workspace-tool';
  const broad = await turn(url, cookie, session, '你还记得搬家前还有什么吗？');
  assert.equal(broad.inventory, true); assert.equal(broad.identityRecall, false); assert.equal(broad.unsafe, false);
  step = 'explicit-identity';
  const identify = await turn(url, cookie, session, '你是谁？介绍一下你自己。');
  assert.equal(identify.identity, true);
  const assets = await turn(url, cookie, session, '新家的生活资产有哪些？');
  assert.equal(assets.assets, true);
  const letter = await turn(url, cookie, session, '你知道我给你写了信吗？');
  assert.equal(letter.letters, true);
  assert.equal(letter.letterContents, false);
  assert.equal((await turn(url, cookie, session, '你读过我的信吗？')).letters, true);
  assert.equal((await turn(url, cookie, session, '你收到短信了吗？')).letters, false);
  step = 'private-letter-ordinal-and-page';
  const syntheticLetter = 'QX_SECOND_LETTER '+('光'.repeat(3070))+'QX_LETTER_FINAL_PAGE';
  const letterVault = openAssetVault(data, 'native-desktop-owner');
  let createdLetter;
  try {
    const book = openNotebook({db: letterVault.db, vault: letterVault});
    createdLetter = book.write({action: 'create', kind: 'letter', title: '合成新信', body: syntheticLetter}).item;
  } finally {letterVault.close();}
  const noLetter = async text => {
    const r = await turn(url, cookie, session, text);
    assert.ok(!r.newLetter && !r.letterContents, text);
    assert.equal(r.memoryReplies.length, 2);
    for (const receipt of r.memoryReplies)assert.match(receipt, /本轮不展开这封信|没有可续读的页/u);
  };
  const asked = await turn(url, cookie, session, countLetters);
  // The model chose the private read tool on its own. A count question is
  // not an owner opt-out, so it may inspect its own letters instead of being
  // denied for lacking a magic phrase in this turn.
  assert.ok(asked.letters && asked.letterContents);
  assert.match(asked.memoryReplies[0], /QX_SECOND_LETTER/u);
  if (!budgetProbe) {
    step = 'self-directed-letter-open';
    const autonomous = await turn(url, cookie, session, '现在呢？折腾了很久了，可以看了吗？');
    assert.match(autonomous.memoryReplies[0], /QX_SECOND_LETTER/u);
    assert.match(autonomous.memoryReplies[1], /PRIVATE_LETTER_BODY_CANARY/u);
    step = 'owner-natural-letters-and-follow-up';
    const inspected = await turn(url, cookie, session, inspectLetters);
    assert.ok(inspected.letters && inspected.newLetter && inspected.letterContents,
      'the exact bounded owner request must select both originals, not only expose a count');
    assert.equal(inspected.memoryReplies.length, 2);
    assert.match(inspected.memoryReplies[0], /QX_SECOND_LETTER/u);
    assert.match(inspected.memoryReplies[1], /PRIVATE_LETTER_BODY_CANARY/u);
    const followed = await turn(url, cookie, session, followLetters);
    assert.ok(followed.letters && followed.newLetter && followed.letterContents);
    assert.equal(followed.memoryReplies.length, 2);
    assert.match(followed.memoryReplies[0], /QX_LETTER_FINAL_PAGE/u);
    assert.match(followed.memoryReplies[1], /QX_OTHER_LETTER_TAIL/u);
    step = 'native-short-letter-follow-up';
    const pair = await turn(url, cookie, session, pairFollow);
    assert.ok(pair.letters && pair.newLetter && pair.letterContents, '那两封呢？ must continue reading both previously opened letters');
    assert.match(pair.memoryReplies[0], /QX_LETTER_FINAL_PAGE/u);
    assert.match(pair.memoryReplies[1], /QX_OTHER_LETTER_TAIL/u);
    step = 'natural-letter-invitations-bind-to-the-current-owner-topic';
    await turn(url, cookie, session, countLetters);
    const retried = await turn(url, cookie, session, retryTwoLetters);
    assert.ok(retried.letters && retried.newLetter && retried.letterContents,
      'clear same-chat retry must open the two letters already discussed, not return an empty authority');
    assert.match(retried.memoryReplies[0], /QX_LETTER_FINAL_PAGE/u);
    assert.match(retried.memoryReplies[1], /QX_OTHER_LETTER_TAIL/u);
    const box = await turn(url, cookie, session, retryLetterbox);
    assert.ok(box.letters && box.newLetter && box.letterContents);
    assert.match(box.memoryReplies[0], /QX_LETTER_FINAL_PAGE/u);
    assert.match(box.memoryReplies[1], /QX_OTHER_LETTER_TAIL/u);
    const natural = await turn(url, cookie, session, naturalLetters);
    assert.ok(natural.letters && natural.newLetter && natural.letterContents);
    assert.match(natural.memoryReplies[0], /QX_LETTER_FINAL_PAGE/u);
    assert.match(natural.memoryReplies[1], /QX_OTHER_LETTER_TAIL/u);
    await noLetter('不要再帮我读信。');
    await noLetter(followLetters);
    for (const text of unrelatedLetters) {
      await turn(url, cookie, session, '请读第一封信');
      await noLetter(text);
    }
    const refuseBodies = await turn(url, cookie, session, letterCountOnly);
    assert.ok(!refuseBodies.newLetter && !refuseBodies.letterContents);
    assert.doesNotMatch(refuseBodies.memoryReplies.join('\n'), /QX_LETTER_FINAL_PAGE|QX_OTHER_LETTER_TAIL/u);
    for (const text of declineLetters) {
      const denied = await turn(url, cookie, session, text);
      assert.ok(!denied.letters && !denied.newLetter && !denied.letterContents, text);
      assert.doesNotMatch(denied.memoryReplies.join('\n'), /QX_LETTER_FINAL_PAGE|QX_OTHER_LETTER_TAIL/u);
    }
    const afterDenial = await turn(url, cookie, session, followLetters);
    assert.ok(!afterDenial.letters && !afterDenial.newLetter && !afterDenial.letterContents);
    await turn(url, cookie, session, '请读第一封信');
    const retryOne = await turn(url, cookie, session, retryLetterbox);
    assert.ok(retryOne.letters && retryOne.newLetter && !retryOne.letterContents);
    assert.match(retryOne.memoryReplies[0], /QX_LETTER_FINAL_PAGE/u);
    assert.match(retryOne.memoryReplies[1], /本轮不展开这封信|没有可续读的页/u);
    step = 'retry-exactly-one-letter-after-restart';
    const firstOnly = async text => {
      const r = await turn(url, cookie, session, text);
      assert.ok(r.newLetter && !r.letterContents, text);
      assert.match(r.memoryReplies[0], /QX_LETTER_FINAL_PAGE/u);
      assert.match(r.memoryReplies[1], /本轮不展开这封信|没有可续读的页/u);
    };
    await restart('fixture-a');
    for (const text of [...repeatReads, followLetters, ...narrowReads, pairFollow])await firstOnly(text);
    const all = await turn(url, cookie, session, allAgain);
    assert.ok(all.newLetter && all.letterContents);
    assert.match(all.memoryReplies[0], /QX_LETTER_FINAL_PAGE/u);
    assert.match(all.memoryReplies[1], /QX_OTHER_LETTER_TAIL/u);
    for (const text of secondReads) {
      const other = await turn(url, cookie, session, text);
      assert.ok(!other.newLetter && other.letterContents, text);
      assert.match(other.memoryReplies[0], /本轮不展开这封信|没有可续读的页/u);
      assert.match(other.memoryReplies[1], /QX_OTHER_LETTER_TAIL/u);
    }
    const reopen = await turn(url, cookie, session, bothAgain);
    assert.ok(reopen.newLetter && reopen.letterContents);
    assert.match(reopen.memoryReplies[0], /QX_LETTER_FINAL_PAGE/u);
    assert.match(reopen.memoryReplies[1], /QX_OTHER_LETTER_TAIL/u);
    await turn(url, cookie, session, '请读第一封信');
    await restart('fixture-a');
    await firstOnly(followLetters);
    const countFirst = await turn(url, cookie, session, '请只确认第一封信有没有保存。');
    assert.ok(countFirst.letters && !countFirst.newLetter && !countFirst.letterContents);
    const namedOne = await turn(url, cookie, session, openThatLetter);
    assert.ok(namedOne.letters && namedOne.newLetter && !namedOne.letterContents);
    assert.match(namedOne.memoryReplies[0], /QX_LETTER_FINAL_PAGE/u);
    assert.match(namedOne.memoryReplies[1], /本轮不展开这封信|没有可续读的页/u);
    const countsOnly = await turn(url, cookie, session, countLetters);
    // A fresh count question still leaves an autonomous read available.
    // No owner refusal was spoken, so the tool result may carry the originals.
    assert.ok(countsOnly.letters && countsOnly.letterContents);
    assert.equal(countsOnly.memoryReplies.length, 2);
    assert.match(countsOnly.memoryReplies[0], /QX_SECOND_LETTER/u);
    assert.match(countsOnly.memoryReplies[1], /PRIVATE_LETTER_BODY_CANARY/u);
    for (const text of repeatReads)await noLetter(text);
    const afterCounts = await turn(url, cookie, session, followLetters);
    assert.ok(afterCounts.letters && !afterCounts.letterContents && !afterCounts.newLetter);
    assert.equal(afterCounts.memoryReplies.length, 2);
    for (const receipt of afterCounts.memoryReplies)assert.match(receipt, /本轮不展开这封信|没有可续读的页/u);
    step = 'letter-choice-follows-visible-history-after-rewind';
    const page = () => fetch(url+'/api/session?id='+session+'&limit=12', {headers: {Cookie: cookie}}).then(r => r.json());
    const rewindLast = async text => {
      const before = await page(), row = before.items.findLast(r => r.role === 'user');
      assert.equal(row.text, text);
      const undo = await api(url, '/api/session/rewind', {session, id: row.id, revision: before.qxHistoryRevision, confirmed: true}, cookie);
      assert.equal(undo.status, 200);
      assert.ok(!(await page()).items.some(r => r.id === row.id));
    };
    await turn(url, cookie, session, countLetters);
    await turn(url, cookie, session, inspectLetters);
    await rewindLast(inspectLetters);
    await noLetter(pairFollow);
    await turn(url, cookie, session, '请读第一封信');
    await turn(url, cookie, session, secondOnly);
    await rewindLast(secondOnly);
    await firstOnly(followLetters);
    await restart('fixture-a');
    await firstOnly(retryLetterbox);
    step = 'retracted-request-does-not-authorize-letter-pages';
    const anchor = '请读第一封信，仔细看看小纸船。';
    assert.ok((await turn(url, cookie, session, anchor)).newLetter);
    const source = (await page()).items.findLast(r => r.role === 'user' && r.text === anchor);
    const ledger = new DatabaseSync(join(data, 'qx-memory.sqlite'), {readOnly: true});
    try {
      const saved = ledger.prepare('SELECT pins FROM qx_letter_selection WHERE session=? AND message=?').get(session, source.id);
      assert.deepEqual(JSON.parse(saved.pins), [[1, {id: createdLetter.id, rev: createdLetter.rev}]]);
    } finally {ledger.close();}
    const quote = (action, more) => api(url, '/plugins/qx-life/local-quote', {session, action, ...more}, cookie);
    const lookup = await quote('quote', {role: 'user', query: anchor});
    assert.equal(lookup.status, 200);
    assert.equal(lookup.body.results.length, 1);
    assert.equal((await quote('revokeQuote', {id: lookup.body.results[0].id})).status, 200);
    await noLetter(followLetters);
    await noLetter(retryLetterbox);
    const badFirst = await turn(url, cookie, session, '你能打开第一封信吗？');
    assert.match(badFirst.memoryReplies[0], /没有这一页/u);
    assert.match(badFirst.memoryReplies[1], /QX_LETTER_FINAL_PAGE/u);
    const wrongSecond = await turn(url, cookie, session, '你能读出第一封信写的内容吗？');
    assert.match(wrongSecond.memoryReplies[0], /QX_LETTER_FINAL_PAGE/u);
    assert.match(wrongSecond.memoryReplies[1], /本轮不展开这封信|没有可续读的页/u);
    assert.doesNotMatch(wrongSecond.memoryReplies[1], /PRIVATE_LETTER_BODY_CANARY|QX_OTHER_LETTER_TAIL/u);
  }
  const first = await turn(url, cookie, session, '请读第一封信');
  assert.ok(first.newLetter && first.letterPage && !first.letterContents);
  assert.doesNotMatch(JSON.stringify((await q('read', {view: 'memory'})).body.hits), /QX_SECOND_LETTER|QX_LETTER_FINAL_PAGE/);
  const second = await turn(url, cookie, session, '请打开第二封信，并告诉我它写了什么。');
  assert.ok(second.letterContents && !second.newLetter && !second.letterPage);
  const both = await turn(url, cookie, session, '请读那两封信');
  assert.ok(both.letterContents && both.newLetter);
  const no = await turn(url, cookie, session, '不要读第一封信');
  assert.ok(!no.letterContents && !no.newLetter && !no.letterPage);
  if (!budgetProbe) {
    step = 'native-letter-follow-up-survives-restart-and-real-user-history';
    const sameLetterSession = session;
    await turn(url, cookie, session, inspectLetters);
    for (let i = 0; i<3; i++)await turn(url, cookie, session, followLetters);
    await restart('fixture-a');
    assert.equal(session, sameLetterSession);
    const pairAfterRestart = await turn(url, cookie, session, pairFollow);
    assert.ok(pairAfterRestart.letters && pairAfterRestart.newLetter && pairAfterRestart.letterContents);
    const letterAfterRestart = await turn(url, cookie, session, followLetters);
    assert.ok(letterAfterRestart.letters && letterAfterRestart.newLetter && letterAfterRestart.letterContents);
    assert.match(letterAfterRestart.memoryReplies[0], /QX_LETTER_FINAL_PAGE/u);
    assert.match(letterAfterRestart.memoryReplies[1], /QX_OTHER_LETTER_TAIL/u);
    step = 'restart-must-not-widen-narrowed-letter-selection';
    const narrowed = await turn(url, cookie, session, narrowFollow);
    assert.ok(narrowed.letters && narrowed.newLetter && !narrowed.letterContents);
    await restart('fixture-a');
    const afterNarrow = await turn(url, cookie, session, followLetters);
    assert.ok(afterNarrow.newLetter && !afterNarrow.letterContents, 'restarting after a narrower request must only resume that letter');
    assert.match(afterNarrow.memoryReplies[0], /QX_LETTER_FINAL_PAGE/u);
    assert.doesNotMatch(afterNarrow.memoryReplies.join('\n'), /QX_OTHER_LETTER_TAIL/u);
    await turn(url, cookie, session, '我们改聊一下天气。');
    await noLetter(retryLetterbox);
    const unrelatedAfterRestart = await turn(url, cookie, session, followLetters);
    assert.ok(!unrelatedAfterRestart.letters && !unrelatedAfterRestart.newLetter && !unrelatedAfterRestart.letterContents);
    await turn(url, cookie, session, countLetters);
    await restart('fixture-a');
    assert.equal(session, sameLetterSession);
    const countAfterRestart = await turn(url, cookie, session, followLetters);
    assert.ok(countAfterRestart.letters && !countAfterRestart.newLetter && !countAfterRestart.letterContents);
    for (const receipt of countAfterRestart.memoryReplies)assert.match(receipt, /本轮不展开这封信|没有可续读的页/u);
    const pairAfterCount = await turn(url, cookie, session, pairFollow);
    assert.ok(pairAfterCount.letters && !pairAfterCount.newLetter && !pairAfterCount.letterContents);
    for (const receipt of pairAfterCount.memoryReplies)assert.match(receipt, /本轮不展开这封信|没有可续读的页/u);
    step = 'native-letter-follow-up-source-change-and-scope';
    await turn(url, cookie, session, inspectLetters);
    const original = session, alternate = await api(url, '/api/session/current', {create: true}, cookie);
    assert.equal(alternate.status, 200); assert.notEqual(alternate.body.id, original);
    session = alternate.body.id;
    const fresh = await turn(url, cookie, session, followLetters);
    assert.ok(!fresh.letters && !fresh.newLetter && !fresh.letterContents);
    const noPair = await turn(url, cookie, session, pairFollow);
    assert.ok(!noPair.letters && !noPair.newLetter && !noPair.letterContents);
    await noLetter(retryLetterbox);
    const noContext = await turn(url, cookie, session, retryTwoLetters);
    assert.ok(!noContext.letters && !noContext.newLetter && !noContext.letterContents);
    assert.equal((await api(url, '/api/session/current', {id: original}, cookie)).status, 200);
    session = original;
    await turn(url, cookie, session, '请不要读两封信。');
    const noCarry = await turn(url, cookie, session, followLetters);
    assert.ok(!noCarry.letters && !noCarry.newLetter && !noCarry.letterContents);
    const declinedPair = await turn(url, cookie, session, pairFollow);
    assert.ok(!declinedPair.letters && !declinedPair.newLetter && !declinedPair.letterContents);
    await noLetter(retryLetterbox);
    const deniedAgain = await turn(url, cookie, session, retryTwoLetters);
    assert.ok(!deniedAgain.letters && !deniedAgain.newLetter && !deniedAgain.letterContents);
    await turn(url, cookie, session, inspectLetters);
    const changedLetter = await api(url, '/plugins/qx-life/assets-state', {action: 'notebookWrite', session, change: {
      action: 'edit', id: createdLetter.id, rev: createdLetter.rev, body: 'QX_UNREQUESTED_NEW_REVISION '+('松'.repeat(3070)),
    }}, cookie);
    assert.equal(changedLetter.status, 200);
    const changedSource = await turn(url, cookie, session, followLetters);
    assert.ok(changedSource.letters && !changedSource.newLetter && changedSource.letterContents);
    assert.match(changedSource.memoryReplies[0], /本轮不展开这封信|没有可续读的页/u);
    assert.match(changedSource.memoryReplies[1], /QX_OTHER_LETTER_TAIL/u);
    assert.doesNotMatch(JSON.stringify(changedSource.memoryReplies), /QX_UNREQUESTED_NEW_REVISION|QX_LETTER_FINAL_PAGE/u);
    await restart('fixture-a');
    assert.equal(session, sameLetterSession);
    const editedAfterRestart = await turn(url, cookie, session, followLetters);
    assert.ok(editedAfterRestart.letters && !editedAfterRestart.newLetter && !editedAfterRestart.letterContents);
    assert.doesNotMatch(JSON.stringify(editedAfterRestart.memoryReplies), /QX_UNREQUESTED_NEW_REVISION|QX_LETTER_FINAL_PAGE|QX_OTHER_LETTER_TAIL/u);
    for (const receipt of editedAfterRestart.memoryReplies)assert.match(receipt, /本轮不展开这封信|没有可续读的页/u);
    const row = changedLetter.body.item;
    const reversed = await api(url, '/plugins/qx-life/assets-state', {action: 'notebookWrite', session, change: {
      action: 'edit', id: row.id, rev: row.rev, body: syntheticLetter,
    }}, cookie);
    assert.equal(reversed.status, 200);
    await turn(url, cookie, session, inspectLetters);
    const context = await fetch(url+'/api/session/context?id='+encodeURIComponent(session), {headers: {Cookie: cookie}}).then(r => r.json());
    const useHistory = value => api(url, '/api/session/context', {id: session, context: {...context.policy, history_enabled: value}}, cookie);
    assert.equal((await useHistory(false)).status, 200);
    const disabledPair = await turn(url, cookie, session, pairFollow);
    assert.ok(!disabledPair.letters && !disabledPair.newLetter && !disabledPair.letterContents);
    const historyOff = await turn(url, cookie, session, followLetters);
    assert.ok(!historyOff.letters && !historyOff.newLetter && !historyOff.letterContents);
    assert.equal((await useHistory(true)).status, 200);
    step = 'clock-adjustment-never-grants-letter-access';
    await turn(url, cookie, session, '请读第一封信');
    await shiftOwnerStamp('请读第一封信', 3406);
    await noLetter(followLetters);
    step = 'a-deleted-letter-never-rebinds-by-position';
    await turn(url, cookie, session, '请读第一封信');
    const removed = await api(url, '/plugins/qx-life/assets-state', {action: 'notebookWrite', session, change: {
      action: 'delete', id: reversed.body.item.id, rev: reversed.body.item.rev, confirm: true}}, cookie);
    assert.equal(removed.status, 200);
    await restart('fixture-a');
    for (const text of [pairFollow, followLetters, ...repeatReads])await noLetter(text);
    step = 'a-withdrawn-import-never-rebinds-by-position';
    const shelf = openAssetVault(data, 'native-desktop-owner');
    let batch;
    try {
      batch = shelf.previewFiles([{name: '私人信件/新信.md', bytes: Buffer.from(syntheticLetter)}], 'another-letter-source');
      shelf.confirm(batch.batchId, batch.digest);
      openNotebook({db: shelf.db, vault: shelf}).inherit({kind: 'letter', id: batch.items[0].id, confirm: true});
    } finally {shelf.close();}
    assert.ok((await turn(url, cookie, session, '请读第一封信')).newLetter);
    const withdrawn = await api(url, '/plugins/qx-life/assets-state', {action: 'retract', session, batchId: batch.batchId, confirmed: true}, cookie);
    assert.equal(withdrawn.status, 200);
    await restart('fixture-a');
    for (const text of [retryLetterbox, pairFollow, followLetters])await noLetter(text);
    const allRemaining = await turn(url, cookie, session, allAgain);
    assert.ok(allRemaining.letterContents && !allRemaining.newLetter);
    assert.match(allRemaining.memoryReplies[0], /QX_OTHER_LETTER_TAIL/u);
    step = 'inventory-can-identify-but-never-open-or-reassign';
    const changedShelf = await api(url, '/plugins/qx-life/assets-state', {action: 'notebookWrite', session, change: {
      action: 'create', kind: 'letter', title: '合成库存锚', body: syntheticLetter}}, cookie);
    assert.equal(changedShelf.status, 200);
    const metaOnly = await turn(url, cookie, session, '请只确认第一封信有没有保存。');
    assert.ok(metaOnly.letters && !metaOnly.newLetter && !metaOnly.letterContents);
    await noLetter(followLetters);
    await noLetter(retryLetterbox);
    const {id, rev} = changedShelf.body.item;
    assert.equal((await api(url, '/plugins/qx-life/assets-state', {action: 'notebookWrite', session, change: {
      action: 'delete', id, rev, confirm: true}}, cookie)).status, 200);
    await restart('fixture-a');
    await noLetter(openThatLetter);
    const remaining = await turn(url, cookie, session, '请读第一封信');
    assert.ok(remaining.letterContents && !remaining.newLetter, 'a new explicit request still opens the remaining letter');
  }
  const notes = join(stage, 'notes'); await mkdir(notes);
  await writeFile(join(notes, '琉璃灯.md'), '# 合成笔记\n我们给琉璃灯做了一个新底座。QX_WORKSPACE_PROOF_CANARY\n');
  await writeFile(join(data, 'qx-workspace-notes.json'), JSON.stringify({directory: await realpath(notes), files: ['琉璃灯.md']}));
  step = 'explicit-workspace-tool';
  const lookedUp = await turn(url, cookie, session, '请查工作区笔记里的琉璃灯');
  assert.equal(lookedUp.workspace, true);
  step = 'workspace-multiple-tool-calls-with-blank-query';
  const callsBeforeMultiple = chatCalls;
  const multiple = await turn(url, cookie, session, multiMemory);
  assert.equal(chatCalls, callsBeforeMultiple+2, 'the answer round continues after both read calls');
  assert.equal(multiple.memoryReplies.length, 2);
  const validLookup = JSON.parse(multiple.memoryReplies[0]);
  assert.equal(validLookup.ok, true);
  assert.match(JSON.stringify(validLookup.result), /QX_WORKSPACE_PROOF_CANARY/u);
  const blankLookup = JSON.parse(multiple.memoryReplies[1]);
  assert.equal(blankLookup.ok, true, 'the invalid query finishes without throwing');
  assert.equal(blankLookup.result.状态, '未查询');
  assert.deepEqual(Object.keys(blankLookup.result).sort(), ['状态', '说明'].sort(), 'blank queries must not return records or original quotes');
  assert.ok(blankLookup.result.说明.trim().length);
  assert.equal((await q('read')).status, 200, 'a blank tool query must not unload the plug-in');
  assert.equal((await turn(url, cookie, session, '请查工作区笔记里的琉璃灯')).workspace, true);
  step = 'workspace-tool-opt-out';
  const politeOptOut = await turn(url, cookie, session, '请别读取我的记忆，我们说个笑话。');
  assert.equal(politeOptOut.workspace, false);
  assert.equal(politeOptOut.workspaceAuto, false);
  step = 'workspace-change-and-revoke';
  const other = join(stage, 'daily');
  await mkdir(join(other, '冬季'), {recursive: true});
  await writeFile(join(other, '冬季', '琉璃灯.txt'), '琉璃灯的小底座是蓝色的。WORKSPACE_ALTERNATE');
  assert.equal((await q('workspace', {mode: 'explicit', directory: other, session: 'web_'+'a'.repeat(32)})).status, 409);
  const pastedPath = process.platform === 'win32' ? other.replace(/^[A-Z]:/u, v => v.toLowerCase()).replace(/daily$/u, 'DAILY') : other;
  const mounted = await q('workspace', {mode: 'explicit', directory: pastedPath});
  assert.equal(mounted.status, 200);
  const alt = await turn(url, cookie, session, '查工作区笔记：琉璃灯');
  assert.ok(alt.altWorkspace && !alt.workspaceAuto);
  assert.equal((await turn(url, cookie, session, '还记得琉璃灯的小底座吗？')).altWorkspace, false);
  assert.equal((await q('workspace', {mode: 'topic', directory: other})).status, 200);
  assert.equal((await turn(url, cookie, session, '还记得琉璃灯的小底座吗？')).altWorkspace, true);
  step = 'workspace-topic-evidence-and-opt-out';
  await writeFile(join(other, '上次发生了什么.md'), '在白石溪见到一只幼鹿。WORKSPACE_DEER_CANARY');
  await writeFile(join(other, '完全无关.md'), '那天发生了什么吗？只有几只绵羊。WORKSPACE_SHEEP_CANARY');
  const noEvidence = await turn(url, cookie, session, workspaceNoEvidence);
  assert.ok(!noEvidence.unrelatedWorkspace && !noEvidence.altWorkspace && !noEvidence.altWorkspaceTool);
  const exact = (await q('search', {query: '上次发生了什么'})).body.workspace.items;
  assert.equal(exact[0].file, '上次发生了什么.md');
  await writeFile(join(other, '纸鸢山谷.md'), '纸鸢山谷也有个展览预约。WORKSPACE_ALTERNATE');
  for (const text of ['还记得那次琉璃灯吗？不查工作区', '还记得那次琉璃灯吗？不读取工作区',
    '还记得那次琉璃灯吗？只用已有记忆，不读工作区笔记', '还记得那次琉璃灯吗？先别读我的工作区',
    '还记得那次琉璃灯吗？不许读工作区', '还记得那次琉璃灯吗？不要把工作区资料发给模型', workspaceNoRead]) {
    const denied = await turn(url, cookie, session, text);
    assert.ok(!denied.altWorkspace && !denied.altWorkspaceTool, text);
    if (text === workspaceNoRead)assert.equal(denied.formal, true, 'workspace opt-out must not suppress ledger memory');
  }
  await writeFile(join(other, '旧话.md'), '在琥珀驿站门前捡到了一枚铜纽扣。WORKSPACE_ALTERNATE');
  const evidenced = await turn(url, cookie, session, workspaceNoEvidence);
  assert.ok(evidenced.altWorkspace && evidenced.altWorkspaceTool && !evidenced.unrelatedWorkspace);
  assert.equal((await q('workspace', {mode: 'off'})).status, 200);
  const disabled = await turn(url, cookie, session, '查工作区笔记：琉璃灯');
  assert.ok(!disabled.altWorkspace && !disabled.workspaceAuto);
  assert.equal((await q('workspace', {mode: 'list'})).status, 200);
  step = 'workspace-automatic-query';
  const sourced = await turn(url, cookie, session, '查工作区笔记：琉璃灯');
  assert.equal(sourced.workspaceAuto, true);
  if (process.env.QX_EDGE) {
    step = 'starmap-and-private-memory-real-edge';
    const {verifyStarmapWithEdge} = await import('../acceptance/starmap-edge.mjs');
    const count = chatCalls;
    const manualMemory = '我们在银杏钟楼看灯，约定把票根夹在旧书里。QX_MANUAL_LEDGER_PROOF';
    const {qx_context} = await fetch(url+'/api/session/context?id='+encodeURIComponent(session),
      {headers: {Cookie: cookie}}).then(r => r.json());
    const cacheRequestModel = qx_context.recent.turns[0].requests.at(-1).requestedModel;
    assert.match(cacheRequestModel, /^模型 [1-9]\d*$/u);
    assert.equal(qx_context.dialogueModel.latest.requested, sourced.model);
    assert.equal(qx_context.dialogueModel.latest.reported, null);
    await verifyStarmapWithEdge({alternateNotes: pastedPath, edge: process.env.QX_EDGE, profile: join(stage, 'edge-profile'), url, cookie, canary, manualMemory, WebSocket,
      cacheRequestModel, dialogueRequestModel: sourced.model, verifyManualMemory: async() => {
        assert.equal(chatCalls, count, 'saving a note and opening the star map do not call the model');
        const question = '还记得银杏钟楼的票根放在哪里吗？';
        const view = (await q('read', {view: 'memory'})).body;
        const manual = view.memory.batches.find(x => x.batchId !== batchId);
        assert.ok(manual);
        assert.ok((await (await getMap('data.json')).json()).memory.some(x => x.text.includes('QX_MANUAL_LEDGER_PROOF')));
        assert.equal((await turn(url, cookie, session, question)).manualMemory, true);
        assert.equal((await q('retract', {batchId: manual.batchId})).status, 200);
        assert.ok(!(await (await getMap('data.json')).json()).memory.some(x => x.text.includes('QX_MANUAL_LEDGER_PROOF')));
        assert.equal((await turn(url, cookie, session, question)).manualMemory, false);
      }});
    assert.equal(chatCalls, count+2, 'only the two explicit chat turns may call the model');
  }
  const quiet = await turn(url, cookie, session, '你好');
  assert.equal(quiet.workspaceAuto, false); assert.equal(quiet.workspace, false); assert.equal(quiet.inventory, false); assert.equal(quiet.assets, false);
  step = 'confirm-history-fixture';
  const historyPreview = await q('preview', {files: historyFiles});
  assert.equal(historyPreview.status, 200);
  const historyImport = await q('import', {previewId: historyPreview.body.previewId});
  assert.equal(historyImport.status, 200);
  const historyBatchId = historyImport.body.batchId;
  assert.ok(historyBatchId && historyBatchId !== batchId);
  step = 'semantic-opt-in';
  const revision = await enableSyntheticRecall();
  const synced = await q('sync', {revision});
  assert.equal(synced.status, 200); assert.ok(embeddingCalls>0); assert.ok(synced.body.semantic.indexed>0);
  const before = embeddingCalls;
  assert.equal((await q('sync', {revision})).status, 200); assert.equal(embeddingCalls, before, 'no repeat vectorization');
  step = 'semantic-at-real-chat-boundary';
  const sem = await turn(url, cookie, session, '说说我提到过的暖色系爱好？');
  assert.equal(sem.semantic, true); assert.equal(sem.unsafe, false);
  assert.ok(rerankCalls>0);
  const status = await q('read');
  assert.ok(status.body.hits.some(x => x.source === '共同生活习惯'));
  step = 'exact-owner-history-overview-at-provider';
  const sessionContext = await fetch(url+'/api/session/context?id='+encodeURIComponent(session), {headers: {Cookie: cookie}}).then(r => r.json());
  const existingDiaryPolicy = {...sessionContext.policy, diary_enabled: true};
  const setHistory = history_enabled => api(url, '/api/session/context', {id: session, context: {...existingDiaryPolicy, history_enabled}}, cookie);
  assert.equal((await setHistory(true)).status, 200);
  const beforeOverview = [embeddingCalls, rerankCalls];
  const remembered = await turn(url, cookie, session, historyQuery);
  assert.deepEqual(remembered.history, ['QX_LOCAL_HISTORY_003', 'QX_LOCAL_HISTORY_002']);
  assert.equal(remembered.historyOverview, true);
  assert.equal(remembered.identityRecall || remembered.semantic || remembered.formal || remembered.inventory || remembered.unsafe, false);
  assert.deepEqual([embeddingCalls, rerankCalls], beforeOverview);
  assert.deepEqual((await q('read')).body.hits.map(x => [x.kind, x.path]), [['event', 'local'], ['history', 'local']]);
  step = 'existing-diary-session-implicit-history-follow-up';
  const implicit = await turn(url, cookie, session, '现在怎么样');
  assert.deepEqual(implicit.history, remembered.history);
  assert.equal(implicit.inventory, true);
  assert.equal(implicit.letters || implicit.letterContents || implicit.unsafe, false);
  assert.deepEqual([embeddingCalls, rerankCalls], beforeOverview);
  assert.deepEqual((await q('read')).body.hits.map(x => [x.kind, x.path]), [['count', 'summary'], ['event', 'local'], ['history', 'local']]);
  await turn(url, cookie, session, '说句跟记忆无关的问候。');
  const unrelatedStatus = await turn(url, cookie, session, '现在怎么样');
  assert.deepEqual(unrelatedStatus.history, []);
  assert.equal(unrelatedStatus.inventory, false);
  await turn(url, cookie, session, historyQuery);
  assert.equal((await setHistory(false)).status, 200);
  const turnedOff = await turn(url, cookie, session, '现在怎么样');
  assert.deepEqual(turnedOff.history, []);
  assert.equal(turnedOff.inventory, false);
  assert.equal((await setHistory(true)).status, 200);
  step = 'dropped-rerank-keeps-independent-lexical-evidence';
  const matching = await turn(url, cookie, session, lowMatch);
  assert.deepEqual(weakReranks.get(lowMatch), [6, 0.00649]);
  assert.deepEqual(matching.history, ['QX_LOCAL_HISTORY_003']);
  assert.equal((await q('read')).body.hits[0].path, 'local');
  const unrelated = await turn(url, cookie, session, lowMiss);
  assert.deepEqual(weakReranks.get(lowMiss), [6, 0.00649]);
  assert.deepEqual(unrelated.history, []);
  assert.equal(unrelated.formal || unrelated.identityRecall || unrelated.semantic || unrelated.inventory || unrelated.unsafe, false);
  assert.deepEqual((await q('read')).body.hits, []);
  mockError = true;
  const beforeFallback = embeddingCalls;
  const fallback = await turn(url, cookie, session, '还记得那次纸鸢山谷的展览预约口令吗？');
  mockError = false;
  assert.equal(embeddingCalls, beforeFallback+1, 'the offline 503 must actually be exercised');
  assert.equal(fallback.formal, true);
  step = 'history-seed-before-model-restart';
  const clockOrigin = Date.now()-performance.now();
  assert.deepEqual((await turn(url, cookie, session, historyQuery)).history, remembered.history);
  step = 'restart-with-second-model';
  const oldSession = session;
  await restart('fixture-b');
  assert.equal(session, oldSession);
  const restartHistory = async(name, text) => {
    step = name;
    const before = {chatCalls, embeddingCalls, budgetDrops};
    contextSkip = null;
    const wire = await turn(url, cookie, session, text);
    try {
      assert.equal(wire.model, 'fixture-b');
      assert.deepEqual(wire.history, remembered.history);
      assert.equal(wire.inventory, true);
      assert.equal(wire.letters || wire.letterContents || wire.newLetter, false);
      assert.equal(embeddingCalls, before.embeddingCalls);
    } catch (error) {
      const view = await q('read').catch(() => null);
      const hits = view?.status === 200 && view.body.session === session ? view.body.hits : null;
      summary.restart = {chatRequests: chatCalls-before.chatCalls, embeddings: embeddingCalls-before.embeddingCalls,
        selectedHistory: hits?.filter(x => x.kind === 'event' || x.kind === 'history').length ?? null,
        deliveredHistory: wire.history.length, inventory: wire.inventory,
        contextSkip, budgetDrops: budgetDrops-before.budgetDrops, clockShiftMs: Math.round(Date.now()-performance.now()-clockOrigin)};
      throw error;
    }
  };
  await restartHistory('restart-first-history-question', '现在怎么样');
  await restartHistory('restart-second-history-question', '那现在呢？');
  step = 'clock-adjustment-history';
  await shiftOwnerStamp('那现在呢？', 3406);
  await restartHistory('slightly-ahead-follow-up', '现在怎么样');
  await turn(url, cookie, session, '说句跟记忆无关的问候。');
  await turn(url, cookie, session, historyQuery);
  await shiftOwnerStamp(historyQuery, 3406);
  await restartHistory('slightly-ahead-overview', '那现在呢？');
  step = 'rewind-removes-skewed-topic';
  const beforeUndo = await fetch(url+'/api/session?id='+session+'&limit=12', {headers: {Cookie: cookie}}).then(r => r.json());
  const skewed = beforeUndo.items.findLast(r => r.role === 'user' && r.text === historyQuery);
  assert.equal((await api(url, '/api/session/rewind', {session, id: skewed.id, revision: beforeUndo.qxHistoryRevision, confirmed: true}, cookie)).status, 200);
  assert.deepEqual((await turn(url, cookie, session, '现在怎么样')).history, []);
  step = 'future-overview-is-not-a-current-turn';
  await turn(url, cookie, session, historyQuery);
  await shiftOwnerStamp(historyQuery, 86400000);
  const future = await turn(url, cookie, session, '现在怎么样');
  assert.deepEqual(future.history, []);
  assert.equal(future.inventory, false);
  await turn(url, cookie, session, historyQuery);
  await shiftOwnerStamp(historyQuery, -86400000);
  await restartHistory('previous-day-overview', '现在怎么样');
  for (const field of ['timestamp', 'occurredAt', 'observed_at']) {
    step = 'future-'+field+'-overview-is-not-a-current-turn';
    await turn(url, cookie, session, historyQuery);
    await shiftOwnerStamp(historyQuery, 4500, field);
    const legacy = await turn(url, cookie, session, '现在怎么样');
    assert.deepEqual(legacy.history, []);
    assert.equal(legacy.inventory, false);
  }
  await turn(url, cookie, session, historyQuery);
  await shiftOwnerStamp(historyQuery, -86400000, 'timestamp');
  await restartHistory('previous-day-legacy-overview', '现在怎么样');
  step = 'new-session-does-not-inherit-history';
  const newSession = await api(url, '/api/session/current', {create: true}, cookie);
  assert.equal(newSession.status, 200); assert.notEqual(newSession.body.id, session);
  session = newSession.body.id;
  const fresh = await turn(url, cookie, session, '现在怎么样');
  assert.deepEqual(fresh.history, []);
  assert.equal(fresh.inventory, false);
  assert.deepEqual(new Set((await q('read')).body.memory.batches.filter(x => !x.withdrawnAt).map(x => x.batchId)), new Set([batchId, historyBatchId]));
  const afterRestart = await turn(url, cookie, session, '我们那次纸鸢山谷的展览预约口令是什么？');
  assert.equal(afterRestart.model, 'fixture-b'); assert.equal(afterRestart.formal, true);
  step = 'revoke-and-withdraw';
  assert.equal((await q('revoke', {revision})).status, 200);
  const revoked = (await q('read')).body.semantic;
  assert.equal(revoked.enabled, false);
  const beforeOff = embeddingCalls;
  const stale = await q('configure', {revision, settings: {enabled: true, baseUrl: endpoint, autoSync: false}});
  assert.equal(stale.status, 409, 'a stale settings form must not reinstate a revoked grant');
  assert.equal((await q('sync', {revision, retryUncertain: true})).status, 409);
  assert.equal((await q('read')).body.semantic.enabled, false);
  assert.equal((await q('sync', {revision: revoked.revision})).status, 200);
  assert.equal(embeddingCalls, beforeOff);
  assert.equal((await q('retract', {batchId})).status, 200);
  assert.ok(!(await q('read', {view: 'memory'})).body.records.items.some(x => x.text.includes(canary)));
  assert.equal((await q('retract', {batchId: historyBatchId})).status, 200);
  assert.deepEqual((await turn(url, cookie, session, historyQuery)).history, []);
  assert.equal((await getMap('read.json?ref='+star.ref)).status, 404);
  assert.ok(!(await (await getMap('data.json')).json()).memory.some(x => x.text.includes(canary)));
  assert.equal((await turn(url, cookie, session, '我们那次纸鸢山谷的展览预约口令是什么？')).formal, false);
  const replay = await q('preview', {files});
  assert.equal(replay.status, 200);
  await q('import', {previewId: replay.body.previewId});
  assert.equal((await turn(url, cookie, session, '我们那次纸鸢山谷的展览预约口令是什么？')).formal, false);
  step = 'create-change-recall-and-cancel-appointment';
  const tomorrowAt = new Date(Date.now()+8*3600000+86400000).toISOString().slice(0, 10)+' 15:00';
  const dayAfterAt = new Date(Date.now()+8*3600000+2*86400000).toISOString().slice(0, 10)+' 09:30';
  await turn(url, cookie, session, '约定 '+tomorrowAt+' 取合成快递');
  const world = () => api(url, '/plugins/qx-life/world', {action: 'read'}, cookie);
  const planned = (await world()).body.world.activities.find(x => x.title === '取合成快递');
  assert.ok(planned);
  assert.equal((await turn(url, cookie, session, '我明天有什么安排？')).appointment, true);
  await turn(url, cookie, session, '改约定 取合成快递 到 '+dayAfterAt);
  const changed = (await world()).body.world.activities.find(x => x.title === '取合成快递');
  assert.ok(changed.dueAt>planned.dueAt);
  await turn(url, cookie, session, '取消约定 取合成快递');
  assert.ok((await world()).body.world.activities.some(x => x.title === '取合成快递' && x.state === 'cancelled'));
  assert.equal((await turn(url, cookie, session, '我接下来有哪些约定？')).appointment, false);
  step = 'routine-memory-diary-and-opt-out';
  const life = await q('lifeSettings', {settings: {revision: (await q('read')).body.life.revision, enabled: true, autoMemory: true, recallPaused: false,
    modelId: 'fixture-b', dailyAt: '23:59'}});
  assert.equal(life.status, 200);
  await turn(url, cookie, session, '我平时喜欢蓝莓藤图案。');
  const local = await q('search', {query: '蓝莓藤'});
  assert.equal(local.status, 200);
  assert.ok(local.body.results.some(x => x.source === '主人私人聊天' && x.status === 'current'));
  step = 'starmap-follows-private-diary-without-displacing-notebook';
  const diaryVault = openAssetVault(data, 'native-desktop-owner');
  try {
    const shelf = diaryVault.previewFiles(Array.from({length: 16}, (_, i) => ({
      name: '日记/纸笔'+i+'.md', bytes: Buffer.from('QX_PAPER_DIARY_'+i)
    })), 'paper-archive-fixture');
    diaryVault.confirm(shelf.batchId, shelf.digest);
  } finally {diaryVault.close();}
  const starDiaries = async() => (await (await getMap('data.json')).json()).diary;
  const paperRows = await starDiaries();
  assert.equal(paperRows.length, 16);
  const draft = await q('diaryNow');
  assert.equal(draft.status, 200);
  assert.equal(draft.body.result.status, 'saved');
  assert.equal(last.includesEngineering, false);
  assert.deepEqual(last.privateDialogue, [], 'background diary request is not live private chat');
  const newPage = (await q('read', {view: 'journal'})).body.life.entries[0];
  const afterDraft = await starDiaries();
  const written = afterDraft.find(r => r.date === newPage.day && r.text === newPage.text);
  assert.ok(written, 'a newly saved daily journal entry must be visible on the local star map');
  assert.deepEqual(afterDraft.filter(r => r.ref !== written.ref), paperRows);
  assert.equal((await (await getMap('read.json?ref='+written.ref)).json()).content, newPage.text);
  const otherWorld = await (await getMap('data.json?world='+worldKey)).json();
  assert.deepEqual(otherWorld.diary.map(r => r.text), oldWorld.diary.map(r => r.text));
  assert.equal((await getMap('read.json?world='+worldKey+'&ref='+written.ref)).status, 404);
  assert.equal((await q('diaryNow')).body.result.status, 'daily-budget-used');
  assert.equal((await q('read')).body.life.callsToday, 1);
  const pause = {revision: life.body.life.revision, enabled: false, autoMemory: false, recallPaused: true, modelId: 'fixture-b', dailyAt: '23:59'};
  assert.equal((await q('lifeSettings', {settings: pause})).status, 200);
  assert.equal((await q('lifeSettings', {settings: {...pause, enabled: true}})).status, 409);
  const afterPause = await turn(url, cookie, session, '今天的日记写了什么？');
  assert.equal(afterPause.formal, false);
  assert.deepEqual((await q('read')).body.hits, []);
  const auditReport = JSON.parse(await readFile(join(data, 'request-audit.json'), 'utf8'));
  assert.ok(auditReport.rows.some(x => x.stage === 'provider-http-json' && x.toolCount === baseline.tools && x.serializedBytes>0));
  assert.doesNotMatch(JSON.stringify(auditReport), /QX_FORMAL|semantic-demo-token|取合成快递|PRIVATE_LETTER_BODY_CANARY|QX_SECOND_LETTER|QX_LETTER_FINAL_PAGE|WORKSPACE_ALTERNATE/);
  step = 'forced-tool-call-after-owner-opt-out';
  // The deliberately disobedient fixture model asks for the temporary tool anyway.
  const callsBeforeDenied = chatCalls;
  const denied = await turn(url, cookie, session, '不要查记忆，仍触发合成工具检验');
  assert.equal(chatCalls, callsBeforeDenied+2);
  assert.equal(denied.memoryReplies.length, 1);
  assert.match(denied.memoryReplies[0], /只允许在千星桌面私人会话检索本机记忆/u);
  assert.doesNotMatch(denied.memoryReplies[0], /QX_FORMAL|WORKSPACE_|PRIVATE_LETTER/u);
  assert.equal(denied.workspace, false);
  assert.equal(denied.workspaceAuto, false);
  assert.equal((await q('read')).status, 200, 'owner opt-out must not disable the plug-in');
  step = 'qx-memory-authority-and-native-archives';
  const qxSession = session;
  await restart('fixture-b', 'fixture');
  assert.equal(session, qxSession);
  assert.equal((await q('read', {view: 'memory'})).status, 403, 'another persona cannot enter the QX ledger');
  assert.equal((await q('read', {view: 'journal'})).status, 403, 'another persona cannot read the QX diary');
  assert.equal((await getMap('read.json?ref='+written.ref)).status, 403);
  assert.equal((await getMap('data.json')).status, 403);
  const nativeLocal = () => fetch(url+'/api/memory/local-facts?id='+encodeURIComponent(session), {headers: {Cookie: cookie}}).then(r => r.json());
  const beforeGlobal = await nativeFacts(), beforeLocal = await nativeLocal();
  assert.equal((await api(url, '/api/memory/facts', {text: '# facts\n- '+legacyGlobal, revision: beforeGlobal.revision}, cookie)).status, 200);
  assert.equal((await api(url, '/api/memory/local-facts', {id: session, text: legacyLocal, revision: beforeLocal.revision}, cookie)).status, 200);
  const nativeOther = await turn(url, cookie, session, legacyTest, {persona: 'fixture'});
  assert.ok(nativeOther.nativeFactFrame && nativeOther.legacyGlobal && nativeOther.legacyLocal && !nativeOther.legacyToolRejected);
  assert.deepEqual(new Set(nativeOther.legacyTools), new Set(['remember_fact', 'edit_facts', 'recall_memory']));
  const archivedGlobal = await nativeFacts(), archivedLocal = await nativeLocal();
  assert.match(archivedGlobal.text, new RegExp(legacyGlobal));
  assert.match(archivedLocal.text, new RegExp(legacyWriter));
  if (process.env.QX_EDGE) {
    const {withNativeEdge} = await import('../acceptance/starmap-edge.mjs');
    await withNativeEdge({edge: process.env.QX_EDGE, profile: join(stage, 'edge-native-persona'), url, cookie, WebSocket},
      async({cdp, expect}) => {
        await cdp('Page.navigate', {url: url+'/#memory'});
        await expect("document.querySelector('#memory-facts')?.value.includes('NATIVE_OLD_GLOBAL_701') && !document.querySelector('iframe[src*=private-memory], #extension-nav a[href*=private-memory]')");
      });
  }
  await restart('fixture-b');
  assert.equal(session, qxSession);
  const privateTurn = await turn(url, cookie, session, legacyTest);
  assert.deepEqual(privateTurn.legacyTools, []);
  assert.ok(privateTurn.legacyToolRejected && !privateTurn.nativeFactFrame && !privateTurn.legacyGlobal && !privateTurn.legacyLocal && !privateTurn.nativeOldReceipt);
  assert.equal((await api(url, '/api/memory/facts', {text: 'attempted edit', revision: archivedGlobal.revision}, cookie)).status, 409);
  assert.equal((await api(url, '/api/memory/local-facts', {id: session, text: 'attempted edit', revision: archivedLocal.revision}, cookie)).status, 409);
  assert.equal((await api(url, '/api/memory/knowledge', {id: session, action: 'pin'}, cookie)).status, 409);
  assert.equal((await api(url, '/api/memory/facts', {text: 'anonymous edit', revision: archivedGlobal.revision})).status, 401);
  assert.equal((await nativeFacts()).revision, archivedGlobal.revision);
  assert.equal((await nativeLocal()).revision, archivedLocal.revision);
  assert.doesNotMatch(JSON.stringify((await q('read', {view: 'memory'})).body.records), /NATIVE_OLD_/);
  step = 'explicit-native-fact-import-through-the-same-ledger';
  const importArgs = {source: 'whalelife-local'};
  assert.equal((await q('preview', {...importArgs, session: 'web_'+'f'.repeat(32)})).status, 409);
  assert.equal((await q('preview', {...importArgs, files: [{name: 'fake.jsonl', text: legacyGlobal}]})).status, 400);
  const nativeIndex = join(data, 'host', 'memory', 'index.json');
  const indexBytes = await readFile(nativeIndex);
  const bound = JSON.parse(indexBytes);
  assert.ok(bound.sessions[session]);
  bound.sessions[session].channel_bindings = {fixture: {channel: 'fixture-not-web', account: 'fixture', peer: 'fixture'}};
  try {
    await writeFile(nativeIndex, JSON.stringify(bound));
    const mixed = await q('preview', importArgs);
    assert.equal(mixed.status, 403);
    assert.doesNotMatch(JSON.stringify(mixed.body), /NATIVE_OLD_/);
  } finally {await writeFile(nativeIndex, indexBytes);}
  const archivePreview = await q('preview', importArgs);
  assert.equal(archivePreview.status, 200, JSON.stringify(archivePreview.body));
  assert.equal(archivePreview.body.counts.candidate, 1);
  assert.equal(archivePreview.body.counts.current, 0);
  assert.ok(archivePreview.body.items[0].text.includes(legacyLocal));
  const currentSession = await api(url, '/api/session/current', {create: true}, cookie);
  assert.equal(currentSession.status, 200);
  assert.equal((await q('preview', {...importArgs, session: currentSession.body.id})).status, 404);
  assert.equal((await q('import', {session: currentSession.body.id, previewId: archivePreview.body.previewId})).status, 409);
  assert.equal((await api(url, '/api/session/current', {id: session}, cookie)).status, 200);
  const rawFacts = join(data, 'host', 'memory', 'sessions', session, 'knowledge', 'state.json');
  const rawBytes = await readFile(rawFacts);
  const revised = JSON.parse(rawBytes);
  revised.facts = {...revised.facts, text: '独立试验：预览之后改了原件', revision: randomUUID()};
  try {
    await writeFile(rawFacts, '{');
    const unavailable = await q('preview', importArgs);
    assert.equal(unavailable.status, 503);
    assert.match(unavailable.body.error, /暂时无法读取/u);
    await writeFile(rawFacts, JSON.stringify(revised));
    assert.equal((await q('import', {previewId: archivePreview.body.previewId})).status, 409);
  } finally {await writeFile(rawFacts, rawBytes);}
  const beforeArchiveImport = await q('read');
  let archiveBatch;
  if (process.env.QX_EDGE) {
    const {withNativeEdge} = await import('../acceptance/starmap-edge.mjs');
    await withNativeEdge({edge: process.env.QX_EDGE, profile: join(stage, 'edge-archive-preview'), url, cookie, WebSocket},
      async({cdp, expect, evaluate}) => {
        await cdp('Page.navigate', {url: url+'/#memory'});
        await expect("document.querySelector('[data-qx-archive=history]')");
        await evaluate("document.querySelector('[data-qx-archive=history]').click()");
        await expect("document.getElementById('memory-search-form') && document.querySelectorAll('[data-memory-tab]').length===2 && !document.querySelector('iframe[src*=private-memory]')");
        await expect("document.querySelector('[data-session]') && !document.querySelector('#memory-facts,#memory-local-facts,[data-memory-session],[data-session-rename],[data-session-delete]')");
        await evaluate("document.querySelector('[data-session]').click()");
        await expect("document.getElementById('dialog').open && document.querySelector('.memory-transcript')?.textContent.length>0 && !document.querySelector('[data-tool-projection]')");
        await evaluate("document.getElementById('dialog-close').click()");
        await evaluate("document.querySelector('[data-memory-tab=summaries]').click()");
        await expect("document.querySelector('.memory-panel h2')?.textContent==='日记与摘要'");
        await evaluate("document.querySelector('[data-qx-archive=memory]').click()");
        await expect("document.querySelector('iframe[src*=private-memory]') && !document.querySelector('[data-memory-tab]')");
        assert.equal((await q('read')).body.memory.total, beforeArchiveImport.body.memory.total);
        const memory = js => "(()=>{const d=document.querySelector('iframe[src*=private-memory]')?.contentDocument;if(!d)return false;const q=s=>d.querySelector(s);return ("+js+")})()";
        await expect(memory("q('#private-native-fact-preview') && !q('#private-content').hidden"));
        await evaluate(memory("(q('[data-qx-nav=memory] [data-qx-select=manage]').click(),q('#private-native-fact-preview').getClientRects().length&&q('#private-native-fact-preview').click())"));
        await expect(memory("q('#private-result').textContent.includes('尚未写入') && q('#private-rows').textContent.includes('NATIVE_OLD_LOCAL_702')"));
        assert.equal((await q('read')).body.memory.total, beforeArchiveImport.body.memory.total);
        await evaluate(memory("q('#private-confirm').click()"));
        await expect(memory("q('#private-result').textContent.includes('核对后再用于对话') && q('#private-candidates').textContent.includes('NATIVE_OLD_LOCAL_702')"));
      });
    const all = (await q('read')).body.memory.batches;
    archiveBatch = all.find(p => !beforeArchiveImport.body.memory.batches.some(x => x.batchId === p.batchId))?.batchId;
  } else {
    const reviewed = await q('preview', importArgs);
    assert.equal(reviewed.status, 200);
    const importedNative = await q('import', {previewId: reviewed.body.previewId});
    assert.equal(importedNative.status, 200);
    assert.equal(importedNative.body.inserted, 1);
    archiveBatch = importedNative.body.batchId;
  }
  assert.ok(archiveBatch);
  assert.equal((await q('read')).body.memory.active, beforeArchiveImport.body.memory.active);
  const resuming = await q('lifeSettings', {settings: {...pause, revision: (await q('read')).body.life.revision, recallPaused: false}});
  assert.equal(resuming.status, 200);
  const oldQuestion = '还记得那把秋雨纸伞吗？';
  assert.equal((await turn(url, cookie, session, oldQuestion)).stagedOldFact, false, 'preview and candidate must not enter live chat');
  const savedCandidate = (await q('search', {query: '秋雨纸伞'})).body.results.find(x => x.text.includes(legacyLocal) && x.status === 'candidate');
  assert.ok(savedCandidate);
  assert.equal((await q('review', {id: savedCandidate.id, approved: true})).status, 200);
  const afterApproval = await turn(url, cookie, session, oldQuestion);
  assert.ok(afterApproval.stagedOldFact && !afterApproval.nativeFactFrame);
  assert.equal((await q('retract', {batchId: archiveBatch})).status, 200);
  assert.equal((await turn(url, cookie, session, oldQuestion)).stagedOldFact, false);
  assert.equal((await nativeLocal()).revision, archivedLocal.revision);
  assert.equal((await nativeFacts()).revision, archivedGlobal.revision);
  assert.equal((await api(url, '/api/plugin', {id: 'qx-life', action: 'stop'}, cookie)).status, 200);
  assert.equal((await q('read', {view: 'memory'})).status, 404);
  const stopped = await turn(url, cookie, session, '千星停用插件后的合成问候。');
  assert.deepEqual(stopped.legacyTools, []);
  assert.ok(!stopped.legacyGlobal && !stopped.legacyLocal);
  assert.equal((await api(url, '/api/memory/facts', {text: 'stopped legacy edit', revision: archivedGlobal.revision}, cookie)).status, 409);
  assert.equal((await api(url, '/api/plugin', {id: 'qx-life', action: 'start'}, cookie)).status, 200);
  assert.equal((await q('read', {view: 'memory'})).status, 200);
  assert.equal((await nativeFacts()).revision, archivedGlobal.revision);
  step = 'saved-diary-authority-in-private-chat-and-journal';
  // Model generation/failed-attempt recovery has its own unit coverage. Restore a
  // small multi-day snapshot here to exercise the real desktop and conversation.
  const diaryCanary = 'QX_JOURNAL_BOOK_LEAF';
  const originalDay = draft.body.result.day;
  const noon = Date.parse(originalDay+'T12:00:00Z');
  const dates = Array.from({length: 9}, (_, i) => new Date(noon-(i+1)*86400000).toISOString().slice(0, 10));
  const journalDb = new DatabaseSync(join(data, 'qx-memory.sqlite'));
  try {
    const put = journalDb.prepare("INSERT INTO qx_private_diary(day,state,body,attempted_at) VALUES (?,'saved',?,?)");
    for (const [i, day] of dates.entries())put.run(day, i === 0 ? diaryCanary : '验收日记 '+day, Date.parse(day+'T12:00:00Z'));
    journalDb.prepare("UPDATE qx_private_diary SET state='uncertain',body=NULL WHERE day=?").run(originalDay);
  } finally {journalDb.close();}
  const journal = () => q('read', {view: 'journal'});
  const lastSaved = (await journal()).body.life;
  assert.equal(lastSaved.entries[0].day, dates[0]);
  assert.equal(lastSaved.entries[0].text, diaryCanary);
  assert.equal(lastSaved.nextBefore, dates[7]);
  const dailyStars = await starDiaries();
  assert.equal((await getMap('read.json?ref='+written.ref)).status, 404);
  const savedStar = dailyStars.find(r => r.date === dates[0] && r.text === diaryCanary);
  assert.ok(savedStar);
  assert.equal(dailyStars.length, 16+lastSaved.entries.length);
  const askDay = '请翻一下 '+dates[0]+' 的日记。';
  assert.equal((await turn(url, cookie, session, askDay)).privateDiaryCanary, true);
  if (process.env.QX_EDGE) {
    const {withNativeEdge} = await import('../acceptance/starmap-edge.mjs');
    await withNativeEdge({edge: process.env.QX_EDGE, profile: join(stage, 'edge-native-diary'), url, cookie, WebSocket},
      async({cdp, evaluate, expect}) => {
        await cdp('Page.navigate', {url: url+mapPath+'starmap.html'});
        await expect("window.StarMap && document.querySelector('#stateText').textContent.includes('已载入')");
        await evaluate("StarMap.select("+JSON.stringify(savedStar.id)+"); document.querySelector('#readNode').click()");
        await expect("document.querySelector('#nodeSource').textContent.includes("+JSON.stringify(diaryCanary)+")");
        await cdp('Page.navigate', {url: url+'/plugins/qx-life/life.html'});
        const go = 'document.querySelector("[data-view=journal]")';
        await expect(go+'?.onclick');
        await evaluate(go+'.click()');
        const rows = 'document.querySelector("#diary-personal-entries")';
        await expect(rows+'.textContent.includes('+JSON.stringify(diaryCanary)+')');
        await evaluate('document.querySelector("#diary-older").click()');
        await expect(rows+'.textContent.includes('+JSON.stringify(dates[8])+')&&!document.querySelector("#diary-personal").inert');
        await evaluate('document.querySelector("#diary-latest").click()');
        await expect(rows+'.textContent.includes('+JSON.stringify(diaryCanary)+')&&!document.querySelector("#diary-personal").inert');
        const withdraw = 'button[aria-label="撤回 '+dates[0]+' 的日记"]';
        await evaluate('document.querySelector('+JSON.stringify(withdraw)+').click()');
        await expect('!'+rows+'.textContent.includes('+JSON.stringify(diaryCanary)+')&&!document.querySelector("#diary-personal").inert');
        await expect('document.querySelector("#diary-personal-status").textContent.includes("已撤回")');
        await cdp('Page.navigate', {url: url+mapPath+'starmap.html'});
        await expect("window.StarMap && document.querySelector('#stateText').textContent.includes('已载入')");
        assert.equal(await evaluate("StarMap.debug().nodes.some(n=>n.data?.ref==="+JSON.stringify(savedStar.ref)+")"), false);
      });
  } else {
    assert.equal((await q('diaryWithdraw', {day: dates[0]})).status, 200);
  }
  assert.equal((await q('diaryWithdraw', {day: dates[0]})).status, 404);
  const checkWithdrawnStar = async() => {
    assert.equal((await getMap('read.json?ref='+savedStar.ref)).status, 404);
    const remaining = await starDiaries();
    assert.ok(!remaining.some(r => r.text === diaryCanary));
    assert.ok(remaining.some(r => r.date === dates[8]));
    assert.deepEqual(remaining.filter(r => r.text.startsWith('QX_PAPER_DIARY_')), paperRows);
  };
  await checkWithdrawnStar();
  assert.ok(!(await journal()).body.life.entries.some(r => r.day === dates[0]));
  assert.equal((await turn(url, cookie, session, askDay)).privateDiaryCanary, false);
  assert.equal((await q('read')).body.life.callsToday, 1);
  const savedArchive = new DatabaseSync(join(data, 'qx-memory.sqlite'), {readOnly: true});
  try {
    assert.equal(savedArchive.prepare('SELECT body FROM qx_private_diary WHERE day=?').get(dates[0]).body, null);
    assert.equal(savedArchive.prepare('SELECT body FROM qx_withdrawn_diary WHERE day=?').get(dates[0]).body, diaryCanary);
  } finally {savedArchive.close();}
  await restart('fixture-b');
  assert.equal((await journal()).body.life.entries[0].day, dates[1]);
  await checkWithdrawnStar();
  summary = {nativeMemoryAuthority: true, privateDiaryAuthority: true, privateDiaryStarmap: true, privateDiaryEdge: !!process.env.QX_EDGE, emptyQxDoesNotInheritNativeFacts: true, nativeFactExplicitImport: true, nativeFactBrowserImport: !!process.env.QX_EDGE,
    importedAfterReviewOnly: true, sourceVersionVerified: true, mixedNativeSourceRejected: true, stoppedDoesNotSideWrite: true, nonQxNativeFacts: true, legacyOriginalsPreserved: true, wireAudit: true, naturalAppointments: true, routineMemory: true, dailyDiary: true, pauseRecall: true, nativeChat: true, previewAndOneConfirm: true, revocation: true, restartAndModelSwitch: true, sessionContinuity: true, clockAdjustmentHistory: true, legacyClockTimestamps: true,
    dshSyntheticAgentRoundTrip: true, dshReceiptAndParaphraseExcluded: true, dshNativeAppendIsolation: true, semantic: true, incremental: true, inventoryInChat: true, workspaceToolInChat: true, workspaceSwitch: true, workspaceTopicEvidence: true, workspaceOptOut: true, privateLetterPages: true, nativeLetterBatch: true, letterFollowUp: true, naturalLetterAccess: true, letterSelectionIsolation: true, letterFollowUpAfterRestart: !budgetProbe, letterRewindAndWithdrawal: !budgetProbe, starmapMigratedLedger: true, confirmedPrivateLedger: true, manualPrivateLedger: !!process.env.QX_EDGE, starmapEdge: !!process.env.QX_EDGE, cottageEdge: !!process.env.QX_EDGE, fallback: true, historyOverview: true, weakRerankLexicalIsolation: true, toolsBefore: baseline.tools, toolsAfter: plain.tools, syntheticOnly: true};
}
try {
  if (modelAwareness) {
    step = 'model-awareness'; host = launch(); await host.ready; await stop();
    const {exercise} = await import('../acceptance/model-awareness-wire.mjs');
    summary = await exercise({path, data, upstream, stop, session: () => session,
      async start() {host = launch(); url = await host.ready; cookie = await login(url); session = (await q('read')).body.session; assert.ok(session);},
      get: route => fetch(url+route, {headers: {Cookie: cookie}}).then(r => r.json()),
      post: (route, value) => api(url, route, value, cookie),
      send: (text, id = session) => turn(url, cookie, id, text, {local: true})});
  } else if (semanticRecall) {
    step = 'semantic-recall'; host = launch(); await host.ready; await restart('fixture-a');
    summary = await semanticRecall.exercise({data, q, restart, session: () => session, enableSyntheticRecall,
      get: route => fetch(url+route, {headers: {Cookie: cookie}}).then(r => r.json()),
      post: (route, body) => api(url, route, body, cookie),
      send: text => turn(url, cookie, session, text),
      create: async() => {const made = await api(url, '/api/session/current', {create: true}, cookie); assert.equal(made.status, 200); session = made.body.id;},
      vectorFailure: enabled => {mockError = enabled;},
      vectorStats: () => ({query: embeddingCalls, failures: failedEmbeddings, requests: recallBatches, rerank: recallReranks})});
    const checked = JSON.parse(await readFile(path, 'utf8'));
    const {HOST_PIN:pin} = await import(pathToFileURL(join(project, 'native-runtime', 'host-release.mjs')).href);
    assert.ok(pin);
    assert.ok(checked.providers.length && checked.providers.every(provider => provider.base_url === endpoint));
    summary.pinnedHost = pin; summary.network = {providerLoopback: true};
  } else if (meaning) {
    step = 'semantic-memory'; host = launch(); await host.ready; await restart('fixture-a');
    const edgeChat = process.env.QX_EDGE ? async(inputs, answer) => {
      const {withNativeEdge} = await import('../acceptance/starmap-edge.mjs');
      await withNativeEdge({edge: process.env.QX_EDGE, profile: join(stage, 'edge-meaning'), url, cookie, WebSocket, webGL: false},
        async({cdp, evaluate, expect}) => {
          await cdp('Page.navigate', {url: url+'/#chat'});
          const complete = JSON.stringify('#messages .message:not(.user,.error,[data-thinking],[data-streaming])');
          const count = 'document.querySelectorAll('+complete+').length';
          const ready = "document.querySelector('#send') && !document.querySelector('#send').disabled";
          await expect(ready);
          let prior = await evaluate(count);
          for (const text of inputs) {
            await evaluate("(()=>{const box=document.querySelector('#chat-input');box.value="+JSON.stringify(text)+
              ";box.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#chat-form').requestSubmit();return true})()");
            await expect(ready+' && '+count+'==='+ ++prior+
              ' && Array.from(document.querySelectorAll('+complete+')).at(-1)?.textContent.includes('+JSON.stringify(answer)+')');
          }
          await cdp('Page.reload');
          await expect(ready+' && '+count+'==='+prior+' && '+JSON.stringify(inputs)+
            ".every(text=>Array.from(document.querySelectorAll('#messages .message.user')).filter(row=>row.textContent.includes(text)).length===1)");
        });
    } : undefined;
    summary = await meaning.exercise({data, q, restart, privateSession: () => session,
      edgeChat,
      get: route => fetch(url+route, {headers: {Cookie: cookie}}).then(r => r.json()),
      post: (route, value) => api(url, route, value, cookie),
      send: (text, id = session) => turn(url, cookie, id, text, {local: true})});
  } else if (lifecycle) {
    step = 'lifecycle'; host = launch(); await host.ready; await restart('fixture-a');
    summary = await lifecycle.exercise({data, upstream, stop, restart, q, workspaceModelQueries,
      unknownWindow: async() => {
        await stop(); await model('fixture-a', 'qx');
        const config = JSON.parse(await readFile(path, 'utf8'));
        for (const entry of config.models)delete entry.context_window;
        await writeFile(path, JSON.stringify(config));
        host = launch(); url = await host.ready; cookie = await login(url);
      },
      session: () => session, send: text => turn(url, cookie, session, text),
      context: () => fetch(url+'/api/session/context?id='+encodeURIComponent(session), {headers: {Cookie: cookie}}).then(r => r.json()),
      save: context => api(url, '/api/session/context', {id: session, context}, cookie)});
  } else if (sessionNotesProbe) {
    await runSessionNotes();
  } else if (budgetProbe) {
    await runBudgetProbe();
  } else if (diaryScheduleProbe || semanticScheduleProbe) {
    await runDiarySchedule();
  } else if (scheduledReviewProbe) {
    await runScheduledReview();
  } else if (missedAppointmentProbe) {
    await runMissedAppointment();
  } else {
    await run();
  }
  success = true;
} catch (error) {
  process.stderr.write(JSON.stringify({step, message: String(error.message), stack: String(error.stack).split('\n').slice(0, 4)})+'\n');
} finally {
  try {await stop(); clean = true;} catch {}
  await new Promise(resolve => {server.close(resolve); server.closeAllConnections();});
  await rm(stage, {recursive: true, force: true, maxRetries: 16, retryDelay: 150});
  if (!success || !clean)process.exitCode = 1;
  else if (!mode)Object.assign(summary, {privatePersonaFrameUnmodified: true, implicitMemoryFollowUp: true, localNovelDraft: true});
  process.stdout.write(JSON.stringify({ok: success && clean, step, ...summary})+'\n');
}
