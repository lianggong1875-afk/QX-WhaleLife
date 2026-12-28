
/** QQ private/group turn runner, history projection, and tool-call dispatch. */
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { quotePattern } from './migration/letter-access.mjs';
import { qqVisibleText } from './onebot.mjs';
import { thoughtTool } from './thoughts.mjs';
import { recallQuery, recallSchema } from './migration/recall.mjs';
import { withoutActions } from './qq-tide.mjs';
import { modelBackground, dialogueModel } from './continuity/dialogue-model.mjs';
import { estimatedReferenceTokens } from './memory/core/select.mjs';
import { commitQQAppointment, resolveQQAppointment, ownerAppointmentTool } from './chat-appointments.mjs';

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stableVoiceId = digest(['qx', 'stable']);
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

const done = (value = null, { local = false } = {}) => ({ done: true, value, local });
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
          page: recallSchema.properties.page, offset: { type: 'integer', minimum: 0, maximum: 4096 },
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
  const appointmentTool = canAppointment ? { type: 'function', function: ownerAppointmentTool } : null;
  const tools = [
    ...noteTools,
    ...(appointmentTool ? [appointmentTool] : []),
    ...(semantic ? [{ type: 'function', function: semantic.tool }] : []),
    ...(readTool ? [readTool] : []),
    ...(lifeTool ? [lifeTool] : []),
  ];
  return { noteTools, readTool, lifeTool, appointmentTool, tools };
}

function storeDialogueContext(scope, replay, refs = [], receipt, calendar) {
  return JSON.stringify({ v: 3, scope, replay, ...(refs.length ? { refs } : {}), receipt, calendar });
}

// A standalone attachment has a receipt but no conversation turn of its own.
function receivedMedia(row, prior) {
  if (row.media) return row.media;
  if (prior?.status === 'observed' && !prior.text && !prior.recalled) return prior.media;
}

function privateHistory(voice, limit, receiver, env, shareAllowed, upgrades) {
  const { normal, rooms, owner, s, crossModel, pictureKey, shared, lifeStamp } = env;
  const room = rooms.get('private:' + owner);
  const legacyVoiceId = digest(['qx', voice]);
  const voiceIds = stableVoiceId === legacyVoiceId ? [stableVoiceId] : [stableVoiceId, legacyVoiceId];
  const sameOf = id => digest(['qq-direct-dialogue-v2', s.approved, id]);
  const legacyOf = (id, enabled) => digest(['qq-direct-dialogue-v1', s.approved, id, enabled]);
  const suffixOf = (id, enabled) => ':' + digest(['qq-private-dialogue-v2', pictureKey(room.key), id, enabled]);
  const same = sameOf(stableVoiceId);
  const open = suffixOf(stableVoiceId, true);
  const closed = suffixOf(stableVoiceId, false);
  const scope = crossModel ? same + (shared ? open : closed) : same;
  if (!limit) return { scope, entries: [], receipts: [] };
  const currentLife = lifeStamp(stableVoiceId);
  const oldLife = lifeStamp(legacyVoiceId);
  const sameModel = new Set(voiceIds.flatMap(id => [sameOf(id), legacyOf(id, true), legacyOf(id, false)]));
  const validTails = new Set(voiceIds.flatMap(id => [suffixOf(id, true), suffixOf(id, false)]));
  const closedTails = new Set(voiceIds.map(id => suffixOf(id, false)));
  const unshared = new Set(voiceIds.flatMap(id => [
    legacyOf(id, false),
    sameOf(id) + suffixOf(id, false),
    legacyOf(id, false) + suffixOf(id, false),
  ]));
  // Only migrate an exact match for this model, room and sharing mode.
  const oldScope = sameOf(legacyVoiceId) + (crossModel ? suffixOf(legacyVoiceId, shared) : '');
  const candidates = [], receipts = [];
  for (const [index, row] of room.rows.entries()) {
    if (row.status !== 'sent' || row.recalled || !row.context) continue;
    if (row.id.startsWith('life:')) {
      const answer = qqVisibleText(row.answer ?? '');
      if (row.context !== currentLife && row.context !== oldLife) continue;
      if (row.context !== currentLife) upgrades?.push({ row, next: currentLife });
      if (answer) candidates.push({ ...row, answer });
      continue;
    }
    const saved = parseSavedContext(row.context);
    if (!saved) continue;
    const stem = saved.scope.slice(0, 64);
    const tail = saved.scope.slice(64);
    if (tail && !validTails.has(tail)) continue;
    // A conversation grant cannot turn an earlier same-model-only turn
    // into material that a subsequent model may inherit.
    if (crossModel && !tail) continue;
    if (!sameModel.has(stem) && !(crossModel && receiver && saved.receipt?.receiver === receiver)) continue;
    if (upgrades && (saved.v === 2 || saved.v === 3) && oldScope !== scope && saved.scope === oldScope) {
      upgrades.push({ row, next: JSON.stringify({ ...saved, scope }) });
    }
    if (saved.receipt) receipts.push(saved.receipt);
    // V1/V2 did not track all private tool sources. With no proof of
    // a plain answer, keep the owner's words but not the old assistant text.
    const refs = saved.refs ?? [];
    const replay = saved.v === 3
      ? (refs.length ? shareAllowed && normal.recallRefsValid(refs) : saved.replay === true)
      : saved.replay !== false && !refs.length && (closedTails.has(tail) || unshared.has(saved.scope));
    const answer = replay ? qqVisibleText(row.answer ?? '') : '';
    if (row.text || answer) candidates.push({
      ...row, media: receivedMedia(row, room.rows[index - 1]), answer, refs: answer ? refs : [],
    });
  }
  return { scope, entries: selectBudgetedHistory(candidates, limit), receipts };
}

