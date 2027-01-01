/**
 * Offline, read-only adapters. An export is data, never an authorization.
 * Only a trusted host may choose scope/sourceId or attest a private life export.
 * "eligible" means attributable dialogue, NOT evidence, consent to send or quality.
 */
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {dialogueVisibleSQL, openDialogue as openDialogueStore} from './extract-store.mjs';
export {dialogueVisibleSQL};
export const openDialogue = (db, scope) => openDialogueStore(db, scope, extractDialogue);

export const isWorldHomeSource = id => typeof id === 'string' && /^world-home-[a-f0-9]{64}$/u.test(id);
const sourceCollections = new Map([
  ['whalelife', 'rows'], ['dsh', 'events'], ['world', 'records'], ['diary', 'entries'], ['move', 'samples'],
]);
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const validKey = v => typeof v === 'string' && /^[\p{L}\p{N}_][\p{L}\p{N}_.:@-]{0,191}$/u.test(v);
const key = v => validKey(v) ? v : null;
const web = /^web_[a-f0-9]{32}$/u;
const webMessage = /^web_[A-Za-z0-9_-]{4,40}$/u;
function requireKey(k) {
  if (!validKey(k))throw Error('缺少可信来源或本地分区标识');
  return k;
}
function stamp(v) {
  // No locale guesses or defaulting to the import time. Keep valid recorded offsets.
  if (typeof v === 'number')return Number.isSafeInteger(v) && v >= 1e11 && v <= 8640000000000000 ? v : null;
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/u.test(v) ||
      !Number.isFinite(Date.parse(v)))return null;
  const d = v.slice(0, 10);
  return new Date(d+'T00:00:00Z').toISOString().slice(0, 10) === d ? v : null;
}
const alias = new Map(Object.entries({
  'system': 'system', 'developer': 'system', 'system/message': 'system', 'developer/message': 'system', 'request/header': 'system',
  'tool/call': 'tool-call', 'tool_call': 'tool-call', 'tool_use': 'tool-call', 'function_call': 'tool-call',
  'tool/result': 'tool-result', 'tool_result': 'tool-result', 'function_result': 'tool-result',
  'background': 'background', 'event': 'background', 'background_event': 'background', 'assistant/attempt': 'background',
  'wake': 'background', 'platform': 'system', 'auto_diary': 'diary', 'model_echo': 'summary',
  'plugin_context': 'plugin', 'plugin_injection': 'plugin', 'plugin': 'plugin', 'injection': 'plugin',
  'summary': 'summary', 'compaction': 'summary', 'compression': 'summary', 'handoff': 'summary', 'compressed': 'summary',
  'task': 'automation', 'automation': 'automation', 'cron': 'automation', 'scheduled': 'automation', 'subagent': 'automation',
  'engineering': 'engineering', 'project': 'engineering', 'engineering_report': 'engineering', 'report': 'engineering',
  'virtual': 'virtual', 'virtual_activity': 'virtual', 'world_activity': 'virtual', 'activity': 'virtual',
  'channel_receipt': 'receipt', 'cross_app_receipt': 'receipt', 'delivery_receipt': 'receipt', 'receipt': 'receipt',
  'diary': 'diary', 'journal': 'diary', 'webpage': 'public', 'public': 'public',
}));
// A provenance label comes only from transport fields. The body may itself
// mention a different channel or contain a transcript: never route on prose.
function contextObjects(row, includeRouting = true) {
  const candidates = [
    row, row?.header, row?.identity, row?.origin, row?.routing, row?.context,
    row?.source, row?.source?.identity, row?.metadata, row?.meta,
    row?.metadata?.identity, row?.meta?.identity,
  ];
  if (includeRouting) {
    candidates.push(row?.origin?.identity, row?.metadata?.origin, row?.meta?.origin, row?.routing?.identity);
  }
  return candidates.filter(record);
}

