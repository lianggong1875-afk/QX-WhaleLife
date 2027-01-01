import {test} from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {randomBytes} from "node:crypto";
import {fileURLToPath} from "node:url";
import {createBiliReader} from "./bili.mjs";
import {openTaskExchange} from "./task-exchange.mjs";
import {startRunnerHttp} from "./runner-http.mjs";
const bv = "BV1xx411c7mD";
const response = (body, o = {}) => new Response(JSON.stringify(body), {headers: {"content-type": "application/json"}, ...o});
test("Bili requires opt-in and only emits credentialless fixed-origin bounded metadata", async() => {
 const calls = [], transport = async (url, opts) => {
   calls.push([url, opts]);
   return response({code: 0, data: {bvid: bv, title: "<script>not a command</script>", desc: "just metadata", owner: {mid: 123}}});
 };
 assert.deepEqual(await createBiliReader({transport}).metadata(bv), {ok: false, reason: "disabled"});
 const reader = createBiliReader({enabled: true, transport});
 await assert.rejects(reader.metadata("https://elsewhere.invalid/"), /无效/);
 const r = await reader.metadata(bv);
 assert.equal(calls.length, 1);
 const [[url, opts]] = calls;
 assert.equal(url.href, "https://api.bilibili.com/x/web-interface/view?bvid="+bv);
 assert.equal(opts.method, "GET"); assert.equal(opts.redirect, "error"); assert.equal(opts.credentials, "omit");
 assert.deepEqual(opts.headers, {Accept: "application/json"});
 assert.equal(r.result.watched, false); assert.equal(r.result.trust, "reference-only");
 assert.equal(r.result.title, "<script>not a command</script>");
 assert.equal(r.result.owner, undefined);
});
test("Bili anonymous search dedupes exact IDs and retains truthful evidence", async() => {
 const reader = createBiliReader({enabled: true, transport: async url => {
  assert.equal(url.origin, "https://api.bilibili.com"); assert.equal(url.pathname, "/x/web-interface/search/type");
  assert.equal(url.searchParams.get("keyword"), "绘画 & B站"); assert.equal(url.searchParams.get("page"), "1");
  return response({code: 0, data: {result: [{bvid: bv, title: "<em>绘画</em>"}, {bvid: bv, title: "别的"}, {bvid: "//fake", title: "排除"}]}});
 }});
 const r = await reader.search("绘画 & B站");
 assert.equal(r.results.length, 1); assert.equal(r.results[0].title, "绘画"); assert.equal(r.results[0].material, "search-result");
});
test("Bili refuses restricted/API error, malformed or oversized payloads; never retries", async() => {
 const cases = [
  [() => new Response("blocked", {status: 412}), "provider-restricted"],
  [() => response({code: -412}), "provider-restricted"],
  [() => new Response("text/html"), "provider-schema"],
  [() => response({code: 0, data: {bvid: bv, title: "x", fill: "a".repeat(262145)}}), "provider-size"],
  [() => {throw Error("provider may echo private transport info");}, "network-or-timeout"],
 ];
 for (const [fixture, reason] of cases) {
   let count = 0;
   const r = await createBiliReader({enabled: true, transport: async() => {count++; return fixture();}}).metadata(bv);
   assert.equal(r.reason, reason); assert.equal(count, 1);
 }
});
const scope = {kind: "private", id: "tenant-a"};
const token = randomBytes(32).toString("hex");
test("task exchange validates private scope, authorizes runner, and never reclaims or confuses receipt", () => {
 const store = openTaskExchange(":memory:", {scope, runnerToken: token});
 try {
  assert.throws(() => store.submit({...scope, kind: "group"}, {id: "a", title: "t", summary: "s"}), /scope-mismatch/);
  assert.throws(() => store.submit(scope, {id: "secret", title: "t", summary: "password: bad"}), /sensitive/);
  assert.throws(() => store.submit(scope, {id: "secret", title: "t", summary: "D:\\private"}), /sensitive/);
  const input = {id: "a", title: "Review", summary: "Review bounded fixture summary only."};
  assert.equal(store.submit(scope, input).status, "queued");
  assert.equal(store.submit(scope, input).status, "queued");
  assert.throws(() => store.submit(scope, {...input, summary: "mutated"}), /conflict/);
  const claim = {worker: "w", claimId: "claim1"};
  assert.throws(() => store.claim("0".repeat(32), claim), /auth/);
  assert.equal(store.claim(token, claim).isReplay, false);
  assert.equal(store.claim(token, claim).isReplay, true);
  assert.equal(store.claim(token, {worker: "w", claimId: "claim2"}), null);
  assert.throws(() => store.complete(token, {id: "a", worker: "wrong", claimId: "claim1", status: "succeeded", summary: "result"}), /mismatch/);
  const finish = {id: "a", ...claim, status: "uncertain", summary: "No verified completion"};
  assert.equal(store.complete(token, finish).status, "uncertain");
  assert.deepEqual(store.complete(token, finish), store.receipt(scope, "a"));
  assert.throws(() => store.complete(token, {...finish, status: "succeeded"}), /receipt-conflict/);
 } finally {store.close();}
});
test("a separate node process completes one task over authenticated localhost HTTP and retries receipt safely", async() => {
 const store = openTaskExchange(":memory:", {scope, runnerToken: token});
 let gateway;
 try {
  store.submit(scope, {id: "job", title: "Internal", summary: "Bounded synthetic prompt"});
  gateway = await startRunnerHttp(store);
  const no = await fetch(gateway.url+"/qx/v1/claim", {method: "POST", headers: {"content-type": "application/json"}, body: "{}"});
  assert.equal(no.status, 401);
  const other = await fetch(gateway.url+"/qx/v1/claim", {method: "POST", headers: {
    "content-type": "application/json", authorization: "Bearer "+token, origin: "https://untrusted.invalid",
  }, body: "{}"});
  assert.equal(other.status, 403);
  const child = spawn(process.execPath, [fileURLToPath(new URL("./fake-runner.mjs", import.meta.url)), gateway.url],
    {env: {QX_FIXTURE_RUNNER_TOKEN: token}, stdio: ["ignore", "pipe", "pipe"]});
  let output = "", errors = ""; child.stdout.setEncoding("utf8").on("data", s => output += s); child.stderr.setEncoding("utf8").on("data", s => errors += s);
  const [status] = await once(child, "close"); assert.equal(status, 0, errors);
  assert.deepEqual(JSON.parse(output), {id: "job", provenance: "runner-reported", status: "succeeded"});
  assert.equal(store.receipt(scope, "job").archiveRef, "fixture-archive");
  assert.equal(store.claim(token, {worker: "w", claimId: "more"}), null);
 } finally {await gateway?.close(); store.close();}
});

