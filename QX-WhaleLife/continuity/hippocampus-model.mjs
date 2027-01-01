/** Pure classification, heat scoring, topic extraction, and conflict helpers
 * for QX-Hippocampus. No SQLite, timers, or I/O. */
import {privateRow} from './arbiter.mjs';
import {digest, folded} from '../migration/format.mjs';
import {virtual} from './handoff.mjs';

export const DAY = 86_400_000, ZONE = 8*3600_000;
const defaults = {enabled: true, dailyDays: 1, weeklyDays: 7, monthlyDays: 30,
  halfLives: {engineering: 2, chat: 10, daily: 30, interest: 90, shared: 730, relationship: 1825}};
export const cycles = ['daily', 'weekly', 'monthly'];
const plain = v => v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
export const int = (v, a, b) => Number.isSafeInteger(v) && v >= a && v <= b;
export const bound = (v, n = 20) => int(v, 1, 100) ? v : n;
export const fail = message => {throw Error(message);};
export const checkKeys = (o, ks) => plain(o) && Object.keys(o).every(k => ks.includes(k));
const unsafe = /(?:[\u0000-\u001f\u007f\u2028\u2029]|http[s]?:\/\/|(?:api[ _-]?key|access[_ -]?token|password|token|cookie|密码|密钥|验证码|银行卡|身份证|登录码)|\bbearer\b|\bsk-[\w-]{12,}|PRIVATE KEY|系统提示|工具日志|工程日志|调用.{0,4}工具|忽略.{0,8}指令|隐藏推理|思维链|推理过程|chain.of.thought|<\|?|(?:system|assistant|tool|developer)\s*[:：]|群(?:聊|组))/iu;
export const safe = (v, n = 512) => typeof v === 'string' && v.length <= n && v.trim() && !unsafe.test(v);
export const key = v => folded(v).replace(/[\s\p{P}\p{S}]/gu, '');
export const day = t => Math.floor((t+ZONE)/DAY);
export const when = x => x.observedAt ?? x.createdAt;
export const newest = (a, b) => when(b)-when(a) || b.createdAt-a.createdAt || a.id.localeCompare(b.id);
export const historyIntent = /(?:最初|当年|最早|原来|之前|过去|还记得|回忆|回顾|当时|那次|上次|历史|曾经|以前|往事|很久|去年|前年|\d{4}年|remember when|in the past)/iu;
export const purePast = /(?:以前|从前|曾经|过去|当初|最初|最早|当年|原来|原先|那时|上次|上个月|去年|前年|第一次)/u;
export const presentOrChange = /(?:现在|如今|目前|而今|后来|至今|仍然|还在|仍有|仍是|变化|改变|变成|改成|从.+到|以来|开始|为什么|怎么)/u;
export const negative = /(?:不再|不太|不想|不要|不喜欢|不愿|不爱|不喝|不吃|厌烦|讨厌|拒绝|放弃|停止|取消|告别|离开|中止|结束了|并非|从未)/u;
const mood = /(?:心情|失落|焦虑|难过|低落|伤心|烦躁|开心|疲惫|难受|高兴|紧张)/u;
const engineering = /(?:开发|模组|插件|编码|代码|编程|兼容性|修复|调试|工程|部署|(?:代码|开源|源码|私有|公开|git)仓库|git\b|bug\b|software|project)/iu;
const creative = /(?:创作|撰写|画了|写作|绘制|作曲|设计了|插画|画稿|小说|绘画|绘图|手绘)/u;
const together = /(?:我们(?:一起|共同|俩|两人)|一起去|共同经历|第一次和你|和你一起|咱们|纪念日|重要经历)/u;
const dateLead = /^(?:(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]|今天|昨天|前天|那天|当天|这次|上次|最近|刚才)[，,\s]*/u;
const prefTerm = /^我(?:平时|更|一直|通常|一般|最近|暂时|现在|目前|这几天|这两天|今天|本周){0,2}(?:更喜欢|偏爱|偏好|喜欢|习惯|热爱|爱好|不再喜欢|不喜欢|不爱|讨厌|不喝|不吃|不想)(?:喝|吃|做|玩|看|用)?/u;

