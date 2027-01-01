/** NovelAI 绘图草稿校验、请求体序列化、ZIP 归档解包与 PNG 完整性/元数据剥离纯协议模块；不发起网络请求也不写盘。 */
import {crc32, inflateRawSync, inflateSync} from "node:zlib";
import {createHash, randomInt, randomUUID} from "node:crypto";
const V5_MODELS = new Set(["nai-diffusion-5-full", "nai-diffusion-5-curated"]);
const MODELS = new Set(["nai-diffusion-4-5-full", "nai-diffusion-4-5-curated", ...V5_MODELS]);
export const supportedNovelModel = model => MODELS.has(model);
export const NOVEL_URL = "https://image.novelai.net/ai/generate-image";
export const NOVEL_STREAM_URL = NOVEL_URL+"-stream";
// A UTF-8 job includes all captions plus a small consent/receipt envelope. Field limits remain separate.
export const MAX_NOVEL_JOB_BYTES = 64*1024;
const layouts = Object.freeze({portrait: [832, 1216], square: [1024, 1024], landscape: [1216, 832]});
export const sha = v => createHash("sha256").update(v).digest("hex");
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const invalid = () => {throw Error("invalid-novel-draft");};
function text(s, limit, optional = false) {
 if (optional && s === undefined)return "";
 if (typeof s !== "string" || (!optional && !s.trim()) || s.length>limit || /[\p{Cc}\p{Cf}]/u.test(s))invalid();
 return s.trim();
}
function tags(value) {
 if (value === undefined)return [];
 if (!Array.isArray(value) || value.length>24)invalid();
 return value.map(v => text(v, 100));
}
export function previewNovelArt(draft) {
 if (!draft || Array.isArray(draft) || typeof draft !== "object" ||
   Object.keys(draft).some(k => !["model", "layout", "seed", "prompt", "negativePrompt", "styleTags", "characterTags", "characters", "referenceSha256"].includes(k)))invalid();
 const model = draft.model ?? "nai-diffusion-4-5-full", layout = draft.layout ?? "portrait";
 if (!supportedNovelModel(model) || typeof layout !== "string" || !own(layouts, layout) || !Number.isInteger(draft.seed) || draft.seed<0 || draft.seed>0xffffffff)invalid();
 const prompt = [text(draft.prompt, 2400), ...tags(draft.styleTags), ...tags(draft.characterTags)].join(", ");
 if (prompt.length>4000)invalid();
 const negative = text(draft.negativePrompt, 1200, true), [width, height] = layouts[layout];
 const characters = draft.characters ?? [];
 if (!Array.isArray(characters) || characters.length>4)invalid();
 const captions = characters.map((value, i) => {
  const prompt = text(value, 1800);
  return {prompt, uc: "", center: {x: Math.round((i+1)/(characters.length+1)*100)/100, y: .5}, enabled: true};
 });
 const caption = (base, negative) => ({base_caption: base, char_captions: captions.map(x => ({char_caption: negative ? "" : x.prompt, centers: [x.center]}))});
 const body = {input: prompt, model, action: "generate", parameters: {
  params_version: 3, width, height, scale: 5, sampler: "k_euler_ancestral", steps: 23, seed: draft.seed, n_samples: 1,
  ucPreset: 0, qualityToggle: false, autoSmea: false, dynamic_thresholding: false, legacy: false, image_format: "png",
  cfg_rescale: 0, noise_schedule: "karras", use_coords: false, legacy_uc: false, negative_prompt: negative, uc: negative,
  characterPrompts: captions, v4_prompt: {caption: caption(prompt), use_order: true, use_coords: captions.length>0},
  v4_negative_prompt: {caption: caption(negative, true), use_order: false, use_coords: false, legacy_uc: false},
 }};
 const streaming = V5_MODELS.has(model);
 // Separate V5's documented SSE request from the existing V4.5 ZIP format.
 if (streaming) {
  delete body.parameters.uc;
  Object.assign(body.parameters, {params_version: 4, ucPreset: 4, stream: "sse", straight_alpha: true,
    prefer_brownian: true, deliberate_euler_ancestral_bug: false});
 }
 const referenceSha256 = draft.referenceSha256;
 if (referenceSha256 !== undefined && (!streaming || typeof referenceSha256 !== "string" || !/^[a-f0-9]{64}$/u.test(referenceSha256)))invalid();
 const serialized = JSON.stringify(body);
 return Object.freeze({model, width, height, input: prompt, negative, characters: captions.map(x => x.prompt), steps: body.parameters.steps,
  url: streaming ? NOVEL_STREAM_URL : NOVEL_URL, streaming, serialized, requestHash: sha(referenceSha256 ? JSON.stringify([serialized, "character-reference-v1", referenceSha256]) : serialized),
  referenceSha256, referenceExtraAnlas: referenceSha256 ? 5 : 0, generationCount: 1});
}
// The approved digest binds the sanitized bytes, not a mutable local path.
export function referencePng(bytes) {
 if (!Buffer.isBuffer(bytes) || bytes.length>8*1024*1024 || bytes.length<24)invalid();
 const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
 if (!["1024x1536", "1536x1024", "1472x1472"].includes(width+"x"+height))invalid();
 return inspectNovelPng(bytes, {width, height, stripMetadata: true}).bytes;
}
export function novelWireBody(preview, reference) {
 if (!preview.referenceSha256) {if (reference !== undefined)invalid(); return preview.serialized;}
 const png = referencePng(reference);
 if (sha(png) !== preview.referenceSha256)throw Error("reference-digest-mismatch");
 const body = JSON.parse(preview.serialized);
 Object.assign(body.parameters, {
  director_reference_images: [png.toString("base64")],
  director_reference_descriptions: [{caption: {base_caption: "character", char_captions: []}, legacy_uc: false}],
  director_reference_information_extracted: [1],
  director_reference_strength_values: [0.6],
  director_reference_secondary_strength_values: [0],
 });
 return JSON.stringify(body);
}
// A local, explicit preview command. Do not expand old DSH library references.
export function parseNovelDraftAsk(input) {
 const match = typeof input === "string" && input.trim().match(/^(?:用[ \t]*)?novelai[ \t]*(?:出图草案|草案|画图|画一张图?)[ \t]*(横图|方图|竖图)?[ \t]*[:：]([\s\S]*)$/iu);
 if (!match)return null;
 return {kind: "novel-draft", prompt: match[2].trim(), layout: match[1] === "横图" ? "landscape" : match[1] === "方图" ? "square" : "portrait"};
}
export function parseNovelResultAsk(input) {
 const match = typeof input === "string" && input.trim().match(/^(?:用[ \t]*)?novelai[ \t]*(?:看图|查看作品)[ \t]*[:：][ \t]*([\s\S]*)$/iu);
 if (!match)return null;
 const result = match[1].match(/^art=([a-f0-9]{64})\.([a-f0-9]{64})$/u);
 return {kind: "novel-result", artwork: result ? {id: result[1], ref: result[2]} : null};
}
export function prepareNovelChatDraft({prompt, layout, characters}) {
 const draft = {model: "nai-diffusion-5-full", layout, seed: randomInt(0x100000000), prompt, ...(characters ? {characters} : {})};
 const reviewed = previewNovelArt(draft);
 const envelope = {draft, requestHash: reviewed.requestHash, requestId: randomUUID()};
 return {envelope, width: reviewed.width, height: reviewed.height};
}
export const MAX_ARCHIVE = 16*1024*1024;
const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const invalidImage = () => {throw Error("invalid-provider-image");};
function assert(ok) {if (!ok)invalidImage();}
export function extractNovelPng(buf, {width, height} = {}) {
 // Central directory/local-header cross check. Never extract to disk. No paths, aliases,
 // encrypted archives, ZIP64 or multiple files. CRC and decompression size are verified.
 assert((Buffer.isBuffer(buf) || buf instanceof Uint8Array) && buf.byteLength <= MAX_ARCHIVE);
 const z = Buffer.from(buf); assert(z.length >= 98);
 const eoc = z.length-22; assert(z.readUInt32LE(eoc) === 0x06054b50 && z.readUInt16LE(eoc+20) === 0);
 assert(z.readUInt16LE(eoc+4) === 0 && z.readUInt16LE(eoc+6) === 0 && z.readUInt16LE(eoc+8) === 1 && z.readUInt16LE(eoc+10) === 1);
 const cSize = z.readUInt32LE(eoc+12), c = z.readUInt32LE(eoc+16);
 assert(c >= 30 && cSize >= 46 && c+cSize === eoc && z.readUInt32LE(c) === 0x02014b50);
 const flags = z.readUInt16LE(c+8), method = z.readUInt16LE(c+10), expectedCrc = z.readUInt32LE(c+16);
 const packed = z.readUInt32LE(c+20), size = z.readUInt32LE(c+24), nameSize = z.readUInt16LE(c+28);
 const extra = z.readUInt16LE(c+30), comment = z.readUInt16LE(c+32), disk = z.readUInt16LE(c+34);
 assert((flags&~0x808) === 0 && (method === 0 || method === 8) && packed>0 && size >= 45 && size <= MAX_ARCHIVE && disk === 0 && z.readUInt32LE(c+42) === 0);
 assert(nameSize >= 5 && nameSize <= 120 && 46+nameSize+extra+comment === cSize);
 const name = z.subarray(c+46, c+46+nameSize);
 assert(/^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.png$/u.test(name.toString("utf8")) && z.readUInt32LE(0) === 0x04034b50);
 assert(z.readUInt16LE(6) === flags && z.readUInt16LE(8) === method && z.readUInt16LE(26) === nameSize && z.subarray(30, 30+nameSize).equals(name));
 const data = 30+nameSize+z.readUInt16LE(28), end = data+packed;
 assert(end <= c);
 if (!(flags&8)) {
  assert(end === c && z.readUInt32LE(14) === expectedCrc && z.readUInt32LE(18) === packed && z.readUInt32LE(22) === size);
 } else {
  const p = c-end === 16 && z.readUInt32LE(end) === 0x08074b50 ? end+4 : end;
  assert(c-p === 12 && z.readUInt32LE(p) === expectedCrc && z.readUInt32LE(p+4) === packed && z.readUInt32LE(p+8) === size);
 }
 let image;
 try {image = method === 8 ? inflateRawSync(z.subarray(data, end), {maxOutputLength: size}) : z.subarray(data, end);} catch {invalidImage();}
 assert(image.length === size && crc32(image) === expectedCrc);
 return validateNovelPng(image, {width, height});
}
const colorLayouts = {0: [1, 1, 2, 4, 8, 16], 2: [3, 8, 16], 3: [1, 1, 2, 4, 8], 4: [2, 8, 16], 6: [4, 8, 16]};
const adam7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
function checkScanlines(chunks, w, h, bitsPerPixel, interlace) {
 const passes = [];
 let expected = 0;
 for (const [x, y, dx, dy] of interlace ? adam7 : [[0, 0, 1, 1]]) {
  const width = Math.ceil((w-x)/dx), height = Math.ceil((h-y)/dy);
  if (width<1 || height<1)continue;
  const rowBytes = Math.ceil(width*bitsPerPixel/8)+1; // one filter byte per scanline
  passes.push([height, rowBytes]); expected += height*rowBytes;
 }
 const compressed = Buffer.concat(chunks);
 let decoded;
 try {decoded = inflateSync(compressed, {maxOutputLength: expected, info: true});} catch {invalidImage();}
 assert(decoded.buffer.length === expected && decoded.engine.bytesWritten === compressed.length);
 let at = 0;
 for (const [rows, rowBytes] of passes)for (let i = 0; i<rows; i++, at += rowBytes)
  assert(decoded.buffer[at] <= 4);
}
const keptPngChunks = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND", "sRGB", "gAMA", "cHRM"]);
export function inspectNovelPng(image, {width, height, stripMetadata = false} = {}) {
 assert(Buffer.isBuffer(image) && image.length >= 45 && image.length <= MAX_ARCHIVE && image.subarray(0, 8).equals(PNG));
 const idat = [], kept = stripMetadata ? [image.subarray(0, 8)] : null;
 let w, h, bits, color, channels, interlace, hasPalette = false, cursor = 8, seenEnd = false;
 while (cursor+12 <= image.length) {
  const n = image.readUInt32BE(cursor), next = cursor+12+n;
  assert(next <= image.length && crc32(image.subarray(cursor+4, next-4)) === image.readUInt32BE(next-4));
  const type = image.toString("latin1", cursor+4, cursor+8), start = cursor+8;
  if (kept && keptPngChunks.has(type))kept.push(image.subarray(cursor, next));
  if (cursor === 8) {
   assert(type === "IHDR" && n === 13);
   w = image.readUInt32BE(start); h = image.readUInt32BE(start+4);
   assert(w>0 && h>0 && w*h <= 2097152 && (width === undefined || width === w) && (height === undefined || height === h));
   bits = image[start+8]; color = image[start+9]; interlace = image[start+12];
   const layout = colorLayouts[color];
   assert(layout?.slice(1).includes(bits) && image[start+10] === 0 && image[start+11] === 0 && interlace <= 1);
   channels = layout[0];
  } else if (type === "PLTE") {
   assert(!hasPalette && !idat.length && n >= 3 && n <= 768 && n%3 === 0 && (color !== 3 || n/3 <= 2**bits));
   hasPalette = true;
  } else if (type === "IDAT") {
   assert(color !== 3 || hasPalette);
   idat.push(image.subarray(start, next-4));
  } else if (type === "IEND") {
   assert(n === 0 && next === image.length); seenEnd = true; break;
  } else assert(/^[a-z][A-Za-z]{3}$/u.test(type));
  cursor = next;
 }
 assert(idat.length && seenEnd);
 checkScanlines(idat, w, h, bits*channels, interlace);
 return {bytes: kept ? Buffer.concat(kept) : Buffer.from(image), width: w, height: h};
}
export const validateNovelPng = (image, expected) => inspectNovelPng(image, expected).bytes;
