import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, symlinkSync, readdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {previewBundle, buildReview, createTrialTarget, importReviewed, trialStatus, retractBatch, snapshotActive, archiveSearch, setProjectionPaused} from "./ledger.mjs";

const authority = {ownerId: "synthetic-owner", sessionId: "room-private", sources: [
 {id: "source-fixture", namespace: "world-mock", scope: "private", verified: true, evidence: ["user_confirmed", "recorded"]},
 {id: "source-group", namespace: "group-mock", scope: "group", verified: true, evidence: ["recorded"]},
]};
const t0 = Date.UTC(2026, 6, 1);
const row = (id, extra = {}) => ({id, kind: "commitment", scope: "private", text: "合成约定 "+id, source: "source-fixture",
 observed_at: "2026-06-30T10:00:00+08:00", valid_until: null, status: "current", supersedes: [], evidence: "user_confirmed", ...extra});
const encode = (...rows) => rows.map(r => JSON.stringify(r)).join("\n")+"\n";
function args(t) {
 const root = mkdtempSync(join(tmpdir(), "qx-ledger-synthetic-"));
 t.after(() => rmSync(root, {recursive: true, force: true}));
 const target = join(root, "qx-move-trial-room");
 const {ownerId, sessionId} = authority;
 const {seal} = createTrialTarget({target, ownerId, sessionId});
 return {root, target, ownerId, sessionId, seal, authority};
}
const review = (opts, jsonl, include, reviewId) => ({ ...opts, jsonl, review: buildReview({jsonl, authority: opts.authority, include, reviewId}), confirmed: true });

