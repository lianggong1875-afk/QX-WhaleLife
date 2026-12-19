/** 本机私人会话轮次门禁与 AsyncLocalStorage 作用域隔离，管理本地快捷命令拦截与模型调度校验。 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { isUnboundSession } from './settings.mjs';

const turns = new AsyncLocalStorage();
const dispatches = new AsyncLocalStorage();
const managed = new WeakSet();
const webId = id => typeof id === 'string' && /^web_[a-f0-9]{32}$/u.test(id);
const refused = () => Error('当前会话不满足私人交流条件。请新建本机私人会话。');
const changed = () => Error('会话或授权已变化。本次未继续请求模型。');
const activeTurn = () => {
  const owner = turns.getStore();
  return owner?.active ? owner : undefined;
};

/** Only for handlers in the same trusted host realm, never a worker RPC or a
 * payload-based credential. No persisted, replayable, cross-turn marker. */
export const currentPrivateTurn = () => activeTurn()?.turn;
/** Mutable, in-memory receipts for the admitted turn. They die with the turn
 * and are never read from request text or replayed into a later request. */
export function noteTurnEvidence(patch) {
  // The finish hook runs after admission is closed but still inside this turn's
  // async context; its formation/write receipts belong to the same turn.
  const turn = turns.getStore()?.turn;
  if (!turn || !patch || typeof patch !== 'object') return false;
  turn.evidence ??= {};
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === 'object' && !Array.isArray(value) &&
        turn.evidence[key] && typeof turn.evidence[key] === 'object' && !Array.isArray(turn.evidence[key])) {
      Object.assign(turn.evidence[key], value);
    } else if (key === 'tools' && Array.isArray(value) && Array.isArray(turn.evidence[key])) {
      turn.evidence[key].push(...value);
    } else {
      turn.evidence[key] = value;
    }
  }
  return true;
}
export const currentPrivateDispatch = () => {
  const current = dispatches.getStore();
  return current?.active ? current.view : undefined;
};

function consoleRoute([id, , , signal, , expected, route, transient, , , isolated, task]) {
  return route?.channel === 'web' && route.account === 'local' && route.peer === id &&
    route.origin?.plugin === 'core' && route.origin.channel === 'web' &&
    route.origin.platform === '控制台' && !route.sender && !route.senderProfile &&
    typeof signal?.throwIfAborted === 'function' && !transient && !isolated && !task &&
    (expected == null || expected === route.persona);
}

async function unbound(sessions, id) {
  const meta = await sessions.services.memory.sessionMeta(id);
  if (!isUnboundSession(meta)) throw refused();
  return meta;
}

function safeRecord(publish, event) {
  try { void Promise.resolve(publish?.(event)).catch(() => {}); } catch { /* no retry */ }
}

// Capture the original context discovery result instead of issuing another
// model metadata request. No changing the host limit, output reserve or policy.
function budgetFacade(sessions, turn) {
  if (typeof sessions.modelLimit !== 'function' || typeof sessions.replyCapacity !== 'function') return sessions;
  return Object.assign(Object.create(sessions), {
    async modelLimit(provider, ...rest) {
      const answer = await sessions.modelLimit(provider, ...rest);
      const { input } = sessions.replyCapacity(provider, answer.tokens, turn.policy?.memory_mode === 'legacy');
      turn.requestBudget = Number.isFinite(input) ? input : null;
      return answer;
    },
  });
}

async function executeLocalTurn(ctx, { id, text, onChunk, signal, input, images, ask, local, drawing, policy }) {
  const { sessions, contextPolicy, publish, recognizeLocal, localReply, displayLocal, hasAttachedDocuments } = ctx;
  // Explicit local commands reply in the desktop, not in future model history.
  if (drawing && images?.length) throw Error('本机绘图命令只接收文字，请先移除附件。');
  if (hasAttachedDocuments(input)) throw Error('本机快捷命令不读文件。请另发一条普通消息。');
  if (drawing && (id !== await sessions.current({}, signal) || sessions.config.channels?.web?.persona !== 'qx')) {
    throw changed();
  }
  let result;
  try {
    result = await localReply(local, { sessionId: id, signal, policy });
  } catch {
    signal.throwIfAborted();
  }
  if (drawing && (id !== await sessions.current({}, signal) || sessions.config.channels?.web?.persona !== 'qx')) {
    throw changed();
  }
  const freshMeta = await unbound(sessions, id);
  const freshPolicy = contextPolicy?.(sessions.config?.memory ?? {}, freshMeta.context);
  const sameHistory = freshPolicy?.history_enabled === policy?.history_enabled &&
    freshPolicy?.history_scope === policy?.history_scope;
  signal.throwIfAborted();
  if (!input.tryFinish()) {
    throw Error(drawing ? '处理绘图时收到了新消息，请分开重试。' : '原话查找期间收到了新消息，请分开重试。');
  }
  let authorized = false;
  try {
    authorized = sameHistory && Boolean(recognizeLocal?.(text)) &&
      (typeof result?.valid !== 'function' || result.valid() === true);
  } catch {
    authorized = false;
  }
  const fallback = drawing ? '本机绘图操作未能完成。没有发送出图请求。' : '没找到这条可显示的原话。';
  const answer = authorized && typeof result?.text === 'string' && result.text.trim() ? result.text : fallback;
  displayLocal?.(id, answer, authorized ? result : undefined, {
    drawing, historyEnabled: policy?.history_enabled, historyScope: policy?.history_scope,
  });
  input.qxLocalView = true;
  onChunk(answer);
  safeRecord(publish, {
    schema: 1, stage: drawing ? 'local-' + ask.kind : 'local-verbatim',
    wireRequests: 0, historyWrites: 0, found: authorized && result?.found === true,
  });
  return answer;
}

