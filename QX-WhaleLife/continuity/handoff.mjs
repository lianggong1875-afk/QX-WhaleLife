/** 可重建的 L2 对话衔接投影、原话摘录与日记证据筛选引擎；不调用模型、不写事实账本且回执不落明文正文。 */
// Rebuildable L2 projection. No model, no fact writes and no raw text in receipts.
import {createHash} from 'node:crypto';

const MODES = ['native', 'third', 'first', 'quotes', 'guarded'];
const OWNER = 'native-desktop-owner';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const size = text => Array.from(text).length;
const key = text => text.normalize('NFKC').replace(/[\s\p{P}]/gu, '').toLowerCase();
const validId = id => typeof id === 'string' && !!id && id.length <= 256 && !/[\u0000-\u001f]/u.test(id);
const clamp = (n, min, max, def) => Number.isSafeInteger(n) ? Math.min(max, Math.max(n, min)) : def;
const active = (r, now) => r && r.withdrawnAt == null && !r.withdrawn && r.revokedAt == null && !r.revoked && !r.deleted && !r.excluded && !r.context_excluded
  && (r.status == null || ['active', 'current', 'confirmed'].includes(r.status))
  && (r.expiresAt == null || timestamp(r.expiresAt)>now)
  && (r.observedAt == null || timestamp(r.observedAt) <= now && timestamp(r.observedAt) != null);
