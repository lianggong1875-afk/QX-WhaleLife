/** 运行时特色工具（梗百科、B 站摘要、绘画开关与缓存）的分区 SQLite 存储与预览校验入口；仅限已验证私聊访问，依赖 assets/private-store.mjs。 */
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { transaction } from "../assets/private-store.mjs";
import { createHash } from "node:crypto";
import { deflateSync, crc32 } from "node:zlib";

const idPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const videoPattern = /^(?:BV[A-Za-z0-9]{10}|av[1-9][0-9]{0,15})$/u;
const validMedia = new Set(["title", "metadata", "subtitle", "external-summary"]);
const artModels = new Set(["nai-diffusion-4-5-full", "nai-diffusion-4-5-curated", "nai-diffusion-5-full", "nai-diffusion-5-medium", "nai-diffusion-5-curated"]);
const assert = (condition, label) => { if (!condition) throw Error(label); };
const scopeKey = s => {assert(s?.kind === "private" && typeof s.id === "string" && idPattern.test(s.id), "仅限已验证且选定的私聊"); return s.id;};
const clean = (input, max, label) => {assert(typeof input === "string" && input.trim() && input.length <= max && !/[\x00-\x08\x0B-\x1F\x7F\u202A-\u202E\u2066-\u2069]/u.test(input), label); return input.trim();};
const identifier = (v) => {assert(typeof v === "string" && idPattern.test(v), "标识无效"); return v;};
const hash = v => createHash("sha256").update(v).digest("hex");
const normalize = v => v.normalize("NFKC").toLocaleLowerCase("zh-CN").trim().replace(/\s+/gu, " ");
const maxRows = 256;
const localSource = "本机授权词库";

function localRecord(row) {
  assert(row && typeof row === "object" && !Array.isArray(row), "词条格式无效");
  const {term, title, definition, summary, origin, source, aliases, expiresAt, context} = row;
  const names = typeof aliases === "string" ? aliases.split(/[,，]/u).map(x => x.trim()).filter(Boolean) : aliases;
  return {term: term ?? title, definition: definition ?? (summary?.trim() || origin), source: source ?? localSource,
    ...(names != null ? {aliases: names} : {}), ...(context != null ? {context} : {}), ...(expiresAt != null ? {expiresAt} : {})};
}
// All formats go through the same preview fingerprint, capacity check, scoped
// transaction, and collision handling below. No path, URL or SQLite is opened here.
function parseLocalTermPack(text) {
  assert(typeof text === "string" && Buffer.byteLength(text, "utf8") <= 10000, "本机词库包不能超过 10 KB");
  const raw = text.replace(/^\uFEFF/u, "").trim();
  if (!/^[\[{]/u.test(raw) && raw.includes("\t")) {
    const rows = raw.split(/\r?\n/u).map(x => x.split("\t"));
    if (["term", "词条", "title"].includes(rows[0][0]) && ["definition", "释义", "summary"].includes(rows[0][1]))rows.shift();
    assert(rows.every(row => row.length >= 2 && row.length <= 4), "TSV 格式无效");
    return {schema: "qx-local-terms/1", records: rows.map(([term, definition, source, aliases]) => localRecord({term, definition, source: source || localSource, aliases}))};
  }
  const data = JSON.parse(raw);
  if (data?.schema != null)return data; // unknown schemas are refused at preview
  if (Array.isArray(data))return {schema: "qx-local-terms/1", records: data.map(localRecord)};
  assert(data && typeof data === "object", "词库包格式无效");
  // A simple dictionary must contain strings only. Reject known config-shaped keys
  // rather than mistaking a pasted settings file or credential for a dictionary.
  const entries = Object.entries(data);
  assert(entries.every(([key, value]) => typeof value === "string" &&
    !/^(?:__proto__|prototype|constructor|schema|records|authorization|cookie|token|.*[_-]?key|password|secret|access[_-]?token)$/iu.test(key.trim())), "词典格式无效");
  return {schema: "qx-local-terms/1", records: entries.map(([term, definition]) => localRecord({term, definition}))};
}
const fixtureCatalogue = Object.freeze([
  Object.freeze({fixtureId: "local-garden", title: "合成：小屋阳台记", topics: ["园艺", "生活"], summary: "示例字幕记录了浇水、修剪与天气观察，用于离线验收。"}),
  Object.freeze({fixtureId: "local-sketch", title: "合成：绘画配色札记", topics: ["绘画", "设计"], summary: "示例材料演示了用有限色盘区分明暗，用于离线验收。"}),
  Object.freeze({fixtureId: "local-animal", title: "合成：城市鸟类观测", topics: ["自然", "鸟类"], summary: "示例字幕描述了傍晚记录鸟鸣和飞行方向，用于离线验收。"}),
]);

function chunk(tag, data) {
  const name = Buffer.from(tag, "ascii"), length = Buffer.alloc(4), sum = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, sum]);
}
// Generates a local colour-grid test image without reading files or making a provider request.
function fixturePng(seed) {
  const width = 48, height = 32, body = Buffer.alloc((width*3+1)*height), key = Buffer.from(seed, "hex");
  for (let y = 0; y<height; y++)for (let x = 0; x<width; x++) {
    const at = y*(width*3+1)+x*3+1;
    body[at] = (key[0]+x*3+((y>>3)&1)*20)%256;
    body[at+1] = (key[1]+y*5+((x>>3)&1)*20)%256;
    body[at+2] = (key[2]+x+y)%256;
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(body)), chunk("IEND", Buffer.alloc(0))]);
}

