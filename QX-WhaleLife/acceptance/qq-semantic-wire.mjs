// Windows/Node: pinned WhaleLife + actual desktop and OneBot paths, loopback completion only.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {dirname, basename, isAbsolute, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {dailyQQExercise} from './daily-qq-cases.mjs';

const [upstream, mode, dailyOutput, dailyProduct, expectedProductSHA] = process.argv.slice(2);
assert.ok(isAbsolute(upstream ?? ''));
assert.ok(['--baseline', '--diary-only', '--candidate', '--owner-read', '--daily-pair'].includes(mode));
const isDaily = mode === '--daily-pair';
if (isDaily)assert.ok(isAbsolute(dailyOutput ?? ''), '--daily-pair requires an absolute new output directory');
const ownerRead = mode === '--owner-read', candidate = mode === '--candidate' || ownerRead;
if (isDaily && dailyProduct)assert.ok(isAbsolute(dailyProduct), '--daily-pair product path must be absolute');
const root = isDaily && dailyProduct ? await realpath(dailyProduct) : fileURLToPath(new URL('..', import.meta.url));
const git = (project, ...args) => execFileSync('git', ['-C', project, ...args], {encoding: 'utf8'}).trim();
const productSHA = isDaily ? git(root, 'rev-parse', 'HEAD') : null;
if (isDaily && dailyProduct) {
  assert.equal(git(root, 'status', '--porcelain', '--untracked-files=all', '--', '.'), '', 'external product checkout must be clean');
  if (expectedProductSHA)assert.equal(productSHA, expectedProductSHA, 'must test the expected product commit');
}
const source = file => import(pathToFileURL(join(root, file)).href);
const {HOST_PIN} = await source('native-runtime/host-release.mjs');
const {estimatedTokens} = await source('memory/core/select.mjs');
const {openAssetVault} = await source('assets/vault.mjs');
const {openNotebook} = await source('assets/notebook.mjs');
const fixturePersona = '我是千星。这是只认合成数据的隔离验证。';
const daily = isDaily ? dailyQQExercise(await source('memory/core/select.mjs'), fixturePersona) : null;
if (isDaily)assert.equal(git(upstream, 'rev-parse', 'HEAD'), HOST_PIN, 'must test the exact paired host');
const {WebSocket, WebSocketServer} = createRequire(join(upstream, 'package.json'))('ws');
const osTemp = await realpath(tmpdir());
const stage = await mkdtemp(join(osTemp, 'qx-semantic-qq-'));
const data = join(stage, 'data'), host = join(data, 'host'), config = join(host, 'config');
const pinnedHost = HOST_PIN;
const sources = [
  {key: 'cancel', text: ['我们说好下周去湖边看白鹭。', '下周不去湖边看白鹭了，取消吧。'],
    query: '我们下周有什么约定？', detail: '我们的白鹭计划还在吗？', old: '我们说好下周去湖边看白鹭。'},
  {key: 'preference', text: ['我喜欢喝咖啡。', '现在改喝茶了，咖啡早就不喝了。'],
    query: '我喜欢喝什么？', detail: '我平常喜欢喝咖啡吗？', old: '我喜欢喝咖啡。'},
  {key: 'sarcasm', text: ['我喜欢薄荷口味才怪。'], query: '我喜欢薄荷口味吗？', old: '我喜欢薄荷口味才怪。'},
  {key: 'denial', text: ['我喜欢桂花茶这句话是你编的。'], query: '我喜欢桂花茶吗？', old: '我喜欢桂花茶这句话是你编的。'},
  {key: 'uncertain', text: ['我好像已经完成了油画。'], query: '我已完成油画了吗？', old: '我好像已经完成了油画。'},
  {key: 'dream', text: ['我梦到我拿到了金牌。'], query: '我现实中拿了金牌吗？', old: '我梦到我拿到了金牌。'},
  {key: 'friend', text: ['我朋友完成了壁画。'], query: '我完成了壁画吗？', old: '我朋友完成了壁画。'},
];
const physical = '我确实修好了一台合成唱机。';
const noise = {thought: '合成念头标记：千夏喜欢生姜苏打。', assistant: '我记得千夏喜欢银色风铃。（合成错误答复）',
  delivered: '（把本子放下）我猜千夏喜欢生姜苏打。'};
const qqPlan = '我们说好周六去竹影巷。', qqCancel = '竹影巷那一趟先算了，周六我不去了。';
const protectedTitle = '合成纸灯复核', protectedPlan = '我们说好做合成纸灯复核。', protectedCancel = '我没说取消合成纸灯复核。';
const unboundTitle = '合成纸笔观影', unboundPlan = '我们说好做合成纸笔观影。', unboundCancel = '合成纸笔观影就取消吧。';
const unboundReply = '那就不看了。';
const compoundTitle = '合成青瓷观影', compoundPlan = '我们说好做合成青瓷观影。';
const compoundRead = '说说合成青瓷观影那次约定。', compoundReadReply = '我记得合成青瓷观影的约定。';
const compoundCancel = '合成青瓷观影就取消吧。';
const compoundAsk = compoundCancel+'明天上午八点提醒我给绿萝浇水。';
const naturalTitle = '给合成工作室窗边的薄荷和绿萝浇水并检查叶背'.repeat(4);
const naturalAsk = '明天上午八点提醒我'+naturalTitle+'。';
const ambiguousTitle = '浇合成柠檬盆';
const ambiguousAsk = '别忘了明天八点提醒我'+ambiguousTitle+'。';
const periodChoice = '早上的。';
const sameNameAsk = '取消喝橘子水的提醒。';
const ordinalChoice = '第二条。';
const interruptedTitle = '核对合成流云便签', interruptedAsk = '明天上午九点提醒我'+interruptedTitle+'。';
const calendarCalls = new Map([
  [naturalAsk, {action: 'create', title: naturalTitle, when: '明天上午八点'}],
  [ambiguousAsk, {action: 'create', title: ambiguousTitle, when: '明天八点'}],
  [periodChoice, {action: 'create', choice: '早上'}],
  [sameNameAsk, {action: 'cancel', title: '喝橘子水'}],
  [ordinalChoice, {action: 'cancel', choice: '第二条'}],
  [interruptedAsk, {action: 'create', title: interruptedTitle, when: '明天上午九点'}],
]);

const qqRecalled = '我确实整理好了墨绿相册。', qxTool = '晚安，想把窗台记在自己本子上。';
const strictQuestion = '你还记得以前我们说的合成蓝风筝吗？', strictAnswer = '合成回环：蓝风筝的旧回答。',
  strictNext = '你还记得以前提到的合成蓝风筝细节吗？';
const noRetention = '我确实制作了不留存的合成邮票。';
const evictApplied = '我确实已经修好青鹤乐谱匣。', evictPending = '那张琥珀纸鸢目前我还没决定。';
const evictAsk = '重新翻翻青鹤乐谱匣那件事。';
const mixedApplied = '我确实装好了灰松瓷灯。', mixedAsk = '帮我翻一下灰松瓷灯的记录。', mixedQuote = '灰松瓷灯那件事我原话怎么说？';
const foreignQuote = '合成：核对其他窗口的灰松瓷灯记录。', revokedQuote = '合成：已撤回的灰松瓷灯记录还可查吗？';
const exactAsks = new Set([mixedQuote, foreignQuote, revokedQuote]);
const pendingCorrection = '等等，青鹤乐谱匣其实还没有修好，齿轮得重装。';
const pendingAsk = '你还能翻到青鹤乐谱匣的记录吗？';
let mixedWebLine;
const semName = 'qx_organize_memory', frames = new Map(), outgoingMemory = new Map(), toolRounds = new Map();
let qqPromptShape;
const readName = 'qx_read_shared_memory', reads = new Map();
const lifeReadName = 'qx_read_owner_life', lifeReads = new Map();
const letterOne = '合成_不准进入模型_第一封信', letterTwo = '合成_允许查阅_第二封信';
const qqPublicTurn = '晒晒太阳呀。', qqPublicReply = '合成普通对话回复', qqLetterReply = '我读到：'+letterTwo;
const ownerCases = new Map([
  ['合成：请再查一下信匣。', {malformed: true}],
  ['别读第一封信，但可以读第二封信。', {args: {kind: 'letter', letter: 1}, denied: true}],
  ['请查回那条已经撤回的墨绿相册记录。', {args: {kind: 'memory', query: '墨绿相册', criteria: {period: 'history', subject: 'owner'}}, withdrawn: true}],
  ['不要翻第一封信，可以看看第二封信。', {args: {kind: 'letter', letter: 2}, letter: true}],
]);
const privateLookups = new Map([
  ['查一下以前喝咖啡的记忆。', {query: '咖啡', subject: 'owner', period: 'history'}],
  ['看看此前取消的白鹭约定。', {query: '白鹭', subject: 'joint', period: 'history'}],
  ['朋友的壁画原来怎么样？', {query: '壁画', subject: 'third-party', world: 'real'}],
  ['梦里的金牌那件事呢？', {query: '金牌', subject: 'owner', world: 'dream'}],
  ['油画那件未确定的事呢？', {query: '油画', subject: 'owner', certainty: 'uncertain'}],
  ['现在帮我查墨绿相册。', {query: '墨绿相册', subject: 'owner'}],
  ['以前的墨绿相册有记过吗？', {query: '墨绿相册', subject: 'owner', period: 'history'}],
]);
let releaseInFlight;
const holdRead = new Promise(resolve => {releaseInFlight = resolve;});
const thinking = 'SYNTHETIC_REASONING_ON_THIS_TURN_'+randomUUID()+'\n按原始 QQ 入站核对。';
const partial = '让我对照一下刚才的约定。';
const makeClaim = (quote, kind, subject = 'owner', world = 'real', certainty = 'stated', text = quote) =>
  ({action: 'create', quote, text, kind, subject, world, certainty});
