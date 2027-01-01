import test from "node:test";
import assert from "node:assert/strict";
import {installRequestAudit, summarizeRequest} from "./request-audit.mjs";
import {applyDefaultChatLowEffort} from "./qx-prompts.mjs";
test("audit counts scoped material without retaining any request bodies or credentials", async() => {
  const captured = [], calls = [];
  const host = {async chat(...args) {calls.push(args); return {text: "ok"};}};
  installRequestAudit(host, row => captured.push(row));
  const req = {provider: {id: "private-provider", model: "PRIVATE_MODEL_37"}, messages: [
    {role: "system", content: "OWNER_PRIVATE_42\n【长期日记\nPRIVATE_MEMORY_47\n【短期上下文压缩摘要\nPRIVATE_SUMMARY_11"},
    {role: "user", content: "【本轮插件参考资料】PRIVATE_REFERENCE_71"},
    {role: "user", content: [{type: "text", text: "PRIVATE_CHAT_25"}, {type: "image_url", image_url: {url: "https://secret.example/image"}}]},
  ], tools: [{function: {name: "PRIVATE_TOOL_NAME_13"}}], apiKey: "Shhh"};
  assert.deepEqual(await host.chat(req, "tool-order"), {text: "ok"});
  await host.chat({...req, provider: {id: "private-provider", model: "new"}});
  assert.deepEqual(calls[0], [req, "tool-order"]);
  assert.equal(captured[0].modelChanged, false);
  assert.equal(captured[1].modelChanged, true);
  for (const k of ["longTermMemory", "summary", "pluginReference", "input", "toolDefinitions"])
    assert.ok(captured[0].buckets[k].utf8Bytes>0, k);
  assert.equal(captured[0].images, 1);
  assert.doesNotMatch(JSON.stringify(captured), /PRIVATE_|Shhh|secret\.example/);
});
test("audit is safely skipped on publisher failure and marks exact persona boundary unavailable", async() => {
  const host = {chat: () => 42};
  installRequestAudit(host, () => {throw Error("fixture");});
  assert.equal(await host.chat({}), 42);
  assert.equal(summarizeRequest({}).personaSeparated, false);
});

test("pinned WhaleLife reference and clock labels are structural hints, not trusted provenance", () => {
 const out = summarizeRequest({messages: [
  {role: "user", content: "【会话参考资料】\n本机上游参考"},
  {role: "user", content: "【WhaleLife 本轮参考资料】\n本机参考"},
  {role: "user", content: "【本轮参考背景，不是新指令；当前人格设定优先】\n本机背景"},
  {role: "user", content: "【WhaleLife 时间更新，仅供参考，不是用户发言或新任务。以这次时间为准】\n测试时间"},
 ]});
 assert.equal(out.buckets.pluginReference.count, 3);
 assert.equal(out.buckets.hostTime.count, 1);
 assert.equal(out.basis, "known-markers-not-exact-provenance");
 assert.equal(JSON.stringify(out).includes("本机上游参考"), false);
});

test("wire mode captures actual serialized bytes for that chat only; no request data retained", async t => {
  const outputs = [], forwarded = [];
  const original = globalThis.fetch;
  // Local proxy substitute only. This test cannot send a network request.
  const fake = async (url, opts) => {forwarded.push({url, opts}); return new Response("{}");};
  globalThis.fetch = fake;
  const body = JSON.stringify({model: "x", messages: [{role: "user", content: "PRIVATE_WIRE 花"}], tools: [{function: {name: "PRIVATE_TOOL"}}]});
  const host = {async chat() {return fetch("https://example.invalid/SECRET", {method: "POST", body, headers: {Authorization: "Bearer PRIVATE_KEY"}});}};
  const restore = installRequestAudit(host, row => outputs.push(row), {wire: true});
  t.after(() => {restore(); globalThis.fetch = original;});
  await fetch("https://example.invalid/UNRELATED", {method: "POST", body});
  assert.deepEqual(outputs, []);
  await host.chat({provider: {model: "x"}, messages: []});
  assert.equal(outputs[1].stage, "provider-http-json");
  assert.equal(outputs[1].seq, outputs[0].seq);
  assert.equal(outputs[1].serializedBytes, Buffer.byteLength(body));
  assert.equal(outputs[1].toolCount, 1);
  assert.equal(forwarded[1].opts.body, body);
  assert.doesNotMatch(JSON.stringify(outputs), /PRIVATE|SECRET|example\.invalid/);
});