const toolRowSql = "SELECT id,payload,ts FROM qx06_tools WHERE scope=? AND type=? AND id=?";
const defaultSwitches = Object.freeze({meme: true, bili: true, novel: true, revision: 0});
function featureSwitches(get, scope) {
  const row = get.get(scopeKey(scope), "control", "specialties");
  if (!row)return {...defaultSwitches};
  const {meme, bili, novel, revision} = JSON.parse(row.payload);
  assert([meme, bili, novel].every(x => typeof x === "boolean") && Number.isSafeInteger(revision) && revision >= 1, "开关记录异常");
  return {meme, bili, novel, revision};
}

// The host's local chat command shares the same session switch without opening a writer.
export function readSpecialtySwitches(path, scope) {
  if (path !== ":memory:" && !existsSync(path)) {
    scopeKey(scope);
    return { ...defaultSwitches };
  }
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return featureSwitches(db.prepare(toolRowSql), scope);
  } finally {
    db.close();
  }
}

/* --------------------------- tools environment ---------------------------- */

function makeEnv(db, now) {
  return {
    db, now,
    get: db.prepare(toolRowSql),
    getAsset: db.prepare("SELECT asset FROM qx06_tools WHERE scope=? AND type='art' AND id=?"),
    list: db.prepare("SELECT id,payload,ts FROM qx06_tools WHERE scope=? AND type=? ORDER BY ts DESC,id LIMIT ?"),
    count: db.prepare("SELECT COUNT(*) AS n FROM qx06_tools WHERE scope=? AND type=?"),
    create: db.prepare("INSERT INTO qx06_tools VALUES(?,?,?,?,?,?)"),
    update: db.prepare("UPDATE qx06_tools SET payload=?,asset=?,ts=? WHERE scope=? AND type=? AND id=?"),
    transact: fn => transaction(db, fn),
  };
}
const decode = row => row && ({...JSON.parse(row.payload), id: row.id, updatedAt: row.ts});
const stamp = env => {const t = env.now(); assert(Number.isSafeInteger(t) && t >= 0, "时钟无效"); return t;};

