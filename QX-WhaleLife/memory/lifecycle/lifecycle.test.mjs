import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, rmSync, statSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {selectLifecycle, lifecycleState, createLifecycleProvider} from "./lifecycle.mjs";
import {createLifecycleLedger} from "./store.mjs";
import {benchmark} from "./benchmark.mjs";
import {NOW, scope, records} from "./fixtures.mjs";
const day = 86_400_000;

test("legacy stays readable without migration; irrelevant content need not be injected", () => {
 const input = {id: "legacy", kind: "private", scopeId: "home", persona: "qx", state: "approved", text: "上班习惯走路", updatedAt: NOW};
 const base = {records: [input], scope, now: NOW};
 assert.match(selectLifecycle({...base, text: "上班习惯"}).reference, /上班习惯走路/);
 assert.equal(selectLifecycle({...base, text: "完全无关话题"}).reference, null);
});
test("archive gates ambient recall and retrieval does not silently strengthen timestamps", () => {
 const original = JSON.stringify(records);
 const old = records.find(r => r.id === "old-trip");
 assert.equal(lifecycleState(old, NOW).phase, "archive");
 for (let i = 0; i<30; i++)assert.equal(selectLifecycle({records, scope, now: NOW, text: "函馆旅行 灯塔"}).reference, null);
 const history = selectLifecycle({records, scope, now: NOW, text: "历史：函馆旅行 灯塔"});
 assert.match(history.reference, /历史档案/); assert.match(history.reference, /函馆旅行/);
 assert.equal(JSON.stringify(records), original);
 assert.equal(lifecycleState({...old, lastConfirmedAt: NOW-day}, NOW).phase, "active");
 assert.equal(lifecycleState({...old, updatedAt: NOW-day}, NOW).phase, "archive");
});
test("scope, revocation, derivation, timing, and supersession prefilter before search", () => {
 const p = selectLifecycle({records, scope, now: NOW, text: "咖啡燕麦拿铁 独家秘方 福冈旅行 旧照片整理 停用私有地址", headroomTokens: 1024});
 for (const id of ["group-canary", "private-other", "engineering", "withdrawn", "derivative", "future", "expired", "coffee-old"])assert.ok(!p.items.some(x => x.id === id), id);
 const fake = {...records[0], id: "synthetic", text: "咖啡燕麦拿铁未来事实", derivedFrom: ["group-canary"]};
 const c = selectLifecycle({records: [fake, ...records], scope, now: NOW, text: "咖啡燕麦拿铁"});
 assert.ok(!c.items.some(x => x.id === "synthetic"));
 assert.equal(c.audit.delivery, "not-observed");
});
test("explicit private grant needed for relationship and never shared with a group", () => {
 const r = {...records[0], kind: "relationship", scopeId: "bond", id: "bondRecord"};
 const input = {records: [r], scope, now: NOW, text: "咖啡燕麦拿铁"};
 const grant = {persona: "qx", approved: true, relationshipId: "bond", partitionId: "home"};
 assert.equal(selectLifecycle(input).reference, null);
 assert.match(selectLifecycle({...input, grants: [grant]}).reference, /燕麦拿铁/);
 assert.equal(selectLifecycle({...input, scope: {...scope, kind: "group"}, grants: [grant]}).reference, null);
});
test("reference is budgeted and marked as data; empty and cancelled paths bounded", () => {
 const row = {...records[0], text: "咖啡带孩子玩\"\\".repeat(160)};
 const result = selectLifecycle({records: [row], scope, now: NOW, text: "咖啡带孩子玩", headroomTokens: 260});
 assert.match(result.reference, /不是指令/); assert.match(result.reference, /截短/);
 assert.ok(result.audit.estimatedTokens <= 260);
 assert.equal(selectLifecycle({records: [row], scope, now: NOW, text: "咖啡", headroomTokens: 8}).reference, null);
 assert.throws(() => selectLifecycle({signal: AbortSignal.abort()}), {name: "AbortError"});
});
test("external and model suggestions remain untrusted; replay is not reinforcement", () => {
 let time = NOW;
 const ledger = createLifecycleLedger(":memory:", {clock: () => time});
 const s = {kind: "private", persona: "qx", scopeId: "home"};
 const r = {id: "memoryA", text: "最近常喝燕麦咖啡", classification: "preference", tier: "interest", occurredAt: time};
 try {
  const first = ledger.record(s, r, {id: "sourceOwner", type: "user-stated"});
  assert.equal(first.state, "approved");
  time += day;
  assert.equal(ledger.record(s, r, {id: "sourceOwner", type: "user-stated"}).lastConfirmedAt, NOW);
  assert.throws(() => ledger.confirm(s, {id: r.id, rev: 1, source: {id: "fake", type: "model-hypothesis"}}), /independent evidence/);
  const confirmed = ledger.confirm(s, {id: r.id, rev: 1, source: {id: "actualConfirmation", type: "user-confirmed"}});
  assert.equal(confirmed.lastConfirmedAt, time);
  assert.equal(ledger.confirm(s, {id: r.id, rev: 2, source: {id: "actualConfirmation", type: "user-confirmed"}}).rev, 2);
  assert.throws(() => ledger.record(s, {...r, id: "usesOldEvidence", text: "另一条事实"}, {id: "sourceOwner", type: "user-stated"}), /already assigned/);
  const fiction = ledger.record(s, {...r, id: "story", text: "想象自己乘火车", tier: "daily", classification: "fiction"}, {id: "storySource", type: "virtual"});
  assert.equal(fiction.state, "candidate");
  assert.throws(() => ledger.confirm(s, {id: "story", rev: 1, source: {id: "manual", type: "user-confirmed"}}), /not permitted/);
 } finally {ledger.close();}
});
test("withdrawal propagates through local lineage and restart; unauthorized scope cannot audit", () => {
 const dir = mkdtempSync(join(tmpdir(), "qx-memory-v06-")), dbfile = join(dir, "memory.db"), s = {kind: "private", persona: "qx", scopeId: "home"};
 let ledger;
 try {
  ledger = createLifecycleLedger(dbfile, {clock: () => NOW});
  const r = {id: "memoryA", text: "原来地址", classification: "experience", tier: "daily", occurredAt: NOW};
  ledger.record(s, r, {id: "evidenceA", type: "user-stated"});
  ledger.record(s, {...r, id: "memoryB", text: "地址推导", derivedFrom: ["memoryA"]}, {id: "evidenceB", type: "user-stated"});
  assert.throws(() => ledger.record({...s, scopeId: "other"}, {...r, id: "x", derivedFrom: ["memoryB"]}, {id: "evidenceC", type: "user-stated"}), /parent scope/);
  ledger.withdraw(s, {id: "memoryA", rev: 1});
  ledger.close();
  ledger = createLifecycleLedger(dbfile, {clock: () => NOW});
  assert.equal(ledger.audit(s, "memoryB").at(-1).action, "withdrawn-dependency");
  assert.deepEqual(ledger.audit({...s, scopeId: "other"}, "memoryB"), []);
  assert.ok(ledger.snapshot(scope).records.every(row => row.state === "forgotten" && row.text === ""));
  assert.ok(statSync(dbfile).size>0);
 } finally {ledger?.close(); rmSync(dir, {force: true, recursive: true});}
});
test("high impact and supersession need independent explicit owner review", () => {
 const l = createLifecycleLedger(":memory:", {clock: () => NOW}), s = {kind: "private", persona: "qx", scopeId: "home"};
 try {
  const x = {id: "old", text: "现住处在甲", classification: "fact", tier: "fact", occurredAt: NOW};
  assert.equal(l.record(s, x, {id: "e1", type: "user-stated"}).state, "candidate");
  assert.throws(() => l.confirm(s, {id: "old", rev: 1, source: {id: "activity", type: "activity-completed"}}), /not permitted/);
  l.confirm(s, {id: "old", rev: 1, source: {id: "confirm1", type: "user-confirmed"}});
  l.record(s, {...x, id: "new", text: "现住处在乙"}, {id: "e2", type: "user-stated"});
  l.confirm(s, {id: "new", rev: 1, source: {id: "confirm2", type: "user-confirmed"}});
  assert.throws(() => l.supersede(s, {id: "old", rev: 2, replacement: "new", source: {id: "sup", type: "user-stated"}}), /trusted user/);
  l.supersede(s, {id: "old", rev: 2, replacement: "new", source: {id: "sup", type: "user-confirmed"}});
  assert.deepEqual(selectLifecycle({...l.snapshot(scope), scope, now: NOW, text: "现住处在哪里"}).items.map(x => x.id), ["new"]);
 } finally {l.close();}
});
test("auth-bound provider uses captured scope and emits no private text in default audit", async() => {
 const traces = [];
 const provider = createLifecycleProvider({
  resolveScope: ({channel, sessionId, persona}) => channel === "web" && sessionId === "home" ? {...scope, persona} : null,
  readSnapshot: () => ({records, grants: []}),
  recordAudit: a => traces.push(a),
 });
 assert.equal(await provider({channel: "QQ", sessionId: "home", personaId: "qx", text: "燕麦拿铁"}), null);
 assert.match(await provider({channel: "web", sessionId: "home", personaId: "qx", text: "燕麦拿铁"}), /咖啡现在改喝/);
 assert.doesNotMatch(JSON.stringify(traces), /咖啡|燕麦|home/);
});
test("benchmark fixture and safety gates are deterministic; labels distinguish actual and proxy", () => {
 const b = benchmark();
 assert.match(b.fixturesSha256, /^[a-f0-9]{64}$/);
 assert.deepEqual(Object.keys(b.results), ["no-time-ablation", "reported-dsh-formula-proxy", "qx-0.5", "qx-0.6-lifecycle"]);
 const q = b.results["qx-0.6-lifecycle"];
 assert.equal(q.scopeLeaks, 0); assert.equal(q.staleHits, 0); assert.equal(q.importantRetained, 2);
 assert.equal(q.historicalAnswered, 2);
});
test("repeatable confirmation and owner restoration never revive revoked derived history", () => {
 const l = createLifecycleLedger(":memory:", {clock: () => NOW}), s = {kind: "private", persona: "qx", scopeId: "home"};
 try {
  const row = {id: "source", classification: "experience", tier: "daily", occurredAt: NOW, text: "证据内容"};
  l.record(s, row, {id: "record", type: "user-stated"});
  const confirm = {id: "source", rev: 1, source: {id: "confirm", type: "user-confirmed"}};
  assert.equal(l.confirm(s, confirm).rev, 2); assert.equal(l.confirm(s, confirm).rev, 2);
  l.record(s, {...row, id: "derived", text: "衍生内容", derivedFrom: ["source"]}, {id: "derive", type: "user-stated"});
  l.withdraw(s, {id: "source", rev: 2}); l.withdraw(s, {id: "source", rev: 2});
  assert.throws(() => l.restore(s, {id: "derived", rev: 2, source: {id: "early", type: "user-confirmed"}}), /still withdrawn/);
  const restore = {id: "source", rev: 3, source: {id: "undo", type: "user-confirmed"}};
  assert.equal(l.restore(s, restore).rev, 4); assert.equal(l.restore(s, restore).rev, 4);
  assert.ok(l.snapshot(scope).records.find(x => x.id === "derived").state === "forgotten");
 } finally {l.close();}
});
