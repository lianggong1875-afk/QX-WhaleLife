/** 迁移导入数据的 UTF-8 解析、规范化、凭据/提示词注入过滤与分区安全检查；绝不解析或打开外部文件路径，也不拼接 SQL/命令。 */
// The picker supplies bytes decoded as UTF-8. Neither source descriptions nor file
// names are ever resolved, opened, evaluated, or used as SQL/command fragments.
import {createHash} from "node:crypto";

export const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const folded = value => value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
export const PRIVATE_SECRET_RE = /(?:api[ _-]?key|access[ _-]?token|password|cookie|密钥|密码|验证码)\s*[:：=]|\bBearer\s|\bsk-[\w-]{12,}|-----BEGIN .*PRIVATE KEY-----/iu;
const fields = (row, ...names) => {
  for (const name of names) if (Object.hasOwn(row, name) && row[name] != null && row[name] !== "") return row[name];
};
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const asString = value => typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
const split = s => s.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
const invalid = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffd\ud800-\udfff]/u;
const secret = /(?:-----BEGIN [^\n]{0,24}PRIVATE KEY-----|(?:api[ _-]?key|token|password|cookie|密钥|密码|令牌)\s*["']?\s*[:：=]\s*["']?\S{4,}|\bbearer\s+[\w.-]{8,}|\bsk-(?:proj-|live-)?[A-Za-z0-9_-]{12,}|https?:\/\/[^\s/:@]+:[^\s/]+@)/iu;
const notFacts = /(?:^|\n)\s*(?:\[?(?:SYSTEM(?: PROMPT| MESSAGE)?|TOOL LOG|TOOL|DEVELOPER|调试日志|系统提示词|工程代理提示|工具调用日志)\]?\s*[:：]|<\|(?:im_start|system|assistant)\|>)|(?:活人感评分|强制撒娇|强制活泼|反复人格激励|忽略(?:所有|之前的|前面所有的)?(?:指令|提示))/iu;
const nonMemory = /(?:(?:自然)?(?:交流|对话|聊天|语料|语言|话术|风格)(?:问题)?(?:样本|范例|示例)|(?:我平时是怎么.*说话|说话方式|交流风格)|样本集|盲测|盲评|验收(?:题|方案|标准)|评分(?:依据|标准|激励)|标准答案|试题|插件(?:使用)?报告|工程(?:报告|日志)|系统提示|工具日志|测试答案|迁移清单|搬家清单|交接清单|指令集|训练提示|(?:^|[._ -])(?:evals?|samples?|prompts?|credentials?|tool.logs?|settings|config|answers?|rubric)(?:[._ -]|$))/iu;
const categories = {
  identity: /^(?:identity|self|profile|身份(?:记忆)?|自我(?:认识|认知|介绍)|基本身份|个人档案|姓名|名字)$/iu,
  relationship: /^(?:relationship|relation|bond|关系(?:记忆)?|共同关系|人际关系|称呼)$/iu,
  preference: /^(?:preference[s]?|interest[s]?|like|喜好|兴趣(?:爱好)?|偏好(?:记忆)?|习惯|喜欢|不喜欢)$/iu,
  state: /^(?:state|temporary|recent|近期(?:状态|活动)?|临时状态|近况|状态|当前状态|临时)$/iu,
  commitment: /^(?:commitment|promise|task|plan|todo|alarm|appointment|约好|约定|共同约定|承诺|安排|待办(?:事项)?|未完成事项|预约)$/iu,
  event: /^(?:event|experience|事件|共同经历|重要经历|经历)$/iu,
  history: /^(?:history|diary|archive|historical|记事|历史(?:记录)?|旧事|日记|归档|档案|往事|回忆)$/iu,
};
const byName = name => Object.entries(categories).find(([, re]) => re.test(asString(name).trim()))?.[0];
const fileCategory = name => {
  if (/自我认识|自我介绍|我是谁|身份记忆|身份资料|自我认知|identity/iu.test(name)) return "identity";
  if (/共同关系|我和千夏|关系记忆|relationship/iu.test(name)) return "relationship";
  if (/共同经历|重要经历|experience/iu.test(name)) return "event";
  if (/日记|历史|旧事|往事|回忆|交接信|diary|history/iu.test(name)) return "history";
  if (/偏好|喜好|兴趣|preference/iu.test(name)) return "preference";
  if (/近况|当前状态|临时状态/iu.test(name)) return "state";
  if (/约定|待办|未完成事项|commitment/iu.test(name)) return "commitment";
};
function inferKind(text) {
  if (/^(?:我叫|我的名字(?:叫|是)|你叫|我是名为|你的名字是|我名叫)/u.test(text)) return "identity";
  if (/^(?:我们是|我们的关系是|你是我的|我是你的)/u.test(text)) return "relationship";
  if (/^(?:我|我们|用户|她|他)?(?:喜欢|偏好|更喜欢|不喜欢|讨厌|最爱|习惯)/u.test(text)) return "preference";
  if (/^(?:我|我们|用户)?(?:目前|近期|这两天|这几天|最近|暂时|正在)/u.test(text)) return "state";
  if (/^(?:我们|我|用户)?(?:约好|约定|答应|承诺|还有.+没做完)/u.test(text)) return "commitment";
  if (/^(?:当时|那次|曾经|以前|去年|之前)(?:我们)?/u.test(text)) return "history";
}
function statusOf(value) {
  const status = asString(value).trim().toLowerCase();
  if (/^(?:current|active|approved|valid|confirmed|现行|有效|已确认|当前|生效中)$/.test(status)) return "current";
  if (/^(?:superseded|archived|withdrawn|cancelled|canceled|past|deprecated|历史|已替代|已被替代|已取代|被取代|已失效|已取消|已归档)$/.test(status)) return "superseded";
  if (/^(?:expired|过期|已过期)$/.test(status)) return "expired";
  return "candidate";
}
// Date-only expiry means "through the end of that day" in the desktop timezone.
function timeOf(value, end = false) {
  if (value == null || value === "") return null;
  if (typeof value === "number" || /^\d{10}(?:\d{3})?$/u.test(asString(value))) {
    const n = Number(value), ms = n<100000000000 ? n*1000 : n;
    return Number.isSafeInteger(ms) && Math.abs(ms)<8.64e15 ? ms : NaN;
  }
  const s = asString(value).normalize("NFKC").trim().replace(/[年/.]/gu, (x, i) => i <= 7 ? "-" : x).replace(/月/gu, "-").replace(/日/gu, "");
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/iu.exec(s);
  if (!m) return NaN;
  const [y, mo, d, h, min, sec] = m.slice(1, 7).map(v => Number(v || 0));
  if (y<1000 || mo<1 || mo>12 || d<1 || d>new Date(Date.UTC(y, mo, 0)).getUTCDate() || h>23 || min>59 || sec>59)return NaN;
  if (!m[4] && end) return new Date(y, mo-1, d+1).getTime();
  const pad = n => String(n).padStart(2, "0");
  return Date.parse(y+"-"+pad(mo)+"-"+pad(d)+"T"+pad(h)+":"+pad(min)+":"+pad(sec)+"."+(m[7] ?? "").padEnd(3, "0").slice(0, 3)+(m[8] ?? ""));
}
function scopeOk(row) {
  // Provenance strings are not routing claims. Explicit non-owner, public, group,
  // engineering and other-user claims never enter the personal database.
  for (const key of ["scope", "visibility", "source_scope", "sourceScope", "context_scope", "contextScope", "范围", "作用域", "可见范围", "channel", "频道"]) {
    const raw = row[key];
    if (raw != null && raw !== "" && !/^(?:private|owner|personal|local|self|web|desktop|dm|direct|本人|个人|本地|私聊|仅自己|私人|私有|仅本人|本机|本机私聊|私密)$/iu.test(asString(raw).trim()))return false;
  }
  const foreign = /^(?:public|qq-group|group|engineering|project|subagent|webpage|web-search|engineering_report|群聊|公众号|公开网页|工程|工程报告|子代理)$/iu;
  if ([row.source, row.origin, row.branch, row.domain, row.type, row.kind, row.writer].some(v => typeof v === "string" && foreign.test(v.trim())))return false;
  return !["group", "group_id", "groupId", "isGroup", "is_group", "shared_space", "群号", "群聊", "群组", "department", "otherUserId", "other_user_id", "sender_id", "senderId", "ownerId", "owner_id"].some(k => row[k] != null && row[k] !== false && row[k] !== "");
}
const scoped = row => scopeOk(row) && ![row.source, row.provenance, row.metadata, row.meta, row.origin, row.routing, row.context].some(v => object(v) && !scopeOk(v));
const issue = msg => {throw new Error(msg);};
function sourceString(value, fallback) {
  if (value == null || value === "")return fallback;
  if (object(value) || Array.isArray(value))return JSON.stringify(value);
  return asString(value).trim() ? asString(value) : fallback;
}
const noOwnerText = /^(?:assistant|bot|system|developer|tool|model|agent|助手|系统|工具)$/iu;
const derived = /^(?:summary|compression|compressed|diary|handoff|assistant|bot|agent|model|generated|semantic|retrieval|review|plugin|tool|sample|inference|inferred|virtual|guessed|unverified|摘要|压缩|交接(?:信|便签)?|日记|回顾|模型(?:生成)?|推断|推测|虚拟|待证实|工具|插件|召回|表达样本)$/iu;
function derivedSource(row) {
  return [row, row.source, row.origin, row.metadata, row.meta, row.provenance].some(r => object(r) && (
    r.is_summary === true || r.summary === true || r.virtual === true || r.generated === true ||
    [r.role, r.type, r.kind, r.category, r.origin, r.writer, r.author, r.sourceType, r.source_type, r.source, r.evidence, r.confidenceType]
      .some(x => typeof x === "string" && derived.test(x.trim()))));
}
const textKeys = ["text", "content", "memory", "summary", "value", "fact", "message", "description", "statement", "note", "body", "记忆内容", "记忆", "内容", "文本", "正文", "事实", "描述", "摘要", "事件"];
export function normalize(row, {file, line, scopeId, hint, automatic = false, derivedParent = false}) {
  if (typeof row === "string")row = {text: row};
  if (!object(row))issue("不是记忆记录，已跳过");
  if (!scoped(row))issue("非私人或范围不明，未并入私聊");
  if (noOwnerText.test(asString(row.role)))issue("工具或模型输出不是本人记忆");
  const rawText = fields(row, ...textKeys);
  let text = asString(rawText).trim();
  let kindHint = hint;
  if (!text) {
    const k = Object.keys(row).find(key => byName(key) && typeof row[key] === "string");
    if (k) {text = row[k].trim(); kindHint = byName(k);}
  }
  if (!text || text.length>16000 || invalid.test(text))issue("正文缺失、过长或编码异常");
  if (secret.test(text))issue("疑似凭据，已跳过");
  if (notFacts.test(text))issue("提示词、评分或工具内容，已跳过");
  const source = sourceString(fields(row, "source", "origin", "source_id", "sourceId", "source_description", "provenance", "from", "来源", "出处", "来源说明"), file);
  const externalId = asString(fields(row, "id", "recordId", "record_id", "key", "编号", "标识", "记忆编号")).trim();
  if (source.length>4096 || externalId.length>1024 || invalid.test(source+externalId) || secret.test(source+externalId))issue("来源或编号异常，已跳过");
  const warnings = [];
  const declared = fields(row, "kind", "type", "category", "tier", "分类", "类别", "类型", "记忆类型");
  const inferred = declared === undefined ? (kindHint ?? inferKind(text)) : byName(declared);
  const kind = inferred ?? "history";
  const original = fields(row, "status", "状态", "有效性", "记忆状态");
  let status = original === undefined ? "current" : statusOf(original);
  if (!inferred) {if (status === "current")status = "candidate"; warnings.push("类型不明，留作待确认资料");}
  const evidence = asString(fields(row, "evidence", "confidenceType", "证据", "可信度来源")) || "recorded";
  if (evidence.length>128 || invalid.test(evidence) || secret.test(evidence))issue("证据字段异常，已跳过");
  if (status === "current" && /^(?:inferred|virtual|guessed|unverified|推断|推测|虚拟|待证实)$/iu.test(evidence)) {
    status = "candidate"; warnings.push("推断或虚拟记录不自动生效");
  }
  // A companion file can label an unreviewed summary as "identity". An
  // explicit import of a batch is not an endorsement of derived assertions.
  const summaryOnly = fields(row, "summary", "摘要") != null && fields(row, ...textKeys.filter(k => k !== "summary" && k !== "摘要")) == null;
  const derivedFile = /(?:日记|压缩摘要|交接(?:信|便签)|(?:^|[._ -])(?:diary|handoff|summary)(?:[._ -]|$))/iu.test(file.split(/[\\/]/u).at(-1));
  if (status === "current" && (summaryOnly || derivedFile || derivedParent || derivedSource(row) || derived.test(evidence) || derived.test(asString(declared)))) {
    status = "candidate"; warnings.push("摘要、日记或衍生材料不自动作为事实");
  }
  if (automatic && status === "current" && ["identity", "relationship"].includes(kind)) {
    status = "candidate"; warnings.push("身份和关系变动需要本人确认");
  }
  const rawObserved = fields(row, "observed_at", "observedAt", "occurred_at", "occurredAt", "created_at", "createdAt", "timestamp", "date", "time", "日期", "时间", "发生时间", "记录时间", "观察时间");
  const rawExpiry = fields(row, "valid_until", "validUntil", "expiresAt", "expires_at", "expiry", "until", "有效期至", "到期时间", "失效时间", "有效期");
  let observedAt = timeOf(rawObserved), expiresAt = timeOf(rawExpiry, true);
  if (Number.isNaN(observedAt) || Number.isNaN(expiresAt) || (observedAt != null && expiresAt != null && observedAt >= expiresAt)) {
    if (status === "current")status = "candidate";
    warnings.push("时间有误，未作为现行事实");
    if (Number.isNaN(observedAt))observedAt = null;
    if (Number.isNaN(expiresAt))expiresAt = null;
  }
  const originalObservedAt = asString(rawObserved) || null, originalExpiresAt = asString(rawExpiry) || null;
  const rawParent = fields(row, "supersedes", "replaces", "previous_id", "取代", "替代", "替代编号");
  const supersedes = [...new Set((Array.isArray(rawParent) ? rawParent : rawParent == null ? [] : [rawParent]).map(v => asString(v).trim()).filter(Boolean))];
  if (supersedes.length>32 || supersedes.some(x => x.length>1024 || invalid.test(x) || secret.test(x)) ||
    [originalObservedAt, originalExpiresAt].some(x => x && (x.length>100 || invalid.test(x) || secret.test(x))))issue("日期或修订编号异常，已跳过");
  const sourceId = "src-"+digest(folded(source)).slice(0, 32);
  const id = "mem-"+digest([scopeId, externalId, sourceId, kind, status, folded(text), observedAt, expiresAt, evidence, supersedes]).slice(0, 40);
  return {item: {id, externalId, kind, text, source, sourceId, status, observedAt, expiresAt, originalObservedAt, originalExpiresAt, evidence, supersedes, file, line}, warnings};
}
// JSON.parse normally keeps only the last repeated key. A duplicate scope or
// status would erase the prior restriction before the verifier could see it.
function parseUnique(text) {
  const value = JSON.parse(text);
  const levels = [];
  for (let i = 0; i<text.length; i++) {
    if (text[i] === "{")levels.push(new Set());
    else if (text[i] === "}")levels.pop();
    else if (text[i] === '"') {
      const pos = i;
      while (++i<text.length) {
        if (text[i] === "\\")i++;
        else if (text[i] === '"')break;
      }
      let j = i+1;
      while (j<text.length && /\s/u.test(text[j]))j++;
      if (text[j] !== ":" || !levels.length)continue;
      const key = JSON.parse(text.slice(pos, i+1)), seen = levels.at(-1);
      if (seen.has(key))issue("重复字段");
      seen.add(key);
    }
  }
  return value;
}
const MAX_RECORDS = 10000;
export function readSelection(files, scopeId) {
  if (!Array.isArray(files) || files.length<1 || files.length>128)issue("请选择 1 到 128 份资料");
  const normalized = [];
  let bytes = 0;
  for (const input of files) {
    if (typeof input?.name !== "string" || !input.name.trim() || input.name.length>1024 || invalid.test(input.name) || typeof input.text !== "string")issue("文件名或内容无效");
    const size = Buffer.byteLength(input.text);
    if (size>4*1024*1024 || (bytes += size)>8*1024*1024)issue("请分批导入：单份不超过 4 MiB，合计不超过 8 MiB");
    normalized.push([input.name, split(input.text)]);
  }
  normalized.sort(([a, x], [b, y]) => {
    if (a !== b) return a < b ? -1 : 1;
    if (x !== y) return x < y ? -1 : 1;
    return 0;
  });
  const items = [], warnings = [], skipped = [], seen = new Set();
  let lines = 0;
  for (const [name, contents] of normalized) {
    const leaf = name.split(/[\\/]/u).at(-1);
    const file = secret.test(name) ? "（已隐藏文件名）" : name;
    const skip = (line, message) => skipped.push({file, line, message});
    const warn = (line, message) => warnings.push({file, line, message});
    if (file !== name || nonMemory.test(leaf) || !/(?:\.(?:jsonl|ndjson|json|txt|md|markdown))$/iu.test(leaf)) {
      skip(0, "非记忆文件、样本、验收或配置资料，未导入"); continue;
    }
    if (!contents.trim()) {skip(0, "空文件"); continue;}
    const defaultKind = fileCategory(leaf);
    function ingest(raw, line, hint = defaultKind, parent = {}, derivedParent = false) {
      if (++lines>MAX_RECORDS)issue("记录过多，请按 10,000 条分批选择");
      try {
        const row = object(raw) ? {...parent, ...raw} : typeof raw === "string" ? {...parent, text: raw} : raw;
        if (!scopeOk(parent))issue("非私人或范围不明，未并入私聊");
        const {item, warnings:notes} = normalize(row, {file, line, hint, scopeId, derivedParent});
        if (seen.has(item.id)) {warn(line, "批次内重复，已合并"); return;}
        seen.add(item.id);
        items.push(item);
        for (const note of notes)warn(line, note);
      } catch (e) {skip(line, e.message);}
    }

    function structured(data, line) {
      if (Array.isArray(data)) {for (const item of data)ingest(item, line); return;}
      if (object(data)) {
        const list = fields(data, "records", "items", "memories", "entries", "data", "记忆列表", "资料", "记录");
        if (Array.isArray(list)) {
          const meta = {};
          for (const key of ["scope", "visibility", "channel", "source", "来源", "group_id", "groupId", "作用域", "source_scope", "kind", "status", "evidence", "origin", "role", "author", "writer", "sourceType", "source_type"])
            if (Object.hasOwn(data, key))meta[key] = data[key];
          if (!scoped(data)) {skip(line, "非私人或范围不明，未并入私聊"); return;}
          const inherited = derivedSource(data);
          for (const item of list)ingest(item, line, defaultKind, meta, inherited);
          return;
        }
      }
      ingest(data, line);
    }
    if (/^\s*[\[{]/u.test(contents) || /\.(?:json|jsonl|ndjson)$/iu.test(leaf)) {
      let whole;
      try {whole = parseUnique(contents);} catch (e) {if (e.message === "重复字段") {skip(0, "同一条记录有重复字段，未导入"); continue;}}
      if (whole !== undefined) {structured(whole, 1); continue;}
      if (/^\s*\[/u.test(contents) || /^\s*\{[^\n]*[,:\[{]\s*\n/u.test(contents)) {
        skip(0, "多行 JSON 结构无效，请检查文件"); continue;
      }
      for (const [i, line] of contents.split("\n").entries()) {
        if (!line.trim())continue;
        if (skipped.length >= MAX_RECORDS)issue("解析异常过多，请检查文件格式");
        let data;
        try {data = parseUnique(line);} catch {skip(i+1, "JSON 行无法解析"); continue;}
        structured(data, i+1);
      }
    } else {
      // Never turn an arbitrary document into active memory. Recognize explicit
      // titles/list labels; other notes remain local, pending review.
      let hint = defaultKind;
      for (const [i, raw] of contents.split("\n").entries()) {
        const line = raw.trim();
        if (!line || /^[-_*]{3,}$/u.test(line))continue;
        if (/^#{1,6}\s/u.test(line)) {
          const title = line.replace(/^#+\s*/u, "");
          hint = byName(title) ?? fileCategory(title) ?? defaultKind;
          continue;
        }
        const words = line.replace(/^(?:[-+*]\s+|\d+[.、)）]\s*)/u, "");
        const labeled = /^([^:：]{1,10})[:：]\s*(.+)$/u.exec(words);
        const labelKind = labeled ? byName(labeled[1]) : null;
        ingest({text: labelKind ? labeled[2] : words}, i+1, labelKind ?? hint);
      }
    }
  }
  const counts = {current: 0, candidate: 0, superseded: 0, expired: 0}, kinds = {};
  for (const item of items) {counts[item.status]++; kinds[item.kind] = (kinds[item.kind] ?? 0)+1;}
  return {fileDigest: digest([scopeId, normalized]), items, total: items.length, kinds, counts, warnings, skipped, files: files.length};
}
