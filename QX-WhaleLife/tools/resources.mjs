import {spawn} from "node:child_process";
import {once} from "node:events";
import {lstat, mkdtemp, readdir, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {isAbsolute, join} from "node:path";
import {performance} from "node:perf_hooks";
import {fileURLToPath} from "node:url";
import {createInterface} from "node:readline";
import {setTimeout as delay} from "node:timers/promises";

const upstream = process.argv[2] ?? process.env.WHALELIFE_ROOT;
if (!upstream || !isAbsolute(upstream)) {console.error("Set WHALELIFE_ROOT to the pinned test dependency"); process.exit(2);}
const stage = await mkdtemp(join(tmpdir(), "qx-v05-resource-"));
const start = fileURLToPath(new URL("../native-runtime/start.mjs", import.meta.url));
const begin = performance.now();
const sample = spawn(process.execPath, [start, "--upstream", upstream, "--data", stage],
  {stdio: ["pipe", "pipe", "ignore"], windowsHide: true});
const exit = once(sample, "exit");
const lines = createInterface({input: sample.stdout});
let cleaned = false, result;
const startTime = Promise.race([new Promise((ok, reject) => {
  lines.on("line", v => {if (v.startsWith("QX-NATIVE-READY "))try {ok(JSON.parse(v.slice("QX-NATIVE-READY ".length)));} catch (error) {reject(error);}});
}), exit.then(() => {throw Error("native-exited-before-ready");}), delay(25000, undefined, {ref: false}).then(() => {throw Error("native-ready-timeout");})]);
async function disk(path) {
  const entries = await readdir(path);
  let bytes = 0;
  for (const entry of entries) {
    const child = join(path, entry);
    const stat = await lstat(child);
    if (stat.isSymbolicLink())continue;
    if (stat.isDirectory())bytes += await disk(child); else if (stat.isFile())bytes += stat.size;
  }
  return bytes;
}
try {
  const endpoint = await startTime;
  if (endpoint.pid !== sample.pid || !/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint.url))throw Error("unverified-child-endpoint");
  const readyMs = Math.round(performance.now()-begin);
  const response = await fetch(endpoint.url+"/__qx_native_ready", {signal: AbortSignal.timeout(5000)});
  const observed = await response.json();
  if (!response.ok || observed.pid !== sample.pid || observed.instance !== endpoint.instance)throw Error("native-identity-mismatch");
  let rssKiB = null, threads = null;
  if (process.platform === "linux") {
    const proc = await readFile("/proc/"+sample.pid+"/status", "utf8");
    rssKiB = Number(proc.match(/^VmRSS:\s+(\d+)/m)?.[1]) || null;
    threads = Number(proc.match(/^Threads:\s+(\d+)/m)?.[1]) || null;
  }
  const dataBytes = await disk(stage);
  sample.stdin.end("stop\n");
  const [code] = await Promise.race([exit, delay(10000, undefined, {ref: false}).then(() => {throw Error("native-stop-timeout");})]);
  if (code !== 0)throw Error("native-stop-failed");
  const liveArtifacts = (await readdir(stage)).filter(name => /^native-runtime\.(json|lock)$/.test(name));
  if (liveArtifacts.length)throw Error("native-runtime-lock-remains");
  result = {ok: true, platform: process.platform, node: process.versions.node, readyMs, rssKiB, threads, dataBytes, ownedRuntimeProcesses: 1, ownedExitCode: code};
} catch (e) {result = {ok: false, reason: /^[a-z-]+$/.test(e?.message ?? "") ? e.message : "resource-probe-failed"};}
finally {
  lines.close();
  if (sample.exitCode === null && sample.signalCode === null) {
    sample.stdin.end();
    sample.kill();
    await Promise.race([exit, delay(3000)]).catch(() => {});
  }
  if (sample.exitCode !== null || sample.signalCode !== null) {
    await rm(stage, {recursive: true, force: true});
    cleaned = true;
  }
}
console.log(JSON.stringify({...result, isolatedTempCleared: cleaned}));
if (!result.ok || !cleaned)process.exitCode = 1;
