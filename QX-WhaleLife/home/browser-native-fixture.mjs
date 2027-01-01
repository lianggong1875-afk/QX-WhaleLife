// Optional actual pinned-native host harness. Cloud temp only; no model calls or accounts.
import {spawn} from "node:child_process";
import {mkdtemp, mkdir, rm, realpath} from "node:fs/promises";
import {isAbsolute, join} from "node:path";
import {tmpdir} from "node:os";
import {createInterface} from "node:readline";
const [project, upstream] = process.argv.slice(2);
if (!isAbsolute(project ?? "") || !isAbsolute(upstream ?? ""))throw Error("absolute pinned test checkouts required");
const temp = await mkdtemp(join(await realpath(tmpdir()), "qx-native-home-browser-"));
const home = join(temp, "home"); await mkdir(home);
const allowed = ["PATH", "Path", "WINDIR", "SystemRoot", "SYSTEMROOT", "LANG", "TZ"];
const env = {...Object.fromEntries(allowed.filter(k => process.env[k]).map(k => [k, process.env[k]])),
  HOME: home, USERPROFILE: home, TMP: temp, TEMP: temp, TMPDIR: temp};
let stopped = false;
const child = spawn(process.execPath, [join(project, "native-runtime", "start.mjs"), "--upstream", upstream, "--data", join(temp, "data")], {env, stdio: ["pipe", "pipe", "ignore"]});
const relay = createInterface({input: child.stdout});
const ready = setTimeout(() => {child.kill();}, 16_000);
relay.on("line", line => {
  if (!line.startsWith("QX-NATIVE-READY "))return;
  const {url, pid} = JSON.parse(line.slice(16));
  if (pid !== child.pid || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(url)) {child.kill(); return;}
  clearTimeout(ready); console.log(url);
});
process.stdin.on("end", () => {
  stopped = true;
  child.stdin.end("stop\n");
  setTimeout(() => {if (child.exitCode === null && child.signalCode === null)child.kill();}, 3000).unref();
});
process.stdin.resume();
child.stdin.on("error", () => {});
child.on("close", async code => {
  clearTimeout(ready);
  relay.close();
  process.stdin.pause();
  await rm(temp, {recursive: true, force: true});
  if (!stopped || code !== 0)process.exitCode = 1;
});
