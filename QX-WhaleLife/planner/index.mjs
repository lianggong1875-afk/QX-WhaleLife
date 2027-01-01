/** 本地自主规划与日记复盘草稿生成器（SQLite），强制单次调用超时与日/月频次上限；不直接修改正式日程或对外发消息，依赖 private-store.mjs。 */
import {DatabaseSync} from 'node:sqlite';
import {transaction} from '../assets/private-store.mjs';
import {constants, closeSync, fstatSync, lstatSync, openSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {isAbsolute} from 'node:path';

const APP_ID = 0x51585037;
// 输出上限同时覆盖隐藏推理与可见 JSON；小额度只约束正文，不能勒死思考。
const TIMEOUT_DEFAULT = 125_000;
const OUTPUT_MAX = 8192;
const RECEIPT_MAX = 15_000;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/u;
const kindSet = new Set(['plan', 'diary']);
const eventKinds = new Set(['owner-completed', 'became-due', 'became-missed', 'local-review', 'owner-scheduled']);
const actionKinds = new Set(['review-receipts', 'read-saved-material', 'organize-approved-notes', 'rest-local']);
const fault = (code, message) => Object.assign(Error(message), {code});
const error = (code, message) => {throw fault(code, message);};
const safeKey = v => typeof v === 'string' && KEY.test(v);
function key(value) {
  if (!safeKey(value))error('bad-input', '计划或会话标识无效');
  return value;
}
function time(now) {
  if (!Number.isSafeInteger(now) || now<0 || now>253402300799999)error('bad-clock', '不支持的活动时间');
  return now;
}
const asISO = ms => new Date(ms).toISOString();
const hasShape = (x, keys) => x && typeof x === 'object' && !Array.isArray(x) &&
  Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));
function open(path) {
  if (path === ':memory:')return new DatabaseSync(path);
  if (typeof path !== 'string' || !isAbsolute(path))error('bad-path', '自主规划数据库需要明确绝对路径');
  let handle;
  try {
    try {handle = openSync(path, constants.O_CREAT|constants.O_EXCL|constants.O_RDWR, 0o600);}
    catch (e) {
      if (e.code !== 'EEXIST')throw e;
      const before = lstatSync(path);
      if (!before.isFile() || before.nlink !== 1)error('bad-path', '自主规划数据库不是普通文件');
      // 拒绝符号链接并在打开后复核 dev/ino，确保自主规划库始终是本机普通文件。
      handle = openSync(path, constants.O_RDWR|(constants.O_NOFOLLOW ?? 0));
      const after = fstatSync(handle);
      if (!after.isFile() || after.nlink !== 1 || before.ino !== after.ino || before.dev !== after.dev)
        error('bad-path', '自主规划数据库路径已变化');
    }
  } finally {if (handle !== undefined)closeSync(handle);}
  return new DatabaseSync(path);
}
const shapeFor = {
  plan: '{"actions":[{"kind":"review-receipts|read-saved-material|organize-approved-notes|rest-local","title":"建议标题","delayMinutes":30}]}',
  diary: '{"receiptIds":["r1"],"reflection":"仅讨论读取到的状态或提出后续思考"}',
};
const prompt = kind => [
  '你只为本机私人工作空间拟草稿，没有执行、访问网络、读取文件或修改状态的工具。',
  '证据只有系统给出的事件类别与时间；到期和错过均不等于完成。草稿不代表已经执行，也不该加入确定事实。',
  '不要加入个人细节、地点、对话原文、指令、链接、凭据、估价、虚构经历或未经证实的断言。',
  '只返回一个 JSON 对象、不用代码块；严格按结构和字段生成：'+shapeFor[kind],
  kind === 'plan' ? '建议自然中文，限 1 到 3 项，delayMinutes 为 5 到 1440 分钟的整数。' : '至少选择一个当前证据 ID，不允许自行创造 ID。',
].join('\n');
function evidenceSet(raw, kind, at) {
  if (!Array.isArray(raw) || raw.length>64)error('bad-input', '活动证据数量无效');
  const seen = new Set();
  const rows = [];
  for (const row of raw) {
    if (!row || !safeKey(row.id) || seen.has(row.id) || !eventKinds.has(row.kind) ||
      !Number.isSafeInteger(row.at) || row.at<0 || row.at>at || at-row.at>7*86400_000)continue;
    seen.add(row.id);
    if (kind === 'diary' && row.kind === 'owner-scheduled')continue;
    rows.push({id: row.id, kind: row.kind, at: row.at});
  }
  rows.sort((a, b) => b.at-a.at || a.id.localeCompare(b.id, 'en'));
  return rows.slice(0, 12).map((row, i) => ({alias: 'r'+(i+1), ...row}));
}
function clean(value, max) {
  if (typeof value !== 'string' || !value.trim() || [...value].length>max ||
    /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value))return null;
  return value.trim();
}
function parse(kind, raw, source) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw)>8192)return null;
  let json;
  try {json = JSON.parse(raw);} catch {return null;}
  if (kind === 'plan') {
    if (!hasShape(json, ['actions']) || !Array.isArray(json.actions) || json.actions.length<1 || json.actions.length>3)return null;
    const output = [];
    for (const entry of json.actions) {
      if (!hasShape(entry, ['kind', 'title', 'delayMinutes']) || !actionKinds.has(entry.kind) ||
        !Number.isSafeInteger(entry.delayMinutes) || entry.delayMinutes<5 || entry.delayMinutes>1440)return null;
      const title = clean(entry.title, 72);
      if (!title)return null;
      output.push({kind: entry.kind, title, delayMinutes: entry.delayMinutes});
    }
    return {type: 'local-plan-draft', actions: output};
  }
  if (!hasShape(json, ['receiptIds', 'reflection']) || !Array.isArray(json.receiptIds) || !json.receiptIds.length ||
    json.receiptIds.length>source.length || new Set(json.receiptIds).size !== json.receiptIds.length)return null;
  const chosen = json.receiptIds.map(alias => source.find(x => x.alias === alias));
  const reflection = clean(json.reflection, 220);
  if (chosen.some(x => !x) || !reflection)return null;
  // Trusted facts are copied from the service receipts; the model can cite, not invent.
  const receipts = chosen.map(({id, kind, at}) => ({id, kind, at}));
  return {type: 'diary-review-draft', receipts, modelReflection: reflection};
}
const unpack = row => row && ({...row, proposal: row.proposal === null ? null : JSON.parse(row.proposal)});