function provenance(row) {
  let delegated = false;
  let group = false;
  let qq = false;
  let privateChat = false;
  let foreign = false;
  for (const x of contextObjects(row, true)) {
    delegated ||= Boolean(
      x.delegated || x.isDelegated || x.delegate || x.subagent || x.delegationDepth || x.parentAgentId
      || [x.origin, x.kind, x.type, x.branch, x.source, x.origin?.kind]
        .some((k) => ['subagent', 'delegated', 'delegation', 'delegate'].includes(k)),
    );
    group ||= Boolean(
      x.group_id != null || x.groupId != null || x.group != null || x.isGroup || x.is_group
      || [x.chatType, x.conversationType, x.message_type, x.scope].includes('group'),
    );
    const channel = x.channel ?? x.platform;
    qq ||= typeof channel === 'string' && /^(?:qq|onebot)(?:$|[-_:])/iu.test(channel);
    privateChat ||= [x.chatType, x.conversationType, x.message_type, x.scope].includes('private');
    foreign ||= Boolean(x.channel != null && x.channel !== 'web');
  }
  if (delegated) return 'delegated';
  if (qq && group) return 'qq-group';
  if (qq && privateChat) return 'qq-private';
  if (group || qq || foreign) return 'unknown';
  return null;
}

const nonLife = /^(?:task|isolated|automation|scheduled|cron|project|engineering|subagent|background|tool|public|guest|plugin|group|channel|report|virtual)$/iu;
const automationFlags = ['delegated', 'transient', 'context_scope', 'contextScope', 'automated', 'is_automation', 'subagent', 'delegationDepth', 'reviewOnlyTurn', 'inherited'];
const pendingFlags = ['shared_space', 'context_excluded', 'deleted', 'withdrawn', 'revoked', 'interrupted', 'failed'];
const validStatuses = new Set(['complete', 'completed', 'sent', 'delivered', 'saved', 'active']);
const foreignMetaFlags = ['deleted', 'revoked', 'excluded', 'withdrawn', 'shared_space', 'context_excluded', 'isGroup', 'is_group', 'sender', 'speakerId'];
const foreignNullFlags = ['revokedAt', 'withdrawnAt', 'group_id', 'groupId', 'group'];
const hasTruthy = (obj, keys) => keys.some((k) => Boolean(obj[k]));
const hasNonNull = (obj, keys) => keys.some((k) => obj[k] != null);
const matchLabel = (label) => alias.get(label) ?? (typeof label === 'string' && nonLife.test(label) ? 'foreign' : null);

function hasForeignContext(r) {
  for (const x of contextObjects(r, false)) {
    if (
      hasTruthy(x, foreignMetaFlags)
      || hasNonNull(x, foreignNullFlags)
      || (x.channel && x.channel !== 'web')
      || (x.conversationType && x.conversationType !== 'private')
      || (x.chatType && x.chatType !== 'private')
      || (x.message_type && x.message_type !== 'private')
      || (x.scope && !['private', 'life', 'personal'].includes(x.scope))
    ) {
      return true;
    }
  }
  return false;
}

