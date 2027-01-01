// Load only the installed SDK kernel. No desktop profile, account, shell or LLM network.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
import {dirname, join, isAbsolute} from "node:path";
import {tmpdir} from "node:os";
import {mkdir, mkdtemp, readFile, realpath, rename, writeFile, unlink, rmdir} from "node:fs/promises";
import {randomBytes} from "node:crypto";
import {setTimeout as wait} from "node:timers/promises";
import {openTaskExchange} from "./tasks/task-exchange.mjs";
import {startRunnerHttp} from "./tasks/runner-http.mjs";
import * as bridge from "./dsh-adapter/index.mjs";

const root = process.argv[2];
assert(root && isAbsolute(root));
const deps = createRequire(join(root, "package.json"));
const load = id => import(pathToFileURL(deps.resolve("@deepseek-ai/"+id)).href);
const version = deps("@deepseek-ai/dsh-agent-loop/package.json").version;
assert(["0.3.0-rc.1", "0.3.0-rc.2"].includes(version));
const {Context} = await load("cordis"), {LlmAdapter} = await load("dsh-llm");
const ctx = new Context();
const stage = await mkdtemp(join(await realpath(tmpdir()), "qx-dsh-synthetic-"));
const workspace = join(stage, "workspace"), moved = join(stage, "renamed");
await mkdir(workspace);
const path = join(workspace, "sample.txt");
const nonce = randomBytes(12).toString("hex");
await writeFile(path, nonce, {flag: "wx"});
const scope = {kind: "private", id: "test"}, token = randomBytes(32).toString("hex");
const queue = openTaskExchange(":memory:", {scope, runnerToken: token});
const link = await startRunnerHttp(queue);
let handle, calls = 0, reads = 0;
try {
  async function mount(name, settings = {}) {
    const plugin = await load("dsh-"+name);
    await ctx.plugin(plugin.default ?? plugin, settings);
  }
  for (const name of ["session-data-persisted", "session-projection", "session-store", "llm", "agent", "commands", "tools", "tool-registry-native", "agent-loop"])
    await mount(name);
  await mount("system-prompt", {includeHarnessIdentity: false, includeRuntimeContext: false, personaPrefix: "Read the synthetic file."});
  await mount("fs-local", {cwd: workspace});
  await mount("working-directory", {defaultDirectory: workspace});
  await mount("user-approval");
  ctx.provide("shell", {sandboxMode: "read-only"}); // Only policy metadata; no executor.
  await mount("permission-presets", {presets: {fixture: {sandbox: "read-only", approval: "ask"}}});
  ctx.tools.register({
    name: "read_example", description: "Read the one synthetic file", parameters: {type: "object", properties: {}, additionalProperties: false},
    output: {schema: {type: "string"}, render: (_, text) => [{type: "text", text}]},
    async execute(_, {signal}) {reads++; return readFile(path, {encoding: "utf8", signal});}
  });
  class Fixture extends LlmAdapter{
    async *stream(request) {
      calls++;
      assert(calls <= 2);
      const wire = JSON.stringify(request.messages);
      assert(wire.includes("QX_SDK_TASK"));
      if (calls === 1) {
        assert(!wire.includes(nonce));
        const id = "example-id", name = "read_example";
        yield {type: "block-start", index: 0, blockType: "tool-call"};
        yield {type: "tool-call-delta", index: 0, id, name, argumentsDelta: "{}"};
        yield {type: "block-end", index: 0, block: {type: "tool-call", id, name, arguments: "{}"}};
        yield {type: "finish", reason: {kind: "tool-calls"}};
      } else {
        assert(wire.includes(nonce));
        const text = "result:"+nonce;
        yield {type: "block-start", index: 0, blockType: "text"};
        yield {type: "text-delta", index: 0, text};
        yield {type: "block-end", index: 0, block: {type: "text", text}};
        yield {type: "finish", reason: {kind: "stop"}};
      }
    }
  }
  ctx.llm.registerAdapter(["fixture"], new Fixture());
  const sessionId = "session-fixture";
  handle = await ctx.agents.create({sessionId, meta: {cwd: workspace}, agentOptions: {provider: "fixture", model: "fixed"}});
  const {agent} = handle;
  process.env.QX_DSH_HANDOFF_SESSION = sessionId;
  process.env.QX_DSH_HANDOFF_TOKEN = token;
  process.env.QX_DSH_HANDOFF_URL = link.url;
  const plugin = await ctx.plugin(bridge, {enabled: true});
  const issue = async line => (await ctx.commands.execute(agent, "/qx-handoff "+line, [], AbortSignal.timeout(10000))).result;
  const pending = issue("receive");
  for (let i = 0; i<90 && !link.receiver(); i++)await wait(15);
  const peer = link.receiver();
  assert.equal(peer?.directory, workspace);
  assert.equal(peer.sandbox, "read-only"); assert.equal(peer.approval, "ask");
  assert.equal(calls, 0);
  link.dispatch(scope, {id: "t", title: "Synthetic task", summary: "QX_SDK_TASK"}, peer.key);
  const ack = await pending;
  assert.equal(ack.kind, "success");
  await agent.whenIdle();
  const events = agent.session.snapshotEvents();
  assert.equal(calls, 2); assert.equal(reads, 1);
  const answer = events.find(event => JSON.stringify(event).includes("result:"+nonce));
  assert(answer);
  assert.equal(queue.status(scope, "t").status, "claimed");
  const claim = /complete (\S+) t /u.exec(ack.text)[1];
  const shortResult = JSON.stringify(answer).match(/result:[a-f0-9]{24}/u)[0];
  assert.equal((await issue("complete "+claim+" t succeeded "+shortResult)).kind, "success");
  assert.equal(queue.receipt(scope, "t").resultSummary, "result:"+nonce);
  assert(!JSON.stringify(events).includes(token));
  const twice = issue("receive");
  for (let i = 0; i<90 && !link.receiver(); i++)await wait(15);
  const reviewed = link.receiver();
  assert.equal(reviewed?.directory, workspace);
  assert.equal(dirname(await realpath(workspace)), stage);
  await rename(workspace, moved);
  try {
    await mkdir(workspace);
    try {
      link.dispatch(scope, {id: "replace", title: "Stale workspace", summary: "QX_SDK_TASK"}, reviewed.key);
      const refused = await twice;
      assert.equal(refused.kind, "error");
      assert.match(refused.text, /工程状态已变化/u);
      assert.equal(queue.status(scope, "replace").status, "claimed");
      assert.equal(agent.status, "idle");
      assert.equal(calls, 2); assert.equal(reads, 1);
    } finally {await rmdir(workspace);}
  } finally {await rename(moved, workspace);}
  await plugin.dispose();
  console.log("PASS DSH "+version+" real AgentLoop + read-only sample + owner receipt; renamed/replaced workspace is not executed.");
} finally {
  await link.close(); queue.close();
  await handle?.dispose();
  await unlink(path); await rmdir(workspace); await rmdir(stage);
}
