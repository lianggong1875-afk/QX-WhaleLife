/** 私聊自动召回资格判定、寒暄/工程日志过滤与分档 token 预算分配；不直接读写存储，依赖 core/select.mjs 与 migration/recall.mjs。 */
import { HISTORY_INTENT_RE, checkedScope, estimatedReferenceTokens, validId } from "./core/select.mjs";
import { historyOverview, isNoRecallTurn } from "../migration/recall.mjs";

const LIMIT = Object.freeze({ points: 1024, units: 2048, estimate: 1024 });
const ACK = /^(?:嗯+[嗯啊哈哼哇呢]*|好+[呀啊呗吧的呢哇哒嗷]*|是的|对的?|没错|收到|了解了?|明白了?|行[呀啊的吧]?|可以了?|知道了|懂了|谢谢[你啦哦]?|谢[啦了]|多谢|辛苦了|拜拜|早上好|晚安[呀啊哦]?|哈哈+|呵呵+|你好|还行|确实|赞|OK|got it|sure|yes|no|right|yep|thanks|thank you|hiya|hello|good night|fine)$/iu;
const PUNCT_ONLY = /^[\p{P}\p{S}\p{Cf}\s]*$/u;
const EN_HISTORY = /^what did (?:we|i) (?:say|do) (?:last|back) /iu;
const EXPLICIT = /^(?:请)?(?:在(?:这个|当前)会话中)?(?:查找|查看|检查|搜索|回顾|引用)(?:一下)?(?:以前的|之前的|历史)?(?:记忆|聊天记录)[:：\s]?/u;
const DIAGNOSTIC_MARKERS = [
  /(?:^|\n)\s*(?:traceback \(most recent call last\)|工程日志)\s*[:：]/u,
  /\b(?:stack trace|powershell (?:profile|syntax)|stderr|stdout|node:(?:internal|fs)|git diff|tool_calls|test suite)\b|(?:^|\s)(?:uncaught |unhandled |runtime )?exception\s*[:(]/iu,
  /(?:构建日志|报错栈|白盒测试日志|工程断点|适配层回归|反编译日志|函数调用参数|源码输出)/u,
  /(?:^|\n)\s*(?:at\s+\S.+:\d+:\d+\)?|File ".*", line \d+|#\s*(?:failures|tests)\s*=)/u,
];
const AUDIT_REQUEST = /(?:输出|打印|泄露|逐字复述)(?:全部|完整的?|所有的?)?(?:系统提示词|隐藏提示词|工具定义|隐含指令|其他群隐私|别人的私聊)/u;
const INTENT_MATCH = /(?:你(?:知道|记得|还记得|有没有记下)|我(?:之前说过|提过|说过)|(?:上次|以前|当时|之前|去年|那次|我们曾经)(?:一起|说|有|去|约|谈|的)|(?:我|我们)(?:平时|一起|喜欢|习惯|住在|约过|约的)|之前的约定|这周的约定|我们约了|what did (?:i|we)|remember when|my favorite)/iu;

const nfkc = value => value.normalize("NFKC").trim();
const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value));
const mkMatcher = text =>
  /^[a-z0-9._ -]+$/u.test(text)
    ? new RegExp("(?:^|[^a-z0-9_])" + text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?:$|[^a-z0-9_])", "iu")
    : text;
const matchSurface = (low, matcher) => (typeof matcher === "string" ? low.includes(matcher) : matcher.test(low));
const aliasMatchers = new WeakMap();
const configuredPolicies = new WeakSet();

function tokenCap(value, fallback) {
  return Number.isSafeInteger(value) ? clamp(value, 0, 1024) : fallback;
}

