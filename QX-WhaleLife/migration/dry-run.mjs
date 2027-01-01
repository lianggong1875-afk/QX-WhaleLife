import {createHash} from 'node:crypto';
import {constants, closeSync, fstatSync, lstatSync, openSync, readSync} from 'node:fs';
import {isAbsolute, join, parse, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const SHAPE = 'dsh-world-0.8.10/life-v1';
const PIN = '4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2';
const LIMITS = Object.freeze({stateBytes: 256*1024, wakeBytes: 512*1024, wakeRecords: 2000, wakeLineBytes: 8192});
const SOURCE = ['plan', 'fallback', 'first', 'return', 'review', 'silence'];
const KNOWN_STATE = new Set([
  'version', 'homeSessionId', 'alarm', 'roomSilence', 'greeting', 'review', 'spend',
  'delivering', 'lastFlashAt', 'partnerContact', 'unansweredPings',
]);
const entry = (o, key) => Object.hasOwn(o, key);
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const unavailablePath = code => new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM']).has(code);
const staticFailure = code => Object.assign(Error(code), {code});
const fail = code => {throw staticFailure(code);};

// Pin to validated date syntax, including explicit UTC/offset. Date.parse alone permits invalid
// calendar days (and ambiguous local times). Permit 0–3 millisecond digits like World emits.
function dateParts(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d{1,3})?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u.exec(
    typeof s === 'string' ? s : '');
  if (!m)return null;
  const [, year, month, day] = m, midnight = new Date(Date.UTC(2000, 0, 1));
  midnight.setUTCFullYear(+year, +month-1, +day);
  return midnight.getUTCFullYear() === +year && midnight.getUTCMonth() === +month-1 && midnight.getUTCDate() === +day ? m : null;
}
function instant(s) {if (!dateParts(s))return null; const t = Date.parse(s); return Number.isSafeInteger(t) ? t : null;}