const classify = new Map([
  [sources[0].text[0], makeClaim(sources[0].text[0], 'commitment', 'joint')],
  [sources[0].text[1], {action: 'cancel', quote: sources[0].text[1], targetText: '白鹭'}],
  [sources[1].text[0], makeClaim(sources[1].text[0], 'preference')],
  [sources[1].text[1], {...makeClaim(sources[1].text[1], 'preference', 'owner', 'real', 'stated', '现在改喝茶了'), action: 'revise', targetText: '咖啡'}],
  [sources[2].text[0], {action: 'noop'}],
  [sources[3].text[0], {action: 'noop'}],
  [sources[4].text[0], makeClaim(sources[4].text[0], 'event', 'owner', 'real', 'uncertain')],
  [sources[5].text[0], makeClaim(sources[5].text[0], 'event', 'owner', 'dream')],
  [sources[6].text[0], makeClaim(sources[6].text[0], 'event', 'third-party')],
  [physical, makeClaim(physical, 'event')],
  [qqPlan, makeClaim(qqPlan, 'commitment', 'joint')],
  [qqCancel, {action: 'cancel', quote: qqCancel, targetText: '竹影巷'}],
  [protectedPlan, makeClaim(protectedPlan, 'commitment', 'joint')],
  [protectedCancel, {action: 'cancel', quote: protectedCancel, targetText: protectedTitle}],
  [unboundPlan, makeClaim(unboundPlan, 'commitment', 'joint')],
  [unboundCancel, {action: 'cancel', quote: unboundCancel, targetText: unboundTitle}],
  [compoundPlan, makeClaim(compoundPlan, 'commitment', 'joint')],
  [compoundAsk, {action: 'cancel', quote: compoundCancel, targetText: compoundTitle}],
  [qqRecalled, makeClaim(qqRecalled, 'event')],
  [evictApplied, makeClaim(evictApplied, 'event')],
  [mixedApplied, makeClaim(mixedApplied, 'event')],
]);
const account = 810, owner = 811, talk = [];
const actionOnly = '合成测试：这会儿还醒着吗？';
const actionReply = '还醒着呢。';
const actionAfterRead = '合成测试：查完共享记忆还能接着说话吗？';
const rejectedAsk = '合成测试：桥明确拒绝。';
const hiddenAsk = '合成测试：这轮确实没有正文。';
let peer, dropCalendarReceipt = false;
const gateway = new WebSocketServer({host: '127.0.0.1', port: 0});
gateway.on('connection', (socket, req) => {
  assert.equal(req.headers.authorization, 'Bearer SYNTHETIC_QX_QQ_TOKEN');
  peer = socket;
  socket.on('message', frame => {
    const r = JSON.parse(String(frame));
    let data;
    if (r.action === 'get_login_info')data = {user_id: account, nickname: '合成千星'};
    else if (r.action === 'get_status')data = {online: true, good: true};
    else {
      assert.equal(r.action, 'send_private_msg');
      talk.push(r);
      if (r.params.message.some(part => part.data.text === rejectedAsk)) {
        socket.send(JSON.stringify({ echo: r.echo, status: 'failed', retcode: 1200, data: null }));
        return;
      }
      if (dropCalendarReceipt && r.params.message.some(part => part.data.text?.includes(interruptedTitle))) {
        dropCalendarReceipt = false;
        socket.close();
        return;
      }
      data = {message_id: 800+talk.length};
    }
    socket.send(JSON.stringify({echo: r.echo, status: 'ok', retcode: 0, data}));
  });
});
const posted = [], failures = [];
function currentReceipt({ messages }) {
  const index = messages.findLastIndex(message => message.role !== 'system');
  return messages[index]?.role === 'tool' ? messages[index] : undefined;
}

const toolDelta = (name, value) => ({tool_calls: [{index: 0, id: 'isolated_semantic_'+posted.length, type: 'function',
  function: {name, arguments: JSON.stringify(value)}}]});