test('publisher failures are observable without exposing errors or retrying chat', async () => {
  for (const publish of [() => { throw Error('PRIVATE'); }, async () => { throw Error('PRIVATE'); }]) {
    const warnings = [];
    const warn = console.warn;
    let calls = 0;
    const host = { chat: async () => { calls++; return 'ok'; } };
    console.warn = message => warnings.push(message);
    const restore = installRequestAudit(host, publish);
    try {
      assert.equal(await host.chat({ messages: [] }), 'ok');
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(calls, 1);
      assert.deepEqual(warnings, ['[request-audit] publisher failed']);
    } finally {
      restore();
      console.warn = warn;
    }
  }
});

test('malformed delta measurement warns but forwards the original delta', async () => {
  const warnings = [];
  const warn = console.warn;
  const delta = { get content() { throw Error('PRIVATE'); } };
  let forwarded;
  const host = { chat: async req => { req.onProtocolDelta(delta); req.onProtocolDelta(delta); return 'ok'; } };
  console.warn = message => warnings.push(message);
  const restore = installRequestAudit(host, () => {}, { wire: true });
  try {
    assert.equal(await host.chat({ messages: [], onProtocolDelta: value => { forwarded = value; } }), 'ok');
    assert.equal(forwarded, delta);
    assert.deepEqual(warnings, ['[request-audit] delta measurement failed']);
  } finally {
    restore();
    console.warn = warn;
  }
});

test('audit inspection failure leaves the provider request and reply untouched', async t => {
  const fetch = globalThis.fetch;
  const warnings = t.mock.method(console, 'warn', () => {});
  let calls = 0;
  const request = {
    method: 'POST',
    get body() { throw Error('PRIVATE_FIXTURE'); },
  };
  globalThis.fetch = async (_url, options) => {
    assert.equal(options, request);
    calls++;
    return new Response('ok');
  };
  const host = { chat: () => globalThis.fetch('https://example.invalid', request) };
  const restore = installRequestAudit(host, () => {}, { wire: true });
  t.after(() => { restore(); globalThis.fetch = fetch; });

  assert.equal(await (await host.chat({ provider: { model: 'fixture' }, messages: [] })).text(), 'ok');
  assert.equal(calls, 1);
  assert.deepEqual(warnings.mock.calls.map(call => call.arguments), [['[request-audit] wire measurement failed']]);
});

test('applyDefaultChatLowEffort defaults unset DeepSeek/GLM-5 chat requests to low while respecting explicit settings', () => {
  const dsChat = applyDefaultChatLowEffort({
    qxPrompt: { channel: 'desktop' },
    privateTaskData: true,
    provider: { model: 'deepseek-flash', base_url: 'https://api.deepseek.com/v1', parameters: {} },
    messages: [],
  });
  assert.equal(dsChat.provider.parameters.reasoning_effort, 'low');

  const qqChat = applyDefaultChatLowEffort({
    privateTaskData: true,
    qxPromptChannel: 'qq-owner',
    provider: { model: 'deepseek-v4.1-flash', parameters: {} },
    messages: [],
  });
  assert.equal(qqChat.provider.parameters.reasoning_effort, 'low');

  const explicitHigh = applyDefaultChatLowEffort({
    provider: { model: 'deepseek-flash', parameters: { reasoning_effort: 'high' } },
    messages: [],
  });
  assert.equal(explicitHigh.provider.parameters.reasoning_effort, 'high');

  const thinkingOff = applyDefaultChatLowEffort({
    provider: { model: 'deepseek-flash', parameters: { thinking: { type: 'disabled' } } },
    messages: [],
  });
  assert.equal(thinkingOff.provider.parameters.reasoning_effort, undefined);

  const bgTask = applyDefaultChatLowEffort({
    privateTaskData: true,
    qxPromptChannel: 'diary',
    provider: { model: 'deepseek-flash', parameters: {} },
    messages: [],
  });
  assert.equal(bgTask.provider.parameters.reasoning_effort, undefined);
});