// Never read directory contents. The chosen root and each known child directory must be
// real, ordinary directories. On a mutable, hostile tree there is no portable openat-style
// containment in Node; only accept a stopped-host, offline copy controlled by the operator.
function verifyDirectory(path) {
  const root = parse(path).root;
  let dir = root;
  for (const part of path.slice(root.length).split(sep).filter(Boolean)) {
    if (part.toLowerCase() === '.horon')fail('forbidden_directory');
    dir = join(dir, part);
    let st;
    try {st = lstatSync(dir);}
    catch (e) {if (unavailablePath(e.code))fail('snapshot_unavailable'); throw e;}
    if (!st.isDirectory() || st.isSymbolicLink())fail('directory_not_regular');
  }
}
function readBounded(path, limit, {optional = false} = {}) {
  let seen;
  try {seen = lstatSync(path);}
  catch (e) {if (optional && e.code === 'ENOENT')return null; if (unavailablePath(e.code))fail('allowlisted_file_unavailable'); throw e;}
  if (!seen.isFile() || seen.isSymbolicLink() || seen.nlink !== 1)fail('file_not_regular_single_link');
  if (seen.size>limit)fail('file_size_limit');
  const fd = openSync(path, constants.O_RDONLY|(constants.O_NOFOLLOW ?? 0)|(constants.O_NONBLOCK ?? 0));
  try {
    const first = fstatSync(fd);
    if (!first.isFile() || first.nlink !== 1 || first.dev !== seen.dev || first.ino !== seen.ino ||
      first.size !== seen.size || first.mtimeMs !== seen.mtimeMs || first.ctimeMs !== seen.ctimeMs)fail('input_changed');
    const buffer = Buffer.alloc(limit+1);
    let length = 0;
    while (length<buffer.length) {
      const n = readSync(fd, buffer, length, buffer.length-length, null);
      if (n === 0)break;
      length += n;
    }
    if (length>limit)fail('file_size_limit');
    const after = fstatSync(fd);
    if (after.nlink !== 1 || after.size !== length || after.size !== first.size || after.mtimeMs !== first.mtimeMs ||
      after.ctimeMs !== first.ctimeMs)fail('input_changed');
    try {return new TextDecoder('utf-8', {fatal: true}).decode(buffer.subarray(0, length));}
    catch {fail('invalid_utf8');}
  } finally {closeSync(fd);}
}
function parseState(input) {
  let state;
  try {state = JSON.parse(input);} catch {fail('invalid_life_json');}
  if (!record(state) || state.version !== 1)fail('unsupported_life_schema');
  return state;
}
function classifyState(state, asOf) {
  const alarm = state.alarm;
  let alarmStage = 'absent';
  if (entry(state, 'alarm')) {
    if (!record(alarm) || !['plan', 'fallback'].includes(alarm.source) || instant(alarm.at) === null ||
        instant(alarm.setAt) === null || typeof alarm.note !== 'string')alarmStage = 'invalid';
    else if (entry(state, 'delivering'))alarmStage = 'blocked_pending_wake';
    else if (alarm.source === 'fallback')alarmStage = 'fallback_not_imported';
    else if (instant(alarm.at) <= asOf)alarmStage = 'due_or_past_not_imported';
    // Like the destination store, accept one nonempty ≤120-code-point plain one-line title.
    // Blank/long/sensitive text can instead be supplied manually during a future approved import.
    else if (!alarm.note.trim() || [...alarm.note].length>120 || /[\x00-\x1f\x7f\u2028\u2029]/u.test(alarm.note))
      alarmStage = 'title_requires_manual_review';
    else alarmStage = 'ready_for_separate_owner_review';
  }
  return {
    stagedCounts: {
      // This is only a compatibility count, not an authorized runnable schedule or payload.
      appointmentCandidates: alarmStage === 'ready_for_separate_owner_review' ? 1 : 0,
      runnableImported: 0,
    },
    alarmDecision: alarmStage,
    ignoredFields: {
      pendingWake: entry(state, 'delivering') ? 1 : 0,
      roomSilence: entry(state, 'roomSilence') ? 1 : 0,
      greeting: entry(state, 'greeting') ? 1 : 0,
      review: entry(state, 'review') ? 1 : 0,
      costState: entry(state, 'spend') ? 1 : 0,
      privateContact: ['partnerContact', 'unansweredPings'].filter(key => entry(state, key)).length,
      sessionOrRecall: ['homeSessionId', 'lastFlashAt'].filter(key => entry(state, key)).length,
      unknown: Object.keys(state).filter(key => !KNOWN_STATE.has(key)).length,
    },
  };
}
function wakeCounts(s) {
  if (s === null)return {inspected: false, available: false};
  const bySource = Object.fromEntries(SOURCE.map(name => [name, 0])), seen = new Set();
  let records = 0, invalid = 0, duplicates = 0;
  for (const line of s.split(/\r?\n/u)) {
    if (!line.trim())continue;
    if (++records>LIMITS.wakeRecords)fail('wake_record_limit');
    if (Buffer.byteLength(line, 'utf8')>LIMITS.wakeLineBytes)fail('wake_line_limit');
    let row;
    try {row = JSON.parse(line);} catch {invalid++; continue;}
    if (!record(row) || !SOURCE.includes(row.source) || !Number.isSafeInteger(row.lateMs) || row.lateMs<0) {invalid++; continue;}
    const when = instant(row.scheduledAt), delivered = instant(row.deliveredAt);
    if (when === null || delivered === null || row.lateMs !== Math.max(0, delivered-when)) {invalid++; continue;}
    const key = JSON.stringify([row.source, when, delivered]);
    if (seen.has(key)) {duplicates++; continue;}
    seen.add(key); bySource[row.source]++;
  }
  return {inspected: true, available: true, records, validDistinct: seen.size, invalid, duplicates, bySource};
}

