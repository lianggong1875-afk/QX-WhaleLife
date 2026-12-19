
/** QQ private/group turn runner, history projection, and tool-call dispatch. */
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { thoughtTool } from './thoughts.mjs';
import { recallQuery, recallSchema } from './migration/recall.mjs';
import { withoutActions } from './qq-tide.mjs';
import { modelBackground, dialogueModel } from './continuity/dialogue-model.mjs';
import { estimatedReferenceTokens } from './memory/core/select.mjs';
import { cstMinute, readWhen } from './chat-appointments.mjs';

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const memoryMessage = (texts) => ({ role: 'system', content: '相关往事（仅供参考）：\n' + texts.join('\n') });

// Keep recent QQ dialogue within a bounded token budget instead of an arbitrary 3-turn cap.
const QQ_HISTORY_DEFAULT_BUDGET = 3000;
const QQ_HISTORY_MAX_TURNS = 40;

function clipToTokens(text, maxTokens) {
  if (typeof text !== 'string' || !text || maxTokens <= 1) return '';
  if (estimatedReferenceTokens(text) <= maxTokens) return text;
  const chars = [...text];
  let lo = 0, hi = chars.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const candidate = chars.slice(0, mid).join('') + '…';
    if (estimatedReferenceTokens(candidate) <= maxTokens) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? chars.slice(0, lo).join('') + '…' : '';
}

function projectClippedTurn(turn, limit, isLife, userCost, ansCost) {
  const avail = Math.max(0, limit - 8);
  if (avail < 4) return null;
  const ansCap = Math.min(ansCost, Math.max(Math.floor(avail / 2), avail - userCost));
  const userCap = Math.max(0, avail - ansCap);
  const clippedText = isLife ? turn.text : clipToTokens(turn.text, userCap);
  const clippedAnswer = clipToTokens(turn.answer, ansCap);
  if (!clippedAnswer && (isLife || !clippedText)) return null;
  return { ...turn, text: clippedText, answer: clippedAnswer };
}

function selectBudgetedHistory(candidates, limit) {
  const selected = [];
  let usedTokens = 0;
  for (let index = candidates.length - 1; index >= 0 && selected.length < QQ_HISTORY_MAX_TURNS; index--) {
    const turn = candidates[index];
    const isLife = turn.id.startsWith('life:');
    const userCost = isLife ? 0 : estimatedReferenceTokens(turn.text);
    const ansCost = estimatedReferenceTokens(turn.answer);
    if (usedTokens + userCost + ansCost + 8 <= limit) {
      usedTokens += userCost + ansCost + 8;
      selected.push(turn);
      continue;
    }
    if (selected.length > 0) break;
    const clipped = projectClippedTurn(turn, limit, isLife, userCost, ansCost);
    if (clipped) selected.push(clipped);
    break;
  }
  selected.reverse();
  return selected;
}

function parseSavedContext(raw) {
  if (!raw.startsWith('{')) return { scope: raw, v: 1, replay: true };
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed?.scope === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

function mergeRefs(...lists) {
  const output = [], seen = new Set();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const ref of list) {
      if (!ref || typeof ref.id !== 'string') continue;
      const key = ref.id + ':' + ref.status + ':' + ref.version;
      if (seen.has(key)) continue;
      seen.add(key);
      output.push({
        id: ref.id, version: ref.version, status: ref.status,
        sourceEvicted: ref.sourceEvicted ?? null,
      });
    }
  }
  return output;
}

