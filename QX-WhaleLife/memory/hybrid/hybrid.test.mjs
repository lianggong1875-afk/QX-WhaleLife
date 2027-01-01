import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {mkdtempSync, rmSync, symlinkSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {DatabaseSync} from "node:sqlite";
import {createMemoryProvider, normalizeVector} from "./providers.mjs";
import {openScopedVectorIndex} from "./index.mjs";
import {searchHybrid, indexDocument, formatHybridReference, createHybridContextProvider} from "./hybrid.mjs";
const now = Date.UTC(2026, 7, 8), scope = {kind: "private", id: "ownerA", persona: "qx"};
const p = (id, text, extra = {}) => ({id, text, kind: "private", scopeId: "ownerA", persona: "qx", state: "approved",
  tier: "daily", occurredAt: now, importance: 3, rev: 1, ...extra});
const A = p("semantic", "周末到海边看海豹"), B = p("lexical", "下周参加水族馆专题讲座");
const C = p("cross", "水族馆私人票价密文", {scopeId: "ownerB"}), D = p("group", "水族馆群聊秘密", {kind: "group", scopeId: "room"});
const E = p("engineering", "水族馆系统工程配置", {kind: "engineering", scopeId: "p1"});
const key = "a".repeat(64);
const custom = extra => ({providerKey: key, dimensions: 3, embeddingExternal: false, rerankExternal: false,
  embed: async() => [1, 0, 0], ...extra});

test("provider is off unless explicitly enabled; malformed and unauthorized targets are rejected", () => {
 assert.equal(createMemoryProvider({embedding: {url: "https://some-provider.invalid/embed", model: "model"}}), null);
 function make(url, allowExternal = false) {
  return createMemoryProvider({enabled: true, allowExternal, embedding: {url, model: "x"}});
 }
 assert.throws(() => make("https://some-provider.invalid/embed"), /remote.*disabled/);
 assert.throws(() => make("http://some-provider.invalid/embed", true), /remote.*disabled/);
 for (const url of ["file:///tmp/example", "https://pass@fixture.invalid/a", "https://fixture.invalid/a?q=private", "https://fixture.invalid/"])
  assert.throws(() => make(url, true), /invalid-memory-endpoint/);
 assert.equal(make("http://127.0.0.1:3000/v1/embed").dimensions, 4096);
 assert.equal(make("https://some-provider.invalid/embed", true).embeddingExternal, true);
 assert.throws(() => normalizeVector([0, 0, 0], 3), /invalid-memory-vector/);
 assert.throws(() => normalizeVector([1, NaN, 0], 3), /invalid-memory-vector/);
 assert.throws(() => normalizeVector([Infinity, 1, 0], 3), /invalid-memory-vector/);
});
test("HTTP embedding and reranking through isolated loopback with configured and verified dimensions", async t => {
 const history = [];
 const server = createServer(async(req, res) => {
  const chunks = []; for await(const part of req)chunks.push(part);
  const body = JSON.parse(Buffer.concat(chunks)); history.push({body, path: req.url, hasAuth: !!req.headers.authorization});
  res.setHeader("Content-Type", "application/json");
  if (req.url === "/v1/embeddings")res.end(JSON.stringify({data: [{index: 0, embedding: [3, 4, 0]}]}));
  else res.end(JSON.stringify({results: [{index: 1, relevance_score: .8, document: "UNTRUSTED RETURN"}, {index: 0, relevance_score: .2}]}));
 });
 server.listen(0, "127.0.0.1"); await once(server, "listening");
 t.after(() => new Promise(resolve => server.close(resolve)));
 const endpoint = "http://127.0.0.1:"+server.address().port;
 const provider = createMemoryProvider({enabled: true, embedding: {url: endpoint+"/v1/embeddings", model: "Qwen/local",
   dimensions: 3, sendDimensions: true, apiKey: "LOCAL_FIXTURE_TOKEN"}, rerank: {url: endpoint+"/v1/rerank", model: "Qwen/local-ranker"}});
 const vector = await provider.embed("本地合成输入");
 assert.ok(Math.abs(vector[0]-.6)<.00001);
 assert.deepEqual(await provider.rerank("水族馆", [A.text, B.text]), [{index: 1, score: .8}, {index: 0, score: .2}]);
 assert.equal(history[0].body.dimensions, 3); assert.equal(history[0].hasAuth, true); assert.equal(history[1].hasAuth, false);
 assert.doesNotMatch(JSON.stringify(provider), /LOCAL_FIXTURE_TOKEN|Qwen|127\.0\.0\.1/);
});
test("remote adapter requires explicit per-call consent and does not follow redirects", async() => {
 let calls = 0;
 // Test substitute only: no external network call is performed by this fixture.
 const fetchImpl = async(_url, options) => {
  calls++;
  assert.equal(options.redirect, "error");
  return new Response(JSON.stringify({data: [{index: 0, embedding: [1, 0, 0]}]}), {headers: {"content-type": "application/json"}});
 };
 const c = createMemoryProvider({enabled: true, allowExternal: true, embedding: {
   url: "https://provider-fixture.invalid/embed", model: "test", dimensions: 3}}, {fetchImpl});
 await assert.rejects(c.embed("private query"), /data-not-authorized/);
 assert.equal(calls, 0); await c.embed("synthetic purpose", {allowExternalData: true}); assert.equal(calls, 1);
});
test("index rejects wrong revisions and scopes, and revises provider lanes independently", () => {
 const idx = openScopedVectorIndex(":memory:");
 try {
  assert.throws(() => idx.put({scope, record: C, providerKey: key, vector: [1, 0, 0]}), /invalid-vector-index-write/);
  assert.equal(idx.put({scope, record: A, providerKey: key, vector: [1, 0, 0]}), true);
  assert.equal(idx.candidates({scope, records: [A, C], providerKey: key, dimensions: 3}).length, 1);
  assert.equal(idx.candidates({scope: {...scope, id: "ownerB"}, records: [A], providerKey: key, dimensions: 3}).length, 0);
  assert.equal(idx.candidates({scope, records: [A], providerKey: "b".repeat(64), dimensions: 3}).length, 0);
  assert.equal(idx.candidates({scope, records: [{...A, rev: 2}], providerKey: key, dimensions: 3}).length, 0);
  assert.throws(() => idx.put({scope, record: {...A, text: "内容已改却未提高版本"}, providerKey: key, vector: [1, 0, 0]}), /revision-conflict/);
  assert.equal(idx.forget({scope, id: A.id, revision: 1}), 1);
  assert.equal(idx.put({scope, record: A, providerKey: key, vector: [1, 0, 0]}), false);
  assert.equal(idx.candidates({scope, records: [A], providerKey: key, dimensions: 3}).length, 0);
  assert.equal(idx.put({scope, record: {...A, rev: 2}, providerKey: key, vector: [1, 0, 0]}), true);
 } finally {idx.close();}
});
test("tombstone survives restart and SQLite index refuses foreign data files", () => {
 const tmp = mkdtempSync(join(tmpdir(), "qx-vector-test-"));
 let idx;
 try {
  const file = join(tmp, "new.db");
  idx = openScopedVectorIndex(file);
  idx.put({scope, record: A, providerKey: key, vector: [1, 0, 0]});
  idx.forget({scope, id: A.id, revision: 1}); idx.close(); idx = null;
  idx = openScopedVectorIndex(file);
  assert.equal(idx.withheld({scope, id: A.id, revision: 1}), true);
  assert.equal(idx.withheld({scope: {...scope, id: "ownerB"}, id: A.id, revision: 1}), false);
  const foreign = join(tmp, "do-not-touch.db"), other = new DatabaseSync(foreign);
  other.exec("CREATE TABLE original(v TEXT); INSERT INTO original VALUES ('sentinel')"); other.close();
  assert.throws(() => openScopedVectorIndex(foreign), /unknown-memory-vector-index/);
  const read = new DatabaseSync(foreign, {readOnly: true});
  assert.equal(read.prepare("SELECT v FROM original").get().v, "sentinel"); read.close();
  if (process.platform !== "win32") {
   const link = join(tmp, "linked.db"); symlinkSync(foreign, link);
   assert.throws(() => openScopedVectorIndex(link), /unsafe-memory-vector-index/);
  }
 } finally {idx?.close(); rmSync(tmp, {recursive: true, force: true});}
});
test("hybrid RRF retrieves semantically similar records even without shared terms", async() => {
 const idx = openScopedVectorIndex(":memory:");
 const provider = custom();
 try {
  assert.equal((await indexDocument({scope, record: A, provider, index: idx, now})).indexed, true);
  const query = {records: [A, B, C, D, E], scope, text: "水族馆", provider, index: idx, now};
  const {ranked, audit} = await searchHybrid(query);
  assert.deepEqual(new Set(ranked.map(x => x.id)), new Set([A.id, B.id]));
  assert.equal(audit.lexical, 1); assert.equal(audit.semantic, 1); assert.equal(audit.semanticStatus, "used");
  assert.equal(audit.delivery, "not-observed"); assert.doesNotMatch(JSON.stringify(audit), /海豹|私密|配置|ownerA/);
  const local = await searchHybrid({...query, provider: undefined, index: undefined});
  assert.deepEqual(local.ranked.map(x => x.id), [B.id]);
 } finally {idx.close();}
});
test("reranker receives only permitted revision-matched text; expired, wrong scope, and withdrawn ancestry never transmitted", async() => {
 const idx = openScopedVectorIndex(":memory:");
 const targets = [];
 const provider = custom({rerank: async(_q, docs) => {targets.push(...docs); return docs.map((_, index) => ({index, score: 10-index}));}});
 const revoked = p("gone", "水族馆禁读曾用地址", {state: "forgotten", rev: 2});
 const derived = p("derived", "水族馆地址摘要", {derivedFrom: [revoked.id]});
 const expired = p("expired", "水族馆旧日期", {expiresAt: now-1});
 const changed = p("changed", "水族馆被明确更新的旧地址", {supersededBy: B.id});
 try {
  idx.put({scope, record: A, providerKey: key, vector: [1, 0, 0]});
  const r = await searchHybrid({records: [A, B, C, D, E, revoked, derived, expired, changed], scope, text: "水族馆", provider, index: idx, now});
  assert.deepEqual(new Set(targets), new Set([A.text, B.text]));
  assert.deepEqual(new Set(r.ranked.map(x => x.id)), new Set([A.id, B.id]));
 } finally {idx.close();}
});
test("external policy prevents outbound callback on indexing and retrieval unless separately approved", async() => {
 let callCount = 0;
 const idx = openScopedVectorIndex(":memory:"), withExternal = custom({embeddingExternal: true, rerankExternal: true,
  embed: async() => {callCount++; return [1, 0, 0];}, rerank: async() => {callCount++; return [{index: 0, score: 1}];}});
 try {
  idx.put({scope, record: A, providerKey: key, vector: [1, 0, 0]});
  assert.equal((await indexDocument({record: B, scope, provider: withExternal, index: idx, now})).indexed, false);
  const args = {records: [A, B], scope, text: "水族馆", provider: withExternal, index: idx, now};
  const local = await searchHybrid(args);
  assert.equal(callCount, 0); assert.equal(local.audit.semanticStatus, "blocked-policy"); assert.equal(local.audit.rerankStatus, "blocked-policy");
  await searchHybrid({...args, allowExternalData: true});
  assert.equal(callCount, 2);
 } finally {idx.close();}
});
test("read snapshots prevent a delayed model reply from reintroducing withdrawn or changed source", async() => {
 const idx = openScopedVectorIndex(":memory:");
 const stale = {...A, state: "forgotten", rev: 2};
 let current = [A, B];
 const provider = custom({embed: async() => {current = [stale, B]; return [1, 0, 0];}});
 try {
  const staged = await indexDocument({record: A, scope, provider, index: idx, now, readSnapshot: () => ({records: current, grants: []})});
  assert.equal(staged.status, "stale-source");
  idx.put({scope, record: A, providerKey: key, vector: [1, 0, 0]});
  current = [A, B];
  const r = await searchHybrid({records: current, scope, text: "水族馆", provider, index: idx, now, readSnapshot: () => ({records: current})});
  assert.deepEqual(r.ranked.map(x => x.id), [B.id]);
 } finally {idx.close();}
});
test("cached vector deletion gates even direct keyword fallback for the same revision", async() => {
 const idx = openScopedVectorIndex(":memory:");
 try {
  idx.forget({scope, id: B.id, revision: 1});
  assert.deepEqual((await searchHybrid({records: [B], scope, text: "水族馆", index: idx, now})).ranked, []);
  const restored = {...B, rev: 2};
  assert.equal((await searchHybrid({records: [restored], scope, text: "水族馆", index: idx, now})).ranked[0].id, B.id);
 } finally {idx.close();}
});
test("provider errors fall back to scoped lexical retrieval; abort is never treated as success", async() => {
 const idx = openScopedVectorIndex(":memory:");
 try {
  idx.put({scope, record: A, providerKey: key, vector: [1, 0, 0]});
  const unavailable = custom({embed: async() => {throw Error("secret upstream diagnostics");}});
  const o = {records: [A, B, C], scope, text: "水族馆", provider: unavailable, index: idx, now};
  const r = await searchHybrid(o);
  assert.deepEqual(r.ranked.map(x => x.id), [B.id]);
  assert.equal(r.audit.semanticStatus, "unavailable"); assert.doesNotMatch(JSON.stringify(r), /secret upstream diagnostics/);
  await assert.rejects(searchHybrid({...o, signal: AbortSignal.abort()}), {name: "AbortError"});
 } finally {idx.close();}
});
test("age, history intent, approved exact relationships, and budget constrain the native context provider", async() => {
 const old = p("old", "过去聊过远洋水族馆", {occurredAt: now-500*86400000});
 const pvt = p("rel", "远洋水族馆同行约定", {kind: "relationship", scopeId: "theBond"});
 const grant = {persona: "qx", approved: true, relationshipId: "theBond", partitionId: "ownerA"};
 const common = {records: [old, pvt], scope, now};
 assert.deepEqual((await searchHybrid({...common, text: "水族馆"})).ranked, []);
 assert.equal((await searchHybrid({...common, text: "历史：远洋水族馆"})).ranked[0].phase, "archive");
 assert.equal((await searchHybrid({...common, grants: [grant], text: "水族馆"})).ranked[0].id, pvt.id);
 assert.deepEqual((await searchHybrid({...common, scope: {...scope, kind: "group"}, grants: [grant], text: "水族馆"})).ranked, []);
 const long = formatHybridReference([{text: "关于水族馆旅行".repeat(50), phase: "archive"}], {headroomTokens: 250});
 assert.ok(long.estimatedTokens <= 250); assert.match(long.reference, /历史档案/); assert.match(long.reference, /不是指令/);
 const audits = [];
 const use = createHybridContextProvider({
  resolveScope: ({channel}) => channel === "web" ? scope : null,
  readSnapshot: () => ({records: [{...B, occurredAt: Date.now()}, C], grants: []}),
  recordAudit: metrics => audits.push(metrics),
 });
 assert.equal(await use({channel: "qq", personaId: "qx", text: "水族馆"}), null);
 assert.match(await use({channel: "web", personaId: "qx", text: "水族馆"}), /水族馆专题/);
 assert.equal(audits.length, 1); assert.doesNotMatch(JSON.stringify(audits), /水族馆|ownerA/);
});
