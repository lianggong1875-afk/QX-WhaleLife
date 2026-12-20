
/** QQ private/group turn runner, history projection, and tool-call dispatch. */
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { quotePattern } from './migration/letter-access.mjs';
import { qqVisibleText } from './initiative.mjs';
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
const noVisibleReply = { status: 'no_visible_reply' };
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
        '不要用于假设、玩笑、引用或转述。quote 请完整抄录本轮请求，不能截取片段。',
      parameters: {
        type: 'object', required: ['title', 'quote'], additionalProperties: false,
        properties: {
          title: { type: 'string', maxLength: 120, description: '使用原话中的事项' }, when: { type: 'string', maxLength: 80 },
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
  const style = '在 QQ 上聊天，日常回一两句就好，想换个话头就换行。对方想听细节时再展开。';
  const messages = [{ role: 'system', content: voice }, { role: 'system', content: style }];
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
        '别念系统字段名或工具参数。',
    });
  }
  const earlier = [];
  if (history) {
    for (const turn of history.entries) {
      const answer = qqVisibleText(turn.answer);
      if (!answer) continue;
      if (!turn.id.startsWith('life:')) earlier.push({ role: 'user', content: turn.text });
      earlier.push({ role: 'assistant', content: answer });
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

async function readOwnerLifeTool(normal, call, signal, recallTurn) {
  const args = parseArgs(call.arguments);
  if (!args) return { ok: false, error: '生活资料查询参数无效。' };
  try {
    return await normal.ownerRead(args, signal, recallTurn);
  } catch (error) {
    if (signal.aborted) throw error;
    return { ok: false, error: '暂时无法读取，原件未改动' };
  }
}

async function applySemantic(semantic, call, signal, ctx) {
  try {
    return await semantic.apply(JSON.parse(call.arguments), signal);
  } catch {
    ctx.logger.warn('本条 QQ 原话已保留，记忆没有更新。');
    return { status: 'pending', changed: false };
  }
}

async function dispatchSemanticTool(result, t, env) {
  const { call, semantic, same, recall, recallTurn, msg, signal, messages, recalled,
    visibleText, receipt, modelVersion } = t;
  const { status, changed } = await applySemantic(semantic, call, signal, env.ctx);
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
  const next = await continueTools(t, result, [{ status }], [], continuation);
  if (next.finish_reason === 'length' || next.toolCalls?.length) return done();
  const answer = visibleText(next);
  if (!answer) return done(noVisibleReply);
  return done({
    status: 'generated', text: answer, modelVersion,
    context: receipt(next, mergeRefs(current?.refs)), recallCurrent: current?.stillActive,
  });
}

function executeAppointmentCall(call, msg, env) {
  const args = parseArgs(call.arguments);
  if (!args || !env.normal.world || msg.kind !== 'private' || msg.peer !== env.owner) {
    return { ok: false, error: '当前渠道不允许写入主人日程' };
  }
  const quote = typeof args.quote === 'string' && args.quote.length <= 200 ? args.quote.trim() : '';
  const request = msg.text.trim();
  const intent = quote.replace(quotePattern, ' ').trim();
  if (!quote || !request.startsWith(quote) || !/^[呀吧啊呢啦。！! ]*$/u.test(request.slice(quote.length))) {
    return { ok: false, error: '写入主人约定需要提供来自本轮主人原话的有效 quote' };
  }
  const title = typeof args.title === 'string' && args.title.length <= 120 ? args.title.trim() : '';
  if (!title || !intent.includes(title)) return { ok: false, error: '请提供本轮请求里要提醒的原事项' };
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

function continueTools(turn, result, replies, tools, messages) {
  const calls = result.toolCalls;
  return turn.ask([
    ...messages,
    {
      role: 'assistant',
      content: result.text || null,
      tool_calls: calls.map(call => ({
        id: call.id, type: 'function',
        function: { name: call.name, arguments: call.arguments },
        extra_content: call.extra_content,
      })),
      ...(typeof result.reasoning_content === 'string' ? { reasoning_content: result.reasoning_content } : {}),
    },
    ...replies.map((reply, i) => ({
      role: 'tool', tool_call_id: calls[i].id, content: JSON.stringify(reply),
    })),
  ], tools);
}

const readsThought = note => ['get', 'list', 'ready'].includes(note?.action);

async function toolResult(call, t, env) {
  const { normal } = env;
  const { signal, recallTurn } = t;
  if (t.canNote && call.name === thoughtTool.name) {
    const note = parseArgs(call.arguments);
    if (!readsThought(note)) return { ok: false, error: '请单独提交念头修改' };
    const read = () => normal.thoughts.read(env.ownerScope, note, { privateText: false });
    const data = read();
    const snapshot = JSON.stringify(data);
    return { ...data, stillActive: () => JSON.stringify(read()) === snapshot };
  }
  if (call.name === t.appointmentTool?.function.name) return executeAppointmentCall(call, t.msg, env);
  if (call.name === t.semantic?.tool.name) {
    const { status } = await applySemantic(t.semantic, call, signal, env.ctx);
    return { status };
  }
  if (call.name === t.lifeTool?.function.name) return readOwnerLifeTool(normal, call, signal, recallTurn);
  if (call.name === t.readTool?.function.name) {
    const args = parseArgs(call.arguments);
    const req = args && recallQuery(args);
    const result = req && await normal.qqRecall(req.query, req.criteria, recallTurn, true, signal);
    return {
      状态: result ? '已查询' : '未查询', 记忆条目: result?.items ?? [],
      refs: result?.refs, stillActive: result?.stillActive,
    };
  }
}

async function handleToolCall(result, t, env) {
  const { same, recall, signal, messages, semantic } = t;
  const calls = result.toolCalls;
  const single = calls.length === 1;
  if (calls.length > 4 || result.finish_reason === 'length' || !same() ||
      calls.some(call => !call.id || !t.tools.some(tool => tool.function.name === call.name))) return done();
  if (single && t.call.name === semantic?.tool.name) return dispatchSemanticTool(result, t, env);

  const isThought = call => t.canNote && call.name === thoughtTool.name;
  if (single && isThought(t.call)) {
    const note = parseArgs(t.call.arguments);
    if (note && !readsThought(note)) return { done: false, note };
  }
  if (!env.canSpend()) return done();
  const replies = [];
  const collectedRefs = [];
  const checks = recall?.stillActive ? [recall.stillActive] : [];
  const current = () => same() && checks.every(check => check());
  for (const call of calls) {
    if (!current()) return done();
    const { refs, stillActive, ...data } = await toolResult(call, t, env);
    signal.throwIfAborted();
    if (refs) collectedRefs.push(...refs);
    if (stillActive) checks.push(stillActive);
    replies.push(data);
  }
  if (!current()) return done();
  const visible = single && isThought(t.call)
    ? replies[0].items ?? (replies[0].item ? [replies[0].item] : []) : null;
  const next = await continueTools(t, result, replies, visible ? t.noteTools : [],
    messages.filter(message => message !== semantic?.prompt));
  if (!current() || next.finish_reason === 'length') return done();
  let note;
  if (next.toolCalls?.length) {
    const [update] = next.toolCalls;
    if (!visible || next.toolCalls.length !== 1 || !isThought(update)) return done();
    note = parseArgs(update.arguments);
    const supplied = id => visible.some(item => item.id === id);
    if (!supplied(note?.id) || readsThought(note) || note.action === 'add' ||
        (note.action === 'merge' && !supplied(note.mergeId))) return done();
  }
  const text = t.visibleText(next);
  if (!text && !note) return done(noVisibleReply);
  return done({
    status: 'generated', text, note, modelVersion: t.modelVersion,
    context: text ? t.receipt(next, mergeRefs(recall?.refs, collectedRefs)) : null,
    recallCurrent: current,
  });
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
  const recallTurn = { scope: pictureKey(room.key), nativeId: msg.message, text: msg.text };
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

  const stripActions = mood && !s.tide?.actions;
  const visibleText = value => stripActions ? withoutActions(value.text) : value.text;

  async function ask(input, callTools, retry = true) {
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
    const text = qqVisibleText(result.text ?? '');
    const completed = !result.finish_reason || result.finish_reason === 'stop';
    if (retry && completed && !result.toolCalls?.length && !visibleText({ text }) && same() && hasBudget()) {
      const replyOnly = input.filter(message => message !== semantic?.prompt);
      const userTurn = replyOnly.findLastIndex(message => message.role === 'user');
      replyOnly.splice(userTurn, 0, {
        role: 'system',
        content: '刚才没有可发送的正文。现在请直接用自然语言回答，不要输出工具调用标记或动作旁白。已有工具结果就按结果如实回答。',
      });
      return ask(replyOnly, [], false);
    }
    return { ...result, text };
  }

  const result = await ask(messages, tools);
  let note;
  if (result.toolCalls?.length) {
    const handled = await handleToolCall(result, {
      call: result.toolCalls[0], tools, lifeTool, readTool, appointmentTool, semantic, noteTools, canNote,
      same, recall, recallTurn, msg, signal, messages, recalled, ask, visibleText, receipt, modelVersion,
    }, env);
    if (handled.done) return handled.value;
    note = handled.note;
  }
  if (!result.text && !note) {
    return !result.finish_reason || result.finish_reason === 'stop' ? noVisibleReply : null;
  }
  const answer = visibleText(result);
  if (!answer && !note) return { status: 'actions_only' };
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
