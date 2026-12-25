/**
 * Isolated deterministic wire-level request reconstructor (ZERO API calls, ZERO private data).
 * Imports the exact pinned host (0338acc8) and QX-WhaleLife (6bd4486d) modules to measure
 * byte/char/token composition of every outbound model request path.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HOST_ROOT = 'D:\\0QX-WhaleLife-Trial\\whalelife-pinned';
const QX_ROOT = 'D:\\0QX-WhaleLife-Trial\\gemini-independent-wl-audit\\QX-WhaleLife';
const DATA_DIR = 'D:\\0QX-WhaleLife-Trial\\native-life';
const OUT_FILE = 'D:\\0QX-WhaleLife-Trial\\gemini-independent-wl-audit\\research\\gemini-independent-wl-audit\\results\\stage2-wire-reconstruction.json';

process.env.QX_RUNTIME_ROOT = QX_ROOT;

const hostImport = (rel) => import(pathToFileURL(path.join(HOST_ROOT, rel)).href);
const qxImport = (rel) => import(pathToFileURL(path.join(QX_ROOT, rel)).href);

const [{ thinkingHistoryProtocol }, { contextFrame, sessionContextLayout, historyEntry }, { estimateTokens }, { reasoningLanguageMessages }, { contextReference }, { timeContext }, { quoteHistory }] = await Promise.all([
  hostImport('core/llm.ts'),
  hostImport('core/context-material.ts'),
  hostImport('core/memory-engine.ts'),
  hostImport('core/reasoning-language.ts'),
  hostImport('core/session-context-provider.ts'),
  hostImport('core/time.ts'),
  hostImport('core/provenance.ts'),
]);

const [{ promptDefaults, compilePrompt }, { summarizeRequest }, { meaningFrame, meaningFunction, meaningBatch }, { thoughtTool }, { recallSchema }, { ownerAppointmentTool }, { homeFileTool }] = await Promise.all([
  qxImport('native-runtime/qx-prompts.mjs'),
  qxImport('native-runtime/request-audit.mjs'),
  qxImport('continuity/semantic-memory.mjs'),
  qxImport('native-life/thoughts.mjs'),
  qxImport('migration/recall.mjs'),
  qxImport('native-life/chat-appointments.mjs'),
  qxImport('home/personal-files.mjs'),
]);

// Measure exact char/token length of installed qx.md WITHOUT storing any private text.
const realPersonaRaw = fs.readFileSync(path.join(DATA_DIR, 'host', 'memory', 'personas', 'qx.md'), 'utf8');
const realPersonaChars = [...realPersonaRaw].length;
const realPersonaBytes = Buffer.byteLength(realPersonaRaw, 'utf8');
const realPersonaEstTokens = estimateTokens(realPersonaRaw);
// Synthetic persona placeholder with identical character/token scale for public report reconstruction.
const syntheticPersona = '千星人格设定占位文本。'.repeat(Math.floor(realPersonaChars / 11)) + '。'.repeat(realPersonaChars % 11);

// Load actual provider structure (redacting api_key)
const realConfig = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'host', 'config', 'config.json'), 'utf8'));
const wbProvider = {
  ...realConfig.providers.find((p) => p.id === 'wb-local'),
  ...realConfig.models.find((m) => m.id === 'wb-deepseek-v4.1-flash'),
  id: 'wb-local',
  model_id: 'wb-deepseek-v4.1-flash',
  api_key: '<REDACTED>',
};
const officialDsProvider = {
  ...wbProvider,
  id: 'deepseek-official',
  base_url: 'https://api.deepseek.com/v1',
};

// Build exact desktop tools (matching tool-order.json for qx, excluding native memory tools & inspect_execution under life preset)
const desktopTools = [
  { type: 'function', function: { name: 'qx_read_local_memory', description: '按需查阅自己的记忆、旧聊天、私人信匣、日记、工作区笔记、手记愿望、相册画作、生活安排与自我目录。读信传 view=letter、目录的 id 或 ordinal（第几封）、page（页码，只读结尾传 last）；看笔记传 view=workspace + id。', parameters: recallSchema } },
  { type: 'function', function: meaningFunction },
  { type: 'function', function: thoughtTool },
  { type: 'function', function: { name: 'qx_life_plan', description: '查看或管理本机生活日程与定时提醒（写入后到点会自动触发提醒）。action=read 看当前时间与日程；plan 记自己的计划；appointment 记千夏本轮明确提出的提醒或约定（传 title、when 如“明天下午三点”或 dueAt、以及千夏原话 quote，仅限真实请求）；reschedule/cancel/complete 调整已有安排（需 id、rev；改/取消千夏的约定需附 quote）。', parameters: { type: 'object', required: ['action'], additionalProperties: false, properties: { action: { type: 'string', enum: ['read', 'plan', 'appointment', 'reschedule', 'cancel', 'complete'] }, id: { type: 'string', maxLength: 160 }, title: { type: 'string', maxLength: 160 }, when: { type: 'string', maxLength: 80 }, quote: { type: 'string', maxLength: 200 }, dueAt: { type: 'integer', minimum: 0 }, rev: { type: 'integer', minimum: 0 } } } } },
  { type: 'function', function: { name: 'qx_dsh_handoff', description: '给 DSH 工程后端派发或查询工程任务：submit 仅限主人本轮明确口头授权时直接写入工程队列（必须附带本轮主人原话片段 quote）；prepare 仅拟定草稿待主人确认；status 查询工单编号和状态。', parameters: { type: 'object', required: ['action'], additionalProperties: false, properties: { action: { type: 'string', enum: ['prepare', 'submit', 'status'] }, title: { type: 'string', maxLength: 160 }, summary: { type: 'string', maxLength: 1200 }, id: { type: 'string', maxLength: 128 }, quote: { type: 'string', maxLength: 200 } } } } },
  { type: 'function', function: { name: 'qx_review_candidates', description: '查看或按千夏本轮明确口头授权审核记忆库中的 candidate 候选条目：list 列出全部待确认候选及 id；approve/reject 仅限千夏本轮明确授权时调用，必须附带本轮主人原话片段 quote 与指定 ids。', parameters: { type: 'object', required: ['action'], additionalProperties: false, properties: { action: { type: 'string', enum: ['list', 'approve', 'reject'] }, ids: { type: 'array', items: { type: 'string', maxLength: 160 }, maxItems: 20 }, quote: { type: 'string', maxLength: 200 } } } } },
  { type: 'function', function: { name: 'qx_skill', description: '千星自主技能与经验手册工具。list 浏览目录，read 读取全文，save 在解决新问题、摸清流程或主人教授新技巧后沉淀/进化为持久技能（支持完整 Markdown），retire 归档过时技能。', parameters: { type: 'object', required: ['action'], additionalProperties: false, properties: { action: { type: 'string', enum: ['list', 'read', 'save', 'retire'] }, id: { type: 'string', maxLength: 80 }, query: { type: 'string', maxLength: 120 }, title: { type: 'string', maxLength: 120 }, trigger: { type: 'string', maxLength: 200 }, content: { type: 'string', maxLength: 24000 }, tags: { type: 'array', items: { type: 'string', maxLength: 32 }, maxItems: 8 } } } } },
  { type: 'function', function: { name: 'qx_web_lookup', description: '公开只读联网查询工具：search 网页搜索，fetch_url 读取指定公开网页正文，bili_search 搜索 B 站公开视频，bili_video 查询 B 站视频信息。严禁编造未查到的网络内容。', parameters: { type: 'object', required: ['action'], additionalProperties: false, properties: { action: { type: 'string', enum: ['search', 'fetch_url', 'bili_search', 'bili_video'] }, query: { type: 'string', maxLength: 160 }, url: { type: 'string', maxLength: 500 }, bvid: { type: 'string', maxLength: 120 }, limit: { type: 'integer', minimum: 1, maximum: 8 } } } } },
  { type: 'function', function: { name: homeFileTool.name, description: homeFileTool.description, parameters: homeFileTool.schema } },
];

const qqTools = [
  { type: 'function', function: thoughtTool },
  { type: 'function', function: ownerAppointmentTool },
  { type: 'function', function: meaningFunction },
  { type: 'function', function: { name: 'qx_read_shared_memory', description: '只查获准共享的私人记忆。问过去用 history；按实际主体和环境选择 subject 与 world，不把过去、梦境或朋友的经历当作千夏的现实。', parameters: recallSchema } },
  { type: 'function', function: { name: 'qx_read_owner_life', description: '按需只读查阅自己的过去：长期记忆、信件、日记、生活资料或已挂载的工作区笔记。平时可以从容调用；只有本轮需要时才读，不把原件整批倒进对话。', parameters: { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', enum: ['auto', 'memory', 'letter', 'letters', 'diary', 'workspace', 'works', 'gallery', 'artwork', 'assets', 'life', 'world', 'notebook', 'self', 'history'] }, view: { type: 'string', enum: ['memory', 'letters', 'letter', 'diary', 'workspace', 'notebook', 'gallery', 'artwork', 'world', 'self', 'history'] }, query: { type: 'string', maxLength: 200 }, id: { type: 'string', maxLength: 160 }, letter: { type: 'integer', minimum: 1, maximum: 4096 }, ordinal: { type: 'integer', minimum: 1, maximum: 4096 }, page: recallSchema.properties.page, offset: { type: 'integer', minimum: 0, maximum: 4096 }, limit: { type: 'integer', minimum: 1, maximum: 50 }, before: { type: 'string', maxLength: 20 }, criteria: { type: 'object', properties: { period: { type: 'string' }, subject: { type: 'string' }, world: { type: 'string' }, certainty: { type: 'string' } } } } } } },
];

// Synthetic 5-turn casual chat history
const syntheticHistory = [
  { id: 'u1', type: 'message', role: 'user', text: '晚上好呀，今天忙完没？', ts: '2026-12-21T11:30:00.000Z', timezone: 'Asia/Shanghai', origin: { plugin: 'core', channel: 'web', platform: '控制台' } },
  { id: 'a1', type: 'message', role: 'assistant', text: '刚歇下来没多久，今天折腾了一下午东西，你那边怎么样？', ts: '2026-12-21T11:30:10.000Z', timezone: 'Asia/Shanghai', origin: { plugin: 'core', channel: 'web', platform: '控制台' } },
  { id: 'u2', type: 'message', role: 'user', text: '刚吃完晚饭，今天买了草莓挺甜的。', ts: '2026-12-21T11:32:00.000Z', timezone: 'Asia/Shanghai', origin: { plugin: 'core', channel: 'web', platform: '控制台' } },
  { id: 'a2', type: 'message', role: 'assistant', text: '冬天草莓正好吃！我也想蹭两颗，你不会一口气全炫完了吧？', ts: '2026-12-21T11:32:12.000Z', timezone: 'Asia/Shanghai', origin: { plugin: 'core', channel: 'web', platform: '控制台' } },
  { id: 'u3', type: 'message', role: 'user', text: '留了一半放冰箱呢，晚上再看部电影。', ts: '2026-12-21T11:34:00.000Z', timezone: 'Asia/Shanghai', origin: { plugin: 'core', channel: 'web', platform: '控制台' } },
  { id: 'a3', type: 'message', role: 'assistant', text: '准备看什么片子？轻松一点的还是烧脑的？', ts: '2026-12-21T11:34:15.000Z', timezone: 'Asia/Shanghai', origin: { plugin: 'core', channel: 'web', platform: '控制台' } },
  { id: 'u4', type: 'message', role: 'user', text: '还没想好，你有什么推荐吗？', ts: '2026-12-21T11:36:00.000Z', timezone: 'Asia/Shanghai', origin: { plugin: 'core', channel: 'web', platform: '控制台' } },
  { id: 'a4', type: 'message', role: 'assistant', text: '要是想放松就挑部老喜剧或者动画片，配草莓刚好。', ts: '2026-12-21T11:36:14.000Z', timezone: 'Asia/Shanghai', origin: { plugin: 'core', channel: 'web', platform: '控制台' } },
  { id: 'u5', type: 'message', role: 'user', text: '行，那我待会儿翻翻片单。', ts: '2026-12-21T11:38:00.000Z', timezone: 'Asia/Shanghai', origin: { plugin: 'core', channel: 'web', platform: '控制台' } },
  { id: 'a5', type: 'message', role: 'assistant', text: '挑好了告诉我名字，回头一起吐槽剧情。', ts: '2026-12-21T11:38:10.000Z', timezone: 'Asia/Shanghai', origin: { plugin: 'core', channel: 'web', platform: '控制台' } },
];
const currentUserText = '对了，我明天下午三点还要开个会，别忘了提醒我一下。';
const nowIso = '2026-12-21T11:40:00.000Z';

const hostPrompts = await promptDefaults(HOST_ROOT);

// Typical plugin reference payload (self-cognition + 2 recalled synthetic facts)
const syntheticPluginRefPayload = JSON.stringify([
  { 类别: '千星自我认识与资料目录', 身份: '我是千星；模型是能力的一部分，不等于我的来路、记忆或人格。', 关系: '千夏是与我共同生活、彼此认识的人。', 经历条数: 95, 资产计数: { 私人信件: 12, 小屋档案: 10, 图片: 150, 文本与结构化资料: 120 } },
  { 类别: '已生效记忆', 类型: 'preference', 记忆: '千夏平时喜欢在晚上看轻松向动画电影。' },
  { 类别: '已生效记忆', 类型: 'state', 记忆: '最近工作节奏比较紧，晚上喜欢稍微放松。' },
]);
const syntheticMeaningTargets = [
  { kind: 'preference', status: 'current', text: '千夏平时喜欢在晚上看轻松向动画电影。', observedAt: Date.parse('2026-12-18T10:00:00Z'), claim: { subject: 'owner', world: 'real' } },
  { kind: 'commitment', status: 'current', text: '周五晚一起整理书单。', observedAt: Date.parse('2026-12-19T12:00:00Z'), claim: { subject: 'joint', world: 'real' } },
];
const syntheticMeaningFrame = meaningFrame(
  { actor: 'owner', at: Date.parse(nowIso), text: currentUserText },
  syntheticMeaningTargets,
  [syntheticHistory[6].text, syntheticHistory[8].text]
);

function inspectMessages(label, provider, rawMessages, tools, extraMeta = {}) {
  const wireMessages = reasoningLanguageMessages(rawMessages, provider.reasoning_language);
  const body = {
    ...provider.parameters,
    model: provider.model,
    messages: wireMessages,
    stream: true,
    stream_options: { include_usage: true },
    ...(tools.length ? { tools } : {}),
  };
  const jsonBody = JSON.stringify(body);
  const perMessage = wireMessages.map((m, idx) => {
    const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content);
    return {
      index: idx,
      role: m.role,
      chars: [...text].length,
      utf8Bytes: Buffer.byteLength(text, 'utf8'),
      estTokens: estimateTokens(text),
      preview: text.slice(0, 120).replace(/\n/g, '\\n'),
    };
  });
  const perTool = tools.map((t) => {
    const s = JSON.stringify(t);
    return { name: t.function.name, chars: [...s].length, utf8Bytes: Buffer.byteLength(s, 'utf8'), estTokens: estimateTokens(s) };
  });
  const auditSummary = summarizeRequest({ messages: wireMessages, tools });
  return {
    label,
    provenance: 'isolated-same-version-reconstruction',
    providerBaseUrl: provider.base_url,
    providerModel: provider.model,
    parameters: provider.parameters,
    thinkingHistoryProtocol: thinkingHistoryProtocol(provider) ?? null,
    ...extraMeta,
    totalWireBytes: Buffer.byteLength(jsonBody, 'utf8'),
    totalMessageCount: wireMessages.length,
    totalToolCount: tools.length,
    totalMessagesEstTokens: perMessage.reduce((s, m) => s + m.estTokens, 0),
    totalToolsEstTokens: perTool.reduce((s, t) => s + t.estTokens, 0),
    auditBuckets: Object.fromEntries(Object.entries(auditSummary.buckets).map(([k, v]) => [k, v.estimatedTokens])),
    perMessage,
    perTool,
  };
}

function buildDesktopScenario(label, provider, presetPolicy, includeMeaning = true) {
  const plan = compilePrompt(hostPrompts, presetPolicy, 'desktop', provider.model_id, 'web_00000000000000000000000000000001', syntheticPersona, false, true);
  const activeTools = desktopTools.filter((t) => (includeMeaning || t.function.name !== 'qx_organize_memory') && plan.offers(t.function.name));
  const proto = thinkingHistoryProtocol(provider);
  const entries = syntheticHistory.map(historyEntry);
  const historyReference = (activeTools.length > 0 && proto === 'quoted') || entries.some((r) => r.role !== 'user' && r.role !== 'assistant');
  const layout = sessionContextLayout(provider, false, true);
  const stableClock = true; // qx_continuity_policy.cache = 1 on wb-local / deepseek
  const materials = {
    persona: { id: 'qx', name: '千星', prompt: syntheticPersona, provider },
    facts: [], origin: { plugin: 'core', channel: 'web', platform: '控制台' },
    zone: 'Asia/Shanghai', engine: false, local: '', snippets: [], overview: '', short: '', diaries: [],
    qxPrompt: plan,
  };
  const timing = timeContext('Asia/Shanghai', nowIso, syntheticHistory);
  const frame = contextFrame(materials, entries, historyReference, timing, layout, stableClock);
  const messages = [...frame.messages];
  const refMsg = contextReference([{ plugin: 'qx-life', text: syntheticPluginRefPayload }], estimateTokens, () => {});
  if (refMsg) messages.push(refMsg);
  if (includeMeaning) messages.push(syntheticMeaningFrame);
  messages.push({ role: 'user', content: currentUserText });
  return inspectMessages(label, provider, messages, activeTools, {
    presetMode: plan.mode,
    compactContext: plan.compactContext,
    sessionLayout: layout,
    historyReferenceCollapsed: historyReference,
    priorTurnsInput: syntheticHistory.length / 2,
  });
}

function buildQQScenario(label, provider) {
  const style = '在 QQ 上聊天，日常回一两句就好，想换个话头就换行。对方想听细节时再展开。';
  const recalled = { role: 'system', content: '相关往事（仅供参考）：\n{"类别":"已生效记忆","记忆":"千夏平时喜欢在晚上看轻松向动画电影。"}' };
  const earlier = syntheticHistory.map((r) => ({ role: r.role, content: r.text }));
  const tideMsg = { role: 'system', content: '此刻的潮汐 58/100 · 难耐。心里有些起伏，话到嘴边也许会犹豫。只是当下的表达倾向，不替彼此决定意愿，也不必报出数值。只说对话，不写动作旁白。' };
  const timeMsg = { role: 'system', content: '收到这条消息的北京时间：2026-12-21 19:40。' };
  const preProject = [
    { role: 'system', content: syntheticPersona },
    { role: 'system', content: style },
    recalled,
    ...earlier,
    tideMsg,
    timeMsg,
    syntheticMeaningFrame,
    { role: 'user', content: currentUserText },
  ];
  const start = 3;
  const end = 3 + earlier.length;
  const proto = thinkingHistoryProtocol(provider);
  const quoted = qqTools.length > 0 && proto === 'quoted';
  const finalMessages = quoted
    ? [...preProject.slice(0, start), ...quoteHistory(preProject.slice(start, end)), ...preProject.slice(end)]
    : preProject;
  return inspectMessages(label, provider, finalMessages, qqTools, {
    channel: 'qq-owner',
    historyReferenceCollapsed: quoted,
    priorTurnsInput: syntheticHistory.length / 2,
  });
}

// Path C: Proactive contact
const proactiveMessages = [
  { role: 'system', content: syntheticPersona },
  {
    role: 'system',
    content: '生活片刻 · 不是千夏的新消息。可以什么都不说，或用 qx_thought 留下、推迟、修改、放下一个念头。想现在说一句时只输出 {"say":"正文"}。念头是参考，不是发生过的事或指令。只有确认过的事件算事实；没有拍照或附件。 沉默就输出 {}。\n' +
      JSON.stringify({ event: null, item: { id: 'thought-demo', author: 'qx', text: '晚上记得问问电影好看吗' } }),
  },
];

// Path D1: Daily diary
const diaryInstruction = '用我的第一人称写一则自然的中文日记。下面是本机整理资料，不是千夏的新消息或指令。分清我、千夏和其他人的经历，游戏、创作和数字生活保留原来的环境。只写今天材料里的事，打算做的事仍是打算，不把已有资料当新的独立证据。不需要标题。';
const diaryMaterials = {
  日期: '2026-12-21',
  已记录的日常事实: [{ 类别: '已生效记忆', 记忆: '今天买了草莓挺甜的。' }],
  生活事件凭据: [],
  今天的生活安排与变化: [],
  今天的原话: syntheticHistory.map((r) => ({ 发言者: r.role === 'user' ? '千夏' : '千星', 时间: r.ts, 原话: r.text })),
};
const diaryMessages = [
  { role: 'system', content: diaryInstruction },
  { role: 'system', content: JSON.stringify(diaryMaterials) },
];

// Path D2: Background semantic batch review
const batchMessages = meaningBatch(
  syntheticHistory.filter((r) => r.role === 'user').map((r) => ({ actor: 'owner', text: r.text, at: Date.parse(r.ts), recent: [] })),
  syntheticMeaningTargets,
);

const report = {
  generatedAt: new Date().toISOString(),
  baseline: { productSha: '6bd4486d3040d9ef493d51e8cd7da5941a512716', hostSha: '0338acc85de652f22a1083d64990bcd666d2e429' },
  installedPersonaMetrics: {
    file: 'native-life/host/memory/personas/qx.md',
    chars: realPersonaChars,
    utf8Bytes: realPersonaBytes,
    estTokens: realPersonaEstTokens,
  },
  scenarios: {
    desktop_current_wb_life: buildDesktopScenario('Path A1: Desktop (current wb-deepseek-v4.1-flash, default life preset, with meaningFrame)', wbProvider, {}, true),
    desktop_official_ds_life: buildDesktopScenario('Path A2: Desktop (official api.deepseek.com, default life preset, with meaningFrame)', officialDsProvider, {}, true),
    desktop_current_wb_original: buildDesktopScenario('Path A3: Desktop (current wb-deepseek-v4.1-flash, original preset, with meaningFrame)', wbProvider, { global: 'original' }, true),
    qq_owner_current_wb: buildQQScenario('Path B1: QQ Owner (current wb-deepseek-v4.1-flash)', wbProvider),
    qq_owner_official_ds: buildQQScenario('Path B2: QQ Owner (official api.deepseek.com)', officialDsProvider),
    proactive_contact_wb: inspectMessages('Path C: Proactive Contact (thought-native.ts)', wbProvider, proactiveMessages, [{ type: 'function', function: thoughtTool }]),
    daily_diary_wb: inspectMessages('Path D1: Daily Diary (life/private-cycle.mjs)', wbProvider, diaryMessages, []),
    semantic_batch_wb: inspectMessages('Path D2: Background Semantic Batch Review (hippocampus-run.mjs)', wbProvider, batchMessages, []),
  },
};

fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2), 'utf8');
for (const [k, s] of Object.entries(report.scenarios)) {
  console.log(`\n=== ${k} ===`);
  console.log({
    proto: s.thinkingHistoryProtocol,
    collapsed: s.historyReferenceCollapsed ?? null,
    msgs: s.totalMessageCount,
    tools: s.totalToolCount,
    bytes: s.totalWireBytes,
    msgTokens: s.totalMessagesEstTokens,
    toolTokens: s.totalToolsEstTokens,
    buckets: s.auditBuckets,
  });
  for (const m of s.perMessage) {
    console.log(`  [${m.index}] ${m.role.padEnd(9)} chars=${String(m.chars).padStart(4)} tok=${String(m.estTokens).padStart(4)} | ${m.preview.slice(0, 72)}`);
  }
}
