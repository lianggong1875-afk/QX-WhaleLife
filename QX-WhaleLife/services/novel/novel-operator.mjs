/** NovelAI 绘画预览、提交、查态与导出的操作员 CLI；提交付费请求强制要求显式确认口令，依赖 novel-art.mjs、gallery-export.mjs 与 novel-protocol.mjs。 */
import {basename, isAbsolute} from 'node:path';
import {closeSync, existsSync, fstatSync, openSync, readSync, realpathSync} from 'node:fs';
import {openNovelArt, previewNovelArt} from './novel-art.mjs';
import {exportGalleryArt} from './gallery-export.mjs';
import {MAX_NOVEL_JOB_BYTES, referencePng, sha} from './novel-protocol.mjs';

const actions = new Set(['reference', 'preview', 'status', 'image', 'submit', 'export']);
const [action, dbPath, ...rest] = process.argv.slice(2);
const reject = () => {throw Error('invalid-operator-input');};
function readReference(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || path.startsWith('\\\\') || realpathSync(path) !== path)reject();
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size>8*1024*1024 || stat.size<24)reject();
    const bytes = Buffer.alloc(stat.size+1);
    let n = 0, read;
    while (n<bytes.length && (read = readSync(fd, bytes, n, bytes.length-n, null))>0)n += read;
    if (n !== stat.size)reject();
    return referencePng(bytes.subarray(0, n));
  } finally {closeSync(fd);}
}
try {
  if (!actions.has(action) || rest.length || (['reference', 'preview'].includes(action) && dbPath) || (!['reference', 'preview'].includes(action) && (!dbPath || !isAbsolute(dbPath) || basename(dbPath) !== 'qx-novel-operator-v08.sqlite')) || (['status', 'image', 'export'].includes(action) && !existsSync(dbPath)))reject();
  // Explicit operator stdin, not inherited WhaleLife environment or chat/model input.
  // Bound input before JSON parsing; never print the input, exception text, or credentials.
  let size = 0; const chunks = [];
  for await(const data of process.stdin) {
    size += data.length; if (size>MAX_NOVEL_JOB_BYTES)reject(); chunks.push(data);
  }
  const x = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!x || typeof x !== 'object' || Array.isArray(x))reject();
  let out, image;
  if (action === 'reference') {out = {sha256: sha(readReference(x.path)), extraAnlas: 5};}
  else if (action === 'preview') {
    const p = previewNovelArt(x);
    out = {model: p.model, width: p.width, height: p.height, input: p.input, negative: p.negative, characters: p.characters, steps: p.steps,
      endpoint: p.url, streaming: p.streaming, seed: x.seed, requestHash: p.requestHash, generationCount: 1, referenceExtraAnlas: p.referenceExtraAnlas, billing: 'not-observed'};
  } else {
    if (typeof x.requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(x.requestId))reject();
    const scope = {kind: 'private', id: x.scope};
    const enabled = action === 'submit';
    if (action === 'export' && Object.keys(x).some(k => !['scope', 'requestId', 'directory', 'confirmation'].includes(k)))reject();
    if (enabled && (x.confirmation !== 'PAY_ONE_REVIEWED_NOVELAI_REQUEST' || typeof x.token !== 'string'))reject();
    const store = openNovelArt(dbPath, {enabled, limits: x.limits, getApiKey: () => x.token});
    try {
      if (action === 'status')out = {row: store.status(scope, x.requestId)};
      else if (action === 'export')out = exportGalleryArt(store, scope, x);
      else if (action === 'image') {image = store.readArt(scope, x.requestId); if (!image)reject();}
      else {
        const reference = x.referenceFile === undefined ? undefined : readReference(x.referenceFile);
        if (x.draft.referenceSha256 !== (reference && sha(reference)))reject();
        const grant = store.grant(scope, x.draft, {approved: true, acceptMaximumCharge: true, requestHash: x.requestHash,
          estimateUnits: x.estimateUnits, requestId: x.requestId});
        out = {row: grant.state === 'approved' ? await store.run(scope, grant.id, x.draft, {reference}) : grant};
      }
    } finally {store.close();}
  }
  process.stdout.write(image?.data ?? (JSON.stringify(out)+'\n'));
} catch {
  process.stderr.write('NovelAI operator request refused or not confirmed. No automatic retry.\n');
  process.exitCode = 2;
}
