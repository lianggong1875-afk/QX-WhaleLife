/** 读取宿主默认提示词常量并按通道/预设编译单轮提示词与配置工作室；不篡改用户人格原文，依赖 request-audit 与 continuity/*。 */
import {sectionHint, turnInputIndex} from './request-audit.mjs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isUnboundSession, isPrivateWebId} from '../continuity/settings.mjs';
import {looksEngineering, LEGACY_TOOL_GUIDANCE} from '../continuity/lean.mjs';
import {currentPrivateTurn} from '../continuity/turn-scope.mjs';

const channels = ['desktop', 'qq-owner', 'qq-group'];
const presets = ['original', 'life', 'engineering', 'custom'];
const purposes = ['world', 'diary', 'memory', 'compression'];
const textFields = ['main', 'boost', 'environment', 'protocol'];
const placeholder = '〈当前人格，原文保留〉';
const size = text => Buffer.byteLength(text, 'utf8');
const stack = rows => rows.filter(Boolean).join('\n');

// Read only the reviewed host constants. Never split an owner's actual persona or chat text.
export async function promptDefaults(root) {
  const core = file => import(pathToFileURL(join(root, 'core', file+'.ts')).href);
  const [{personaRules}, {SOURCE_GUIDANCE, TOOL_GUIDANCE}, {TIME_GUIDANCE}, {estimateTokens}] =
    await Promise.all(['persona', 'context-material', 'time', 'memory-engine'].map(core));
  const [main, start, mark, end, ...after] = personaRules({prompt: placeholder}).split('\n');
  if (mark !== placeholder || !SOURCE_GUIDANCE || !TOOL_GUIDANCE)throw Error('Unsupported WhaleLife prompt layout');
  return {main, start, end, boost: after.join('\n'), source: SOURCE_GUIDANCE, environment: TIME_GUIDANCE,
    protocol: TOOL_GUIDANCE, estimateTokens};
}

const compact = {
  main: '',
  boost: '你现在在电脑小屋里和千夏私聊。平时就像给最熟的人发微信那样自然聊，少用报告腔、加粗小标题、编号清单和“不是……而是……”这类套路句，不用每轮都在结尾反问或给选项清单；需要时直接使用本轮提供的工具，别念系统字段名或内部参数；解决新问题或学到可复用流程后，可主动用 qx_skill 沉淀为自己的技能。',
  environment: '',
  protocol: '', plugins: false, directory: false,
};

// 输入来源随本轮消息，历史排版只处理较早的答复。
export function projectPrivateHistory(request) {
  const { qxPrompt, messages } = request;
  if (!qxPrompt || !['desktop', 'qq-owner'].includes(qxPrompt.channel) ||
      qxPrompt.excluded || ['engineering', 'custom'].includes(qxPrompt.mode)) return request;
  const current = turnInputIndex(messages, qxPrompt.inputFromEnd);
  if (current < 0) return request;
  const previous = messages.findLastIndex((m, i) => i < current && m.role === 'assistant');

  const history = messages.slice();
  const input = messages[current].content;
  const visual = Array.isArray(input) && input.some(part => part.type === 'image_url');
  const inputSource = qxPrompt.channel === 'qq-owner'
    ? 'QQ 对话没有画面。看图可用桌面对话，QQ 重发也看不到。'
    : visual ? '本条消息附有图片。' : '本条消息传给你的是文字，没有画面。';
  const source = inputSource + '“我看见”要有对应的画面。回忆时以千夏自己的陈述为准。' +
    '千夏问过某件事，只能说明千夏问过，答案仍未知。创作设定和你的猜想留在原语境，千夏确认哪件事就只更新那一件。';
  for (let i = 1; i < previous; i++) {
    const m = messages[i];
    if (m.role !== 'assistant' || m.tool_calls || typeof m.content !== 'string') continue;
    // 用可逆的单行引用保留诗歌、代码和段落，避免把连续空行当成本轮排版示范。
    if (m.content.includes('\n\n') || m.content.includes('\r\n\r\n')) {
      history[i] = { ...m, content: JSON.stringify({ 千星当时的发言: m.content }) };
    }
  }
  history.splice(current, 0, { role: 'system', content: source });
  return { ...request, messages: history };
}

const LOW_EFFORT_MODEL_RE = /deepseek[-_./]?(?:v4|flash|reasoner)|glm-5/iu;
const DEEPSEEK_OFFICIAL_RE = /^https:\/\/api\.deepseek\.com(?:\/v1)?\/?$/iu;
const BG_CHANNELS = new Set(['world', 'diary', 'memory', 'compression']);

