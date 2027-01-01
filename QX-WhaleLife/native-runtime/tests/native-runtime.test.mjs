import {test} from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createServer} from "node:http";
import {createRequire} from "node:module";
import {once} from "node:events";
import {link, mkdir, mkdtemp, readFile, readdir, rename, writeFile, rm, realpath} from "node:fs/promises";
import {basename, dirname, join, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {tmpdir} from "node:os";
import {createInterface} from "node:readline";
import {setTimeout as delay} from "node:timers/promises";
import {HOST_PIN as pin} from "../host-release.mjs";

const root = process.env.WHALELIFE_ROOT ?? resolve("../wl-validation/upstream");
const runner = fileURLToPath(new URL("../start.mjs", import.meta.url));
const marker = "QX-NATIVE-READY ";
function launch(data, {entry = runner, upstream = root, preload = [], env = process.env} = {}) {
  const child = spawn(process.execPath, [...preload, entry, "--upstream", upstream, "--data", data], {
    stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env,
  });
  const exit = once(child, "exit"), rl = createInterface({input: child.stdout});
  let startupError = "";
  child.stderr.setEncoding("utf8").on("data", part => {startupError = (startupError+part).slice(-1200);});
  const ready = Promise.race([new Promise((ok, reject) => rl.on("line", line => {
    if (!line.startsWith(marker))return;
    try {ok(JSON.parse(line.slice(marker.length)));} catch (e) {reject(e);}
  })), exit.then(() => {throw Error("native child exited before publishing a verified endpoint: "+startupError.trim());}),
    delay(20000, undefined, {ref: false}).then(() => {throw Error("native startup timeout");})]);
  void ready.catch(() => {});
  const wait = () => Promise.race([exit, delay(10000, undefined, {ref: false}).then(() => {throw Error("native shutdown timeout");})]);
  async function stop() {
    if (child.exitCode === null && child.signalCode === null)child.stdin.end("stop\n");
    try {return await wait();}
    finally {
      if (child.exitCode === null && child.signalCode === null) {child.kill(); await exit;}
      rl.close();
    }
  }
  return {child, ready, wait, stop};
}
const req = (url, path, opts = {}) => fetch(url+path, {...opts, signal: AbortSignal.timeout(10000)});
test("native host preserves stock layout and styles, provides QX memory navigation, and releases an owned lock", {timeout: 45000}, async t => {
  const stage = await mkdtemp(join(await realpath(tmpdir()), "qx-host-check-"));
  const a = launch(stage);
  t.after(async() => {await a.stop().catch(() => {}); await rm(stage, {recursive: true, force: true});});
  const ep = await a.ready;
  assert.equal(ep.pid, a.child.pid);
  assert.match(ep.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.deepEqual(await (await req(ep.url, "/__qx_native_ready")).json(), ep);
  for (const [route, file] of [["/", "index.html"], ["/ui/styles.css", "styles.css"]]) {
    const actual = await req(ep.url, route);
    assert.equal(actual.status, 200);
    assert.deepEqual(Buffer.from(await actual.arrayBuffer()), await readFile(join(root, "core", "ui", file)));
  }
  const consoleReply = await req(ep.url, "/ui/app.js");
  assert.equal(consoleReply.status, 200);
  const consoleScript = await consoleReply.text();
  assert.match(consoleScript, /state\.status\?\.persona === "qx"/u);
  assert.ok(consoleScript.includes("/plugins/qx-life/private-memory"));
  const api = (path, body, headers = {}) => req(ep.url, path, {method: "POST", headers: {"Content-Type": "application/json", ...headers}, body: JSON.stringify(body)});
  assert.equal((await api("/plugins/qx-life/world", {action: "read"})).status, 401);
  assert.equal((await req(ep.url, "/__qx_native_ready", {headers: {Origin: "https://untrusted.invalid"}})).status, 403);
  const login = await api("/api/login", {password: ""});
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async(path, payload = {}) => {
    const response = await api(path, payload, {Cookie: cookie});
    return {status: response.status, value: await response.json()};
  };
  const dispatch = await req(ep.url, "/plugins/qx-life/dispatch-ui.js", { headers: { Cookie: cookie } });
  assert.equal(dispatch.status, 200, "the managed dispatch module must be served by the installed host");
  assert.match(dispatch.headers.get("content-type"), /javascript/u);
  assert.deepEqual(Buffer.from(await dispatch.arrayBuffer()), await readFile(new URL("../../native-life/dispatch-ui.js", import.meta.url)));
  const {value:opened} = await call("/api/session/current", {});
  const prior = opened.id;
  const notebook = await req(ep.url, "/plugins/qx-life/notebook-ui.js", { headers: { Cookie: cookie } });
  assert.equal(notebook.status, 200, "the installed assets page must be able to import the notebook module");
  assert.match(notebook.headers.get("content-type"), /^text\/javascript\b/u);
  assert.deepEqual(Buffer.from(await notebook.arrayBuffer()), await readFile(new URL("../../native-life/notebook-ui.js", import.meta.url)));
  const stars = new URL("../../starmap/", import.meta.url);
  for (const file of (await readdir(stars)).filter(name => name.endsWith(".js"))) {
    const actual = await req(ep.url, "/plugins/qx-life/starmap/" + file, { headers: { Cookie: cookie } });
    assert.equal(actual.status, 200, file);
    assert.match(actual.headers.get("content-type"), /^text\/javascript\b/u, file);
    assert.deepEqual(Buffer.from(await actual.arrayBuffer()), await readFile(new URL(file, stars)), file);
  }
  for (const file of ["starmap/routes.ts", "starmap/LICENSE.txt", "native-runtime/program-integrity.mjs"]) {
    const response = await req(ep.url, "/plugins/qx-life/" + file, { headers: { Cookie: cookie } });
    assert.equal(response.status, 404, file);
    await response.body?.cancel();
  }
  assert.equal((await call("/plugins/qx-life/world", {action: "read"})).status, 200);
  assert.equal((await call("/plugins/qx-life/world", {action: "plan", title: "Synthetic task", dueAt: Date.now()+3600_000})).status, 200);
  const reviewed = body => call("/plugins/qx-life/memory", body);
  assert.equal((await reviewed({action: "locate"})).value.session, prior);
  assert.equal((await reviewed({action: "candidate", session: prior, text: "FIXTURE_ONLY_NOTE", origin: "fixture", importance: 3})).status, 200);
  const first = (await reviewed({action: "read", session: prior})).value.notes[0];
  assert.equal(first.state, "candidate");
  assert.equal((await reviewed({action: "approve", session: prior, id: first.id, rev: first.rev})).status, 200);
  const {value:created} = await call("/api/session/current", {create: true});
  assert.notEqual(created.id, prior);
  assert.equal((await reviewed({action: "read", session: prior})).status, 409);
  assert.deepEqual((await reviewed({action: "read", session: created.id})).value.notes, []);
  await call("/api/session/current", {id: prior});
  assert.equal((await reviewed({action: "read", session: prior})).value.notes[0].state, "approved");
  assert.equal((await reviewed({action: "forget", session: prior, id: first.id, rev: first.rev+1})).status, 200);
  assert.equal((await reviewed({action: "read", session: prior})).value.notes[0].state, "forgotten");
  if (process.env.QX_EDGE) {
    const { withNativeEdge } = await import("../../acceptance/starmap-edge.mjs");
    const { verifyDispatchPanel } = await import("../../acceptance/dispatch-edge.mjs");
    const { verifyNotebookPanel } = await import("../../acceptance/notebook-edge.mjs");
    const { WebSocket } = createRequire(join(root, "package.json"))("ws");
    await withNativeEdge({ edge: process.env.QX_EDGE, profile: join(stage, "edge"), url: ep.url, cookie, WebSocket },
      async browser => {
        const connection = { ...browser, url: ep.url, cookie };
        await verifyDispatchPanel(connection);
        await verifyNotebookPanel(connection);
      });
  }
  const second = launch(stage);
  t.after(() => second.stop().catch(() => {}));
  assert.equal((await second.wait())[0], 4);
  assert.deepEqual(await (await req(ep.url, "/__qx_native_ready")).json(), ep);
  assert.equal((await a.stop())[0], 0);
  for (const lock of ["native-runtime.lock", "native-runtime.json"])
    await assert.rejects(readFile(join(stage, lock)), {code: "ENOENT"});
});
test("native process crash leaves durable settings and the next owner recovers the stale lock", {timeout: 45000}, async t => {
  const stage = await mkdtemp(join(tmpdir(), "qx-native-crash-"));
  const a = launch(stage);
  let b;
  t.after(async() => {await a.stop().catch(() => {}); await b?.stop().catch(() => {}); await rm(stage, {recursive: true, force: true});});
  const first = await a.ready;
  const configPath = join(stage, "host", "config", "config.json");
  const original = await readFile(configPath);
  a.child.kill("SIGKILL"); await a.wait();
  assert.ok((await readFile(join(stage, "native-runtime.lock"))).length>0);
  b = launch(stage);
  const second = await b.ready;
  assert.notEqual(second.instance, first.instance);
  assert.deepEqual(await readFile(configPath), original);
  assert.equal((await b.stop())[0], 0);
});


test("World's pending owner wake survives native restart exactly once; cancellation stays cancelled", {timeout: 110000}, async t => {
  const temp = await realpath(tmpdir()), stage = await mkdtemp(join(temp, "qx-world-wake-"));
  const ownedHosts = [];
  const home = join(stage, "fixture-home"), data = join(stage, "data");
  await mkdir(home);
  const allowed = ["PATH", "Path", "SYSTEMROOT", "SystemRoot", "WINDIR", "TZ", "LANG"];
  const env = {...Object.fromEntries(allowed.filter(k => process.env[k]).map(k => [k, process.env[k]])),
    HOME: home, USERPROFILE: home, TEMP: stage, TMP: stage, TMPDIR: stage};
  const defaults = JSON.parse(await readFile(join(root, "config.example.json"), "utf8"));
  assert.deepEqual([defaults.providers ?? [], defaults.models ?? []], [[], []], "fixture uses the verified stock no-model config");
  t.after(async() => {
    for (const host of ownedHosts)await host.stop().catch(() => {});
    const location = await realpath(stage).catch(() => null);
    if (location && dirname(location) === temp && basename(location).startsWith("qx-world-wake-"))
      await rm(location, {recursive: true, force: true, maxRetries: 3, retryDelay: 200});
  });
  async function boot() {
    const host = launch(data, {env}); ownedHosts.push(host);
    const {url} = await host.ready.catch(async error => {
      const directory = join(data, "host", "logs");
      const logs = await readdir(directory).catch(() => []);
      const detail = (await Promise.all(logs.filter(f => /^whalelife-\d{4}-\d\d-\d\d\.log$/u.test(f))
        .map(f => readFile(join(directory, f), "utf8")))).join("\n").split("\n")
        .filter(line => /error|fail|fault|qx-life/iu.test(line)).slice(-8).join("\n");
      throw Error(error.message+(detail ? "\n"+detail : ""), {cause: error});
    });
    const call = (path, payload, cookie) => req(url, path, {method: "POST",
      headers: {"Content-Type": "application/json", Origin: url, ...(cookie ? {Cookie: cookie} : {})}, body: JSON.stringify(payload)});
    const auth = await call("/api/login", {password: ""});
    assert.equal(auth.status, 200);
    const cookie = auth.headers.get("set-cookie").split(";")[0];
    const select = await call("/api/session/current", {}, cookie);
    assert.equal(select.status, 200);
    const world = async(action = "read", data = {}) => {
      const r = await call("/plugins/qx-life/world", {action, ...data}, cookie);
      assert.equal(r.status, 200);
      return (await r.json()).world;
    };
    return {host, world, url, cookie};
  }
  const first = await boot(), initial = await first.world();
  await first.world("policy", {paused: false, quietStart: "00:00", quietEnd: "00:00", rev: initial.policy.rev});
  const emptyTitle = "合成：无凭据时不生成";
  const emptyPlan = await first.world("plan", {title: emptyTitle, dueAt: Date.now(), nextAction: "world-review"});
  assert.equal(emptyPlan.activities.find(row => row.title === emptyTitle)?.actionOutcome, "local-action-no-evidence");
  assert.equal(emptyPlan.diaries.length, 0, "an automatic review may not use its own wake as evidence");
  const dueAt = Date.now()+12_000;
  const pendingTitle = "合成：重启后下一项";
  const cancelledTitle = "合成：不应唤醒";
  const pending = (await first.world("plan", {title: pendingTitle, dueAt})).activities.find(row => row.title === pendingTitle);
  const cancelled = (await first.world("plan", {title: cancelledTitle, dueAt, nextAction: "world-review"})).activities.find(row => row.title === cancelledTitle);
  const reviewTitle = "合成：授权整理本机活动回顾";
  const review = (await first.world("plan", {title: reviewTitle, dueAt, nextAction: "world-review"})).activities.find(row => row.title === reviewTitle);
  assert.ok(pending && cancelled && review);
  assert.equal(review.state, "scheduled");
  assert.equal(review.actionOutcome, undefined);
  await first.world("cancel", {id: cancelled.id, rev: cancelled.rev});
  assert.equal((await first.host.stop())[0], 0);
  assert.ok(Date.now()<dueAt, "fixture must stop the original scheduler before the pending action is due");
  const verify = world => {
    const relevant = world.events.filter(event => event.activityId === pending.id && event.type === "became-due");
    assert.equal(relevant.length, 1);
    assert.ok(relevant[0].at >= dueAt);
    assert.equal(world.activities.find(row => row.id === pending.id)?.state, "due");
    assert.equal(world.activities.find(row => row.id === cancelled.id)?.state, "cancelled");
    assert.ok(!world.events.some(event => event.activityId === cancelled.id && ["became-due", "became-missed"].includes(event.type)));
    assert.equal(world.budget.externalCalls, 0);
    assert.equal(world.activities.find(row => row.id === pending.id)?.actionOutcome, undefined);
    assert.equal(world.activities.find(row => row.id === cancelled.id)?.actionOutcome, undefined);
    const authorized = world.activities.find(row => row.id === review.id);
    assert.equal(authorized.state, "completed");
    assert.equal(authorized.actionOutcome, "local-action-completed");
    assert.equal(world.events.filter(event => event.activityId === review.id && event.type === "local-action-completed").length, 1);
    assert.equal(world.diaries.length, 1);
    assert.match(world.diaries[0].body, /1 项到期/u, "only the ordinary action's real wake is review evidence");
    assert.equal(world.diaries[0].receiptIds.length, 1);
    return relevant[0].id;
  };
  const second = await boot();
  const deadline = Math.max(dueAt+5000, Date.now()+4000);
  let world = await second.world();
  while (world.activities.find(row => row.id === pending.id)?.state === "scheduled" && Date.now()<deadline) {
    await delay(150); world = await second.world();
  }
  const eventId = verify(world);
  if (process.env.QX_EDGE) {
    const {withNativeEdge} = await import("../../acceptance/starmap-edge.mjs");
    const {WebSocket} = createRequire(join(root, "package.json"))("ws");
    await withNativeEdge({edge: process.env.QX_EDGE, profile: join(stage, "edge-world-wake"), url: second.url, cookie: second.cookie, WebSocket},
      async({cdp, evaluate, expect}) => {
        await cdp("Page.navigate", {url: second.url+"/plugins/qx-life/life.html"});
        const receipt = 'Array.from(document.querySelectorAll("#recent button")).find(b=>b.textContent==="看活动回顾")';
        await expect(receipt);
        await evaluate(receipt+".click()");
        await expect('!document.querySelector("#view-journal").hidden&&document.querySelector("#diaries").textContent.includes("1 项到期")');
        await evaluate('document.querySelector("[data-view=today]").click();document.querySelector("#new-plan").click()');
        await expect('!document.querySelector("#plan-form").hidden');
        assert.equal(await evaluate('document.querySelector("#plan-next-action").value'), "", "automatic execution is opt-in");
        const title = "真实 Edge 授权的合成安排", due = new Date(Date.now()+600000+28800000).toISOString().slice(0, 16);
        await evaluate('document.querySelector("#plan-title").value='+JSON.stringify(title)+
          ';document.querySelector("#plan-time").value='+JSON.stringify(due)+
          ';document.querySelector("#plan-next-action").value="world-review";document.querySelector("#plan-form").requestSubmit()');
        const row = 'Array.from(document.querySelectorAll("#agenda li")).find(li=>li.textContent.includes('+JSON.stringify(title)+'))';
        await expect('('+row+')?.textContent.includes("到期自动整理活动回顾")');
        await evaluate('Array.from(('+row+').querySelectorAll("button")).find(b=>b.textContent==="取消").click()');
        await expect('!('+row+')');
      });
  }
  const pause = await second.world("policy", {paused: true, quietStart: "00:00", quietEnd: "00:00", rev: world.policy.rev});
  const heldTitle = "合成：暂停时保留的约定";
  const held = (await second.world("plan", {title: heldTitle, dueAt: Date.now(), nextAction: "world-review"})).activities.find(row => row.title === heldTitle);
  assert.equal(held?.state, "scheduled");
  assert.equal((await second.host.stop())[0], 0);
  const third = await boot(), restored = await third.world();
  assert.equal(verify(restored), eventId, "the second restart must observe the same receipt, not deliver again");
  assert.equal(restored.nextAt, null, "a persisted pause must not arm the next wake on restart");
  assert.equal(restored.activities.find(row => row.id === held.id)?.state, "scheduled");
  assert.ok(!restored.events.some(event => event.activityId === held.id && event.type === "became-due"));
  await third.world("policy", {paused: false, quietStart: "00:00", quietEnd: "00:00", rev: pause.policy.rev});
  const resumeDeadline = Date.now()+5000;
  do {
    await delay(120); world = await third.world();
  } while (world.activities.find(row => row.id === held.id)?.state === "scheduled" && Date.now()<resumeDeadline);
  assert.equal(world.activities.find(row => row.id === held.id)?.state, "due");
  assert.equal(world.events.filter(event => event.activityId === held.id && event.type === "became-due").length, 1,
    "resuming must rearm the same pending action once");
  const heldResult = world.events.find(event => event.activityId === held.id && /^local-action-/u.test(event.type));
  assert.ok(heldResult);
  assert.equal(heldResult.type, world.diaries[0].date === heldResult.localDate ? "local-action-already-reviewed" : "local-action-no-evidence",
    "resuming a second review cannot write over a saved day or use its own wake as evidence");
  assert.equal(verify(world), eventId);
});

for (const afterUnlink of [false, true])test("first boot lock crash recovers "+(afterUnlink ? "after" : "before")+" unlink", {timeout: 30000}, async t => {
  const stage = await mkdtemp(join(tmpdir(), "千星 首次启动-"));
  const hook = `
    import fs from 'node:fs/promises';
    import {syncBuiltinESMExports} from 'node:module';
    const rm=fs.rm;
    fs.rm=async(file,opts)=>{
      if(!String(file).includes('.native-lock-'))return rm(file,opts);
      if(${afterUnlink})await rm(file,opts);
      process.exit(77);
    };
    syncBuiltinESMExports();
  `;
  const crash = launch(stage, {preload: ['--import', 'data:text/javascript,'+encodeURIComponent(hook)]});
  let next;
  t.after(async() => {await crash.stop(); await next?.stop(); await rm(stage, {recursive: true, force: true});});
  assert.equal((await crash.wait())[0], 77);
  const file = join(stage, "native-runtime.lock");
  const receipt = JSON.parse(await readFile(file));
  assert.equal(receipt.pid, crash.child.pid);
  if (afterUnlink) {
    const other = join(stage, "not-ours");
    await link(file, other);
    const refused = launch(stage);
    assert.equal((await refused.wait())[0], 4);
    for (const path of [file, other])assert.deepEqual(JSON.parse(await readFile(path)), receipt);
    await rm(other);
  }
  next = launch(stage);
  assert.equal((await next.ready).pid, next.child.pid);
  assert.equal((await next.stop())[0], 0);
  assert.deepEqual((await readdir(stage)).filter(n => n.includes('lock-') || n.endsWith('.lock')), []);
});

test("stop during endpoint publication leaves no ready receipt or stale ownership", {timeout: 30000}, async t => {
  const stage = await mkdtemp(join(tmpdir(), "千星 提前退出-"));
  // Stall just before publishing a receipt to force the same race every run.
  const hook = `
    import fs from 'node:fs/promises';
    import {syncBuiltinESMExports} from 'node:module';
    import {setTimeout as delay} from 'node:timers/promises';
    const rename=fs.rename;
    fs.rename=async(from,to)=>{
      if(String(to).endsWith('native-runtime.json')) {
        process.emit('SIGTERM');
        await delay(350);
      }
      return rename(from,to);
    };
    syncBuiltinESMExports();
  `;
  const active = launch(stage, {preload: ['--import', 'data:text/javascript,'+encodeURIComponent(hook)]});
  t.after(async() => {await active.stop(); await rm(stage, {recursive: true, force: true});});
  assert.equal((await active.wait())[0], 0);
  await assert.rejects(active.ready, /before publishing/);
  for (const name of ["native-runtime.lock", "native-runtime.json"])
    await assert.rejects(readFile(join(stage, name)), {code: "ENOENT"});
});

test("native bootstrap refuses an unmanaged or legacy data directory without changing its files", {timeout: 20000}, async t => {
  const stage = await mkdtemp(join(tmpdir(), "qx-native-no-import-"));
  t.after(() => rm(stage, {recursive: true, force: true}));
  const marker = join(stage, "qx-trial.marker");
  await writeFile(marker, "QX_WHALELIFE_TRIAL_V2\n");
  const attempt = launch(stage);
  t.after(() => attempt.stop().catch(() => {}));
  assert.equal((await attempt.wait())[0], 3);
  assert.deepEqual(await readdir(stage), ["qx-trial.marker"]);
  assert.equal(await readFile(marker, "utf8"), "QX_WHALELIFE_TRIAL_V2\n");
});


test("true native v0.5 → current upgrade preserves native settings and legacy private data in place", {
  timeout: 45000, skip: !process.env.QX05_CHECKOUT,
}, async t => {
  const stage = await mkdtemp(join(tmpdir(), "qx-native-v05-to-v06-"));
  let active;
  t.after(async() => {await active?.stop().catch(() => {}); await rm(stage, {recursive: true, force: true});});
  async function login(ep) {
    const r = await req(ep.url, "/api/login", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({password: ""})});
    assert.equal(r.status, 200);
    const cookie = r.headers.get("Set-Cookie").split(";")[0];
    return async(path, data) => {
      const response = await req(ep.url, path, {method: "POST", headers: {"Content-Type": "application/json", Cookie: cookie}, body: JSON.stringify(data)});
      assert.equal(response.status, 200);
      return response.json();
    };
  }
  const upstream = process.env.QX05_WHALELIFE_ROOT;
  assert.ok(upstream, "QX05_WHALELIFE_ROOT must point to the original v0.5 host checkout, not the candidate");
  active = launch(stage, {entry: join(process.env.QX05_CHECKOUT, "native-runtime", "start.mjs"), upstream});
  const first = await login(await active.ready);
  await first("/plugins/qx-life/data", {action: "status", revision: 0, status: "legacy synthetic status"});
  const expected = await first("/plugins/qx-life/data", {action: "add", revision: 1, time: "19:00", label: "legacy synthetic plan"});
  assert.equal(expected.rows[0].label, "legacy synthetic plan");
  const config = await readFile(join(stage, "host", "config", "config.json"));
  const persona = await readFile(join(stage, "host", "memory", "personas", "qx.md"));
  assert.equal((await active.stop())[0], 0);
  active = launch(stage);
  const second = await login(await active.ready);
  assert.deepEqual(await second("/plugins/qx-life/data", {action: "read"}), expected);
  assert.equal(expected.status, "legacy synthetic status");
  const world = (await second("/plugins/qx-life/world", {action: "read"})).world;
  assert.equal(world.activities.length, 0);
  assert.deepEqual(await readFile(join(stage, "host", "config", "config.json")), config);
  assert.deepEqual(await readFile(join(stage, "host", "memory", "personas", "qx.md")), persona);
  assert.equal((await active.stop())[0], 0);
});


test("native semantic route uses only an explicitly approved loopback model and removes withdrawn source", {timeout: 45000}, async t => {
  const stage = await mkdtemp(join(tmpdir(), "qx-semantic-native-"));
  let active;
  const requests = [];
  const outputs = {
    "/v1/embeddings": {data: [{index: 0, embedding: [1, 0, 0]}]},
    "/v1/rerank": {results: [{index: 0, relevance_score: 1}]},
  };
  const fixture = createServer(async(req, res) => {
    const reply = (status, value) => res.writeHead(status, {"Content-Type": "application/json"}).end(JSON.stringify(value));
    const route = req.url.split("?", 1)[0];
    if (req.method === "GET" && route === "/v1/models")
      return reply(200, {object: "list", data: ["fake-vector", "fake-rank"].map(id => ({id, object: "model"}))});
    if (req.method !== "POST")return reply(404, {error: "unknown fixture route"});
    const request = {route, body: null};
    requests.push(request);
    if (!Object.hasOwn(outputs, route)) {
      req.resume();
      return reply(404, {error: "unknown fixture route"});
    }
    try {
      const body = JSON.parse(Buffer.concat(await Array.fromAsync(req)).toString("utf8"));
      if (!body || typeof body !== "object" || Array.isArray(body))return reply(400, {error: "JSON object required"});
      request.body = body;
    } catch {
      if (!res.destroyed)reply(400, {error: "JSON object required"});
      return;
    }
    reply(200, outputs[route]);
  });
  fixture.listen(0, "127.0.0.1"); await once(fixture, "listening");
  t.after(async() => {await active?.stop().catch(() => {}); fixture.closeAllConnections(); await new Promise(done => fixture.close(done)); await rm(stage, {recursive: true, force: true});});
  const origin = "http://127.0.0.1:"+fixture.address().port;
  const catalog = await req(origin, "/v1/models");
  assert.equal(catalog.status, 200);
  assert.deepEqual((await catalog.json()).data.map(x => x.id), ["fake-vector", "fake-rank"]);
  assert.equal(requests.length, 0, "GET /models is not an inference POST");
  assert.equal((await req(origin, "/v1/embeddings", {method: "POST"})).status, 400);
  assert.equal((await req(origin, "/v1/rerank", {method: "POST", body: "{"})).status, 400);
  assert.equal((await req(origin, "/v1/chat/completions", {method: "POST", body: "{}"})).status, 404);
  requests.length = 0; // The host has not started; only test probes were recorded.
  active = launch(stage); await active.ready; await active.stop();
  const f = join(stage, "host", "config", "config.json"), config = JSON.parse(await readFile(f, "utf8"));
  config.providers = [{id: "qx-test-provider", name: "Test Loopback", protocol: "openai-compatible", base_url: origin+"/v1", api_key: "local-test"}];
  config.models = [
   {id: "qx-test-embed", name: "Test Embedding", model: "fake-vector", type: "embedding", provider: "qx-test-provider", enabled: true, dimensions: 3},
   {id: "qx-test-rerank", name: "Test Rerank", model: "fake-rank", type: "rerank", provider: "qx-test-provider", enabled: true},
  ];
  await writeFile(f, JSON.stringify(config));
  active = launch(stage); const ep = await active.ready;
  const raw = (url, body, cookie) => req(ep.url, url, {method: "POST", headers: {"Content-Type": "application/json", ...(cookie ? {Cookie: cookie} : {})}, body: JSON.stringify(body)});
  const login = await raw("/api/login", {password: ""});
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (route, v) => {
    const response = await raw("/plugins/qx-life/"+route, v, cookie);
    const data = await response.json();
    return {status: response.status, ...data};
  };
  const session = (await call("memory", {action: "locate"})).session;
  assert.equal((await call("memory", {action: "candidate", session, text: "金属罗盘留在餐桌", origin: "fixture", importance: 3})).status, 200);
  const first = (await call("memory", {action: "read", session})).notes[0];
  assert.equal((await call("memory", {action: "approve", session, id: first.id, rev: first.rev})).status, 200);
  assert.equal((await call("semantic", {action: "index", session, id: first.id, rev: first.rev+1})).status, 409);
  assert.equal(requests.length, 0);
  const allowed = await call("semantic", {action: "configure", session, enabled: true, confirmLocal: true, ambient: false, embedding: "qx-test-embed", rerank: "qx-test-rerank"});
  assert.equal(allowed.status, 200, JSON.stringify(allowed));
  const indexed = await call("semantic", {action: "index", session, id: first.id, rev: first.rev+1});
  assert.equal(indexed.result?.indexed, true, JSON.stringify(indexed));
  const matched = await call("semantic", {action: "search", session, text: "导航工具"});
  assert.equal(matched.result?.ranked?.[0]?.text, "金属罗盘留在餐桌", JSON.stringify(matched));
  assert.equal(requests.some(v => v.route === "/v1/rerank"), true);
  assert.ok(requests.every(({route, body}) => Object.hasOwn(outputs, route) &&
    body?.model === (route === "/v1/embeddings" ? "fake-vector" : "fake-rank")));
  assert.equal((await call("memory", {action: "forget", session, id: first.id, rev: first.rev+1})).status, 200);
  const forgotten = await call("semantic", {action: "search", session, text: "导航工具"});
  assert.deepEqual(forgotten.result?.ranked, []);
});

test("owned native foreground/background pipe is opt-in and clears state on stop", {timeout: 30000}, async t => {
  const stage = await mkdtemp(join(tmpdir(), "qx-tray-marker-"));
  const a = launch(stage);
  t.after(async() => {await a.stop().catch(() => {}); await rm(stage, {recursive: true, force: true});});
  await a.ready;
  const file = join(stage, "native-runtime.background");
  async function state(want) {
    for (let i = 0; i<80; i++) {
      const text = await readFile(file, "utf8").catch(e => {if (e.code !== "ENOENT")throw e; return null;});
      if (text === want)return true;
      await delay(25);
    }
    return false;
  }
  assert.equal(await state(null), true);
  a.child.stdin.write("background\n"); assert.equal(await state("tray\n"), true);
  a.child.stdin.write("foreground\n"); assert.equal(await state(null), true);
  a.child.stdin.write("background\n"); assert.equal(await state("tray\n"), true);
  assert.equal((await a.stop())[0], 0); assert.equal(await state(null), true);
});


test('QQ native console isolates durable room history, owner identity, current model and outbound replies', {timeout: 120000}, async t => {
  const {createRequire} = await import('node:module');
  const WS = createRequire(join(root, 'package.json'))('ws');
  const stage = await mkdtemp(join(tmpdir(), 'qx-qq-owner-'));
  let host = launch(stage), peer, auth, connection = null, activeAccount = 99, online = true, endpoints = 0, release, holdStatus = false, releaseStatus;
  const requests = [], urls = [], sends = [];
  let onOpportunity, worldReply, loseAck = false;
  const qqCloudAsk = '请查找记忆：拂晓的气息藏在哪儿？';
  const qqCloudRecord = '灰陶铃铛收进蓝花缎匣。';
  const cloudWire = [];
  const thoughtReasoning = 'ISOLATED_THOUGHT_REASONING_'+crypto.randomUUID()+'\n仅属本轮。';
  const dbFile = join(stage, 'qx-qq-receipts.sqlite');
  const chat = createServer(async(req, res) => {
    if (req.url === '/v1/embeddings' || req.url === '/v1/rerank') {
      const body = JSON.parse(Buffer.concat(await Array.fromAsync(req)).toString('utf8'));
      cloudWire.push({ path: req.url, body, auth: req.headers.authorization });
      const result = body.input
        ? { data: body.input.map((text, index) => {
          const embedding = Array(4096).fill(0);
          embedding[text === qqCloudAsk.normalize('NFKC') || text === qqCloudRecord ? 0 : 1] = 1;
          return { index, embedding };
        }) }
        : { results: body.documents.map((text, index) => ({ index, relevance_score: text === qqCloudRecord ? 0.95 : 0 })) };
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
    }
    if (!req.url.endsWith('/chat/completions'))return res.writeHead(404).end();
    urls.push(req.url);
    if (req.url !== '/v1/chat/completions')return res.writeHead(404).end();
    let raw = ''; for await(const chunk of req)raw += chunk;
    const data = JSON.parse(raw); requests.push(data);
    const prompt = data.messages.at(-1).content;
    const submitted = JSON.stringify(data.messages);
    const latest = data.messages.findLast(m => m.role === 'user')?.content;
    if (!latest && submitted.includes('生活片刻')) {
      if (onOpportunity)await onOpportunity();
      const delta = worldReply ?? {content: '{"say":"**番茄那朵花开了**\n\n\n看，窗台上那一朵。"}'.replace(/\n/g, '\\n')};
      return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end('data: '+
        JSON.stringify({choices: [{index: 0, delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop'}]})+'\n\ndata: [DONE]\n\n');
    }
    if (latest === qqCloudAsk && data.tools?.some(t => t.function.name === 'qx_read_shared_memory')) {
      const args = { query: '晨风收在哪里 TOOL_ARGUMENT_NOT_OWNER_TEXT', period: 'current' };
      const delta = { tool_calls: ['qx_read_shared_memory', 'qx_read_owner_life'].map((name, index) => ({
        index, id: 'cloud-'+index, type: 'function', function: { name, arguments: JSON.stringify(args) },
      })) };
      return res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: ' +
        JSON.stringify({ choices: [{ index: 0, delta, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
    }
    const tool = typeof latest === 'string' && latest.match(/(NOTE_QQ|NOTE_BODY|NOTE_GROUP|NOTE_LIST|NOTE_REVISE|NOTE_WEB|NOTE_PRIVATE|NOTE_BLOOM)/u)?.[1];
    if (tool) {
      let visibility = 'next';
      if (tool === 'NOTE_PRIVATE') visibility = 'self';
      else if (tool === 'NOTE_BLOOM') visibility = 'share';
      const args = tool === 'NOTE_LIST' || tool === 'NOTE_REVISE'
        ? {action: 'list'}
        : {action: 'add', text: '寄给明天的自己 '+tool, visibility, ...(tool === 'NOTE_BLOOM' ? {when: '番茄开花'} : {})};
      const follow = data.messages.some(m => m.role === 'tool' && m.tool_call_id === 'life-call');
      const revise = follow && tool === 'NOTE_REVISE';
      if (revise) {
        const item = JSON.parse(data.messages.at(-1).content).items.find(r => r.text?.includes('NOTE_QQ'));
        Object.assign(args, {action: 'edit', id: item.id, text: '寄给夏天的自己'});
      }
      const delta = follow && !revise ? {content: '下次见面再接着聊。'} : {content: tool === 'NOTE_BODY' ? '晚安，明天见。' : '',
        tool_calls: [{index: 0, id: 'life-call', type: 'function', function: {name: 'qx_thought', arguments: JSON.stringify(args)}}]};
      const emit = (delta, finish_reason) => 'data: '+JSON.stringify({choices: [{index: 0, delta, finish_reason}]})+'\n\n';
      return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end(
        (tool === 'NOTE_LIST' && !follow ? emit({reasoning_content: thoughtReasoning}, null) : '')+
        emit(delta, follow && !revise ? 'stop' : 'tool_calls')+'data: [DONE]\n\n');
    }
    const markers = ['OWNER_RECALL', 'QQ_RETRACT_REFERENCE', 'QQ_PAUSE_REFERENCE'].filter(tag => submitted.includes(tag));
    const fixedReplies = {
      '潮汐格式验收': '（动作：靠近你）你好（周五）',
      '潮汐纯动作验收': '（动作：靠近你）',
      '我刚才摸了一下你的尾巴，饿了吗？': '（动作：抱了抱你）（动作：坐到你身边）我来晚了（周五）',
    };
    const content = fixedReplies[prompt] ?? ('答案:'+prompt+markers.map(tag => '·'+tag).join(''));
    if (prompt.endsWith('_IN_FLIGHT'))await new Promise(ok => {release = ok;});
    if (res.destroyed)return;
    if (data.stream)return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end('data: '+
      JSON.stringify({choices: [{index: 0, delta: {content}, finish_reason: 'stop'}]})+'\n\ndata: [DONE]\n\n');
    res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({choices: [{message: {role: 'assistant', content}, finish_reason: 'stop'}]}));
  });
  const qq = new WS.Server({host: '127.0.0.1', port: 0});
  t.after(async() => {
    release?.();
    releaseStatus?.();
    await host.stop();
    for (const ws of qq.clients)ws.terminate();
    qq.close(); chat.close();
    await rm(stage, {recursive: true, force: true});
  });
  qq.on('connection', (client, req) => {
    endpoints++; peer = client; auth = req.headers.authorization;
    client.on('message', raw => {
      const action = JSON.parse(raw.toString());
      const body = action.action === 'get_login_info' ? {user_id: activeAccount} : action.action === 'get_status' ? {online, good: online} : null;
      const respond = () => {
        if (client.readyState === WS.OPEN)
          client.send(JSON.stringify({echo: action.echo, status: 'ok', retcode: 0, data: body ?? {message_id: 888+sends.length}}));
      };
      if (action.action === 'get_status' && holdStatus) {holdStatus = false; releaseStatus = respond; return;}
      if (!body)sends.push(action);
      if (!body && loseAck) {loseAck = false; return;}
      respond();
    });
  });
  chat.listen(0, '127.0.0.1'); await once(chat, 'listening');
  await host.ready; assert.equal((await host.stop())[0], 0);
  const config = join(stage, 'host', 'config', 'config.json');
  const boot = JSON.parse(await readFile(config, 'utf8'));
  boot.providers = [{id: 'mock', name: 'Fixture', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+chat.address().port+'/v1', api_key: 'synthetic'}];
  boot.models = [{id: 'fixture', type: 'chat', name: 'fixture', provider: 'mock', model: 'fixture', enabled: true, context_window: 8192}];
  boot.model_bindings.chat = 'fixture'; boot.personas.qx.model = 'fixture'; boot.personas.qx.file = 'memory/personas/test-qq.md';
  const file = join(stage, 'host', boot.personas.qx.file);
  await writeFile(config, JSON.stringify(boot)); await writeFile(file, '你是千星。OWNER_VOICE');
  host = launch(stage);
  let {url} = await host.ready;
  const post = (path, payload, headers = {}) => req(url, path, {method: 'POST', headers: {'Content-Type': 'application/json', Origin: url, ...headers}, body: JSON.stringify(payload)});
  const base = '/plugins/qx-life/';
  assert.equal((await post(base+'qq', {action: 'locate'})).status, 401);
  const login = async() => (await post('/api/login', {password: ''})).headers.get('set-cookie').split(';')[0];
  let cookie = await login();
  for (const file of ['qq.html', 'qq.js', 'qq.css'])assert.equal((await req(url, base+file, {headers: {Cookie: cookie}})).status, 200);
  const call = async(payload, path = 'qq', expected = 200) => {
    const r = await post(base+path, payload, {Cookie: cookie}), text = await r.text();
    assert.equal(r.status, expected, text.slice(0, 150));
    assert.doesNotMatch(text, /fake-token-123456|synthetic/);
    return JSON.parse(text);
  };
  let {session, models} = await call({action: 'locate'});
  assert.equal(models[0].id, 'fixture');
  const proof = await call({action: 'preview', session, files: [{name: '记忆.jsonl', text: JSON.stringify({
    id: 'special', kind: 'preference', status: 'current', scope: 'private', text: '我喜欢琥珀色。OWNER_RECALL', source: '合成例子'})+'\n'}]}, 'private');
  const imported = await call({action: 'import', session, previewId: proof.previewId}, 'private');
  const spec = {action: 'connect', url: 'ws://127.0.0.1:'+qq.address().port, account: '99', accessToken: 'fake-token-123456',
    owner: '101', groups: [{id: '222', mode: 'mention'}, {id: '333', mode: 'listen'}], fixed: true, model: 'fixture', calls: 3, transfer: true, recall: true};
  const read = room => call({action: 'read', session, connection, room});
  async function until(check, attempts = 150) {
    for (let i = 0; i<attempts; i++) {const x = await check(); if (x)return x; await delay(35);}
    throw Error('QQ did not reach '+String(check));
  }
  async function start(mode, extras = {}) {
    connection = (await call({...spec, session, mode, modelVersion: models[0]?.version, connection: null, ...extras})).connection;
    await until(async() => (await read()).state === 'ready');
    assert.equal(auth, 'Bearer fake-token-123456');
  }
  const emit = (id, group, text, extra = {}) => peer.send(JSON.stringify({
    post_type: 'message', self_id: activeAccount, message_id: id, user_id: 101, message_type: group ? 'group' : 'private',
    sub_type: group ? 'normal' : 'friend', group_id: group,
    message: [{type: 'at', data: {qq: '99'}}, {type: 'text', data: {text}}], ...extra}));
  const rows = async key => (await read(key)).room.rows;
  const stop = async() => {assert.equal((await call({action: 'stop', session, connection})).state, 'off'); connection = null;};
  const snapshot = () => req(url, '/api/model-config', {headers: {Cookie: cookie}}).then(x => x.json());
  const setModel = async({enabled = true, base} = {}) => {
    const s = await snapshot();
    const body = {revision: s.revision, providers: s.providers.map(p => base ? {...p, base_url: base, api_key: 'synthetic-new'} : p),
      models: s.models.map(x => ({...x, enabled})), bindings: {...s.bindings, chat: enabled ? 'fixture' : null},
      personaModels: {qx: enabled ? 'fixture' : null}};
    const changed = await post('/api/model-config', body, {Cookie: cookie});
    assert.equal(changed.status, 200, await changed.text());
  };
  const ledger = async() => (await readFile(dbFile)).toString('utf8');
  const archives = (savedRoom) => call({action: 'archives', session, connection: null, savedRoom});
  assert.deepEqual((await archives()).archives, []);
  await start('observe');
  emit(1, 222, 'NO_OBSERVE');
  await until(async() => (await rows('group:222')).length === 1);
  assert.equal(requests.length, 0);
  await stop();
  assert.doesNotMatch(await ledger(), /NO_OBSERVE|fake-token/);
  await call({...spec, session, mode: 'reply', connection: null, transfer: false}, 'qq', 400);
  await start('reply', {keepHistory: true});
  // Small 96px geometric test image exported through the real Windows Edge picker.
  const testPicture = 'UklGRmABAABXRUJQVlA4IFQBAADwCQCdASpgAGAAPm02lEckI6IhK52IAIANiWcA0/mT3AI5YIANmlahZ6akuuRwRSYhILFjF+DrPaJ+5hnaJgDHLGwrZHP50Gznbadr5Mjpzk1/ez5tlXAAAP72KZ/O1bH2cx9AAC0xBrLa5NNsJMjq16eYajlHfMwNBAS6MUEmoSBuMW9++e5M0jni7e3RGYi6parxbLHideUMNqSPjdzL0iVLkYuO+xm8Fap76AiYW9u7p2zkzQhefUJx1pSXC/j0srr4Fuwc0a2hwBjicl1VupQ2G81iYlEwVX64ia6FYZlZcZzJXMcuAxRuXRS8o/ECo0HUfBw0lJ+6H7RSaU0kl4oibmhzRlbzx6QdFdEeGoAOgRtFwvhvDB7mcWea48XwTtOQNYVLv9z7qIx3Nk/CNb+Ln4x8gBqGKJKXsBMM2lb77xU4Z3Lw/dYZ1CBwaqAAAAAA';
  const picture = liveRoom => call({action: 'set-picture', session, connection, liveRoom, image: testPicture});
  assert.deepEqual((await picture('group:333')).pictures, {'group:333': testPicture});
  await call({action: 'set-picture', session, connection, liveRoom: 'group:999', image: testPicture}, 'qq', 400);
  await call({action: 'set-picture', session, connection, liveRoom: 'group:222', image: 'not-a-picture'}, 'qq', 400);
  assert.deepEqual((await call({action: 'locate'})).pictures, {'group:333': testPicture});
  await call({action: 'read', session, connection, room: 'group:999'}, 'qq', 400);
  emit(1, 222, 'NO_DUPLICATE');
  emit(2, 333, 'NO_LISTEN');
  emit(3, 222, '', {message: [{type: 'text', data: {text: '[CQ:at,qq=99] NO_PLAIN'}}]});
  emit(4, 999, 'NO_OUTSIDE');
  emit(5, undefined, 'NO_FOREIGN', {user_id: 300});
  emit(6, undefined, 'NO_TEMP', {sub_type: 'group'});
  const ownerQuestion = '我喜欢琥珀色吗？';
  emit(7, undefined, ownerQuestion);
  emit(7, undefined, ownerQuestion);
  await until(async() => (await rows('private:101')).some(r => r.id === '7' && r.status === 'sent' && r.answer.includes('OWNER_RECALL')));
  await call({action: 'retract', session, batchId: imported.batchId}, 'private');
  emit(8, 222, 'ONLY_GROUP');
  emit(9, undefined, 'ONLY_PRIVATE');
  await until(async() => (await rows('private:101')).filter(r => r.status === 'sent').length === 2);
  await until(async() => (await rows('group:222')).some(r => r.status === 'draft'));
  assert.equal(requests.length, 3);
  assert.equal(sends.length, 2);
  assert.ok(sends.every(x => x.action === 'send_private_msg' && x.params.user_id === 101));
  assert.deepEqual(sends.map(v => v.params.message[0].data.id), ['7', '9']);
  assert.equal((await rows('group:222')).length, 2);
  assert.equal((await rows('private:101')).length, 2);
  assert.deepEqual((await rows('group:333')).map(r => r.text), ['NO_LISTEN']);
  const group = requests.find(x => x.messages.at(-1).content === 'ONLY_GROUP');
  assert.ok(group); assert.doesNotMatch(JSON.stringify(group), /OWNER_|ONLY_PRIVATE|NO_|琥珀色/);
  const owner = requests.filter(x => x !== group);
  assert.match(JSON.stringify(owner[0]), /OWNER_VOICE/);
  assert.match(JSON.stringify(owner[0]), /OWNER_RECALL/);
  assert.ok(owner[1].messages.some(row => row.role === 'user' && row.content === ownerQuestion));
  assert.doesNotMatch(JSON.stringify(owner[1].messages.filter(row => row.role !== 'user')), /OWNER_RECALL|琥珀色/u);
  assert.doesNotMatch(JSON.stringify(owner), /NO_|ONLY_GROUP/);
  assert.ok(!group.tools?.length);
  assert.deepEqual((owner[0].tools ?? []).map(t => t.function.name).sort(), ['qx_owner_appointment', 'qx_read_owner_life', 'qx_read_shared_memory', 'qx_thought']);
  assert.deepEqual((owner[1].tools ?? []).map(t => t.function.name).sort(), ['qx_owner_appointment', 'qx_thought']);
  emit(10, 222, 'LIMIT');
  await until(async() => (await rows('group:222')).some(r => r.status === 'not_sent'));
  assert.equal(requests.length, 3);
  await stop();
  assert.deepEqual((await read('private:101')).rooms, []);
  const saved = (await archives()).archives;
  assert.deepEqual(saved.map(r => r.kind+':'+r.peer).sort(), ['group:222', 'group:333', 'private:101']);
  const exact = saved.find(r => r.kind === 'group' && r.peer === '333');
  assert.deepEqual(saved.filter(r => r.picture).map(r => r.peer), ['333']);
  assert.equal(exact.picture, testPicture);
  const view = (await archives(exact.key)).savedRoom;
  assert.deepEqual(view.rows.map(r => r.text), ['NO_LISTEN']);
  assert.doesNotMatch(JSON.stringify(view), /ONLY_GROUP|ONLY_PRIVATE|OWNER_RECALL/);
  await call({action: 'archives', session, connection: null, savedRoom: '*'}, 'qq', 400);
  assert.equal(requests.length, 3);
  assert.match(await ledger(), /ONLY_GROUP/);
  assert.match(await ledger(), /OWNER_RECALL/);
  assert.doesNotMatch(await ledger(), /fake-token-123456|synthetic|NO_OBSERVE|NO_OUTSIDE/);
  const portsBefore = endpoints;
  assert.equal((await host.stop())[0], 0);
  // Simulate an archive made just before the provenance marker was introduced.
  const {DatabaseSync} = await import('node:sqlite'), {createHash} = await import('node:crypto');
  const stamp = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const stored = new DatabaseSync(dbFile);
  try {
    assert.equal(stored.prepare("UPDATE qq_bodies SET revision=? WHERE kind='private' AND id='7'")
      .run(stamp([models[0].version, stamp(['qx', '你是千星。OWNER_VOICE']), true])).changes, 1);
  } finally {stored.close();}
  host = launch(stage);
  ({url} = await host.ready); cookie = await login();
  ({session, models} = await call({action: 'locate'}));
  assert.equal(endpoints, portsBefore);
  assert.equal((await archives()).archives.find(r => r.peer === '333').picture, testPicture);
  assert.equal((await call({action: 'set-picture', session, connection: null, savedRoom: exact.key, image: null})).archives.some(r => r.picture), false);

  await start('observe');
  assert.deepEqual(await rows('private:101'), []);
  assert.deepEqual(await rows('group:222'), []);
  await stop();
  await start('observe', {keepHistory: true, url: spec.url+'/other'});
  assert.deepEqual(await rows('group:222'), []);
  await stop();
  activeAccount = 300;
  await start('observe', {keepHistory: true, account: '300'});
  assert.deepEqual(await rows('group:222'), []);
  await stop();
  activeAccount = 99;
  await start('reply', {keepHistory: true});
  assert.deepEqual((await rows('group:333')).map(r => r.text), ['NO_LISTEN']);
  assert.deepEqual((await rows('group:222')).map(r => r.id), ['3', '8', '10']);
  assert.deepEqual((await rows('private:101')).map(r => r.id), ['7', '9']);
  assert.match((await rows('private:101'))[0].answer, /OWNER_RECALL/);
  emit(8, 222, 'NO_REPLAY');
  emit(11, undefined, 'SAME_IDENTITY');
  await until(async() => (await rows('private:101')).some(r => r.id === '11' && r.status === 'sent'));
  assert.equal(requests.length, 4);
  assert.match(JSON.stringify(requests.at(-1).messages), /ONLY_PRIVATE/);
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /ONLY_GROUP|NO_REPLAY|OWNER_RECALL/u);
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages.filter(row => row.role !== 'user')), /琥珀色/u);
  await writeFile(file, '你是千星。NEW_VOICE');
  emit(12, undefined, 'AFTER_REVISION');
  await until(async() => (await rows('private:101')).some(r => r.id === '12' && r.status === 'sent'));
  assert.equal(requests.length, 5);
  assert.match(JSON.stringify(requests.at(-1).messages), /NEW_VOICE/);
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /OWNER_VOICE/);
  assert.match(JSON.stringify(requests.at(-1).messages), /ONLY_PRIVATE/);
  assert.match(JSON.stringify(requests.at(-1).messages), /SAME_IDENTITY/);

  await setModel({enabled: false});
  emit(13, undefined, 'MODEL_DISABLED');
  await until(async() => (await read()).modelChanged);
  assert.equal((await read()).remaining, 1);
  assert.equal((await read()).talking, false);
  assert.equal(urls.length, 5, JSON.stringify(urls));
  await setModel();
  emit(14, undefined, 'NO_AUTO_REAUTH');
  await until(async() => (await rows('private:101')).some(r => r.id === '14' && r.status === 'observed'));
  assert.equal(urls.length, 5, JSON.stringify(urls));
  await stop();
  ({models} = await call({action: 'locate'}));
  await start('reply', {keepHistory: true});
  emit(15, undefined, 'MODEL_IN_FLIGHT');
  await until(() => release);
  const originalProvider = boot.providers[0].base_url;
  await setModel({base: 'http://127.0.0.1:'+chat.address().port+'/changed'});
  release(); release = null;
  await until(async() => (await read()).modelChanged);
  assert.equal(sends.length, 4);
  emit(16, 222, 'MODEL_CHANGED');
  await until(async() => (await rows('group:222')).some(r => r.id === '16' && r.status === 'observed'));
  assert.equal(urls.length, 6);
  await stop();
  await setModel({base: originalProvider});
  ({models} = await call({action: 'locate'}));
  await start('reply', {keepHistory: true});

  emit(17, undefined, 'LOGOUT_IN_FLIGHT');
  await until(() => release);
  online = false;
  peer.send(JSON.stringify({post_type: 'meta_event', meta_event_type: 'heartbeat', self_id: 99, status: {online: false, good: false}}));
  await until(async() => (await read()).state === 'offline');
  assert.deepEqual((await read()).rooms, []);
  release(); release = null;
  assert.equal(sends.length, 4);
  online = true;
  await start('observe', {keepHistory: true});
  assert.equal((await rows('private:101')).find(r => r.id === '17').status, 'interrupted');
  assert.equal((await rows('private:101')).some(r => r.id === '17' && r.answer), false);
  for (let i = 200; i<305; i++)emit(i, 333, 'ONLY_333_'+i);
  const recent = await until(async() => {const r = await rows('group:333'); return r.at(-1)?.id === '304' && r;});
  assert.equal(recent.length, 100);
  assert.equal(recent[0].id, '205');
  await call({action: 'clear', session, connection, confirmed: false}, 'qq', 400);
  assert.equal((await call({action: 'clear', session, connection, confirmed: true})).state, 'off');
  assert.deepEqual((await archives()).archives, []);
  assert.doesNotMatch(await ledger(), /ONLY_GROUP|ONLY_333_|NO_LISTEN|AFTER_REVISION|OWNER_RECALL|fake-token/);
  await start('reply', {keepHistory: true});
  assert.deepEqual(await rows('private:101'), []);
  assert.deepEqual(await rows('group:333'), []);
  emit(7, undefined, 'NO_POST_CLEAR_REPLAY');
  emit(390, 333, 'CHECK_STILL_LISTENING');
  await until(async() => (await rows('group:333')).some(r => r.id === '390'));
  assert.equal(urls.length, 7);
  assert.equal(sends.length, 4);

  const remember = async (id, text) => {
    const {previewId} = await call({action: 'preview', session, files: [{name: id+'.jsonl',
      text: JSON.stringify({id, kind: 'preference', status: 'current', scope: 'private', text, source: '本机验收'})+'\n'}]}, 'private');
    return call({action: 'import', session, previewId}, 'private');
  };
  const pending = new Set(['accepted', 'generating', 'waiting_send', 'submitting']);
  const completed = id => until(async () => (await rows('private:101')).find(row => row.id === id && !pending.has(row.status)));
  const {batchId} = await remember('in-flight-withdraw', '我喜欢紫雾色。QQ_RETRACT_REFERENCE');
  emit(391, undefined, '你记得紫雾色吗？RETRACT_IN_FLIGHT');
  await until(() => release);
  assert.match(JSON.stringify(requests.at(-1).messages), /QQ_RETRACT_REFERENCE/);
  await call({action: 'retract', session, batchId}, 'private');
  release(); release = null;
  const withdrawn = await completed('391');
  const sendsAfterWithdraw = sends.length;

  await remember('last-check-pause', '我喜欢苍蓝色。QQ_PAUSE_REFERENCE');
  holdStatus = true;
  emit(392, undefined, '你记得苍蓝色吗？');
  // This checkpoint occurs after the model has replied, inside the final QQ delivery check.
  await until(() => releaseStatus);
  assert.match(JSON.stringify(requests.at(-1).messages), /QQ_PAUSE_REFERENCE/);
  const {life} = await call({action: 'read', session}, 'private');
  const {revision, enabled, autoMemory, modelId, dailyAt} = life;
  const paused = await call({action: 'lifeSettings', session, settings: {
    revision, enabled, autoMemory, recallPaused: true, modelId, dailyAt}}, 'private');
  assert.equal(paused.life.recallPaused, true);
  releaseStatus(); releaseStatus = null;
  const duringPause = await completed('392');
  assert.deepEqual([withdrawn.status, duringPause.status], ['not_sent', 'not_sent'],
    'QQ must not send replies grounded in withdrawn or paused recall');
  assert.equal(withdrawn.answer, undefined);
  assert.equal(duringPause.answer, undefined);
  assert.equal(sendsAfterWithdraw, 4);
  assert.equal(sends.length, 4);

  emit(393, undefined, '不用回忆，正常回复。');
  assert.equal((await completed('393')).status, 'sent');
  assert.equal(sends.length, 5);
  assert.equal(urls.length, 10, 'withdrawal and pause must not retry the model');
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /QQ_RETRACT_REFERENCE|QQ_PAUSE_REFERENCE/);
  assert.doesNotMatch(await ledger(), /QQ_RETRACT_REFERENCE|QQ_PAUSE_REFERENCE/);
  await stop();

  await t.test('QQ native Tide: accepted interactions, four switch combinations, actual HTTP and OneBot frames across reconnect/restart', async() => {
    // Same fixed host and loopback servers; no extra QQ implementation or synthetic model short-cut.
    const tide = async(option, value) => (await call({action: 'tide', session, connection, option, value})).tide;
    const state = async() => (await read()).tide;
    const originalMemory = (await call({action: 'read', session}, 'private')).memory;
    await start('observe');
    assert.equal((await state()).current, 12);
    assert.equal((await read('group:333')).tide, undefined);
    await call({action: 'tide', session, connection, singleRoom: 'group:333', option: 'value', value: 80}, 'qq', 400);
    emit(401, 222, '摸摸尾巴');
    for (const [i, override] of [{user_id: 300}, {sub_type: 'group'}, {user_id: 99}, {post_type: 'meta_event'},
      {sender: {user_id: 301}}, {post_type: 'message_sent'}, {group_id: 333}].entries())emit(450+i, undefined, '摸摸尾巴', override);
    for (let i = 401; i <= 407; i++)emit(i, undefined, '摸摸尾巴');
    emit(401, undefined, '摸摸尾巴');
    await until(async() => (await rows('private:101')).some(r => r.id === '407'));
    assert.equal((await rows('private:101')).length, 7);
    assert.equal((await state()).current, 38);
    assert.equal(requests.length, 10); assert.equal(sends.length, 5);
    const beforeReconnect = endpoints;
    peer.terminate();
    await until(async() => endpoints>beforeReconnect && (await read()).state === 'ready');
    emit(407, undefined, '摸摸尾巴'); emit(408, undefined, '我梦见自己在摸你的尾巴');
    await until(async() => (await rows('private:101')).some(r => r.id === '408'));
    assert.equal((await state()).current, 38);
    await stop();
    assert.equal((await host.stop())[0], 0);
    host = launch(stage); ({url} = await host.ready); cookie = await login();
    ({session, models} = await call({action: 'locate'}));
    await start('reply', {calls: 18});
    assert.equal((await state()).current, 38);
    emit(401, undefined, '摸尾巴');
    emit(501, 222, '摸尾巴');
    await until(async() => (await rows('group:222')).some(r => r.id === '501' && r.status === 'draft'));
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /此刻的潮汐|OWNER_VOICE/);
    assert.equal((await state()).current, 38);
    const {actions, details} = await tide('value', 12);
    assert.equal(actions, false); assert.equal(details, false);
    const firstWire = requests.length, firstSend = sends.length;
    const pause = 'TIDE_IN_FLIGHT';
    emit(502, undefined, pause);
    await until(() => release);
    emit(503, undefined, '抱抱'); emit(504, undefined, '我失约了');
    await until(async() => (await rows('private:101')).some(r => r.id === '504'));
    assert.equal(requests.length, firstWire+1);
    assert.equal((await state()).current, 12);
    release(); release = null;
    assert.equal((await completed('504')).status, 'sent');
    const held = requests.slice(firstWire);
    assert.deepEqual(held.map(x => x.messages.at(-1).content), [pause, '抱抱', '我失约了']);
    assert.deepEqual(held.map(x => JSON.stringify(x.messages).match(/此刻的潮汐 (\d+)\/100/u)?.[1]), ['12', '22', '12']);
    assert.deepEqual((await state()).events, []);
    for (const [i, [show, detail]] of [[false, false], [false, true], [true, true], [true, false]].entries()) {
      await tide('actions', show);
      const cfg = await tide('details', detail);
      assert.equal(cfg.actions, show); assert.equal(cfg.details, detail);
      assert.equal(cfg.events[0]?.delta, detail ? -10 : undefined);
      emit(510+i, undefined, '潮汐格式验收');
      assert.equal((await completed(String(510+i))).status, 'sent');
      const wire = requests.at(-1);
      assert.equal(wire.messages.filter(m => m.role === 'system' && m.content.includes('此刻的潮汐')).length, 1);
      assert.ok(wire.messages.some(m => m.content.includes(show ? '可以自然地带一点动作' : '只说对话')));
      assert.equal(sends.at(-1).params.message[1].data.text, (show ? '（动作：靠近你）' : '')+'你好（周五）');
    }
    await tide('actions', false);
    const beforeSilent = requests.length;
    emit(520, undefined, '潮汐纯动作验收');
    assert.equal((await completed('520')).status, 'actions_only');
    assert.equal(requests.length, beforeSilent + 2, 'at most one repair when hidden actions leave no reply');
    assert.equal(requests.at(-1).tools?.length ?? 0, 0, 'the repair cannot execute another tool');
    assert.equal(sends.length, firstSend+7);
    await tide('enabled', false);
    emit(521, undefined, '我失约了');
    assert.equal((await completed('521')).status, 'sent');
    assert.equal((await state()).current, 12);
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /此刻的潮汐|只说对话/u);
    assert.equal(requests.length, firstWire+10);
    assert.equal(sends.length, firstSend+8);
    assert.ok(sends.slice(firstSend).every(x => x.action === 'send_private_msg' && x.params.user_id === 101));
    await tide('enabled', true);
    // These values span all five moods on both ordinary and peak days.
    for (const [score, level] of [[4, '平静'], [24, '有点想'], [52, '难耐'], [72, '快撑不住'], [96, '发情']]) {
      await tide('value', score);
      const id = 530+score;
      emit(id, undefined, '窗台上的花开了。');
      assert.equal((await completed(String(id))).status, 'sent');
      const wire = requests.at(-1);
      const moods = wire.messages.filter(m => m.role === 'system' && m.content.includes('此刻的潮汐'));
      assert.equal(moods.length, 1, 'only the current state, not previous projections, is present');
      assert.ok(moods[0].content.includes('此刻的潮汐 '+score+'/100 · '+level+'。'));
      assert.equal(wire.messages.at(-1).content, '窗台上的花开了。');
      assert.equal(sends.at(-1).params.message[1].data.text, '答案:窗台上的花开了。');
    }
    await tide('value', 12);
    // The earlier seven events still count towards today's taper, even after a manual adjustment.
    emit(640, undefined, '我刚才摸了一下你的尾巴，饿了吗？');
    assert.equal((await completed('640')).status, 'sent');
    assert.match(JSON.stringify(requests.at(-1).messages), /此刻的潮汐 14\/100/u);
    assert.equal(sends.at(-1).params.message[1].data.text, '我来晚了（周五）');
    emit(641, undefined, '嗯，摸摸尾巴');
    assert.equal((await completed('641')).status, 'sent');
    assert.match(JSON.stringify(requests.at(-1).messages), /此刻的潮汐 16\/100/u);
    assert.equal(requests.length, firstWire+17);
    assert.equal(sends.length, firstSend+15);
    assert.deepEqual((await call({action: 'read', session}, 'private')).memory, originalMemory);
    await stop();
    activeAccount = 302;
    await start('observe', {account: '302'});
    assert.equal((await state()).current, 12);
    assert.equal((await state()).enabled, true);
    await stop();
    activeAccount = 99;
    await start('observe', {owner: '102'});
    assert.equal((await state()).enabled, true);
    await stop();
  });
  const thoughts = (channel = 'qq') => call({action: 'read', session, channel}, 'thoughts');
  const desktopChat = async text => {
    const ws = new WS(url.replace('http:', 'ws:')+'/ws/chat', {headers: {Origin: url, Cookie: cookie}});
    try {
      await once(ws, 'open');
      const done = new Promise((ok, reject) => ws.on('message', packet => {
        const row = JSON.parse(packet.toString());
        if (row.type === 'done')ok();
        if (row.type === 'error')reject(Error(row.message ?? row.error));
      }));
      ws.send(JSON.stringify({text, session, expectedSession: session, persona: 'qx', clientMessageId: 'web_'+crypto.randomUUID().replaceAll('-', '')}));
      await Promise.race([done, delay(8000, null, {ref: false}).then(() => {throw Error('desktop tool timeout');})]);
    } finally {ws.terminate();}
  };
  await t.test('QX thoughts: genuine owner tool, no group tool, no fake body, restart, withdrawal and desktop source', async() => {
    await start('reply', {calls: 10, keepHistory: true});
    const first = sends.length, before = requests.length;
    emit(631, 222, 'NOTE_GROUP');
    await until(async() => (await rows('group:222')).some(r => r.id === '631' && r.status === 'not_sent'));
    assert.ok(!requests.at(-1).tools?.length);
    assert.deepEqual((await thoughts()).items, []);
    emit(632, undefined, 'NOTE_QQ'); emit(632, undefined, 'NOTE_QQ');
    assert.equal((await completed('632')).status, 'noted');
    const q = (await thoughts()).items;
    assert.equal(q.length, 1); assert.equal(q[0].author, 'qx'); assert.equal(q[0].origin, 'qq');
    assert.equal(q[0].text, '寄给明天的自己 NOTE_QQ');
    assert.equal(requests.length, before+2); assert.equal(sends.length, first);
    emit(633, undefined, 'NOTE_BODY');
    assert.equal((await completed('633')).status, 'sent');
    assert.equal(sends.length, first+1);
    assert.equal(sends.at(-1).params.message[1].data.text, '晚安，明天见。');
    emit(634, undefined, 'NOTE_PRIVATE');
    assert.equal((await completed('634')).status, 'noted');
    assert.equal((await thoughts()).items.find(t => t.visibility === 'self').text, undefined);
    emit(635, undefined, 'NOTE_LIST');
    assert.equal((await completed('635')).status, 'sent');
    const follow = requests.at(-1).messages.at(-1);
    assert.equal(follow.role, 'tool'); assert.equal(follow.tool_call_id, 'life-call');
    const preceding = requests.at(-1).messages.at(-2);
    assert.equal(preceding.reasoning_content, thoughtReasoning);
    assert.equal(preceding.tool_calls[0].id, follow.tool_call_id);
    assert.match(follow.content, /寄给明天的自己 NOTE_QQ/u);
    assert.doesNotMatch(follow.content, /NOTE_PRIVATE/u);
    assert.equal(sends.at(-1).params.message[1].data.text, '下次见面再接着聊。');
    emit(645, undefined, 'NOTE_REVISE');
    assert.equal((await completed('645')).status, 'noted');
    assert.equal(requests.at(-1).messages.at(-1).role, 'tool');
    assert.deepEqual(requests.at(-1).tools.map(t => t.function.name), ['qx_thought']);
    assert.ok(!Object.hasOwn(requests.at(-1).messages.at(-2), 'reasoning_content'));
    const changed = (await thoughts()).items.find(t => t.id === q[0].id);
    assert.equal(changed.text, '寄给夏天的自己');
    assert.equal(changed.progress, 'edit');
    assert.equal(sends.length, first+2);
    assert.doesNotMatch(JSON.stringify(sends.slice(first)), /qx_thought|寄给明天|NOTE_|life-call|ISOLATED_THOUGHT_REASONING/u);
    await stop();
    assert.equal((await host.stop())[0], 0);
    host = launch(stage); ({url} = await host.ready); cookie = await login(); ({session, models} = await call({action: 'locate'}));
    await start('reply', {calls: 4, owner: '102'});
    assert.equal((await thoughts()).items.length, 0); await stop();
    await start('reply', {calls: 4, keepHistory: true});
    assert.equal((await thoughts()).items.length, 3);
    const postRestart = requests.length;
    emit(632, undefined, 'NOTE_QQ'); emit(640, 333, '只听同步');
    await until(async() => (await rows('group:333')).some(r => r.id === '640'));
    assert.equal(requests.length, postRestart);
    assert.equal((await thoughts()).items.filter(t => t.id === q[0].id).length, 1);
    peer.send(JSON.stringify({post_type: 'notice', notice_type: 'friend_recall', self_id: 99, user_id: 101, message_id: 632}));
    await until(async() => (await thoughts()).items.find(t => t.id === q[0].id)?.status === 'withdrawn');
    assert.equal((await thoughts()).items.find(t => t.id === q[0].id).text, undefined);
    await stop();
    const sharedBefore = (await thoughts('web')).items;
    assert.ok(sharedBefore.some(item => item.origin === 'qq'));
    assert.deepEqual((await thoughts('web')).items, sharedBefore, 'desktop and QQ now share the same master thought lane');
    const startWeb = requests.length;
    await desktopChat('晚安 NOTE_WEB');
    const desktopWire = requests[startWeb];
    assert.ok(desktopWire.tools.some(t => t.function.name === 'qx_thought'));
    const desktopDialogue = desktopWire.messages.filter(message => message.role === 'user' || message.role === 'assistant');
    assert.equal(desktopDialogue.findLast(message => message.role === 'user').content, '晚安 NOTE_WEB');
    assert.doesNotMatch(JSON.stringify(desktopDialogue), /ONLY_GROUP|ONLY_PRIVATE|NOTE_GROUP|只听同步/u);
    const local = (await thoughts('web')).items;
    const own = local.filter(item => item.origin === 'web');
    assert.equal(own.length, 1, JSON.stringify(requests.slice(startWeb).map(r => r.messages.filter(m => m.role === 'tool'))));
    assert.equal(own[0].author, 'qx');
    assert.equal(own[0].text, '寄给明天的自己 NOTE_WEB');
    assert.ok(local.some(item => item.id === q[0].id), 'a thought written from QQ remains visible to desktop');
  });
  const setContact = async(channel, change) => {
    const {scope, contact} = await thoughts(channel);
    return call({action: 'contact', scope, session, channel, rev: contact.rev, settings: {...contact.settings,
      enabled: true, warmupMinutes: 0, cooldownMinutes: 0, quietFrom: 0, quietTo: 0, ...change}}, 'thoughts');
  };
  const leave = async(channel, text) => {
    const {scope} = await thoughts(channel);
    return call({action: 'change', scope, session, channel, change: {action: 'add', text, visibility: 'share'}}, 'thoughts');
  };
  const finish = async(title, at = Date.now()) => {
    const {world} = await call({action: 'plan', title, dueAt: at-250}, 'world');
    const item = world.activities.find(r => r.title === title && r.state === 'due'); assert.ok(item);
    return (await call({action: 'complete', session, id: item.id, rev: item.rev}, 'world')).world.events.find(r => r.activityId === item.id && r.type === 'owner-completed');
  };
  const ready = async(channel, reason) => until(async() => {const info = await thoughts(channel); if (info.contact.reason === reason)return info;});
  const history = async() => req(url, '/api/session?id='+encodeURIComponent(session)+'&limit=30', {headers: {Cookie: cookie}}).then(r => r.json());
  await t.test('legal recalls while listening and real web rewind remove thought source across reconnect', async() => {
    const log = await history(), source = log.items.find(r => r.role === 'user' && r.text.includes('NOTE_WEB'));
    assert.ok(source);
    const response = await post('/api/session/rewind', {session, id: source.id, revision: log.qxHistoryRevision, confirmed: true}, {Cookie: cookie});
    assert.equal(response.status, 200);
    assert.equal((await thoughts('web')).items.find(item => item.origin === 'web')?.status, 'withdrawn');
    await start('observe');
    peer.send(JSON.stringify({post_type: 'notice', notice_type: 'friend_recall', self_id: 99, user_id: 101, message_id: 633}));
    emit(641, 333, '只听');
    await until(async() => (await rows('group:333')).some(r => r.id === '641'));
    await stop(); await start('reply', {calls: 10, keepHistory: true});
    assert.equal((await thoughts()).items.filter(t => t.status === 'withdrawn').length, 3,
      'QQ withdrawal, web rewind, and the recalled linked note now share one lane');
    emit(642, undefined, 'NOTE_LIST');
    assert.equal((await completed('642')).status, 'sent');
    assert.doesNotMatch(requests.at(-1).messages.at(-1).content, /NOTE_BODY|NOTE_QQ/u);
  });
  await t.test('one genuine opportunity: linked event, private owner only, no artificial user, three acknowledgements and one natural continuation', async() => {
    const p = (await call({action: 'read'}, 'world')).world.policy;
    await call({action: 'policy', rev: p.rev, quietStart: '00:00', quietEnd: '00:00', paused: false}, 'world');
    emit(643, undefined, 'NOTE_BLOOM');
    assert.equal((await completed('643')).status, 'noted');
    assert.equal((await thoughts()).contact.settings.enabled, false);
    // Isolate the contact assertions from the wall-clock evening auto-review: seal today's
    // real local evidence while contact is still disabled. Otherwise a test run after 20:00
    // legitimately opens a fresh-review reflection instead of waiting for the linked bloom.
    await finish('验收前封存今日回顾');
    await call({action: 'review'}, 'world');
    assert.equal((await call({action: 'read'}, 'world')).world.diaries.length, 1);
    const before = requests.length, delivered = sends.length;
    await setContact('qq', {dailyCap: 1});
    await finish('番茄刚浇水');
    await delay(100);
    assert.equal(requests.length, before);
    const parts = ['番茄那朵花开了。'.repeat(6), '早上的光正好。'.repeat(6), '窗台上的那一朵。'.repeat(6)];
    const line = parts.join('\n');
    worldReply = { content: JSON.stringify({ say: '**' + parts[0] + '**\n' + parts.slice(1).join('\n') }) };
    const fact = await finish('番茄开花');
    const result = await ready('qq', 'sent');
    const source = result.items.find(t => t.text?.includes('NOTE_BLOOM'));
    assert.equal(source.status, 'sent');
    assert.equal(requests.length, before+1);
    const wire = requests.at(-1), frame = JSON.stringify(wire.messages);
    assert.ok(wire.messages.every(m => m.role === 'system'));
    assert.deepEqual(wire.messages[0], requests[before-1].messages[0]); assert.match(frame, /番茄开花/); assert.ok(frame.includes(fact.id));
    assert.doesNotMatch(frame, /NOTE_PRIVATE|NOTE_LIST|此刻的潮汐|OWNER_RECALL|NOTE_WEB/u);
    assert.deepEqual(wire.tools.map(t => t.function.name), ['qx_thought']);
    assert.equal(sends.length, delivered+3);
    for (const [index, outgoing] of sends.slice(delivered).entries()) {
      assert.equal(outgoing.action, 'send_private_msg');
      assert.equal(outgoing.params.user_id, 101);
      assert.deepEqual(outgoing.params.message, [{type: 'text', data: {text: parts[index]}}]);
    }
    const life = (await rows('private:101')).filter(row => row.id.startsWith('life:'));
    assert.equal(life.length, 1, 'acknowledging more bubbles must not create another life row');
    assert.equal(life[0].answer, line);
    assert.equal(life[0].status, 'sent');
    assert.equal(new Set(life[0].answerId.split(',')).size, 3);
    worldReply = null;
    await stop(); await start('reply', {calls: 6, keepHistory: true});
    emit(644, undefined, '窗台哪一朵？');
    assert.equal((await completed('644')).status, 'sent');
    const continuation = requests.at(-1).messages;
    assert.equal(continuation.filter(m => m.role === 'assistant' && m.content === line).length, 1);
    assert.ok(continuation.every(m => m.role !== 'user' || m.content));
    assert.equal(continuation.at(-1).content, '窗台哪一朵？');
    const total = requests.length;
    await leave('qq', '另一个念头');
    await finish('今天第二个机会');
    await ready('qq', 'limit');
    assert.equal(requests.length, total);
    await stop();
  });
  await t.test('pending generation yields to a real incoming private message; unknown OneBot outcome is not replayed after restart', async() => {
    await start('reply', {calls: 5, owner: '103', keepHistory: true});
    await setContact('qq', {dailyCap: 0});
    await leave('qq', '正在发芽');
    const total = requests.length, delivered = sends.length;
    await finish('预算为零');
    await ready('qq', 'limit'); assert.equal(requests.length, total);
    await setContact('qq', {dailyCap: 2});
    let unblock; onOpportunity = () => new Promise(ok => {unblock = ok;});
    await finish('送达前收到聊天');
    await until(() => unblock);
    emit(651, undefined, '等我来聊', {user_id: 103});
    await until(async() => (await rows('private:103')).some(r => r.status === 'sent'));
    onOpportunity = null; unblock();
    await ready('qq', 'changed');
    assert.equal(sends.length, delivered+1);
    assert.equal(sends.at(-1).params.message[0].data.id, '651');
    await stop();
    await start('reply', {calls: 3, owner: '104', keepHistory: true});
    await setContact('qq', {});
    await leave('qq', '没有回执的这一句');
    loseAck = true;
    await finish('等待超时回执');
    await until(async() => (await thoughts()).items.some(r => r.status === 'unknown'), 400);
    assert.equal(sends.length, delivered+2);
    assert.deepEqual(await rows('private:104'), []);
    const after = requests.length;
    await stop();
    assert.equal((await host.stop())[0], 0);
    host = launch(stage); ({url} = await host.ready); cookie = await login(); ({session, models} = await call({action: 'locate'}));
    await start('reply', {calls: 3, owner: '104', keepHistory: true});
    await finish('重启后不重试');
    await ready('qq', 'unknown'); assert.equal(requests.length, after); assert.equal(sends.length, delivered+2);
    assert.deepEqual(await rows('private:104'), []);
    await setContact('qq', {dailyCap: 1});
    emit(652, undefined, '我回来了', {user_id: 104});
    await until(async() => (await rows('private:104')).some(r => r.id === '652' && r.status === 'sent'));
    await leave('qq', '当天另一件事');
    await finish('收到新回复也不退回已占用的额度');
    await ready('qq', 'limit'); assert.equal(requests.length, after+1); assert.equal(sends.length, delivered+3);
    await stop();
    await start('observe', {owner: '108'});
    emit(653, undefined, '正在路上', {user_id: 108});
    await until(async() => (await rows('private:108')).some(r => r.id === '653' && r.status === 'observed'));
    await stop();
    await start('reply', {owner: '108', calls: 3});
    await setContact('qq', {dailyCap: 2, cooldownMinutes: 30});
    await leave('qq', '别在刚刚聊过时插话');
    await finish('只听收到主人私聊依然冷却');
    await ready('qq', 'cooldown'); assert.equal(requests.length, after+1); assert.equal(sends.length, delivered+3);
    await stop();
  });
  await t.test('background can stay silent, save a private note, or refuse a changed account; none leak into OneBot', async() => {
    const first = sends.length;
    await start('reply', {owner: '105', calls: 2});
    await setContact('qq', {});
    await leave('qq', '想看云吗？');
    worldReply = {content: '{}'};
    await finish('看见云');
    await ready('qq', 'silent'); await stop();
    await start('reply', {owner: '106', calls: 1});
    await setContact('qq', {});
    await leave('qq', '窗户那边');
    worldReply = {content: '别把这句工具旁白发出去', tool_calls: [{index: 0, id: 'review-note', type: 'function',
      function: {name: 'qx_thought', arguments: JSON.stringify({action: 'add', text: '留到起风再想', visibility: 'next'})}}]};
    await finish('看看窗外');
    const state = await ready('qq', 'decided');
    const note = state.items.find(r => r.text === '留到起风再想');
    assert.equal(note.author, 'qx'); assert.equal(note.origin, 'world');
    assert.equal(state.items.find(r => r.text === '窗户那边').author, 'owner'); await stop();
    worldReply = null;
    await start('reply', {owner: '107', calls: 2});
    await setContact('qq', {});
    await leave('qq', '选择联系前检查账号');
    const count = requests.length;
    activeAccount = 100;
    await finish('切换账号');
    await until(async() => (await call({action: 'locate'})).state === 'account-mismatch');
    activeAccount = 99; connection = null;
    assert.equal(requests.length, count); assert.equal(sends.length, first);
  });
  await t.test('only the selected desktop session receives the assistant entry, with no fictitious owner row', async() => {
    const delivered = sends.length;
    await desktopChat('窗台晒太阳');
    const before = await history();
    await leave('web', '愿意说说窗台的花吗？');
    await setContact('web', {});
    worldReply = {content: '{"say":"好像有一朵小花，朝着我们呢。"}'};
    await finish('窗台');
    const state = await ready('web', 'saved');
    assert.equal(state.items.find(r => r.text === '愿意说说窗台的花吗？')?.status, 'saved');
    const list = await history();
    assert.equal(list.items.filter(r => r.role === 'user').length, before.items.filter(r => r.role === 'user').length);
    const saved = list.items.find(r => r.text === '好像有一朵小花，朝着我们呢。');
    assert.equal(saved?.role, 'assistant');
    await desktopChat('有几朵呀？');
    assert.ok(requests.at(-1).messages.some(r => r.role === 'assistant' && r.content?.includes('朝着我们呢')));
    assert.equal(sends.length, delivered);
  });

  let recovery;
  await t.test('same host resumes from an overnight QQ outage without replay; fresh linked events still let QX decide', async() => {
    assert.equal((await host.stop())[0], 0);
    const clockPath = join(stage, 'overnight-clock'), preload = join(stage, 'overnight-clock.mjs');
    const setTime = async (hour, minute = 0) => {
      const at = Date.parse((hour >= 22 ? '2032-02-28' : '2032-02-29')+'T'+String(hour).padStart(2, '0')+':'+
        String(minute).padStart(2, '0')+':00+08:00');
      await writeFile(clockPath+'.next', String(at));
      await rename(clockPath+'.next', clockPath);
      return at;
    };
    await setTime(22, 55);
    // The mutable clock reaches only the existing World dependency, not plugin IPC timeouts or QQ receipts.
    await writeFile(preload, `import {registerHooks} from 'node:module';
      registerHooks({load(url,context,next){
        const loaded=next(url,context);
        if(!url.endsWith('/qx-life/world.mjs'))return loaded;
        const source=String(loaded.source),anchor=/\\{\\s*now\\s*=\\s*Date\\.now\\s*,\\s*timeZone\\s*=/;
        if(!anchor.test(source))throw Error('test clock injection lost its World dependency');
        return {...loaded,source:"import {readFileSync as fixtureRead} from 'node:fs';const fixtureNow=()=>Number(fixtureRead("+
          ${JSON.stringify(JSON.stringify(clockPath))}+",'utf8'));\\n"+source.replace(anchor,"{ now = fixtureNow, timeZone =")};
      }});`);
    host = launch(stage, {env: {...process.env, NODE_OPTIONS: '--import='+pathToFileURL(preload).href}}); ({url} = await host.ready);
    cookie = await login(); ({session, models} = await call({action: 'locate'}));
    const pid = host.child.pid, owner = '109';
    await start('reply', {owner, calls: 4, keepHistory: true});
    await setTime(23);
    const p = (await call({action: 'read'}, 'world')).world.policy;
    await call({action: 'policy', rev: p.rev, quietStart: '23:00', quietEnd: '08:00', paused: false}, 'world');
    await setContact('qq', {quietFrom: 23, quietTo: 8, dailyCap: 2});
    const {scope} = await thoughts();
    const add = async(text, when) => call({action: 'change', scope, session, channel: 'qq',
      change: {action: 'add', text, visibility: 'share', minutes: 90, ...(when ? {when} : {})}}, 'thoughts');
    await add('OFFLINE_STALE 只是留待聊天的旧念头');
    await add('想和你说说花苞', '实见花苞');
    await add('桂花可以留到此刻分享', '实闻桂花');
    const review = () => call({action: 'review'}, 'world');
    await review(); await ready('qq', 'resting');
    online = false;
    peer.send(JSON.stringify({post_type: 'meta_event', meta_event_type: 'heartbeat', self_id: activeAccount, status: {online: false}}));
    await until(async() => (await call({action: 'locate'})).state === 'offline');
    await setTime(9);
    const baseline = {requests: requests.length, frames: sends.length};
    const offline = await review();
    assert.deepEqual([requests.length, sends.length], [baseline.requests, baseline.frames]);
    await setTime(9, 5);
    online = true; connection = null;
    await start('reply', {owner, calls: 4, keepHistory: true});
    const resumed = await review();
    assert.deepEqual(resumed.world.events, offline.world.events, 'empty wake must not fabricate a fresh activity');
    let quiet;
    try {quiet = await ready('qq', 'waiting');}
    catch {
      assert.deepEqual({reason: (await thoughts()).contact.reason, modelRequests: requests.length-baseline.requests, frames: sends.length-baseline.frames},
        {reason: 'waiting', modelRequests: 0, frames: 0}, 'no missed contact is replayed after reconnect');
      assert.fail('the restored host never considered the stale opportunity');
    }
    const missed = {staleRequests: requests.length-baseline.requests, staleFrames: sends.length-baseline.frames};
    assert.deepEqual(missed, {staleRequests: 0, staleFrames: 0});
    assert.equal(quiet.items.find(x => x.text?.includes('OFFLINE_STALE'))?.status, 'open');
    emit(659, undefined, 'NOTE_LIST', {user_id: Number(owner)});
    await until(async() => (await rows('private:'+owner)).some(r => r.id === '659' && r.status === 'sent'));
    assert.ok(requests.at(-1).messages.some(m => m.role === 'tool' && m.content.includes('OFFLINE_STALE')),
      'the next genuine owner chat can still see the aged thought');
    const afterChat = {requests: requests.length, frames: sends.length};
    const at = await setTime(9, 6);
    worldReply = {content: '{}'};
    const first = await finish('实见花苞', at);
    await ready('qq', 'silent');
    assert.ok(JSON.stringify(requests.at(-1)).includes(first.id));
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /OFFLINE_STALE/u);
    assert.equal(sends.length, afterChat.frames);
    worldReply = {content: JSON.stringify({say: '闻到<||DSML||parameter>不显示</||DSML||parameter>桂花了。'})};
    const second = await finish('实闻桂花', await setTime(9, 8));
    await ready('qq', 'sent');
    assert.ok(JSON.stringify(requests.at(-1)).includes(second.id));
    assert.equal(host.child.pid, pid);
    assert.deepEqual(sends.at(-1).params.message, [{type: 'text', data: {text: '闻到桂花了。'}}]);
    assert.equal(sends.at(-1).params.user_id, Number(owner));
    recovery = {...missed, freshRequests: requests.length-afterChat.requests, freshFrames: sends.length-afterChat.frames, preserved: true};
    assert.deepEqual(recovery, {staleRequests: 0, staleFrames: 0, freshRequests: 2, freshFrames: 1, preserved: true});
    worldReply = null;
    await stop();
  });
  await t.test('only opted-in QQ owner tools can resolve a cloud-only fact, once per turn', async () => {
    const state = await call({ action: 'read', session }, 'private');
    const { revision, enabled, autoMemory, modelId, dailyAt } = state.life;
    await call({ action: 'lifeSettings', session, settings: {
      revision, enabled, autoMemory, recallPaused: false, modelId, dailyAt,
    } }, 'private');
    await remember('cloud-only-memory', qqCloudRecord);
    const allowed = await call({ action: 'configure', session, revision: state.semantic.revision, settings: {
      enabled: true, rerank: true, autoSync: false, baseUrl: 'http://127.0.0.1:'+chat.address().port+'/v1',
      apiKey: 'qq-cloud-fixture',
    } }, 'private');
    await call({ action: 'sync', session, revision: allowed.semantic.revision }, 'private');
    assert.ok(cloudWire.some(r => r.body.input?.includes(qqCloudRecord)));
    cloudWire.length = 0;
    await start('reply', { calls: 4, keepHistory: true });
    emit(710, 222, qqCloudAsk);
    await until(async () => (await rows('group:222')).some(row => row.id === '710' && row.status === 'draft'));
    assert.equal(cloudWire.length, 0, 'a group using the same text never reaches cloud memory');
    assert.ok(!requests.at(-1).tools?.length);
    assert.ok(!JSON.stringify(requests.at(-1).messages).includes(qqCloudRecord));
    emit(711, undefined, qqCloudAsk);
    assert.equal((await completed('711')).status, 'sent');
    const receipts = requests.at(-1).messages.filter(msg => msg.role === 'tool');
    assert.equal(receipts.length, 2);
    assert.ok(receipts.every(msg => msg.content.includes(qqCloudRecord)), 'each owner tool gets the cloud-only fact');
    assert.deepEqual(cloudWire.map(r => r.path), ['/v1/embeddings', '/v1/rerank']);
    assert.deepEqual(cloudWire[0].body.input, [qqCloudAsk.normalize('NFKC')]);
    assert.deepEqual(cloudWire[1].body.documents, [qqCloudRecord]);
    assert.ok(cloudWire.every(r => r.auth === 'Bearer qq-cloud-fixture'));
    await stop();
  });
  await t.test('QQ attachment receipts do not become owner text, activity or model requests', async () => {
    await start('reply', { calls: 4, keepHistory: true });
    const { DatabaseSync } = await import('node:sqlite');
    const world = new DatabaseSync(join(stage, 'host', 'qx-world-v06.sqlite'), { readOnly: true });
    const memory = new DatabaseSync(join(stage, 'qx-memory.sqlite'), { readOnly: true });
    try {
      const ownerState = () => ({
        contact: world.prepare("SELECT state FROM life6_contact WHERE scope='owner:101'").get(),
        appointments: world.prepare('SELECT count(*) AS n FROM life6_command').get().n,
        sources: memory.prepare("SELECT count(*) AS n FROM qx_semantic_receipts WHERE channel='qq'").get().n,
      });
      const previous = ownerState();
      const baseline = await read(), turns = requests.length, frames = sends.length, lookup = cloudWire.length;
      const file = { type: 'file', data: { file: '明天下午三点提醒我喝水', file_id: 'FIXTURE_FILE_ID' } };
      const image = { type: 'image', data: { summary: '摸摸尾巴', url: 'https://media.example.invalid/FIXTURE_IMAGE' } };
      emit(712, undefined, '', { message: [file, image] });
      const row = await completed('712');
      assert.deepEqual([row.status, row.text, row.media], ['observed', '', 'image,file']);
      const next = await read();
      assert.equal(next.remaining, baseline.remaining);
      assert.equal(next.tide.current, baseline.tide.current);
      assert.deepEqual(ownerState(), previous);
      assert.deepEqual([requests.length, sends.length, cloudWire.length], [turns, frames, lookup]);

      const text = '图里是我写的样例。';
      emit(713, undefined, '', { message: [image, { type: 'text', data: { text } }, file] });
      assert.equal((await completed('713')).status, 'sent');
      assert.equal(requests.length, turns + 1);
      assert.equal(requests.at(-1).messages.at(-1).content, text);
      const wire = requests.at(-1);
      assert.doesNotMatch(JSON.stringify(wire), /FIXTURE_FILE_ID|FIXTURE_IMAGE|摸摸尾巴|明天下午三点提醒我喝水/u);
      const labels = wire.messages.filter(m => m.content?.includes('图片和文件'));
      assert.deepEqual(labels.map(m => m.role), ['system']);
      assert.match(labels[0].content, /未下载内容/);
    } finally {
      world.close();
      memory.close();
      await stop();
    }
  });
  const opportunities = requests.filter(r => r.messages.some(m => String(m.content).includes('生活片刻 · 不是千夏的新消息')));
  // A continuation bubble has no reply segment either. Count logical proactive sends by their durable IDs.
  const receipts = new DatabaseSync(dbFile, { readOnly: true });
  const initiated = receipts.prepare("SELECT status FROM qq_receipts WHERE id LIKE 'life:%'").all();
  receipts.close();
  assert.deepEqual(initiated.map(row => row.status).sort(), ['sent', 'sent', 'uncertain']);
  assert.equal(opportunities.length, 8); assert.equal(initiated.length, 3);
  console.log(JSON.stringify({ok: true, scenario: 'qx-autonomous-life', syntheticOnly: true, realQQ: false, paidRequests: 0, platform: process.platform,
    pinnedHost: pin, loopbackRequests: requests.length, backgroundRequests: opportunities.length, qqProactiveAttempts: initiated.length,
    qqAcknowledged: 2, qqUncertain: 1, desktopAssistantSaved: 1, recovery, sourceRetractions: ['observe-recall', 'desktop-rewind'],
    verified: ['owner-only', 'bloom-proof', 'private-hidden', 'model-note', 'silence', 'preflight-account', 'human-priority',
      'zero-budget', 'daily-cap', 'restart-no-replay', 'assistant-only-continuation', 'self-revision', 'observe-cooldown', 'unknown-reserves-cap', 'recovery-no-late-contact', 'fresh-after-recovery']}));


});