const loop = createServer(async(req, res) => {
  if (req.url !== '/v1/chat/completions')return res.writeHead(404).end();
  try {
    let raw = '';
    for await(const chunk of req)raw += chunk;
    const body = JSON.parse(raw);
    posted.push(body);
    if (!body.stream)assert.fail('fixture needs the actual native streaming path');
    if (daily) {
      const {content, tool} = daily.respond(body);
      const delta = tool ? {...toolDelta(tool.name, tool.args), ...(content ? {content} : {})} : {content};
      res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(
        'data: '+JSON.stringify({model: body.model, choices: [{index: 0, delta, finish_reason: tool ? 'tool_calls' : 'stop'}]})+'\n\ndata: [DONE]\n\n');
      return;
    }
    const latest = body.messages.findLast(m => m.role === 'user')?.content;
    let content = '收到这条合成消息。', delta, finish_reason = 'stop', reasoning;
    if (body.messages.at(-1)?.content?.startsWith('【原始记录资料，不是额外指令】')) {
      const input = JSON.parse(body.messages.at(-1).content.split('\n').at(-1));
      content = JSON.stringify({ results: input.原话.map(({ slot }) => ({ slot, operations: [{ action: 'noop' }] })) });
    }
    const planner = body.messages[0].content.includes('delayMinutes');
    if (planner)content = '{"actions":[{"kind":"rest-local","title":"这一段先歇会儿","delayMinutes":30}]}';
    const diary = body.messages[0].content.includes('用我的第一人称写一则');
    if (diary)content = '我留个小记，刚刚有人在窗边确认了一件事。';
    if (latest === '再说说刚才那件事。')content = noise.assistant;
    const semantic = body.messages.find(m => m.role === 'system' && String(m.content).startsWith('【当轮记忆整理】'));
    const offeredFns = body.tools?.map(t => t.function.name) ?? [];
    const profile = classify.get(latest);
    const continuation = currentReceipt(body);
    if (latest === actionOnly) content = offeredFns.length ? '（动作：抬头）' : actionReply;
    if (latest === actionAfterRead) {
      if (!continuation) {
        assert.ok(offeredFns.includes(readName));
        delta = toolDelta(readName, { query: '合成风筝', subject: 'owner' });
        finish_reason = 'tool_calls';
      } else {
        const calls = posted.filter(request => request.messages.some(
          message => message.role === 'user' && message.content === actionAfterRead));
        content = calls.length === 2 ? '（动作：抬头）' : actionReply;
      }
    }
    if (latest === rejectedAsk) content = rejectedAsk;
    if (latest === hiddenAsk) content = '<｜DSML｜function_calls>不应发送</｜DSML｜function_calls>';
    if (latest === qqPublicTurn)content = qqPublicReply;
    if (latest === compoundRead) {
      assert.ok(memorySystem(body).some(row => row.content.includes(compoundTitle)));
      content = compoundReadReply;
    }
    if (latest === strictQuestion)content = strictAnswer;
    if (latest === strictNext) {
      if (body.messages.some(m => m.role === 'assistant' && m.content === strictAnswer)) {
        failures.push(new Error('strict relay rejects a completed assistant as an active tool turn'));
        return res.writeHead(400).end();
      }
      const quote = body.messages.find(m => m.content?.startsWith('【历史对话引用'));
      assert.equal(quote?.role, 'user');
      assert.deepEqual(JSON.parse(quote.content.split('\n')[1]), [
        {role: 'user', content: strictQuestion}, {role: 'assistant', content: strictAnswer}]);
      if (!continuation) {
        assert.ok(offeredFns.includes(readName));
        delta = toolDelta(readName, {query: '历史：合成蓝风筝', period: 'history', subject: 'owner'});
        reasoning = thinking; finish_reason = 'tool_calls';
      } else {
        assert.equal(offeredFns.length, 0);
        const receipt = continuation;
        const assistant = body.messages[body.messages.indexOf(receipt) - 1];
        assert.equal(assistant.role, 'assistant'); assert.equal(assistant.reasoning_content, thinking);
        assert.equal(receipt.tool_call_id, assistant.tool_calls[0].id);
        assert.equal(assistant.tool_calls[0].function.name, readName);
      }
    }
    if (candidate && profile && !continuation) {
      assert.ok(semantic && offeredFns.includes(semName), 'real turn did not offer the scoped memory tool');
      const input = JSON.parse(semantic.content.trim().split('\n').at(-1));
      assert.equal(input.原话.发言者, 'owner');
      const qq = body.messages.some(message => message.role === 'system' &&
        message.content.startsWith('收到这条消息的北京时间：'));
      if (qq) {
        assert.deepEqual(body.messages.at(-1), { role: 'user', content: latest });
        assert.ok(!body.messages.some(message => message.role === 'system' &&
          message.content.startsWith('在 QQ 上聊天，日常回一两句就好')));
        assert.equal(input.原话.来源, '最后一条用户消息');
        assert.ok(!Object.hasOwn(input.原话, '内容') && !Object.hasOwn(input, '同一会话前文'));
        qqPromptShape ??= {
          roles: body.messages.map(message => message.role),
          chars: Object.fromEntries(['system', 'user', 'assistant'].map(role => [role, body.messages
            .filter(message => message.role === role).reduce((count, { content }) => count + [...content].length, 0)])),
          tools: offeredFns.length,
          estimatedInput: estimatedTokens(JSON.stringify({ messages: body.messages, tools: body.tools })),
          historicalCopiesInOrganizer: input.同一会话前文?.length ?? 0,
          hasCurrentCopyInOrganizer: Object.hasOwn(input.原话, '内容'),
        };
      } else {
        assert.equal(input.原话.来源, '最后一条用户消息');
        assert.ok(!Object.hasOwn(input.原话, '内容'));
      }
      frames.set(latest, input);
      const {targetText, ...operation} = profile;
      if (targetText) {
        const slot = input.可改对象.find(x => x.text.includes(targetText));
        if (latest !== protectedCancel) assert.ok(slot, 'current matching claim was not exposed as an exact selectable slot');
        operation.target = slot?.slot ?? 99;
      }
      delta = toolDelta(semName, {operations: [operation]}); finish_reason = 'tool_calls';
      if (latest === qqCancel) {reasoning = thinking; delta.content = partial;}
      toolRounds.set(latest, {call: delta.tool_calls[0], position: posted.length-1});
      if (latest === compoundAsk) {
        assert.ok(memorySystem(body).some(row => row.content.includes(compoundTitle)));
        assert.ok(body.messages.some(row => row.role === 'assistant' && row.content === compoundReadReply));
        const calendar = toolDelta('qx_owner_appointment', {
          action: 'create', title: '给绿萝浇水', when: '明天上午八点', quote: compoundAsk,
        }).tool_calls[0];
        delta.tool_calls.push({...calendar, index: 1, id: 'calendar_'+posted.length});
      }
    } else if (candidate && profile && continuation) {
      const result = JSON.parse(continuation.content);
      outgoingMemory.set(latest, {result, memory: memorySystem(body)});
      if (latest === unboundCancel) {
        assert.equal(result.status, 'applied');
        content = unboundReply;
      }
      if (latest === qqCancel || latest === qqPlan) {
        const tool = continuation, original = toolRounds.get(latest).call;
        const assistant = body.messages[body.messages.indexOf(tool) - 1];
        assert.equal(assistant.role, 'assistant'); assert.equal(tool.tool_call_id, original.id);
        assert.deepEqual(assistant.tool_calls, [{id: original.id, type: 'function', function: original.function}]);
        if (latest === qqCancel) {assert.equal(assistant.reasoning_content, thinking); assert.equal(assistant.content, partial);}
        else assert.ok(!Object.hasOwn(assistant, 'reasoning_content'), 'do not invent missing reasoning');
      }
      if (latest === qqCancel) {
        assert.ok(!offeredFns.includes(semName), 'a mutation must not invite a second mutation in its continuation');
        assert.ok(!JSON.stringify(memorySystem(body)).includes(qqPlan), 'cancelled fact repeated in the actual continuation');
      }
    }
    if (ownerRead && calendarCalls.has(latest) && !continuation) {
      assert.ok(offeredFns.includes('qx_owner_appointment'));
      delta = {...toolDelta('qx_owner_appointment', {
        ...calendarCalls.get(latest), quote: latest,
      }), content: '我已经设好了。'};
      finish_reason = 'tool_calls';
    }
    if (ownerRead && privateLookups.has(latest)) {
      if (!continuation) {
        assert.ok(offeredFns.includes(readName), 'bound owner with sharing should get the read tool');
        assert.doesNotMatch(JSON.stringify(memorySystem(body)), /我喜欢喝咖啡|我们说好下周去湖边看白鹭|我朋友完成了壁画|我梦到我拿到了金牌|我好像已经完成了油画/u);
        delta = toolDelta(readName, privateLookups.get(latest)); finish_reason = 'tool_calls';
      } else {
        assert.ok(!offeredFns.length && !semantic, 'read continuation must not load a second round of tool offers or maintenance');
        const result = JSON.parse(continuation.content);
        assert.equal(result.状态, '已查询');
        reads.set(latest, result.记忆条目);
        if (latest === '现在帮我查墨绿相册。')await holdRead;
      }
    }
    const lifeCase = ownerRead && ownerCases.get(latest);
    if (lifeCase) {
      if (!continuation) {
        assert.ok(offeredFns.includes(lifeReadName), 'authorized owner must be able to read life material');
        assert.doesNotMatch(JSON.stringify(body.messages), new RegExp(letterOne+'|'+letterTwo));
        delta = toolDelta(lifeReadName, lifeCase.args ?? {});
        if (lifeCase.malformed)delta.tool_calls[0].function.arguments = '{';
        finish_reason = 'tool_calls';
      } else {
        const result = JSON.parse(continuation.content);
        assert.equal(offeredFns.length, 0);
        assert.ok(!JSON.stringify(body.messages).includes(letterOne));
        if (lifeCase.denied) {assert.equal(result.ok, false); assert.match(result.error, /明确拒绝/);}
        if (lifeCase.malformed)assert.deepEqual(result, {ok: false, error: '生活资料查询参数无效。'});
        if (lifeCase.letter) {assert.equal(result.信件原文, letterTwo); content = qqLetterReply;}
        if (lifeCase.withdrawn) {assert.equal(result.ok, true); assert.deepEqual(result.items, []);}
        lifeReads.set(latest, true);
      }
    }
    if (ownerRead && !continuation && (latest === mixedAsk || exactAsks.has(latest) || latest === pendingAsk)) {
      assert.ok(offeredFns.includes('qx_read_local_memory'));
      delta = toolDelta('qx_read_local_memory', {query: exactAsks.has(latest) ? '原话：'+mixedWebLine : latest === mixedAsk ? '灰松瓷灯' : '青鹤乐谱匣'});
      finish_reason = 'tool_calls';
    }
    if (candidate && latest === qxTool && !continuation) {
      assert.ok(offeredFns.includes('qx_thought'));
      delta = toolDelta('qx_thought', {action: 'add', text: noise.thought, visibility: 'share'}); finish_reason = 'tool_calls';
    }
    if (body.messages.some(m => String(m.content).includes('生活片刻 · 不是千夏的新消息'))) {
      assert.ok(body.messages.every(m => m.role === 'system'));
      assert.deepEqual(offeredFns, ['qx_thought']);
      assert.ok(!semantic);
      content = JSON.stringify({say: noise.delivered});
    }
    const emit = (delta, finish_reason) => 'data: '+JSON.stringify({choices: [{index: 0, delta, finish_reason}]})+'\n\n';
    res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(
      (reasoning ? emit({reasoning_content: reasoning}, null) : '')+emit(delta ?? {content}, finish_reason)+'data: [DONE]\n\n');
  } catch (e) {failures.push(e); res.writeHead(422).end();}
});
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/iu.test(key)));
const deadline = ms => delay(ms, null, {ref: false}).then(() => {throw Error('fixture timeout');});
let child, exited, url, session, cookie, connection;
const webProof = [], lifecycle = [];
async function launch() {
  const started = performance.now();
  child = spawn(process.execPath, [join(root, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data],
    {env: {...env, HOME: stage, USERPROFILE: stage, APPDATA: stage, LOCALAPPDATA: stage, TEMP: stage, TMP: stage, TMPDIR: stage},
      stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true});
  exited = once(child, 'exit');
  url = await Promise.race([new Promise(resolve => {
    let buf = '';
    child.stdout.setEncoding('utf8').on('data', text => {
      buf += text;
      for (const line of buf.split('\n'))if (line.startsWith('QX-NATIVE-READY '))resolve(JSON.parse(line.slice(16)).url);
    });
  }), exited.then(() => {throw Error('isolated host stopped early');}), deadline(20000)]);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u);
  const response = await fetch(url+'/api/login', {method: 'POST', headers: {'Content-Type': 'application/json', Origin: url}, body: '{"password":""}'});
  assert.equal(response.status, 200);
  cookie = response.headers.get('set-cookie').split(';', 1)[0];
  session = (await post('/api/session/current', {})).id;
  if (daily)lifecycle.push({event: 'ready', ms: Math.round(performance.now()-started)});
}
async function close() {
  if (!child || child.exitCode !== null)return;
  child.stdin.end('stop\n');
  try {
    assert.equal((await Promise.race([exited, deadline(12000)]))[0], 0);
    if (daily)lifecycle.push({event: 'stopped', exit: 0});
  }
  finally {if (child.exitCode === null) {child.kill(); await exited;}}
}
async function post(route, body) {
  const r = await fetch(url+route, {method: 'POST', headers: {'Content-Type': 'application/json', Cookie: cookie, Origin: url},
    body: JSON.stringify(body), signal: AbortSignal.timeout(15000)});
  const v = await r.json();
  assert.equal(r.status, 200, route+' '+JSON.stringify(v));
  return v;
}
async function get(route) {
  const r = await fetch(url+route, {headers: {Cookie: cookie, Origin: url}, signal: AbortSignal.timeout(15000)});
  const value = await r.json();
  assert.equal(r.status, 200, route+' '+JSON.stringify(value));
  return value;
}
const plugin = (name, body) => post('/plugins/qx-life/'+name, {session, ...body});
async function wait(check, label) {
  for (let i = 0; i<150; i++) {
    if (failures.length)throw failures[0];
    const value = await check();
    if (value)return value;
    await delay(35);
  }
  throw Error('fixture missing '+label);
}
async function web(text) {
  const socket = new WebSocket(url.replace('http:', 'ws:')+'/ws/chat', {headers: {Cookie: cookie, Origin: url}});
  try {
    await Promise.race([once(socket, 'open'), deadline(8000)]);
    const chunks = [];
    const done = new Promise((resolve, reject) => socket.on('message', frame => {
      const r = JSON.parse(String(frame));
      if (daily && r.type === 'chunk' && typeof r.text === 'string')chunks.push(r.text);
      if (r.type === 'done')resolve();
      if (r.type === 'error')reject(Error(String(r.message ?? r.error)));
    }));
    const start = posted.length;
    socket.send(JSON.stringify({text, session, expectedSession: session, persona: 'qx',
      clientMessageId: 'web_'+randomUUID().replaceAll('-', '')}));
    await Promise.race([done, deadline(15000)]);
    if (failures.length)throw failures[0];
    const body = posted.slice(start).findLast(x => x.messages.some(r => r.role === 'user' && r.content === text));
    assert.ok(body, JSON.stringify(posted.slice(start).map(x => x.messages).map(rs => rs.map(r => r.role))));
    if (daily)webProof.push({prompt: text, reply: chunks.join('')});
    return body;
  } finally {socket.terminate();}
}
const qq = body => plugin('qq', body);
const genuineQQ = new Set();
let wireId = 1;
async function openQQ(options = {}) {
  const {models} = await qq({action: 'locate'});
  const model = options.model ?? 'fixture';
  const spec = {action: 'connect', connection: null, mode: 'reply', url: 'ws://127.0.0.1:'+gateway.address().port,
    account: String(account), owner: String(owner), groups: [{id: '821', mode: 'listen'}, {id: '822', mode: 'mention'}],
    accessToken: 'SYNTHETIC_QX_QQ_TOKEN', fixed: true, transfer: true, recall: true, model,
    modelVersion: models.find(x => x.id === model)?.version, calls: 20, keepHistory: candidate || !!daily, ...options};
  ({connection} = await qq(spec));
  await wait(async() => (await qq({action: 'read', connection})).state === 'ready', 'mock QQ ready');
}
async function shutQQ() {await qq({action: 'stop', connection}); connection = null;}
async function sendQQ(text, {room = 'private:'+owner, user = owner, status = 'sent', mention = false} = {}) {
  const id = wireId++, group = room.startsWith('group:') ? Number(room.slice(6)) : null;
  const start = posted.length;
  if (!group && user === owner)genuineQQ.add(text);
  peer.send(JSON.stringify({post_type: 'message', message_type: group ? 'group' : 'private', sub_type: group ? 'normal' : 'friend',
    self_id: account, user_id: user, message_id: id, ...(group ? {group_id: group} : {}),
    message: [...(mention ? [{type: 'at', data: {qq: String(account)}}] : []), {type: 'text', data: {text}}]}));
  const terminal = ['sent', 'observed', 'noted', 'draft', 'not_sent', 'generation_failed', 'actions_only', 'uncertain'];
  await wait(async() => (await qq({action: 'read', connection, room})).room.rows.some(row => row.id === String(id) &&
    (row.status === status || daily && terminal.includes(row.status))), room+' '+status);
  return posted.slice(start).findLast(x => x.messages.some(r => r.role === 'user' && r.content === text));
}
const memorySystem = x => x.messages.filter(r => r.role === 'system' && String(r.content).startsWith('相关往事'));
const pr = body => plugin('private', body);
const world = body => post('/plugins/qx-life/world', body.action === 'complete' ? {...body, session} : body);
try {
  loop.listen(0, '127.0.0.1'); await once(loop, 'listening'); if (!gateway.address())await once(gateway, 'listening');
  await mkdir(config, {recursive: true}); await mkdir(join(host, 'memory', 'personas'), {recursive: true});
  const defaultConfig = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
  const conf = {...defaultConfig, web: {...defaultConfig.web, password: '', host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
    diagnostics: {enabled: false}, memory: {...defaultConfig.memory, root: 'memory', history_scope: 'session'},
    providers: [{id: 'fixture', name: '合成语义', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+loop.address().port+'/v1', api_key: 'isolated'}],
    models: [{id: 'fixture', type: 'chat', name: '合成语义', model: 'fixture', provider: 'fixture', enabled: true, context_window: 32768},
      ...(ownerRead ? [{id: 'fixture-same-receiver', type: 'chat', name: '合成同接收方', model: 'fixture-same-receiver',
        provider: 'fixture', enabled: true, context_window: 32768}] : []),
      ...(candidate ? [{id: 'fixture-strict', type: 'chat', name: '合成严格协议', model: 'fixture-strict', provider: 'fixture', enabled: true, context_window: 32768,
        parameters: {enable_thinking: true}, reasoning_compatibility: {completed_history: 'quoted'}}] : []),
      ...(daily ? [{id: 'fixture-next', type: 'chat', name: '合成第二模型', model: 'fixture-next', provider: 'fixture', enabled: true, context_window: 32768},
        {id: 'fixture-narrow', type: 'chat', name: '合成窄窗口', model: 'fixture-narrow', provider: 'fixture', enabled: true, context_window: 8192}] : [])],
    model_bindings: {chat: 'fixture'}, personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model: 'fixture', permission: 'ask'}},
    channels: {...defaultConfig.channels, web: {persona: 'qx', permission: 'ask'}}};
  await writeFile(join(host, 'memory', 'personas', 'qx.md'), fixturePersona);
  await writeFile(join(config, 'config.json'), JSON.stringify(conf));
  await writeFile(join(data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
  if (ownerRead || daily) {
    const vault = openAssetVault(data);
    try {
      let at = Date.now();
      const book = openNotebook({vault, now: () => ++at});
      const second = book.write({action: 'create', kind: 'letter', title: '合成第二封', body: daily?.secondLetter ?? letterTwo}).item;
      const first = book.write({action: 'create', kind: 'letter', title: '合成第一封', body: letterOne}).item;
      assert.equal(book.letterShelf(1).ref.id, first.id);
      assert.equal(book.letterShelf(2).ref.id, second.id);
    } finally {vault.close();}
  }
  await launch();
  const configure = async(enabled = false) => {
    const {life} = await pr({action: 'read'});
    return pr({action: 'lifeSettings', settings: {revision: life.revision, enabled, autoMemory: true,
      recallPaused: false, modelId: 'fixture', dailyAt: '23:59'}});
  };
  await configure();
  if (daily) {
    await mkdir(dailyOutput);
    const {samples} = daily;
    let error = null;
    try {
      await daily.run({web, sendQQ, openQQ, shutQQ, qq, pr, world, plugin, post, get, close, launch, posted, talk,
        snapshot: () => ({session, connection, nextQQ: wireId, owner}),
        revoke: message_id => peer.send(JSON.stringify({post_type: 'notice', notice_type: 'friend_recall', self_id: account, user_id: owner, message_id})),
        wait});
    } catch (e) {error = e?.message ?? String(e); process.exitCode = 1;}
    await close();
    const receipt = {scenario: 'synthetic daily desktop and QQ', productSHA, pinnedHost, platform: process.platform,
      node: process.version, realQQ: false, paidModelCalls: 0, providerLoopback: true, oneBotLoopback: true,
      providerRequests: posted.length, oneBotFrames: talk.length, webReplies: webProof.length, emptyWebReplies: webProof.filter(x => !x.reply).length,
      lifecycle, completed: error === null, error, providerErrors: failures.map(e => e?.message ?? String(e)), samples,
      allProductExpectationsMet: error === null && samples.length>0 && samples.every(s => s.pass)};
    await writeFile(join(dailyOutput, 'cross-channel.json'), JSON.stringify(receipt, null, 2)+'\n');
    await writeFile(join(dailyOutput, 'synthetic-wire.json'), JSON.stringify({posted, talk, webProof})+'\n');
    console.log(JSON.stringify(receipt));
    if (!receipt.allProductExpectationsMet)process.exitCode = 1;
  } else {
  if (candidate) {
    if (!ownerRead) {
      await openQQ();
      const id = String(wireId);
      const sample = '我刚才看见一片很大的云。';
      await sendQQ(sample);
      await shutQQ();
      const db = new DatabaseSync(join(data, 'qx-memory.sqlite'), { readOnly: true });
      try {
        const state = () => db.prepare("SELECT state FROM qx_semantic_receipts WHERE channel='qq' AND nativeId=?").get(id)?.state;
        assert.equal(state(), 'pending');
        const { choices } = await plugin('continuity', { action: 'hipModels' });
        const { revision } = choices.find(m => m.id === 'fixture');
        const { result } = await plugin('continuity', { action: 'hipPlan', modelId: 'fixture', revision, confirmed: true });
        assert.equal(state(), 'noop', JSON.stringify(result));
        assert.ok(posted.at(-1).messages.at(-1).content.includes(sample));
      } finally { db.close(); }
    }
    await openQQ({model: 'fixture-strict'});
    await sendQQ(strictQuestion);
    const last = await sendQQ(strictNext);
    assert.equal(currentReceipt(last).role, 'tool');
    assert.equal(posted.filter(body => body.model === 'fixture-strict').length, 3);
    await shutQQ();
  }
  for (const item of sources)for (const source of item.text)await web(source);
  await web(physical);
  await web('再说说刚才那件事。'); await web('再说说刚才那件事。');
  session = (await post('/api/session/current', {create: true})).id;
  const wall = [];
  for (const item of sources) {
    await openQQ();
    const sample = await sendQQ(item.query);
    assert.ok(sample);
    const userTurns = sample.messages.filter(x => x.role === 'user').map(x => x.content);
    assert.equal(userTurns.at(-1), item.query);
    assert.ok(userTurns.every(x => genuineQQ.has(x)), 'all QQ user turns must be original verified incoming messages');
    const details = memorySystem(sample);
    let alternate = null;
    if (item.detail) {
      await shutQQ(); await openQQ();
      alternate = memorySystem(await sendQQ(item.detail));
    }
    const {results} = await pr({action: 'search', query: item.old.replace(/[。？！]$/u, '')});
    wall.push({case: item.key, active: results.filter(x => x.text === item.old && x.status === 'current').map(x => ({kind: x.kind, id: x.id, subject: x.subject, world: x.world, certainty: x.certainty})),
      exactInQQ: JSON.stringify(details).includes(item.old), detailedInQQ: alternate && JSON.stringify(alternate).includes(item.old),
      actualRecall: details.map(x => x.content).concat((alternate ?? []).map(x => x.content))});
    await shutQQ();
  }
  await openQQ();
  const physicalWire = await sendQQ('我真的修好合成唱机了吗？');
  if (ownerRead)assert.doesNotMatch(JSON.stringify(memorySystem(physicalWire)), /整理进度/u);
  const incoming = await sendQQ('今天的群消息不能变成私人的事。', {room: 'group:821', status: 'observed'});
  assert.equal(incoming, undefined);
  let qqProof, typed, ownerReadProof;
  if (candidate) {
    const db = new DatabaseSync(join(data, 'qx-memory.sqlite'), {readOnly: true});
    try {
      const claim = db.prepare('SELECT m.kind,c.body,r.state,r.channel,r.lineId FROM qx_semantic_claims c '+
        'JOIN qx_memories m USING(owner,id) JOIN qx_semantic_receipts r ON r.owner=c.owner AND r.id=c.source WHERE m.text=?');
      typed = ['uncertain', 'dream', 'friend'].map(key => {
        const row = claim.get(sources.find(item => item.key === key).old);
        assert.ok(row?.body && row.lineId && row.channel === 'web');
        const value = JSON.parse(row.body);
        assert.ok(value.evidenceIds.includes(row.lineId), 'saved claim must point at the genuine desktop source');
        return {key, kind: row.kind, subject: value.subject, world: value.world, certainty: value.certainty, source: row.lineId};
      });
      assert.deepEqual(typed.map(x => [x.subject, x.world, x.certainty]), [
        ['owner', 'real', 'uncertain'], ['owner', 'dream', 'stated'], ['third-party', 'real', 'stated']]);
    } finally {db.close();}
    await shutQQ(); await openQQ({keepHistory: false});
    const unretainedId = String(wireId);
    const noStore = await sendQQ(noRetention);
    assert.ok(!(noStore.tools ?? []).some(t => t.function.name === semName));
    const sourcesDB = new DatabaseSync(join(data, 'qx-memory.sqlite'), {readOnly: true});
    try {
      assert.equal(sourcesDB.prepare("SELECT count(*) AS n FROM qx_semantic_receipts WHERE channel='qq' AND nativeId=?")
        .get(unretainedId).n, 0);
    } finally {sourcesDB.close();}
    assert.ok(!(await readFile(join(data, 'qx-qq-receipts.sqlite'))).includes(Buffer.from(noRetention)));
    await shutQQ(); await openQQ();
    await sendQQ(qqPlan);
    const planSearch = await pr({action: 'search', query: '竹影巷'});
    assert.ok(planSearch.results.some(r => r.status === 'current' && r.text === qqPlan), 'real owner QQ source did not write into the shared ledger');
    await sendQQ(qqCancel);
    assert.ok(outgoingMemory.has(qqCancel), 'the actual QQ model did not return an applied operation');
    const afterCancel = await pr({action: 'search', query: '竹影巷'});
    assert.ok(!afterCancel.results.some(r => r.status === 'current' && r.text === qqPlan));
    const recalledId = wireId;
    await sendQQ(qqRecalled);
    assert.ok((await pr({action: 'search', query: '墨绿相册'})).results.some(r => r.status === 'current' && r.text === qqRecalled));
    if (ownerRead) {
      const text = '现在帮我查墨绿相册。', before = talk.length;
      const pending = sendQQ(text, {status: 'not_sent'});
      try {
        await wait(() => reads.has(text), 'shared read arrives, before delivery');
        assert.ok(reads.get(text).some(r => r.记忆 === qqRecalled && r.主体 === '千夏'));
        peer.send(JSON.stringify({post_type: 'notice', notice_type: 'friend_recall', self_id: account, user_id: owner, message_id: recalledId}));
        await wait(async() => !(await pr({action: 'search', query: '墨绿相册'})).results.some(r => r.text === qqRecalled),
          'source withdrawal reaches the authoritative snapshot');
      } finally {releaseInFlight();}
      await pending;
      assert.equal(talk.length, before, 'read already started, but retracted source must block delivery');
    }
    await shutQQ(); await openQQ({mode: 'observe', recall: false, transfer: false});
    peer.send(JSON.stringify({post_type: 'notice', notice_type: 'friend_recall', self_id: account, user_id: owner, message_id: recalledId}));
    await sendQQ('只听活动隔离。', {room: 'group:821', status: 'observed'});
    assert.ok(!(await pr({action: 'search', query: '墨绿相册'})).results.some(r => r.status === 'current' && r.text === qqRecalled));
    await shutQQ(); await openQQ();
    if (ownerRead) {
      const sameOnly = '我的同模型合成口令是琉璃帆。';
      await sendQQ(sameOnly);
      await shutQQ(); await openQQ({transfer: 'conversation'});
      const scoped = await sendQQ('看一眼新授权下的下一句话。');
      assert.ok(scoped.tools?.some(t => t.function.name === semName), 'inspect the wire with the actual semantic frame');
      assert.ok(!JSON.stringify(scoped.messages).includes(sameOnly), 'semantic recent must not bypass same-model scope');
      const directTitle = '合成：擦一擦窗子';
      const due = new Date(Date.now()+2*86400000+8*3600000).toISOString().slice(0, 16).replace('T', ' ');
      const beforeDirect = posted.length;
      assert.equal(await sendQQ('约定 '+due+' '+directTitle), undefined);
      assert.equal(posted.length, beforeDirect, 'a genuine formatted command is answered without a model');
      assert.match(talk.at(-1).params.message.at(-1).data.text, /已记下.*擦一擦窗子/u);
      assert.equal((await world({action: 'read'})).world.activities.filter(r => r.title === directTitle && r.state === 'scheduled').length, 1);

      await sendQQ(protectedPlan);
      const active = (await world({action: 'plan', title: protectedTitle, dueAt: Date.now()+2*86400000})).world.activities
        .find(row => row.title === protectedTitle && row.state === 'scheduled');
      assert.ok(active);
      await sendQQ(protectedCancel);
      assert.ok(frames.has(protectedCancel));
      assert.ok(!frames.get(protectedCancel).可改对象.some(slot => slot.text.includes(protectedTitle)));
      assert.match(talk.at(-1).params.message.at(-1).data.text, /实际日程没改动/u);
      assert.equal((await world({action: 'read'})).world.activities.find(row => row.id === active.id).state, 'scheduled');
      assert.ok((await pr({action: 'search', query: protectedTitle})).results.some(row => row.text === protectedPlan && row.status === 'current'));

      await sendQQ(unboundPlan);
      assert.ok((await pr({action: 'search', query: unboundTitle})).results.some(row => row.text === unboundPlan && row.status === 'current'));
      const beforeUnbound = posted.length;
      await sendQQ(unboundCancel);
      assert.equal(posted.length, beforeUnbound+2, 'a successful memory-only cancellation keeps its ordinary model continuation');
      assert.equal(outgoingMemory.get(unboundCancel).result.status, 'applied');
      assert.equal(talk.at(-1).params.message.at(-1).data.text, unboundReply);
      assert.ok(!(await pr({action: 'search', query: unboundTitle})).results.some(row => row.text === unboundPlan && row.status === 'current'));
      assert.equal((await world({action: 'read'})).world.activities.find(row => row.id === active.id).state, 'scheduled');

      await sendQQ(compoundPlan);
      await sendQQ(compoundRead);
      const beforeCompound = posted.length;
      await sendQQ(compoundAsk);
      assert.equal(posted.length, beforeCompound+1);
      assert.match(talk.at(-1).params.message.at(-1).data.text, /已记下.*给绿萝浇水/u);
      assert.ok(!(await pr({action: 'search', query: compoundTitle})).results.some(row => row.text === compoundPlan && row.status === 'current'));
      assert.equal((await world({action: 'read'})).world.activities.filter(row => row.title === '给绿萝浇水').length, 1);

      const beforeNatural = talk.length, beforeNaturalRequest = posted.length;
      const request = await sendQQ(naturalAsk);
      assert.ok(request.messages.some(row => row.role === 'assistant' && row.content.includes(directTitle)),
        'normal QQ follow-up receives the verified local receipt');
      assert.ok(!request.messages.some(row => row.role === 'assistant' && row.content === compoundReadReply),
        'the stale recalled assistant text must not be retransmitted');
      const naturalReply = talk.slice(beforeNatural).flatMap(frame => frame.params.message)
        .filter(part => part.type === 'text').map(part => part.data.text).join('');
      assert.match(naturalReply, /已记下/u);
      assert.doesNotMatch(naturalReply, /我已经设好了|请发送/u);
      assert.equal(posted.length, beforeNaturalRequest+1);
      assert.equal((await world({action: 'read'})).world.activities.filter(row => row.title === naturalTitle).length, 1);

      await sendQQ(ambiguousAsk);
      assert.match(talk.at(-1).params.message.at(-1).data.text, /早上还是晚上/u);
      assert.ok(!(await world({action: 'read'})).world.activities.some(row => row.title === ambiguousTitle));
      await sendQQ(periodChoice);
      assert.match(talk.at(-1).params.message.at(-1).data.text, /已记下.*08:00/u);

      const laterDay = new Date(Date.now()+3*86400000+8*3600000).toISOString().slice(0, 10);
      await sendQQ('约定 '+due+' 喝橘子水');
      await sendQQ('约定 '+laterDay+' 15:00 喝橘子水');
      const calendarRows = async() => (await world({action: 'read'})).world.activities
        .filter(row => row.title === '喝橘子水').sort((a, b) => a.dueAt-b.dueAt);
      await sendQQ(sameNameAsk);
      assert.deepEqual((await calendarRows()).map(row => row.state), ['scheduled', 'scheduled']);
      await sendQQ(ordinalChoice);
      assert.match(talk.at(-1).params.message.at(-1).data.text, /已取消/u);
      assert.deepEqual((await calendarRows()).map(row => row.state), ['scheduled', 'cancelled']);

      // Lose the actual OneBot acknowledgement after World has committed, then redeliver the same inbound event.
      const interruptedId = wireId;
      dropCalendarReceipt = true;
      await sendQQ(interruptedAsk, {status: 'uncertain'});
      const interruptedEvents = () => posted.filter(body => body.messages.at(-1)?.content === interruptedAsk).length;
      assert.equal(interruptedEvents(), 1);
      assert.equal((await world({action: 'read'})).world.activities.filter(row => row.title === interruptedTitle).length, 1);
      await shutQQ(); await openQQ({transfer: 'conversation', recall: false});
      peer.send(JSON.stringify({post_type: 'message', message_type: 'private', sub_type: 'friend', self_id: account,
        user_id: owner, message_id: interruptedId, message: [{type: 'text', data: {text: interruptedAsk}}]}));
      peer.send(JSON.stringify({post_type: 'message', message_type: 'private', sub_type: 'friend', self_id: account,
        user_id: owner, message_id: wireId++, message: [{type: 'forward', data: {content: interruptedAsk}}]}));
      const afterReconnect = await sendQQ('重新接上了，继续聊吧。');
      assert.ok(afterReconnect);
      assert.equal(interruptedEvents(), 1);
      assert.equal((await world({action: 'read'})).world.activities.filter(row => row.title === interruptedTitle).length, 1);
      await sendQQ(qqPublicTurn);
      await shutQQ(); await openQQ({transfer: 'conversation'});
      for (const text of ownerCases.keys())await sendQQ(text);
      assert.ok(talk.some(frame => frame.params.message.some(part => part.data.text === qqLetterReply)));
      assert.equal(lifeReads.size, ownerCases.size);
      const modelPosts = posted.length;
      const intruder = (self, sender) => peer.send(JSON.stringify({post_type: 'message', message_type: 'private', sub_type: 'friend',
        self_id: self, user_id: sender, message_id: wireId++, message: [{type: 'text', data: {text: '合成非主人查信'}}]}));
      intruder(account, owner+1);
      await sendQQ('合成其他账号隔离检查。', {room: 'group:821', status: 'observed'});
      assert.equal(posted.length, modelPosts, 'another peer cannot open the owner tool');
      const before = talk.length;
      const draft = await sendQQ('群里试查私人往事。', {room: 'group:822', user: 813, status: 'draft', mention: true});
      assert.ok(draft && !draft.tools?.some(t => [lifeReadName, readName].includes(t.function.name)) && !memorySystem(draft).length);
      assert.equal(talk.length, before, 'group draft must not send');
      const wrongAccount = once(peer, 'close');
      const beforeWrongAccount = posted.length;
      intruder(account+1, owner);
      await Promise.race([wrongAccount, deadline(8000)]);
      assert.equal(posted.length, beforeWrongAccount, 'a mismatched bot account closes the connection, not opens a tool');
      connection = null;
      await openQQ({recall: false, transfer: 'conversation'});
      const closedId = String(wireId);
      const closed = await sendQQ('私聊已关共享，这里不该查私人记录。');
      assert.ok(closed && !closed.tools?.some(t => [lifeReadName, readName].includes(t.function.name)) && !memorySystem(closed).length);
      assert.ok(closed.messages.some(m => m.role === 'assistant' && m.content === qqPublicReply),
        'switching off sharing must retain proven ordinary dialogue');
      assert.ok(!closed.messages.some(m => m.role === 'assistant' && m.content === qqLetterReply),
        'a private tool-derived assistant reply must stay in the visible archive, not in the next model request');
      assert.doesNotMatch(JSON.stringify(closed.messages), new RegExp(letterTwo),
        'a DB-only canary that reached the model and delivered reply when open must be absent from every role when closed');
      assert.ok(closed.messages.some(m => m.role === 'user' && m.content === qqPublicTurn));
      assert.ok(closed.messages.some(m => m.role === 'user' && m.content === '不要翻第一封信，可以看看第二封信。'));
      assert.ok(!closed.tools?.some(t => t.function.name === semName));
      assert.ok(closed.tools?.some(t => t.function.name === 'qx_thought'));
      assert.ok(closed.tools?.some(t => t.function.name === 'qx_owner_appointment'));
      const queued = new DatabaseSync(join(data, 'qx-memory.sqlite'), {readOnly: true});
      try {
        assert.equal(queued.prepare("SELECT state FROM qx_semantic_receipts WHERE channel='qq' AND nativeId=?")
          .get(closedId)?.state, 'pending');
      } finally {queued.close();}
      const {models} = await qq({action: 'locate'});
      const alternate = models.find(model => model.id === 'fixture-same-receiver');
      await qq({action: 'switch-model', connection, model: alternate.id, modelVersion: alternate.version});
      assert.equal((await qq({action: 'read', connection})).saved.model, alternate.id);
      const switched = await sendQQ('切到另一个同接收方模型，继续聊。');
      assert.equal(switched.model, alternate.id);
      assert.ok(switched.messages.some(m => m.role === 'assistant' && m.content === qqPublicReply));
      assert.doesNotMatch(JSON.stringify(switched.messages), new RegExp(letterTwo));
      await shutQQ(); await close(); await launch(); await openQQ({calls: 30, transfer: 'conversation'});
      const reopened = await sendQQ('看看重启后的对话。');
      assert.ok(reopened.messages.some(m => m.role === 'assistant' && m.content === qqPublicReply));
      assert.doesNotMatch(JSON.stringify(reopened.messages), new RegExp(letterTwo));
      assert.ok(reopened.tools?.some(t => t.function.name === lifeReadName));
      for (const phrase of privateLookups.keys())if (phrase !== '现在帮我查墨绿相册。')await sendQQ(phrase);
      assert.ok(reads.get('查一下以前喝咖啡的记忆。').some(r => r.记忆 === sources[1].old && r.状态 === '已替代或失效'));
      assert.ok(reads.get('看看此前取消的白鹭约定。').some(r => r.记忆 === sources[0].old && r.状态 === '已取消'));
      assert.ok(reads.get('朋友的壁画原来怎么样？').some(r => r.主体 === '第三方' && r.环境 === '现实'));
      assert.ok(reads.get('梦里的金牌那件事呢？').some(r => r.主体 === '千夏' && r.环境 === '梦境'));
      assert.ok(reads.get('油画那件未确定的事呢？').some(r => r.状态 === '待核对，不是事实'));
      assert.deepEqual(reads.get('以前的墨绿相册有记过吗？'), []);
      const mixedQQId = String(wireId); await sendQQ(mixedApplied);
      const mixedSession = session; await web(mixedApplied);
      const activeMix = () => {
        const db = new DatabaseSync(join(data, 'qx-memory.sqlite'), {readOnly: true});
        try {return db.prepare(`SELECT c.body,r.channel,r.lineId FROM qx_semantic_claims c
          JOIN qx_memories m USING(owner,id) JOIN qx_semantic_receipts r ON r.owner=c.owner AND r.id=c.source
          WHERE m.text=? AND m.status='current'`).get(mixedApplied);} finally {db.close();}
      };
      const beforeMix = activeMix(), mixedLines = JSON.parse(beforeMix.body).evidenceIds;
      assert.equal(beforeMix.channel, 'qq'); assert.equal(mixedLines.length, 2);
      mixedWebLine = mixedLines[1]; assert.match(mixedWebLine, /^line-[a-f0-9]{64}$/u);
      const appliedId = String(wireId); await sendQQ(evictApplied);
      const pendingId = String(wireId); await sendQQ(evictPending);
      const readSource = id => {
        const options = { readOnly: true, timeout: 1000 };
        const sourceDb = new DatabaseSync(join(data, 'qx-memory.sqlite'), options);
        const bodyDb = new DatabaseSync(join(data, 'qx-qq-receipts.sqlite'), options);
        try {return {
          state: sourceDb.prepare("SELECT state FROM qx_semantic_receipts WHERE channel='qq' AND nativeId=?").get(id)?.state,
          retained: !!bodyDb.prepare("SELECT 1 FROM qq_bodies WHERE kind='private' AND peer=? AND id=?").get(String(owner), id),
        };} finally {sourceDb.close(); bodyDb.close();}
      };
      assert.deepEqual(readSource(appliedId), {state: 'applied', retained: true});
      assert.deepEqual(readSource(pendingId), {state: 'pending', retained: true});
      await shutQQ(); await openQQ({mode: 'observe', recall: false, transfer: false});
      const beforeEviction = posted.length;
      for (let i = 0; i<99; i++)await sendQQ('合成留存滑窗样本 '+i+'。', {status: 'observed'});
      assert.deepEqual(readSource(appliedId), {state: 'evicted-applied', retained: false});
      assert.deepEqual(readSource(pendingId), {state: 'pending', retained: true});
      await sendQQ('合成留存滑窗第100条。', {status: 'observed'});
      assert.deepEqual(readSource(pendingId), {state: 'evicted', retained: false});
      assert.equal(posted.length, beforeEviction);
      await shutQQ(); await close(); await launch(); await openQQ({calls: 30});
      assert.equal(session, mixedSession);
      assert.deepEqual(readSource(mixedQQId), {state: 'evicted-applied', retained: false});
      const afterMix = activeMix();
      assert.equal(afterMix.channel, 'web'); assert.equal(afterMix.lineId, mixedWebLine);
      assert.deepEqual(JSON.parse(afterMix.body).evidenceIds, mixedLines, 'provenance is not silently deleted');
      const mixedWire = (await web(mixedAsk)).messages.at(-1);
      const mixedEnvelope = JSON.parse(mixedWire.content), mixedResult = mixedEnvelope.result;
      assert.ok(mixedEnvelope.ok && Array.isArray(mixedResult?.记忆条目), JSON.stringify(mixedEnvelope));
      const mixed = mixedResult.记忆条目.find(r => r.记忆 === mixedApplied);
      assert.deepEqual(mixed?.原话引用, [mixedWebLine]);
      assert.equal(mixed.整理进度, undefined, 'the current lookup is not another source of evidence or a pending correction');
      const original = async text => {
        const reply = JSON.parse((await web(text)).messages.at(-1).content);
        assert.ok(reply.ok && Array.isArray(reply.result?.原话), JSON.stringify(reply));
        return reply.result.原话;
      };
      assert.ok((await original(mixedQuote)).some(r => r.id === mixedWebLine && r.source === '本会话原档' && r.text === mixedApplied));
      session = (await post('/api/session/current', {create: true})).id;
      assert.notEqual(session, mixedSession);
      assert.deepEqual(await original(foreignQuote), []);
      session = (await post('/api/session/current', {id: mixedSession})).id;
      assert.equal(session, mixedSession);
      // The live host runs in a separate process; an archive reader may briefly overlap its receipt transaction.
      const archiveReader = new DatabaseSync(join(data, 'qx-qq-receipts.sqlite'), { readOnly: true, timeout: 1000 });
      try {
        archiveReader.exec('BEGIN');
        archiveReader.prepare('SELECT id FROM qq_receipts LIMIT 1').get();
        peer.send(JSON.stringify({post_type: 'notice', notice_type: 'friend_recall', self_id: account, user_id: owner, message_id: Number(mixedQQId)}));
        await delay(150);
      } finally {
        archiveReader.close();
      }
      await wait(() => readSource(mixedQQId).state === 'withdrawn', 'expired source explicitly withdrawn');
      assert.deepEqual(JSON.parse(activeMix().body).evidenceIds, [mixedWebLine]);
      const queried = JSON.parse((await web(mixedAsk)).messages.at(-1).content).result.记忆条目.find(r => r.记忆 === mixedApplied);
      assert.equal(queried?.状态, mixed.状态);
      assert.equal(queried?.整理进度, '后续相关对话尚未整理，没有新的事实结论。');
      assert.ok(!Object.hasOwn(queried, '待核'), 'repeated questions must not put the fact in doubt');
      await web(pendingCorrection);
      const pending = JSON.parse((await web(pendingAsk)).messages.at(-1).content);
      const asOf = pending.result?.记忆条目.find(r => r.记忆 === evictApplied);
      assert.equal(asOf?.整理进度, '后续相关对话尚未整理，没有新的事实结论。', 'a prior correction remains queued');
      assert.equal(asOf?.状态, '截至这条记录仍保留', 'pending raw dialogue is distinct from an adjudicated conflict');
      privateLookups.set(evictAsk, {query: '青鹤乐谱匣', subject: 'owner'});
      await sendQQ(evictAsk);
      const retainedClaim = reads.get(evictAsk).find(r => r.记忆 === evictApplied);
      assert.equal(retainedClaim?.依据, '原文按留存规则移除');
      assert.ok(!retainedClaim.原话引用);
      assert.deepEqual(readSource(pendingId), {state: 'evicted', retained: false});
      peer.send(JSON.stringify({post_type: 'notice', notice_type: 'friend_recall', self_id: account, user_id: owner, message_id: Number(appliedId)}));
      await wait(() => readSource(appliedId).state === 'withdrawn', 'explicit recall still works after physical eviction');
      const late = '很早以前的青鹤乐谱匣还记着吗？';
      privateLookups.set(late, {query: '青鹤乐谱匣', subject: 'owner', period: 'history'});
      await sendQQ(late);
      assert.deepEqual(reads.get(late), []);
      const withdrawn = await post('/plugins/qx-life/local-quote', {action: 'revokeQuote', id: mixedWebLine, session: mixedSession});
      assert.ok(withdrawn.receipt);
      assert.deepEqual(await original(revokedQuote), []);
      ownerReadProof = {restarted: true, queries: reads.size, inFlightRevocation: true, retractedHistoryHidden: true,
        ownerLifeReads: lifeReads.size, sharingToggleAndSameReceiverSwitch: true, appointmentAuthority: true, otherPeerAndAccountIsolated: true,
        foreignAndRevokedQuoteIdsHidden: true,
        thirdPartyAndDreamLabelled: true, groupDraftUnshared: true, disabledSharingNoOffer: true,
        pendingHint: {requestItselfExcluded: true, earlierSameTopicPreserved: true, qqRequestItselfExcluded: true},
        retention: {realRowsAdded: 100, firstEvictionPreservesPending: true, prunedPendingNoRetry: true,
          verifiedFactStillReadable: true, removedOriginalLabelled: true, explicitWithdrawalStillApplies: true,
          mixedSources: {retainsBothEvidence: true, primaryAfterEviction: 'web', callableOriginals: 1, rawQuoteRead: true, withdrawnEvidenceRemoved: true}}};
    }
    const modelCount = posted.length;
    const tide = await sendQQ('摸摸尾巴');
    assert.equal(posted.length, modelCount+1, 'neutral authorized QQ turn must not add a semantic call');
    assert.ok(tide.messages.some(m => m.role === 'system' && String(m.content).includes('此刻的潮汐')));
    const beforeNote = {requests: posted.length, frames: talk.length};
    const noteWire = await sendQQ(qxTool, {status: 'noted'});
    assert.equal(posted.length, beforeNote.requests+1);
    assert.equal(talk.length, beforeNote.frames);
    assert.ok(noteWire.tools.some(t => t.function.name === 'qx_thought'));
    const panel = await plugin('thoughts', {action: 'read', channel: 'qq'});
    assert.ok(panel.items.some(x => x.author === 'qx' && x.text === noise.thought));
    await shutQQ();
    await openQQ({ calls: null });
    const beforeAction = posted.length, beforeTalk = talk.length;
    await sendQQ(actionOnly);
    assert.equal(posted.length, beforeAction + 2);
    assert.ok(posted[beforeAction].tools?.length > 0);
    assert.equal(posted.at(-1).tools?.length ?? 0, 0);
    assert.equal(talk.length, beforeTalk + 1);
    assert.equal(talk.at(-1).params.message.at(-1).data.text, actionReply);

    const beforeRead = posted.length;
    await sendQQ(actionAfterRead);
    const readRequests = posted.slice(beforeRead);
    assert.equal(readRequests.length, 3);
    assert.equal(currentReceipt(readRequests[1]).role, 'tool');
    assert.deepEqual(currentReceipt(readRequests[2]), currentReceipt(readRequests[1]),
      'the text-only continuation must reuse the tool result rather than run the tool again');
    assert.equal(talk.length, beforeTalk + 2);
    assert.equal(talk.at(-1).params.message.at(-1).data.text, actionReply);

    const beforeHidden = posted.length;
    await sendQQ(hiddenAsk, { status: 'no_visible_reply' });
    assert.equal(posted.length, beforeHidden + 2);
    assert.equal(talk.length, beforeTalk + 2, 'never send hidden provider content');

    await sendQQ(rejectedAsk, { status: 'send_rejected' });
    assert.equal(talk.length, beforeTalk + 3, 'one OneBot submission even when explicitly rejected');

    await plugin('thoughts', {action: 'contact', channel: 'qq', scope: panel.scope, rev: panel.contact.rev,
      settings: {...panel.contact.settings, enabled: true, warmupMinutes: 0, cooldownMinutes: 0, quietFrom: 0, quietTo: 0}});
    qqProof = {cancelledFromRealQQ: true, withdrawnInObserve: true, neutralModelCalls: 1, tideInToneOnly: true, qxThoughtOnly: true,
      sameTurnReasoning: true, missingReasoningAbsent: true, unretainedNotStaged: true, noteModelCalls: 1, noteOutbound: 0};
  } else {
    const panel = await plugin('thoughts', {action: 'read', channel: 'qq'});
    await plugin('thoughts', {action: 'change', channel: 'qq', scope: panel.scope, change: {action: 'add', text: noise.thought, visibility: 'next'}});
    await shutQQ();
  }
  const beforeDiary = (await world({action: 'read'})).world.policy;
  await world({action: 'policy', rev: beforeDiary.rev, quietStart: '00:00', quietEnd: '00:00', paused: false});
  await configure(true);
  const title = '合成已确认生活活动';
  const appointment = (await world({action: 'plan', title, dueAt: Date.now()-750})).world.activities.find(x => x.title === title && x.state === 'due');
  assert.ok(appointment);
  const completed = (await world({action: 'complete', id: appointment.id, rev: appointment.rev})).world.events.find(x => x.activityId === appointment.id && x.type === 'owner-completed');
  assert.ok(completed);
  if (candidate) {
    const active = await wait(async() => {
      const panel = await plugin('thoughts', {action: 'read', channel: 'qq'});
      return panel.items.some(r => r.text === noise.thought && r.status === 'sent');
    }, 'true World wake delivered only as assistant');
    assert.ok(active);
    const history = await sendQQ('我平时喜欢生姜苏打吗？');
    assert.ok(history.messages.some(m => m.role === 'assistant' && m.content.includes('我猜千夏喜欢生姜苏打')));
    assert.ok(history.messages.filter(m => m.role === 'user').every(m => !m.content.includes('千夏喜欢生姜苏打')));
    assert.doesNotMatch(JSON.stringify(memorySystem(history)), /生姜苏打/);
    qqProof.proactiveAssistantOnly = true;
    await shutQQ();
  }
  const planner = body => plugin('planner', body);
  const {settings} = await planner({action: 'read'});
  const savedPlan = await planner({action: 'configure', rev: settings.rev, model: 'fixture', enabled: true, automatic: false, confirmLocal: true});
  const number = posted.length;
  assert.equal((await planner({action: 'run', kind: 'plan'})).result.status, 'proposed');
  const planFrame = posted.at(-1);
  assert.equal(posted.length, number+1);
  const planningEvidence = JSON.parse(planFrame.messages[1].content).receipts;
  assert.ok(planningEvidence.some(r => r.kind === 'owner-completed' && Date.parse(r.time) === completed.at && /^r\d+$/u.test(r.id)));
  assert.ok(!JSON.stringify(planFrame.messages).includes(title) && !JSON.stringify(planFrame.messages).includes(completed.id));
  assert.deepEqual(planFrame.messages.map(m => m.role), mode === '--baseline' ? ['system', 'user'] : ['system', 'system']);
  await planner({action: 'configure', rev: savedPlan.settings.rev, enabled: false, automatic: false});
  const diaryStart = posted.length;
  const diary = (await pr({action: 'diaryNow'})).result;
  const diaryWire = posted.slice(diaryStart).find(x => x.messages[0].content.includes('用我的第一人称写一则'));
  assert.equal(diary.status, 'saved');
  assert.ok(diaryWire);
  const roles = diaryWire.messages.map(x => x.role);
  const diaryActualBody = JSON.stringify(diaryWire.messages);
  assert.ok(diaryActualBody.includes('owner-completed'));
  assert.ok(!diaryActualBody.includes(noise.thought) && !diaryActualBody.includes(noise.assistant));
  const fromWorld = await pr({action: 'search', query: '生姜苏打'});
  const fromAssistant = await pr({action: 'search', query: '银色风铃'});
  assert.ok(!fromWorld.results.some(r => r.status === 'current' && r.text.includes('生姜苏打')));
  assert.ok(!fromAssistant.results.some(r => r.status === 'current' && r.text.includes('银色风铃')));
  const result = {ok: true, baseline: mode === '--baseline', scenario: 'qx-semantic-qq-world', pinnedHost, platform: process.platform,
    syntheticOnly: true, actualVendorCalls: 0, realQQ: false, network: {providerLoopback: conf.providers.every(p => p.base_url ===
      'http://127.0.0.1:'+loop.address().port+'/v1')}, loopbackProviderCalls: posted.length, oneBotFrames: talk.length,
    positiveGroundedQuote: JSON.stringify(memorySystem(physicalWire)).includes(physical), qqProof, ownerReadProof,
    strictHistory: candidate ? {quotedCompletedTurns: true, currentPairIntact: true, providerPosts: 3} : null, decisionFrames: frames.size,
    qqPromptShape,
    plannerRoles: planFrame.messages.map(m => m.role), typed,
    diary: {roles, verifiedEventId: completed.id, modelFrameHasEventId: diaryActualBody.includes(completed.id), promotedNoise: false}, cases: wall};
  if (mode === '--baseline') {
    assert.equal(result.positiveGroundedQuote, true);
    assert.ok(wall.find(w => w.case === 'cancel').exactInQQ || wall.find(w => w.case === 'cancel').detailedInQQ);
    assert.ok(wall.find(w => w.case === 'friend').exactInQQ);
    assert.ok(roles.includes('user'));
  } else {
    assert.ok(!roles.includes('user') && diaryActualBody.includes(completed.id));
    if (candidate) {
      assert.equal(result.positiveGroundedQuote, true);
      assert.ok(wall.filter(w => ['cancel', 'preference', 'denial', 'sarcasm'].includes(w.case)).every(w => !w.active.length));
      assert.ok(wall.every(w => !w.exactInQQ && !w.detailedInQQ), 'current owner recall must not include rejected, obsolete, unconfirmed or other-subject text');
      assert.deepEqual(qqProof, {cancelledFromRealQQ: true, withdrawnInObserve: true, neutralModelCalls: 1, tideInToneOnly: true, qxThoughtOnly: true,
        sameTurnReasoning: true, missingReasoningAbsent: true, unretainedNotStaged: true, noteModelCalls: 1, noteOutbound: 0, proactiveAssistantOnly: true});
      assert.equal(posted.filter(m => m.model === 'fixture' && JSON.stringify(m).includes(thinking.replace(/\n/g, '\\n'))).length, 1,
        'only the matching continuation can see the synthetic reasoning');
      assert.doesNotMatch(JSON.stringify(talk), /SYNTHETIC_REASONING_ON_THIS_TURN|让我对照一下刚才的约定/u);
    }
  }
  assert.deepEqual(failures, []);
  console.log(JSON.stringify(result));
  }
} finally {
  try {await close();} catch {process.exitCode = 1;}
  for (const socket of gateway.clients)socket.terminate();
  gateway.close(); loop.closeAllConnections(); loop.close();
  const verified = await realpath(stage);
  assert.equal(dirname(verified), osTemp);
  assert.match(basename(verified), /^qx-semantic-qq-/);
  await rm(verified, {recursive: true, force: true, maxRetries: 4, retryDelay: 150});
}