test("bounded UTF-8 JSONL enumerates invalid and unknown data with no body in reports", () => {
 const bad = row("private-marker", {text: "THIS_MUST_NEVER_SHOW", addedPrompt: "private"});
 const x = previewBundle(encode(row("good"), bad, row("unknown", {kind: "instruction"})), authority);
 assert.deepEqual(x.counts, {active: 1, archive: 0, blocked: 0, invalid: 2});
 assert.deepEqual(x.issues.map(y => y.code), ["unknown-or-missing-field", "unknown-enum"]);
 assert.doesNotMatch(JSON.stringify(x), /THIS_MUST_NEVER_SHOW|addedPrompt/);
 assert.throws(() => buildReview({jsonl: encode(row("good"), bad), authority, include: ["good"]}), /invalid-or-unknown/);
 assert.throws(() => previewBundle(Buffer.from([255, 254]), authority), /invalid-utf8/);
 assert.throws(() => previewBundle(Buffer.alloc(2*1024*1024+1), authority), /bundle-size/);
 const dupField = JSON.stringify(row("double")).replace('"kind":"commitment"', '"kind":"history","k\\u0069nd":"commitment"')+"\n";
 assert.equal(previewBundle(dupField, authority).issues[0].code, "duplicate-field");
 assert.equal(previewBundle(encode(row("duplicate"), row("duplicate")), authority).issues[0].code, "duplicate-id");
 assert.equal(previewBundle(encode(row("odd-date", {observed_at: "2026-02-30T00:00:00Z"})), authority).issues[0].code, "invalid-timestamp");
 assert.equal(previewBundle(encode(row("bad-unicode", {text: "\uD800"})), authority).issues[0].code, "invalid-memory-text");
 assert.equal(previewBundle(encode(row("empty-line"))+"\n", authority).issues[0].code, "invalid-json");
});
test("credentials and engineering role blocks stay out even before operator selection", () => {
 const a = row("cred", {text: "api_key = testonly-123456789"});
 const b = row("prompt", {text: "工程代理提示：should not be a life fact"});
 const x = previewBundle(encode(a, b), authority);
 assert.deepEqual(x.issues.map(y => y.code), ["detected-credential", "engineering-or-prompt-content"]);
 assert.doesNotMatch(JSON.stringify(x), /123456789|should not/);
});
test("scope and source provenance are independently verified; known excluded rows are not silently skipped", () => {
 const x = encode(
  row("fake", {source: "self-attested"}),
  row("group", {scope: "group", source: "source-group", evidence: "recorded"}),
  row("spoof", {scope: "private", source: "source-group"}),
  row("memory", {kind: "preference", evidence: "recorded"}),
 );
 const p = previewBundle(x, authority);
 assert.deepEqual(p.counts, {active: 0, archive: 1, blocked: 3, invalid: 0});
 assert.deepEqual(p.items.map(z => z.reason), ["source-unverified", "nonprivate-scope", "source-scope-mismatch", "owner-confirmation-required"]);
 assert.throws(() => buildReview({jsonl: x, authority, include: ["group"]}), /not-authorized/);
 assert.throws(() => buildReview({jsonl: x, authority: {...authority, sources: [{...authority.sources[0], verified: false}]}, include: ["fake"]}), /invalid-source-authority/);
});
test("trial target requires new empty root, exact owner/session/seal, and a fixed authorized review", t => {
 const q = args(t);
 assert.throws(() => createTrialTarget(q), /not-empty/);
 const shadow = join(q.root, "native-life"); mkdirSync(shadow);
 assert.throws(() => createTrialTarget({...q, target: join(shadow, "qx-move-trial-should-refuse")}), /unsafe-target/);
 const jsonl = encode(row("proof", {text: "只在已授权私聊看展"}));
 const a = review(q, jsonl, ["proof"]);
 assert.throws(() => importReviewed({...a, confirmed: false}), /explicit-isolated-import/);
 assert.throws(() => importReviewed({...a, jsonl: jsonl.replace(/\n/g, "\r\n")}), /review-digest-or-binding/);
 assert.throws(() => importReviewed({...a, sessionId: "wrong-person"}), /review-owner-or-session/);
 assert.throws(() => trialStatus({...q, seal: "c".repeat(48)}), /trial-binding-mismatch/);
 assert.throws(() => importReviewed({...a, review: {...a.review, include: ["invented"]}}), /not-authorized/);
 assert.throws(() => snapshotActive({...q, batches: ["move-"+"0".repeat(48)]}), /unknown-projection-batch/);
 assert.equal(trialStatus(q).records, 0);
});
test("path switch, filesystem overlap, symlink or foreign SQLite identity are refused", t => {
 const q = args(t);
 const target = join(q.root, "qx-move-trial-nonempty"); mkdirSync(target);
 const source = join(target, "source.jsonl"); writeFileSync(source, encode(row("sourced")));
 assert.throws(() => createTrialTarget({...q, target, sourceFiles: [source]}), /target-source-overlap/);
 assert.throws(() => createTrialTarget({...q, target}), /trial-target-not-empty/);
 if (process.platform !== "win32") {
  const candidate = join(q.root, "qx-move-trial-redirect");
  symlinkSync(q.target, candidate, "dir");
  assert.throws(() => trialStatus({...q, target: candidate}), /target-linked-directory/);
 }
 const dbFile = join(q.target, "migration.sqlite");
 rmSync(dbFile);
 const unrelated = new DatabaseSync(dbFile);
 unrelated.exec("CREATE TABLE user_private(v TEXT); INSERT INTO user_private VALUES ('ORIGINAL')"); unrelated.close();
 assert.throws(() => trialStatus(q), /unknown-target-sqlite-format/);
 const read = new DatabaseSync(dbFile, {readOnly: true});
 assert.equal(read.prepare("SELECT v FROM user_private").get().v, "ORIGINAL"); read.close();
});
test("real store writes separately, audits everything, and projects only scoped reviewed current useful facts", t => {
 const q = args(t);
 const contents = encode(
  row("promise", {text: "周六一起看展 未完成事项"}),
  row("identity", {kind: "identity", text: "名字只作归档 不得当提示词"}),
  row("relation", {kind: "relationship", text: "主人喜欢称呼千夏"}),
  row("preference", {kind: "preference", text: "目前喜欢喝红茶而不是浓咖啡"}),
  row("temporary", {kind: "state", text: "只是昨天心情", observed_at: null}),
  row("expired", {text: "过期约了更早时间", valid_until: "2026-06-30T20:00:00+08:00"}),
  row("rumor", {kind: "history", text: "旧史：海边日记, 地址不知道", observed_at: null, evidence: "inferred"}),
 );
 const p = review(q, contents, ["promise", "identity", "relation", "preference", "temporary", "expired", "rumor"]);
 const out = importReviewed(p);
 assert.equal(out.status, "committed");
 assert.equal(out.selected, 7); assert.equal(out.activeSelected, 4);
 assert.equal(importReviewed(p).replayed, true);
 const report = trialStatus(q);
 assert.equal(report.records, 7); assert.equal(report.routes.length, 7); assert.equal(report.timeRange.unknown, 2);
 assert.equal(report.timeRange.earliest, "2026-06-30T02:00:00.000Z");
 assert.doesNotMatch(JSON.stringify(report), /周六一起看展|名只作|只是昨天心情|更早时间|海边日记/);
 const projection = snapshotActive({...q, batches: [out.batchId], now: t0});
 assert.deepEqual(new Set(projection.records.map(x => x.provenance.recordId)), new Set(["promise", "relation", "preference"]));
 assert.ok(projection.records.every(x => x.scopeId === q.sessionId && x.persona === "qx" && x.state === "approved"));
 assert.equal(projection.records.find(x => x.provenance.recordId === "promise").provenance.kind, "commitment");
 assert.deepEqual(projection.grants, []);
 const history = archiveSearch({...q, batches: [out.batchId], query: "海边日记", limit: 3});
 assert.equal(history[0].id, "rumor"); assert.equal(history[0].observed_at, null);
 assert.match(history[0].label, /不代表当前/);
 assert.doesNotMatch(JSON.stringify(projection), /不得当提示词|昨天心情|海边日记|过期约/);
});
test("withdraw and independent later import do not affect hand-created outside files or replay automatically", t => {
 const q = args(t), separate = join(q.root, "manual-later-record.txt");
 const source = encode(row("one", {text: "迁移文本仅在第一批有效", observed_at: null}));
 const batch1 = importReviewed(review(q, source, ["one"]));
 writeFileSync(separate, "由用户后来新增");
 const batch2 = importReviewed(review(q, encode(row("later", {kind: "commitment", text: "本人后来再次明确批准另一条"})), ["later"]));
 assert.equal(retractBatch({...q, batchId: batch1.batchId, confirmed: true}).status, "retracted");
 assert.equal(retractBatch({...q, batchId: batch1.batchId, confirmed: true}).replayed, true);
 assert.equal(importReviewed(review(q, source, ["one"])).status, "retracted");
 const result = snapshotActive({...q, batches: [batch1.batchId, batch2.batchId], now: t0});
 assert.deepEqual(result.records.map(x => x.provenance.recordId), ["later"]);
 assert.deepEqual(archiveSearch({...q, batches: [batch1.batchId], query: "迁移文本", limit: 1}), []);
 assert.equal(readFileSync(separate, "utf-8"), "由用户后来新增");
 const replay = importReviewed(review(q, source, ["one"], "manual-reauthorization"));
 assert.equal(replay.status, "committed");
 assert.equal(snapshotActive({...q, batches: [replay.batchId], now: t0}).records[0].occurredAt, null);
});
test("supersession keeps newer confirmed statements without resurrecting an old overridden statement after retraction", t => {
 const q = args(t);
 const earlier = importReviewed(review(q, encode(row("old", {text: "旧约定是博物馆"})), ["old"]));
 const next = importReviewed(review(q, encode(row("new", {text: "最新约定是私人展览", supersedes: ["old"]})), ["new"]));
 assert.deepEqual(snapshotActive({...q, batches: [earlier.batchId, next.batchId], now: t0}).records.map(x => x.provenance.recordId), ["new"]);
 retractBatch({...q, batchId: next.batchId, confirmed: true});
 assert.deepEqual(snapshotActive({...q, batches: [earlier.batchId, next.batchId], now: t0}).records, []);
 assert.deepEqual(trialStatus(q).routes.find(x => x.id === "new").supersedes, ["old"]);
 const search = archiveSearch({...q, batches: [earlier.batchId], query: "博物馆", limit: 1});
 assert.equal(search[0].label, "历史资料，不代表当前事实");
});
test("unresolved/conflicting supersession and changed stable source IDs are errors, duplicates stay deduplicated", t => {
 const q = args(t);
 let data = encode(row("one", {supersedes: ["missing"]}));
 assert.throws(() => importReviewed(review(q, data, ["one"])), /supersession-source/);
 data = encode(row("one", {supersedes: ["two"]}), row("two", {supersedes: ["one"]}));
 assert.throws(() => importReviewed(review(q, data, ["one", "two"])), /supersession-cycle/);
 const orig = encode(row("one", {text: "已复核条目"}));
 const a = importReviewed(review(q, orig, ["one"]));
 assert.throws(() => importReviewed(review(q, encode(row("one", {text: "匿名改内容但复用稳定 ID"})), ["one"], "conflicting")), /conflicting-source-record-revision/);
 const b = importReviewed(review(q, encode(row("two", {text: "已复核条目"})), ["two"]));
 assert.equal(snapshotActive({...q, batches: [a.batchId, b.batchId], now: t0}).records.length, 1);
 assert.equal(trialStatus(q).records, 2);
});
test("interruption rolls back transaction, then same reviewed manifest reruns without duplicates", t => {
 const q = args(t), jsonl = encode(row("one"), row("two")), p = review(q, jsonl, ["one", "two"]);
 assert.throws(() => importReviewed(p, {afterWrite(index) {if (index === 0)throw Error("synthetic-interruption");}}), /synthetic-interruption/);
 assert.equal(trialStatus(q).records, 0); assert.equal(trialStatus(q).batches.length, 0);
 const first = importReviewed(p);
 assert.equal(first.status, "committed");
 assert.equal(importReviewed(p).replayed, true);
 assert.equal(trialStatus(q).records, 2);
});
test("abrupt process exit cannot leave a partially committed import, restart accepts exact same review", t => {
 const q = args(t), p = review(q, encode(row("a"), row("b")), ["a", "b"]);
 // Synthetic transaction fault in a separate process. No existing host is signalled or modified.
 const script = `import {importReviewed} from ${JSON.stringify(new URL("./ledger.mjs", import.meta.url).href)};importReviewed(${JSON.stringify(p)},{afterWrite(){process.exit(67);}});`;
 assert.throws(() => execFileSync(process.execPath, ["--input-type=module", "-e", script], {stdio: "ignore"}), e => e.status === 67);
 const result = importReviewed(p);
 assert.equal(result.status, "committed");
 assert.equal(trialStatus(q).routes.length, 2);
 assert.ok(readdirSync(q.target).every(n => [".qx-move-trial.json", "migration.sqlite"].includes(n)));
});