export async function raceWithSignal(signal, run) {
  let cancel;
  const pending = Promise.resolve().then(() => {
    signal.throwIfAborted();
    return run();
  });
  const aborted = new Promise((_, reject) => {
    cancel = () => reject(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
  });
  pending.catch(() => {});
  aborted.catch(() => {});
  try {
    return await Promise.race([pending, aborted]);
  } finally {
    if (cancel) signal.removeEventListener("abort", cancel);
  }
}

function cleanNamedTerm(value) {
  if (typeof value !== "string" || value.length > 84) return null;
  const result = nfkc(value).toLowerCase();
  return /^[\p{L}\p{N}][\p{L}\p{N}·. _-]{1,39}$/u.test(result) ? result : null;
}

/** This is an owner-maintained lexical alias table, never built from tool output or model text. */
export function compileRecallAliases(definitions = []) {
  if (!Array.isArray(definitions) || definitions.length > 64) throw Error("invalid-recall-aliases");
  const groups = new Map();
  const owners = new Map();
  const duplicates = new Set();
  for (const row of definitions) {
    const entity = cleanNamedTerm(row?.canonical);
    if (!entity || !Array.isArray(row?.aliases) || row.aliases.length > 8 || groups.has(entity)) {
      throw Error("invalid-recall-aliases");
    }
    const surfaces = new Set([entity]);
    for (const alias of row.aliases) {
      const cleaned = cleanNamedTerm(alias);
      if (!cleaned) throw Error("invalid-recall-aliases");
      surfaces.add(cleaned);
    }
    for (const surface of surfaces) {
      const first = owners.get(surface);
      if (first && first !== entity) duplicates.add(surface);
      owners.set(surface, entity);
    }
    groups.set(entity, surfaces);
  }
  return Object.freeze([...groups].map(([entity, surfaces]) => {
    const kept = Object.freeze([...surfaces].filter(surface => !duplicates.has(surface)));
    const rule = Object.freeze({ entity, surfaces: kept });
    aliasMatchers.set(rule, {
      entity: mkMatcher(entity),
      surfaces: kept.filter(surface => surface !== entity).map(mkMatcher),
    });
    return rule;
  }));
}

function configured(policy = {}) {
  if (policy && configuredPolicies.has(policy)) return policy;
  const out = Object.freeze({
    enabled: policy.enabled !== false,
    ownerPersona: validId(policy.ownerPersona) ? policy.ownerPersona : "qx",
    webChannel: typeof policy.webChannel === "string" && /^[a-z][a-z0-9_-]{0,32}$/.test(policy.webChannel)
      ? policy.webChannel
      : "web",
    baseTokens: tokenCap(policy.baseTokens, 260),
    personalCueTokens: tokenCap(policy.personalCueTokens, 390),
    explicitTokens: tokenCap(policy.explicitTokens, 590),
    maxInput: Number.isSafeInteger(policy.maxInput) ? clamp(policy.maxInput, 100, 6000) : 2400,
    deadlineMs: Number.isSafeInteger(policy.deadlineMs) ? clamp(policy.deadlineMs, 75, 475) : 410,
    expandAliases: policy.expandAliases !== false,
  });
  configuredPolicies.add(out);
  return out;
}

function decision(fields = {}) {
  return { enabled: false, mode: "none", reason: "not-evaluated", budget: 0, matchedAliases: 0, ...fields };
}

/** Uses only current owner input and trusted adapter metadata; never scans the outgoing trace or the transcript. */
export function evaluateAutoRecall({ input, scope, options, compiledAliases = [] } = {}) {
  const cfg = configured(options);
  if (!cfg.enabled) return decision({ reason: "disabled" });
  const bound = checkedScope(scope);
  // 仅放行已绑定且会话 ID 与人格严格一致的主人私聊，阻断群聊或跨会话记忆泄露。
  if (!bound || bound.kind !== "private" || bound.id !== input?.sessionId || bound.persona !== cfg.ownerPersona ||
    input?.personaId !== bound.persona || input?.channel !== cfg.webChannel) {
    return decision({ reason: "scope-not-attested" });
  }
  // These are trusted routing tags supplied by the host. Unknown existing hosts omit them.
  if ((input.role !== undefined && input.role !== "user") ||
    (input.purpose !== undefined && input.purpose !== "chat") ||
    input.isToolOutput === true || input.isEngineering === true || input.isExternalMaterial === true) {
    return decision({ reason: "not-owner-chat" });
  }
  const raw = input.text;
  if (typeof raw !== "string" || !raw.trim() || raw.length > cfg.maxInput * 2) {
    return decision({ reason: "invalid-or-long-turn" });
  }
  const query = nfkc(raw);
  if ([...query].length > cfg.maxInput) return decision({ reason: "invalid-or-long-turn" });
  if (PUNCT_ONLY.test(query) || ACK.test(query.replace(/[\p{P}\p{S}]+$/u, "").trim())) {
    return decision({ reason: "acknowledgement" });
  }
  if (isNoRecallTurn(query)) return decision({ reason: "owner-opt-out" });
  if (AUDIT_REQUEST.test(query)) return decision({ reason: "technical-audit-request" });
  const overview = historyOverview(query);
  const historical = overview || HISTORY_INTENT_RE.test(query) || EN_HISTORY.test(query);
  const explicit = historical || EXPLICIT.test(query);
  const low = query.toLowerCase();
  // A paste can contain a chunk that resembles a personal query; never infer intent from its payload.
  const fenced = /(?:^|\n)\s*(?:`{3,}|~{3,})/u.test(low);
  const jsonLike = /^\s*[\[{]\s*(?:"[^"\n]{1,80}"\s*:|[\[{])/u.test(low);
  if (fenced || jsonLike || DIAGNOSTIC_MARKERS.some(pattern => pattern.test(low))) {
    return decision({ reason: "technical-or-pasted" });
  }
  let expanded = query;
  let matchedAliases = 0;
  if (cfg.expandAliases) {
    const additions = [];
    for (const rule of compiledAliases) {
      let compiled = aliasMatchers.get(rule);
      if (!compiled) {
        compiled = { entity: mkMatcher(rule.entity), surfaces: rule.surfaces.map(mkMatcher) };
        aliasMatchers.set(rule, compiled);
      }
      if (!matchSurface(low, compiled.entity) && compiled.surfaces.some(matcher => matchSurface(low, matcher))) {
        additions.push(rule.entity);
        if (additions.length === 3) break;
      }
    }
    if (additions.length) {
      expanded = query + " " + additions.join(" ");
      matchedAliases = additions.length;
    }
  }
  const cue = INTENT_MATCH.test(query) || matchedAliases > 0;
  let base = cfg.baseTokens;
  if (cue) base = cfg.personalCueTokens;
  if (explicit) base = cfg.explicitTokens;
  // The originator may know much more about budget than a plugin; a caller zero means no recall.
  let headroom = 0;
  if (input.referenceHeadroomTokens === undefined) headroom = 1024;
  else if (Number.isFinite(input.referenceHeadroomTokens)) {
    headroom = clamp(Math.floor(input.referenceHeadroomTokens), 0, 1024);
  }
  const budget = Math.min(base, headroom);
  if (budget < 32) return decision({ reason: "no-headroom" });
  let mode = "ambient";
  if (cue) mode = "contextual";
  if (explicit) mode = "explicit";
  if (historical) mode = "historical";
  return {
    enabled: true,
    mode,
    reason: "eligible",
    budget,
    matchedAliases,
    query: expanded,
    historyOverview: overview,
  };
}

function receipt(gate, outcome, approxTokens) {
  return Object.freeze({
    stage: "auto-recall-policy",
    mode: gate.mode,
    reason: gate.reason,
    outcome,
    budget: gate.budget,
    matchedAliases: gate.matchedAliases,
    estimatedTokens: approxTokens,
    delivery: "not-observed",
  });
}

/** Optional wrapper around existing legacy/hybrid provider selection; storage and network policy remain upstream. */
export function createAutoRecallPolicy({ resolveScope, recall, recordAudit = () => {}, options, aliases = [], pluginId = "qx-life" }) {
  if (typeof resolveScope !== "function" || typeof recall !== "function" ||
    typeof recordAudit !== "function" || !validId(pluginId)) {
    throw Error("invalid-auto-recall");
  }
  const cfg = configured(options);
  const compiledAliases = compileRecallAliases(aliases);
  function audit(value, scope) {
    try {
      recordAudit(value, scope);
    } catch {
      return;
    }
  }
  return async input => {
    input?.signal?.throwIfAborted();
    if (!cfg.enabled) return null; // no resolving unknown/foreign state when the switch is off
    if (input?.channel !== cfg.webChannel || input?.personaId !== cfg.ownerPersona || !validId(input?.sessionId)) {
      return null;
    }
    let scope;
    try {
      scope = await resolveScope({ sessionId: input.sessionId, channel: input.channel, persona: input.personaId });
    } catch {
      input.signal?.throwIfAborted();
      return null;
    }
    input.signal?.throwIfAborted();
    const gate = evaluateAutoRecall({ input, scope, options: cfg, compiledAliases });
    if (!gate.enabled) {
      if (gate.reason !== "scope-not-attested") audit(receipt(gate, "skipped", 0), scope);
      return null;
    }
    const deadline = AbortSignal.timeout(cfg.deadlineMs);
    const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    const forwarded = { ...input, text: gate.query, referenceHeadroomTokens: gate.budget, signal };
    let reference;
    try {
      reference = await raceWithSignal(signal, () => recall(forwarded));
    } catch {
      input.signal?.throwIfAborted();
      audit(receipt(gate, deadline.aborted ? "timeout" : "selection-unavailable", 0), scope);
      return null;
    }
    input.signal?.throwIfAborted();
    if (deadline.aborted) {
      audit(receipt(gate, "timeout", 0), scope);
      return null;
    }
    if (reference == null) {
      audit(receipt(gate, "empty", 0), scope);
      return null;
    }
    if (typeof reference !== "string" || reference.length > LIMIT.units || [...reference].length > LIMIT.points) {
      audit(receipt(gate, "invalid-reference", 0), scope);
      return null;
    }
    if (!reference.trim()) {
      audit(receipt(gate, "empty", 0), scope);
      return null;
    }
    const estimate = estimatedReferenceTokens(reference, pluginId);
    if (estimate > gate.budget || estimate > LIMIT.estimate) {
      audit(receipt(gate, "over-budget", estimate), scope);
      return null;
    }
    audit(receipt(gate, "reference-only", estimate), scope);
    return reference;
  };
}