function buildTurnMessages({ voice, evidence, ownerChat, canAppointment, history, selected,
  msg, receivedAt, recallTurn, calendar, receivedMediaType }, env) {
  const { shared, s, organize, canSpend } = env;
  const messages = [{ role: 'system', content: voice }];
  const recalled = evidence?.length ? memoryMessage(evidence) : null;
  if (recalled) messages.push(recalled);
  const earlier = [], earlierRefs = new Map();
  if (history) {
    for (const turn of history.entries) {
      if (!turn.id.startsWith('life:') && turn.text) earlier.push({ role: 'user', content: turn.text });
      if (turn.answer) {
        const answer = { role: 'assistant', content: turn.answer };
        earlier.push(answer);
        if (turn.refs?.length) earlierRefs.set(answer, turn.refs);
      }
    }
    messages.push(...earlier);
    const background = modelBackground(dialogueModel(selected, history.receipts), msg.text);
    if (background) messages.push(background);
  }
  const mood = s.tide?.prompt(msg.tide);
  if (mood) messages.push({ role: 'system', content: mood });
  if (canAppointment) {
    const received = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short',
    }).format(new Date(receivedAt));
    messages.push({ role: 'system', content: '收到这条消息的北京时间：' + received + '。' });
    if (calendar) {
      const operation = { create: '新增', reschedule: '改期', cancel: '取消' }[calendar.action];
      messages.push({ role: 'system', content: '刚才追问的是一项日程的' + operation +
        '。只有主人这句确实在选时间或序号时，才把选项原话放进 choice。' });
    }
  }
  // Semantic recent uses the same authorized projection as dialogue history.
  const recent = history?.entries.filter(turn => turn.text).slice(-2).map(turn => turn.text);
  const semantic = ownerChat && canSpend() && shared
    ? organize?.qqFrame({ key: recallTurn.scope, id: recallTurn.nativeId, text: msg.text, recent })
    : null;
  if (semantic) messages.push(semantic.prompt);
  const media = receivedMediaType || history?.entries.findLast(turn => turn.media)?.media;
  if (media) {
    const kind = media === 'image' ? '图片' : media === 'file' ? '文件' : '图片和文件';
    const when = receivedMediaType ? '这次' : '此前';
    messages.push({ role: 'system', content: 'QQ 收件记录：' + when + '的' + kind +
      '已到达 QQ，未下载内容。附件已收到，画面不可见。' });
  }
  messages.push({ role: 'user', content: msg.text });
  return { messages, recalled, earlier, earlierRefs, mood, semantic };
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

function stopped(turn, reason) {
  turn.msg.display.reason = reason;
  return done();
}

function semanticReply(result, turn, applied) {
  const { recall, receipt, modelVersion } = turn;
  if (applied.scheduleUnchanged) return done({
    status: 'generated', text: '实际日程没改动。你要改哪天几点的那项？',
    modelVersion, context: receipt(result, recall?.refs),
  }, { local: true });
  const text = turn.visibleText(result);
  if (text && !applied.changed && (!recall?.stillActive || recall.stillActive())) {
    return done({
      status: 'generated', text, modelVersion,
      context: receipt(result, recall?.refs),
      recallCurrent: recall?.stillActive,
    });
  }
}

