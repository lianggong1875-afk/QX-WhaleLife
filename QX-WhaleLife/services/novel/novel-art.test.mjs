import {test} from "node:test";
import {createServer} from "node:http";
import {setTimeout as delay} from "node:timers/promises";
import assert from "node:assert/strict";
import {crc32, deflateRawSync, deflateSync} from "node:zlib";
import {mkdtempSync, rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {DatabaseSync} from "node:sqlite";
import {openNovelArt, previewNovelArt} from "./novel-art.mjs";
import {extractNovelPng, inspectNovelPng, validateNovelPng, NOVEL_URL, NOVEL_STREAM_URL, parseNovelDraftAsk, prepareNovelChatDraft, referencePng, sha} from "./novel-protocol.mjs";
const s = {kind: "private", id: "one"}, other = {kind: "private", id: "two"};
const example = {prompt: "fixture flower", negativePrompt: "fictitious noise", styleTags: ["wash"], characterTags: ["guest"], layout: "portrait", seed: 1123};
const expected = previewNovelArt(example);
const limits = {perRequest: 9, perDay: 10, perMonth: 11};
const approved = (draft = example, estimateUnits = 5, ttlMs) => ({approved: true, acceptMaximumCharge: true, requestHash: previewNovelArt(draft).requestHash, estimateUnits, ttlMs});
function imgChunk(type, data) {
 const len = Buffer.alloc(4), crc = Buffer.alloc(4), tag = Buffer.from(type);
 len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([tag, data])));
 return Buffer.concat([len, tag, data, crc]);
}
function image(width = 832, height = 1216, {bits = 8, color = 2, interlace = 0, palette, idat} = {}) {
 const meta = Buffer.alloc(13); meta.writeUInt32BE(width); meta.writeUInt32BE(height, 4); meta[8] = bits; meta[9] = color; meta[12] = interlace;
 const blocks = idat ?? [deflateSync(Buffer.alloc((width*3+1)*height))];
 return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), imgChunk("IHDR", meta),
  ...(palette ? [imgChunk("PLTE", palette)] : []), ...blocks.map(block => imgChunk("IDAT", block)), imgChunk("IEND", Buffer.alloc(0))]);
}
const damagedScanlines = () => image(832, 1216, {idat: [Buffer.from("corrupted synthetic scanlines")]});
function zip(bytes, {name = "image.png", method = 8, dd = false} = {}) {
 const p = method === 8 ? deflateRawSync(bytes) : bytes, fn = Buffer.from(name), sum = crc32(bytes);
 const h = Buffer.alloc(30), c = Buffer.alloc(46), e = Buffer.alloc(22);
 h.writeUInt32LE(0x04034b50); h.writeUInt16LE(20, 4); h.writeUInt16LE(dd ? 8 : 0, 6); h.writeUInt16LE(method, 8); h.writeUInt16LE(fn.length, 26);
 if (!dd) {h.writeUInt32LE(sum, 14); h.writeUInt32LE(p.length, 18); h.writeUInt32LE(bytes.length, 22);}
 const tail = Buffer.alloc(dd ? 16 : 0);
 if (dd) {tail.writeUInt32LE(0x08074b50); tail.writeUInt32LE(sum, 4); tail.writeUInt32LE(p.length, 8); tail.writeUInt32LE(bytes.length, 12);}
 c.writeUInt32LE(0x02014b50); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(dd ? 8 : 0, 8); c.writeUInt16LE(method, 10);
 c.writeUInt32LE(sum, 16); c.writeUInt32LE(p.length, 20); c.writeUInt32LE(bytes.length, 24); c.writeUInt16LE(fn.length, 28);
 e.writeUInt32LE(0x06054b50); e.writeUInt16LE(1, 8); e.writeUInt16LE(1, 10); e.writeUInt32LE(c.length+fn.length, 12);
 e.writeUInt32LE(h.length+fn.length+p.length+tail.length, 16);
 return Buffer.concat([h, fn, p, tail, c, fn, e]);
}
const sample = zip(image(), {dd: true});
const reply = () => new Response(sample, {status: 201, headers: {"content-type": "application/zip"}});
test("an explicit chat command produces the existing operator envelope for one fixed draft", () => {
 assert.equal(parseNovelDraftAsk("聊聊 NovelAI 画图"), null);
 assert.equal(parseNovelDraftAsk("不要用 NovelAI 画图：garden"), null);
 const {envelope, width, height} = prepareNovelChatDraft(parseNovelDraftAsk("用 NovelAI 画图 横图：rain, garden"));
 assert.deepEqual([width, height], [1216, 832]);
 assert.deepEqual(Object.keys(envelope), ["draft", "requestHash", "requestId"]);
 assert.match(envelope.requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
 const reviewed = previewNovelArt(envelope.draft), body = JSON.parse(reviewed.serialized);
 assert.equal(reviewed.requestHash, envelope.requestHash);
 assert.equal(body.model, "nai-diffusion-5-full");
 assert.equal(body.parameters.n_samples, 1);
 assert.equal(body.input, "rain, garden");
 assert.throws(() => prepareNovelChatDraft(parseNovelDraftAsk("NovelAI 画图：")), /invalid-novel-draft/);
});

test("provider request preview is exact, single image, explicit seed and conservative V4.5", () => {
 const body = JSON.parse(expected.serialized);
 assert.equal(body.model, "nai-diffusion-4-5-full");
 assert.equal(body.action, "generate");
 assert.equal(body.parameters.n_samples, 1);
 assert.equal(body.parameters.params_version, 3);
 assert.equal(body.parameters.v4_prompt.caption.base_caption, "fixture flower, wash, guest");
 assert.equal(body.parameters.v4_negative_prompt.caption.base_caption, "fictitious noise");
 assert.throws(() => previewNovelArt({...example, seed: undefined}), /invalid/);
 assert.throws(() => previewNovelArt({...example, prompt: "景".repeat(2401)}), /invalid/);
 assert.equal(expected.url, NOVEL_URL);
 assert.throws(() => previewNovelArt({...example, model: "imaginary-model"}), /invalid/);
 assert.throws(() => previewNovelArt({...example, endpoint: "https://elsewhere.invalid"}), /invalid/);
});
test("V5 builds a single version-4 JSON request for the fixed SSE endpoint", () => {
 for (const model of ["nai-diffusion-5-full", "nai-diffusion-5-curated"]) {
  const p = previewNovelArt({...example, model});
  const {input, parameters} = JSON.parse(p.serialized);
  assert.equal(p.url, NOVEL_STREAM_URL);
  assert.equal(p.streaming, true);
  assert.equal(p.generationCount, 1);
  assert.equal(input, "fixture flower, wash, guest");
  assert.equal(parameters.stream, "sse");
  assert.equal(parameters.params_version, 4);
  assert.equal(parameters.n_samples, 1);
  assert.equal(parameters.seed, 1123);
  assert.deepEqual(parameters.v4_negative_prompt.caption, {base_caption: example.negativePrompt, char_captions: []});
  assert.notEqual(p.requestHash, expected.requestHash);
 }
});
const v5 = {...example, model: "nai-diffusion-5-full"};
const SSE = {"content-type": "text/event-stream; charset=utf-8"};
const event = (type, packet) => "event: "+type+"\r\ndata: "+JSON.stringify(packet)+"\r\n\r\n";
const final = image => event("final", {event_type: "final", samp_ix: 0, image: image.toString("base64")});
test("V5 dispatches one real loopback POST, ignores an intermediate frame, validates and saves the fragmented final PNG", async t => {
 const png = image();
 const frame = ": progress\r\n\r\n"+event("intermediate", {event_type: "intermediate", image: "not-the-final-image"})+final(png);
 const received = [];
 const server = createServer(async(req, res) => {
  const chunks = [];
  for await(const b of req)chunks.push(b);
  received.push({method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString("utf8")});
  res.writeHead(200, SSE);
  for (const point of [frame.slice(0, 17), frame.slice(17, 113), frame.slice(113, -9), frame.slice(-9)]) {
   res.write(point);
   await delay(10);
  }
  res.end();
 });
 await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
 t.after(() => new Promise(resolve => server.close(resolve)));
 const a = openNovelArt(":memory:", {enabled: true, limits, mode: "fixture", transport: (url, opts) => {
  assert.equal(url, NOVEL_STREAM_URL);
  return fetch("http://127.0.0.1:"+server.address().port+"/ai/generate-image-stream", opts);
 }});
 t.after(() => a.close());
 const g = a.grant(s, v5, approved(v5));
 assert.equal((await a.run(s, g.id, v5)).state, "fixture");
 assert.deepEqual(a.readArt(s, g.id).data, png);
 await assert.rejects(a.run(s, g.id, v5), /used/);
 assert.equal(received.length, 1);
 assert.equal(received[0].method, "POST");
 assert.equal(received[0].url, "/ai/generate-image-stream");
 assert.equal(received[0].headers.accept, "text/event-stream");
 assert.equal(received[0].headers["content-type"], "application/json");
 assert.equal(received[0].headers.authorization, undefined);
 assert.equal(received[0].body, previewNovelArt(v5).serialized);
});
test("V5 never publishes previews, error/truncated responses, wrong PNG dimensions or other samples", async() => {
 const cases = [
  [event("intermediate", {image: image().toString("base64")}), "provider-response-format"],
  [event("error", {event_type: "error", message: "PRIVATE_PROVIDER_RESPONSE"}), "provider-http-unconfirmed"],
  [final(image()).slice(0, -2), "provider-response-format"],
  [final(image()), "invalid-provider-image", {...v5, layout: "square"}],
  [final(damagedScanlines()), "invalid-provider-image"],
  [event("final", {event_type: "final", samp_ix: 1, image: image().toString("base64")}), "provider-response-format"],
  [event("final", {event_type: "final", samp_ix: 0, image: "invalid"}), "invalid-provider-image"],
 ];
 for (const [body, wanted, draft = v5] of cases) {
  let calls = 0;
  const a = openNovelArt(":memory:", {enabled: true, mode: "fixture", limits, transport: async() => {
   calls++; return new Response(body, {headers: SSE});
  }});
  try {
   const g = a.grant(s, draft, approved(draft));
   const row = await a.run(s, g.id, draft);
   assert.equal(row.state, "unconfirmed");
   assert.equal(row.failure, wanted);
   assert.equal(row.reservedUnits, 5);
   assert.equal(a.readArt(s, g.id), null);
   assert.doesNotMatch(JSON.stringify(row), /PRIVATE_PROVIDER_RESPONSE/);
   await assert.rejects(a.run(s, g.id, draft), /used/);
   assert.equal(calls, 1);
  } finally {a.close();}
 }
});
test("strict PNG decoding accepts single stored/deflate, rejects traversal, incorrect dims and corrupt zip", () => {
 const png = image();
 const valid = extractNovelPng(sample, expected);
 assert.deepEqual(valid, png);
 assert.deepEqual(inspectNovelPng(valid, {stripMetadata: true}), {bytes: png, width: 832, height: 1216});
 assert.deepEqual(extractNovelPng(zip(png, {method: 0}), expected), png);
 assert.throws(() => extractNovelPng(zip(png, {name: "../../a.png"}), expected), /image/);
 assert.throws(() => extractNovelPng(sample, {width: 3}), /image/);
 assert.throws(() => extractNovelPng(zip(damagedScanlines()), expected), /image/);
 assert.throws(() => extractNovelPng(zip(Buffer.concat([png, Buffer.alloc(1)])), expected), /image/);
 const corrupt = Buffer.from(sample); corrupt[30+"image.png".length+8]^=0x80;
 assert.throws(() => extractNovelPng(corrupt, expected), /image/);
});
test("PNG checks the single bounded scanline stream for its layout, not just chunk CRCs", () => {
 const adam7 = deflateSync(Buffer.alloc(19)); // 2×2 RGBA: Adam7 passes 1, 6 and 7 contain 5, 5 and 9 bytes.
 const interlaced = image(2, 2, {color: 6, interlace: 1, idat: [adam7.subarray(0, 5), adam7.subarray(5)]});
 const palette = Buffer.from([255, 0, 0, 0, 255, 0]);
 const indexed = image(3, 2, {bits: 2, color: 3, palette, idat: [deflateSync(Buffer.alloc(4))]});
 assert.deepEqual(validateNovelPng(interlaced), interlaced);
 assert.deepEqual(validateNovelPng(indexed), indexed);
 const validRow = deflateSync(Buffer.alloc(4));
 for (const bad of [
   image(1, 1, {idat: [deflateSync(Buffer.alloc(128))]}),
   image(1, 1, {idat: [deflateSync(Buffer.alloc(3))]}),
   image(1, 1, {idat: [deflateSync(Buffer.from([5, 0, 0, 0]))]}),
   image(1, 1, {idat: [Buffer.concat([validRow, Buffer.from([0])])]}),
   image(3, 2, {bits: 16, color: 3, palette, idat: [deflateSync(Buffer.alloc(4))]}),
   image(3, 2, {bits: 2, color: 3, idat: [deflateSync(Buffer.alloc(4))]}),
 ])assert.throws(() => validateNovelPng(bad), /invalid-provider-image/u);
});
test("disabled, wrong scope, changed prompt and expired grant cannot dispatch", async() => {
 let calls = 0, t = 1000;
 const options = {mode: "fixture", transport: async() => {calls++; return reply();}, clock: () => t, limits};
 const disabled = openNovelArt(":memory:", options);
 const api = openNovelArt(":memory:", {...options, enabled: true});
 try {
  assert.throws(() => disabled.grant(s, example, approved()), /disabled/);
  assert.throws(() => api.grant({...s, kind: "group"}, example, approved()), /private/);
  assert.throws(() => api.grant(s, example, {...approved(), acceptMaximumCharge: false}), /owner/);
  const g = api.grant(s, example, approved(example, 5, 1000));
  await assert.rejects(api.run(other, g.id, example), /mismatch/);
  await assert.rejects(api.run(s, g.id, {...example, prompt: "edited"}), /mismatch/);
  t += 1001; await assert.rejects(api.run(s, g.id, example), /expired/);
  assert.equal(calls, 0);
 } finally {api.close(); disabled.close();}
});
test("clock rollback cannot revive a future grant or reopen past spending periods", async t => {
 let time = Date.UTC(2026, 10, 2), calls = 0;
 const api = openNovelArt(":memory:", {enabled: true, mode: "fixture", clock: () => time, limits, transport: async() => {calls++; return reply();}});
 t.after(() => api.close());
 const a = api.grant(s, example, approved());
 time -= 1;
 await assert.rejects(api.run(s, a.id, example), /expired/);
 time += 1;
 assert.equal((await api.run(s, a.id, example)).state, "fixture");
 time -= 86400000;
 const b = api.grant(s, example, approved());
 await assert.rejects(api.run(s, b.id, example), /clock-regressed/);
 assert.equal(calls, 1);
});
test("a cancelled transport that resolves late cannot publish an image or refund the debit", async t => {
 const ac = new AbortController();
 const api = openNovelArt(":memory:", {enabled: true, mode: "fixture", limits, transport: async() => {ac.abort(); return reply();}});
 t.after(() => api.close());
 const a = api.grant(s, example, approved(example, 8));
 const result = await api.run(s, a.id, example, {signal: ac.signal});
 assert.equal(result.state, "unconfirmed");
 assert.equal(api.readArt(s, a.id), null);
 const b = api.grant(s, example, approved(example, 5));
 await assert.rejects(api.run(s, b.id, example), /insufficient/);
});
test("a synthetic grant cannot authorize provider dispatch or even credential access on reopen", async t => {
 const dir = mkdtempSync(join(tmpdir(), "qx-novel-mode-")), path = join(dir, "ledger.sqlite");
 t.after(() => rmSync(dir, {recursive: true, force: true}));
 const trial = openNovelArt(path, {enabled: true, mode: "fixture", limits, transport: async() => reply()});
 const a = trial.grant(s, example, approved()); trial.close();
 let reads = 0;
 const api = openNovelArt(path, {enabled: true, mode: "provider", limits, getApiKey: () => {reads++; return undefined;}});
 try {
  await assert.rejects(api.run(s, a.id, example), /grant-request-mismatch/);
  assert.equal(reads, 0);
 } finally {api.close();}
});
test("failed receipt storage is a database error, not a network retry", async t => {
 const dir = mkdtempSync(join(tmpdir(), "qx-novel-write-")), path = join(dir, "ledger.sqlite");
 const api = openNovelArt(path, {enabled: true, mode: "fixture", limits, transport: async() => reply()});
 t.after(() => {api.close(); rmSync(dir, {recursive: true, force: true});});
 const a = api.grant(s, example, approved());
 const db = new DatabaseSync(path);
 try {db.exec("CREATE TRIGGER full BEFORE UPDATE ON qx08_novel_art WHEN NEW.state='fixture' BEGIN SELECT RAISE(ABORT,'disk-full'); END");}
 finally {db.close();}
 await assert.rejects(api.run(s, a.id, example), /disk-full/);
 assert.equal(api.status(s, a.id).state, "submitted-unknown");
 await assert.rejects(api.run(s, a.id, example), /used/);
});
test("receipts persist, concurrent replay transmits at most once, PNG remains scope-bound", async() => {
 const dir = mkdtempSync(join(tmpdir(), "qx-novel-v08-")), path = join(dir, "novel.sqlite");
 let calls = 0; const options = {mode: "fixture", enabled: true, limits, transport: async(url, opts) => {
  calls++; assert.equal(url, NOVEL_URL); assert.equal(opts.redirect, "error"); assert.equal(opts.credentials, "omit");
  assert.equal(opts.headers.Authorization, undefined); assert.equal(opts.body, expected.serialized); return reply();
 }};
 let a = openNovelArt(path, options), b = openNovelArt(path, options);
 try {
  const g = a.grant(s, example, approved());
  const first = a.run(s, g.id, example);
  await assert.rejects(b.run(s, g.id, example), /used/);
  const done = await first;
  assert.equal(calls, 1); assert.equal(done.state, "fixture"); assert.equal(done.billing, "not-observed");
  assert.equal(a.readArt(other, g.id), null);
  assert.equal(a.readArt(s, g.id).mime, "image/png");
  a.close(); a = openNovelArt(path, options);
  assert.equal(a.status(s, g.id).imageSha256, done.imageSha256);
  await assert.rejects(a.run(s, g.id, example), /used/);
 } finally {a.close(); b.close(); rmSync(dir, {recursive: true, force: true});}
});
test("uncertain transport outcome reserves budget until rollover without retry or provider error leakage", async() => {
 let t = Date.UTC(2026, 10, 1), calls = 0;
 const api = openNovelArt(":memory:", {enabled: true, mode: "fixture", clock: () => t, limits, transport: async() => {calls++; throw Error("pst-test_DO_NOT_LEAK");}});
 try {
  const a = api.grant(s, example, approved(example, 8));
  const x = await api.run(s, a.id, example);
  assert.equal(x.state, "unconfirmed"); assert.equal(x.failure, "provider-network-or-cancelled");
  assert.doesNotMatch(JSON.stringify(x), /DO_NOT_LEAK/);
  await assert.rejects(api.run(s, a.id, example), /used/);
  const b = api.grant(other, example, approved(example, 3));
  // Account reserve is deliberately shared across private spaces.
  await assert.rejects(api.run(other, b.id, example), /insufficient/);
  t += 24*3600*1000;
  const c = api.grant(s, example, approved(example, 4));
  await assert.rejects(api.run(s, c.id, example), /insufficient/);
  t = Date.UTC(2026, 11, 1);
  const d = api.grant(s, example, approved(example, 4));
  assert.equal((await api.run(s, d.id, example)).state, "unconfirmed");
  assert.equal(calls, 2);
 } finally {api.close();}
});
test("provider adapter cannot swap endpoint, ignores injected mock in live mode, and rejects unavailable credentials before dispatch", async() => {
 assert.throws(() => openNovelArt(":memory:", {mode: "provider", transport: async() => reply()}), /origin-fixed/);
 const p = openNovelArt(":memory:", {mode: "provider", enabled: true, limits, getApiKey: () => undefined});
 try {
  const g = p.grant(s, example, approved());
  await assert.rejects(p.run(s, g.id, example), /credential/);
  assert.equal(p.status(s, g.id).state, "approved");
 } finally {p.close();}
});

test("same UI request UUID has stable scope-bound idempotency, quote and expiry", async() => {
 let t = 1000, calls = 0;
 const a = openNovelArt(":memory:", {enabled: true, mode: "fixture", clock: () => t, limits, transport: async() => {calls++; return reply();}});
 try {
  const requestId = "cd07be80-0579-45e6-9b7a-efaec928c43a";
  const c = {...approved(example, 5, 1000), requestId};
  const g = a.grant(s, example, c);
  assert.equal(g.id, requestId); assert.equal(g.quoteUnits, 5); assert.equal(g.reservedUnits, null);
  t += 500;
  assert.deepEqual(a.grant(s, example, {...c, ttlMs: 10000}), g);
  assert.throws(() => a.grant(s, example, {...c, estimateUnits: 4}), /nonce-conflict/);
  const different = {...example, prompt: "different"};
  assert.throws(() => a.grant(s, different, {...approved(different), requestId}), /nonce-conflict/);
  assert.equal(a.status(other, requestId), null);
  const done = await a.run(s, g.id, example);
  assert.equal(done.reservedUnits, 5);
  assert.deepEqual(a.grant(s, example, c), done);
  await assert.rejects(a.run(s, g.id, example), /used/);
  assert.equal(calls, 1);
 } finally {a.close();}
});

test("recent receipt listing is capped and contains no unapproved prompt or image bytes", () => {
 let t = 1000;
 const a = openNovelArt(":memory:", {enabled: true, mode: "fixture", clock: () => t++, limits, transport: async() => reply()});
 try {
  let last;
  for (let i = 0; i<14; i++) last = a.grant(s, example, approved());
  const recent = a.list(s);
  assert.equal(recent.length, 12); assert.equal(recent[0].id, last.id);
  assert.ok(recent[0].createdAt>recent.at(-1).createdAt);
  assert.doesNotMatch(JSON.stringify(recent), /fixture flower|serialized|input|imageBytes/);
  assert.deepEqual(a.list(other), []);
  assert.throws(() => a.list({...s, kind: "group"}), /private/);
 } finally {a.close();}
});

test("standalone operator preview has no paid route and failed approval never opens a ledger", async() => {
 const {spawnSync} = await import("node:child_process");
 const {fileURLToPath} = await import("node:url");
 const cli = fileURLToPath(new URL("./novel-operator.mjs", import.meta.url));
 const raw = {model: "nai-diffusion-4-5-full", layout: "portrait", seed: 7, prompt: "synthetic operator test"};
 const ok = spawnSync(process.execPath, [cli, "preview"], {input: JSON.stringify(raw), encoding: "utf8"});
 assert.equal(ok.status, 0, ok.stderr);
 assert.equal(JSON.parse(ok.stdout).requestHash, previewNovelArt(raw).requestHash);
 const denied = spawnSync(process.execPath, [cli, "submit"], {input: '{"token":"NEVER_ECHO_THIS"}', encoding: "utf8"});
 assert.equal(denied.status, 2);
 assert.ok(!denied.stderr.includes("NEVER_ECHO_THIS"));
});

test("one V5 receipt exports to the gallery without PNG comments, token, raw prompt, overwrite or paid request", async t => {
 const {readFileSync, readdirSync, mkdirSync, writeFileSync} = await import("node:fs");
 const {spawnSync} = await import("node:child_process");
 const {fileURLToPath} = await import("node:url");
 const {sha} = await import("./novel-protocol.mjs");
 const {openGallery} = await import("../../assets/gallery.mjs");
 const {openAssetVault} = await import("../../assets/vault.mjs");
 const dir = mkdtempSync(join(tmpdir(), "qx-art-export-")), path = join(dir, "qx-novel-operator-v08.sqlite");
 t.after(() => rmSync(dir, {recursive: true, force: true}));
 const raw = image(), withNote = Buffer.concat([raw.subarray(0, 33), imgChunk("tEXt", Buffer.from("Comment\0DO_NOT_EXPORT")), raw.subarray(33)]);
 const store = openNovelArt(path, {enabled: true, mode: "fixture", limits, transport: async() => new Response(final(withNote), {headers: SSE})});
 const grant = store.grant(s, v5, approved(v5));
 try {assert.equal((await store.run(s, grant.id, v5)).state, "fixture");} finally {store.close();}
 const directory = join(dir, "临时导入"); mkdirSync(directory);
 const cli = fileURLToPath(new URL("./novel-operator.mjs", import.meta.url));
 const input = {directory, scope: s.id, requestId: grant.id, confirmation: "EXPORT_ONE_REVIEWED_IMAGE"};
 const run = (extra = {}) => spawnSync(process.execPath, [cli, "export", path], {input: JSON.stringify({...input, ...extra}), encoding: "utf8"});
 assert.equal(run({scope: "other"}).status, 2); assert.equal(run({confirmation: ""}).status, 2);
 assert.equal(run({token: "not-needed"}).status, 2); assert.equal(readdirSync(directory).length, 0);
 const result = run(); assert.equal(result.status, 0, result.stderr);
 const receipt = JSON.parse(result.stdout); assert(receipt.fixture); assert(!receipt.imported);
 assert.equal(run().status, 0); assert.equal(readdirSync(directory).length, 1);
 const leaf = join(directory, readdirSync(directory)[0]), name = join(leaf, receipt.name);
 const png = readFileSync(name), meta = readFileSync(name+".qx-art.json");
 assert.deepEqual(png, raw); assert.equal(receipt.sha256, sha(png));
 assert.doesNotMatch(meta.toString("utf8"), /DO_NOT_EXPORT|fixture flower|requestId|token/u);
 const vault = openAssetVault(join(dir, "vault"));
 try {
   const gallery = openGallery({vault});
   const batch = vault.previewDirectory(directory, {sourceId: "novelai-operator"});
   assert.equal(batch.items.length, 2, JSON.stringify(batch.skipped));
   assert.equal(gallery.list({}).total, 0);
   vault.confirm(batch.batchId, batch.digest);
   assert.equal(vault.audit().verified, true);
   const item = gallery.get(sha(png));
   assert.equal(item.collection, "draft"); assert.equal(item.model, "nai-diffusion-5-full"); assert.equal(item.parameters.width, 832);
   assert.match(item.source, /夹具/u);
   assert.deepEqual(gallery.original({id: item.id, ref: item.ref}).data, png);
   vault.retract(batch.batchId);
   assert.equal(gallery.list({}).total, 0);
 } finally {vault.close();}
 writeFileSync(name, "changed"); assert.equal(run().status, 2); assert.equal(readFileSync(name, "utf8"), "changed");
});

test("an old receipt with intact hashes but unreadable pixels never reaches the gallery", async t => {
 const {mkdirSync, readdirSync} = await import("node:fs");
 const {spawnSync} = await import("node:child_process");
 const {fileURLToPath} = await import("node:url");
 const {sha} = await import("./novel-protocol.mjs");
 const {openGallery} = await import("../../assets/gallery.mjs");
 const {openAssetVault} = await import("../../assets/vault.mjs");
 const dir = mkdtempSync(join(tmpdir(), "qx-art-legacy-")), path = join(dir, "qx-novel-operator-v08.sqlite");
 t.after(() => rmSync(dir, {recursive: true, force: true}));
 const image = damagedScanlines(), hash = sha(image), requestId = "c52d4219-2f64-470f-a2e2-c3d75eb2bc87";
 openNovelArt(path).close();
 // This is the on-disk shape saved before IDAT validation, not a new provider request.
 const db = new DatabaseSync(path);
 db.prepare("INSERT INTO qx08_novel_art(scope,id,request_hash,model,reserved_units,created_at,expires_at,state,source,image,image_sha)"
  +" VALUES(?,?,?,?,5,1,2,'provider-image','novelai-provider',?,?)").run(s.id, requestId, expected.requestHash, expected.model, image, hash);
 db.close();
 const directory = join(dir, "exports"); mkdirSync(directory);
 const cli = fileURLToPath(new URL("./novel-operator.mjs", import.meta.url));
 const result = spawnSync(process.execPath, [cli, "export", path], {encoding: "utf8",
  input: JSON.stringify({directory, scope: s.id, requestId, confirmation: "EXPORT_ONE_REVIEWED_IMAGE"})});
 const vault = openAssetVault(join(dir, "vault"));
 try {
   if (result.status === 0) {
     const report = JSON.parse(result.stdout);
     const preview = vault.previewDirectory(join(directory, "qx-art-"+report.sha256), {sourceId: "legacy-novelai"});
     assert.equal(preview.items.length, 2, JSON.stringify(preview.skipped));
     vault.confirm(preview.batchId, preview.digest);
   }
   assert.equal(openGallery({vault}).list({}).total, 0, "a damaged legacy receipt must not look like an imported artwork");
 } finally {vault.close();}
 assert.equal(result.status, 2, result.stderr);
 assert.deepEqual(readdirSync(directory), []);
 const saved = openNovelArt(path);
 try {
   assert.equal(saved.status(s, requestId).state, "provider-image");
   const original = saved.readArt(s, requestId);
   assert.equal(original.sha256, hash);
   assert.deepEqual(original.data, image);
 } finally {saved.close();}
});

if (process.platform === "win32" && process.env.QX_TEST_NOVEL_WINDOWS === "1")
test("Windows operator: DPAPI import, one confirmed multilingual request, vault import and safe replay", async t => {
 const {spawn} = await import("node:child_process");
 const {access, mkdtemp, mkdir, readFile, rm, writeFile} = await import("node:fs/promises");
 const {openAssetVault} = await import("../../assets/vault.mjs");
 const {openGallery} = await import("../../assets/gallery.mjs");
 const {sha} = await import("./novel-protocol.mjs");
 const dir = await mkdtemp(join(tmpdir(), "qx-art-windows-"));
 t.after(() => rm(dir, {recursive: true, force: true}));
 const art = join(dir, "exports"), target = join(dir, "isolated-native"), job = join(dir, "job.json");
 await mkdir(art); await mkdir(target);
 await writeFile(join(target, "native-runtime.format"), "QX_WHALELIFE_NATIVE_HOST_V1");
 const draft = {...v5, prompt: '景'.repeat(2200), negativePrompt: '蓝'.repeat(1100),
  characters: Array.from({length: 4}, (_, i) => '角色'+i+'衣'.repeat(641))};
 const fixed = {draft, requestHash: previewNovelArt(draft).requestHash, requestId: "0221bf46-c9b1-466b-9bd2-b02aa1082117"};
 const envelope = JSON.stringify(fixed);
 assert.ok(Buffer.byteLength(envelope)>16384, "coverage: a valid draft larger than the former file cap");
 await writeFile(job, envelope);
 const syntheticToken = "pst-QX_TEST_ONLY_never_use_a_real_token", png = image();
 const fixturePath = "/fixture-"+fixed.requestId;
 let calls = 0, wire;
 const remote = createServer(async(req, res) => {
  if (req.url !== fixturePath)return res.writeHead(404).end();
  const chunks = []; for await(const b of req)chunks.push(b);
  calls++; wire = {auth: req.headers.authorization, accept: req.headers.accept, data: Buffer.concat(chunks).toString("utf8")};
  res.writeHead(200, SSE).end(final(png));
 });
 await new Promise(resolve => remote.listen(0, "127.0.0.1", resolve));
 t.after(() => new Promise(resolve => remote.close(resolve)));
 // Keep test-only path overrides in an isolated program copy; the source
 // path is explicit and the credential has no environment value.
 const program = join(dir, "program"), scripts = join(program, "services", "novel"), assets = join(program, "assets");
 await mkdir(scripts, {recursive: true}); await mkdir(assets);
 const op = join(scripts, "Invoke-NovelArt.ps1"), importer = join(scripts, "Import-NovelAIToken.ps1");
 const from = name => readFile(new URL(name, import.meta.url), "utf8");
 const folder = join(dir, "private-profile"), encrypted = join(folder, "credential.dpapi"), source = join(dir, "legacy-config.json");
 const psLiteral = p => "'"+p.replaceAll("'", "''")+"'";
 const replace = (text, pattern, value) => {assert.ok(text.includes(pattern)); return text.replace(pattern, () => value);};
 await writeFile(op, await from("./Invoke-NovelArt.ps1"));
 await writeFile(importer, await from("./Import-NovelAIToken.ps1"));
 await writeFile(join(scripts, "NovelTokenVault.ps1"), replace(await from("./NovelTokenVault.ps1"),
  "return Join-Path $profile 'QianXing.NovelAI-Operator\\credential.dpapi'", "return "+psLiteral(encrypted)));
 await writeFile(join(scripts, "novel-operator.mjs"),
  "if(process.env.NODE_OPTIONS)throw Error('operator retains ambient Node loader options');\n"+
  "const send=fetch; globalThis.fetch=(url,opts)=>{if(String(url)!=="+
  JSON.stringify(NOVEL_STREAM_URL)+") throw Error('not-a-test-route');return send("+
  JSON.stringify("http://127.0.0.1:"+remote.address().port+fixturePath)+",opts);};\n"+
  "await import("+JSON.stringify(import.meta.resolve("./novel-operator.mjs"))+");");
 await writeFile(join(assets, "import-cli.mjs"), "await import("+JSON.stringify(import.meta.resolve("../../assets/import-cli.mjs"))+");");
 const ps = join(dir, "scripted-operator.ps1");
 await writeFile(ps, `param($Entrypoint,$Art,$Target,$Draft,$Intent)
 [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
 $ErrorActionPreference='Stop'
 function Read-Host([string]$Prompt,[switch]$AsSecureString) {
   if($AsSecureString){throw 'saved-token path unexpectedly asked to type the key'}
   if($Prompt -match '这张图|今日|本月'){return '5'}
   if($Prompt -match '出图一张'){if($Intent -ne 'skip-send'){return '出图一张'}; return '不出图'}
   if($Prompt -match '导入此图'){if($Intent -eq 'allow-import'){return '导入此图'};return '不导入'}
   throw 'unexpected prompt'
 }
 & $Entrypoint -ArtDirectory $Art -DraftFile $Draft -ImportTo $Target -UseSavedToken
 `);
 const execute = (file, ...args) => new Promise((resolve, reject) => {
  const c = spawn("pwsh.exe", ["-NoProfile", "-File", file, ...args],
   {windowsHide: true, env: {...process.env, NODE_OPTIONS: "--no-warnings"},
    stdio: ["ignore", "pipe", "pipe"]});
  let stdout = "", stderr = "";
  c.stdout.setEncoding("utf8").on("data", x => stdout += x);
  c.stderr.setEncoding("utf8").on("data", x => stderr += x);
  c.once("error", reject); c.once("close", exit => resolve({exit, stdout, stderr}));
 });
 const run = intent => execute(ps, op, art, target, job, intent);
 const cancelled = await run("skip-send");
 assert.equal(cancelled.exit, 0, cancelled.stderr);
 assert.doesNotMatch(cancelled.stdout, /^art=/mu);
 assert.equal(calls, 0);
 const missing = await run("skip-import");
 assert.notEqual(missing.exit, 0);
 assert.equal(calls, 0, "missing credential must not reach the fixture");
 const config = {token: syntheticToken, baseUrl: "https://image.novelai.net", style: "UNRELATED_DSH_SETTING"};
 await writeFile(source, JSON.stringify({...config, baseUrl: "https://unapproved.example"}));
 const denied = await execute(importer, "-Source", source, "-Confirm:$false");
 assert.notEqual(denied.exit, 0);
 assert(!denied.stdout.includes(syntheticToken) && !denied.stderr.includes(syntheticToken));
 await assert.rejects(access(encrypted));
 await writeFile(source, JSON.stringify(config));
 assert.equal((await execute(importer, "-Source", source, "-WhatIf")).exit, 0);
 await assert.rejects(access(encrypted));
 const added = await execute(importer, "-Source", source, "-Confirm:$false");
 assert.equal(added.exit, 0, added.stderr);
 assert(!added.stdout.includes(syntheticToken) && !added.stderr.includes(syntheticToken));
 assert.deepEqual(JSON.parse(await readFile(source, "utf8")), config);
 const protectedBytes = await readFile(encrypted);
 assert(protectedBytes.length>32 && !protectedBytes.includes(syntheticToken) && !protectedBytes.includes(config.style));
 assert.notEqual((await execute(importer, "-Source", source, "-Confirm:$false")).exit, 0);
 assert.deepEqual(await readFile(encrypted), protectedBytes);
 await writeFile(encrypted, Buffer.from("not a valid DPAPI credential"));
 const broken = await run("skip-import");
 assert.notEqual(broken.exit, 0);
 assert.equal(calls, 0, "corrupt credential must not reach the fixture");
 await writeFile(encrypted, protectedBytes);
 const saved = await run("skip-import");
 assert.equal(saved.exit, 0, saved.stderr);
 assert.doesNotMatch(saved.stdout, /^art=/mu, 'the PNG exists, but it was not confirmed into the gallery');
 assert.equal(calls, 1);
 assert.deepEqual(wire, {auth: "Bearer "+syntheticToken, accept: "text/event-stream", data: previewNovelArt(fixed.draft).serialized});
 assert.doesNotMatch(saved.stdout+saved.stderr, new RegExp(syntheticToken, "u"));
 for (const caption of draft.characters)assert.ok(saved.stdout.includes("独立角色："+caption));
 const file = join(art, "qx-art-"+sha(png), "art-"+sha(png)+".png");
 assert.deepEqual(await readFile(file), png);
 let vault = openAssetVault(target);
 try {assert.equal(openGallery({vault}).list({}).total, 0);} finally {vault.close();}
 await rm(encrypted);
 const accepted = await run("allow-import");
 assert.equal(accepted.exit, 0, accepted.stderr);
 assert.equal(calls, 1);
 vault = openAssetVault(target);
 try {
  const gallery = openGallery({vault}), row = gallery.get(sha(png));
  assert.equal(gallery.list({}).total, 1);
  assert.equal(row.model, fixed.draft.model);
  assert.equal(row.source, "NovelAI 服务回执");
  assert.deepEqual(accepted.stdout.split(/\r?\n/u).filter(line => line.startsWith('art=')), ['art='+row.id+'.'+row.ref]);
  assert.deepEqual(gallery.original({id: row.id, ref: row.ref}).data, png);
 } finally {vault.close();}
});

if (process.platform === "win32" && process.env.QX_TEST_NOVEL_WINDOWS === "1")
test("Windows operator: explicit literal local proxy is submit-only, clears ambient hooks and rejects unsafe addresses", async t => {
 const {spawn} = await import("node:child_process");
 const {access, copyFile, mkdtemp, readFile, realpath, rm, writeFile} = await import("node:fs/promises");
 const {dirname} = await import("node:path");
 const temp = await realpath(tmpdir()), dir = await mkdtemp(join(temp, "qx-art-proxy-"));
 t.after(async() => {assert.equal(dirname(await realpath(dir)), temp); await rm(dir, {recursive: true, force: true});});
 const op = join(dir, "Invoke-NovelArt.ps1"), logs = join(dir, "child.ndjson"), job = join(dir, "draft.json"), runner = join(dir, "run.ps1");
 const envelope = prepareNovelChatDraft(parseNovelDraftAsk("NovelAI 画图：proxy acceptance")).envelope;
 const rendered = previewNovelArt(envelope.draft), marker = "LOCAL_DUMMY_DO_NOT_SEND";
 await copyFile(new URL("./Invoke-NovelArt.ps1", import.meta.url), op);
 await writeFile(job, JSON.stringify(envelope));
 await writeFile(runner, `param($Operator,$Draft,$Art,$Mode)
 $ErrorActionPreference='Stop'
 function Read-Host([string]$Prompt,[switch]$AsSecureString){
   if($AsSecureString){return ConvertTo-SecureString '${marker}' -AsPlainText -Force}
   if($Prompt -match '出图一张'){if($Mode -eq 'cancel'){return '取消'};return '出图一张'}
   if($Prompt -match '这张图|今日|本月'){return '5'}
   throw 'unexpected prompt'
 }
 & $Operator -DraftFile $Draft -ArtDirectory $Art -UseLocalHttpsProxy:($Mode -ne 'direct')
 `);
 // No provider or outbound HTTP in this fake child. Eat stdin without
 // decoding/recording the dummy value; capture only flag and route metadata.
 await writeFile(join(dir, "novel-operator.mjs"), `
 import {appendFileSync} from "node:fs";
 const action=process.argv[2],env=process.env;
 const clean=["HTTP_PROXY","ALL_PROXY","NO_PROXY","NODE_OPTIONS","NODE_PATH","NODE_DEBUG","NODE_DEBUG_NATIVE",
   "NODE_USE_ENV_PROXY","NODE_TLS_REJECT_UNAUTHORIZED"].every(k=>env[k]===undefined);
 const leak=JSON.stringify(process.argv).includes(${JSON.stringify(marker)})||
   Object.values(env).some(value=>value.includes(${JSON.stringify(marker)}));
 appendFileSync(${JSON.stringify(logs)},JSON.stringify({
   action,flag:process.execArgv.includes("--use-env-proxy"),https:env.HTTPS_PROXY??null,clean,leak
 })+"\\n");
 for await(const _ of process.stdin){}
 console.log(JSON.stringify(action==="preview"?${JSON.stringify({
  requestHash: envelope.requestHash, endpoint: rendered.url, model: rendered.model, width: rendered.width, height: rendered.height,
  steps: rendered.steps, seed: envelope.draft.seed, input: rendered.input, negative: rendered.negative
 })}:{row:{state:"uncertain"}}));
 `);
 const run = async(mode, proxy) => {
  await rm(logs, {force: true});
  const result = await new Promise((resolve, reject) => {
   const child = spawn("pwsh.exe", ["-NoProfile", "-File", runner, op, job, dir, mode], {
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: {...process.env,
     HTTP_PROXY: "http://ambient.invalid:8000", ALL_PROXY: "http://ambient.invalid:8001", NO_PROXY: "*",
     HTTPS_PROXY: proxy, NODE_OPTIONS: "--no-warnings", NODE_PATH: dir, NODE_USE_ENV_PROXY: "1", NODE_TLS_REJECT_UNAUTHORIZED: "0"}
   });
   let output = "";
   for (const stream of [child.stdout, child.stderr])stream.setEncoding("utf8").on("data", s => output += s);
   child.once("error", reject); child.once("close", exit => resolve({exit, output}));
  });
  const entries = (await readFile(logs, "utf8")).trim().split("\n").map(JSON.parse);
  assert(!result.output.includes(marker));
  assert(entries.every(e => e.clean && !e.leak));
  assert.deepEqual(entries[0], {action: "preview", flag: false, https: null, clean: true, leak: false});
  return {...result, entries};
 };
 const local = "http://127.0.0.1:7890";
 const shipped = await run("proxy", local+"/");
 assert.deepEqual(shipped.entries[1], {action: "submit", flag: true, https: local, clean: true, leak: false});
 assert.notEqual(shipped.exit, 0); // Fake response deliberately has no final image.
 const direct = await run("direct", "http://named-or-remote.invalid:1234");
 assert.deepEqual(direct.entries[1], {action: "submit", flag: false, https: null, clean: true, leak: false});
 const cancelled = await run("cancel", local);
 assert.equal(cancelled.exit, 0); assert.equal(cancelled.entries.length, 1);
 for (const bad of ["http://username:fixture@127.0.0.1:7890", "http://localhost:7890", "http://127.0.0.1:7890/proxy",
   "http://127.0.0.1:65536", "https://127.0.0.1:7890", ""]) {
  const refused = await run("proxy", bad);
  assert.equal(refused.entries.length, 1); assert.notEqual(refused.exit, 0);
 }
 await assert.rejects(access(join(dir, "qx-novel-operator-v08.sqlite")));
});

test("V5 reference consent binds sanitized bytes; wrong files, insufficient reserve and replay do not send", async t => {
 const ref = image(1024, 1536), plain = previewNovelArt(v5);
 const draft = {...v5, referenceSha256: sha(referencePng(ref))};
 const reviewed = previewNovelArt(draft);
 assert.notEqual(reviewed.requestHash, plain.requestHash);
 assert.equal(reviewed.referenceExtraAnlas, 5);
 assert.throws(() => previewNovelArt({...example, referenceSha256: draft.referenceSha256}), /invalid-novel-draft/);
 let received = 0;
 const server = createServer(async(req, res) => {
  const bits = []; for await(const bytes of req)bits.push(bytes);
  const body = JSON.parse(Buffer.concat(bits).toString());
  received++;
  assert.equal(req.url, "/ai/generate-image-stream");
  assert.deepEqual(body.parameters.director_reference_images, [ref.toString("base64")]);
  assert.equal(body.parameters.director_reference_descriptions[0].caption.base_caption, "character");
  assert.deepEqual(body.parameters.director_reference_strength_values, [0.6]);
  res.writeHead(200, SSE).end(final(image()));
 });
 await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
 t.after(() => new Promise(resolve => server.close(resolve)));
 const store = openNovelArt(":memory:", {enabled: true, limits, mode: "fixture", transport: (url, opts) => {
  assert.equal(url, NOVEL_STREAM_URL);
  return fetch("http://127.0.0.1:"+server.address().port+"/ai/generate-image-stream", opts);
 }});
 t.after(() => store.close());
 assert.throws(() => store.grant(s, draft, approved(draft, 5)), /owner-confirmation-required/);
 const grant = store.grant(s, draft, approved(draft, 6));
 await assert.rejects(store.run(s, grant.id, draft, {reference: image(1536, 1024)}), /reference-digest-mismatch/);
 assert.equal(received, 0);
 assert.equal((await store.run(s, grant.id, draft, {reference: ref})).state, "fixture");
 await assert.rejects(store.run(s, grant.id, draft, {reference: ref}), /grant-used-or-expired/);
 assert.equal(received, 1);
});

if (process.platform === "win32" && process.env.QX_TEST_NOVEL_WINDOWS === "1")
test("Windows operator reviews one explicit reference before any credential access", async t => {
 const {writeFileSync} = await import("node:fs");
 const {execFileSync} = await import("node:child_process");
 const {fileURLToPath} = await import("node:url");
 const root = mkdtempSync(join(tmpdir(), "qx-ref-preview-"));
 t.after(() => rmSync(root, {recursive: true, force: true}));
 const ref = join(root, "reference.png");
 const envelope = join(root, "draft.json");
 const png = image(1024, 1536);
 writeFileSync(ref, png);
 writeFileSync(envelope, JSON.stringify({draft: v5, requestHash: previewNovelArt(v5).requestHash, requestId: "e1b9957f-6edc-42b6-9651-b6c6dce018c5"}));
 const preview = () => execFileSync("pwsh.exe", ["-NoProfile", "-File", fileURLToPath(new URL("./Invoke-NovelArt.ps1", import.meta.url)),
  "-NodePath", process.execPath, "-DraftFile", envelope, "-ReferenceFile", ref, "-PreviewOnly"], {encoding: "utf8", windowsHide: true, timeout: 20000, stdio: "pipe"});
 const result = preview();
 assert.match(result, /ImageAnlas/);
 assert.match(result, new RegExp(sha(png)));
 writeFileSync(ref, image(832, 1216));
 assert.throws(preview, error => error.status === 41 && /1024.1536/u.test(error.stderr) && !/ImageAnlas/.test(error.stdout));
});