function save(env, scope, type, id, data, asset = null) {
  assert(env.count.get(scope, type).n<maxRows, "记录已满；本版本不会自动删除");
  env.create.run(scope, type, id, JSON.stringify(data), asset, stamp(env));
  return decode(env.get.get(scope, type, id));
}
function mutate(env, scope, type, id, data, asset = null) {
  assert(env.update.run(JSON.stringify(data), asset, stamp(env), scope, type, id).changes === 1, "记录不存在");
  return decode(env.get.get(scope, type, id));
}
const stored = (env, scope, type, id) => decode(env.get.get(scope, type, id));
// Current desktop private-session presentation gates. They are not grants
// for any provider, account, network request or global agent capability.
const switches = (env, scope) => featureSwitches(env.get, scope);
function configure(env, scope, {meme, bili, novel, revision} = {}) {
  const key = scopeKey(scope);
  assert([meme, bili, novel].every(x => typeof x === "boolean") && Number.isSafeInteger(revision) && revision >= 0, "开关无效");
  return env.transact(() => {
    assert(switches(env, scope).revision === revision, "开关已变化");
    const next = {meme, bili, novel, revision: revision+1};
    if (revision === 0)save(env, key, "control", "specialties", next);
    else mutate(env, key, "control", "specialties", next);
    return next;
  });
}
const memos = (env, scope) => env.list.all(scope, "term", maxRows).map(decode);
function termPayload(raw) {
  const term = clean(raw?.term, 80, "词条名称无效"), id = hash(normalize(term)).slice(0, 32);
  const source = clean(raw.source, 240, "词条来源无效");
  const definition = clean(raw.definition, 1000, "释义无效");
  const context = raw.context == null ? null : clean(raw.context, 400, "语境无效");
  const expiresAt = raw.expiresAt ?? null;
  assert(expiresAt === null || Number.isSafeInteger(expiresAt) && expiresAt >= 0, "时效无效");
  const aliases = raw.aliases ?? [];
  assert(Array.isArray(aliases) && aliases.length <= 12, "别名过多");
  return {id, payload: {term, source, definition, context, expiresAt, aliases: [...new Set(aliases.map(x => clean(x, 80, "别名无效")))], trust: "reference-only"}};
}
function putTerms(env, scope, records) {
  const key = scopeKey(scope);
  assert(Array.isArray(records) && records.length>0 && records.length <= 64, "词库导入单次 1 到 64 条");
  return env.transact(() => records.map(raw => {
    const {id, payload} = termPayload(raw);
    return stored(env, key, "term", id) ? mutate(env, key, "term", id, payload) : save(env, key, "term", id, payload);
  }));
}
function prepareTermPack(env, key, pack) {
  assert(pack && Object.getPrototypeOf(pack) === Object.prototype && pack.schema === "qx-local-terms/1", "词库包格式无效");
  assert(Array.isArray(pack.records) && pack.records.length >= 1 && pack.records.length <= 24, "每包须含 1 到 24 条");
  const entries = pack.records.map(termPayload), ids = new Set();
  const rows = entries.map(({id, payload}) => {
    assert(!ids.has(id), "词库包有重复词条");
    ids.add(id);
    const prior = env.get.get(key, "term", id);
    const action = !prior ? "add" : prior.payload === JSON.stringify(payload) ? "unchanged" : "keep-existing";
    return {id, payload, action, previous: prior ? hash(prior.payload) : null};
  });
  const adds = rows.filter(x => x.action === "add").length;
  const exceedsCapacity = env.count.get(key, "term").n+adds>maxRows;
  const fingerprint = hash(JSON.stringify([key, rows, exceedsCapacity]));
  return {rows, adds, fingerprint, exceedsCapacity};
}
function previewTermPack(env, scope, pack) {
  const key = scopeKey(scope);
  const {rows, adds, fingerprint, exceedsCapacity} = prepareTermPack(env, key, pack);
  return {fingerprint, adds, exceedsCapacity, rows: rows.map(({payload, action}) => ({term: payload.term, source: payload.source, action}))};
}
function importTermPack(env, scope, {pack, fingerprint, confirmed} = {}) {
  const key = scopeKey(scope);
  assert(confirmed === true && typeof fingerprint === "string" && /^[a-f0-9]{64}$/u.test(fingerprint), "需确认预览");
  return env.transact(() => {
    const staged = prepareTermPack(env, key, pack);
    assert(staged.fingerprint === fingerprint, "词库预览已变化");
    assert(!staged.exceedsCapacity, "词库已满，未导入任何条目");
    for (const {id, payload, action} of staged.rows) {if (action === "add")save(env, key, "term", id, payload);}
    return {added: staged.adds, kept: staged.rows.length-staged.adds};
  });
}
function lookup(env, scope, {query, limit = 5, mode = "explicit"} = {}) {
  const key = scopeKey(scope);
  assert(Number.isInteger(limit) && limit >= 1 && limit <= 10 && ["explicit", "on-demand"].includes(mode), "检索参数无效");
  const q = normalize(clean(query, 240, "查询无效")), time = stamp(env);
  const scored = [];
  for (const item of memos(env, key)) {
    if (item.expiresAt !== null && item.expiresAt <= time)continue;
    const aliases = [item.term, ...item.aliases].map(normalize);
    const score = aliases.reduce((best, word) => {
      let current = 0;
      if (q === word) current = 3;
      else if (mode === "on-demand" && [...word].length >= 2 && q.includes(word)) current = 2;
      else if (mode === "explicit" && word.includes(q)) current = 1;
      return Math.max(best, current);
    }, 0);
    if (score) scored.push({item, score});
  }
  return scored.sort((a, b) => b.score-a.score || a.item.id.localeCompare(b.item.id)).slice(0, limit).map(({item}) => item);
}
function recordReading(env, scope, input) {
  const key = scopeKey(scope), {videoId, material, candidate = false} = input ?? {};
  assert(typeof videoId === "string" && videoPattern.test(videoId), "仅接受 BV 或 av 编号");
  assert(validMedia.has(material) && typeof candidate === "boolean", "材料类型无效；当前不能验证实际观看");
  const title = clean(input.title, 200, "标题无效");
  const text = clean(input.text ?? title, material === "title" ? 200 : 16000, "材料原文无效");
  const id = hash(JSON.stringify([videoId, material, text])).slice(0, 32);
  const result = {videoId, source: "https://www.bilibili.com/video/"+videoId, title, material,
    excerpt: text.slice(0, 900), inputCharacters: [...text].length, scope: "private", trust: "reference-only",
    candidate, watched: false, acquisition: "imported-text"};
  return env.transact(() => stored(env, key, "reading", id) ?? save(env, key, "reading", id, result));
}
function readingFixtures(env, scope, {interests = [], limit = 3} = {}) {
  scopeKey(scope);
  assert(Array.isArray(interests) && interests.length <= 10 && Number.isInteger(limit) && limit >= 1 && limit <= 3, "兴趣范围或数量无效");
  const keys = interests.map(x => normalize(clean(x, 40, "兴趣无效")));
  return fixtureCatalogue.map(x => ({...x, topics: [...x.topics], score: x.topics.filter(t => keys.includes(normalize(t))).length}))
    .filter(x => !keys.length || x.score>0).sort((a, b) => b.score-a.score || a.fixtureId.localeCompare(b.fixtureId))
    .slice(0, limit).map(({score, ...value}) => ({...value, acquisition: "simulation", watched: false}));
}
function importReadingFixture(env, scope, {fixtureId, candidate = false} = {}) {
  const key = scopeKey(scope);
  assert(typeof candidate === "boolean", "收藏候选标记无效");
  const item = fixtureCatalogue.find(x => x.fixtureId === fixtureId);
  assert(item, "合成材料不存在");
  const data = {videoId: null, fixtureId: item.fixtureId, source: null, title: item.title, material: "subtitle",
    excerpt: item.summary, inputCharacters: [...item.summary].length, scope: "private", trust: "reference-only",
    candidate, watched: false, acquisition: "simulation"};
  return env.transact(() => stored(env, key, "reading", item.fixtureId) ?? save(env, key, "reading", item.fixtureId, data));
}
function planArt(env, scope, input) {
  const key = scopeKey(scope), id = identifier(input?.id), model = input.model;
  assert(artModels.has(model), "模型尚未加入离线适配范围");
  const prompt = clean(input.prompt, 2000, "绘画描述无效");
  const styleTags = input.styleTags ?? [], characterTags = input.characterTags ?? [];
  assert(Array.isArray(styleTags) && styleTags.length <= 24 && Array.isArray(characterTags) && characterTags.length <= 24, "标签过多");
  const data = {stage: "planned", model, prompt,
    styleTags: styleTags.map(x => clean(x, 80, "画风标签无效")), characterTags: characterTags.map(x => clean(x, 80, "角色标签无效")),
    source: "private-proposal", providerCalled: false, estimateMicros: 0, paidAllowed: false};
  const keyOf = raw => hash(JSON.stringify([raw.model, raw.prompt, raw.styleTags, raw.characterTags]));
  return env.transact(() => {
    const prior = stored(env, key, "art", id);
    if (prior) {assert(keyOf(prior) === keyOf(data), "创作 ID 已被使用"); return prior;}
    return save(env, key, "art", id, data);
  });
}
function renderFixture(env, scope, {id} = {}) {
  const key = scopeKey(scope);
  identifier(id);
  return env.transact(() => {
    const row = stored(env, key, "art", id); assert(row, "创作计划不存在");
    if (row.stage === "simulated")return row;
    assert(row.stage === "planned", "状态无效");
    const {id:_id, updatedAt, ...rest} = row;
    const png = fixturePng(hash(JSON.stringify([row.model, row.prompt, row.styleTags, row.characterTags])));
    return mutate(env, key, "art", id, {...rest, stage: "simulated", source: "qx-local-colour-grid", mime: "image/png",
      contentSha256: hash(png), actualMicros: 0, providerCalled: false}, png);
  });
}
function readArt(env, scope, id) {
  const key = scopeKey(scope); identifier(id);
  const row = env.getAsset.get(key, id);
  return row?.asset ? {mime: "image/png", data: Buffer.from(row.asset), source: "qx-local-colour-grid", simulated: true} : null;
}
function createHandoff(env, scope, input) {
  const key = scopeKey(scope), id = identifier(input?.id);
  const title = clean(input.title, 160, "标题无效"), summary = clean(input.summary, 1200, "摘要无效");
  return env.transact(() => {
    const prior = stored(env, key, "handoff", id);
    if (prior) {assert(prior.title === title && prior.summary === summary, "工程交接 ID 冲突"); return prior;}
    return save(env, key, "handoff", id, {title, summary, state: "draft", runnerConnected: false, externalActions: 0});
  });
}
function returnHandoff(env, scope, input) {
  const key = scopeKey(scope), id = identifier(input?.id);
  const summary = clean(input.summary, 1200, "回传摘要无效");
  const archiveRef = identifier(input.archiveRef);
  return env.transact(() => {
    const prior = stored(env, key, "handoff", id);
    assert(prior, "工程交接不存在");
    if (prior.state === "returned") {
      assert(prior.resultSummary === summary && prior.archiveRef === archiveRef, "工程回传回执冲突");
      return prior;
    }
    const {id:_id, updatedAt, ...rest} = prior;
    return mutate(env, key, "handoff", id, {...rest, state: "returned", resultSummary: summary, archiveRef, receipt: "manually-recorded"});
  });
}
function snapshot(env, scope) {
  const key = scopeKey(scope), collect = (type) => env.list.all(key, type, 30).map(decode);
  const enabled = switches(env, scope);
  return {termsCount: enabled.meme ? env.count.get(key, "term").n : 0, readings: enabled.bili ? collect("reading") : [],
    album: enabled.novel ? collect("art") : [], handoffs: collect("handoff"), switches: enabled,
    capabilities: {liveBilibili: false, paidArt: false, liveDsh: false, simulatedArt: enabled.novel}};
}

