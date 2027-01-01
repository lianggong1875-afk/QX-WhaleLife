/** 导出单张已审核绘画回执到本机绝对目录的操作员工具；不消耗令牌也不调外部接口，强制校验确认口令并剥离 PNG 注释元数据，依赖 novel-protocol.mjs。 */
// Operator exports a single *existing* receipt. No token, provider call, chat
// context or prompt is required. Images retain pixel data but not PNG comments.
import {lstatSync, mkdirSync, writeFileSync, readFileSync} from "node:fs";
import {isAbsolute, dirname, resolve, join} from "node:path";
import {inspectNovelPng, sha, supportedNovelModel} from "./novel-protocol.mjs";
const check = ok => {if (!ok)throw Error("invalid-gallery-export");};
function parentPath(path) {
  check(typeof path === "string" && isAbsolute(path) && !/^[/\\]{2}/u.test(path));
  const root = resolve(path);
  for (let p = root;; p = dirname(p)) {
    const info = lstatSync(p);
    check(!info.isSymbolicLink() && info.isDirectory());
    if (p === dirname(p))return root;
  }
}
function writeOnce(file, bytes) {
  try {writeFileSync(file, bytes, {flag: "wx", mode: 0o600, flush: true});}
  catch (e) {if (e.code !== "EEXIST")throw e;}
  const info = lstatSync(file);
  check(info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && info.size === bytes.length && readFileSync(file).equals(bytes));
}
export function exportGalleryArt(store, scope, {requestId, directory, confirmation}) {
  check(confirmation === "EXPORT_ONE_REVIEWED_IMAGE");
  const result = store.status(scope, requestId), image = store.readArt(scope, requestId);
  check(result && image && image.sha256 === result.imageSha256 && sha(image.data) === image.sha256 &&
    supportedNovelModel(result.model));
  const fixture = result.state === "fixture" && image.source === "local-transport-fixture";
  check(fixture || result.state === "provider-image" && image.source === "novelai-provider");
  const {bytes, width, height} = inspectNovelPng(image.data, {stripMetadata: true});
  const sha256 = sha(bytes), name = "art-"+sha256+".png";
  const metadata = Buffer.from(JSON.stringify({schema: "qx-art/1", sha256,
    source: fixture ? "本地传输夹具（非真实出图）" : "NovelAI 服务回执", model: result.model,
    parameters: {width, height}, collection: fixture ? "draft" : "ordinary"}));
  const dir = join(parentPath(directory), "qx-art-"+sha256);
  try {mkdirSync(dir, {mode: 0o700});} catch (e) {if (e.code !== "EEXIST")throw e;}
  parentPath(dir);
  // Sidecar first: on interruption no stray PNG with unverifiable provenance.
  // Repeating the same operation only verifies existing, byte-identical files.
  writeOnce(join(dir, name+".qx-art.json"), metadata);
  writeOnce(join(dir, name), bytes);
  return {name, sha256, source: image.source, fixture, bytes: bytes.length, imported: false};
}