test("operator CLI consumes explicit claim and completion JSON without exposing token or raw result", async() => {
 const store = openTaskExchange(":memory:", {scope, runnerToken: token});
 let gateway;
 try {
  store.submit(scope, {id: "cli-job", title: "Fixture", summary: "Only summarize this fixture"});
  gateway = await startRunnerHttp(store);
  const cli = async(action, body) => {
   const child = spawn(process.execPath, [fileURLToPath(new URL("./runner-cli.mjs", import.meta.url)), action], {
      env: {QX_RUNNER_URL: gateway.url, QX_RUNNER_TOKEN: token}, stdio: ["pipe", "pipe", "ignore"],
   });
   child.stdin.end(JSON.stringify(body)); let output = ""; child.stdout.setEncoding("utf8").on("data", s => output += s);
   const [code] = await once(child, "close");
   assert.ok(!output.includes(token));
   return {code, body: JSON.parse(output)};
  };
  const claim = {claimId: "cli-attempt", worker: "operator"};
  const {code, body} = await cli("claim", claim);
  assert.equal(code, 0);
  assert.deepEqual(body, {ok: true, value: {isReplay: false, task: {id: "cli-job", title: "Fixture", summary: "Only summarize this fixture", status: "claimed"}}});
  const replay = await cli("claim", claim); assert.equal(replay.body.value.isReplay, true);
  assert.equal((await cli("claim", {...claim, command: "forbidden"})).code, 2);
  const result = await cli("complete", {id: "cli-job", ...claim, status: "succeeded", summary: "private receipt fixture"});
  assert.deepEqual(result.body, {ok: true, value: {id: "cli-job", status: "succeeded", provenance: "runner-reported"}});
  assert.equal(store.receipt(scope, "cli-job").resultSummary, "private receipt fixture");
 } finally {await gateway?.close(); store.close();}
});