function createTurnContext(id, text, signal, route, input, policy) {
  const received = Number.isFinite(Number(route.receivedAt)) ? Number(route.receivedAt) : Date.parse(route.receivedAt ?? '');
  const turn = {
    sessionId: id, assistantId: input?.assistantMessageId, messageId: input?.messageId,
    text, signal, receivedAt: route.receivedAt ?? null, round: 0, policy,
    telemetryAllowed: policy?.history_enabled === true,
    referenceAllowed: policy?.history_enabled === true,
    requestBudget: null,
    evidence: {
      turn: {
        receivedAt: Number.isFinite(received) ? received : null,
        hostTime: Number.isFinite(received) ? received : null,
        channel: 'web', sessionId: id,
      },
      admission: { outcome: 'admitted' },
    },
  };
  if (input && typeof input === 'object' && typeof input.qxToolActivity === 'function') {
    const reported = input.qxToolActivity;
    input.qxToolActivity = (name, phase, ...rest) => {
      if (['completed', 'failed', 'interrupted'].includes(phase)) {
        noteTurnEvidence({
          tools: [{
            name: typeof name === 'string' ? name.slice(0, 64) : null,
            ok: phase === 'completed' ? true : phase === 'failed' ? false : null,
            status: phase,
          }],
        });
      }
      return reported.call(input, name, phase, ...rest);
    };
  }
  return turn;
}

function executePrivateTurn(ctx, args, { id, text, signal, route, input, policy, observed, started }) {
  const { sessions, original, cacheEnabled, begin, finish, decorateSession, publish, decorateObserved } = ctx;
  const turn = createTurnContext(id, text, signal, route, input, policy);
  const state = { turn, id, active: true, ordinal: ++ctx.state.sequence, observed };
  return turns.run(state, async () => {
    let ok = false;
    try {
      signal.throwIfAborted();
      await begin?.(turn);
      turn.stableClock = !observed && cacheEnabled(turn) === true;
      signal.throwIfAborted();
      let receiver = sessions;
      if ((!observed || decorateObserved) && turn.referenceAllowed && decorateSession) {
        try {
          receiver = decorateSession(sessions, turn) ?? sessions;
        } catch {
          throw changed(); // Never send raw history when exclusion checks fail.
        }
      }
      const result = await original.apply(budgetFacade(receiver, turn), args);
      ok = true;
      return result;
    } finally {
      // Any descendant that outlives this turn loses its admission.
      state.active = false;
      const total_ms = performance.now() - started;
      // The finish hook records the formation/write receipt on turn.evidence;
      // publish after it so the one durable turn receipt includes those facts.
      try { await finish?.(turn, { ok }); } catch { /* never replay a completed turn */ }
      const receipt = { schema: 1, stage: 'private-turn', turn: state.ordinal, rounds: turn.round, ok, total_ms };
      // In-process only: audit JSON never persists this non-enumerable field.
      Object.defineProperty(receipt, 'evidence', { value: turn.evidence, enumerable: false });
      safeRecord(publish, receipt);
    }
  });
}

function createWrappedRunChat(ctx) {
  const { sessions, original, enabled, contextPolicy, recognizeLocal, localReply, observe } = ctx;
  return async function (...args) {
    const [id, text, onChunk, signal, , , route, , , input, , , images] = args;
    const skip = () => turns.run(undefined, () => original.apply(this, args));
    if (ctx.state.disposed || !webId(id)) return skip();
    const canLocal = this === sessions && route?.persona === 'qx' && consoleRoute(args) &&
      typeof input?.tryFinish === 'function' && typeof onChunk === 'function' && typeof localReply === 'function';
    const ask = canLocal ? recognizeLocal?.(text) : null;
    const drawing = ask?.kind === 'novel-draft' || ask?.kind === 'novel-result';
    const local = drawing || !images?.length ? ask : null;
    const protectedTurn = enabled() === true;
    const observed = !protectedTurn && !local && route?.persona === 'qx' && consoleRoute(args) && observe() === true;
    if (!local && !protectedTurn && !observed) return skip();
    // A route bound to QQ (including a second persona) must never reuse a
    // console admission. Only the opted-in owner reserves web_* this way.
    if (this !== sessions || !consoleRoute(args)) throw refused();
    const started = performance.now();
    signal.throwIfAborted();
    const meta = observed ? await unbound(sessions, id).catch(() => null) : await unbound(sessions, id);
    if (!meta) return skip();
    if (route.persona !== 'qx') return skip();
    const policy = contextPolicy?.(sessions.config?.memory ?? {}, meta.context);
    if (local) {
      return executeLocalTurn(ctx, { id, text, onChunk, signal, input, images, ask, local, drawing, policy });
    }
    return executePrivateTurn(ctx, args, { id, text, signal, route, input, policy, observed, started });
  };
}