const done = (value = null) => ({ done: true, value });
const parseArgs = (raw) => {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

function buildTools({ canNote, canAppointment, shared, recall, canSpend, normal, semantic }) {
  const noteTools = canNote ? [{ type: 'function', function: thoughtTool }] : [];
  const canRead = canNote && shared && canSpend();
  const readTool = canRead && Array.isArray(recall?.items) ? {
    type: 'function',
    function: {
      name: 'qx_read_shared_memory',
      description: '只查获准共享的私人记忆。问过去用 history；按实际主体和环境选择 subject 与 world，不把过去、梦境或朋友的经历当作千夏的现实。',
      parameters: recallSchema,
    },
  } : null;
  const lifeTool = canRead && typeof normal.ownerRead === 'function' ? {
    type: 'function',
    function: {
      name: 'qx_read_owner_life',
      description: '按需只读查阅自己的过去：长期记忆、信件、日记、生活资料或已挂载的工作区笔记。平时可以从容调用；只有本轮需要时才读，不把原件整批倒进对话。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          kind: {
            type: 'string',
            enum: ['auto', 'memory', 'letter', 'letters', 'diary', 'workspace', 'works', 'gallery', 'artwork',
              'assets', 'life', 'world', 'notebook', 'self', 'history'],
          },
          view: {
            type: 'string',
            enum: ['memory', 'letters', 'letter', 'diary', 'workspace', 'notebook', 'gallery', 'artwork',
              'world', 'self', 'history'],
          },
          query: { type: 'string', maxLength: 200 }, id: { type: 'string', maxLength: 160 },
          letter: { type: 'integer', minimum: 1, maximum: 4096 }, ordinal: { type: 'integer', minimum: 1, maximum: 4096 },
          page: { type: 'integer', minimum: 1, maximum: 999 }, offset: { type: 'integer', minimum: 0, maximum: 4096 },
          limit: { type: 'integer', minimum: 1, maximum: 50 }, before: { type: 'string', maxLength: 20 },
          criteria: {
            type: 'object',
            properties: {
              period: { type: 'string' }, subject: { type: 'string' },
              world: { type: 'string' }, certainty: { type: 'string' },
            },
          },
        },
      },
    },
  } : null;
  const appointmentTool = canAppointment ? {
    type: 'function',
    function: {
      name: 'qx_owner_appointment',
      description: '仅当主人在 QQ 私聊中明确要求记录真实提醒或约定时，把这件事记入生活日程；' +
        '不要用于假设、玩笑、引用或转述。必须给出原话 quote。',
      parameters: {
        type: 'object', required: ['title', 'quote'], additionalProperties: false,
        properties: {
          title: { type: 'string', maxLength: 120 }, when: { type: 'string', maxLength: 80 },
          dueAt: { type: 'integer', minimum: 0 }, quote: { type: 'string', maxLength: 200 },
        },
      },
    },
  } : null;
  const tools = [
    ...noteTools,
    ...(appointmentTool ? [appointmentTool] : []),
    ...(semantic ? [{ type: 'function', function: semantic.tool }] : []),
    ...(readTool ? [readTool] : []),
    ...(lifeTool ? [lifeTool] : []),
  ];
  return { noteTools, readTool, lifeTool, appointmentTool, tools };
}

function toolGuard(result, { call, same, recall }, canSpend, needSpend = true) {
  return result.toolCalls.length === 1 && result.finish_reason !== 'length' && !!call.id && same() &&
    (!needSpend || canSpend()) && (!recall?.stillActive || recall.stillActive());
}

function finishToolReply(next, t, refs, current, requireText = false) {
  if (!current() || next.finish_reason === 'length' || next.toolCalls?.length) return done();
  const text = t.visibleText(next);
  if (requireText && !text) return done();
  return done({
    status: 'generated', text, modelVersion: t.modelVersion,
    context: t.receipt(next, mergeRefs(t.recall?.refs, refs)), recallCurrent: current,
  });
}