/** 对话默认使用 low 档推理，不落入上游默认的 high；若用户/任务已显式设置档位或关闭思考则完全尊重。 */
export function applyDefaultChatLowEffort(req) {
  if (!req || typeof req !== 'object' || !req.provider || typeof req.provider !== 'object') return req;
  if (BG_CHANNELS.has(req.qxPromptChannel)) return req;
  const isChat = Boolean(
    req.qxPrompt?.channel === 'desktop'
    || ['qq-owner', 'qq-group'].includes(req.qxPromptChannel)
    || (!req.privateTaskData && !req.qxPromptChannel),
  );
  if (!isChat) return req;
  const params = req.provider.parameters;
  if (params && (params.reasoning_effort !== undefined || params.thinking !== undefined || params.enable_thinking !== undefined)) {
    return req;
  }
  const model = typeof req.provider.model === 'string' ? req.provider.model : '';
  const baseUrl = typeof req.provider.base_url === 'string' ? req.provider.base_url : '';
  if (!LOW_EFFORT_MODEL_RE.test(model) && !DEEPSEEK_OFFICIAL_RE.test(baseUrl)) return req;
  return {
    ...req,
    provider: {
      ...req.provider,
      parameters: { ...(params ?? {}), reasoning_effort: 'low' },
    },
  };
}
function layers(mode, channel, host, custom) {
  if (mode === 'original')return channel === 'desktop'
    ? {...Object.fromEntries(textFields.map(key => [key, host[key]])), plugins: true, directory: true}
    : {main: '', boost: '', environment: '', protocol: '', plugins: false, directory: false};
  const values = channel === 'desktop' ? {...compact} : {main: '', boost: '', environment: '', protocol: '', plugins: false, directory: false};
  if (mode === 'engineering' && channel === 'desktop')Object.assign(values, {
    boost: '工程进度以实际回执为准，分清准备、执行和已完成。', protocol: host.protocol, plugins: true, directory: true,
  });
  if (mode === 'custom' && custom) {
    const {muted = [], ...fields} = custom;
    Object.assign(values, fields);
    for (const key of muted)values[key] = '';
  }
  return values;
}

function select(policy, channel, model, session) {
  const defaultGlobal = channel === 'desktop' ? 'life' : 'original';
  const choices = [
    ['session', channel === 'desktop' && policy.sessions?.[session]],
    ['channel', policy.channels?.[channel]],
    ['model', model && Object.hasOwn(policy.models ?? {}, model) && policy.models[model]],
    ['global', policy.global ?? defaultGlobal],
  ].filter(([, mode]) => mode);
  const [source, preset] = choices[0], excluded = preset === 'off' || policy.excluded?.includes(preset) === true;
  return {mode: excluded ? 'original' : preset, source, excluded, choices};
}

// This plan belongs to one turn. A tools continuation or an adapter retry uses the same plan.
export function compilePrompt(host, policy, channel, model, session, voice, oldLean = false, short = false) {
  const selection = select(policy, channel, model, session);
  const desktop = channel === 'desktop';
  // Until an explicit preset applies, keep the old preference without narrowing capabilities.
  const legacy = oldLean && desktop && selection.source === 'global' && policy.global === undefined && selection.mode === 'original';
  const legacyProtocol = legacy && short ? LEGACY_TOOL_GUIDANCE : undefined;
  const parts = layers(selection.mode, channel, host, policy.custom?.[channel]);
  const {main, boost, environment, protocol} = parts;
  const isLife = desktop && selection.mode === 'life';
  const blocks = {main, persona: desktop && !isLife ? stack([host.start, voice, host.end]) : voice, boost,
    source: desktop && !isLife ? host.source : '', environment, protocol};
  const rules = selection.mode === 'original' ? undefined : stack(Object.values(blocks));
  return {...selection, channel, model, session, parts, blocks, rules, legacy, legacyProtocol,
    compactContext: isLife,
    offers: name => parts.directory || name !== 'inspect_execution',
    contributions: values => parts.plugins ? values : values.filter(v => v.plugin === 'qx-life')};
}

