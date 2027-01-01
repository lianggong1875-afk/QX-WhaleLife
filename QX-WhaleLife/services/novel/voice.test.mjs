import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createSpeechPort} from "../voice.mjs";
const bytes = Buffer.from("RIFF0000WAVE-synthetic"), id = "a".repeat(64);
const hash = createHash("sha256").update(bytes).digest("hex");
const row = {id, hash, size: bytes.length, kind: "audio", mime: "audio/wav"};
const voice = {id: "local", localOnly: true, costMicros: 0, stockVoiceOnly: true};
const vault = {lookup: ref => ref === id ? row : null, read: () => Buffer.from(bytes)};
const request = {kind: "asr", confirmed: true, revision: 1, ref: id, sha256: hash};
test("speech port is opt-in, local and free only; accepts trusted adapters without exposing model inputs or sending messages", async() => {
  let calls = 0;
  const adapter = {...voice,
    asr: async({data}) => {calls++; assert.deepEqual(data, bytes); return {text: "合成转写", extra: "not returned"};},
    tts: async({text}) => {calls++; assert.equal(text, "合成朗读"); return {data: bytes, mime: "audio/wav"};}};
  for (const patch of [{costMicros: 1}, {localOnly: false}, {stockVoiceOnly: false}, {endpoint: "https://example.invalid/"}]) {
    assert.throws(() => createSpeechPort({vault, adapters: [{...adapter, ...patch}]}), /offline/);
  }
  const p = createSpeechPort({vault, adapters: [adapter]});
  await assert.rejects(p.perform({...request, revision: 0}), /disabled/);
  p.configure({revision: 0, asr: "local", tts: "local"});
  await assert.rejects(p.perform({...request, confirmed: false}), /confirm/);
  await assert.rejects(p.perform({...request, sha256: "c".repeat(64)}), /authorized/);
  assert.equal(calls, 0);
  assert.deepEqual(await p.perform(request), {kind: "asr", id: "local", text: "合成转写", trust: "reference-only", sent: false, costMicros: 0});
  const audio = await p.perform({kind: "tts", text: "合成朗读", confirmed: true, revision: 1});
  assert.equal(audio.sent, false); assert.deepEqual(audio.data, bytes); assert.equal(calls, 2);
  p.close(); assert.equal(p.status().closed, true);
});
test("in-flight ASR is invalidated by asset withdrawal or provider revocation", async() => {
  let ready = true, finish;
  const p = createSpeechPort({vault: {...vault, lookup: () => ready ? row : null}, adapters: [{...voice,
    asr: () => new Promise(resolve => {finish = () => resolve({text: "discarded"});})}]});
  p.configure({revision: 0, asr: "local"});
  const first = p.perform(request);
  await assert.rejects(p.perform(request), /confirm/);
  ready = false; finish(); await assert.rejects(first, /withdrawn/);
  ready = true;
  const second = p.perform(request);
  p.configure({revision: 1, asr: null}); finish(); await assert.rejects(second, /revoked/);
  assert.equal(p.status().active, false); p.close();
});
