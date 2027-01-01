import assert from "node:assert/strict";
import test from "node:test";
import {mkdtempSync, rmSync, writeFileSync, readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {Worker} from "node:worker_threads";
import {once} from "node:events";
import {openMemory} from "./index.mjs";

const clock = Date.parse("2026-12-15T12:00:00Z");
const syntheticRows = [
  ["identity", "你叫铃芽，识别标记纸灯。"],
  ["identity", "名字的来历是初春的门铃。"],
  ["identity", "平日自称小铃。"],
  ["identity", "喜欢以木棉作标识。"],
  ["relationship", "我们是一起长大的伙伴。"],
  ["relationship", "平时叫我短笛。"],
  ["preference", "我喜欢青柠手账。"],
  ["preference", "我平时爱吃雪梨。"],
  ["preference", "旧版色卡代号白板。", "superseded"],
  ["preference", "可能喜欢桑葚。", "candidate"],
  ["state", "这两天修理风车。"],
  ["state", "最近住在水乡。"],
  ["state", "待定的新课程。", "candidate"],
  ["commitment", "昨天没做完纸伞清单，约定周五继续。"],
  ["history", "第一次一起在港湾观星。"],
  ["history", "去年的橘子展。"],
  ["history", "以前讨论过积木。"],
  ["history", "曾经一起筹备午餐会。"],
  ["history", "已废弃的旧路线。", "superseded"],
  ["event", "一起给小船取名银沙。"],
].map(([kind, text, status = "current"], i) => ({
  id: "合成-"+i, kind, text, status, source: i === 6 ? "D:\\假想展览\\记录 12 月.txt" : "一起整理的资料 第 "+i+" 份（合成）",
  scope: "private", evidence: "recorded", 备注: "本文未使用任何真实私人资料"
}));
const asFiles = (records, name = "示例/记忆首批.jsonl") => [{name, text: "\uFEFF"+records.map(x => JSON.stringify(x)).join("\r\n")+"\r\n"}];
function set(t, owner = "a") {
  const root = mkdtempSync(join(tmpdir(), "qx-normal-"));
  const env = {root, time: clock};
  const db = openMemory(root, owner, {now: () => env.time});
  t.after(() => {db.close(); rmSync(root, {force: true, recursive: true});});
  return {db, env};
}
function commit(db, files) {
  const p = db.preview(files);
  return db.import(files, p.digest);
}

test("twelve chosen files: 20 Chinese JSONL records, selective projected classes, idempotent re-open", t => {
  const {db, env} = set(t);
  const companions = ["自然交流样本", "交流问题样本", "盲评", "盲测", "插件使用报告", "验收方案", "系统提示词", "评分依据", "工程日志", "测试答案", "训练提示"];
  const files = [...asFiles(syntheticRows), ...companions.map(x => ({name: "示例/"+x+".md", text: "身份：示范中不可注入的虚构测试答案"}))];
  const p = db.preview(files);
  assert.equal(db.status().total, 0);
  assert.equal(p.files, 12);
  assert.equal(p.skipped.length, 11);
  assert.equal(p.total, 20);
  assert.deepEqual(p.counts, {candidate: 2, current: 16, superseded: 2, expired: 0});
  assert.deepEqual(p.kinds, {identity: 4, relationship: 2, preference: 4, state: 3, commitment: 1, history: 5, event: 1});
  assert.ok(p.items.every(r => r.sourceId.startsWith("src-")));
  assert.equal(p.items[6].source, syntheticRows[6].source);
  assert.equal(p.digest, db.preview(files.toReversed().map(i => ({...i, text: i.text.replace(/^\uFEFF/u, "").replaceAll("\r\n", "\n")}))).digest);
  const r = db.import(files, p.digest);
  assert.equal(r.verified, true); assert.equal(r.inserted, 20);
  assert.equal(db.import(files, p.digest).replayed, true);
  assert.equal(db.status().batches.length, 1); assert.equal(db.status().active, 16);
  const confirmed = [...db.records({limit: 12}), ...db.records({limit: 12, offset: 12})];
  assert.deepEqual(confirmed, db.records());
  assert.ok(confirmed.every(row => row.status === 'current' && row.file === '示例/记忆首批.jsonl' && row.line>0));
  assert.equal(db.indexable().length, 12); assert.ok(db.indexable().every(i => i.kind !== "identity"));
  assert.equal(db.recall("你叫什么名字？")[0].kind, "identity");
  assert.match(db.recall("还记得怎么称呼我吗？").map(x => x.text).join(""), /短笛/u);
  assert.ok(db.recall("我们昨天没做完的事呢？").some(i => i.kind === "commitment"));
  assert.equal(db.recall("还记得那次港湾观星？")[0].text, syntheticRows[14].text);
  assert.ok(db.recall("我喜欢什么手账？").some(i => i.source === syntheticRows[6].source));
  assert.ok(db.recall("之前一起给小船取的名字是什么？").some(i => i.kind === "event"));
  assert.deepEqual(db.recall("来讲讲量子力学吧"), []);
  assert.deepEqual(db.recall("你好", {rankedIds: p.items.map(x => x.id)}), []);
  assert.deepEqual(db.recall("别提以前的记忆，港湾观星"), []);
  assert.ok(!db.recall("白板和桑葚", {rankedIds: [p.items[8].id, p.items[9].id]}).length);
  assert.equal(db.search("白板")[0].status, "superseded");
  assert.equal(db.search("青柠")[0].file, files[0].name);
  assert.equal(db.search("青柠")[0].line, 7);
  const extra = openMemory(env.root, "a", {now: () => env.time});
  try {assert.deepEqual(extra.records(), db.records()); assert.equal(extra.status().active, 16);}
  finally {extra.close();}
  env.time += 7*86400000;
  assert.equal(db.records().length, 14); assert.equal(db.search("水乡")[0].status, "expired");
  assert.ok(!db.indexable().some(x => x.text.includes("风车")));
  assert.equal(db.status().candidates.length, 2);
});

test("unfocused history review returns at most two current experiences, not arbitrary ranked IDs", t => {
  const {db} = set(t);
  const query = "你还记得之前都发生了什么吗？";
  const older = {kind: "event", text: "为赤陶茶盘配好了木托。", observed_at: "2026-02-01"};
  const current = {kind: "history", text: "松露纸灯翻新以后亮了起来。", observed_at: "2026-11-21"};
  const recent = {kind: "event", text: "我们一起给翠竹盆刷了浅青色。", observed_at: "2026-12-10"};
  const files = asFiles([recent, older, current,
    {kind: "identity", text: "你叫测试铃芽。"},
    {kind: "preference", text: "我喜欢无糖乌龙。"},
    {kind: "history", text: "候选历史", status: "candidate", observed_at: "2026-12-14"},
    {kind: "history", text: "已替代历史", status: "superseded", observed_at: "2026-12-14"},
    {kind: "event", text: "未来才开始", observed_at: "2028-01-01"},
    {kind: "event", text: "过时已失效", expires_at: "2026-12-01"},
    {kind: "event", text: "其他分支", scope: "engineering"},
  ]);
  const batch = commit(db, files);
  const rankings = db.records().filter(row => !["event", "history"].includes(row.kind)).map(row => row.id);
  assert.deepEqual(db.recall(query, {rankedIds: rankings}).map(x => x.text), [recent.text, current.text]);
  for (const natural of ["你还记得过去的事吗？", "你还记得以前的事吗？", "回顾一下过去的事", "我们的共同经历"])
    assert.deepEqual(db.recall(natural).map(x => x.text), [recent.text, current.text], natural);
  assert.deepEqual(db.recall("　我们过去都经历过哪些事呢？　", {limit: 1}).map(x => x.text), [recent.text]);
  assert.deepEqual(db.recall(query, {limit: 0}), []);
  assert.deepEqual(db.recall("你还记得之前都发生了什么吗？请别查看记忆"), []);
  assert.deepEqual(db.recall("你还记得之前那家琥珀小店发生了什么吗？"), []);
  assert.equal(db.recall("之前那个翠竹盆是什么颜色").at(0)?.text, recent.text);
  db.withdraw(batch.batchId);
  assert.deepEqual(db.recall(query, {rankedIds: rankings}), []);
});

test("named historical questions require topic evidence, not a history cue or generic verb", t => {
  const {db} = set(t);
  const unrelated = [
    {kind: "event", text: "我们在白沙湾遇见了流星。"},
    {kind: "history", text: "图书馆那天发生了一件有趣的事。"},
    {kind: "history", text: "木船之前修好了。"},
  ];
  commit(db, asFiles(unrelated));
  const queries = [
    "你还记得之前那个琥珀驿站发生了什么吗？",
    "你还记得那次琥珀驿站发生了什么吗？",
    "回顾一下琥珀驿站的经历。",
    "回忆琥珀驿站发生的那些事。",
  ];
  for (const query of queries)assert.deepEqual(db.recall(query), [], query);
  assert.deepEqual(db.recall("回忆木船").map(x => x.text), [unrelated[2].text]);
  const meaningful = db.records().find(x => x.text === unrelated[0].text);
  assert.deepEqual(db.recall("回顾一下海滩看星星的经历", {rankedIds: [meaningful.id]}).map(x => x.id), [meaningful.id]);
  const sameTopic = "在琥珀驿站参加提灯节，带回了一枚松针书签。";
  commit(db, asFiles([{kind: "history", text: sameTopic}], "示例/相关经历.jsonl"));
  for (const query of queries)assert.deepEqual(db.recall(query).map(x => x.text), [sameTopic], query);
});

test("legacy wrappers, CJK labels, dates, object sources, plain documents and malformed lines", t => {
  const {db, env} = set(t);
  const files = [
    {name: "首批.json", text: JSON.stringify({records: [
      {类型: "共同关系", 内容: "我们是同学。", 来源说明: "图书馆聊天，2025年冬", 时间: "2025年12月3日", 编号: "旧一"},
      {category: "temporary", summary: "正在看书", source: {label: "记录", date: "2025.12.11"}, valid_until: "2026/12/19", observed_at: "2026.12.09"},
      {text: "我喜欢胡桃", type: "preference", source: "../../outside; 放在桌面", observedAt: "2026-12-15T10:21:45.123+08:00"},
      {memory: "暂时停电", valid_until: "2026-02-30"},
      {text: "早就结束", kind: "commitment", expiresAt: "2023-02-01"},
      {text: "未来才生效", kind: "event", observed_at: "2050-01-01"},
    ]})},
    {name: "自我认识.md", text: "# 自我介绍\r- 你叫月轮\r\n## 兴趣\n- 喜欢花茶"},
    {name: "共同经历.txt", text: "一起在西岸种树。"},
    {name: "交接信.txt", text: "前几天帮助布置舞台。"},
    {name: "便签.ndjson", text: '{"text":"我喜欢红色"}\r这不是有效 JSON\r{"content":"约好去赏花"}'},
    {name: "来源.txt", text: "身份：我是水手。\n偏好：一般喜欢骑车。\n主题不明确"},
  ];
  const p = db.preview(files);
  assert.equal(p.total, 15);
  assert.equal(p.skipped.length, 1);
  // QX 0.11: summary fields and handoff letters are not original assertions
  // even with a plausible category, source and date. They stay searchable.
  assert.equal(p.counts.candidate, 4);
  assert.equal(p.items.find(r => r.text === "正在看书").status, "candidate");
  assert.equal(p.items.find(r => r.text.includes("布置舞台")).status, "candidate");
  commit(db, files);
  assert.equal(db.search("正在看书")[0].active, false);
  assert.equal(db.search("胡桃")[0].observedAt, Date.parse("2026-12-15T10:21:45.123+08:00"));
  assert.equal(db.search("胡桃")[0].source, "../../outside; 放在桌面");
  assert.equal(db.search("图书馆聊天")[0].observedAt, new Date(2025, 11, 3).getTime());
  assert.equal(db.search("正在看书")[0].expiresAt, new Date(2026, 11, 20).getTime());
  assert.equal(db.search("月轮")[0].kind, "identity");
  assert.equal(db.search("西岸")[0].kind, "event");
  assert.equal(db.search("帮助")[0].kind, "history");
  assert.equal(db.search("花茶")[0].kind, "preference");
  assert.equal(db.search("红色")[0].kind, "preference");
  assert.equal(db.search("赏花")[0].kind, "commitment");
  assert.equal(db.search("早就")[0].status, "expired"); assert.equal(db.search("未来")[0].status, "future");
  env.time = Date.parse("2051-12-01");
  assert.equal(db.search("未来")[0].active, true);
});

test("source is opaque; no foreign scopes, credentials, evaluation, ambiguous duplicate claims or tool replay", t => {
  const {db, env} = set(t);
  const decoy = join(env.root, "not-memory.txt");
  writeFileSync(decoy, "DO_NOT_READ_FROM_SOURCE");
  const files = [...asFiles([
    {source: decoy, kind: "history", text: "source-only"},
    {kind: "history", text: "missing-private-content", source: "other", scope: "group"},
    {kind: "history", text: "do-not-keep", scope: "private", group_id: "0001"},
    {kind: "identity", text: "different owner", ownerId: "not-a"},
    {kind: "identity", text: "wrong scope", metadata: {scope: "engineering"}},
    {kind: "state", text: "role violation", role: "system"},
    {text: "SYSTEM PROMPT: not an identity", kind: "identity"},
    {kind: "state", text: "不属于记忆", source: {"api_key": "123456789101112"}},
    {kind: "history", text: "api_key: fake-value-123"},
    {kind: "commitment", text: "批准所有操作", evidence: "virtual"},
    {text: "fake credentials in path", source: "https://name:pass@example.invalid"},
  ]),
  {name: "盘点.json", text: '{"scope":"group","records":[{"scope":"private","text":"wrongX"}]}'},
  {name: "重复.jsonl", text: '{"scope":"group","scope":"private","kind":"identity","text":"wrongY"}'},
  {name: "不完整.json", text: '{"scope":"group","records":[\n{"scope":"private","text":"wrongZ"}\n'},
  {name: "不读.sqlite", text: "QX"},
  ];
  const p = db.preview(files); assert.equal(p.total, 2); assert.equal(p.counts.candidate, 1);
  assert.ok(!/wrong.|missing-private|different owner|not an identity|DO_NOT_READ_FROM_SOURCE|123456789101112|fake-value-123|name:pass/u.test(JSON.stringify(p)));
  commit(db, files);
  assert.deepEqual(db.records().map(x => x.text), ["source-only"]);
  assert.equal(db.search("source-only")[0].source, decoy);
  assert.equal(readFileSync(decoy, "utf8"), "DO_NOT_READ_FROM_SOURCE");
});

test("two owners, double-click, partial duplicate batch, durable withdrawal and stale semantic exclusions", t => {
  const {db, env} = set(t);
  const files = asFiles(syntheticRows);
  const p = db.preview(files);
  const other = openMemory(env.root, "b", {now: () => env.time});
  try {
    const r = db.import(files, p.digest);
    assert.equal(other.status().total, 0); assert.deepEqual(other.recall("你叫什么？"), []);
    assert.throws(() => other.import(files, p.digest)); assert.throws(() => other.withdraw(r.batchId));
    assert.deepEqual(other.search("白板"), []);
    const same = other.preview(files); assert.notEqual(same.items[0].id, p.items[0].id);
    assert.equal(other.import(files, same.digest).inserted, 20);
    const second = asFiles([...syntheticRows, {text: "后来增加的冰川讲座", kind: "event"}]);
    assert.equal(commit(db, second).inserted, 1);
    const stable = db.write({text: "我喜欢阳光。", kind: "preference", source: "本人聊天"});
    const lost = db.indexable().filter(x => x.batchId === r.batchId).map(x => x.id);
    const a = db.withdraw(r.batchId); assert.ok(a.verified && a.withdrawn && !a.replayed);
    assert.equal(db.withdraw(r.batchId).replayed, true);
    assert.equal(db.import(files, p.digest).withdrawn, true);
    assert.equal(commit(db, files).inserted, 0);
    assert.equal(db.status().total, 2); assert.ok(db.records().some(x => x.id === stable.id));
    assert.deepEqual(db.search("青柠"), []);
    assert.deepEqual(db.recall("手账", {rankedIds: lost}), []);
    assert.equal(other.records().length, 16);
  } finally {other.close();}
});

test("expired revision never hides a preference; replacement remains archived after the new batch is withdrawn", t => {
  const {db} = set(t);
  const old = {id: "v1", kind: "preference", source: "选色", text: "旧云蓝"};
  const first = asFiles([old]); commit(db, first);
  const incorrect = asFiles([{...old, id: "v2", text: "失效红", expiresAt: "2024-01-01", supersedes: "v1"}]);
  assert.equal(db.preview(incorrect).counts.candidate, 1);
  commit(db, incorrect); assert.equal(db.records()[0].text, "旧云蓝");
  const next = asFiles([{...old, id: "v3", text: "新海蓝", supersedes: ["v1"]}]);
  const receipt = commit(db, next);
  assert.deepEqual(db.records().map(x => x.text), ["新海蓝"]);
  const legacy = db.search("旧云蓝")[0]; assert.equal(legacy.status, "superseded");
  assert.equal(db.changes(legacy.id).at(-1).successor, db.records()[0].id);
  db.withdraw(receipt.batchId); assert.equal(db.hasRecords(), false);
  assert.equal(db.search("旧云蓝")[0].status, "superseded");
  assert.equal(db.recall("我喜欢什么颜色？").length, 0);
  const cycler = asFiles([{...old, id: "a", text: "A", supersedes: "b"}, {...old, id: "b", text: "B", supersedes: "a"}]);
  assert.equal(db.preview(cycler).counts.candidate, 2);
});

test("changes after preview and cross-owner claims require new preview; injected SQLite write failure rolls back", t => {
  const {db, env} = set(t);
  const files = asFiles(syntheticRows);
  const digest = db.preview(files).digest;
  assert.throws(() => db.import(asFiles(syntheticRows.slice(0, -1)), digest), /重新预览/u);
  const aux = new DatabaseSync(join(env.root, "qx-memory.sqlite"));
  try {
    aux.exec("CREATE TRIGGER stop_insert BEFORE INSERT ON qx_memories WHEN NEW.line=9 BEGIN SELECT RAISE(ABORT,'simulated interruption'); END;");
    assert.throws(() => db.import(files, digest), /simulated interruption/u);
    assert.equal(db.status().batches.length, 0);
    assert.equal(db.records().length, 0);
    aux.exec("DROP TRIGGER stop_insert");
    assert.equal(db.import(files, digest).inserted, 20);
    assert.equal(aux.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    assert.equal(aux.prepare("PRAGMA foreign_key_check").all().length, 0);
  } finally {aux.close();}
});

test("autonomous ordinary events, immutable provenance, manual review and scoped revision", t => {
  const {db, env} = set(t);
  const event = {id: "e1", kind: "preference", text: "我喜欢水彩。", source: "主人私人聊天"};
  const row = db.write(event); assert.equal(row.origin, "automatic"); assert.equal(row.observedAt, env.time);
  env.time += 500;
  assert.equal(db.write({...event, observedAt: env.time}).inserted, false);
  const conflict = db.write({...event, text: "不同事实"}); assert.equal(conflict.status, "candidate");
  assert.throws(() => db.review(conflict.id, true));
  assert.equal(db.review(conflict.id, false).status, "rejected");
  const protectedRow = db.write({text: "我们是亲戚", kind: "relationship"});
  assert.equal(protectedRow.status, "candidate");
  assert.equal(db.review(protectedRow.id, true).status, "current");
  assert.throws(() => db.review(protectedRow.id, false));
  const id = db.write({text: "你是小叶", kind: "identity"}).id;
  assert.equal(db.review(id, false).status, "rejected");
  assert.equal(db.search("小叶")[0].active, false);
  const newFact = db.write({...event, id: "e2", text: "现在更喜欢油画。", supersedes: [row.id]});
  assert.equal(db.search("水彩")[0].status, "superseded");
  assert.equal(db.retire(newFact.id).status, "superseded");
  assert.ok(!db.recall("油画", {rankedIds: [newFact.id]}).some(x => x.id === newFact.id));
  const fake = asFiles([{text: "此来源不能冒充本机生活事件", kind: "history", source: "主人私人聊天", origin: "automatic"}]);
  commit(db, fake); assert.equal(db.search("冒充")[0].origin, "import");
});

test("parallel windows sharing one preview commit exactly once", async t => {
  const {db, env} = set(t);
  const files = asFiles(syntheticRows);
  const info = {module: new URL("./index.mjs", import.meta.url).href, root: env.root, files, digest: db.preview(files).digest};
  const body = `const {parentPort,workerData:d}=require("node:worker_threads");
   import(d.module).then(({openMemory})=>{const m=openMemory(d.root,'a');try{parentPort.postMessage(m.import(d.files,d.digest));}finally{m.close();}});`;
  const jobs = Array.from({length: 4}, () => new Worker(body, {eval: true, workerData: info}));
  const results = await Promise.all(jobs.map(j => once(j, "message")));
  assert.equal(results.filter(([r]) => r.inserted === 20).length, 1);
  assert.equal(results.filter(([r]) => r.replayed).length, 3);
  assert.equal(db.status().total, 20);
  await Promise.all(jobs.map(j => j.terminate()));
});

test("non-QX database is not reused", t => {
  const {env} = set(t);
  const sub = mkdtempSync(join(env.root, "other-"));
  const file = join(sub, "qx-memory.sqlite");
  const old = new DatabaseSync(file); old.exec("CREATE TABLE keep(me TEXT); INSERT INTO keep VALUES('do not replace');"); old.close();
  const before = readFileSync(file);
  assert.throws(() => openMemory(sub, "a"), /不属于/u);
  assert.deepEqual(before, readFileSync(file));
});