function validateEdit({scope, mode, channel, model, custom, excluded}) {
  if (!['global', 'model', 'channel', 'session'].includes(scope) ||
      ![...presets, 'off', ...(scope === 'global' ? [] : ['inherit'])].includes(mode) ||
      scope === 'session' && channel !== 'desktop' || scope === 'model' && !model)throw Error('请选择适用范围与预设。');
  if (excluded !== undefined && (!Array.isArray(excluded) || excluded.some(x => !presets.slice(1).includes(x))))
    throw Error('无效的预设排除项。');
  if (custom !== undefined) {
    if (!custom || typeof custom !== 'object' || Array.isArray(custom))throw Error('请填写自定义内容。');
    for (const [key, value] of Object.entries(custom)) {
      if (key === 'muted' && Array.isArray(value) && value.every(k => textFields.includes(k)))continue;
      if (textFields.includes(key) ? typeof value !== 'string' || value.length>2048 :
        channel !== 'desktop' || !['plugins', 'directory'].includes(key) || typeof value !== 'boolean')
        throw Error('每层最多 2048 字，选项仅适用于当前渠道。');
    }
  }
}

function edit(policy, input, session) {
  validateEdit(input);
  const {scope, mode, channel, model, custom, excluded} = input;
  const next = structuredClone(policy);
  if (scope === 'global')next.global = mode;
  else {
    const group = scope+'s', key = scope === 'session' ? session : scope === 'model' ? model : channel;
    next[group] ??= {};
    if (mode === 'inherit')delete next[group][key];
    else next[group][key] = mode;
    if (!Object.keys(next[group]).length)delete next[group];
  }
  if (excluded?.length)next.excluded = [...new Set(excluded)];
  else if (excluded)delete next.excluded;
  if (custom) {
    const defaults = layers('custom', channel, {});
    const fields = {...next.custom?.[channel], ...custom};
    const delta = Object.fromEntries(Object.entries(fields).filter(([key, value]) => value !== defaults[key]));
    if (delta.muted) {
      delta.muted = [...new Set(delta.muted)].filter(key => fields[key] ?? defaults[key]);
      if (!delta.muted.length)delete delta.muted;
    }
    if (Object.keys(delta).length)(next.custom ??= {})[channel] = delta;
    else if (next.custom)delete next.custom[channel];
  }
  return next;
}

function resetChannelPolicy(policy, channel, session) {
  const next = structuredClone(policy);
  if (next.channels) {
    delete next.channels[channel];
    if (!Object.keys(next.channels).length) delete next.channels;
  }
  if (next.custom) {
    delete next.custom[channel];
    if (!Object.keys(next.custom).length) delete next.custom;
  }
  if (channel === 'desktop' && session && next.sessions) {
    delete next.sessions[session];
    if (!Object.keys(next.sessions).length) delete next.sessions;
  }
  return next;
}

function shareable(policy) {
  // No free text, session IDs, model aliases, account numbers or upstream connection data.
  return {format: 'qx-prompt-modes-1', global: policy.global ?? 'original', channels: policy.channels ?? {}, excluded: policy.excluded ?? [],
    overrides: {models: Object.keys(policy.models ?? {}).length, sessions: Object.keys(policy.sessions ?? {}).length},
    custom: Object.fromEntries(Object.entries(policy.custom ?? {}).map(([k, row]) => [k, Object.fromEntries(
      Object.entries(row).map(([field, value]) => [field, typeof value === 'string' ? !!value : value]))]))};
}

// Budget the host's actual history representation, but only remove turns from its trusted source range.
function fitQQHistory(options, messages, project, estimateTokens) {
  const [from, to] = options.completedDialogue ?? [0, 0];
  const start = messages.indexOf(options.messages[from]);
  let count = to - from;
  const window = options.provider.context_window;
  const limited = options.qxPromptChannel === 'qq-owner' && Number.isSafeInteger(window) && window > 0;
  const budget = window - (options.max_tokens ?? 0);

  for (;;) {
    const completedDialogue = count ? [start, start + count] : undefined;
    const request = project({ ...options, messages, completedDialogue });
    if (!count || !limited || estimateTokens(JSON.stringify({ messages: request.messages, tools: request.tools })) <= budget) {
      return request;
    }
    const pair = count > 1 && messages[start].role === 'user' && messages[start + 1].role === 'assistant';
    const remove = pair ? 2 : 1;
    messages = [...messages.slice(0, start), ...messages.slice(start + remove)];
    count -= remove;
  }
}