function appointmentCall(call, turn, env) {
  const { world } = env.normal;
  const { msg, recallTurn, receivedAt, calendar } = turn;
  const source = {
    key: recallTurn.scope, id: msg.message, text: msg.text, at: receivedAt,
    unquoted: msg.text.replace(quotePattern, '\u0000'),
  };
  try {
    const resolved = resolveQQAppointment(world, source, parseArgs(call.arguments), calendar);
    if (!resolved.command) return resolved;
    return commitQQAppointment(world, resolved.command, source, env.organize,
      message => env.ctx.logger.warn(message));
  } catch {
    env.ctx.logger.warn('QQ 日程核对失败。');
    return { ok: false, error: '没能核对日程，这次没有改动。' };
  }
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

async function toolResult(call, t, env, semanticStatus) {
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
  if (call.name === t.semantic?.tool.name) {
    return { status: semanticStatus };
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

function appointmentReply(receipt) {
  if (!receipt.ok) return receipt.error;
  if (receipt.action === 'cancel') return '已取消「' + receipt.title + '」。';
  const verb = receipt.action === 'reschedule' ? '已改期' : '已记下';
  return verb + '「' + receipt.title + '」：' + receipt.时间 + '（北京时间）。';
}

async function handleToolCall(result, t, env) {
  const { same, recall, signal, messages, semantic } = t;
  const calls = result.toolCalls;
  const single = calls.length === 1;
  if (!same()) return stopped(t, 'turn_changed');
  if (result.finish_reason === 'length') return stopped(t, 'output_limit');
  if (calls.length > 4 || calls.some(call => !call.id || !t.tools.some(tool => tool.function.name === call.name))) {
    return stopped(t, 'invalid_tool');
  }
  const semanticOnly = single && t.call.name === semantic?.tool.name;

  const isThought = call => t.canNote && call.name === thoughtTool.name;
  if (single && isThought(t.call)) {
    const note = parseArgs(t.call.arguments);
    if (note && !readsThought(note)) return { done: false, note };
  }
  let checks = recall?.stillActive ? [recall.stillActive] : [];
  const current = () => same() && checks.every(check => check());
  if (!semanticOnly && !current()) return stopped(t, 'turn_changed');

  const appointments = calls.filter(call => call.name === t.appointmentTool?.function.name);
  if (appointments.length) {
    const appointment = appointments.length === 1
      ? appointmentCall(appointments[0], t, env)
      : { ok: false, error: '这条消息里有多项日程改动，刚才没有执行。你想先办哪一项？' };
    let companionsSkipped = false;
    for (const call of calls) {
      if (call.name === t.semantic?.tool.name) {
        await applySemantic(t.semantic, call, signal, env.ctx);
      } else if (!appointments.includes(call)) companionsSkipped = true;
    }
    signal.throwIfAborted();
    if (!same()) return stopped(t, 'turn_changed');
    return done({
      status: 'generated',
      text: (companionsSkipped ? '这轮没有运行其他查询，请分开问。' : '') + appointmentReply(appointment),
      modelVersion: t.modelVersion,
      context: t.receipt(result, recall?.refs, appointment.ok || !!appointment.calendar, appointment.calendar),
    }, { local: true });
  }

  if (!semanticOnly && !env.hasBudget()) return stopped(t, 'budget_exhausted');
  const semanticReplies = new Map();
  let semanticChanged = false;
  for (const call of calls) {
    if (call.name !== semantic?.tool.name) continue;
    const applied = await applySemantic(semantic, call, signal, env.ctx);
    semanticReplies.set(call, applied.status);
    semanticChanged ||= !!applied.changed;
    signal.throwIfAborted();
    if (!same()) return stopped(t, 'turn_changed');
    if (semanticOnly) {
      const direct = semanticReply(result, t, applied);
      if (direct) return direct;
      if (!env.hasBudget()) return stopped(t, 'budget_exhausted');
    }
  }
  let activeRecall = recall;
  const refreshed = semanticOnly || (semanticChanged && recall?.stillActive && !recall.stillActive());
  if (refreshed) {
    activeRecall = env.shared
      ? await env.normal.qqRecall(t.msg.text, undefined, t.recallTurn, false, signal) : null;
    signal.throwIfAborted();
    if (!same()) return stopped(t, 'turn_changed');
    checks = activeRecall?.stillActive ? [activeRecall.stillActive] : [];
  }
  const replies = [];
  const collectedRefs = [];
  let privateToolData = false;
  for (const call of calls) {
    if (!current()) return stopped(t, 'turn_changed');
    const { refs, stillActive, ...data } = await toolResult(call, t, env, semanticReplies.get(call));
    signal.throwIfAborted();
    if (refs) collectedRefs.push(...refs);
    privateToolData ||= call.name === t.lifeTool?.function.name && data.ok === true &&
      (!refs || !!data.items?.length && !refs.length);
    if (stillActive) checks.push(stillActive);
    replies.push(data);
  }
  if (!current()) return stopped(t, 'turn_changed');
  const visible = single && isThought(t.call)
    ? replies[0].items ?? (replies[0].item ? [replies[0].item] : []) : null;
  if (refreshed) {
    if (activeRecall?.refs) collectedRefs.push(...activeRecall.refs);
    privateToolData ||= !!activeRecall?.texts?.length && !activeRecall.refs?.length;
  }
  const thread = refreshed
    ? messages.filter(message => message !== semantic?.prompt && message !== t.recalled)
    : messages.filter(message => message !== semantic?.prompt);
  if (refreshed && activeRecall?.texts?.length) thread.splice(1, 0, memoryMessage(activeRecall.texts));
  const next = await continueTools(t, result, replies, visible ? t.noteTools : [], thread);
  if (!current()) return stopped(t, 'turn_changed');
  if (next.finish_reason === 'length') return stopped(t, 'output_limit');
  let note;
  if (next.toolCalls?.length) {
    const [update] = next.toolCalls;
    if (!visible || next.toolCalls.length !== 1 || !isThought(update)) return stopped(t, 'invalid_tool');
    note = parseArgs(update.arguments);
    const supplied = id => visible.some(item => item.id === id);
    if (!supplied(note?.id) || readsThought(note) || note.action === 'add' ||
        (note.action === 'merge' && !supplied(note.mergeId))) return stopped(t, 'invalid_tool');
  }
  const text = t.visibleText(next);
  if (!text && !note) {
    if (next.finish_reason && next.finish_reason !== 'stop') return stopped(t, 'model_stopped');
    return done(noVisibleReply);
  }
  return done({
    status: 'generated', text, note, modelVersion: t.modelVersion,
    context: text ? t.receipt(next, mergeRefs(recall?.refs, collectedRefs), privateToolData) : null,
    recallCurrent: current,
  });
}

async function runTurn(msg, env) {
  const { ctx, normal, roomOf, pictureKey, owner, organize, control,
    currentModel, hasBudget, canSpend, s, publicVoice } = env;
  const room = roomOf(msg);
  const display = msg.display ??= {};
  const row = room.rows.find((entry) => entry.id === msg.message);
  if (!row || row.recalled || s.paused) {
    display.reason = s.paused ? 'paused' : 'turn_changed';
    return null;
  }
  const privateChat = msg.kind === 'private';
  const directReceipt = msg.appointment ? {
    status: 'generated', text: appointmentReply(msg.appointment), modelVersion: currentModel(privateChat)?.version,
  } : null;
  if (!hasBudget()) {
    if (!directReceipt) display.reason = 'budget_exhausted';
    return directReceipt;
  }
  // Let the provider handle its configured timeout and the caller cancel the turn.
  const signal = control.signal;
  const voice = privateChat
    ? await readFile(process.env.QX_QQ_PERSONA, { encoding: 'utf8', signal })
    : '你是千星。' + publicVoice;
  const recallTurn = { scope: pictureKey(room.key), nativeId: msg.message, text: msg.text };
  const ownerChat = privateChat && env.ownerScope && msg.peer === owner;
  if (directReceipt) {
    const { scope } = privateHistory(voice, 0, null, env);
    return { ...directReceipt, context: storeDialogueContext(scope, true) };
  }
  const receivedAt = row.at ?? msg.at;
  const shared = ownerChat && env.shared;
  const shareAllowed = shared && await normal.qqShareAllowed(signal);
  const recall = shareAllowed
    ? await normal.qqRecall(msg.text, undefined, recallTurn, false, signal)
    : null;
  const evidence = recall?.texts ?? null;
  const active = !s.paused ? currentModel(privateChat) : null;
  if (!active || !hasBudget()) {
    display.reason = s.paused ? 'paused' : active ? 'budget_exhausted' : 'model_unavailable';
    return null;
  }
  const { provider, version: modelVersion, selected } = active;
  if (privateChat) s.lastRecall = evidence !== null;
  const contextWindow = Number.isSafeInteger(provider?.context_window) && provider.context_window > 0
    ? provider.context_window
    : 8192;
  const historyBudget = Math.max(1200, Math.min(12000, Math.floor(contextWindow * 0.4)));
  const upgrades = [];
  const history = ownerChat ? privateHistory(voice, historyBudget, selected.receiver, env, shareAllowed, upgrades) : null;
  if (upgrades.length && env.upgradeContexts) {
    try {
      for (const { row, next } of env.upgradeContexts(owner, upgrades)) row.context = next;
    } catch {
      ctx.logger.warn('旧 QQ 会话标识更新失败，本轮仍使用原记录。');
    }
  }
  const canAppointment = ownerChat && !!normal.world;
  // Only a delivered question on the preceding trusted owner turn can carry a pending choice.
  const previous = room.rows.slice(0, room.rows.indexOf(row)).findLast(turn => !turn.id.startsWith('life:'));
  const previousInHistory = previous && previous.id === history?.entries.at(-1)?.id;
  const receivedMediaType = ownerChat ? receivedMedia(row, previous) : msg.media;
  const calendar = canAppointment && previousInHistory && previous.context
    ? parseSavedContext(previous.context)?.calendar : null;
  const { messages, recalled, earlier, earlierRefs, mood, semantic } = buildTurnMessages({
    voice, evidence, ownerChat, canAppointment, history, selected, msg, receivedAt, recallTurn, calendar, receivedMediaType,
  }, { ...env, shared, organize: shareAllowed ? organize : null });
  let lastHistoryRefs = [];
  function receipt(answer, refs = [], privateToolData = false, calendar) {
    if (!history) return null;
    const trackable = !privateToolData && (!recalled || !!recall?.refs?.length);
    // Record only memory refs directly recalled/read in this turn; never snowball
    // prior turns' refs or mutable semantic-organizer candidates into future turns.
    const sources = trackable ? mergeRefs(refs) : [];
    // Older loaders honor replay:false but cannot check the current sharing switch.
    return storeDialogueContext(history.scope, trackable && !sources.length, sources, {
      ...selected, reported: answer.reported_model ?? null, at: Date.now(),
    }, calendar);
  }
  const { noteTools, readTool, lifeTool, appointmentTool, tools } = buildTools({
    canNote: ownerChat, canAppointment, shared, recall, canSpend, normal, semantic,
  });
  const same = () =>
    !s.paused && !row.recalled && currentModel(privateChat)?.version === modelVersion;

  const isThinkingModel = !!(provider?.parameters?.reasoning_effort || provider?.parameters?.thinking ||
    /deepseek|glm-5|gemini-2\.5|gemini-3/i.test(provider?.model ?? ''));
  // Don't choke thinking models on large windows; keep 480 cap only for narrow <=10k windows.
  const qqMaxTokens = (isThinkingModel && contextWindow > 10000)
    ? (contextWindow >= 32768 ? undefined : Math.min(8192, Math.max(2048, Math.floor(contextWindow * 0.25))))
    : 480;

  const stripActions = mood && !s.tide?.actions;
  const visibleText = value => stripActions ? withoutActions(value.text) : value.text;

  async function ask(input, callTools, retry = true) {
    signal.throwIfAborted();
    if (s.remaining !== null) s.remaining--;
    // A memory can be withdrawn while a tool round is running. Re-project
    // only the marked assistant messages that are about to be sent again.
    const wire = input.filter(message => !earlierRefs.has(message) || normal.recallRefsValid(earlierRefs.get(message)));
    const toolsFinished = input.at(-1)?.role === 'tool' && !callTools.length;
    if (toolsFinished) {
      wire.push({
        role: 'system',
        content: retry
          ? '本轮工具已结束。根据已有结果直接回复对方。查不到的部分如实说，不再发起调用。'
          : '刚才没有可发送的正文。请只用普通聊天文字回复，不输出工具标记。没有更多查询结果。',
      });
    }
    const historyOnWire = earlier.filter(message => wire.includes(message));
    lastHistoryRefs = mergeRefs(...historyOnWire.map(message => earlierRefs.get(message)));
    const start = wire.indexOf(historyOnWire[0]);
    const result = await ctx.llm.chat({
      provider,
      messages: wire,
      tools: callTools,
      ...(start >= 0 ? { completedDialogue: [start, start + historyOnWire.length] } : {}),
      tool_choice: callTools.length ? 'auto' : 'none',
      qxPromptChannel: privateChat ? 'qq-owner' : 'qq-group',
      privateTaskData: true,
      signal,
      ...(qqMaxTokens !== undefined ? { max_tokens: qqMaxTokens } : {}),
    });
    signal.throwIfAborted();
    const text = qqVisibleText(result.text ?? '');
    const completed = !result.finish_reason || result.finish_reason === 'stop';
    const emptyReply = completed && !result.toolCalls?.length && !visibleText({ text });
    const unexpectedCall = toolsFinished &&
      result.toolCalls?.length && result.finish_reason !== 'length';
    if (retry && (emptyReply || unexpectedCall) && same() && hasBudget()) {
      const replyOnly = input.filter(message => message !== semantic?.prompt);
      if (toolsFinished) return ask(replyOnly, [], false);
      const userTurn = replyOnly.findLastIndex(message => message.role === 'user');
      replyOnly.splice(userTurn, 0, {
        role: 'system',
        content: '刚才没有可发送的正文。现在请直接用自然语言回答，不要输出工具调用标记或动作旁白。已有工具结果就按结果如实回答。',
      });
      return ask(replyOnly, [], false);
    }
    if (!result.toolCalls?.length && !text) display.reason = result.text?.trim() ? 'protocol_only' : 'empty_body';
    return { ...result, text };
  }

  const withCurrentHistory = result => {
    if (!result || !lastHistoryRefs.length) return result;
    const { recallCurrent } = result;
    return { ...result, recallCurrent: () => (!recallCurrent || recallCurrent()) &&
      normal.recallRefsValid(lastHistoryRefs) };
  };
  const result = await ask(messages, tools);
  let note;
  if (result.toolCalls?.length) {
    const handled = await handleToolCall(result, {
      call: result.toolCalls[0], tools, lifeTool, readTool, appointmentTool, semantic, noteTools, canNote: ownerChat,
      same, recall, recallTurn, msg, receivedAt, calendar, signal, messages,
      recalled, ask, visibleText, receipt, modelVersion,
    }, { ...env, shared });
    if (handled.done) return handled.local ? handled.value : withCurrentHistory(handled.value);
    note = handled.note;
  }
  if (!result.text && !note) {
    if (!result.finish_reason || result.finish_reason === 'stop') return noVisibleReply;
    display.reason = result.finish_reason === 'length' ? 'output_limit' : 'model_stopped';
    return null;
  }
  const answer = visibleText(result);
  if (!answer && !note) return { status: 'actions_only' };
  return withCurrentHistory({
    status: 'generated', text: answer, note, modelVersion,
    context: receipt(result, recall?.refs),
    recallCurrent: evidence?.length ? recall.stillActive : undefined,
  });
}

export function createQQContactTarget(rt) {
  if (!rt.ownerScope || !rt.currentModel()) return null;
  const version = rt.s.approved;
  const unchanged = () => { const model = rt.currentModel(); return model?.version === version ? model?.provider : null; };
  const target = rt.client.ownerTarget();
  if (!target) return null;
  let reserved = false;
  return {
    scope: rt.ownerScope, audience: rt.audience, connection: rt.connection, verify: target.verify,
    signal: rt.control.signal,
    unavailable: () => {
      if (!target.available()) return 'busy';
      if (rt.s.paused) return 'paused';
      if (!reserved && !rt.hasBudget()) return 'limit';
      if (!unchanged()) return 'changed';
      return null;
    },
    reserve() {
      const provider = target.available() && rt.hasBudget() && !rt.s.paused ? unchanged() : null;
      if (provider) { if (rt.s.remaining !== null) rt.s.remaining--; reserved = true; }
      return provider;
    },
    deliver(turn, text, submit) {
      return target.send(turn, text, rt.lifeStamp(stableVoiceId), () => unchanged() && submit());
    },
  };
}

export function createQQTurnRunner(env) {
  const runnerEnv = { ...env };
  return {
    privateHistory(voice, receiver) {
      return privateHistory(voice, QQ_HISTORY_DEFAULT_BUDGET, receiver, runnerEnv);
    },
    runTurn(msg) {
      return runTurn(msg, runnerEnv);
    },
  };
}