function boundTools(read, write, close) {
  const gate = (feature, fn, environment = read) => (scope, ...args) => {
    const env = environment();
    assert(switches(env, scope)[feature], "当前会话已停用该功能");
    return fn(env, scope, ...args);
  };
  return {
    switches: scope => switches(read(), scope),
    configure: (scope, defs) => configure(write(), scope, defs),
    putTerms: gate("meme", putTerms, write),
    previewTermPack: gate("meme", previewTermPack),
    importTermPack: gate("meme", importTermPack, write),
    parseLocalTermPack,
    lookup: gate("meme", lookup),
    recordReading: gate("bili", recordReading, write),
    readingFixtures: gate("bili", readingFixtures),
    importReadingFixture: gate("bili", importReadingFixture, write),
    planArt: gate("novel", planArt, write),
    renderFixture: gate("novel", renderFixture),
    readArt: gate("novel", readArt),
    createHandoff: (scope, input) => createHandoff(write(), scope, input),
    returnHandoff: (scope, input) => returnHandoff(read(), scope, input),
    snapshot: scope => snapshot(read(), scope),
    close,
  };
}

function openToolsEnvironment(path, now) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout=1000;
      CREATE TABLE IF NOT EXISTS qx06_tools (
        scope TEXT NOT NULL, type TEXT NOT NULL, id TEXT NOT NULL,
        payload TEXT NOT NULL, asset BLOB, ts INTEGER NOT NULL,
        PRIMARY KEY(scope,type,id)
      ) STRICT;
    `);
    return makeEnv(db, now);
  } catch (error) {
    db.close();
    throw error;
  }
}

export function openTools(path, { now = Date.now, lazy = false } = {}) {
  let durable;
  let empty;
  const write = () => {
    if (!durable) {
      durable = openToolsEnvironment(path, now);
      empty?.db.close();
      empty = undefined;
    }
    return durable;
  };
  // Read an absent optional store through the same rules without creating a file.
  // Existing-record edits also use this path: there is nothing to edit in an empty store.
  const read = () => durable ?? (existsSync(path) ? write() : (empty ??= openToolsEnvironment(":memory:", now)));
  if (!lazy) write();
  return boundTools(read, write, () => {
    empty?.db.close();
    durable?.db.close();
    empty = durable = undefined;
  });
}
