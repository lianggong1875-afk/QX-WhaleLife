/** 相册图片尺寸解析、音频容器魔数校验与原件字节读取；不负责元数据编辑或路由处理，依赖 gallery-meta.mjs 与 vault 原件接口。 */
import {check, hashOK} from './gallery-meta.mjs';

const MiB = 1024*1024;
const mime = {
  image: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'],
  audio: ['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/flac', 'audio/mp4', 'audio/webm'],
};
export function supported(row) {
  return row && hashOK(row.id) && hashOK(row.hash) && ['image', 'audio'].includes(row.kind)
    && mime[row.kind].includes(row.mime) && Number.isSafeInteger(row.size) && row.size>0 && row.size <= 64*MiB;
}
const at = (b, s, start = 0) => b.toString('latin1', start, start+s.length) === s;
function jpeg(b) {
  if (b[0] !== 255 || b[1] !== 216)return;
  for (let i = 2, n = 0; i+9<b.length && n++<2048;) {
    if (b[i++] !== 255)return;
    while (b[i] === 255)i++;
    const marker = b[i++];
    if (i+7>b.length || marker === 218 || marker === 217)return;
    const length = b.readUInt16BE(i);
    if (length<2 || i+length>b.length)return;
    if (marker >= 192 && marker <= 207 && ![196, 200, 204].includes(marker) && length >= 8)
      return [b.readUInt16BE(i+5), b.readUInt16BE(i+3)];
    i += length;
  }
}
export function dimensions(b, type) {
  if (type === 'image/png' && b.length >= 33 && at(b, '\x89PNG\r\n\x1a\n') && at(b, 'IHDR', 12) && b.readUInt32BE(8) === 13)
    return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (type === 'image/jpeg')return jpeg(b);
  if (type === 'image/gif' && b.length >= 13 && (at(b, 'GIF89a') || at(b, 'GIF87a')))
    return [b.readUInt16LE(6), b.readUInt16LE(8)];
  if (type === 'image/webp' && b.length >= 30 && at(b, 'RIFF') && at(b, 'WEBP', 8)) {
    if (at(b, 'VP8X', 12))return [1+b.readUIntLE(24, 3), 1+b.readUIntLE(27, 3)];
    if (at(b, 'VP8 ', 12) && at(b, '\x9d\x01\x2a', 23))
      return [b.readUInt16LE(26)&0x3fff, b.readUInt16LE(28)&0x3fff];
    if (at(b, 'VP8L', 12) && b[20] === 47)
      return [1+(b.readUInt16LE(21)&0x3fff), 1+((b.readUInt32LE(21)>>>14)&0x3fff)];
  }
}
export function audioOK(b, type) {
  switch (type) {
    case 'audio/wav': return at(b, 'RIFF') && at(b, 'WAVE', 8);
    case 'audio/mpeg': return at(b, 'ID3') || (b[0] === 255 && (b[1]&224) === 224);
    case 'audio/ogg': return at(b, 'OggS');
    case 'audio/flac': return at(b, 'fLaC');
    case 'audio/mp4': return at(b, 'ftyp', 4);
    case 'audio/webm': return at(b, '\x1a\x45\xdf\xa3');
    default: return false;
  }
}
// A signature and geometry gate, not a full decoder. The browser still has
// to decode this as media. No path accepted and no active content types.
export function original(vault, ref, id) {
  check(hashOK(ref) && hashOK(id));
  const row = vault.lookup(ref);
  check(supported(row) && row.hash === id, '作品已撤回或来源已变化。', 404);
  const data = vault.read(ref, 64*MiB);
  check(Buffer.isBuffer(data) && data.length === row.size, '素材校验失败。', 422);
  if (row.kind === 'image') {
    const [w, h] = dimensions(data, row.mime) ?? [];
    check(w>0 && h>0 && w <= 16384 && h <= 16384 && w*h <= 25_000_000, '图片格式无效或超过预览尺寸。', 422);
  } else check(audioOK(data, row.mime), '音频格式无效。', 422);
  return {mime: row.mime, data};
}