export function openPromptStudio({db, read}, host, {readOnly = false} = {}) {
  if (!readOnly)db.exec('CREATE TABLE IF NOT EXISTS qx_prompt_settings(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, body TEXT NOT NULL) STRICT');
  const present = !readOnly || db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qx_prompt_settings'").get();
  const saved = present ? db.prepare('SELECT revision,body FROM qx_prompt_settings WHERE id=1') : null;
  const put = readOnly ? null : db.prepare('INSERT INTO qx_prompt_settings VALUES(1,1,?) ON CONFLICT(id) DO UPDATE SET revision=revision+1,body=excluded.body');
  const snapshot = () => {
    const row = saved?.get();
    return {revision: row?.revision ?? 0, policy: row ? JSON.parse(row.body) : {}, oldLean: read?.().lean === true};
  };
  const receipts = new Map();
  const plan = (channel, model, session, voice, short = false) => {
    const {policy, revision, oldLean} = snapshot();
    return {...compilePrompt(host, policy, channel, model, session, voice, oldLean, short), revision};
  };
  return {
    plan,
    desktop(p, session, meta, text) {
      if (p.id !== 'qx' || !isPrivateWebId(session) || !isUnboundSession(meta))return;
      const short = (readOnly || currentPrivateTurn()?.sessionId === session) && !looksEngineering(text);
      return plan('desktop', p.provider.model_id, session, p.prompt, short);
    },
    direct(options, project = request => request) {
      const channel = options.qxPromptChannel;
      if (!['qq-owner', 'qq-group'].includes(channel))return options;
      const [first, ...rest] = options.messages;
      const qxPrompt = plan(channel, options.provider.id, null, first.content);
      let messages = options.messages;
      if (qxPrompt.rules) {
        const history = rest.filter(x => x.role !== 'system'), dynamic = rest.filter(x => x.role === 'system');
        // Keep mood and evidence ahead of the current question, never inside a tool batch.
        const current = history.findLastIndex(m => m.role === 'user');
        history.splice(Math.max(0, current), 0, ...dynamic);
        messages = [{role: 'system', content: qxPrompt.rules}, ...history];
      }
      const projectHistory = input => projectPrivateHistory({ ...project(input), qxPrompt });
      const request = fitQQHistory(options, messages, projectHistory, host.estimateTokens);
      qxPrompt.inputFromEnd = request.messages.length - request.messages.findLastIndex(m => m.role === 'user');
      return { ...request, qxPrompt };
    },
    inspect(input, { session, model: baseModel, models }) {
      const channel = input.channel ?? 'desktop';
      const action = input.action;
      if (!channels.includes(channel) || (input.model !== undefined && !models.includes(input.model))) {
        return [400, { error: '请选择可用的渠道与对话模型。' }];
      }
      const resolveChannelModel = key => {
        if (key === channel && input.model !== undefined) return input.model;
        const observedModel = receipts.get(key)?.model;
        if (key !== 'desktop' && models.includes(observedModel)) return observedModel;
        return baseModel;
      };
      const recent = receipts.get(channel);
      const model = resolveChannelModel(channel);
      let { policy, revision, oldLean } = snapshot();
      if (action === 'export') return [200, shareable(policy)];
      if (!['read', 'preview', 'apply', 'reset', 'resetChannel'].includes(action)) {
        return [400, { error: '不支持的操作。' }];
      }
      const before = compilePrompt(host, policy, channel, model, session, placeholder, oldLean, true);
      if (action !== 'read') {
        if (readOnly && action !== 'preview') return [403, { error: '当前为只读诊断。' }];
        if (input.revision !== revision) return [409, { error: '其他窗口已修改，请刷新后重试。' }];
        try {
          if (action === 'reset') policy = { global: 'original' };
          else if (action === 'resetChannel') policy = resetChannelPolicy(policy, channel, session);
          else policy = edit(policy, { ...input, model, channel }, session);
        } catch (error) {
          return [400, { error: error.message }];
        }
        if (action !== 'preview') {
          put.run(JSON.stringify(policy));
          revision++;
        }
      }
      const selected = compilePrompt(host, policy, channel, model, session, placeholder, oldLean, true);
      const hit = recent && recent.revision === revision && recent.model === model && recent.legacy === selected.legacy
        && (channel !== 'desktop' || recent.session === session) ? recent.details : null;
      const { mode, source, excluded, choices, parts, legacy } = selected;
      const measure = plan => Object.fromEntries(
        Object.entries({ ...plan.blocks, protocol: plan.legacyProtocol ?? plan.blocks.protocol }).map(([key, value]) => [
          key,
          { text: value, bytes: size(value), tokens: value ? host.estimateTokens(value) : 0 },
        ]),
      );
      const overviewModels = Object.fromEntries(channels.map(key => [key, resolveChannelModel(key)]));
      const overview = Object.fromEntries(channels.map(key => {
        const entry = select(policy, key, overviewModels[key], session);
        return [key, { mode: entry.mode, source: entry.source }];
      }));
      return [200, {
        revision, channel, model, mode, source, excluded, choices, parts, legacy,
        overview, overviewModels,
        previous: before.parts, before: measure(before), after: measure(selected),
        custom: { ...layers('custom', channel, host), ...policy.custom?.[channel] },
        excludedPresets: policy.excluded ?? [],
        hit: action === 'preview' ? null : hit,
        background: Object.fromEntries(purposes.flatMap(name => (receipts.has(name) ? [[name, receipts.get(name).details]] : []))),
      }];
    },
    capture(req, enabled = true) {
      const plan = req?.qxPrompt;
      const channel = plan?.channel ?? req?.qxPromptChannel;
      if (plan ? !channels.includes(channel) : !purposes.includes(channel))return;
      receipts.delete(channel);
      if (!enabled)return;
      return (wire, bytes) => {
        const details = wire ? describeWire(wire, bytes, plan, host.estimateTokens) : {bytes, unsupported: 'size'};
        return status => receipts.set(channel, {model: plan?.model, session: plan?.session, revision: plan?.revision, legacy: plan?.legacy,
          details: {...details, status, at: Date.now()}});
      };
    },
  };
}