function privateHistory(voice, budgetTokens = QQ_HISTORY_DEFAULT_BUDGET, env) {
  const { rooms, owner, s, crossModel, pictureKey, shared, normal, lifeStamp } = env;
  const limit = Number.isFinite(budgetTokens) && budgetTokens > 0
    ? Math.floor(budgetTokens)
    : QQ_HISTORY_DEFAULT_BUDGET;
  const room = rooms.get('private:' + owner);
  const voiceId = digest(['qx', voice]);
  const same = digest(['qq-direct-dialogue-v2', s.approved, voiceId]);
  const suffix = ':' + digest(['qq-private-dialogue-v2', pictureKey(room.key), voiceId, shared]);
  const scoped = same + suffix;
  let allowedScopes = null;
  if (!crossModel) {
    const legacySameTrue = digest(['qq-direct-dialogue-v1', s.approved, voiceId, true]);
    const legacySameFalse = digest(['qq-direct-dialogue-v1', s.approved, voiceId, false]);
    allowedScopes = new Set([
      same, scoped, legacySameTrue, legacySameFalse, legacySameTrue + suffix, legacySameFalse + suffix,
    ]);
  }
  const candidates = [], receipts = [];
  for (const row of room.rows) {
    if (row.status !== 'sent' || row.recalled || !row.answer || !row.context) continue;
    if (row.id.startsWith('life:')) {
      if (row.context === lifeStamp(voiceId)) candidates.push(row);
      continue;
    }
    const saved = parseSavedContext(row.context);
    if (!saved) continue;
    const allowed = crossModel
      ? saved.scope.length === 129 && saved.scope.endsWith(suffix)
      : allowedScopes.has(saved.scope);
    if (!allowed) continue;
    if (saved.receipt) receipts.push(saved.receipt);
    if (saved.v !== 2 && saved.replay === false) continue;
    if (Array.isArray(saved.refs) && saved.refs.length &&
        typeof normal.recallRefsValid === 'function' && !normal.recallRefsValid(saved.refs)) continue;
    candidates.push(row);
  }
  return { scope: crossModel ? scoped : same, entries: selectBudgetedHistory(candidates, limit), receipts };
}

function buildTurnMessages({ voice, evidence, privateChat, history, selected, msg, room, recallTurn }, env) {
  const { normal, shared, ownerScope, s, organize, canSpend, owner } = env;
  const messages = [{ role: 'system', content: voice }];
  const recalled = evidence?.length ? memoryMessage(evidence) : null;
  if (recalled) messages.push(recalled);
  if (privateChat && shared && ownerScope && typeof normal.ownerRead === 'function') {
    const nowText = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(new Date());
    messages.push({
      role: 'system',
      content: `现在是 ${nowText}（QQ 私聊）。你和桌面是同一个千星，记忆、信件、日记和生活日程都互通。` +
        '需要查往事、信、日记或生活资料时按需调用 qx_read_owner_life；' +
        '千夏让你记提醒或约定时调用 qx_owner_appointment（带 title、when 和千夏原话 quote）。' +
        '直接像发 QQ 一样自然聊，少用报告腔和列表，别念系统字段名或工具参数。',
    });
  }
  const earlier = [];
  if (history) {
    for (const turn of history.entries) {
      if (!turn.id.startsWith('life:')) earlier.push({ role: 'user', content: turn.text });
      earlier.push({ role: 'assistant', content: turn.answer });
    }
    messages.push(...earlier);
    const background = modelBackground(dialogueModel(selected, history.receipts), msg.text);
    if (background) messages.push(background);
  }
  const mood = s.tide?.prompt(msg.tide);
  if (mood) messages.push({ role: 'system', content: mood });
  const canNote = privateChat && ownerScope && msg.peer === owner;
  const recent = room.rows.filter((row) => row.id !== msg.message && row.sender === owner &&
    !row.recalled && row.status === 'sent' && typeof row.text === 'string' && row.text)
    .slice(-2).map((row) => row.text);
  const semantic = canNote && canSpend()
    ? organize?.qqFrame({ key: recallTurn.scope, id: recallTurn.nativeId, text: msg.text, recent })
    : null;
  if (semantic) messages.push(semantic.prompt);
  messages.push({ role: 'user', content: msg.text });
  return { messages, recalled, earlier, mood, canNote, semantic };
}

async function dispatchLifeTool(result, t, env) {
  const { call, same, recall, recallTurn, msg, signal, messages, afterTool } = t;
  if (!toolGuard(result, t, env.canSpend)) return done();
  const args = parseArgs(call.arguments);
  if (!args) return done();
  let found;
  try {
    found = await env.normal.ownerRead(args, signal, { ...recallTurn, text: msg.text });
  } catch (error) {
    if (signal.aborted) throw error;
    found = { ok: false, error: '暂时无法读取，原件未改动' };
  }
  signal.throwIfAborted();
  const { stillActive, refs: toolRefs, ...content } = found;
  const current = () => same() && (!recall?.stillActive || recall.stillActive()) && (!stillActive || stillActive());
  if (!current()) return done();
  const next = await afterTool(result, call, content, [], messages);
  return finishToolReply(next, t, toolRefs, current, true);
}

