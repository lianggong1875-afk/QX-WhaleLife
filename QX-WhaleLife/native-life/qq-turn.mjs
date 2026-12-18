/** QQ private/group turn runner, history projection, and tool-call dispatch. */
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { thoughtTool } from './thoughts.mjs';
import { recallQuery, recallSchema } from './migration/recall.mjs';
import { withoutActions } from './qq-tide.mjs';
import { modelBackground, dialogueModel } from './continuity/dialogue-model.mjs';
import { estimatedReferenceTokens } from './memory/core/select.mjs';
import { cstMinute, readWhen } from './chat-appointments.mjs';

const digest = (value) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const memoryMessage = (texts) => ({
  role: 'system',
  content: '相关往事（仅供参考）：\n' + texts.join('\n'),
});

// Keep recent QQ dialogue within a bounded token budget instead of an arbitrary 3-turn cap.
const QQ_HISTORY_DEFAULT_BUDGET = 3000;
const QQ_HISTORY_MAX_TURNS = 40;

function clipToTokens(text, maxTokens) {
  if (typeof text !== 'string' || !text || maxTokens <= 1) return '';
  if (estimatedReferenceTokens(text) <= maxTokens) return text;
  const chars = [...text];
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (estimatedReferenceTokens(chars.slice(0, mid).join('') + '…') <= maxTokens) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? chars.slice(0, lo).join('') + '…' : '';
}

function projectClippedTurn(turn, limit, isLife, userCost, ansCost) {
  const avail = Math.max(0, limit - 8);
  if (avail < 4) return null;
  const ansCap = Math.min(
    ansCost,
    Math.max(Math.floor(avail / 2), avail - userCost)
  );
  const userCap = Math.max(0, avail - ansCap);
  const clippedText = isLife ? turn.text : clipToTokens(turn.text, userCap);
  const clippedAnswer = clipToTokens(turn.answer, ansCap);
  if (!clippedAnswer && (isLife || !clippedText)) return null;
  return { ...turn, text: clippedText, answer: clippedAnswer };
}

