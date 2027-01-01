/** 资产导入严格格式校验、敏感路径/凭据过滤与媒体魔数检测；不负责渲染或路径解析，供选择器与本机 CLI 共用并依赖 gallery-media.mjs。 */
// Strict intake, never a renderer or a path resolver. Shared by picker and local CLI.
import {createHash} from 'node:crypto';
import {crc32, inflateSync} from 'node:zlib';
import {dimensions, audioOK} from './gallery-media.mjs';

export const MiB = 1024*1024, maxFile = 64*MiB, maxBatch = 1024*MiB, maxCount = 20000;
export const sha = x => createHash('sha256').update(x).digest('hex');
export const okHash = x => typeof x === 'string' && /^[a-f0-9]{64}$/u.test(x);
export class IntakeError extends Error {
  constructor(code) {super(code); this.code = code;}
}
export function reject(code) {throw new IntakeError(code);}
export const assetReadProblem = error => error instanceof IntakeError &&
  ['inactive-asset', 'read-size', 'corrupt-object'].includes(error.code) ? error.code : null;
const blockDir = /(?:^|[.\s_-])(?:env|credentials?|auth|secrets?|session(?:s|id)?|sessdata|skey|bili[_-]?jct|access[_-]?hash|browser|cookies?|api[_ -]?keys?|(?:refresh|access|session)?[_ -]?tokens?|passwords?|passwd|locks?|tmp|temp|cache(?:s)?|cached|logs?|node_modules|dist|bin|target|debug|trace|trash|backups?|credentialstore|credentialsmanager|oauth|private[_ -]?key|vault|ldb|historycache|profiles?cache|qx-assets)(?:[.\s_-]|$)|(?:帐号令牌|账号令牌|密钥|凭据|口令|缓存|调试日志|临时文件)/iu;
// A file you wrote (for example 目标/target.md or 备份-2025.md) is not a build
// cache just because of its leaf name. Directory components still use the
// stricter exclusion list above.
const blockLeaf = /(?:^|[.\s_-])(?:env|credentials?|auth|secrets?|session(?:s|id)?|sessdata|skey|bili[_-]?jct|access[_-]?hash|browser|cookies?|api[_ -]?keys?|(?:refresh|access|session)?[_ -]?tokens?|passwords?|passwd|credentialstore|credentialsmanager|oauth|private[_ -]?key|vault|historycache|profiles?cache|qx-assets)(?:[.\s_-]|$)|(?:帐号令牌|账号令牌|密钥|凭据|口令|调试日志|临时文件)/iu;
const winUnsafe = /^(?:con|aux|prn|nul|conin\$|conout\$|com[0-9]|lpt[0-9])(?:\.|$)|[<>:"\\|?*/\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|[ .]$/iu;
const secretText = /(?:-----BEGIN [^\r\n]{0,32}PRIVATE KEY-----|(?:api[_ -]?key|access[_ -]?key|authorization|sessdata|bili[_-]?jct|skey|access[_-]?hash|[?&](?:sig|signature|key|auth)|secret(?:s)?|token(?:value|[_-]?raw)?|password|passwd|cookie|session[_ -]?id|密钥|密码|口令|令牌)[\t ]*(?:["'][\t ]*)?[:：=][\t ]*["']?[^\s"',}\]]+|\bbearer\s+[a-z0-9_./+=-]+|\b(?:sk-(?:proj-|live-)?|github_pat_|gh[pousr]_)[A-Za-z0-9_-]{8,}|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}|https?:\/\/[^\s/:@]+:[^\s/]+@|(?:^|\n)[ \t\r]*(?:system prompt|system message|tool log|调试日志|工具日志|系统提示词|内部推理)\s*[:：]|<think(?:ing)?>)/iu;
export function safeName(name) {
  if (typeof name !== 'string' || !name || name.length>4096 || !name.isWellFormed())reject('invalid-name');
  const parts = name.replaceAll('\\', '/').split('/');
  if (parts.length>96)reject('invalid-name');
  for (const [i, component] of parts.entries()) {
    const s = component.normalize('NFKC');
    if (!s || s.length>255 || s.startsWith('.') || /\p{Cf}/u.test(s) || winUnsafe.test(s))reject('invalid-name');
    // 逐级拦截凭据、缓存与敏感路径片段，防止私密密钥或系统目录混入导入批次。
    if ((i === parts.length-1 ? blockLeaf : blockDir).test(s) || secretText.test(s))reject('excluded-path');
  }
  return parts.join('/');
}
const sensitiveKey = /(?:credential|(?:api|private|access|signing|secret|master|client|encryption|service|auth)key|password|passwd|secret|cookie|session(?:id|key|ticket|s)?$|token|sessdata|bilijct|^skey$|accesshash|accounts?$|inboxallow|^accessrights$|^capabilities$|runcommand|allowexec|workspaceaccess|signature|workspacepermission|turnprompt|wechat|^qq|desktopenabled|computerenabled|allowlist|partnercontact|^permissions?$|accessticket|accountid|webhook|autostart|accesscode|permitshell|execcommand|systeminstruction|authorization|authentication|oauth|auth$|apikey|headers?|bearer|csrf|setcookie|refreshkey|webhook|signedurl|presigned|refreshticket|skypeticket|authticket|idjwt|^jwt$|chainofthought|reasoning|hiddenthought|hiddenreason|(?:system|developer)prompt|toolcalls|requestbody|rawoutput|内部推理|密钥|口令|凭证|凭据|令牌|密码)/iu;
export const privateKey = k => sensitiveKey.test(k.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '')) ||
  ['__proto__', 'prototype', 'constructor'].includes(k);