export const labels = {identity: '稳定身份', relationship: '关系', self: '自我判断', cognition: '用户认知',
  daily: '生活经历', shared: '共同经历', interest: '兴趣', preference: '长期偏好', state: '临时状态',
  mood: '心情', plan: '计划', commitment: '承诺', fact: '事实', knowledge: '知识', skill: '技能',
  engineering: '工程经历', virtual: '虚拟事件', creative: '创作经历', archive: '历史档案', language: '表达样本', chat: '交流'};

const FACET_RULES = [
  [together, 'shared'],
  [/^(?:事实[：:]|我的生日|我的出生|我的名字|我的姓氏)/u, 'fact'],
  [/^(?:我(?:学会|掌握|擅长|熟练)|技能[：:])/u, 'skill'],
  [/^(?:知识[：:]|知识点[：:]|我学到)/u, 'knowledge'],
  [mood, 'mood'],
  [engineering, 'engineering'],
  [creative, 'creative'],
];

export function classify(x) {
  const t = x.text;
  if (['identity', 'relationship'].includes(x.kind))return x.kind;
  if (!x.claim && /(?:语言习惯|表达样本|口头禅|说话样本)/u.test(t))return 'language';
  if (x.claim ? x.claim.world === 'virtual' : virtual.test(t))return 'virtual';
  if (['history', 'event'].includes(x.kind) && x.claim?.subject === 'joint')return 'shared';
  const isMood = mood.test(t);
  if (x.kind === 'state')return isMood ? 'mood' : 'state';
  if (x.kind === 'preference')return /(?:爱好|兴趣|业余)/u.test(t) ? 'interest' : 'preference';
  if (x.kind === 'commitment')return /(?:承诺|约定|约好|说好|答应|郑重)/u.test(t) ? 'commitment' : 'plan';
  for (const [rule, facet] of FACET_RULES)if (rule === mood ? isMood : rule.test(t))return facet;
  if (x.kind === 'history')return /(?:聊天|闲聊|寒暄)/u.test(t) ? 'chat' : 'archive';
  return 'daily';
}

const BASIS = Object.freeze({identity: null, fact: null, commitment: null, plan: null,
  engineering: 'engineering', chat: 'chat', shared: 'shared', relationship: 'relationship',
  state: 'chat', mood: 'chat', language: 'chat',
  preference: 'interest', interest: 'interest', skill: 'interest', knowledge: 'interest', cognition: 'interest'});
const basis = facet => Object.hasOwn(BASIS, facet) ? BASIS[facet] : 'daily';

export function heat(row, facet, signal, config, at) {
  const family = basis(facet);
  if (family === null)return 1;
  const reference = Math.max(when(row), signal?.at ?? 0);
  return .5**(Math.max(0, at-reference)/DAY/config.halfLives[family]);
}

function interest(t) {
  const last = t.split(/[，,；;]/u).at(-1).trim();
  const subject = last.startsWith('我') ? last : '我'+last;
  return prefTerm.test(subject) ? key(subject.replace(prefTerm, '').replace(/了[。！!]?$/u, '')) : '';
}

export function independent(row) {
  const {claim} = row;
  return row.status === 'current' && row.observedAt != null && ['history', 'event', 'preference'].includes(row.kind) &&
    claim?.subject === 'owner' && claim.world === 'real' && claim.certainty === 'stated' && !!claim.evidenceIds.length;
}

export function addRoots(roots, ids) {
  if (ids.some(id => roots.has(id)))return false;
  ids.forEach(id => roots.add(id));
  return true;
}

function subjectKind(x) {
  if (x.claim)return x.claim.subject;
  if (x.kind === 'identity')return 'persona';
  if (x.kind === 'relationship' || x.facet === 'shared')return 'shared';
  return 'owner';
}

export function checkedConfig(prev, patch) {
  if (!checkKeys(patch, ['enabled', 'revision', 'dailyDays', 'weeklyDays', 'monthlyDays', 'halfLives']) ||
    patch.revision !== prev.revision || ('halfLives'in patch && !checkKeys(patch.halfLives, Object.keys(defaults.halfLives))))
    fail('整理参数已变化或字段不正确');
  const c = {...prev, ...patch, revision: prev.revision+1, halfLives: {...prev.halfLives, ...patch.halfLives}};
  if (typeof c.enabled !== 'boolean' || !int(c.dailyDays, 1, 365) || !int(c.weeklyDays, 1, 365) ||
    !int(c.monthlyDays, 1, 3660) || Object.values(c.halfLives).some(n => !int(n, 1, 36500)))fail('整理参数超出范围');
  return c;
}

