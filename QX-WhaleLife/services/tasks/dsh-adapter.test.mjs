import assert from "node:assert/strict";
import {test} from "node:test";
import {randomBytes} from "node:crypto";
import {mkdtemp, mkdir, realpath, rename, rm} from "node:fs/promises";
import {dirname, join} from "node:path";
import {tmpdir} from "node:os";
import {apply} from "../dsh-adapter/index.mjs";
import {openTaskExchange} from "./task-exchange.mjs";
import {startRunnerHttp} from "./runner-http.mjs";

test("manual DSH command is opt-in, isolated and does not expose task contents in the command record", async t => {
  const token = randomBytes(32).toString("hex"), scope = {kind: "private", id: "local"};
  const service = openTaskExchange(":memory:", {scope, runnerToken: token});
  const bridge = await startRunnerHttp(service);
  t.after(async() => {await bridge.close(); service.close();});
  let definition, dispose;
  const ctx = {
    commands: {register(command) {definition = command; return () => {definition = null;};}},
    effect(mount) {dispose = mount();}
  };
  process.env.QX_DSH_HANDOFF_TOKEN = token;
  apply(ctx); assert.equal(definition, undefined); assert.equal(process.env.QX_DSH_HANDOFF_TOKEN, undefined);
  const activate = endpoint => {
    process.env.QX_DSH_HANDOFF_SESSION = "eng";
    process.env.QX_DSH_HANDOFF_URL = endpoint;
    process.env.QX_DSH_HANDOFF_TOKEN = token;
    apply(ctx, {enabled: true});
  };
  assert.throws(() => activate("https://example.invalid"), /BINDING/);
  activate(bridge.url);
  assert.equal(process.env.QX_DSH_HANDOFF_TOKEN, undefined);
  assert.equal(definition.recordInput, false);
  const {handler} = definition;
  const invoke = (rawInput, id = "eng", signal = AbortSignal.timeout(5000)) => handler({agent: {session: {id}}, rawInput, signal, attachments: []});
  service.submit(scope, {id: "demo", title: "SENSITIVE_TITLE", summary: "SENSITIVE_BRIEF"});
  for (const args of [["claim a", "other"], ["claim a", "eng", AbortSignal.abort()], ["auto-run anything"], ["claim bad\ninput"]]) {
    assert.equal((await invoke(...args)).kind, "error");
    assert.equal(service.status(scope, "demo").status, "queued");
  }
  const first = await invoke("claim a"); assert.equal(first.kind, "success");
  assert.doesNotMatch(first.text, /SENSITIVE/u); assert(!first.text.includes(token));
  assert.match((await invoke("claim a")).text, /认领过/u);
  assert.equal((await invoke("complete another demo succeeded a")).kind, "error");
  assert.equal((await invoke("complete a demo succeeded "+token)).kind, "error");
  for (const field of ["SESSDATA=x", "bili_jct: x", "skey=x", '"api_token_raw":"x"']) {
    assert.equal((await invoke("complete a demo succeeded "+field)).kind, "error");
    assert.throws(() => service.submit(scope, {id: "sensitive", title: "Sensitive", summary: field}), /sensitive/);
  }
  assert.equal(service.status(scope, "demo").status, "claimed");
  const receipt = await invoke("complete a demo succeeded 人工结果");
  assert.equal(receipt.kind, "success"); assert(!receipt.text.includes("人工结果"));
  assert.equal(service.receipt(scope, "demo").resultSummary, "人工结果");
  assert.equal((await invoke("complete a demo failed 改写")).kind, "error");
  dispose(); assert.equal(definition, null); assert.equal((await invoke("claim b")).kind, "error");
});