function selectBudgetedHistory(candidates, limit) {
  const selected = [];
  let usedTokens = 0;
  for (
    let index = candidates.length - 1;
    index >= 0 && selected.length < QQ_HISTORY_MAX_TURNS;
    index--
  ) {
    const turn = candidates[index];
    const isLife = turn.id.startsWith('life:');
    const userCost = isLife ? 0 : estimatedReferenceTokens(turn.text);
    const ansCost = estimatedReferenceTokens(turn.answer);
    const cost = userCost + ansCost + 8;
    if (usedTokens + cost <= limit) {
      usedTokens += cost;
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
  const output = [];
  const seen = new Set();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const ref of list) {
      if (!ref || typeof ref.id !== 'string') continue;
      const key = ref.id + ':' + ref.status + ':' + ref.version;
      if (seen.has(key)) continue;
      seen.add(key);
      output.push({
        id: ref.id,
        version: ref.version,
        status: ref.status,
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
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
};

function buildTools({
  canNote,
  canAppointment,
  shared,
  recall,
  canSpend,
  normal,
  semantic,
}) {
  const noteTools = canNote
    ? [{ type: 'function', function: thoughtTool }]
    : [];
  const canRead = canNote && shared && canSpend();
  const readTool =
    canRead && Array.isArray(recall?.items)
      ? {
          type: 'function',
          function: {
            name: 'qx_read_shared_memory',
            description:
              '只查获准共享的私人记忆。问过去用 history；按实际主体和环境选择 subject 与 world，不把过去、梦境或朋友的经历当作千夏的现实。',
            parameters: recallSchema,
          },
        }
      : null;
  const lifeTool =
    canRead && typeof normal.ownerRead === 'function'
      ? {
          type: 'function',
          function: {
            name: 'qx_read_owner_life',
            description:
              '按需只读查阅自己的过去：长期记忆、信件、日记、生活资料或已挂载的工作区笔记。平时可以从容调用；只有本轮需要时才读，不把原件整批倒进对话。',
            parameters: {
              type: 'object',
              additionalProperties: false,
              properties: {
                kind: {
                  type: 'string',
                  enum: [
                    'auto',
                    'memory',
                    'letter',
                    'letters',
                    'diary',
                    'workspace',
                    'works',
                    'gallery',
                    'artwork',
                    'assets',
                    'life',
                    'world',
                    'notebook',
                    'self',
                    'history',
                  ],
                },
                view: {
                  type: 'string',
                  enum: [
                    'memory',
                    'letters',
                    'letter',
                    'diary',
                    'workspace',
                    'notebook',
                    'gallery',
                    'artwork',
                    'world',
                    'self',
                    'history',
                  ],
                },
                query: { type: 'string', maxLength: 200 },
                id: { type: 'string', maxLength: 160 },
                letter: { type: 'integer', minimum: 1, maximum: 4096 },
                ordinal: { type: 'integer', minimum: 1, maximum: 4096 },
                page: { type: 'integer', minimum: 1, maximum: 999 },
                offset: { type: 'integer', minimum: 0, maximum: 4096 },
                limit: { type: 'integer', minimum: 1, maximum: 50 },
                before: { type: 'string', maxLength: 20 },
                criteria: {
                  type: 'object',
                  properties: {
                    period: { type: 'string' },
                    subject: { type: 'string' },
                    world: { type: 'string' },
                    certainty: { type: 'string' },
                  },
                },
              },
            },
          },
        }
      : null;
  const appointmentTool = canAppointment
    ? {
        type: 'function',
        function: {
          name: 'qx_owner_appointment',
          description:
            '仅当主人在 QQ 私聊中明确要求记录真实提醒或约定时，把这件事记入生活日程；' +
            '不要用于假设、玩笑、引用或转述。必须给出原话 quote。',
          parameters: {
            type: 'object',
            required: ['title', 'quote'],
            additionalProperties: false,
            properties: {
              title: { type: 'string', maxLength: 120 },
              when: { type: 'string', maxLength: 80 },
              dueAt: { type: 'integer', minimum: 0 },
              quote: { type: 'string', maxLength: 200 },
            },
          },
        },
      }
    : null;
  const tools = [
    ...noteTools,
    ...(appointmentTool ? [appointmentTool] : []),
    ...(semantic ? [{ type: 'function', function: semantic.tool }] : []),
    ...(readTool ? [readTool] : []),
    ...(lifeTool ? [lifeTool] : []),
  ];
  return { noteTools, readTool, lifeTool, appointmentTool, tools };
}

export function createQQTurnRunner(env) {
  const {
    ctx,
    normal,
    rooms,
    roomOf,
    pictureKey,
    owner,
    ownerScope,
    shared,
    crossModel,
    publicVoice,
    organize,
    control,
    lifeStamp,
    currentModel,
    hasBudget,
    canSpend,
    s,
  } = env;

  const toolGuard = (res, { call, same, recall }, needSpend = true) =>
    res.toolCalls.length === 1 &&
    res.finish_reason !== 'length' &&
    !!call.id &&
    same() &&
    (!needSpend || canSpend()) &&
    (!recall?.stillActive || recall.stillActive());

  function finishToolReply(next, t, refs, current, requireText = false) {
    if (!current() || next.finish_reason === 'length' || next.toolCalls?.length) {
      return done();
    }
    const text = t.visibleText(next);
    if (requireText && !text) return done();
    return done({
      status: 'generated',
      text,
      modelVersion: t.modelVersion,
      context: t.receipt(next, mergeRefs(t.recall?.refs, refs)),
      recallCurrent: current,
    });
  }

  // Project confirmed private QQ dialogue within the active model/consent boundary.
  // History is keyed by approved model/voice scope, not by whether auto-recall happened
  // to be active or paused on a single turn. Turns that depended on specific memory refs
  // remain part of conversation continuity while those refs are still active and are
  // dropped if any referenced memory was withdrawn or superseded.
  function privateHistory(voice, budgetTokens = QQ_HISTORY_DEFAULT_BUDGET) {
    const limit =
      Number.isFinite(budgetTokens) && budgetTokens > 0
        ? Math.floor(budgetTokens)
        : QQ_HISTORY_DEFAULT_BUDGET;
    const room = rooms.get('private:' + owner);
    const voiceId = digest(['qx', voice]);
    const same = digest(['qq-direct-dialogue-v2', s.approved, voiceId]);
    const suffix =
      ':' +
      digest([
        'qq-private-dialogue-v2',
        pictureKey(room.key),
        voiceId,
        shared,
      ]);
    const scoped = same + suffix;
    let allowedScopes = null;
    if (!crossModel) {
      const legacySameTrue = digest([
        'qq-direct-dialogue-v1',
        s.approved,
        voiceId,
        true,
      ]);
      const legacySameFalse = digest([
        'qq-direct-dialogue-v1',
        s.approved,
        voiceId,
        false,
      ]);
      allowedScopes = new Set([
        same,
        scoped,
        legacySameTrue,
        legacySameFalse,
        legacySameTrue + suffix,
        legacySameFalse + suffix,
      ]);
    }
    const candidates = [];
    const receipts = [];
    for (const row of room.rows) {
      if (
        row.status !== 'sent' ||
        row.recalled ||
        !row.answer ||
        !row.context
      ) {
        continue;
      }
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
      if (
        Array.isArray(saved.refs) &&
        saved.refs.length &&
        typeof normal.recallRefsValid === 'function' &&
        !normal.recallRefsValid(saved.refs)
      ) {
        continue;
      }
      candidates.push(row);
    }
    return {
      scope: crossModel ? scoped : same,
      entries: selectBudgetedHistory(candidates, limit),
      receipts,
    };
  }

  async function dispatchLifeTool(result, t) {
    const { call, same, recall, recallTurn, msg, signal, messages, afterTool } =
      t;
    if (!toolGuard(result, t)) return done();
    const args = parseArgs(call.arguments);
    if (!args) return done();
    let found;
    try {
      found = await normal.ownerRead(args, signal, {
        ...recallTurn,
        text: msg.text,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      found = { ok: false, error: '暂时无法读取，原件未改动' };
    }
    signal.throwIfAborted();
    const { stillActive, refs: toolRefs, ...content } = found;
    const current = () =>
      same() &&
      (!recall?.stillActive || recall.stillActive()) &&
      (!stillActive || stillActive());
    if (!current()) return done();
    const next = await afterTool(result, call, content, [], messages);
    return finishToolReply(next, t, toolRefs, current, true);
  }

  async function dispatchRecallTool(result, t) {
    const { call, semantic, same, recall, recallTurn, signal, messages, afterTool } =
      t;
    if (!toolGuard(result, t) || !recall.stillActive()) return done();
    const parsed = parseArgs(call.arguments);
    const request = parsed ? recallQuery(parsed) : null;
    const selected = request
      ? await normal.qqRecall(
          request.query,
          request.criteria,
          recallTurn,
          true,
          signal
        )
      : null;
    const current = () =>
      recall.stillActive() && (!selected || selected.stillActive());
    const next = await afterTool(
      result,
      call,
      {
        状态: selected ? '已查询' : '未查询',
        记忆条目: selected?.items ?? [],
      },
      [],
      messages.filter((message) => message !== semantic?.prompt)
    );
    return finishToolReply(next, t, selected?.refs, () => same() && current());
  }

  async function dispatchSemanticTool(result, t) {
    const {
      call,
      semantic,
      same,
      recall,
      recallTurn,
      msg,
      signal,
      messages,
      recalled,
      afterTool,
      visibleText,
      receipt,
      modelVersion,
    } = t;
    if (
      result.toolCalls.length !== 1 ||
      result.finish_reason === 'length' ||
      !call.id ||
      !same()
    ) {
      return done();
    }
    let status = 'pending';
    let changed = false;
    try {
      ({ status, changed } = await semantic.apply(
        JSON.parse(call.arguments),
        signal
      ));
    } catch {
      ctx.logger.warn('本条 QQ 原话已保留，记忆没有更新。');
    }
    signal.throwIfAborted();
    if (!same()) return done();
    const current = await normal.qqRecall(
      msg.text,
      undefined,
      recallTurn,
      false,
      signal
    );
    const text = visibleText(result);
    if (
      text &&
      !changed &&
      (!recall?.stillActive || recall.stillActive())
    ) {
      return done({
        status: 'generated',
        text,
        modelVersion,
        context: receipt(result, mergeRefs(recall?.refs)),
        recallCurrent: recall?.stillActive,
      });
    }
    if (!hasBudget()) return done();
    const continuation = messages.filter(
      (message) => message !== semantic.prompt && message !== recalled
    );
    if (current?.texts.length) {
      continuation.splice(1, 0, memoryMessage(current.texts));
    }
    const next = await afterTool(
      result,
      call,
      { status },
      [],
      continuation
    );
    if (next.finish_reason === 'length' || next.toolCalls?.length) {
      return done();
    }
    return done({
      status: 'generated',
      text: visibleText(next),
      modelVersion,
      context: receipt(next, mergeRefs(current?.refs)),
      recallCurrent: current?.stillActive,
    });
  }

  async function dispatchThoughtTool(result, t) {
    const {
      call,
      semantic,
      noteTools,
      canNote,
      same,
      recall,
      messages,
      afterTool,
      visibleText,
      receipt,
      modelVersion,
    } = t;
    if (
      !canNote ||
      result.toolCalls.length !== 1 ||
      call.name !== thoughtTool.name ||
      result.finish_reason === 'length'
    ) {
      return done();
    }
    const note = parseArgs(call.arguments);
    if (!note) return done();
    if (note.action !== 'list') return { done: false, note };
    if (!toolGuard(result, t)) return done();
    const visible = normal.thoughts.ready(ownerScope);
    const next = await afterTool(
      result,
      call,
      { items: visible },
      noteTools,
      messages.filter((message) => message !== semantic?.prompt)
    );
    if (next.finish_reason === 'length') return done();
    let decision;
    if (next.toolCalls?.length) {
      const [update] = next.toolCalls;
      if (next.toolCalls.length !== 1 || update.name !== thoughtTool.name) {
        return done();
      }
      decision = parseArgs(update.arguments);
      const supplied = (id) => visible.some((entry) => entry.id === id);
      if (
        !supplied(decision?.id) ||
        decision.action === 'list' ||
        decision.action === 'add' ||
        (decision.action === 'merge' && !supplied(decision.mergeId))
      ) {
        return done();
      }
    }
    const text = visibleText(next);
    return done({
      status: 'generated',
      text,
      note: decision,
      modelVersion,
      context: text ? receipt(next, mergeRefs(recall?.refs)) : null,
      recallCurrent: () =>
        (!recall?.stillActive || recall.stillActive()) &&
        JSON.stringify(visible) ===
          JSON.stringify(normal.thoughts.ready(ownerScope)),
    });
  }

  async function dispatchAppointmentTool(result, t) {
    const { call, same, recall, msg, messages, afterTool } = t;
    if (!toolGuard(result, t)) return done();
    const args = parseArgs(call.arguments);
    if (
      !args ||
      !normal.world ||
      msg.kind !== 'private' ||
      msg.peer !== owner
    ) {
      return done();
    }

    const rawQuote = args.quote;
    if (typeof rawQuote !== 'string' || rawQuote.length > 200) return done();
    const quote = rawQuote.trim();
    if (
      !quote ||
      typeof msg.text !== 'string' ||
      !msg.text.includes(quote)
    ) {
      return done();
    }

    const rawTitle = args.title;
    if (typeof rawTitle !== 'string' || rawTitle.length > 120) return done();
    const title = rawTitle.trim();
    if (!title || title.length > 120) return done();

    if (
      args.when !== undefined &&
      (typeof args.when !== 'string' || args.when.length > 80)
    ) {
      return done();
    }
    const when = typeof args.when === 'string' ? args.when.trim() : '';

    if (
      args.dueAt !== undefined &&
      (!Number.isSafeInteger(args.dueAt) || args.dueAt < 0)
    ) {
      return done();
    }

    const snapshot = normal.world.snapshot?.();
    const worldNow = Number.isSafeInteger(snapshot?.now)
      ? snapshot.now
      : Date.now();
    const parsed = when ? readWhen(when, worldNow) : null;
    const absoluteDueAt = when ? cstMinute(when) : null;
    const parsedDueAt = parsed && !parsed.rest ? parsed.dueAt : null;
    const dueAt = Number.isSafeInteger(args.dueAt)
      ? args.dueAt
      : (absoluteDueAt ?? parsedDueAt);
    if (!Number.isSafeInteger(dueAt) || dueAt < 0) return done();

    const roomKey = pictureKey('private:' + owner);
    const originRef =
      'qq-' +
      createHash('sha256')
        .update(JSON.stringify([roomKey, msg.message]))
        .digest('hex')
        .slice(0, 48);
    const id =
      'qq-appt-' +
      createHash('sha256')
        .update(JSON.stringify([originRef, title, dueAt]))
        .digest('hex')
        .slice(0, 40);

    normal.world.schedule({
      id,
      title,
      dueAt,
      kind: 'appointment',
      source: 'owner',
      originRef,
    });
    normal.world.tick();

    const current = () =>
      same() && (!recall?.stillActive || recall.stillActive());
    if (!current()) return done();
    const next = await afterTool(
      result,
      call,
      { ok: true, id, title, dueAt },
      [],
      messages
    );
    return finishToolReply(next, t, [], current, true);
  }

  async function handleToolCall(result, t) {
    const { call, lifeTool, readTool, semantic, appointmentTool } = t;
    const table = [
      [lifeTool?.function.name, dispatchLifeTool],
      [readTool?.function.name, dispatchRecallTool],
      [semantic?.tool.name, dispatchSemanticTool],
      [appointmentTool?.function.name, dispatchAppointmentTool],
    ];
    for (const [name, fn] of table) {
      if (name && call.name === name) return fn(result, t);
    }
    return dispatchThoughtTool(result, t);
  }

  function buildTurnMessages({
    voice,
    evidence,
    privateChat,
    history,
    selected,
    msg,
    room,
    recallTurn,
  }) {
    const messages = [{ role: 'system', content: voice }];
    const recalled = evidence?.length ? memoryMessage(evidence) : null;
    if (recalled) messages.push(recalled);
    if (
      privateChat &&
      shared &&
      ownerScope &&
      typeof normal.ownerRead === 'function'
    ) {
      messages.push({
        role: 'system',
        content:
          'QQ 只是说话的渠道。你仍是同一个千星：这里的长期记忆、生活档案和念头与桌面共用。' +
          '需要读自己的信、日记、作品、历史或生活资料时，按需调用 qx_read_owner_life；' +
          '不要把工具回执或整份档案当成新消息。',
      });
    }
    const earlier = [];
    if (history) {
      for (const turn of history.entries) {
        if (!turn.id.startsWith('life:')) {
          earlier.push({ role: 'user', content: turn.text });
        }
        earlier.push({ role: 'assistant', content: turn.answer });
      }
      messages.push(...earlier);
      const background = modelBackground(
        dialogueModel(selected, history.receipts),
        msg.text
      );
      if (background) messages.push(background);
    }
    const mood = s.tide?.prompt(msg.tide);
    if (mood) messages.push({ role: 'system', content: mood });
    const canNote = privateChat && ownerScope && msg.peer === owner;
    const recent = room.rows
      .filter(
        (row) =>
          row.id !== msg.message &&
          row.sender === owner &&
          !row.recalled &&
          row.status === 'sent' &&
          typeof row.text === 'string' &&
          row.text
      )
      .slice(-2)
      .map((row) => row.text);
    const semantic =
      canNote && canSpend()
        ? organize?.qqFrame({
            key: recallTurn.scope,
            id: recallTurn.nativeId,
            text: msg.text,
            recent,
          })
        : null;
    if (semantic) messages.push(semantic.prompt);
    messages.push({ role: 'user', content: msg.text });
    return { messages, recalled, earlier, mood, canNote, semantic };
  }

  async function runTurn(msg) {
    const room = roomOf(msg);
    const row = room.rows.find((entry) => entry.id === msg.message);
    if (!row || row.recalled || !hasBudget() || s.paused) return null;
    const privateChat = msg.kind === 'private';
    const signal = AbortSignal.any([
      control.signal,
      AbortSignal.timeout(45000),
    ]);
    const voice = privateChat
      ? await readFile(process.env.QX_QQ_PERSONA, { encoding: 'utf8', signal })
      : '你是千星。' + publicVoice;
    const recallTurn = { scope: pictureKey(room.key), nativeId: msg.message };
    const recall =
      privateChat && shared
        ? await normal.qqRecall(
            msg.text,
            undefined,
            recallTurn,
            false,
            signal
          )
        : null;
    const evidence = recall?.texts ?? null;
    const active =
      !s.paused && hasBudget() ? currentModel(privateChat) : null;
    if (!active) return null;
    const { provider, version: modelVersion, selected } = active;
    if (privateChat) s.lastRecall = evidence !== null;
    const contextWindow =
      Number.isSafeInteger(provider?.context_window) &&
      provider.context_window > 0
        ? provider.context_window
        : 8192;
    const historyBudget = Math.max(
      1200,
      Math.min(12000, Math.floor(contextWindow * 0.4))
    );
    const history = privateChat
      ? privateHistory(voice, historyBudget)
      : null;
    const receipt = (answer, refs = []) =>
      history
        ? JSON.stringify({
            v: 2,
            scope: history.scope,
            ...(refs.length ? { refs } : {}),
            receipt: {
              ...selected,
              reported: answer.reported_model ?? null,
              at: Date.now(),
            },
          })
        : null;
    const { messages, recalled, earlier, mood, canNote, semantic } =
      buildTurnMessages({
        voice,
        evidence,
        privateChat,
        history,
        selected,
        msg,
        room,
        recallTurn,
      });
    const canAppointment =
      privateChat &&
      msg.peer === owner &&
      !!normal.world &&
      canSpend() &&
      !s.paused;
    const { noteTools, readTool, lifeTool, appointmentTool, tools } =
      buildTools({
        canNote,
        canAppointment,
        shared,
        recall,
        canSpend,
        normal,
        semantic,
      });
    const same = () =>
      !s.paused &&
      !row.recalled &&
      currentModel(privateChat)?.version === modelVersion;

    async function ask(input, callTools) {
      signal.throwIfAborted();
      if (s.remaining !== null) s.remaining--;
      const start = earlier.length ? input.indexOf(earlier[0]) : -1;
      const result = await ctx.llm.chat({
        provider,
        messages: input,
        tools: callTools,
        ...(start >= 0
          ? { completedDialogue: [start, start + earlier.length] }
          : {}),
        tool_choice: callTools.length ? 'auto' : 'none',
        qxPromptChannel: privateChat ? 'qq-owner' : 'qq-group',
        privateTaskData: true,
        signal,
        max_tokens: 480,
      });
      signal.throwIfAborted();
      return result;
    }

    const afterTool = (res, call, content, callTools, input = messages) => {
      const reasoning = res.reasoning_content;
      return ask(
        [
          ...input,
          {
            role: 'assistant',
            content: res.text || null,
            tool_calls: [
              {
                id: call.id,
                type: 'function',
                function: {
                  name: call.name,
                  arguments: call.arguments,
                },
                extra_content: call.extra_content,
              },
            ],
            ...(typeof reasoning === 'string' && reasoning.length
              ? { reasoning_content: reasoning }
              : {}),
          },
          {
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify(content),
          },
        ],
        callTools
      );
    };

    const stripActions = mood && !s.tide?.actions;
    const visibleText = (value) => {
      const raw = value.text?.trim() ?? '';
      return stripActions ? withoutActions(raw) : raw;
    };
    const result = await ask(messages, tools);
    let note;
    if (result.toolCalls?.length) {
      const handled = await handleToolCall(result, {
        call: result.toolCalls[0],
        lifeTool,
        readTool,
        appointmentTool,
        semantic,
        noteTools,
        canNote,
        same,
        recall,
        recallTurn,
        msg,
        signal,
        messages,
        recalled,
        afterTool,
        visibleText,
        receipt,
        modelVersion,
      });
      if (handled.done) return handled.value;
      note = handled.note;
    }
    const raw = result.text?.trim() ?? '';
    if (!raw && !note) return null;
    const answer = stripActions ? withoutActions(raw) : raw;
    if (!answer && !note) return { status: 'actions_only' };
    if (answer.length > 1800) return null;
    // Keep visible dialogue continuous while tagging any recalled memory refs so
    // withdrawn/superseded memories are excluded from future history projections.
    return {
      status: 'generated',
      text: answer,
      note,
      modelVersion,
      context: receipt(result, mergeRefs(recall?.refs)),
      recallCurrent: evidence?.length ? recall.stillActive : undefined,
    };
  }

  return { privateHistory, runTurn };
}