// Inspect serialized adapter output, not a UI prediction. Nothing from the body survives this call.
function describeWire({messages, tools = [], stream}, bytes, plan, estimate) {
  if (!messages.length)return {bytes, unsupported: 'layout'};
  const rows = [], seen = new Set();
  let duplicates = 0;
  function add(role, source, value) {
    if (!value)return;
    if (seen.has(value))duplicates++;
    seen.add(value);
    const n = rows.at(-1), bytes = size(value), tokens = estimate(value);
    if (n?.source === source && n.role === role) {n.count++; n.bytes += bytes; n.tokens += tokens;}
    else rows.push({source, role, bytes, tokens, count: 1});
  }
  const first = messages[0].content;
  const expected = plan && stack([plan.blocks.main, plan.blocks.persona, plan.blocks.boost]);
  const match = !!plan && messages[0].role === 'system' && typeof first === 'string' && first.startsWith(plan.rules ?? expected);
  const hints = {longTermMemory: 'memory', pluginReference: 'context', hostTime: 'clock', summary: 'memory', input: 'input'};
  const section = text => {
    const kind = sectionHint(text, true);
    if (kind === 'pluginReference' && /^【(?:本轮插件参考资料|插件保存的会话背景)/u.test(text))return 'plugins';
    return text.startsWith('【当前交流来源】') ? 'context' : hints[kind];
  };
  function context(role, text) {
    let source, group = [];
    for (const line of text.split('\n')) {
      const next = section(line) ?? source ?? 'context';
      if (next !== source) {
        if (group.length)add(role, source, group.join('\n'));
        source = next; group = [];
      }
      group.push(line);
    }
    if (group.length)add(role, source, group.join('\n'));
  }
  const lastInput = turnInputIndex(messages, plan?.inputFromEnd);
  for (const [i, m] of messages.entries()) {
    if (!i && match) {
      let offset = 0;
      for (const [key, block] of Object.entries(plan.blocks)) {
        const value = key === 'protocol' && plan.legacyProtocol && first.includes(plan.legacyProtocol, offset)
          ? plan.legacyProtocol : block;
        if (!value)continue;
        const start = first.indexOf(value, offset); if (start<0)continue;
        context(m.role, first.slice(offset, start).trim());
        add(m.role, key, value);
        offset = start+value.length;
      }
      context(m.role, first.slice(offset).trim());
      continue;
    }
    const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content) ?? '';
    if (plan && i && m.role === 'system' && plan.channel === 'desktop') {context(m.role, text); continue;}
    let source;
    if (!plan) source = 'task';
    else if (!i) source = 'host';
    else if (m.role === 'tool' || m.tool_calls) source = 'tool';
    else if (i === lastInput) source = 'input';
    else if (m.role === 'system') {
      if (/^此刻的潮汐 \d+\/100 · /u.test(text)) source = 'tide';
      else if (text.startsWith('相关往事（仅供参考）')) source = 'memory';
      else source = 'context';
    } else {
      source = section(text) ?? 'history';
    }
    add(m.role, source, m.tool_calls ? JSON.stringify(m) : text);
  }
  if (tools.length)add('tools', 'tools', JSON.stringify(tools));
  return {stream, bytes, tools: tools.length, rows, duplicates, match};
}