async function dispatchRecallTool(result, t, env) {
  const { call, semantic, same, recall, recallTurn, signal, messages, afterTool } = t;
  if (!toolGuard(result, t, env.canSpend) || !recall.stillActive()) return done();
  const parsed = parseArgs(call.arguments);
  const request = parsed ? recallQuery(parsed) : null;
  const selected = request
    ? await env.normal.qqRecall(request.query, request.criteria, recallTurn, true, signal)
    : null;
  const current = () => recall.stillActive() && (!selected || selected.stillActive());
  const next = await afterTool(result, call, { 状态: selected ? '已查询' : '未查询', 记忆条目: selected?.items ?? [] }, [],
    messages.filter((message) => message !== semantic?.prompt));
  return finishToolReply(next, t, selected?.refs, () => same() && current());
}

async function dispatchSemanticTool(result, t, env) {
  const { call, semantic, same, recall, recallTurn, msg, signal, messages, recalled,
    afterTool, visibleText, receipt, modelVersion } = t;
  if (result.toolCalls.length !== 1 || result.finish_reason === 'length' || !call.id || !same()) return done();
  let status = 'pending', changed = false;
  try {
    ({ status, changed } = await semantic.apply(JSON.parse(call.arguments), signal));
  } catch {
    env.ctx.logger.warn('本条 QQ 原话已保留，记忆没有更新。');
  }
  signal.throwIfAborted();
  if (!same()) return done();
  const current = await env.normal.qqRecall(msg.text, undefined, recallTurn, false, signal);
  const text = visibleText(result);
  if (text && !changed && (!recall?.stillActive || recall.stillActive())) {
    return done({
      status: 'generated', text, modelVersion,
      context: receipt(result, mergeRefs(recall?.refs)), recallCurrent: recall?.stillActive,
    });
  }
  if (!env.hasBudget()) return done();
  const continuation = messages.filter((message) => message !== semantic.prompt && message !== recalled);
  if (current?.texts.length) continuation.splice(1, 0, memoryMessage(current.texts));
  const next = await afterTool(result, call, { status }, [], continuation);
  if (next.finish_reason === 'length' || next.toolCalls?.length) return done();
  return done({
    status: 'generated', text: visibleText(next), modelVersion,
    context: receipt(next, mergeRefs(current?.refs)), recallCurrent: current?.stillActive,
  });
}

async function dispatchThoughtTool(result, t, env) {
  const { call, semantic, noteTools, canNote, recall, messages, afterTool, visibleText, receipt, modelVersion } = t;
  if (!canNote || result.toolCalls.length !== 1 || call.name !== thoughtTool.name ||
      result.finish_reason === 'length') return done();
  const note = parseArgs(call.arguments);
  if (!note) return done();
  if (note.action !== 'list') return { done: false, note };
  if (!toolGuard(result, t, env.canSpend)) return done();
  const visible = env.normal.thoughts.ready(env.ownerScope);
  const next = await afterTool(result, call, { items: visible }, noteTools,
    messages.filter((message) => message !== semantic?.prompt));
  if (next.finish_reason === 'length') return done();
  let decision;
  if (next.toolCalls?.length) {
    const [update] = next.toolCalls;
    if (next.toolCalls.length !== 1 || update.name !== thoughtTool.name) return done();
    decision = parseArgs(update.arguments);
    const supplied = (id) => visible.some((entry) => entry.id === id);
    if (!supplied(decision?.id) || decision.action === 'list' || decision.action === 'add' ||
        (decision.action === 'merge' && !supplied(decision.mergeId))) return done();
  }
  const text = visibleText(next);
  return done({
    status: 'generated', text, note: decision, modelVersion,
    context: text ? receipt(next, mergeRefs(recall?.refs)) : null,
    recallCurrent: () => (!recall?.stillActive || recall.stillActive()) &&
      JSON.stringify(visible) === JSON.stringify(env.normal.thoughts.ready(env.ownerScope)),
  });
}