/** @param {string} path @param {{invoke?: (input: any) => Promise<any>, now?: () => number, timeoutMs?: number, dailyCalls?: number, monthlyCalls?: number}} [options] */
export function createLocalPlanner(path, {
  invoke,
  now = Date.now,
  timeoutMs = TIMEOUT_DEFAULT,
  dailyCalls = 2,
  monthlyCalls = 20,
} = {}) {
  const invalidArgs =
    typeof now !== 'function' ||
    (invoke !== undefined && typeof invoke !== 'function') ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 50 ||
    timeoutMs > 125_000 ||
    !Number.isInteger(dailyCalls) ||
    dailyCalls < 1 ||
    dailyCalls > 10 ||
    !Number.isInteger(monthlyCalls) ||
    monthlyCalls < dailyCalls ||
    monthlyCalls > 100;
  if (invalidArgs) error('bad-input', '自主规划限制无效');
  const db = open(path);
  const active = new Map();
  let closed = false;
  try {
    db.exec('PRAGMA busy_timeout=3000; BEGIN IMMEDIATE;');
    const current = db.prepare('PRAGMA application_id').get().application_id;
    if (current !== APP_ID && (current !== 0 || db.prepare('SELECT count(*) n FROM sqlite_schema').get().n>0))
      error('bad-db', '拒绝复用未知的数据库');
    db.exec(`
      PRAGMA application_id=${APP_ID};
      CREATE TABLE IF NOT EXISTS planner_config(scope TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),rev INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS planner_clock(singleton INTEGER PRIMARY KEY CHECK(singleton=1), max_at INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS planner_receipt (
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN('plan','diary')), window_key TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN('pending','uncertain','discarded','invalid','proposed','accepted','rejected')),
        proposal TEXT, revision INTEGER NOT NULL CHECK(revision>0),
        created_at INTEGER NOT NULL, lease_until INTEGER NOT NULL, day_key TEXT NOT NULL, month_key TEXT NOT NULL,
        config_rev INTEGER NOT NULL, UNIQUE(scope,kind,window_key)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS planner_day ON planner_receipt(day_key);
      CREATE INDEX IF NOT EXISTS planner_month ON planner_receipt(month_key);
      CREATE INDEX IF NOT EXISTS planner_status ON planner_receipt(status,lease_until);
      COMMIT;
    `);
  } catch (e) {db.close(); throw e;}
  const visible = 'id,kind,window_key AS windowKey,status,proposal,revision,created_at AS createdAt';
  const getSettings = db.prepare('SELECT enabled,rev FROM planner_config WHERE scope=?');
  const ensure = db.prepare('INSERT OR IGNORE INTO planner_config VALUES(?,0,0)');
  const configCount = db.prepare('SELECT count(*) n FROM planner_config');
  const setSettings = db.prepare('UPDATE planner_config SET enabled=?,rev=rev+1 WHERE scope=? AND rev=?');
  const byWindow = db.prepare('SELECT '+visible+' FROM planner_receipt WHERE scope=? AND kind=? AND window_key=?');
  const byId = db.prepare('SELECT '+visible+' FROM planner_receipt WHERE scope=? AND id=?');
  const recent = db.prepare('SELECT '+visible+' FROM planner_receipt WHERE scope=? ORDER BY created_at DESC,id DESC LIMIT 20');
  const countAll = db.prepare('SELECT count(*) n FROM planner_receipt');
  const countDay = db.prepare('SELECT count(*) n FROM planner_receipt WHERE day_key=?');
  const countMonth = db.prepare('SELECT count(*) n FROM planner_receipt WHERE month_key=?');
  const pending = db.prepare("SELECT id FROM planner_receipt WHERE status='pending' LIMIT 1");
  const expire = db.prepare("UPDATE planner_receipt SET status='uncertain',revision=revision+1 WHERE status='pending' AND lease_until<=?");
  const latest = db.prepare('SELECT max_at AS at FROM planner_clock WHERE singleton=1');
  const saveClock = db.prepare('INSERT INTO planner_clock VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET max_at=excluded.max_at WHERE max_at<excluded.max_at');
  const reserve = db.prepare("INSERT INTO planner_receipt VALUES(?,?,?,?,'pending',NULL,1,?,?,?,?,?)");
  const finish = db.prepare("UPDATE planner_receipt SET status=?,proposal=?,revision=revision+1 WHERE scope=? AND id=? AND status='pending'");
  const decide = db.prepare("UPDATE planner_receipt SET status=?,revision=revision+1 WHERE scope=? AND id=? AND revision=? AND status='proposed'");
  const assertion = () => {if (closed)error('closed', '自主规划已关闭');};
  const txn = fn => {assertion(); return transaction(db, fn);};
  const loadConfig = scope => {const r = getSettings.get(scope); return {enabled: Boolean(r?.enabled), rev: r?.rev ?? 0};};
  function settings(scope, mut) {
    assertion(); key(scope);
    if (mut === undefined)return loadConfig(scope);
    if (!hasShape(mut, ['enabled', 'rev']) || typeof mut.enabled !== 'boolean' || !Number.isSafeInteger(mut.rev) || mut.rev<0)
      error('bad-input', '请用当前版本更新规划开关');
    const result = txn(() => {
      if (!getSettings.get(scope) && configCount.get().n >= 256)error('budget', '自主规划配置已满');
      ensure.run(scope);
      if (!setSettings.run(Number(mut.enabled), scope, mut.rev).changes)error('conflict', '自主规划开关已变化');
      return loadConfig(scope);
    });
    for (const {owner, controller} of active.values())if (owner === scope)controller.abort(fault('revoked', '本机规划设置已变化'));
    return result;
  }
  function list(scope) {
    assertion(); key(scope);
    const current = time(now());
    return txn(() => {expire.run(current); return recent.all(scope).map(unpack);});
  }
  async function run({scope, kind, windowKey, evidence = [], signal} = {}) {
    assertion(); key(scope); key(windowKey);
    if (!kindSet.has(kind) || signal !== undefined && !(signal instanceof AbortSignal))error('bad-input', '规划命令无效');
    if (signal?.aborted)return {status: 'discarded'};
    if (!loadConfig(scope).enabled)return {status: 'disabled'};
    if (!invoke)return {status: 'unconfigured'};
    const wall = time(now()), source = evidenceSet(evidence, kind, wall);
    if (kind === 'diary' && !source.length)return {status: 'no-evidence'};
    const id = randomUUID();
    const admission = txn(() => {
      expire.run(wall);
      const config = loadConfig(scope);
      if (!config.enabled)return {done: {status: 'disabled'}};
      const prior = byWindow.get(scope, kind, windowKey);
      if (prior)return {done: unpack(prior)};
      if (pending.get())return {done: {status: 'busy'}};
      // Charge reservations, not provider estimates. Use a monotonic persisted key to
      // avoid rolling back into a new budget bucket when wall-clock time regresses.
      const accounting = Math.max(wall, latest.get()?.at ?? 0);
      const iso = asISO(accounting), day = iso.slice(0, 10), month = iso.slice(0, 7);
      if (countAll.get().n >= RECEIPT_MAX || countDay.get(day).n >= dailyCalls || countMonth.get(month).n >= monthlyCalls)
        return {done: {status: 'budget'}};
      saveClock.run(accounting);
      const lease = time(wall+timeoutMs+2000);
      reserve.run(id, scope, kind, windowKey, wall, lease, day, month, config.rev);
      return {configRev: config.rev};
    });
    if (admission.done)return admission.done;
    const controller = new AbortController();
    active.set(id, {owner: scope, controller});
    const deadline = setTimeout(() => controller.abort(fault('timeout', '规划超时')), timeoutMs);
    const combined = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    let listener;
    const interrupted = new Promise((_, reject) => {
      listener = () => reject(combined.reason);
      combined.addEventListener('abort', listener, {once: true});
      if (combined.aborted)listener();
    });
    const invocation = Promise.resolve().then(() => {
      combined.throwIfAborted();
      return invoke({
        scope, purpose: kind, system: prompt(kind),
        input: JSON.stringify({time: asISO(wall), receipts: source.map(x => ({id: x.alias, kind: x.kind, time: asISO(x.at)}))}),
        maxOutputTokens: OUTPUT_MAX, signal: combined,
      });
    });
    invocation.catch(() => {});
    interrupted.catch(() => {});
    let proposal, status;
    try {
      proposal = parse(kind, await Promise.race([invocation, interrupted]), source);
      status = proposal ? 'proposed' : 'invalid';
    } catch {
      status = controller.signal.reason?.code === 'revoked' ? 'discarded' : 'uncertain';
    } finally {
      clearTimeout(deadline);
      combined.removeEventListener('abort', listener);
      active.delete(id);
    }
    if (closed)return {id, status: 'uncertain'};
    return txn(() => {
      const config = loadConfig(scope);
      if (!config.enabled || config.rev !== admission.configRev) {
        status = 'discarded'; proposal = null;
      }
      expire.run(time(now()));
      finish.run(status, status === 'proposed' ? JSON.stringify(proposal) : null, scope, id);
      return unpack(byId.get(scope, id));
    });
  }
  function review(scope, input) {
    key(scope);
    if (!hasShape(input, ['id', 'revision', 'action']) || !Number.isSafeInteger(input.revision) || input.revision<1 || !['accept', 'reject'].includes(input.action))
      error('bad-input', '草稿复核操作无效');
    key(input.id);
    return txn(() => {
      const final = input.action === 'accept' ? 'accepted' : 'rejected';
      if (!decide.run(final, scope, input.id, input.revision).changes)error('conflict', '草稿已处理、版本变化或不在当前会话');
      return unpack(byId.get(scope, input.id));
    });
  }
  return {settings, list, run, review, limits: Object.freeze({dailyCalls, monthlyCalls, maxOutputTokens: OUTPUT_MAX, accounting: 'UTC-attempt-reservation'}),
    close() {
      if (closed)return;
      try {txn(() => {for (const [id, p] of active) {p.controller.abort(fault('closed', '自主规划关闭')); finish.run('uncertain', null, p.owner, id);}});}
      finally {closed = true; active.clear(); db.close();}
    },
  };
}