test("owner dispatch is exact, single-use, session-bound and does not drain the manual queue", async t => {
  const scope = {kind: "private", id: "owner"}, token = randomBytes(32).toString("hex");
  const ledger = openTaskExchange(":memory:", {scope, runnerToken: token});
  const link = await startRunnerHttp(ledger);
  const draft = {id: "direct", title: "工单", summary: "核对合成数据"};
  const manual = {...draft, id: "manual"};
  ledger.submit(scope, manual);
  const messages = [];
  const temp = await realpath(tmpdir()), stage = await mkdtemp(join(temp, "qx-dsh-directory-"));
  const original = join(stage, "work"), renamed = join(stage, "renamed");
  await mkdir(original);
  let directory = original, remote = false, handler, dispose;
  const agent = {status: "idle", session: {id: "desktop"}, followup: m => messages.push(m)};
  process.env.QX_DSH_HANDOFF_SESSION = "desktop";
  process.env.QX_DSH_HANDOFF_URL = link.url;
  process.env.QX_DSH_HANDOFF_TOKEN = token;
  apply({
    commands: {register(def) {handler = def.handler; return () => {};}}, effect(fn) {dispose = fn();},
    inject(_, fn) {fn({effect: f => f(), workingDirectory: {get: () => directory, host: () => remote},
      permissionPresets: {current: () => "test", resolve: () => ({sandbox: "read-only"})}, approval: {overrideOf: () => "ask"}});}
  }, {enabled: true});
  t.after(async() => {
    dispose(); await link.close(); ledger.close();
    assert.equal(dirname(await realpath(stage)), temp);
    await rm(stage, {recursive: true, force: true});
  });
  const receive = (signal = AbortSignal.timeout(5000)) => handler({rawInput: "receive", agent, signal});
  const waitFor = async predicate => {
    for (let i = 0; i<100 && !predicate(); i++)await new Promise(r => setTimeout(r, 10));
    assert(predicate());
  };
  const denied = await fetch(link.url+"/qx/v1/receive", {method: "POST", headers: {"content-type": "application/json",
    authorization: "Bearer "+"a".repeat(64)}, body: "{}"});
  assert.equal(denied.status, 401);
  remote = true; assert.equal((await receive()).kind, "error"); remote = false;
  agent.status = "running"; assert.equal((await receive()).kind, "error"); agent.status = "idle";
  assert.equal(link.receiver(), null);
  const cancel = new AbortController(), first = receive(cancel.signal);
  await waitFor(() => link.receiver());
  const stale = link.receiver().key;
  cancel.abort(); assert.equal((await first).kind, "error"); await waitFor(() => !link.receiver());
  const second = receive(); await waitFor(() => link.receiver());
  assert.throws(() => link.dispatch(scope, draft, stale), /no-matching/);
  const {key} = link.receiver();
  assert.throws(() => link.dispatch({...scope, id: "someone"}, draft, key), /scope-mismatch/);
  assert.throws(() => link.dispatch(scope, manual, key), /request-id-conflict/);
  assert.equal(ledger.status(scope, draft.id), null);
  // DSH's recorded string stays unchanged even when the OS renames and
  // replaces that directory after the owner saw it.
  assert.equal(dirname(await realpath(original)), stage);
  await rename(original, renamed);
  await mkdir(original);
  link.dispatch(scope, draft, key);
  assert.equal((await second).kind, "error"); assert.equal(messages.length, 0);
  assert.equal(ledger.status(scope, draft.id).status, "claimed");
  assert.equal(ledger.status(scope, manual.id).status, "queued");
  directory = join(stage, "missing");
  assert.equal((await receive()).kind, "error");
  assert.equal(link.receiver(), null);
  directory = renamed;
  const third = receive(); await waitFor(() => link.receiver());
  const next = link.receiver();
  assert.throws(() => link.dispatch(scope, draft, next.key), /request-id-conflict/);
  assert.deepEqual(next.directory, directory); assert.equal(next.approval, "ask");
  link.dispatch(scope, {...draft, id: "new"}, next.key);
  assert.throws(() => link.dispatch(scope, {...draft, id: "replay"}, next.key), /no-matching/);
  assert.equal((await third).kind, "success");
  assert.equal(messages.length, 1);
  assert.equal(messages[0].source.kind, "qx-handoff");
  assert.equal(messages[0].content[0].text.endsWith(draft.summary), true);
  assert.equal(JSON.stringify(messages).includes(directory), false);
  assert.equal(ledger.status(scope, "replay"), null);
  assert.equal(ledger.status(scope, manual.id).status, "queued");
});