function executeAppointmentCall(call, msg, env) {
  const args = parseArgs(call.arguments);
  if (!args || !env.normal.world || msg.kind !== 'private' || msg.peer !== env.owner) {
    return { ok: false, error: '当前渠道不允许写入主人日程' };
  }
  const quote = typeof args.quote === 'string' && args.quote.length <= 200 ? args.quote.trim() : '';
  if (!quote || typeof msg.text !== 'string' || !msg.text.includes(quote)) {
    return { ok: false, error: '写入主人约定需要提供来自本轮主人原话的有效 quote' };
  }
  const title = typeof args.title === 'string' && args.title.length <= 120 ? args.title.trim() : '';
  if (!title) return { ok: false, error: '缺少有效日程标题' };
  const when = typeof args.when === 'string' && args.when.length <= 80 ? args.when.trim() : '';
  const snapshot = env.normal.world.snapshot?.();
  const worldNow = Number.isSafeInteger(snapshot?.now) ? snapshot.now : Date.now();
  const parsed = when ? readWhen(when, worldNow) : null;
  const isoTrimmed = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::00)?(?:\+08:00)?$/u.test(when) ? when.slice(0, 16) : when;
  const absoluteDueAt = isoTrimmed ? cstMinute(isoTrimmed) : null;
  const parsedDueAt = parsed && !parsed.rest ? parsed.dueAt : null;
  const dueAt = Number.isSafeInteger(args.dueAt) && args.dueAt >= 0 ? args.dueAt : (absoluteDueAt ?? parsedDueAt);
  if (!Number.isSafeInteger(dueAt) || dueAt < 0) {
    return { ok: false, error: '无法解析提醒时间，请确认明确日期与时刻' };
  }
  const roomKey = env.pictureKey('private:' + env.owner);
  const originRef = 'qq-' + createHash('sha256')
    .update(JSON.stringify([roomKey, msg.message])).digest('hex').slice(0, 48);
  const id = 'qq-appt-' + createHash('sha256')
    .update(JSON.stringify([originRef, title, dueAt])).digest('hex').slice(0, 40);
  env.normal.world.schedule({ id, title, dueAt, kind: 'appointment', source: 'owner', originRef });
  env.normal.world.tick();
  return { ok: true, id, title, dueAt };
}

async function dispatchAppointmentTool(result, t, env) {
  const { call, same, recall, msg, messages, afterTool } = t;
  if (!toolGuard(result, t, env.canSpend)) return done();
  const outcome = executeAppointmentCall(call, msg, env);
  const current = () => same() && (!recall?.stillActive || recall.stillActive());
  if (!current()) return done();
  const next = await afterTool(result, call, outcome, [], messages);
  return finishToolReply(next, t, [], current, true);
}

async function handleParallelToolCalls(result, t, env) {
  const { same, recall, recallTurn, msg, signal, messages, semantic, lifeTool, readTool, appointmentTool } = t;
  const calls = result.toolCalls;
  if (calls.length < 2 || calls.length > 4 || result.finish_reason === 'length' || !same() || !env.canSpend() ||
      (recall?.stillActive && !recall.stillActive()) || calls.some((c) => !c.id)) {
    return done();
  }
  const toolMessages = [];
  const collectedRefs = [];
  const activeChecks = [];
  for (const call of calls) {
    let payload = { ok: false, error: '当前渠道不支持该并发工具调用' };
    if (appointmentTool && call.name === appointmentTool.function.name) {
      payload = executeAppointmentCall(call, msg, env);
    } else if (semantic && call.name === semantic.tool.name) {
      try {
        const applied = await semantic.apply(JSON.parse(call.arguments), signal);
        payload = { status: applied?.status ?? 'pending' };
      } catch {
        env.ctx.logger.warn('本条 QQ 原话已保留，记忆没有更新。');
        payload = { status: 'pending' };
      }
    } else if (lifeTool && call.name === lifeTool.function.name) {
      const args = parseArgs(call.arguments);
      if (args) {
        try {
          const found = await env.normal.ownerRead(args, signal, { ...recallTurn, text: msg.text });
          const { stillActive, refs: toolRefs, ...content } = found;
          if (Array.isArray(toolRefs)) collectedRefs.push(...toolRefs);
          if (typeof stillActive === 'function') activeChecks.push(stillActive);
          payload = content;
        } catch (err) {
          if (signal.aborted) throw err;
          payload = { ok: false, error: '暂时无法读取，原件未改动' };
        }
      }
    } else if (readTool && call.name === readTool.function.name && (!recall?.stillActive || recall.stillActive())) {
      const parsed = parseArgs(call.arguments);
      const req = parsed ? recallQuery(parsed) : null;
      const selected = req ? await env.normal.qqRecall(req.query, req.criteria, recallTurn, true, signal) : null;
      if (selected?.refs) collectedRefs.push(...selected.refs);
      if (selected?.stillActive) activeChecks.push(selected.stillActive);
      payload = { 状态: selected ? '已查询' : '未查询', 记忆条目: selected?.items ?? [] };
    }
    signal.throwIfAborted();
    toolMessages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(payload) });
  }
  const current = () => same() && (!recall?.stillActive || recall.stillActive()) && activeChecks.every((fn) => fn());
  if (!current()) return done();
  const reasoning = result.reasoning_content;
  const next = await t.ask([
    ...messages.filter((m) => m !== semantic?.prompt),
    {
      role: 'assistant',
      content: result.text || null,
      tool_calls: calls.map((c) => ({
        id: c.id, type: 'function',
        function: { name: c.name, arguments: c.arguments },
        extra_content: c.extra_content,
      })),
      ...(typeof reasoning === 'string' ? { reasoning_content: reasoning } : {}),
    },
    ...toolMessages,
  ], []);
  return finishToolReply(next, t, collectedRefs, current, true);
}

