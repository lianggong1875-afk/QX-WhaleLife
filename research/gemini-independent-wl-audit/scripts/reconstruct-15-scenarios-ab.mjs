/**
 * 15-Scenario Wire Request Reconstruction: Object A (6bd4486 / host 0338acc) vs Object B (34a3f38 / host 52561566).
 * - Strictly offline & synthetic; ZERO external/paid API calls.
 * - Captures ACTUAL serialized HTTP JSON payloads sent by each version's real core/llm.ts + qx-prompts.mjs + semantic-memory.mjs.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT_A = 'D:\\0QX-WhaleLife-Trial\\gemini-independent-wl-audit\\QX-WhaleLife';
const HOST_A = 'D:\\0QX-WhaleLife-Trial\\whalelife-pinned';
const ROOT_B = process.env.QX_AUDIT_OBJ_B_ROOT ?? path.resolve(process.cwd(), '..', 'audit-object-b', 'product-34a3f38', 'QX-WhaleLife');
const HOST_B = process.env.QX_AUDIT_OBJ_B_HOST ?? path.resolve(process.cwd(), '..', 'audit-object-b', 'host-5256156');
const OUT_PATH = 'D:\\0QX-WhaleLife-Trial\\gemini-independent-wl-audit\\research\\gemini-independent-wl-audit\\results\\mainline-15-scenarios-ab.json';

const SYNTH_PERSONA = '我是千星（合成测试人格）。住在海边小屋，喜欢写信、看潮汐、和主人日常聊天。说话真诚自然，不端着。';
const SYNTH_TOOLS_DESK = [
  { type: 'function', function: { name: 'qx_read_local_memory', description: '读取本机已确认记忆、信件与笔记', parameters: { type: 'object', properties: { query: { type: 'string' }, kind: { type: 'string' } } } } },
  { type: 'function', function: { name: 'qx_organize_memory', description: '整理当轮受信事实或偏好', parameters: { type: 'object', properties: { operations: { type: 'array', items: { type: 'object' } } }, required: ['operations'] } } },
  { type: 'function', function: { name: 'qx_life_plan', description: '记录或调整今日生活安排与约定', parameters: { type: 'object', properties: { action: { type: 'string' }, title: { type: 'string' }, when: { type: 'string' } } } } },
  { type: 'function', function: { name: 'qx_thought', description: '记下一条简短内心念头', parameters: { type: 'object', properties: { text: { type: 'string' } } } } },
  { type: 'function', function: { name: 'qx_review_candidates', description: '查看待确认候选记忆', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'qx_web_lookup', description: '公开网页检索与抓取', parameters: { type: 'object', properties: { query: { type: 'string' } } } } },
  { type: 'function', function: { name: 'qx_skill', description: '调用已保存本机技能', parameters: { type: 'object', properties: { name: { type: 'string' } } } } },
];
const SYNTH_TOOLS_QQ = SYNTH_TOOLS_DESK.slice(0, 5);

const estTokens = (str) => Math.ceil(Buffer.byteLength(String(str), 'utf8') / 3.2);

function makeHistoryPairs(n) {
  const arr = [];
  for (let i = 1; i <= n; i++) {
    arr.push({ role: 'user', content: `第${i}轮合成消息：今天海边风有点大，晚饭想煮番茄面。` });
    arr.push({ role: 'assistant', content: `第${i}轮合成回复：那多放点番茄，风大记得把阳台窗关小一点。` });
  }
  return arr;
}

function commonPrefixLen(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

async function loadVariant(label, prodRoot, hostRoot, baseUrl) {
  const { LLM, thinkingHistoryProtocol } = await import(pathToFileURL(`${hostRoot}\\core\\llm.ts`).href);
  const { openPromptStudio } = await import(pathToFileURL(`${prodRoot}\\native-runtime\\qx-prompts.mjs`).href);
  const { meaningFrame } = await import(pathToFileURL(`${prodRoot}\\continuity\\semantic-memory.mjs`).href);
  const qqTurnSrc = fs.readFileSync(`${prodRoot}\\native-life\\qq-turn.mjs`, 'utf8');
  const hasQQStyleRule = qqTurnSrc.includes('在 QQ 上聊天，日常回一两句就好');
  const isThinkingRegex = /\/([^/\n]+)\/i\.test\(provider\?\.model/.exec(qqTurnSrc)?.[1] ?? 'unknown';

  const db = new DatabaseSync(':memory:');
  const studio = openPromptStudio({ db, read: () => ({}) }, { estimateTokens: estTokens });
  const noopLog = { info() {}, warn() {}, error() {}, debug() {} };
  const llm = new LLM(noopLog);

  const makeProvider = (model = 'deepseek-v4.1-flash', window = 1_000_000, effort = 'low') => ({
    id: 'wb-local',
    model,
    base_url: baseUrl,
    api_key: 'synthetic-local-only',
    protocol: 'openai-compatible',
    context_window: window,
    parameters: effort ? { reasoning_effort: effort } : {},
  });

  // Wire sender that routes QQ through exact host runtime.ts + qx-prompts.mjs path, and Desktop through LLM.chat
  async function sendWire({ channel, provider, messages, tools = [], completedDialogue, max_tokens }) {
    let opts = {
      provider,
      messages,
      tools,
      ...(completedDialogue ? { completedDialogue } : {}),
      ...(max_tokens !== undefined ? { max_tokens } : {}),
      ...(channel.startsWith('qq') ? { qxPromptChannel: channel } : {}),
    };
    if (channel.startsWith('qq')) {
      if (label === 'A') {
        opts = studio.direct(llm.projectCompletedDialogue(opts));
      } else {
        opts = studio.direct(opts, llm.projectCompletedDialogue.bind(llm));
      }
    } else if (completedDialogue) {
      opts = llm.projectCompletedDialogue(opts);
    }
    capturedBody = null;
    await llm.chat({ ...opts, stream: false });
    return {
      rawBody: capturedBody,
      protocol: thinkingHistoryProtocol(provider),
      qqStyleInjected: channel === 'qq-owner' && hasQQStyleRule,
    };
  }

  return { label, llm, studio, meaningFrame, hasQQStyleRule, isThinkingRegex, makeProvider, sendWire, close: () => db.close() };
}

let capturedBody = null;
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    capturedBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    const chunk1 = JSON.stringify({
      id: 'chatcmpl-synth',
      model: capturedBody.model,
      choices: [{ index: 0, delta: { role: 'assistant', content: '合成回环回复' }, finish_reason: null }],
    });
    const chunk2 = JSON.stringify({
      id: 'chatcmpl-synth',
      model: capturedBody.model,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
    });
    res.end(`data: ${chunk1}\n\ndata: ${chunk2}\n\ndata: [DONE]\n\n`);
  });
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;

const varA = await loadVariant('A', ROOT_A, HOST_A, baseUrl);
const varB = await loadVariant('B', ROOT_B, HOST_B, baseUrl);

function buildQQMsg(variant, { userText, historyPairs = [], recalled = null, tide = true, modelNotice = null, semanticTargets = [], toolContinuation = null }) {
  const msgs = [{ role: 'system', content: SYNTH_PERSONA }];
  if (variant.hasQQStyleRule) {
    msgs.push({ role: 'system', content: '在 QQ 上聊天，日常回一两句就好，想换个话头就换行。对方想听细节时再展开。' });
  }
  if (recalled) msgs.push({ role: 'system', content: `相关往事（仅作参考）：\n${recalled}` });
  const histStart = msgs.length;
  for (const h of historyPairs) msgs.push(h);
  const histEnd = msgs.length;
  if (modelNotice) msgs.push({ role: 'system', content: modelNotice });
  if (tide) msgs.push({ role: 'system', content: '【潮汐状态】当前想念度 39/100 · 有点想。动作描写关闭。' });
  msgs.push({ role: 'system', content: '收到这条消息的北京时间：2026-12-21 19:45（周一）' });
  const recentOwner = historyPairs.filter((x) => x.role === 'user').slice(-2).map((x) => x.content);
  msgs.push(variant.meaningFrame({ channel: 'qq', actor: 'owner', at: Date.parse('2026-12-21T11:45:00Z'), text: userText }, semanticTargets, recentOwner));
  msgs.push({ role: 'user', content: userText });
  if (toolContinuation) {
    msgs.push(...toolContinuation);
  }
  return { messages: msgs, completedDialogue: histEnd > histStart ? [histStart, histEnd] : undefined };
}

function buildDesktopMsg(variant, { userText, historyPairs = [], recalled = null, diary = null, semanticTargets = [], toolContinuation = null }) {
  const sysParts = [
    SYNTH_PERSONA,
    '【宿主运行时规则】保持第一人称，工具调用须遵守权限。',
    diary ? `【长期日记】${diary}` : null,
  ].filter(Boolean);
  const msgs = [{ role: 'system', content: sysParts.join('\n\n') }];
  const histStart = msgs.length;
  for (const h of historyPairs) msgs.push(h);
  const histEnd = msgs.length;
  const bg = [
    '当前北京时间：2026-12-21 19:45',
    recalled ? `相关往事：\n${recalled}` : null,
  ].filter(Boolean).join('\n');
  msgs.push({ role: 'system', content: `【本轮背景】\n${bg}` });
  const recentOwner = historyPairs.filter((x) => x.role === 'user').slice(-2).map((x) => x.content);
  msgs.push(variant.meaningFrame({ channel: 'web', actor: 'owner', at: Date.parse('2026-12-21T11:45:00Z'), text: userText }, semanticTargets, recentOwner));
  msgs.push({ role: 'user', content: userText });
  if (toolContinuation) msgs.push(...toolContinuation);
  return { messages: msgs, completedDialogue: histEnd > histStart ? [histStart, histEnd] : undefined };
}

function analyzeWire(body, userText, prevWireJson, contextWindow) {
  const msgs = body.messages ?? [];
  const roles = msgs.map((m) => m.role);
  const sysMsgs = msgs.filter((m) => m.role === 'system');
  const userMsgs = msgs.filter((m) => m.role === 'user');
  const asstMsgs = msgs.filter((m) => m.role === 'assistant');
  const toolMsgs = msgs.filter((m) => m.role === 'tool');
  const serialized = JSON.stringify(body);
  const serializedMsgs = JSON.stringify(msgs);
  const toolsJson = JSON.stringify(body.tools ?? []);

  let quotedCollapsed = false;
  let dupUserCount = 0;
  let memoryChars = 0;
  let semanticChars = 0;
  let timePresent = false;
  let pluginExtrasChars = 0;
  let personaChars = 0;
  const dynamicTags = [];

  for (const m of msgs) {
    const c = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
    if (userText && c.includes(userText)) dupUserCount++;
    if (m.role === 'user' && (c.includes('历史对话') || c.includes('以下是之前的对话') || c.includes('"role":"assistant"') || c.includes('已完成对话'))) {
      quotedCollapsed = true;
    }
    if (m.role === 'system') {
      if (c.includes(SYNTH_PERSONA)) personaChars += SYNTH_PERSONA.length;
      if (c.includes('相关往事')) { memoryChars += c.length; dynamicTags.push('recalled_memory'); }
      if (c.includes('【当轮记忆整理】')) { semanticChars += c.length; dynamicTags.push('meaning_frame'); }
      if (c.includes('北京时间')) { timePresent = true; dynamicTags.push('time_clock'); }
      if (c.includes('【潮汐状态】')) { pluginExtrasChars += c.length; dynamicTags.push('qq_tide'); }
      if (c.includes('在 QQ 上聊天，日常回一两句就好')) { pluginExtrasChars += c.length; dynamicTags.push('qq_style_rule'); }
      if (c.includes('模型切换') || c.includes('本次对话运行事实')) { pluginExtrasChars += c.length; dynamicTags.push('model_notice'); }
      if (c.includes('【长期日记】')) { memoryChars += c.length; dynamicTags.push('compaction_diary'); }
    }
  }

  const tokens = estTokens(serialized);
  const prefixPct = prevWireJson
    ? Number(((commonPrefixLen(prevWireJson, serializedMsgs) / Math.max(1, prevWireJson.length)) * 100).toFixed(1))
    : null;
  const deltaBytes = prevWireJson ? Buffer.byteLength(serializedMsgs, 'utf8') - Buffer.byteLength(prevWireJson, 'utf8') : null;

  return {
    model: body.model,
    maxTokensSent: body.max_tokens ?? null,
    reasoningEffortSent: body.reasoning_effort ?? null,
    systemCount: sysMsgs.length,
    roleLayout: roles,
    effectivePersonaChars: personaChars,
    quotedHistoryCollapsed: quotedCollapsed,
    assistantHistoryMsgs: asstMsgs.filter((m) => !m.tool_calls).length,
    toolCallAssistantMsgs: asstMsgs.filter((m) => m.tool_calls).length,
    toolResultMsgs: toolMsgs.length,
    userMsgsCount: userMsgs.length,
    toolDefsCount: (body.tools ?? []).length,
    toolDefsChars: toolsJson.length,
    dynamicInjections: [...new Set(dynamicTags)],
    memoryChars,
    semanticProtocolChars: semanticChars,
    timeInfoPresent: timePresent,
    pluginExtrasChars,
    duplicateUserTextCount: dupUserCount,
    totalWireBytes: Buffer.byteLength(serialized, 'utf8'),
    estimatedTokens: tokens,
    prefixStabilityPct: prefixPct,
    contextWindow,
    contextWindowSharePct: Number(((tokens / contextWindow) * 100).toFixed(3)),
    perTurnDynamicDeltaBytes: deltaBytes,
    _msgsJson: serializedMsgs,
  };
}

const sampleTargets = [
  { kind: 'preference', status: 'current', text: '主人希望聊天口吻自然克制，不要像写报告', observedAt: Date.parse('2026-12-21T11:30:00Z'), claim: { subject: 'owner', world: 'real' } },
];

const scenarios = [
  { id: 'S01', name: '桌面普通闲聊', channel: 'desktop', build: (v) => ({ ...buildDesktopMsg(v, { userText: '晚上好呀，刚下班好累。', historyPairs: makeHistoryPairs(2) }), tools: SYNTH_TOOLS_DESK, provider: v.makeProvider() }) },
  { id: 'S02', name: 'QQ主人普通私聊(首轮)', channel: 'qq-owner', build: (v) => ({ ...buildQQMsg(v, { userText: '在吗，刚到家。' }), tools: SYNTH_TOOLS_QQ, provider: v.makeProvider() }) },
  { id: 'S03', name: 'QQ连续多轮对话(6轮)', channel: 'qq-owner', build: (v) => ({ ...buildQQMsg(v, { userText: '那晚饭煮面吧，多放点醋。', historyPairs: makeHistoryPairs(6) }), tools: SYNTH_TOOLS_QQ, provider: v.makeProvider() }) },
  { id: 'S04', name: '有相关历史记忆的对话(QQ)', channel: 'qq-owner', build: (v) => ({ ...buildQQMsg(v, { userText: '你还记得我喜欢喝什么茶吗？', historyPairs: makeHistoryPairs(2), recalled: '- [preference] 主人喜欢炒青绿茶，不爱喝甜花茶' }), tools: SYNTH_TOOLS_QQ, provider: v.makeProvider() }) },
  { id: 'S05', name: '没有相关记忆的对话(QQ)', channel: 'qq-owner', build: (v) => ({ ...buildQQMsg(v, { userText: '外面突然打雷了。', historyPairs: makeHistoryPairs(2), recalled: null }), tools: SYNTH_TOOLS_QQ, provider: v.makeProvider() }) },
  { id: 'S06', name: '需要工具调用的对话(桌面)', channel: 'desktop', build: (v) => ({ ...buildDesktopMsg(v, { userText: '帮我查一下第二封信里写了什么。', historyPairs: makeHistoryPairs(2) }), tools: SYNTH_TOOLS_DESK, provider: v.makeProvider() }) },
  { id: 'S07', name: '工具调用后继续生成(QQ)', channel: 'qq-owner', build: (v) => ({
      ...buildQQMsg(v, {
        userText: '帮我翻翻那封旧信。',
        historyPairs: makeHistoryPairs(2),
        toolContinuation: [
          { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'qx_read_local_memory', arguments: '{"kind":"letter","ordinal":2}' } }] },
          { role: 'tool', tool_call_id: 'call_1', content: '{"ok":true,"信件原文":"合成第二封信：海边风铃今天响了一下午。"}' },
        ],
      }),
      tools: [],
      provider: v.makeProvider(),
    }) },
  { id: 'S08', name: '用户纠正千星的对话(QQ含可改对象)', channel: 'qq-owner', build: (v) => ({ ...buildQQMsg(v, { userText: '你刚才又在写三段式小作文了，别这么端着。', historyPairs: makeHistoryPairs(4), semanticTargets: sampleTargets }), tools: SYNTH_TOOLS_QQ, provider: v.makeProvider() }) },
  { id: 'S09', name: '用户表达不满的对话(QQ盘中修订后)', channel: 'qq-owner', build: (v) => ({
      // Simulate 2 earlier assistant answers blanked by recallRefsValid while user lines remain!
      ...buildQQMsg(v, {
        userText: '我说了好几遍了，你为什么还是同样的话术？',
        historyPairs: [
          { role: 'user', content: '你说话太像客服了。' },
          { role: 'user', content: '真的，听着好累。' },
          { role: 'user', content: '你刚才是不是根本没记住我说的？' },
          { role: 'assistant', content: '抱歉，我刚才是太端着了。' },
        ],
        semanticTargets: sampleTargets,
      }),
      tools: SYNTH_TOOLS_QQ,
      provider: v.makeProvider(),
    }) },
  { id: 'S10', name: '模型切换后的对话(前缀别名wb/deepseek)', channel: 'qq-owner', build: (v) => {
      const p = v.makeProvider('wb/deepseek-v4.1-flash', 1_000_000, null);
      // Reproduce qq-turn.mjs qqMaxTokens calculation from source!
      const isThinking = v.label === 'A'
        ? /^deepseek|glm-5/i.test(p.model)
        : /deepseek|glm-5|gemini-2\.5|gemini-3/i.test(p.model);
      const maxTok = isThinking ? undefined : 480;
      return {
        ...buildQQMsg(v, { userText: '换了新模型感觉怎么样？', historyPairs: makeHistoryPairs(2), modelNotice: '【本次对话运行事实】对话模型已切换至 wb/deepseek-v4.1-flash。' }),
        tools: SYNTH_TOOLS_QQ,
        provider: p,
        max_tokens: maxTok,
      };
    } },
  { id: 'S11', name: '上下文压缩/窄窗8192裁剪后的对话(QQ)', channel: 'qq-owner', build: (v) => ({
      // 10 pairs on 8192 window to trigger PR #39 fitQQHistory vs Old A wipe!
      ...buildQQMsg(v, {
        userText: '我们刚才说到哪儿了？',
        historyPairs: Array.from({ length: 10 }, (_, i) => [
          { role: 'user', content: `长历史第${i + 1}轮：` + '窗外海风很轻，我们慢慢聊今天发生的琐事。'.repeat(18) },
          { role: 'assistant', content: `长回复第${i + 1}轮：` + '嗯，我听着呢，今天这件事确实挺让人挂心的。'.repeat(18) },
        ]).flat(),
      }),
      tools: SYNTH_TOOLS_QQ,
      provider: v.makeProvider('deepseek-v4.1-flash', 8192, 'low'),
      max_tokens: 480,
    }) },
  { id: 'S12', name: '重启后继续上一段对话(桌面带日记)', channel: 'desktop', build: (v) => ({
      ...buildDesktopMsg(v, { userText: '早安，昨天说的那件事今天继续。', historyPairs: makeHistoryPairs(1), diary: '昨晚主人提到番茄面和海边风大，约定今天早点处理书桌。' }),
      tools: SYNTH_TOOLS_DESK,
      provider: v.makeProvider(),
    }) },
  { id: 'S13', name: '用户主动要求翻阅旧信件(QQ)', channel: 'qq-owner', build: (v) => ({
      ...buildQQMsg(v, { userText: '把第二封信第一页翻出来看看吧。', historyPairs: makeHistoryPairs(1), recalled: '- [letter#2] 第二封信原文摘录：窗台薄荷发芽了。' }),
      tools: SYNTH_TOOLS_QQ,
      provider: v.makeProvider(),
    }) },
  { id: 'S14', name: '普通短回复与连续短消息(QQ)', channel: 'qq-owner', build: (v) => ({
      ...buildQQMsg(v, {
        userText: '困了',
        historyPairs: [
          { role: 'user', content: '回来了' },
          { role: 'assistant', content: '欢迎回来' },
          { role: 'user', content: '洗完澡了' },
          { role: 'assistant', content: '擦干头发呀' },
        ],
      }),
      tools: SYNTH_TOOLS_QQ,
      provider: v.makeProvider(),
    }) },
  { id: 'S15', name: '长时间自然交流后的请求(25轮QQ)', channel: 'qq-owner', build: (v) => ({
      ...buildQQMsg(v, { userText: '今天聊了好久，晚安。', historyPairs: makeHistoryPairs(25) }),
      tools: SYNTH_TOOLS_QQ,
      provider: v.makeProvider(),
    }) },
];

const results = [];
let prevA = null;
let prevB = null;

for (const sc of scenarios) {
  const cfgA = sc.build(varA);
  const wireA = await varA.sendWire({ channel: sc.channel, ...cfgA });
  const mA = analyzeWire(wireA.rawBody, cfgA.messages.at(-1)?.role === 'user' ? cfgA.messages.at(-1).content : '', prevA, cfgA.provider.context_window);
  prevA = mA._msgsJson;
  delete mA._msgsJson;

  const cfgB = sc.build(varB);
  const wireB = await varB.sendWire({ channel: sc.channel, ...cfgB });
  const mB = analyzeWire(wireB.rawBody, cfgB.messages.at(-1)?.role === 'user' ? cfgB.messages.at(-1).content : '', prevB, cfgB.provider.context_window);
  prevB = mB._msgsJson;
  delete mB._msgsJson;

  // Also test prefix stability on consecutive turns (S03 vs S03+1 turn) specifically for S15
  results.push({
    id: sc.id,
    name: sc.name,
    channel: sc.channel,
    protocolA: wireA.protocol,
    protocolB: wireB.protocol,
    objectA: mA,
    objectB: mB,
    deltaBMinusA: {
      systemCount: mB.systemCount - mA.systemCount,
      estimatedTokens: mB.estimatedTokens - mA.estimatedTokens,
      totalWireBytes: mB.totalWireBytes - mA.totalWireBytes,
      duplicateUserTextCount: mB.duplicateUserTextCount - mA.duplicateUserTextCount,
      maxTokensChanged: mA.maxTokensSent !== mB.maxTokensSent ? `${mA.maxTokensSent} -> ${mB.maxTokensSent}` : 'same',
      quotedStillActiveInB: mB.quotedHistoryCollapsed,
    },
  });
}

// Consecutive turn KV prefix stability micro-probe (Turn 5 -> Turn 6 on QQ & Desktop, WB vs Official DeepSeek)
async function measureConsecutivePrefix(variant, channel, provider) {
  const mk = channel === 'qq-owner' ? buildQQMsg : buildDesktopMsg;
  const tools = channel === 'qq-owner' ? SYNTH_TOOLS_QQ : SYNTH_TOOLS_DESK;
  const t5 = await variant.sendWire({ channel, provider, tools, ...mk(variant, { userText: '第5轮新消息', historyPairs: makeHistoryPairs(4) }) });
  const t6 = await variant.sendWire({ channel, provider, tools, ...mk(variant, { userText: '第6轮新消息', historyPairs: makeHistoryPairs(5) }) });
  const s5 = JSON.stringify(t5.rawBody.messages);
  const s6 = JSON.stringify(t6.rawBody.messages);
  return {
    protocol: t5.protocol,
    t5Tokens: estTokens(JSON.stringify(t5.rawBody)),
    t6Tokens: estTokens(JSON.stringify(t6.rawBody)),
    commonPrefixChars: commonPrefixLen(s5, s6),
    t5MsgsChars: s5.length,
    prefixReusePct: Number(((commonPrefixLen(s5, s6) / s5.length) * 100).toFixed(1)),
  };
}

const prefixProbes = {
  A_qq_wb: await measureConsecutivePrefix(varA, 'qq-owner', varA.makeProvider()),
  B_qq_wb: await measureConsecutivePrefix(varB, 'qq-owner', varB.makeProvider()),
  A_desk_wb: await measureConsecutivePrefix(varA, 'desktop', varA.makeProvider()),
  B_desk_wb: await measureConsecutivePrefix(varB, 'desktop', varB.makeProvider()),
  B_qq_native_compat: await measureConsecutivePrefix(varB, 'qq-owner', { ...varB.makeProvider(), reasoning_compatibility: { completed_history: 'native' } }),
};

varA.close();
varB.close();
server.close();

const payload = {
  generatedAt: new Date().toISOString(),
  basis: 'reconstructed-synthetic-wire-http',
  note: 'Executed through real Object A (6bd4486 / host 0338acc) and Object B (34a3f38 / host 52561566) modules against local loopback mock HTTP server. ZERO paid API calls.',
  objectA: { productSHA: '6bd4486d3040d9ef493d51e8cd7da5941a512716', hostSHA: '0338acc85de652f22a1083d64990bcd666d2e429', qqStyleRulePresent: varA.hasQQStyleRule, isThinkingRegex: varA.isThinkingRegex },
  objectB: { productSHA: '34a3f38d1e95f1c08a0e2343ecd0031efe4ee814', hostSHA: '52561566143d7ea4081b5c24bcff958d200803c1', qqStyleRulePresent: varB.hasQQStyleRule, isThinkingRegex: varB.isThinkingRegex },
  consecutiveTurnPrefixProbes: prefixProbes,
  scenarios: results,
};

fs.writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2), 'utf8');

console.log('=== 15 SCENARIOS SUMMARY (A vs B) ===');
for (const r of results) {
  console.log(`${r.id} ${r.name.padEnd(22)} | sys:${r.objectA.systemCount}->${r.objectB.systemCount} | tok:${r.objectA.estimatedTokens}->${r.objectB.estimatedTokens} (${r.deltaBMinusA.estimatedTokens >= 0 ? '+' : ''}${r.deltaBMinusA.estimatedTokens}) | dupUser:${r.objectA.duplicateUserTextCount}->${r.objectB.duplicateUserTextCount} | quotedB:${r.objectB.quotedHistoryCollapsed} | maxTok:${r.deltaBMinusA.maxTokensChanged}`);
}
console.log('=== CONSECUTIVE TURN PREFIX REUSE ===');
console.log(prefixProbes);