function createWrappedLlmChat(ctx) {
  const { sessions, llm, raw, order, enabled, cacheEnabled, prepare, contextPolicy, optimize, observe } = ctx;
  return async function (req, providedOrder, ...rest) {
    const state = activeTurn();
    const args = arguments;
    if (!state || this !== llm || providedOrder !== order) {
      return dispatches.run(undefined, () => raw.apply(this, args));
    }
    const { turn, id, ordinal } = state;
    const valid = () => {
      turn.signal.throwIfAborted();
      req.signal?.throwIfAborted();
      if (ctx.state.disposed || !state.active || (state.observed ? observe() !== true : enabled() !== true) ||
          sessions.identities?.get(id)?.persona_id !== 'qx') {
        throw changed();
      }
    };
    valid();
    await unbound(sessions, id);
    valid();
    turn.round++;
    let adjusted = req;
    if (prepare && !state.observed) {
      const candidate = await prepare(req, turn);
      // An adaptation does not get to reconfigure provider, billing, tools,
      // callback identities, task privacy or cancellation policy.
      if (Array.isArray(candidate?.messages)) adjusted = { ...req, messages: candidate.messages };
    }
    const latest = await unbound(sessions, id);
    valid();
    const latestPolicy = contextPolicy?.(sessions.config?.memory ?? {}, latest.context);
    if (latestPolicy?.history_enabled !== turn.policy?.history_enabled ||
        latestPolicy?.history_scope !== turn.policy?.history_scope) {
      throw changed();
    }
    // Re-read projection and exemplar consent after the last asynchronous
    // lookup. Never pass a stale reference or propagate a storage error detail.
    let authorized;
    try {
      authorized = (!turn.handoff?.valid || turn.handoff.valid() === true) &&
        (!turn.referenceValid || turn.referenceValid() === true) &&
        (!turn.quoteValidity || turn.quoteValidity() === true);
    } catch {
      throw changed();
    }
    if (!authorized) throw changed();
    const cached = !state.observed && cacheEnabled(turn) === true;
    if (cached && optimize) adjusted = optimize(adjusted);
    const dispatch = { active: true, view: Object.freeze({ sessionId: id, turn: ordinal, round: turn.round, cacheEnabled: cached }) };
    try {
      return await dispatches.run(dispatch, () => raw.call(this, adjusted, providedOrder, ...rest));
    } finally {
      dispatch.active = false;
    }
  };
}

/** Pinned WhaleLife 1e68207, core/channels.ts:756, session.ts:338,789.
 * runChat runs after the dispatch queue has chosen the owner. Never infer
 * channel, operator, or persona from request content or a currently selected tab.
 * Plugins and maintenance calls do not receive the registered-order object. */
export function installPrivateTurnGate(runtime, {
  enabled = () => false, cacheEnabled = () => false, begin, prepare, finish, decorateSession,
  contextPolicy, publish, optimize, recognizeLocal, localReply, displayLocal,
  hasAttachedDocuments = () => false, observe = () => false, decorateObserved = false,
} = {}) {
  const sessions = runtime?.sessions;
  const llm = runtime?.llm;
  if (typeof sessions?.runChat !== 'function' || typeof llm?.chat !== 'function' ||
      !runtime.toolOrder || sessions.services?.llm !== llm ||
      sessions.services?.toolOrder !== runtime.toolOrder ||
      typeof sessions.services?.memory?.sessionMeta !== 'function' || managed.has(sessions)) {
    throw Error('Unsupported or already wrapped WhaleLife session contract');
  }
  const original = sessions.runChat;
  const raw = llm.chat;
  const order = runtime.toolOrder;
  const state = { sequence: 0, disposed: false };
  managed.add(sessions);
  const ctx = {
    sessions, llm, original, raw, order, state,
    enabled, cacheEnabled, begin, prepare, finish, decorateSession,
    contextPolicy, publish, optimize, recognizeLocal, localReply, displayLocal,
    hasAttachedDocuments, observe, decorateObserved,
  };
  const runChat = createWrappedRunChat(ctx);
  const chat = createWrappedLlmChat(ctx);
  sessions.runChat = runChat;
  llm.chat = chat;
  return () => {
    if (state.disposed) return;
    state.disposed = true;
    if (sessions.runChat === runChat) sessions.runChat = original;
    if (llm.chat === chat) llm.chat = raw;
    managed.delete(sessions);
  };
}