test("pause is durable, reviewable and reversible; it never revives an individually withdrawn batch", t => {
 const opts = args(t), bundle = encode(row("pause-case"));
 const batch = importReviewed(review(opts, bundle, ["pause-case"], "pause-case"));
 const q = {...opts, batches: [batch.batchId], now: t0};
 assert.equal(snapshotActive(q).records.length, 1);
 const pc = {...opts, paused: true, expectedRevision: 0, now: t0};
 assert.throws(() => setProjectionPaused(pc), /explicit-projection/);
 assert.throws(() => setProjectionPaused({...pc, seal: "f".repeat(48), confirmed: true}), /binding/);
 assert.deepEqual(setProjectionPaused({...pc, confirmed: true}), {paused: true, revision: 1, changedAt: t0, changed: true});
 assert.equal(trialStatus(opts).schema, 2);
 assert.equal(trialStatus(opts).projection.paused, true);
 assert.deepEqual(snapshotActive(q).records, []);
 assert.match(archiveSearch({...q, query: "pause-case", limit: 2})[0].text, /pause-case/);
 assert.throws(() => setProjectionPaused({...pc, paused: false, confirmed: true}), /revision-conflict/);
 const persisted = new DatabaseSync(join(opts.target, "migration.sqlite"), {readOnly: true});
 try {assert.equal(persisted.prepare("PRAGMA user_version").get().user_version, 2);} finally {persisted.close();}
 assert.equal(setProjectionPaused({...pc, paused: false, expectedRevision: 1, confirmed: true}).revision, 2);
 assert.equal(snapshotActive(q).records.length, 1);
 setProjectionPaused({...pc, expectedRevision: 2, confirmed: true});
 retractBatch({...opts, batchId: batch.batchId, confirmed: true});
 setProjectionPaused({...pc, paused: false, expectedRevision: 3, confirmed: true});
 assert.deepEqual(snapshotActive(q).records, []);
});
