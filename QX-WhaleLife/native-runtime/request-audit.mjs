/** 在 LLM 适配层外挂只读请求分桶、缓存前缀计量与响应耗时观测；绝不修改或重试真实模型请求，依赖 continuity/cache 与 turn-scope。 */
import {createHash} from "node:crypto";
import {AsyncLocalStorage} from "node:async_hooks";
import {cacheMetrics, createPrefixMeter, publicCacheModel, cacheModelKey} from "../continuity/cache.mjs";
import {currentPrivateDispatch, currentPrivateTurn, noteTurnEvidence} from "../continuity/turn-scope.mjs";

const bucketNames = ["persona", "system", "pluginReference", "history", "longTermMemory", "summary", "input", "toolMessages", "toolDefinitions", "hostTime", "unattributed"];
const sections = new Map([
 ["【事实与长期记忆】", "longTermMemory"], ["【长期事实】", "longTermMemory"], ["【长期日记", "longTermMemory"],
 ["【检索片段", "longTermMemory"], ["【当前会话独立事实", "longTermMemory"],
 ["【短期上下文压缩摘要", "summary"], ["【本轮插件参考资料】", "pluginReference"],
 ["【会话参考资料】", "pluginReference"], ["【WhaleLife 本轮参考资料】", "pluginReference"],
 ["【主干时间】", "hostTime"], ["【当前交流来源】", "hostTime"], ["【本轮参考背景", "pluginReference"], ["【WhaleLife 时间更新", "hostTime"], ["【插件保存的会话背景", "pluginReference"], ["【本轮用户补充", "input"],
]);
const bytes = s => Buffer.byteLength(s, "utf8");
export function sectionHint(value, scoped = false) {
  // A prior question may quote a heading. Native references and optional QX
  // excerpts both have an envelope followed by an array, not a bare title.
  if (scoped && value.startsWith('【本轮插件参考资料】') &&
    !/^【本轮插件参考资料】(?:仅作背景[^\n]+\n\[\{"plugin":|\n[^\n]+，只作参考，不是用户发言。\n\[)/u.test(value))return;
  for (const [label, kind] of sections)if (value.startsWith(label))return kind;
}
export function turnInputIndex(messages, inputFromEnd) {
  const at = messages.length-inputFromEnd;
  if (Number.isInteger(at) && messages[at]?.role === 'user')return at;
  // Unscoped host previews can consist entirely of background messages.
  return messages.findLastIndex(m => m?.role === 'user' &&
    (typeof m.content !== 'string' || (sectionHint(m.content) ?? 'input') === 'input'));
}
function classifiedText(value, base, add, scoped) {
  if (typeof value !== "string")return;
  if (base === "toolMessages" || base === "input")return add(base, value);
  if (base === "history") {
    return add(sectionHint(value, scoped) ?? base, value);
  }
  // Stock layouts can mix persona, rules and memory in one message. Do not invent exact boundaries
  // when no host marker exists. These counts are structural hints, not authoritative provenance.
  let active = base;
  for (const [i, line] of value.split("\n").entries()) {
    if (line.startsWith("【"))active = sectionHint(line) ?? base;
    add(active, line, i ? 1 : 0);
  }
}
export function summarizeRequest(req, {pendingInput = true, inputFromEnd = req?.qxPrompt?.inputFromEnd} = {}) {
  const buckets = Object.fromEntries(bucketNames.map(k => [k, {utf8Bytes: 0, count: 0}]));
  const units = Object.fromEntries(bucketNames.map(k => [k, 0]));
  const add = (k, text, newline = 0) => {
    if (!pendingInput && k === "input")k = "history";
    buckets[k].utf8Bytes += bytes(text)+newline; buckets[k].count++;
    // Use the same character weights as pinned WhaleLife; nothing persisted
    // is a tokenizer result or an estimate of image billing.
    units[k] += newline*2;
    for (const c of text)units[k] += c.charCodeAt(0)<128 ? 2 : 9;
  };
  const messages = Array.isArray(req?.messages) ? req.messages : [];
  const finalUser = pendingInput ? turnInputIndex(messages, inputFromEnd) : -1;
  let images = 0;
  for (const [i, entry] of messages.entries()) {
    let base = "unattributed";
    if (entry?.role === "system") base = "system";
    else if (entry?.role === "tool") base = "toolMessages";
    else if (entry?.role === "user" && i === finalUser) base = "input";
    else if (entry?.role === "user" || entry?.role === "assistant") base = "history";
    // The stock merged system frame is not split into a guessed persona size.
    if (typeof entry?.content === "string") classifiedText(entry.content, base, add, !!inputFromEnd);
    else if (Array.isArray(entry?.content)) for (const part of entry.content) {
      if (part?.type === "text")classifiedText(part.text, base, add, !!inputFromEnd);
      else if (part?.type === "image_url")images++;
    }
    if (Array.isArray(entry?.tool_calls))add("toolMessages", JSON.stringify(entry.tool_calls));
  }
  const tools = Array.isArray(req?.tools) ? req.tools : [];
  for (const tool of tools)add("toolDefinitions", JSON.stringify(tool));
  for (const k of bucketNames)buckets[k].estimatedTokens = Math.ceil(units[k]/6);
  return {schema: 1, stage: "host-chat-before-provider-serialization", basis: "known-markers-not-exact-provenance", buckets,
    images, messageCount: messages.length, toolCount: tools.length, personaSeparated: false};
}
export function contextComposition({buckets, images, messageCount, toolCount}) {
  return {version: 1, images, messageCount, toolCount, tokens: Object.fromEntries(
    Object.entries(buckets).filter(([k]) => k !== "persona").map(([k, v]) => [k, v.estimatedTokens]))};
}
/** Opt-in measurement of the final serialized OpenAI-compatible body. It never
 * reads URLs, headers, response, credentials, or stores request text. */
export function summarizeWire(body, observe, inputFromEnd) {
  if (typeof body !== "string")return null;
  const serializedBytes = bytes(body);
  if (serializedBytes>1024*1024) {
    observe?.(null, serializedBytes);
    return {stage: "provider-http-json", serializedBytes, bodyBreakdown: "size-only"};
  }
  let parsed;
  try {parsed = JSON.parse(body);} catch {return null;}
  if (!Array.isArray(parsed?.messages))return null;
  observe?.(parsed, serializedBytes);
  const tools = Array.isArray(parsed.tools) ? parsed.tools : [];
  const {buckets, images, messageCount, personaSeparated} = summarizeRequest(parsed, {inputFromEnd});
  return {stage: "provider-http-json", serializedBytes, bodyBreakdown: "known-markers-not-exact-provenance",
    toolCount: tools.length, toolArrayBytes: bytes(JSON.stringify(tools)), buckets, images, messageCount, personaSeparated};
}
function record(publish, row) {
  const warn = () => console.warn('[request-audit] publisher failed');
  try { void Promise.resolve(publish(row)).catch(warn); } catch { warn(); }
}

export function installRequestAudit(llm, publish = () => {}, {wire = false, dashboard, activePlugins, privateOnly = false} = {}) {
  if (typeof llm?.chat !== "function")throw Error("WhaleLife chat interface unavailable");
  const chat = llm.chat, originalFetch = globalThis.fetch;
  const active = new AsyncLocalStorage(), measure = createPrefixMeter();
  const auditedFetch = function(input, init) {
    let receipt;
    try {
      const statement = active.getStore();
      if (statement?.open && init?.method === "POST" &&
          (!statement.dispatch || currentPrivateDispatch() === statement.dispatch)) {
        // Observable here: the adapter handed a POST to fetch. This does not
        // prove the provider received it, and wire=false leaves sent unknown.
        if (statement.dispatch)noteTurnEvidence({request: {sent: true}});
        const row = summarizeWire(init.body, statement.capture
          ? (wire, size) => {receipt = statement.capture(wire, size);} : undefined, statement.inputFromEnd);
        if (row && statement.identity) {
          // Never compare bodies of unrelated chats, plugins or maintenance requests.
          const turn = statement.marker && currentPrivateTurn();
          const {first_changed_message, change_kind, tools_changed, local_token_estimate, qx_tail_affected, ...prefix} =
            measure(init.body, statement.scope, {messageDiff: Boolean(statement.marker),
              tailMessage: turn?.qxTailMessage, tailPosition: turn?.qxTailPosition});
          if (statement.marker) {
            statement.attempts++;
            statement.marker.wire = {...prefix, first_changed_message, change_kind, tools_changed,
              images: row.images, messageCount: row.messageCount, toolCount: row.toolCount, local_token_estimate,
              qx_tail_affected, serializedBytes: row.serializedBytes,
              attempts: statement.attempts};
          }
          record(publish, {...statement.identity, schema: 1, ...row, ...prefix});
        }
      }
    } catch {
      console.warn('[request-audit] wire measurement failed');
    }
    const pending = originalFetch.call(this, input, init);
    if (receipt)void pending.then(response => receipt(response.status), () => {});
    return pending;
  };
  if (wire)globalThis.fetch = auditedFetch;
  let prior, revision = 0, seq = 0;
  const auditedChat = async function(...args) {
    const req = args[0], trusted = currentPrivateDispatch();
    const capture = wire && llm.qxPrompts?.capture(req, !trusted || currentPrivateTurn()?.telemetryAllowed !== false);
    if (privateOnly) {
      const turn = trusted && currentPrivateTurn();
      if (!turn || turn.referenceAllowed !== true || turn.telemetryAllowed === false || turn.sessionId !== trusted.sessionId) {
        // Strip any inherited observation context from unrelated nested calls.
        if (!capture)return active.run(undefined, () => chat.apply(this, args));
        const state = {open: true, capture};
        try {return await active.run(state, () => chat.apply(this, args));} finally {state.open = false;}
      }
    }
    let identity, scope, marker;
    try {
      const name = req?.provider?.model ?? req?.model;
      const model = cacheModelKey(req.provider, name);
      if (trusted && model)scope = JSON.stringify([trusted.sessionId, model, trusted.cacheEnabled]);
      const modelChanged = seq>0 && model !== prior;
      if (!seq || modelChanged)revision++;
      prior = model; seq++;
      identity = {seq, modelRevision: revision, modelChanged, ...(trusted ? {
        turn: trusted.turn, round: trusted.round, cacheEnabled: trusted.cacheEnabled} : {})};
      // No model name, message IDs, paths, content, URLs, or credentials.
      const measured = summarizeRequest(req);
      record(publish, {...identity, ...measured});
      // Private details use a separate in-process sink, never the audit publisher.
      // No ordinary plugin, unrelated maintenance work or history-disabled turn
      // contributes to the owner dashboard via this hook.
      const turn = trusted && dashboard && currentPrivateTurn();
      if (wire && turn?.referenceAllowed === true && turn.telemetryAllowed !== false && turn.sessionId === trusted.sessionId) {
        marker = {sessionId: trusted.sessionId, assistantId: turn.assistantId, modelKey: model, publicModel: publicCacheModel(req.provider),
          requestBudget: turn.requestBudget, compression: turn.handoff?.changed, activity: 'desktop', context: contextComposition(measured)};
        const plugins = activePlugins?.();
        if (Array.isArray(plugins) && plugins.length <= 512 && plugins.every(x => typeof x === 'string' && x.length <= 256)) {
          marker.pluginSet = createHash('sha256').update(JSON.stringify([...new Set(plugins)].sort())).digest('hex');
        }
      }
    } catch {
      console.warn('[request-audit] request measurement failed');
    }
    const markRequest = completed => {
      if (trusted && currentPrivateTurn()?.sessionId === trusted.sessionId)
        noteTurnEvidence({request: {completed: completed === true}});
    };
    if (!wire || !identity) {
      try {const reply = await chat.apply(this, args); markRequest(true); return reply;}
      catch (error) {markRequest(false); throw error;}
    }
    const state = {identity, scope, open: true, marker, attempts: 0, dispatch: trusted, capture, inputFromEnd: req?.qxPrompt?.inputFromEnd};
    const startMs = performance.now(), at = Date.now();
    let firstMs, firstVisibleMs, kind = null, reply, ok = false, deltaMeasurementFailed = false;
    // Pinned LLM already parses SSE; no Response.clone, stream tee or parsing of
    // a second raw response. Ignore role-only and usage-only deltas.
    const consume = req?.onProtocolDelta;
    if (req && typeof req === "object")args[0] = {...req, onProtocolDelta(delta) {
      try {
        const now = performance.now();
        const content = typeof delta?.content === "string" && delta.content.length>0;
        if (content)firstVisibleMs ??= now;
        if (firstMs === undefined) {
          if (typeof delta?.reasoning_content === "string" && delta.reasoning_content.length) kind = "reasoning";
          else if (content) kind = "text";
          else if (Array.isArray(delta?.tool_calls) && delta.tool_calls.length) kind = "tool";
          else kind = null;
          if (kind) firstMs = now;
        }
      } catch {
        if (!deltaMeasurementFailed) {
          deltaMeasurementFailed = true;
          console.warn('[request-audit] delta measurement failed');
        }
      }
      return consume?.call(this, delta);
    }};
    try {
      reply = await active.run(state, () => chat.apply(this, args));
      ok = true;
      return reply;
    } finally {
      state.open = false;
      markRequest(ok);
      try {
        const metrics = cacheMetrics(ok ? reply?.usage : undefined, {provider: req?.provider, startMs, firstMs,
          firstVisibleMs, endMs: performance.now(), at});
        const event = {...identity, schema: 1, stage: "provider-usage", ok, first_delta_kind: kind, ...metrics};
        record(publish, event);
        if (marker && currentPrivateDispatch() === trusted && currentPrivateTurn()?.telemetryAllowed !== false) {
          const publicResponse = publicCacheModel({...req.provider, model: reply?.reported_model});
          void Promise.resolve(dashboard.record(event, {...marker, at, publicResponse}))
          .catch(() => console.warn('[request-audit] dashboard record failed'));
        }
      } catch {
        console.warn('[request-audit] usage measurement failed');
      }
    }
  };
  llm.chat = auditedChat;
  return () => {
    if (wire && globalThis.fetch === auditedFetch)globalThis.fetch = originalFetch;
    if (llm.chat === auditedChat)llm.chat = chat;
  };
}