function barrier(r, liveContact = false) {
  if (!record(r)) return 'pending';
  const channel = provenance(r);
  if (channel === 'delegated') return 'automation';
  if (r.type === 'tool') return Object.hasOwn(r, 'result') ? 'tool-result' : 'tool-call';
  if (alias.has(r.type)) return alias.get(r.type);
  if (r.role === 'tool' || r.tool_call_id || r.toolCallId) return 'tool-result';
  if (r.tool_calls?.length || r.toolCalls?.length || r.function_call) return 'tool-call';
  if (r.role === 'background' || r.role === 'system' || r.role === 'developer') return alias.get(r.role);
  if (r.wechatDelivery || r.delivery_id || r.deliveryId) return 'receipt';
  if (r.surfaceOp?.op === 'replace' || r.is_summary === true || r.summary === true) return 'summary';
  for (const label of [r.kind, r.eventType, r.event_type, r.origin?.kind, r.origin, r.source?.kind, r.source, r.purpose, r.domain, r.branch]) {
    const hit = matchLabel(label);
    if (hit) return hit;
  }
  if (hasTruthy(r, automationFlags)) return 'automation';
  if (r.plugin || r.pluginId || r.plugin_id || (r.origin?.plugin && r.origin.plugin !== 'core' && !liveContact)) return 'plugin';
  if (
    hasTruthy(r, pendingFlags)
    || r.withdrawnAt != null
    || r.revokedAt != null
    || r.excluded === true
    || (r.status != null && !validStatuses.has(r.status))
  ) {
    return 'pending';
  }
  if (channel || hasForeignContext(r)) return 'foreign';
  for (const x of [r.meta, r.metadata]) {
    if (!record(x)) continue;
    if (
      x.plugin || x.automated || x.context_scope || x.tool_call_id
      || [x.kind, x.source, x.type, x.purpose, x.branch].some((v) => matchLabel(v))
    ) {
      return 'pending';
    }
  }
  return null;
}
function inspectText(text) {
  if (typeof text !== 'string' || !text.trim() || !text.isWellFormed() || /[\x00-\x08\x0B\x0C\x0E-\x1F\x7f]/u.test(text))return 'pending';
  if (/(?:(?:api[_ -]?key|access[_ -]?token|session[_ -]?token|密码|验证码|password|cookie)\s*(?:[:：=]|是|为)\s*\S|\bBearer\s+\S|sk-(?:proj-|live-)?[A-Za-z0-9_-]{12,}|BEGIN [A-Z ]*PRIVATE KEY|\[\[img:)/iu.test(text))return 'private';
  // Conservative exclusions only. Never infer speaker, approval or truth from prose.
  if (/(?:^|\n)\s*(?:\x60{3}|diff --git |Traceback \(|工程报告|测试报告|构建日志|单元测试[:：]|git (?:push|commit|checkout) |npm (?:test|run) )/iu.test(text))return 'engineering';
  if (/(?:^|\n)\s*(?:【(?:插件|系统|历史|本轮用户补充|工具|虚拟活动|压缩摘要)|<\/?(?:tool_call|system|function|developer)\b)/iu.test(text))return 'plugin';
  return null;
}
const asRole = v => v === 'user' || v === 'assistant' ? v : null;
function textBlocks(v) {
  if (!Array.isArray(v))return null;
  const visible = v.filter(b => b?.type === 'text');
  // Do not concatenate unrelated media, tool results or invented separators.
  return visible.length === 1 && v.every(b => ['text', 'reasoning', 'thinking'].includes(b?.type)) ? visible[0].text : null;
}
function scopeContext(opts) {
  const {scope, source, sourceId, session, ownerConfirmed, purpose} = opts;
  requireKey(scope); requireKey(sourceId);
  if (!sourceCollections.has(source))throw Error('未知导出格式');
  if (session !== undefined)requireKey(session);
  if (source !== 'whalelife' && ownerConfirmed !== true)throw Error('需要本人明确授权的导出资料');
  return {scope, source, sourceId, session, life: purpose === 'life', technical: purpose === 'engineering',
    actors: new Map(), delegated: new Set()};
}
function classifyWhaleLife(r, state) {
  const invalidOrigin = r.origin?.channel !== 'web' || r.origin?.plugin !== 'core' || r.origin?.platform !== '控制台' ||
    r.senderProfile || (r.origin?.action && r.origin.action !== (state.role === 'user' ? '接收消息' : '生成回复'));
  const invalidMeta = r.type !== 'message' || !web.test(r.session ?? '') || !state.rowId || state.rowId !== r.id ||
    r.channel !== 'web' || r.account !== 'local' || r.persona_id !== 'qx' || (r.peer != null && r.peer !== r.session) ||
    r.source != null || r.kind != null || r.tool_protocol_original != null ||
    (r.external_message_id && !(typeof r.external_message_id === 'string' && webMessage.test(r.external_message_id)));
  if (invalidOrigin || invalidMeta)state.kind ??= 'pending';
  state.text = r.text;
}

function classifyDsh(r, state, ctx) {
  const isUser = r.type === 'user/message', isAssistant = r.type === 'assistant/message';
  const m = isUser ? r.data : r.data?.message;
  state.rowId = key(m?.id ?? r.id);
  state.ts = stamp(r.time);
  state.role = isUser ? 'user' : isAssistant ? 'assistant' : null;
  state.channel ??= provenance(r.data) ?? provenance(m);
  if (provenance(r.header) === 'delegated' || (r.type === 'request/header' && state.channel === 'delegated'))ctx.delegated.add(state.session);
  if (ctx.delegated.has(state.session))state.channel = 'delegated';
  if (state.channel)state.kind ??= state.channel === 'delegated' ? 'automation' : 'foreign';
  if (!ctx.life && !ctx.technical)state.kind ??= 'engineering';
  if (r.source != null || (!isUser && !isAssistant) || r.surfaceOp !== 'append' || !state.rowId || !Number.isSafeInteger(r.seq) || r.seq<0 ||
     r.data?.interrupted || (m?.role && state.role !== m.role))state.kind ??= 'pending';
  if (isUser || isAssistant) {
    if (isAssistant)state.kind ??= barrier(r.data);
    state.kind ??= barrier(m);
    if (isUser && m?.source?.kind !== 'user')state.kind ??= 'plugin';
    if (isAssistant && !ctx.actors.get(state.session))state.kind ??= 'pending';
    if (Array.isArray(m?.content) && m.content.some(x => ['tool_call', 'tool_use', 'tool-call', 'toolCall'].includes(x?.type)))state.kind = 'tool-call';
    state.text = textBlocks(m?.content);
  }
}

function classifyWorld(r, state, ctx) {
  if (!ctx.life && !ctx.technical)state.kind ??= 'engineering';
  if (r.source != null || r.schemaVersion !== 1 || !key(r.recordId) || !key(r.sourceMessageId) || !key(r.sourceSessionId) || !key(r.worldId) ||
     r.status !== 'complete' || !state.turn || !Number.isSafeInteger(r.sourceSeq) || r.sourceSeq<0)state.kind ??= 'pending';
  if (state.role === 'assistant' && ctx.actors.get(state.session) !== r.worldId+':'+state.turn)state.kind ??= 'pending';
  state.ts = stamp(r.sentAt ?? r.occurredAt);
  state.text = r.content;
}

const moveTypes = new Set(['sample', 'dialogue', 'message']);
const moveKinds = new Set(['message', 'dialogue', 'sample', 'exchange', 'positive', 'negative']);
function classifyMove(r, parent, n, state) {
  const badNode = node => node && (node.source != null || (node.type != null && !moveTypes.has(node.type)) || (node.kind != null && !moveKinds.has(node.kind)));
  if (badNode(parent) || badNode(r))state.kind ??= 'pending';
  state.role = asRole(r.role) ?? ({'千夏': 'user', '千星': 'assistant'})[r.speaker] ?? null;
  if (!asRole(state.role))state.role = null;
  if (parent)state.turn ??= 'entry:'+n;
  state.text = r.text ?? r.content ?? r.原话;
}

function classify(input, n, part, ctx, parent = null) {
  const {source, scope, sourceId} = ctx;
  const r = record(input) ? input : {};
  let kind = parent ? barrier(parent) : null;
  const fields = ['branch', 'purpose', 'domain'];
  const technical = ['whalelife', 'dsh', 'world'].includes(source) && fields.some(k => r[k] === 'engineering');
  if (technical) {
    const rest = {...r};
    for (const k of fields)if (rest[k] === 'engineering')delete rest[k];
    kind ??= barrier(rest);
  } else kind ??= barrier(input);
  const msg = source === 'dsh' ? (r.type === 'user/message' ? r.data : r.data?.message) : null;
  const state = {
    kind,
    session: key(r.session ?? r.sessionId ?? r.sourceSessionId ?? parent?.session ?? ctx.session) ?? sourceId,
    rowId: key(r.recordId ?? r.id ?? parent?.id),
    ts: stamp(r.ts ?? r.timestamp ?? r.occurredAt ?? r.observed_at ?? parent?.ts),
    role: asRole(r.role),
    text: r.text ?? r.content,
    turn: key(r.turnId ?? parent?.turnId),
    channel: provenance(parent) ?? provenance(r),
  };
  const expires = r.expiresAt ?? r.expires_at ?? msg?.expiresAt ?? msg?.expires_at ?? parent?.expiresAt;
  const expiresAt = expires == null ? null : stamp(expires);
  if (expires != null && expiresAt === null)state.kind ??= 'pending';
  const declared = [r.session, r.sessionId, r.sourceSessionId, parent?.session, msg?.session, msg?.sessionId];
  if ((ctx.session && state.session !== ctx.session) || declared.some(v => v != null && v !== state.session))state.kind = 'foreign';
  if (source === 'whalelife')classifyWhaleLife(r, state);
  else if (source === 'dsh')classifyDsh(r, state, ctx);
  else if (source === 'world')classifyWorld(r, state, ctx);
  else if (source === 'diary')state.kind ??= 'diary';
  else classifyMove(r, parent, n, state);
  if (r.role != null && (!asRole(r.role) || state.role !== r.role))state.kind ??= 'pending';
  state.kind ??= inspectText(state.text) ?? state.role ?? 'pending';
  if (state.role === 'user' && (source === 'dsh' || source === 'world'))
    ctx.actors.set(state.session, state.kind === 'user' ? (source === 'world' ? r.worldId+':'+state.turn : true) : false);
  const spoken = state.kind === 'user' || state.kind === 'assistant';
  const quoteOnly = spoken && (technical || (ctx.technical && ['dsh', 'world'].includes(source)));
  if (quoteOnly)state.kind = 'engineering-dialogue';
  const eligible = spoken && !quoteOnly;
  const channel = state.channel ?? (spoken ? ({whalelife: 'desktop', dsh: 'dsh-private', world: 'world-private', move: 'sample'})[source] : 'unknown');
  const ref = {source, sourceId, rowId: state.rowId, line: n, part, channel};
  if (source === 'world' && spoken)ref.sourceMessageId = r.sourceMessageId;
  if (source === 'whalelife' && spoken && state.role === 'user' && typeof r.external_message_id === 'string' && webMessage.test(r.external_message_id))
    ref.messageId = r.external_message_id;
  const id = 'line-'+hash([scope, source, sourceId, state.session, state.rowId ?? n, part]);
  return {id, ref, scope, source, sourceId, session: state.session, turn: state.turn, kind: state.kind,
    role: spoken ? state.role : null, text: spoken ? state.text : '', ts: state.ts, eligible,
    ...(quoteOnly ? {quoteOnly: true} : {}), ...(expiresAt != null ? {expiresAt} : {})};
}
function unpack(row, source) {
  if (source !== 'move' || !record(row))return null;
  if (Array.isArray(row.messages) && row.messages.length)return row.messages;
  const u = row.user ?? row.千夏, a = row.assistant ?? row.千星;
  if (typeof u === 'string' && typeof a === 'string')return [{role: 'user', text: u}, {role: 'assistant', text: a}];
  return null;
}
// The archive retains protocol records. The next private request, unlike the
// tool's in-flight reply, only needs the conversation. Identify DSH pairs
// before filtering the receipt that establishes their provenance.
export function lifeContextRows(rows, session, {verified, candidates} = {}) {
  if (!web.test(session))return rows;
  let turn, request, legacyReceipt, delegated = false, excluded;
  const exclude = row => {excluded ??= new Set(); excluded.add(row);};
  for (const row of rows) {
    if (row?.session === session && row.persona_id === 'qx' && row.type === 'plugin_context') {exclude(row); continue;}
    if (row?.session !== session || row.peer !== session || row.channel !== 'web' || row.account !== 'local' ||
       row.persona_id !== 'qx' || row.context_scope)continue;
    const handoff = row.type === 'tool' && row.name === 'qx_dsh_handoff' && row.origin?.plugin === 'qx-life';
    const chat = row.type === 'message' && row.origin?.plugin === 'core' && row.origin.channel === 'web';
    const contact = row.qx_life_contact === true && row.role === 'assistant' &&
      row.origin?.plugin === 'qx-life' && row.origin.channel === 'web';
    if (row.type === 'message' && barrier(row, contact)) {exclude(row); continue;}
    if (!handoff && !chat)continue;
    const linked = row.qx_turn;
    if (linked !== turn) {
      turn = linked;
      request = legacyReceipt = undefined;
      delegated = false;
    }
    if (handoff) {
      excluded ??= new Set();
      excluded.add(row);
      if (request)excluded.add(request);
      delegated = true;
      if (!linked)legacyReceipt = row;
    } else if (row.role === 'user') {
      if (linked ? row.id !== linked : String(row.external_message_id ?? '').startsWith('nudge_') || verified?.has(row))continue;
      if (candidates && legacyReceipt && row.external_message_id && stamp(legacyReceipt.ts)) {
        if (!candidates.has(legacyReceipt))candidates.set(legacyReceipt, []);
        candidates.get(legacyReceipt).push(row);
      }
      request = row;
      delegated = false;
    } else if (row.role === 'assistant') {
      if (delegated)excluded.add(row);
      request = legacyReceipt = undefined;
      delegated = false;
    }
  }
  return excluded ? rows.filter(row => !excluded.has(row)) : rows;
}
const executionFiles = /^\d{17}_[a-f0-9]{32}\.jsonl$/u;
const executionMeta = /^\{"seq":\d+,"ts":"[^"]+","kind":"(?:start|context|tool_start|input_appended)","data":/u;
const appendKey = (id, ts) => JSON.stringify([id, ts]);
const absentEvidence = error => {
  if (!['ENOENT', 'EPERM', 'EACCES'].includes(error.code))throw error;
  return [];
};
async function executionAppends(path) {
  const records = new Set();
  const lines = createInterface({input: createReadStream(path, {encoding: 'utf8'}), crlfDelay: Infinity});
  let local = false, persona = false, handoff = false;
  for await(const line of lines) {
    if (!executionMeta.test(line))continue;
    let row;
    try {row = JSON.parse(line);} catch {continue;}
    const {kind, data} = row;
    if (kind === 'start')local = data?.kind === 'conversation' && data.origin?.plugin === 'core' && data.origin.channel === 'web';
    if (kind === 'context')persona = data?.persona === 'qx' && !data.context_scope;
    if (kind === 'tool_start' && data?.tool === 'qx_dsh_handoff' && data.origin?.plugin === 'qx-life')handoff = true;
    if (kind === 'input_appended' && typeof data?.message_id === 'string' && typeof data.received_at === 'string')
      records.add(appendKey(data.message_id, data.received_at));
  }
  return local && persona && handoff ? [...records] : [];
}
// Older web turns did not persist a shared ID. Consult only the original host
// run active at the receipt time and cache its typed append IDs, not its prose.
export function createLifeContextRows(host) {
  if (!host)return lifeContextRows;
  const root = join(host, 'logs', 'executions'), sessions = new Map(), runs = new Map();
  const MAX_CACHE = 64;
  const put = (map, k, v) => {map.delete(k); map.set(k, v); if (map.size>MAX_CACHE)map.delete(map.keys().next().value); return v;};
  const indexes = async session => {
    try {
      const folder = join(root, session);
      const [rootStat, dirStat] = await Promise.all([lstat(root), lstat(folder)]);
      if (!rootStat.isDirectory() || !dirStat.isDirectory())return [];
      const cached = sessions.get(session);
      if (cached && cached.mtimeMs === dirStat.mtimeMs)return cached.files;
      const files = (await readdir(folder, {withFileTypes: true})).filter(file => file.isFile() && executionFiles.test(file.name))
        .map(file => file.name).sort();
      put(sessions, session, {mtimeMs: dirStat.mtimeMs, files});
      return files;
    } catch (error) {return absentEvidence(error);}
  };
  const readRun = async path => {
    try {
      const st = await lstat(path);
      if (!st.isFile())return new Set();
      const cached = runs.get(path);
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size)return cached.ids;
      const ids = new Set(await executionAppends(path));
      put(runs, path, {mtimeMs: st.mtimeMs, size: st.size, ids});
      return ids;
    } catch (error) {return new Set(absentEvidence(error));}
  };
  return async(rows, session) => {
    const candidates = new Map(), direct = lifeContextRows(rows, session, {candidates});
    if (!candidates.size)return direct;
    const files = await indexes(session), verified = new Set();
    for (const [receipt, inputs] of candidates) {
      const at = new Date(receipt.ts).toISOString().replace(/\D/gu, '');
      const name = files.findLast(file => file.slice(0, 17) <= at);
      if (!name)continue;
      const ids = await readRun(join(root, session, name));
      for (const input of inputs)if (ids.has(appendKey(input.external_message_id, input.ts)))verified.add(input);
    }
    return verified.size ? lifeContextRows(rows, session, {verified}) : direct;
  };
}
export function extractDialogue(rows, options = {}) {
  if (!Array.isArray(rows))throw Error('对话必须为记录数组');
  const ctx = scopeContext(options);
  return rows.flatMap((r, i) => {
    const group = unpack(r, ctx.source), line = r?.[originalLine] ?? i+1;
    return group ? group.map((m, j) => classify(m, line, j+1, ctx, r)) : classify(r, line, 0, ctx);
  });
}


/** Complete paragraphs only, preserving delimiters and UTF-16 offsets into the source.
 * A single oversized paragraph remains whole, flagged so callers can skip it.
 */
export function paragraphChunks(row, budget = 800) {
  if (!row?.eligible || !row.text)return [];
  if (!Number.isSafeInteger(budget) || budget<1)throw Error('无效段长');
  const out = [];
  let from = 0, until = 0, count = 0;
  function emit() {
    if (until>from)out.push({text: row.text.slice(from, until), oversize: count>budget,
      ref: {...row.ref, start: from, end: until}, id: row.id, ts: row.ts, role: row.role});
    from = until; count = 0;
  }
  function append(end) {
    const len = [...row.text.slice(until, end)].length;
    if (len+count>budget)emit();
    until = end; count += len;
  }
  for (const hit of row.text.matchAll(/(?:\r?\n[ \t]*){2,}/gu))append(hit.index+hit[0].length);
  append(row.text.length); emit();
  return out;
}
/** Parse one owner-selected file only. No traversal, storage access, prompt rendering
 * or import side effects. Reject malformed input as a whole, never echo raw text.
 */
export function parseDialogueFile(name, text, source) {
  if (typeof name !== 'string' || typeof text !== 'string' || !sourceCollections.has(source))
    throw Error('请选择明确的资料类型和 UTF-8 文件');
  const input = text.replace(/^\uFEFF/u, '');
  if (/\.(?:ndjson|jsonl)$/iu.test(name)) {
    const rows = [];
    let n = 0;
    for (const line of input.split(/\r?\n/u)) {
      n++;
      if (!line.trim())continue;
      let row;
      try {row = JSON.parse(line);} catch {throw Error('第 '+n+' 行不是有效 JSON');}
      if (!record(row))throw Error('第 '+n+' 行需要是记录对象');
      Object.defineProperty(row, originalLine, {value: n}); rows.push(row);
    }
    return rows;
  }
  if (/\.json$/iu.test(name)) {
    let file;
    try {file = JSON.parse(input);} catch {throw Error('文件不是有效 JSON');}
    if (Array.isArray(file))return file;
    if (!record(file))throw Error('需要记录或记录数组');
    const list = file[sourceCollections.get(source)];
    if (!Array.isArray(list))return [file];
    const denied = barrier(file) || barrier(file.header ?? {});
    if (denied) {
      const channel = provenance(file);
      // Keep only the transport category; never promote rejected body data.
      let placeholder = {type: 'background'};
      if (channel === 'delegated') placeholder = {type: 'background', delegated: true};
      else if (channel === 'qq-group') placeholder = {type: 'background', channel: 'qq', conversationType: 'group'};
      else if (channel === 'qq-private') placeholder = {type: 'background', channel: 'qq', conversationType: 'private'};
      return list.map(() => ({...placeholder}));
    }
    if (source !== 'dsh')return list;
    // A delegated/forked event must not be promoted by export wrappers.
    return list.map(e => {
      const headerSession = file.header?.id;
      if (headerSession != null && [e?.session, e?.sessionId, e?.sourceSessionId].some(v => v != null && v !== headerSession))
        throw Error('档案会话与消息来源冲突');
      return {...e, session: headerSession ?? e?.session,
        inherited: e?.inherited || e?.seq<(file.inheritedEventCount ?? 0)};
    });
  }
  if (/\.(?:md|txt)$/iu.test(name)) {
    if (source === 'diary')return [{type: 'diary', body: input}];
    if (source === 'move') {
      // Deliberately narrow plain-text label convention. Unknown prose does
      // not inherit the previous speaker; multiline examples should use JSON.
      const rows = [];
      let n = 0;
      for (const line of input.split(/\r?\n/u)) {
        n++;
        if (!line.trim())continue;
        const m = /^(?:[-*] )?(千夏|千星|用户|user|assistant)[：:](.*)$/u.exec(line);
        const entry = m ? {role: ['千星', 'assistant'].includes(m[1]) ? 'assistant' : 'user', text: m[2]} : {};
        Object.defineProperty(entry, originalLine, {value: n}); rows.push(entry);
      }
      return rows;
    }
  }
  throw Error('请使用 JSON、JSONL 或已支持的标注文本格式');
}
const originalLine = Symbol('originalLine');