const modes = mode => MODES.includes(mode) ? mode : (/^A[1-5]$/u.test(mode) ? MODES[Number(mode[1])-1] : 'native');
const invalidTypes = new Set(['summary', 'diary', 'inference', 'review', 'tool', 'tool_result', 'virtual', 'plugin', 'sample', 'handoff', 'engineering', 'candidate']);
const sayNothing = /【(?:本轮插件|插件保存|历史对话引用|工具执行|检索片段|长期日记|短期上下文|交接便签)|^\s*(?:压缩摘要|系统提示|来源字段|第三人称摘要|\/[a-z])|(?:<\|(?:tool|im_|end)|\[\[img:)/iu;
const dangerous = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]|(?:\b(?:api[_-]?key|token|password)\s*[:=]|bearer\s+\w+|sk-[\w-]{10,})/iu;

// A regular message can still contain command transcripts or an old model's
// pickup instructions. The archive is searchable elsewhere; do not treat these
// as life context or embed them in a quotation, even when they are inline.
const nonConversation = /(?:\bpickup[\s_-]?hint\b|(?:读|加载|查阅)(?:取)?(?:最近|最后)\s*\d+\s*(?:条|句|轮)|(?:交接(?:标题|摘要|笔记|报告|便签|提示)|工具(?:清单|列表|调用|输出|结果)\s*[:：=\[]|终端(?:指令|命令)|运行命令|工程报告|测试报告|构建日志|执行日志|程序日志)|\x60{3}|(?:^|\n)\s*(?:#{1,6}\s|(?:bash|shell|cmd|console|terminal|powershell|tool|system|developer|assistant)\s*[:：]|[$>]\s)|\b(?:node(?:\.exe)?|npx|npm|pnpm|yarn|bun|python[23]?|powershell|pwsh|bash|cmd(?:\.exe)?|sh|curl|git|pip[3]?|pytest|cargo|docker|deno)\s+[-./\\\w"']|(?:运行|执行|调用|跑一下|先读|请读)\s*(?:node|python|npm|终端|\S+\.(?:js|mjs|jsonl|ps1|py))|(?:^|\n)\s*(?:操作步骤|工作交接|接续指令|交接|下一步|执行结果|待办清单|项目进度)\s*[:：]|(?:\b(?:tool_calls?|tool_result|function_call|tool_use|tool_choice|inspect_execution)\b|<\/?(?:tool|system|function|developer)\b))/iu;
const channelOf = source => ({whalelife: 'desktop', dsh: 'dsh-private', world: 'world-private'})[source];

function timestamp(value) {
  if (Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000)return value;
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:[+-]\d\d:\d\d|Z)$/u.test(value))return null;
  const n = Date.parse(value);
  if (!Number.isFinite(n) || Number(value.slice(11, 13))>23)return null;
  const day = Date.parse(value.slice(0, 10)+'T00:00:00Z');
  return Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === value.slice(0, 10) ? n : null;
}

function clean(row) {
  return typeof row?.text === 'string' && !!row.text.trim() && row.text.length <= 64000 &&
    !sayNothing.test(row.text) && !dangerous.test(row.text) && !nonConversation.test(row.text.normalize("NFKC"));
}
function privateRow(row, scope, session, now) {
  return clean(row) && validId(row.id) && row.scope === scope && (!session || row.session === session)
    && ['whalelife', 'dsh', 'world'].includes(row.source) && row.ref?.source === row.source
    && validId(row.ref?.rowId) && validId(row.ref?.sourceId) && row.ref.sourceId === row.sourceId
    && (row.ref.channel == null || row.ref.channel === channelOf(row.source))
    && (row.channel == null || row.channel === channelOf(row.source) || row.channel === 'web' && row.source === 'whalelife')
    && !row.engineering && !row.tool_protocol_original && !row.tool_calls && !row.tool_call_id
    && !['engineering', 'project', 'task', 'tool', 'group', 'public'].some(v => [row.domain, row.branch, row.purpose].includes(v))
    && row.eligible === true && ['user', 'assistant'].includes(row.kind) && row.role === row.kind
    && !row.groupId && !row.group_id && !row.shared_space && !row.transient && !row.context_scope && !row.summary
    && active(row, now) && !(timestamp(row.ts)>now);
}

function reference(row, kind, role) {
  // A receipt stores only provenance. Chat bodies stay in the native archive / rebuildable index.
  const ref = row.ref;
  const sourceRef = typeof ref === 'object' && ref ? Object.fromEntries(
    ['id', 'rowId', 'recordId', 'messageId', 'source', 'sourceId', 'index', 'line', 'offset', 'start', 'end', 'part'].filter(k =>
      validId(ref[k]) || Number.isSafeInteger(ref[k])).map(k => [k, ref[k]])
  ) : validId(ref) ? ref : null;
  const channel = channelOf(row.source) ?? null;
  if (channel && sourceRef && typeof sourceRef === 'object')sourceRef.channel = channel;
  return {id: row.id, ref: sourceRef, role, kind, channel, ts: timestamp(row.ts ?? row.observedAt) === null ? null : row.ts ?? row.observedAt};
}
function dateLabel(row) {
  const raw = row.ts ?? row.observedAt;
  return timestamp(raw) === null ? '时间未记清' : typeof raw === 'string' ? raw.slice(0, 10) : new Date(raw).toISOString().slice(0, 10)+' UTC';
}
function sourceIds(r) {
  return [r.id, r.ref?.id, r.ref?.messageId, r.ref?.rowId, r.ref?.recordId, typeof r.ref === 'string' ? r.ref : null].filter(validId);
}
function retiredIndex(invalidated) {
  const blocked = new Set(), phrases = new Set();
  for (const row of invalidated) {
    if (!row || row.withdrawnAt != null || row.withdrawn || row.revoked)continue;
    for (const id of [...sourceIds(row), row.sourceId])if (validId(id))blocked.add(id);
    if (clean(row))phrases.add(key(row.text));
  }
  return row => {
    if (sourceIds(row).some(id => blocked.has(id)))return true;
    const subject = key(row.text);
    for (const value of phrases)if (value === subject || value.length >= 4 && subject.includes(value))return true;
    return false;
  };
}

const correction = /(?:误判|误会|弄错|说错|判断错|理解错|搞错|更正|纠正|看错|应当是|其实是|并不是|不是.+而是)/u;
const cancellation = /(?:撤销|撤回|收回|取消|改口|不同意|没同意|没答应|没确认|未确认|没批准|没做|不能确认|不执行|不批准|不要|不做了|决定不|并未|作罢|别再|先停|改主意|改成|换成|作废|算了|不看了|不去[了啦]|不想.+了|不再|暂时不|没有冲突|不算数|放弃了|别.+了)/u;
const future = /(?:同意|确认|决定|答应|承诺|安排|约定|会去|先去|预订|准备|打算|约好|计划|今晚|稍晚|下次|要去|想要|想去|想看|想试|想吃|想听|想喝|要不|明天|后天|下周|到时|待办|提醒|记得|还没|未决定|回头|稍后|打个算|考虑)/u;
const unsure = /(?:可能|或许|大概|猜|估计|说不准|说不定|不确定|似乎|假如|也许|好像|不一定|万一|如果|要是)/u;
const question = /[?？]|[吗么嘛][。！!…~～\s]*$/u;
const unrealized = /(?:以为|差点(?:儿)?(?:以为|就|把))/u;
export const virtual = /(?:虚拟|游戏[里中内]|梦[里中]|剧本中|房间里模拟|模拟世界|模拟活动|虚构|扮演|角色活动|World[内中里])/iu;
const reported = /(?:已经|刚才|做完|完成了|看过|买了|去[了过]|吃[了过]|听了|收到[了过]|做[了过])/u;
const SCORES = Object.freeze({correction: 82, cancelled: 90, plan: 70, decision: 78, pending: 75, question: 45, proposal: 35, reported: 28, topic: 25, uncertain: 24, virtual: 22});
const CLASSIFY_RULES = [
  [virtual, 'virtual'],
  [unsure, 'uncertain'],
  [correction, 'correction'],
  [question, 'question'],
  [unrealized, 'uncertain'],
  [cancellation, 'cancelled'],
  [future, 'plan'],
  [reported, 'reported'],
];
function classify(text) {
  for (const [pattern, label] of CLASSIFY_RULES) {
    if (pattern.test(text)) return label;
  }
  return 'topic';
}
const ending = text => /[。？！.!?…]$/u.test(text) ? text : text + '。';
function article(text) {
  // Use complete short statements only. In particular, never cut off the
  // second half of a negation/correction just to fit a budget.
  const s = text.trim();
  if (size(s) <= 90 && !/[\r\n]/u.test(s))return s;
  // Only a final complete paragraph may stand alone. Never peel the front
  // clause off a long reversal, conditional or reported speech, even at a
  // paragraph boundary. Keep an ID-only pointer where a whole row won't fit.
  if (cancellation.test(s) || unsure.test(s) || correction.test(s) || virtual.test(s) ||
      /[“”「」:：]|但|不过|除非|前提|仅在|并不|不能|不算|没有同意/u.test(s))return;
  const paragraphs = s.split(/\r?\n[\t ]*\r?\n/u);
  if (paragraphs.length <= 1)return;
  const last = paragraphs.at(-1).trim();
  if (size(last) <= 90 && !/[\r\n]/u.test(last) && /[。！？.!?]$/u.test(last))return last;
}
function sentence(row, third, raw) {
  if (!raw)return;
  const owner = third ? '用户' : '千夏', me = third ? '助手' : '我';
  const what = classify(raw), assistant = row.role === 'assistant';
  const body = raw.replace(/[。.!！]+$/u, '').replace(/^(?:嗯|唔|呃)[,，]\s*/u, '').trim();
  if (!body || /^[\s\p{P}\p{S}]+$/u.test(body))return;
  // Only attribute a proposal/reply, not the purported action. Avoid free-form
  // pronoun replacement, which can silently invert ownership or perspective.
  if (assistant) {
    if (/^是我(?:弄|看|说|搞|判断|理解)错了[。！]我撤回(?:之前|先前|原来)的判断$/u.test(body))
      return {kind: 'correction', phrase: ending(me+'承认先前判断有误，撤回了那个判断')};
    if (what === 'correction' && /^我(?:刚才|之前|先前|当时|判断|以为|的判断|可能|确实|把|弄|想|说|看|误|理解|搞)/u.test(body) &&
        !/[你他她]|[“”「」:：]|[。！？?]/u.test(body) && !body.slice(1).includes('我')) {
      return {kind: 'correction', phrase: ending(me+'当时说自己'+body.slice(1))};
    }
    const m = body.match(/^(?:(?:好[呀的啊]?[，,。 ]*)?我(?:会|打算|准备|可以|想|建议|提议)|不如)(.+)$/u);
    if (!m || /[我你他她]|[“”「」:：]|[。！？?]/u.test(m[1]) || ['virtual', 'uncertain', 'cancelled', 'correction'].includes(what))return;
    return {kind: 'proposal', phrase: ending(me+'提过可以'+m[1]+'，不代表已经做了')};
  }
  if (/[“”「」:：]|[。]/u.test(body))return;
  const own = body.startsWith('我') && !body.startsWith('我们');
  const subject = own ? body.slice(1) : body;
  if (!subject || /[我你]/u.test(subject))return;
  const prefix = third ? '' : me+'记得';
  const words = own ? owner+'说过自己'+subject : owner+'提到'+subject;
  if (what === 'virtual')return {kind: what, phrase: ending(prefix+words+'，说的是虚拟情境')};
  if (what === 'uncertain')return {kind: what, phrase: ending(prefix+words+'，当时还不能当真')};
  if (what === 'question')return {kind: what, phrase: ending(prefix+owner+'那时问过'+(own ? '自己' : '')+subject)};
  if (what === 'cancelled')return {kind: what, phrase: ending(prefix+words)};
  if (what === 'plan' && /^(?:(?:当时|现在|暂时)?还没|未决定|待确认|尚未)/u.test(subject))
    return {kind: 'pending', phrase: ending(prefix+owner+subject)};
  if (what === 'plan' && own && /^(?:同意|确认|答应|决定)/u.test(subject))
    return {kind: 'decision', phrase: ending(prefix+owner+subject)};
  if (what === 'plan' && /^(?:明天|周末|下周|回头).{0,12}再.{0,8}[，,].{0,12}想/u.test(subject))
    return {kind: what, phrase: ending(prefix+owner+'说，'+subject)};
  if (what === 'plan')return {kind: what, phrase: ending(prefix+words+'，那时还只是打算')};
  return {kind: what, phrase: ending(prefix+words)};
}


function cancelledUpdate(raw, third) {
  // Keep the correction and the new decision together. Convert only clause-
  // initial 我, never replace pronouns embedded in names or quoted speech.
  if (!(cancellation.test(raw) || correction.test(raw)) || unsure.test(raw) || virtual.test(raw) || /[“”「」:：？?你]/u.test(raw))return;
  const owner = third ? '用户' : '千夏';
  const clauses = raw.split(/(?<=[。；])/u).map(x => x.trim()).filter(Boolean);
  if (!clauses.length || clauses.length>3 || clauses.some(c => /我/u.test(c.replace(/^我(?!们)/u, ''))))return;
  const text = clauses.map(x => x.replace(/^我(?!们)/u, owner)).join('');
  if (text.startsWith(owner) && !text.slice(owner.length).includes(owner))
    return {kind: correction.test(raw) ? 'correction' : 'cancelled', phrase: ending((third ? '' : '我记得')+text)};
  return {kind: correction.test(raw) ? 'correction' : 'cancelled', phrase: ending((third ? '' : '我记得')+owner+'后来提到：'+text)};
}
function assertInputs({scope, session, rows, laterRows, invalidated, facts = [], now}, needSession, msg) {
  if (!validId(scope) || (needSession ? !validId(session) : session != null && !validId(session)) ||
      ![rows, laterRows, invalidated, facts].every(Array.isArray) || !Number.isFinite(now))throw Error(msg);
}
function dialogueContext({rows, laterRows, liveText, scope, session, invalidated, exclude, now}) {
  const invalid = invalidated.filter(r => r && (!r.scope || r.scope === scope) && (!r.owner || r.owner === scope) &&
    r.withdrawnAt == null && !r.withdrawn && !r.revoked);
  const cleanRows = rows.filter(r => privateRow(r, scope, session, now));
  if (!session && new Set(cleanRows.map(r => r.session)).size>1)return {invalid: [], all: [], activeRows: [], retired: null, candidates: []};
  // Filter partition and source first. An index callback must never receive
  // foreign, tool or untrusted data, even for the purpose of excluding it.
  const excluded = exclude?.(cleanRows) ?? [];
  if (!Array.isArray(excluded))throw Error('无法验证旧结论');
  const retired = retiredIndex([...invalid, ...excluded]);
  const counts = new Map();
  for (const r of cleanRows)counts.set(r.id, (counts.get(r.id) ?? 0)+1);
  const all = cleanRows.filter(r => counts.get(r.id) === 1);
  // A correction in the live tail may veto historic plans. Its words
  // never become part of a note or quote about the earlier prefix.
  const cancelled = r => r.role === 'user' && (cancellation.test(r.text) || correction.test(r.text)) &&
    !virtual.test(r.text) && !question.test(r.text) && !unrealized.test(r.text);
  const changedLater = session && (
    typeof liveText === 'string' && cancelled({role: 'user', text: liveText.slice(-4096)}) ||
    laterRows.some(r => privateRow(r, scope, session, now) && cancelled(r)));
  const cancelAt = changedLater ? all.length : all.findLastIndex(cancelled);
  const activeRows = all.filter((row, i) => !retired(row) &&
    !(cancelAt>i && (row.role === 'assistant' && !correction.test(row.text) || ['plan', 'cancelled'].includes(classify(row.text)))));
  const indices = new Map(all.map((row, i) => [row, i]));
  const newest = activeRows.slice(-8).filter(r => indices.get(r) >= cancelAt).reverse();
  const candidates = [...newest.filter(r => r.role === 'user'), ...newest.filter(r => r.role === 'assistant')];
  return {invalid, all, activeRows, retired, candidates};
}

function quoteText(row) {
  if (/[「」]/u.test(row.text))return;
  const when = dateLabel(row);
  const label = row.role === 'user' ? '千夏说过' : '我当时的回复（只代表说过）';
  return (when === '时间未记清' ? '' : when+' ')+label+'：「'+row.text+'」';
}

// Identical source checks for both arms of a controlled experiment. This
// helper does not read a provider's output, create a diary, or write a fact.
export function selectProgramQuotes({rows = [], laterRows = [], liveText, scope = OWNER, session,
    invalidated = [], exclude, now = Date.now(), budget = 240} = {}) {
  assertInputs({scope, session, rows, laterRows, invalidated, now}, true, '原话来源或时间无效');
  const limit = clamp(budget, 0, 1024, 240);
  const {activeRows, candidates} = dialogueContext({rows, laterRows, liveText, scope, session, invalidated, exclude, now});
  const material = [], omitted = [];
  let remaining = limit;
  for (const row of candidates) {
    const quote = quoteText(row);
    if (!quote || size(quote)>remaining) {
      if (omitted.length<2)omitted.push({...reference(row, 'quote', row.role), reason: 'reference-only'});
      continue;
    }
    material.push({quote, rank: activeRows.indexOf(row), ref: {...reference(row, 'quote', row.role), reason: 'verbatim'}});
    remaining -= size(quote);
    if (material.length >= 2)break;
  }
  material.sort((a, b) => a.rank-b.rank);
  return {text: material.map(e => e.quote).join(''), refs: [...material.map(e => e.ref), ...omitted]};
}

// The pinned native writer can select mixed rows (tools, background etc.).
// Filter the actual summarizer input separately from the archive index. ID
// and text come from trusted records, never from a model's summary output.
export function selectDiarySources({rows = [], laterRows = [], liveText, scope = OWNER, session,
    invalidated = [], exclude, now = Date.now()} = {}) {
  assertInputs({scope, session, rows, laterRows, invalidated, now}, true, '日记来源或时间无效');
  const {activeRows} = dialogueContext({rows, laterRows, liveText, scope, session, invalidated, exclude, now});
  const refs = activeRows.map(row => ({...reference(row, 'diary', row.role), reason: 'summary-source'}));
  const records = activeRows.map(({ref, role, text}, i) => ({id: ref.rowId, channel: refs[i].channel, role, ts: refs[i].ts, text}));
  return {refs, records, complete: activeRows.length === rows.length};
}

// A diary is archived verbatim but active context is rebuilt from original records.
// Model selections refer to whole original messages; neither excerpts nor new
// assertions are copied from its prose. Preserve source date and speaker.
export function diaryEvidence({records, refs}, {selected = [], mode = 'native', budget = 230, pointers = false} = {}) {
  const chosen = [], used = new Set(), texts = new Set(), sources = new Set(selected);
  const header = '以下是当时说过的话，不代表当前事实或完成结果。';
  let remaining = clamp(budget, 0, 1024, 230)-size(header);
  const add = i => {
    const row = records[i], sig = row.role+row.text;
    if (used.has(i) || texts.has(sig) || chosen.length === 4)return false;
    const name = row.role === 'user' ? '千夏' : mode === 'first' || mode === 'quotes' || mode === 'guarded' ? '我（当时的千星）' : '千星';
    const line = dateLabel(row)+' '+name+'曾说：'+JSON.stringify(row.text);
    if (size(line)+1>remaining)return false;
    used.add(i); texts.add(sig); chosen.push({i, line}); remaining -= size(line)+1;
    return true;
  };
  const addLatest = role => {for (let i = records.length-1; i >= 0; i--)if (records[i].role === role && add(i))return true; return false;};
  for (const [i, row] of records.entries())if (sources.has(row.id))add(i);
  addLatest('user');
  if (!chosen.some(({i}) => records[i].role === 'assistant'))addLatest('assistant');
  addLatest('user');
  addLatest('user');
  if (!chosen.length && !pointers)return '';
  const missed = refs.find((ref, i) => !used.has(i) && (sources.has(records[i].id) || !chosen.length));
  const pointer = pointers && missed ? '原话：'+missed.id : '';
  const lines = chosen.sort((a, b) => a.i-b.i).map(x => x.line);
  if (pointer && size(pointer)+1 <= remaining)lines.push(pointer);
  return lines.length ? [header, ...lines].join('\n') : '';
}

// No model-generated quotation, pickup header or terminal fragment can
// masquerade as program evidence; only fresh authorized records may be quoted.
export function safeDiarySummary(text) {
  return clean({text}) && !/[「」“”"]|(?:^|\n)\s*(?:[-*+]|[0-9]+[.)、]|[【#])|(?:原话|原文|引用|逐字|交接|当前任务|待执行)[：:]/u.test(text);
}

function renderMaterial(material, omitted) {
  material.sort((a, b) => a.rank-b.rank);
  const refs = [];
  let lastDate, usedRemember = false, previousIntro = false;
  const text = material.map(({line, src, reason}) => {
    refs.push({...src, reason});
    if (reason === 'paraphrase' || reason === 'verbatim') {
      const day = dateLabel(src);
      if (day === lastDate && day !== '时间未记清')line = line.slice(day.length+1);
      lastDate = day;
      if (reason === 'paraphrase' && line.startsWith('我记得')) {
        if (usedRemember)line = line.slice(3);
        usedRemember = true;
      } else if (reason === 'paraphrase' && line.includes(' 我记得'))usedRemember = true;
    }
    const intro = line.match(/^(?:(?:\d{4}-\d{2}-\d{2})(?: UTC)? )?(?:我记得)?(千夏|用户)提到/u);
    if (previousIntro && intro && line.startsWith(intro[1]+'提到'))line = '还说'+line.slice(intro[1].length+2);
    previousIntro = Boolean(intro) && !line.startsWith('还说');
    return line;
  }).join('');
  refs.push(...omitted);
  return {text, refs};
}

/** Input order is the trusted source order, not a sort by convenient dates.
 * rows: classified original dialogue only; facts: optional authorised active
 * records in the caller's private partition; invalidated: stale/retired records.
 * The current user input and the native tail are NOT previous summary material. */
export function buildHandoff({mode = 'native', rows = [], laterRows = [], liveText, scope = OWNER, session, invalidated = [], exclude, facts = [], now = Date.now(), budget = 240} = {}) {
  mode = modes(mode);
  const native = mode === 'native';
  const empty = {mode, native, id: null, text: '', refs: [], revoked: false};
  if (native)return empty;
  assertInputs({scope, session, rows, laterRows, invalidated, facts, now}, false, '交接来源或时间无效');
  const limit = clamp(budget, 0, 1024, 240);
  if (limit<24)return empty;
  const third = mode === 'third', quotes = mode === 'quotes' || mode === 'guarded';
  const {invalid, all, activeRows, retired, candidates} = dialogueContext({rows, laterRows, liveText, scope, session, invalidated, exclude, now});
  if (!retired)return empty;
  const options = [];
  for (let i = 0; i<activeRows.length; i++) {
    const row = activeRows[i], raw = article(row.text);
    const phrasing = (raw && row.role === 'user' ? cancelledUpdate(raw, third) : undefined) ?? sentence(row, third, raw);
    if (!phrasing)continue;
    const score = SCORES[phrasing.kind]+(i === 0 && activeRows.length <= 16 ? 12 : 0)+Math.min(i-activeRows.length+1, 0);
    options.push({...phrasing, row, index: i, score});
  }
  const latestTopic = options.findLast(x => x.row.role === 'user');
  if (latestTopic)latestTopic.score += 150;
  const material = [], used = new Set(), distinct = new Set();
  let total = 0;
  const add = (line, row, kind, rank, reason) => {
    const src = reference(row, kind, row.role ?? 'record'), lineKey = key(line);
    if (distinct.has(lineKey) || used.has(src.id) || size(line)+total>limit)return false;
    total += size(line); distinct.add(lineKey); used.add(src.id);
    material.push({line, src, reason, rank});
    return true;
  };
  if (mode === 'guarded') {
    for (const row of invalid) {
      const changed = timestamp(row.at);
      if (changed === null || changed>now || now-changed>7*86400000 || !validId(row.id))continue;
      if (all.some(retiredIndex([row])) && add('先前那条说法已作废，不接着用了。', row, 'invalidated', -1, 'retired'))break;
    }
  }
  // Current records come only from the caller's authority, never from a draft
  // diary, model reply, sample, inference or prior handoff.
  let factual = 0;
  for (const row of facts) {
    if (!validId(row?.id) || !['current', 'confirmed'].includes(row.status) || !clean(row) || !active(row, now) ||
        row.scope && row.scope !== scope || row.owner && row.owner !== scope || row.session && row.session !== session ||
        invalidTypes.has(row.kind) || invalidTypes.has(row.source) || row.source === 'move' || row.role === 'assistant' || row.source === 'assistant' || row.provisional || row.uncertain ||
        retired(row) || size(row.text)>90 || row.groupId || row.group_id || row.shared_space || row.transient)continue;
    if (add(ending((third ? '仍有效的记录：' : '我核对到仍有效的记录：')+row.text.trim()), row, 'confirmed', 100000, 'record'))factual++;
    if (factual === 2)break;
  }
  let lines = 0;
  for (const {row, kind, index, phrase} of options.sort((a, b) => b.score-a.score || b.index-a.index)) {
    const when = dateLabel(row), prefix = when === '时间未记清' ? '' : when+' ';
    // Leave room for one quotation when the selected mode permits it.
    if (quotes && lines>0 && total+size(prefix+phrase)>limit-Math.min(75, Math.floor(limit/4)))continue;
    if (add(prefix+phrase, row, kind, index, 'paraphrase'))lines++;
    if (lines === 5)break;
  }
  const omitted = [];
  if (quotes) {
    let added = 0;
    for (const row of candidates) {
      if (used.has(row.id))continue;
      const quote = quoteText(row);
      if (quote && add(quote, row, 'quote', activeRows.lastIndexOf(row), 'verbatim'))added++;
      else if (omitted.length<2)omitted.push({...reference(row, 'quote', row.role), reason: 'reference-only'});
      if (added >= 2)break;
    }
  }
  if (!material.length)return omitted.length ? {...empty, refs: omitted} : empty;
  const {text, refs} = renderMaterial(material, omitted);
  // Row positions are diagnostic, not identity. Reindexing a history with the
  // same source IDs must not defeat the owner's revocation of this projection.
  const stableRefs = refs.map(({ref, channel:channelFromSource, ...meta}) => {
    if (!ref?.rowId)return {...meta, ref};
    const {line, channel, ...stable} = ref;
    return {...meta, ref: stable};
  });
  const id = 'ho_'+hash([1, scope, session ?? null, mode, text, stableRefs]);
  return {id, mode, native: false, text, refs, revoked: false};
}

/** Receipts identify an exact projection (including the cited versions). Nothing
 * here can revive a withdrawn source: every read rebuilds from active input.
 * The owner can explicitly restore a receipt; it is not a general permission. */
export function openHandoffs(db, scope, {now = Date.now} = {}) {
  if (!validId(scope))throw Error('缺少交接权限域');
  db.exec('CREATE TABLE IF NOT EXISTS qx_handoffs ('+
    'scope TEXT NOT NULL, id TEXT NOT NULL, session TEXT NOT NULL, mode TEXT NOT NULL, '+
    'refs TEXT NOT NULL, createdAt INTEGER NOT NULL, revokedAt INTEGER, PRIMARY KEY(scope,id)) STRICT;'+
    'CREATE INDEX IF NOT EXISTS qx_handoffs_scope ON qx_handoffs(scope,session,createdAt DESC)');
  const find = db.prepare('SELECT * FROM qx_handoffs WHERE scope=? AND id=?');
  const save = db.prepare('INSERT INTO qx_handoffs(scope,id,session,mode,refs,createdAt) VALUES(?,?,?,?,?,?) ON CONFLICT(scope,id) DO NOTHING');
  const toggle = db.prepare('UPDATE qx_handoffs SET revokedAt=? WHERE scope=? AND id=?');
  function project(options = {}, persist = false) {
    const note = buildHandoff({...options, scope, now: options.now ?? now()});
    if (!note.id)return note;
    const session = options.session ?? options.rows?.find(r => note.refs.some(f => r.id === f.id))?.session;
    if (!validId(session))throw Error('缺少可信私聊来源');
    const inserted = persist && save.run(scope, note.id, session, note.mode, JSON.stringify(note.refs), now()).changes === 1;
    const existing = find.get(scope, note.id);
    if (existing?.revokedAt != null)return {...note, text: '', revoked: true, changed: false};
    return {...note, session, changed: Boolean(inserted)};
  }
  function set(id, revoked) {
    if (!validId(id) || !find.get(scope, id))throw Error('无此交接记录');
    toggle.run(revoked ? now() : null, scope, id);
    return {id, revoked};
  }
  // Native diaries own the body and atomic coverage. A receipt merely
  // attests which IDs were actually shown to the summarizer. Retries and
  // reindexing cannot create extra records or bypass an explicit revocation.
  function diaryKey(entry) {
    if (!validId(entry?.id) || !validId(entry.session) || !validId(entry.scope) || !validId(entry.source_revision) ||
        !Array.isArray(entry.source_ids) || !entry.source_ids.every(validId) || typeof entry.text !== 'string')
      throw Error('日记凭据不完整');
    return 'ho_'+hash(['native-diary', scope, entry.session, entry.scope, entry.id, entry.source_revision, entry.source_ids, entry.text]);
  }
  function lineage(refs) {
    return hash(refs.map(r => [r.id, r.ref?.sourceId, r.ref?.rowId, r.ref?.messageId, r.role, r.channel, r.ts]));
  }
  function inspectDiary(entry, refs) {
    const id = diaryKey(entry), existing = find.get(scope, id);
    if (!existing)return {id, status: 'unknown'};
    if (existing.revokedAt != null)return {id, status: 'revoked'};
    const receipt = JSON.parse(existing.refs), sent = Array.isArray(receipt) ? receipt : receipt.sources;
    const ids = new Set(sent.map(r => r.id));
    const exact = lineage(sent) === lineage(refs.filter(r => ids.has(r.id)));
    return {id, status: exact ? 'active' : 'stale', mode: existing.mode,
      ...(exact && receipt.template && {template: receipt.template, selected: receipt.selected})};
  }
  function recordDiary(entry, refs, mode, {template, selected = []} = {}) {
    if (!Array.isArray(refs) || !refs.length || !MODES.includes(mode) || mode === 'native' ||
        refs.some(r => r.kind !== 'diary' || r.reason !== 'summary-source' || !validId(r.id) ||
          r.ref?.sourceId !== entry.session || !entry.source_ids.includes(r.ref.rowId) ||
          r.channel !== 'desktop' || !['user', 'assistant'].includes(r.role)))throw Error('日记凭据来源无效');
    // Only the fields reconstructed by reference() may enter a receipt.
    const cleanRefs = refs.map(r => ({...reference({...r, source: 'whalelife'}, 'diary', r.role), reason: 'summary-source'}));
    const id = diaryKey(entry);
    const ids = new Set(cleanRefs.map(r => r.ref.rowId));
    const receipt = template ? {sources: cleanRefs, template, selected: selected.filter(id => ids.has(id))} : cleanRefs;
    const changed = save.run(scope, id, entry.session, mode, JSON.stringify(receipt), now()).changes === 1;
    return {...inspectDiary(entry, cleanRefs), changed};
  }
  return {
    recordDiary, inspectDiary,
    build: options => project(options, true), preview: options => project(options, false),
    revoke: id => set(id, true), restore: id => set(id, false),
    list({session, limit = 12, cards = false} = {}) {
      if (session != null && !validId(session))throw Error('无效会话');
      const fields = cards ? 'id,mode,revokedAt' : 'id,session,mode,refs,createdAt,revokedAt';
      const sql = 'SELECT '+fields+' FROM qx_handoffs WHERE scope=?'+
        (session != null ? ' AND session=?' : '')+' ORDER BY createdAt DESC,rowid DESC LIMIT ?';
      return db.prepare(sql).all(scope, ...(session != null ? [session] : []), clamp(limit, 1, 100, 12))
        .map(row => {
          const receipt = cards ? undefined : JSON.parse(row.refs);
          return {...row, ...(receipt ? {refs: receipt.sources ?? receipt,
            ...(receipt.template && {template: receipt.template, selected: receipt.selected})} : {}), revoked: row.revokedAt != null};
        });
    },
  };
}