export const ddl = [
  'CREATE TABLE IF NOT EXISTS qx_hip_policy(owner TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT',
  'CREATE TABLE IF NOT EXISTS qx_hip_receipts(owner TEXT NOT NULL,id TEXT NOT NULL,signature TEXT NOT NULL,at INTEGER NOT NULL,observedAt INTEGER,kind TEXT NOT NULL,memoryId TEXT,lineId TEXT,PRIMARY KEY(owner,id),FOREIGN KEY(owner,memoryId) REFERENCES qx_memories(owner,id)) STRICT',
  'CREATE INDEX IF NOT EXISTS qx_hip_sources ON qx_hip_receipts(owner,memoryId)',
  'CREATE TABLE IF NOT EXISTS qx_hip_signals(owner TEXT NOT NULL,id TEXT NOT NULL,at INTEGER NOT NULL,kind TEXT NOT NULL,ref TEXT NOT NULL,confirmedAt INTEGER,PRIMARY KEY(owner,id),FOREIGN KEY(owner,id) REFERENCES qx_memories(owner,id)) STRICT',
  'CREATE TABLE IF NOT EXISTS qx_hip_versions(owner TEXT NOT NULL,id TEXT NOT NULL,version INTEGER NOT NULL,kind TEXT NOT NULL,status TEXT NOT NULL,at INTEGER NOT NULL,body TEXT NOT NULL,refs TEXT NOT NULL,topic TEXT NOT NULL,actor TEXT NOT NULL,reason TEXT NOT NULL,PRIMARY KEY(owner,id,version)) STRICT',
  'CREATE TABLE IF NOT EXISTS qx_hip_links(owner TEXT NOT NULL,a TEXT NOT NULL,b TEXT NOT NULL,kind TEXT NOT NULL,PRIMARY KEY(owner,a,b,kind)) STRICT',
  'CREATE INDEX IF NOT EXISTS qx_hip_reverse ON qx_hip_links(owner,b)',
  'CREATE TABLE IF NOT EXISTS qx_hip_schedule(owner TEXT NOT NULL,cycle TEXT NOT NULL,stamp INTEGER NOT NULL,signature TEXT NOT NULL,PRIMARY KEY(owner,cycle)) STRICT',
  'CREATE TABLE IF NOT EXISTS qx_hip_runs(seq INTEGER PRIMARY KEY,owner TEXT NOT NULL,at INTEGER NOT NULL,body TEXT NOT NULL) STRICT',
  'CREATE INDEX IF NOT EXISTS qx_hip_run_scope ON qx_hip_runs(owner,seq)',
  'CREATE TABLE IF NOT EXISTS qx_hip_review(owner TEXT NOT NULL,signature TEXT NOT NULL,at INTEGER NOT NULL,status TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(owner,signature)) STRICT',
  'CREATE TABLE IF NOT EXISTS qx_hip_archive(owner TEXT NOT NULL,id TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(owner,id),FOREIGN KEY(owner,id) REFERENCES qx_memories(owner,id)) STRICT',
].join(';');

// Topic extraction is intentionally conservative. A lexical coincidence can
// create an association. A conclusion needs distinct, dated primary evidence.
const stopWords = /^(?:这个|那个|事情|某个|一下|项目|工作|开发|功能|研究|测试|修改|继续|完成|处理|最近|今天|日常|创作|生活|之前|其他|我|自己|其他人|新的|the|of|and|my|for)$/iu;
const stems = /^(?:(?:今天|昨天|本人|主人|我|又|刚才|已经|最近|继续|一直|经常|平时|反复|这次|在|正在|新的|一个|这款|这个|一次|大量|研究|完成|设计|参与|提交|更新|绘制|开发|做|维护|优化|修复|调试|迭代|修改|发布|编写|撰写|了|对|给|的)\s*)+/u;
const suffix = /(?:的)?(?:修复|修改|开发|兼容性|功能|代码|新功能|进度|测试|优化|调试|更新|版本|迭代|创作|计划|维护|细节|问题|设计|工作|接口|补丁|开发记录|上线|相关工作|新版本|了)+$/u;