export const risky = s => secretText.test(s) || s.includes('\x00');
const allowConfig = /^(?:locale|language|timeZone|theme|roomName|worldName|displayName|avatarName|nickname|wakeHour|wakeTime|wakeMinute|volume|fontSize|ambientVolume|quietHours|reviewTime|dailyBudget|coldHours|memoryTurns|selfMaxChars|wikiCatalogMaxChars|cottageEnabled|running|started|resumeAt|colorScheme|lightMode|version)$/iu;
const configName = /(?:^|[._ -])(?:settings?|config(?:uration)?|preferences?|plugins?|配置|设置)(?:[. _-]|$)/iu;
const isConfigName = name => configName.test(name.split('/').at(-1));
const extensions = new Map(Object.entries({
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', flac: 'audio/flac', m4a: 'audio/mp4', webm: 'audio/webm',
  md: 'text/markdown', markdown: 'text/markdown', txt: 'text/plain', json: 'application/json',
  jsonl: 'application/x-ndjson', ndjson: 'application/x-ndjson', db: 'sqlite', sqlite: 'sqlite', sqlite3: 'sqlite'
}));
export function fileFormat(name) {
  const mime = extensions.get(name.split('/').at(-1).match(/\.([a-z0-9]+)$/iu)?.[1].toLowerCase());
  if (!mime)reject('unsupported-file');
  return mime;
}
export function cleanJSON(line, kind) {
  if (kind === 'sqlite-text' && Buffer.byteLength(line)>16*MiB)reject('text-too-large');
  let changed = false, n = 0, parsed;
  try {
    parsed = JSON.parse(line, function(key, v, ctx) {
      if (++n>400000)reject('too-many-fields');
      if (privateKey(key) || risky(key) || (typeof v === 'string' && risky(v))) {
        changed = true; return undefined;
      }
      // Preserve large identifiers and decimal precision even in a sanitized object.
      if (typeof v === 'number' && ctx.source && String(v) !== ctx.source)return JSON.rawJSON(ctx.source);
      return v;
    });
  } catch (e) {
    // SQLite 的普通笔记也可能以 [待办] 开头；解析后的过滤错误不能退回原文。
    if (kind === 'sqlite-text' && e instanceof SyntaxError)return {text: line, changed: false};
    if (e instanceof IntakeError)throw e;
    reject('invalid-json');
  }
  if (parsed === undefined)reject('sensitive-text');
  if (kind === 'config') {
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object')reject('excluded-config');
    parsed = Object.fromEntries(Object.entries(parsed).filter(([k, v]) =>
      allowConfig.test(k) && (typeof v === 'boolean' || Number.isFinite(v) || typeof v === 'string' && v.length <= 120)));
    if (!Object.keys(parsed).length)reject('excluded-config');
    changed = true;
  }
  if (changed && parsed && typeof parsed === 'object' && !Object.keys(parsed).length)reject('sensitive-text');
  try {
    // Re-encode all structured inputs: discarded duplicate keys and escaped secrets
    // must not survive in an unused copy of the original byte stream.
    return {text: JSON.stringify(parsed), changed};
  } catch {reject('invalid-json');}
}
const worldHistory = /(?:^|\/)(?:life\/wakes\.jsonl|activity\/\d{4}-\d\d-\d\d\.jsonl)$/iu;
const invalidText = /[\x00-\x08\x0b\x0c\x0e-\x1f]/u;
function historyLines(bytes, decoder) {
  // Only needed if an interrupted append split a UTF-8 code point.
  const lines = [];
  for (let i = 0; i <= bytes.length;) {
    if (lines.length >= 100000)reject('too-many-rows');
    let end = bytes.indexOf(10, i);
    if (end<0)end = bytes.length;
    try {lines.push(decoder.decode(bytes.subarray(i, end)));} catch {lines.push(null);}
    i = end+1;
  }
  return lines;
}
function cleanText(bytes, kind, name) {
  if (bytes.length>16*MiB)reject('text-too-large');
  const decoder = new TextDecoder('utf-8', {fatal: true});
  const history = kind === 'jsonl' && worldHistory.test(name);
  let str;
  try {str = decoder.decode(bytes);} catch {
    if (!history)reject('invalid-utf8');
  }
  if (str !== undefined && (!str.trim() || !history && invalidText.test(str)))reject('invalid-text');
  if (kind === 'text' || kind === 'markdown') {
    if (risky(str))reject('sensitive-text');
    return {bytes, warning: ''};
  }
  const lines = str === undefined ? historyLines(bytes, decoder) : kind === 'jsonl' ? str.split(/\r?\n/u, 100001) : [str];
  if (lines.length>100000)reject('too-many-rows');
  let removed = false, damaged = false;
  const normalized = lines.map(s => {
    if (s === null || history && invalidText.test(s)) {damaged = true; return '';}
    if (!s.trim())return ''; // preserve original JSONL line offsets
    let row;
    try {row = cleanJSON(s, kind);} catch (e) {
      if (!history || e.code !== 'invalid-json')throw e;
      damaged = true;
      return ''; // DSH keeps torn rows when appending later; never store their raw bytes.
    }
    removed ||= row.changed;
    return row.text;
  }).join('\n');
  if (damaged && !normalized.trim())reject('invalid-json');
  return {bytes: Buffer.from(normalized), warning: damaged ? 'recovered-jsonl' : removed ? 'filtered-fields' : ''};
}
function checkPNG(data) {
  let i = 8, pixels = false, metadata = 0;
  for (let n = 0; i+12 <= data.length && n<100000; n++) {
    const len = data.readUInt32BE(i), tag = data.toString('latin1', i+4, i+8), end = i+8+len;
    if (end+4>data.length || crc32(data.subarray(i+4, end)) !== data.readUInt32BE(end))reject('invalid-image');
    if (tag === 'IDAT' && len>0)pixels = true;
    if (tag === 'IEND' && len === 0 && end+4 === data.length && pixels)return;
    if (['iTXt', 'zTXt', 'tEXt'].includes(tag)) {
      if ((metadata += len)>4*MiB)reject('metadata-limit');
      if (secretText.test(data.toString('utf8', i+8, end)))reject('sensitive-media');
    }
    if (tag === 'zTXt' || tag === 'iTXt') {
      const body = data.subarray(i+8, end);
      let p = body.indexOf(0)+1;
      if (!p)reject('invalid-image');
      if (tag === 'zTXt' || body[p]) {
        if (tag === 'zTXt')p++;
        else {p += 2; for (let n = 0; n<2; n++) {p = body.indexOf(0, p)+1; if (!p)reject('invalid-image');}}
        let text; try {text = inflateSync(body.subarray(p), {maxOutputLength: MiB});} catch {reject('invalid-image');}
        if ((metadata += text.length)>4*MiB)reject('metadata-limit');
        if (risky(text.toString('utf8')))reject('sensitive-media');
      }
    }
    i = end+4;
  }
  reject('invalid-image');
}
function validAudio(b, mime) {
  if (b.length<16 || !audioOK(b, mime))return false;
  const at = (offset, text) => b.toString('latin1', offset, offset+text.length) === text;
  if (mime === 'audio/wav') {
    if (b.length<44 || b.readUInt32LE(4)+8 !== b.length)return false;
    let fmt = false, samples = false;
    for (let i = 12, n = 0; i+8 <= b.length && n<8192; n++) {
      const len = b.readUInt32LE(i+4), end = i+8+len;
      if (end>b.length)return false;
      if (at(i, 'fmt ')) {
        if (len<16 || !b.readUInt16LE(i+8) || !b.readUInt16LE(i+10) || !b.readUInt32LE(i+12))return false;
        fmt = true;
      }
      if (at(i, 'data') && len)samples = true;
      i = end+(len&1);
      if (i === b.length)return fmt && samples;
    }
    return false;
  }
  if (mime === 'audio/ogg')return b.length >= 28 && b[4] === 0 && 27+b[26]<b.length &&
    (at(27+b[26], 'OpusHead') || at(28+b[26], 'vorbis') || at(28+b[26], 'FLAC') || at(27+b[26], 'Speex   '));
  if (mime === 'audio/flac')return b.length>42 && (b[4]&127) === 0 && b.readUIntBE(5, 3) === 34;
  if (mime === 'audio/mpeg') {
    let i = 0;
    if (at(0, 'ID3')) {
      if (b[3]<2 || b[3]>4 || b.subarray(6, 10).some(x => x>127))return false;
      i = 10+b[6]*2097152+b[7]*16384+b[8]*128+b[9]+(b[3] === 4 && (b[5]&16) ? 10 : 0);
    }
    return b.length>i+4 && b[i] === 255 && (b[i+1]&224) === 224 &&
      (b[i+1]&24) !== 8 && (b[i+1]&6) !== 0 && (b[i+2]&240) !== 240 && (b[i+2]&12) !== 12;
  }
  if (mime === 'audio/mp4')return b.readUInt32BE(0) >= 12 && b.readUInt32BE(0)<b.length &&
    b.includes('moov') && b.includes('mdat') && b.includes('soun') && !b.includes('vide');
  if (mime === 'audio/webm') {
    const h = b.subarray(0, 65536);
    return h.includes('webm') && (h.includes('A_OPUS') || h.includes('A_VORBIS')) && !h.includes('V_VP');
  }
  return false;
}
function validateMedia(data, mime) {
  // Fast signature, geometry and boundary checks, NOT a general-purpose decoder.
  if (mime.startsWith('image/')) {
    const [w, h] = dimensions(data, mime) ?? [];
    if (!(w>0 && h>0 && w <= 16384 && h <= 16384 && w*h <= 25000000))reject('invalid-image');
    if (mime === 'image/png')checkPNG(data);
    if (mime === 'image/jpeg' && (data.at(-2) !== 255 || data.at(-1) !== 217 || !data.includes(Buffer.from([255, 218]))))reject('invalid-image');
    if (mime === 'image/webp' && data.readUInt32LE(4)+8 !== data.length)reject('invalid-image');
    if (mime === 'image/gif' && (data.at(-1) !== 59 || !data.includes(44, 13)))reject('invalid-image');
  } else if (!validAudio(data, mime))reject('invalid-audio');
  // Check obvious embedded credentials without converting the entire album to strings.
  for (let i = 0; i<data.length; i += 65536) {
    const block = data.toString('latin1', i, i+66048);
    if (/(?:api[_ -]?key|token|[?&](?:sig|key|auth)|access[_ -]?hash|authorization|sessdata|bili[_-]?jct|skey|password|cookie|bearer |secret|sk-|private key|gh[pousr]_|github_pat_)/iu.test(block)
      && secretText.test(block))reject('sensitive-media');
  }
}
export function acceptFile(input) {
  const name = safeName(input?.name), mime = fileFormat(name);
  if (mime === 'sqlite')reject('sqlite-use-local-cli');
  if (!(input.bytes instanceof Uint8Array) || !input.bytes.byteLength || input.bytes.byteLength>maxFile)reject('invalid-size');
  if (input.mime && input.mime !== mime)reject('mime-mismatch');
  const bytes = Buffer.from(input.bytes);
  if (mime.startsWith('image/') || mime.startsWith('audio/')) {
    validateMedia(bytes, mime);
    return {name, kind: mime.split('/')[0], mime, bytes, warning: ''};
  }
  let kind = 'json';
  if (mime === 'text/markdown') kind = 'markdown';
  else if (mime === 'text/plain') kind = 'text';
  else if (mime === 'application/x-ndjson') kind = 'jsonl';
  else if (mime === 'application/json' && isConfigName(name)) kind = 'config';
  return {name, kind, mime, ...cleanText(bytes, kind, name)};
}