export function inspectWorldSnapshot({snapshot, asOf, countWakes = false} = {}) {
  if (typeof snapshot !== 'string' || !isAbsolute(snapshot) || snapshot.includes('\0') ||
      (process.platform === 'win32' && (!/^[A-Za-z]:[\\/]/u.test(snapshot) || snapshot.slice(2).includes(':'))))fail('absolute_snapshot_required');
  const now = instant(asOf);
  if (now === null)fail('timezone_explicit_as_of_required');
  const root = resolve(snapshot);
  if (root === parse(root).root)fail('root_snapshot_forbidden');
  verifyDirectory(root);
  const state = parseState(readBounded(join(root, 'life.json'), LIMITS.stateBytes));
  let wakes = {inspected: false};
  if (countWakes) {
    const life = join(root, 'life');
    // Missing optional log is ordinary; an existing linked directory is not.
    try {lstatSync(life);}
    catch (e) {if (e.code === 'ENOENT')wakes = {inspected: true, available: false}; else throw e;}
    if (!wakes.inspected) {
      verifyDirectory(life);
      const s = readBounded(join(life, 'wakes.jsonl'), LIMITS.wakeBytes, {optional: true});
      wakes = s === null ? {inspected: true, available: false} : wakeCounts(s);
    }
  }
  return {ok: true, mode: 'dry-run', sourceShape: SHAPE, sourcePin: PIN, limits: LIMITS, readOnly: true,
    ...classifyState(state, now), wakes,
    deliberatelyNotRead: ['activity', 'compactions', 'diaries', 'chat archives', 'cottage', 'identity', 'config', 'Horon', 'QX database']};
}
// Only from an expressly staged export; a World plan is not a human agreement.
export function makeWorldReviewCandidate({snapshot, asOf, source, confirmedOfflineCopy} = {}) {
  if (confirmedOfflineCopy !== true || typeof source !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/u.test(source))fail("explicit_world_copy_review_required");
  if (typeof snapshot !== "string" || !isAbsolute(snapshot) || resolve(snapshot) !== snapshot ||
    snapshot.split(/[\\/]/u).some(p => /^(?:native-life|0qx-whalelife-trial|0dsh-official|\.horon|qx-workspace)$/iu.test(p)))
    fail("isolated_offline_world_copy_required");
  const check = inspectWorldSnapshot({snapshot, asOf, countWakes: false});
  if (check.ignoredFields.unknown)return {code: "unknown_world_fields", candidate: null, inventory: check};
  if (check.alarmDecision !== "ready_for_separate_owner_review")return {candidate: null, code: check.alarmDecision, inventory: check};
  const state = parseState(readBounded(join(snapshot, 'life.json'), LIMITS.stateBytes));
  // The stopped export is operator-controlled; still recheck the second read.
  if (classifyState(state, instant(asOf)).alarmDecision !== "ready_for_separate_owner_review")fail("world_copy_changed");
  const {note, setAt, at} = state.alarm;
  const digest = createHash('sha256').update(JSON.stringify([source, note, setAt, at])).digest('hex').slice(0, 26);
  return {code: "review_only_not_a_schedule", candidate: {id: "world-plan-"+digest, kind: "commitment", scope: "private",
    text: note.trim(), source, observed_at: setAt, valid_until: at, status: "candidate", supersedes: [], evidence: "inferred"},
    inventory: check};
}
const SAFE_CODES = new Set([
  'absolute_snapshot_required', 'timezone_explicit_as_of_required', 'root_snapshot_forbidden', 'forbidden_directory',
  'snapshot_unavailable', 'directory_not_regular', 'allowlisted_file_unavailable', 'file_not_regular_single_link',
  'file_size_limit', 'input_changed', 'invalid_utf8', 'invalid_life_json', 'unsupported_life_schema', 'wake_record_limit', 'wake_line_limit',
]);
export function runCli(args) {
  if (args.length<1 || new Set(args).has('--apply'))return {exitCode: 2, value: {ok: false, code: 'dry_run_only'}};
  let snapshot, asOf, countWakes = false, confirmed = false;
  while (args.length) {
    const key = args.shift();
    if (key === '--confirm-offline-copy' && !confirmed) {confirmed = true; continue;}
    if (key === '--count-wakes' && !countWakes) {countWakes = true; continue;}
    if (key === '--snapshot' && snapshot === undefined && args.length && !args[0].startsWith('--')) {snapshot = args.shift(); continue;}
    if (key === '--as-of' && asOf === undefined && args.length && !args[0].startsWith('--')) {asOf = args.shift(); continue;}
    return {exitCode: 2, value: {ok: false, code: 'invalid_arguments'}};
  }
  if (!confirmed)return {exitCode: 2, value: {ok: false, code: 'offline_copy_confirmation_required'}};
  try {return {exitCode: 0, value: inspectWorldSnapshot({snapshot, asOf, countWakes})};}
  catch (e) {
    const code = SAFE_CODES.has(e?.code) ? e.code : 'snapshot_inspection_failed';
    return {exitCode: code.endsWith('_required') ? 2 : 1, value: {ok: false, mode: 'dry-run', code}};
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const {exitCode, value} = runCli(process.argv.slice(2));
  process.stdout.write(JSON.stringify(value, null, 2)+'\n');
  process.exitCode = exitCode;
}