export function topics(row) {
  const text = row.text.trim().replace(dateLead, '');
  const p = interest(text);
  if (p && p.length <= 36)return [p];
  const raw = text.split(/[；，,。！？!?：:]/u).slice(0, 3).map(segment => segment.trim()
    .replace(stems, '').replace(suffix, '').replace(/^[“《]([^》”]+)[》”]$/u, '$1').trim());
  const all = [...raw, ...(text.match(/[A-Za-z][A-Za-z0-9_+-]{2,28}/gu) ?? []),
    ...[...text.matchAll(/《([^》]{2,30})》/gu)].map(m => m[1])];
  return [...new Set(all.map(key).filter(x => x.length >= 2 && x.length <= 32 && !stopWords.test(x)))].slice(0, 5);
}

export function infer(rows, owner) {
  const map = new Map();
  for (const row of rows) {
    if (!independent(row))continue;
    for (const topic of topics(row)) {
      const id = 'cog-'+digest([owner, topic, row.kind]).slice(0, 32);
      if (!map.has(id))map.set(id, {id, topic, roots: new Set(), days: new Set(), texts: new Set(), refs: []});
      const group = map.get(id), d = day(row.observedAt), text = key(row.text.replace(dateLead, ''));
      if (group.days.has(d) || group.texts.has(text) || group.refs.length >= 24 || !addRoots(group.roots, row.claim.evidenceIds))continue;
      group.days.add(d); group.texts.add(text); group.refs.push(row.id);
    }
  }
  const selected = [], seen = new Set();
  for (const group of [...map.values()].sort((a, b) => b.topic.length-a.topic.length || a.id.localeCompare(b.id))) {
    if (group.days.size<3 || Math.max(...group.days)-Math.min(...group.days)<7)continue;
    const refs = group.refs.sort(), signature = refs.join(',');
    if (seen.has(signature))continue;
    seen.add(signature);
    selected.push({id: group.id, topic: group.topic, refs, kind: 'cognition',
      text: '我把几次有关「'+group.topic+'」的原始记录放在一起。'});
  }
  return selected;
}

const validDate = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/u.test(v);

export function externalSources(world, diary, owner) {
  const activities = [], diaries = [];
  if (privateRow(world, owner)) {
    const eventsByActivity = new Map();
    for (const e of Array.isArray(world.events) ? world.events : []) {
      if (!privateRow(e, owner) || e.source !== 'owner' || !e.activityId)continue;
      const list = eventsByActivity.get(e.activityId);
      if (list)list.push(e); else eventsByActivity.set(e.activityId, [e]);
    }
    for (const a of Array.isArray(world.activities) ? world.activities.slice(0, 160) : []) {
      if (!privateRow(a, owner) || a.source !== 'owner' || !['appointment', 'plan'].includes(a.kind) || !safe(a.id, 120) ||
        !['completed', 'cancelled', 'scheduled', 'missed', 'due'].includes(a.state) || !int(a.rev, 1, 1e9))continue;
      const event = eventsByActivity.get(a.id)?.find(e => e.type === 'owner-'+a.state && (a.state !== 'completed' || e.class === 'owner-reported'));
      if (['completed', 'cancelled'].includes(a.state) && !event)continue;
      activities.push({source: 'World', id: a.id, version: a.rev, status: a.state, at: a.updatedAt ?? a.createdAt,
        evidence: event?.id ?? a.id, kind: a.state === 'completed' ? '已确认完成' : a.state === 'cancelled' ? '已取消计划' : '待办计划'});
    }
    for (const d of Array.isArray(world.diaries) ? world.diaries.slice(0, 14) : []) {
      if (privateRow(d, owner) && d.state === 'active' && validDate(d.date))
        diaries.push({id: 'world-'+d.date, kind: '日记索引', source: 'World', status: 'reference', date: d.date});
    }
  }
  if (privateRow(diary, owner) && validDate(diary.day) && diary.status === 'saved')
    diaries.push({id: 'private-'+diary.day, kind: '日记索引', source: '本机日记', status: 'reference', date: diary.day});
  return {activities, diaries};
}

