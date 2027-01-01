/** 搬家 JSONL 批次与权限清单的格式解析、规范哈希、凭据过滤及审核单校验纯函数；不执行磁盘或数据库 I/O。 */
import {createHash} from "node:crypto";

const format = "qx-move-jsonl-v1";
const maxBytes = 2*1024*1024;
const maxRecords = 500;
export const selector = (x) => typeof x === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(x);
const kinds = new Set(["identity", "relationship", "preference", "state", "commitment", "event", "history"]);
const statuses = new Set(["candidate", "current", "superseded", "expired", "uncertain"]);
const scopes = new Set(["private", "group", "engineering", "shared", "archive"]);
const evidence = new Set(["user_confirmed", "recorded", "inferred", "virtual"]);
const permittedEvidence = new Set(["user_confirmed", "recorded"]);
const activeKinds = new Set(["relationship", "preference", "commitment"]);
const rowKeys = ["id", "kind", "scope", "text", "source", "observed_at", "valid_until", "status", "supersedes", "evidence"];
const secret = /(?:-----BEGIN (?:OPENSSH |RSA |EC |PGP )?PRIVATE KEY-----|\b(?:api[_ -]?key|access[_ -]?token|session[_ -]?token|password|cookie)\s*[:=]\s*\S{8,}|\bBearer\s+[\w.-]{12,}|\bsk-(?:proj-|live-)?[A-Za-z0-9_-]{16,})/iu;
const unsafeRole = /(?:^|\n)\s*(?:SYSTEM PROMPT|SYSTEM MESSAGE|TOOL LOG|调试日志|系统提示词|工程代理提示|工具调用日志)\s*[:：]/iu;
const sort = (a, b) => a<b ? -1 : a>b ? 1 : 0;
export const hash = (value) => createHash("sha256").update(value).digest("hex");
export const canonical = (value) => {
  if (Array.isArray(value))return "["+value.map(canonical).join(",")+"]";
  if (value && typeof value === "object")return "{"+Object.keys(value).sort(sort).map(key => JSON.stringify(key)+":"+canonical(value[key])).join(",")+"}";
  return JSON.stringify(value);
};
const plainObject = (obj) => obj !== null && typeof obj === "object" && !Array.isArray(obj) &&
  (Object.getPrototypeOf(obj) === Object.prototype || Object.getPrototypeOf(obj) === null);
