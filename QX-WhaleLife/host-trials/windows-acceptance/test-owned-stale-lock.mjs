import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes } from "node:crypto";
const values = Object.create(null);
for (let i = 2; i<process.argv.length; i += 2) {
  const key = process.argv[i], value = process.argv[i+1];
  if (!["--project", "--upstream", "--fixture-parent"].includes(key) || values[key] || !value || !path.isAbsolute(value))
    throw Error("Use explicit absolute paths and only documented arguments.");
  values[key] = path.resolve(value);
}
for (const key of ["--project", "--upstream", "--fixture-parent"]) if (!values[key])throw Error("Missing fixture argument.");
const parent = values["--fixture-parent"];
if (!/^test-[0-9a-f]{32}$/u.test(path.basename(parent))) throw Error("Fixture parent must be the fresh managed test directory.");
const noCase = x => process.platform === "win32" ? x.toLowerCase() : x;
for (const p of [values["--project"], values["--upstream"], parent]) {
  const linked = (await lstat(p)).isSymbolicLink() || noCase(await realpath(p)) !== noCase(p);
  if (linked)throw Error("Do not use linked test paths.");
}
if ((await readFile(path.join(parent, ".qx-managed"), "utf8")).trim() !== "qx-desktop-temp-v1")throw Error("Missing fixture ownership marker.");
const runner = path.join(values["--project"], "native-runtime", "start.mjs");
const data = await mkdtemp(path.join(parent, "empty-host-"));
const lock = path.join(data, "native-runtime.lock");
const receipt = path.join(data, "native-runtime.json");
const has = p => lstat(p).then(() => true, e => {if (e.code === "ENOENT")return false; throw e;});
const handles = [];
const timeout = (promise, ms, message) => {
  let t;
  return Promise.race([promise, new Promise((_, reject) => {t = setTimeout(() => reject(new Error(message)), ms); t.unref();})])
    .finally(() => clearTimeout(t));
};
function start() {
  const processHandle = spawn(process.execPath, [runner, "--upstream", values["--upstream"], "--data", data],
    {stdio: ["pipe", "pipe", "pipe"], env: {...process.env, QX_NATIVE_AUDIT: "0"}, windowsHide: true});
  const done = once(processHandle, "exit").then(([code]) => code);
  const line = createInterface({input: processHandle.stdout});
  processHandle.stderr.resume();
  processHandle.stdin.on("error", () => {});
  const ready = new Promise((resolve, reject) => {
    line.on("line", message => {
      if (!message.startsWith("QX-NATIVE-READY "))return;
      try {const ep = JSON.parse(message.slice("QX-NATIVE-READY ".length)); resolve(ep);}
      catch {reject(Error("Fixture reported invalid endpoint."));}
    });
    done.then(() => reject(Error("Fixture exited before readiness.")), reject);
  });
  void ready.catch(() => {});
  async function stop() {
    if (processHandle.exitCode === null && processHandle.signalCode === null)processHandle.stdin.end("stop\n");
    return timeout(done, 18000, "Owned fixture did not stop safely.");
  }
  const known = {processHandle, ready, done, stop}; handles.push(known); return known;
}
async function acquire(a) {
  const ep = await timeout(a.ready, 25000, "Fixture readiness timed out.");
  assert.equal(ep.pid, a.processHandle.pid);
  assert.match(ep.url, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u);
  const r = await fetch(ep.url+"/__qx_native_ready", {signal: AbortSignal.timeout(5000), redirect: "error"});
  assert.ok(r.ok);
  const observed = await r.json();
  assert.equal(observed.pid, ep.pid); assert.equal(observed.instance, ep.instance);
  return ep;
}
let active, stage = "first-ready";
try {
  active = start();
  const first = await acquire(active);
  stage = "first-stop";
  assert.equal(await active.stop(), 0);
  assert.equal(await has(lock), false); assert.equal(await has(receipt), false);
  // Fresh child exited normally. This gives a known dead PID without killing any process.
  stage = "dead-pid-fixture";
  const stalePid = Number(execFileSync(process.execPath, ["-e", "console.log(process.pid)"], {encoding: "utf8", windowsHide: true}).trim());
  assert.ok(Number.isSafeInteger(stalePid) && stalePid>1 && stalePid !== process.pid);
  assert.throws(() => process.kill(stalePid, 0), {code: "ESRCH"});
  const stale = {pid: stalePid, instance: randomBytes(16).toString("hex")};
  await writeFile(lock, JSON.stringify(stale), {flag: "wx", mode: 0o600});
  stage = "dead-lock-recovery";
  active = start();
  const second = await acquire(active);
  assert.notEqual(second.instance, first.instance); assert.notEqual(second.instance, stale.instance);
  stage = "concurrent-refusal";
  const other = start();
  assert.equal(await timeout(other.done, 10000, "Concurrent fixture did not exit."), 4);
  assert.equal((JSON.parse(await readFile(lock, "utf8"))).instance, second.instance);
  stage = "final-stop";
  assert.equal(await active.stop(), 0);
  assert.equal(await has(lock), false); assert.equal(await has(receipt), false);
  await rm(data, {recursive: true});
  console.log(JSON.stringify({ok: true, platform: process.platform, deadPidRecovery: true, sameData: true, liveOwnerRefused: true, locksReleased: true, forcedTermination: false}));
} catch {
  for (const h of handles.reverse()) {try {await h.stop();} catch {}}
  // Preserve the owned disposable directory on ambiguous failures for operator diagnosis.
  console.log(JSON.stringify({ok: false, platform: process.platform, blocker: "owned-lock-trial-incomplete", stage, forcedTermination: false}));
  process.exitCode = 1;
}