const TOOL_DISPATCH = [
  [(t) => t.lifeTool?.function.name, dispatchLifeTool],
  [(t) => t.readTool?.function.name, dispatchRecallTool],
  [(t) => t.semantic?.tool.name, dispatchSemanticTool],
  [(t) => t.appointmentTool?.function.name, dispatchAppointmentTool],
  [(t) => (t.noteTools?.length ? thoughtTool.name : null), dispatchThoughtTool],
];

async function handleToolCall(result, t, env) {
  if (result.toolCalls.length > 1) return handleParallelToolCalls(result, t, env);
  const entry = TOOL_DISPATCH.find(([nameOf]) => nameOf(t) === t.call.name);
  return entry ? entry[1](result, t, env) : done();
}

async function runTurn(msg, env) {
  const { ctx, normal, roomOf, pictureKey, owner, shared, organize, control,
    currentModel, hasBudget, canSpend, s, publicVoice } = env;
  const room = roomOf(msg);
  const row = room.rows.find((entry) => entry.id === msg.message);
  if (!row || row.recalled || !hasBudget() || s.paused) return null;
  const privateChat = msg.kind === 'private';
  const signal = AbortSignal.any([control.signal, AbortSignal.timeout(45000)]);
  const voice = privateChat
    ? await readFile(process.env.QX_QQ_PERSONA, { encoding: 'utf8', signal })
    : '你是千星。' + publicVoice;
  const recallTurn = { scope: pictureKey(room.key), nativeId: msg.message };
  const recall = privateChat && shared
    ? await normal.qqRecall(msg.text, undefined, recallTurn, false, signal)
    : null;
  const evidence = recall?.texts ?? null;
  const active = !s.paused && hasBudget() ? currentModel(privateChat) : null;
  if (!active) return null;
  const { provider, version: modelVersion, selected } = active;
  if (privateChat) s.lastRecall = evidence !== null;
  const contextWindow = Number.isSafeInteger(provider?.context_window) && provider.context_window > 0
    ? provider.context_window
    : 8192;
  const historyBudget = Math.max(1200, Math.min(12000, Math.floor(contextWindow * 0.4)));
  const history = privateChat ? privateHistory(voice, historyBudget, env) : null;
  const receipt = (answer, refs = []) => history ? JSON.stringify({
    v: 2,
    scope: history.scope,
    ...(refs.length ? { refs } : {}),
    receipt: { ...selected, reported: answer.reported_model ?? null, at: Date.now() },
  }) : null;
  const { messages, recalled, earlier, mood, canNote, semantic } = buildTurnMessages({
    voice, evidence, privateChat, history, selected, msg, room, recallTurn,
  }, env);
  const canAppointment = privateChat && msg.peer === owner && !!normal.world && canSpend() && !s.paused;
  const { noteTools, readTool, lifeTool, appointmentTool, tools } = buildTools({
    canNote, canAppointment, shared, recall, canSpend, normal, semantic,
  });
  const same = () =>
    !s.paused && !row.recalled && currentModel(privateChat)?.version === modelVersion;

  const isThinkingModel = !!(provider?.parameters?.reasoning_effort || provider?.parameters?.thinking ||
    /^deepseek|glm-5/i.test(provider?.model ?? ''));
  // Don't choke thinking models on large windows; keep 480 cap only for narrow <=10k windows.
  const qqMaxTokens = (isThinkingModel && contextWindow > 10000)
    ? (contextWindow >= 32768 ? undefined : Math.min(8192, Math.max(2048, Math.floor(contextWindow * 0.25))))
    : 480;

  async function ask(input, callTools) {
    signal.throwIfAborted();
    if (s.remaining !== null) s.remaining--;
    const start = earlier.length ? input.indexOf(earlier[0]) : -1;
    const result = await ctx.llm.chat({
      provider,
      messages: input,
      tools: callTools,
      ...(start >= 0 ? { completedDialogue: [start, start + earlier.length] } : {}),
      tool_choice: callTools.length ? 'auto' : 'none',
      qxPromptChannel: privateChat ? 'qq-owner' : 'qq-group',
      privateTaskData: true,
      signal,
      ...(qqMaxTokens !== undefined ? { max_tokens: qqMaxTokens } : {}),
    });
    signal.throwIfAborted();
    return result;
  }

  const afterTool = (res, call, content, callTools, input = messages) => {
    const reasoning = res.reasoning_content;
    return ask([
      ...input,
      {
        role: 'assistant',
        content: res.text || null,
        tool_calls: [{
          id: call.id, type: 'function',
          function: { name: call.name, arguments: call.arguments },
          extra_content: call.extra_content,
        }],
        ...(typeof reasoning === 'string'
          ? { reasoning_content: reasoning }
          : {}),
      },
      { role: 'tool', tool_call_id: call.id, content: JSON.stringify(content) },
    ], callTools);
  };

  const stripLeakedProtocol = (text) => text
    .replace(/<[｜|]{1,3}\s*DSML\s*[｜|]{1,3}[\s\S]*?(?:<\/[｜|]{1,3}\s*DSML\s*[｜|]{1,3}[^>]*>|$)/giu, '')
    .replace(/<\|(?:tool_calls?_begin|tool_call|function_call|im_end|end_of_turn)[\s\S]*$/iu, '')
    .trim();
  const stripActions = mood && !s.tide?.actions;
  const visibleText = (value) => {
    const cleaned = stripLeakedProtocol(value.text?.trim() ?? '');
    return stripActions ? withoutActions(cleaned) : cleaned;
  };
  let result = await ask(messages, tools);
  let note;
  if (result.toolCalls?.length) {
    const handled = await handleToolCall(result, {
      call: result.toolCalls[0], lifeTool, readTool, appointmentTool, semantic, noteTools, canNote,
      same, recall, recallTurn, msg, signal, messages, recalled, ask, afterTool, visibleText, receipt, modelVersion,
    }, env);
    if (handled.done) return handled.value;
    note = handled.note;
  }
  let raw = stripLeakedProtocol(result.text?.trim() ?? '');
  // If model leaked pure protocol XML without structured tool_calls, retry once without tools.
  if (!raw && !note && result.text?.trim() && same() && canSpend()) {
    result = await ask(messages.filter((m) => m !== semantic?.prompt), []);
    raw = stripLeakedProtocol(result.text?.trim() ?? '');
  }
  if (!raw && !note) return null;
  const answer = stripActions ? withoutActions(raw) : raw;
  if (!answer && !note) return { status: 'actions_only' };
  if (answer.length > 1800) return null;
  // Keep visible dialogue continuous while tagging any recalled memory refs so
  // withdrawn/superseded memories are excluded from future history projections.
  return {
    status: 'generated', text: answer, note, modelVersion,
    context: receipt(result, mergeRefs(recall?.refs)),
    recallCurrent: evidence?.length ? recall.stillActive : undefined,
  };
}

export function createQQTurnRunner(env) {
  const runnerEnv = { ...env };
  return {
    privateHistory(voice, budgetTokens = QQ_HISTORY_DEFAULT_BUDGET) {
      return privateHistory(voice, budgetTokens, runnerEnv);
    },
    runTurn(msg) {
      return runTurn(msg, runnerEnv);
    },
  };
}