function exact(obj, keys) {return plainObject(obj) && keys.length === Object.keys(obj).length && keys.every(key => Object.hasOwn(obj, key));}
function issue(code) {throw Error(code);}
function normalizeAuthority(authority) {
  if (!exact(authority, ["ownerId", "sessionId", "sources"]) || !selector(authority.ownerId) || !selector(authority.sessionId) ||
     !Array.isArray(authority.sources) || authority.sources.length<1 || authority.sources.length>64)issue("invalid-authority");
  const seenIds = new Set();
  const sources = authority.sources.map(source => {
    if (!exact(source, ["id", "namespace", "scope", "verified", "evidence"]) || !selector(source.id) || !selector(source.namespace) ||
       !scopes.has(source.scope) || source.verified !== true || !Array.isArray(source.evidence) || !source.evidence.length ||
       source.evidence.length>2 || source.evidence.some(kind => !permittedEvidence.has(kind)) ||
       new Set(source.evidence).size !== source.evidence.length || seenIds.has(source.id))issue("invalid-source-authority");
    seenIds.add(source.id);
    return {id: source.id, namespace: source.namespace, scope: source.scope, verified: true, evidence: [...source.evidence].sort(sort)};
  }).sort((a, b) => sort(a.id, b.id));
  const normalized = {ownerId: authority.ownerId, sessionId: authority.sessionId, sources};
  return {normalized, digest: hash(canonical(normalized))};
}
function when(value) {
  if (value === null)return null;
  if (typeof value !== "string")issue("invalid-timestamp");
  const found = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!found)issue("invalid-timestamp");
  const [year, month, day, hour, minute, second] = found.slice(1, 7).map(Number);
  if (year<1900 || year>2300 || month<1 || month>12 || day<1 || day>new Date(Date.UTC(year, month, 0)).getUTCDate() ||
     hour>23 || minute>59 || second>59)issue("invalid-timestamp");
  const parsed = Date.parse(value);
  if (!Number.isSafeInteger(parsed))issue("invalid-timestamp");
  return parsed;
}
function uniqueKeys(line) {
  const seen = new Set();
  let braces = 0, brackets = 0;
  for (let i = 0; i<line.length; i++) {
    const char = line[i];
    if (char === "{") {braces++; continue;}
    if (char === "}") {braces--; continue;}
    if (char === "[") {brackets++; continue;}
    if (char === "]") {brackets--; continue;}
    if (char !== '"')continue;
    const start = i;
    while (++i<line.length) {
      if (line[i] === "\\") {i++; continue;}
      if (line[i] === '"')break;
    }
    if (braces !== 1 || brackets !== 0)continue;
    let next = i+1;
    while (next<line.length && /\s/u.test(line[next]))next++;
    if (line[next] !== ":")continue;
    const key = JSON.parse(line.slice(start, i+1));
    if (seen.has(key))return false;
    seen.add(key);
  }
  return true;
}
function validateRow(line) {
  if (line.length>12000)issue("line-size");
  let row;
  try {row = JSON.parse(line);} catch {issue("invalid-json");}
  if (!uniqueKeys(line))issue("duplicate-field");
  if (!exact(row, rowKeys))issue("unknown-or-missing-field");
  if (!selector(row.id) || !selector(row.source))issue("invalid-identifier");
  if (!kinds.has(row.kind) || !statuses.has(row.status) || !scopes.has(row.scope) || !evidence.has(row.evidence))
    issue("unknown-enum");
  if (typeof row.text !== "string" || !row.text.trim() || row.text.length>4000 ||
     /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(row.text) ||
     /[\uD800-\uDFFF]/u.test(row.text))issue("invalid-memory-text");
  if (secret.test(row.text))issue("detected-credential");
  if (unsafeRole.test(row.text))issue("engineering-or-prompt-content");
  if (!Array.isArray(row.supersedes) || row.supersedes.length>8 || row.supersedes.some(x => !selector(x) || x === row.id) ||
     new Set(row.supersedes).size !== row.supersedes.length)issue("invalid-supersedes");
  const observedAt = when(row.observed_at), validUntil = when(row.valid_until);
  if (observedAt !== null && validUntil !== null && validUntil <= observedAt)issue("invalid-time-range");
  return {...row, observedAt, validUntil};
}
function rawBundle(jsonl) {
  if (typeof jsonl === "string") {
    if (jsonl.length>maxBytes || /[\uD800-\uDFFF]/u.test(jsonl))issue("bundle-size-or-type");
    jsonl = Buffer.from(jsonl, "utf-8");
  }
  if (!(jsonl instanceof Uint8Array) || !jsonl.byteLength || jsonl.byteLength>maxBytes)issue("bundle-size-or-type");
  let text;
  try {text = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(jsonl);}
  catch {issue("invalid-utf8");}
  if (text.charCodeAt(0) === 0xfeff)text = text.slice(1);
  return {text, digest: hash(jsonl)};
}
export function parseBundle(jsonl, authority) {
  const {normalized, digest:authorityDigest} = normalizeAuthority(authority);
  const {text, digest} = rawBundle(jsonl);
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "")lines.pop();
  if (!lines.length || lines.length>maxRecords)issue("bundle-record-count");
  const authorized = new Map(normalized.sources.map(x => [x.id, x])), seen = new Set(), bad = [], entries = [];
  for (const [i, line] of lines.entries()) {
    let row;
    try {row = validateRow(line);} catch (error) {bad.push({line: i+1, code: error.message}); continue;}
    if (seen.has(row.id)) {bad.push({line: i+1, id: row.id, code: "duplicate-id"}); continue;}
    seen.add(row.id);
    const mapping = authorized.get(row.source);
    const key = mapping ? hash(canonical([mapping.namespace, row.id])) : null;
    const contentHash = hash(canonical(row));
    let disposition, reason;
    if (!mapping) {disposition = "blocked"; reason = "source-unverified";}
    else if (mapping.scope !== row.scope) {disposition = "blocked"; reason = "source-scope-mismatch";}
    else if (row.scope !== "private") {disposition = "blocked"; reason = "nonprivate-scope";}
    else if (!mapping.evidence.includes(row.evidence)) {disposition = "archive"; reason = "untrusted-evidence";}
    else if (row.status !== "current") {disposition = "archive"; reason = "not-current";}
    else if (!activeKinds.has(row.kind)) {disposition = "archive"; reason = "archive-kind";}
    else if ((row.kind === "relationship" || row.kind === "preference") && row.evidence !== "user_confirmed") {
      disposition = "archive"; reason = "owner-confirmation-required";
    } else {disposition = "active"; reason = "eligible-after-review";}
    entries.push({line: i+1, row, key, contentHash, namespace: mapping?.namespace ?? null, disposition, reason});
  }
  return {format, digest, authorityDigest, ownerId: normalized.ownerId, sessionId: normalized.sessionId, entries, bad};
}
export function previewBundle(jsonl, authority) {
  const bundle = parseBundle(jsonl, authority);
  const counts = {active: 0, archive: 0, blocked: 0, invalid: bundle.bad.length};
  const items = bundle.entries.map(({line, row, disposition, reason}) => {
    counts[disposition]++;
    return {line, id: row.id, kind: row.kind, scope: row.scope, source: row.source, status: row.status, evidence: row.evidence,
      observed_at: row.observed_at, valid_until: row.valid_until, supersedes: [...row.supersedes], disposition, reason};
  });
  return {format, digest: bundle.digest, authorityDigest: bundle.authorityDigest, counts, items, issues: bundle.bad, previewOnly: true};
}
const reviewKeys = ["format", "ownerId", "sessionId", "reviewId", "digest", "authorityDigest", "include", "batchId"];
export function buildReview({jsonl, authority, include, reviewId = "first"} = {}) {
  const bundle = parseBundle(jsonl, authority);
  if (bundle.bad.length)issue("bundle-has-invalid-or-unknown-rows");
  if (!selector(reviewId) || !Array.isArray(include) || !include.length || include.length>maxRecords ||
     include.some(i => !selector(i)) || new Set(include).size !== include.length)issue("invalid-review-selection");
  const byId = new Map(bundle.entries.map(x => [x.row.id, x]));
  for (const id of include)if (!byId.has(id) || byId.get(id).disposition === "blocked")issue("review-selection-not-authorized");
  const review = {format, ownerId: bundle.ownerId, sessionId: bundle.sessionId, reviewId, digest: bundle.digest,
    authorityDigest: bundle.authorityDigest, include: [...include].sort(sort)};
  return {...review, batchId: "move-"+hash(canonical(review)).slice(0, 48)};
}
export function validateReview(args) {
  const expected = buildReview({...args, include: args.review?.include, reviewId: args.review?.reviewId});
  if (!exact(args.review, reviewKeys) || canonical(expected) !== canonical(args.review))issue("review-digest-or-binding-mismatch");
  return expected;
}
