/** 隔离搬家试验（move）的命令行入口，串联预览、审核、建隔离目标、导入与撤回；所有写操作均要求显式确认口令，依赖 ledger.mjs 与 trial-gate.mjs。 */
import {writeFileSync, lstatSync, realpathSync, openSync, fstatSync, readFileSync, closeSync, constants} from "node:fs";
import {resolve, isAbsolute} from "node:path";
import {previewBundle, buildReview, createTrialTarget, importReviewed, setProjectionPaused, trialStatus, retractBatch, archiveSearch} from "./ledger.mjs";
import {makeWorldReviewCandidate} from "../migration/dry-run.mjs";
import {installTrialBinding, trialPaths} from "./trial-gate.mjs";
const fail = code => {throw Error(code);};
function read(path, max) {
 if (typeof path !== "string" || !isAbsolute(path) || resolve(path) !== path)fail("absolute-file-required");
 const actual = realpathSync(path);
 if (process.platform === "win32" ? actual.toLowerCase() !== path.toLowerCase() : actual !== path)fail("linked-file-refused");
 const st = lstatSync(path);
 if (!st.isFile() || st.nlink !== 1 || st.size>max)fail("invalid-file-size-or-type");
 const fd = openSync(path, constants.O_RDONLY|(process.platform === "win32" ? 0 : constants.O_NOFOLLOW ?? 0));
 try {
  const f = fstatSync(fd);
  // 打开后复核 fd 的 inode/dev/size，防止 lstat 到 open 期间文件被掉包。
  if (f.ino !== st.ino || f.dev !== st.dev || f.size !== st.size || f.nlink !== 1)fail("file-changed");
  return readFileSync(fd);
 } finally {closeSync(fd);}
}
const readJson = (path, max) => JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(read(path, max)));
function writeNew(path, value) {
 if (typeof path !== "string" || !isAbsolute(path) || resolve(path) !== path)fail("absolute-output-required");
 writeFileSync(path, JSON.stringify(value, null, 2)+"\n", {flag: "wx", mode: 0o600});
}
const [action, flag, specPath, ...extra] = process.argv.slice(2);
try {
 if (flag !== "--spec" || !specPath || extra.length)fail("usage");
 const spec = readJson(specPath, 32_000);
 if (!spec || typeof spec !== "object" || Array.isArray(spec))fail("invalid-spec");
 const needAuth = () => readJson(spec.authority, 128_000);
 const needBundle = () => read(spec.bundle, 2_000_000);
 const seal = () => readJson(spec.sealReceipt, 4000);
 const target = () => {const b = seal(); return {target: spec.target, ownerId: b.ownerId, sessionId: b.sessionId, seal: b.seal};};
 let out;
 if (action === "preview")out = previewBundle(needBundle(), needAuth());
 else if (action === "worldcandidate") {
  if (spec.confirm !== "USE_OFFLINE_WORLD_EXPORT_ONLY")fail("explicit-confirmation-required");
  const result = makeWorldReviewCandidate({snapshot: spec.snapshot, asOf: spec.asOf, source: spec.source, confirmedOfflineCopy: true});
  if (result.candidate) {
    if (typeof spec.output !== "string" || !isAbsolute(spec.output) || resolve(spec.output) !== spec.output)fail("absolute-output-required");
    writeFileSync(spec.output, JSON.stringify(result.candidate)+"\n", {flag: "wx", mode: 0o600});
  }
  out = {code: result.code, candidates: result.candidate ? 1 : 0, runnableImported: 0, inventory: result.inventory};
 } else if (action === "review") {
  const review = buildReview({jsonl: needBundle(), authority: needAuth(), include: spec.selected, reviewId: spec.reviewId});
  writeNew(spec.review, review); out = {reviewCreated: true, batchId: review.batchId, selected: review.include.length, previewOnly: true};
 } else if (action === "init") {
  if (spec.confirm !== "CREATE_EMPTY_ISOLATED_TRIAL")fail("explicit-confirmation-required");
  const authority = needAuth();
  const receipt = createTrialTarget({target: spec.target, ownerId: authority.ownerId, sessionId: authority.sessionId, sourceFiles: [spec.bundle, spec.authority, specPath].filter(Boolean)});
  // Adapter seal stays in owner's local receipt, not CLI stdout.
  writeNew(spec.sealReceipt, receipt); out = {initialized: true};
 } else if (action === "import") {
  if (spec.confirm !== "IMPORT_REVIEWED_BATCH_ONLY")fail("explicit-confirmation-required");
  out = importReviewed({...target(), jsonl: needBundle(), authority: needAuth(), review: readJson(spec.review, 80_000), confirmed: true,
    sourceFiles: [spec.bundle, spec.authority, spec.review, specPath]});
 } else if (action === "status")out = trialStatus(target());
 else if (action === "pauseprojection" || action === "resumeprojection") {
  const paused = action === "pauseprojection";
  if (spec.confirm !== (paused ? "PAUSE_ISOLATED_PROJECTION" : "RESUME_ISOLATED_PROJECTION"))fail("explicit-confirmation-required");
  out = setProjectionPaused({...target(), paused, expectedRevision: spec.expectedRevision, confirmed: true});
 } else if (action === "archive") {
  if (spec.confirm !== "SHOW_PRIVATE_ARCHIVE_ON_THIS_TERMINAL")fail("explicit-confirmation-required");
  out = archiveSearch({...target(), batches: spec.batches, query: spec.query, limit: spec.limit ?? 5});
 } else if (action === "activate") {
  if (spec.confirm !== "ATTACH_TO_ISOLATED_LOOPBACK_TRIAL")fail("explicit-confirmation-required");
  const binding = target(), paths = trialPaths(spec.nativeData);
  if (paths.target !== binding.target)fail("trial-ledger-must-match-native-root");
  const status = trialStatus(binding);
  if (!Array.isArray(spec.batches) || spec.batches.some(id => !status.batches.some(b => b.batchId === id)))fail("unverified-batch");
  out = installTrialBinding(spec.nativeData, {ownerId: binding.ownerId, sessionId: binding.sessionId, seal: binding.seal, batches: spec.batches, endpoint: spec.endpoint});
 } else if (action === "retract") {
  if (spec.confirm !== "RETRACT_EXACT_BATCH_PRESERVE_LATER_RECORDS")fail("explicit-confirmation-required");
  out = retractBatch({...target(), batchId: spec.batchId, confirmed: true});
 } else fail("unknown-action");
 process.stdout.write(JSON.stringify(out, null, 2)+"\n");
} catch (error) {
 const code = typeof error?.message === "string" && /^[a-z0-9-]{1,72}$/u.test(error.message) ? error.message : "invalid-spec-or-operation";
 process.stderr.write(JSON.stringify({ok: false, code})+"\n"); process.exitCode = 2;
}