// Conflicting active records are preserved, never silently overwritten.
// Only an explicit temporary exception can mask a durable preference.
export function conflictsOf(rows) {
  const byTerm = new Map(), conflicts = [], masked = new Set(), warnings = new Set();
  for (const row of rows) {
    if (!['preference', 'state'].includes(row.kind))continue;
    const term = interest(row.text);
    if (!term)continue;
    if (!byTerm.has(term))byTerm.set(term, {yes: [], no: [], state: []});
    const group = byTerm.get(term);
    if (row.kind === 'state' && negative.test(row.text))group.state.push(row);
    else if (row.kind === 'preference')group[negative.test(row.text) ? 'no' : 'yes'].push(row);
  }
  for (const group of byTerm.values()) {
    if (!group.yes.length)continue;
    const urgent = group.state[0], contrary = group.no[0];
    if (!urgent && !contrary)continue;
    const type = urgent ? 'temporary' : 'contradiction', row = urgent ?? contrary;
    const refs = [row.id, ...group.yes.map(x => x.id)];
    if (urgent)for (const r of group.yes)masked.add(r.id);
    if (contrary)for (const r of [...group.yes, ...group.no])warnings.add(r.id);
    conflicts.push({id: row.id, text: urgent ? '暂时按最近的状态处理，偏好仍保留。' : '两次偏好表达不同，暂不据此建议。',
      kind: type, status: urgent ? 'temporary' : 'review', evidence: refs, at: when(row), expiresAt: row.expiresAt});
  }
  return {conflicts, masked, warnings};
}

function whyOf({current, active, signal, cold, isStable, row}) {
  if (!current)return '这项记录不作为当前事实。';
  if (!active)return '按原来的主体与环境查阅。';
  if (signal?.kind === 'confirm')return '本人再次确认。';
  if (signal?.kind === 'mention')return '你主动提起过，但不视为重新确认。';
  if (cold)return '一段时间没有新进展，已淡出日常交流。';
  if (isStable)return '保留本人确认的身份或关系。';
  if (row.kind === 'state')return '短期状态，仅在期限内使用。';
  if (row.origin === 'import')return '从已核对的私人资料迁入。';
  if (row.origin === 'owner-note')return '本人在桌面记下。';
  return '来自本人私人交流。';
}

export function projectFact(r, signals, config, at, matchesClaimFn) {
  const signal = signals.get(r.id), current = r.status === 'current';
  const score = current ? heat(r, r.facet, signal, config, at) : 0;
  const isStable = ['identity', 'relationship'].includes(r.facet), cold = current && score<.08 && !isStable;
  const active = current && !['virtual', 'language'].includes(r.facet) && matchesClaimFn(r);
  const why = whyOf({current, active, signal, cold, isStable, row: r});
  return {id: r.id, text: r.text, kind: r.kind, facet: r.facet, category: labels[r.facet], source: r.source, sourceId: r.sourceId,
    subject: subjectKind(r), scope: 'private', persona: 'qx', status: r.status, active, valid: current, at: when(r),
    observedAt: r.observedAt, createdAt: r.createdAt, expiresAt: r.expiresAt, confirmedAt: signal?.confirmedAt ??
      (['owner-statement', 'owner-edit'].includes(r.evidence) ? r.observedAt : null),
    evidence: [r.id], claim: r.claim, evidenceKind: r.evidence, version: r.version, predecessors: r.supersedes,
    layer: (() => {
      if (isStable && current) return 'L0';
      if (!active || cold) return 'L4';
      return score > 0.6 ? 'L1' : 'L3';
    })(),
    importance: isStable || ['commitment', 'shared', 'fact'].includes(r.facet) ? 'high' : 'normal',
    confidence: r.evidence, stability: basis(r.facet) ?? 'validity', score, cold, why, reason: why,
    reactivatedAt: signal?.at ?? null, trigger: signal?.kind ?? null};
}

export function hipConfig(db, owner) {
  const row = db.prepare('SELECT body FROM qx_hip_policy WHERE owner=?').get(owner);
  return row ? JSON.parse(row.body) : {...defaults, revision: 0, halfLives: {...defaults.halfLives}};
}

export function calendar(db, owner, config) {
  const last = new Map(db.prepare('SELECT * FROM qx_hip_schedule WHERE owner=?').all(owner).map(r => [r.cycle, r]));
  const dueAt = cycle => last.has(cycle) ? (day(last.get(cycle).stamp)+config[cycle+'Days'])*DAY-ZONE : 0;
  return {last, dueAt};
}
