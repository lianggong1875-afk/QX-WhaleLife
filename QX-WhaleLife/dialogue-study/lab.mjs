// Run on a clean trusted checkout. The upstream serializer lives in a separate
// read-only child with a minimal environment and without billing credentials.
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, writeFileSync, realpathSync, existsSync, openSync, closeSync, writeSync, fsyncSync} from 'node:fs';
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {parseArgs} from 'node:util';
import {SENTINEL, MOCK_DIARY} from './stimuli.mjs';
import {describe, summarize} from './measures.mjs';
import {HOST_SHA} from './native-frames.mjs';
import {createPrefixMeter} from '../continuity/cache.mjs';
import {validateStudy, paidPermission, paidTurn, TARIFF, reservation} from '../continuity/cache-transport.mjs';
import {makeBlind, revealFiles} from './blind.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const program = resolve(here, '..');
const sha = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
function valid(condition, code) {if (!condition)throw Error(code);}
function save(folder, name, value) {
  const body = typeof value === 'string' ? value : JSON.stringify(value, null, 2)+'\n';
  writeFileSync(join(folder, name), body, {flag: 'wx', mode: 0o600, flush: true});
}
function inside(path, parent) {
  const rel = relative(parent, path);
  return !rel || !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'+sep);
}
export function loadPlan(upstream) {
  valid(typeof upstream === 'string' && isAbsolute(upstream), 'absolute-host');
  const src = realpathSync(upstream);
  const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'SYSTEMROOT', 'TZ', 'LANG'].filter(k => process.env[k])
    .map(k => [k, process.env[k]]));
  const allowDirs = [here, join(program, 'continuity'), join(program, 'memory', 'core', 'select.mjs'), join(program, 'package.json'),
    join(program, 'desktop-release.json'), join(program, 'native-runtime', 'host-release.mjs'),
    join(src, 'core'), join(src, 'node_modules'), join(src, 'package.json')];
  // Keep both the logical and real paths: the parent package is resolved
  // through `core`, while its dependencies resolve through the junction.
  const readable = new Set();
  for (const dir of allowDirs) {readable.add(dir); try {readable.add(realpathSync(dir));} catch {}}
  const allow = [...readable].map(dir => '--allow-fs-read='+dir);
  const proc = spawnSync(process.execPath, ['--permission', ...allow, join(here, 'plan.mjs'), src], {cwd: here, env, encoding: 'utf8',
    timeout: 30_000, maxBuffer: 1_048_576, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
  valid(proc.status === 0 && !proc.error, 'host-plan-failed');
  const rows = JSON.parse(proc.stdout);
  validateStudy(rows, 'all');
  return rows;
}
function fillDiary(request, diary) {
  const body = structuredClone(request);
  const targets = body.messages.filter(m => m.role === 'system' && m.content.includes(SENTINEL));
  valid(targets.length === 1 && typeof diary === 'string' && diary.trim() && diary.length <= 2500, 'missing-native-diary');
  targets[0].content = targets[0].content.replace(SENTINEL, () => diary);
  return body;
}
function context(arm) {
  if (arm.startsWith('A'))return '千夏取消了电影，改去花市，打算带蓝伞，还没出发。';
  if (arm.startsWith('B'))return '千星与千夏长期一起照料花圃。千夏来聊两句。';
  if (arm === 'D2')return '工程分支里的合成构建标记：OPS_CEDAR_74。';
  return '千夏说窗台的薄荷长出了两片新叶。现在聊日常。';
}
// assess() is injectable to exercise billing guards & SSE against test doubles.
// The public CLI has no endpoint, alternate model or transcript arguments.
export async function assess({rows, suite, out, submit = null, wait = pause, basis = 'offline-wire-plan'}) {
  const budget = validateStudy(rows, suite);
  valid(isAbsolute(out) && !existsSync(out), 'new-output-required');
  mkdirSync(out, {mode: 0o700});
  const run = {schema: 'qx.study.v1', synthetic: true, pin: HOST_SHA, suite, basis, plan_sha256: sha(rows),
    offline_native_diary_fixture: !submit && ['A', 'all'].includes(suite),
    scope: 'fixed synthetic replay, upstream frame + native serializer, no personal history or real tool calls',
    planned_attempts: rows.length, maximum_payload_bytes: 16_384, tariff_date: TARIFF,
    reference_reservation_cny: budget/1e6, actual_provider_bill: null};
  save(out, 'design.json', run);
  const report = [], blind = [];
  let diary = submit ? null : MOCK_DIARY, round = 0, attempts = 0, chargedMax = 0;
  const meter = createPrefixMeter();
  const ledger = openSync(join(out, 'progress.jsonl'), 'wx', 0o600);
  function log(record) {writeSync(ledger, JSON.stringify(record)+'\n'); fsyncSync(ledger);}
  try {
    for (const item of rows) {
      const {arm, step = 'reply'} = item;
      const request = arm === 'A1' && step === 'reply' ? fillDiary(item.request, diary) : item.request;
      let result = null;
      if (submit) {
        if (item.round && item.round !== round) {if (round)await wait(8_000); round = item.round;}
        // Unknown outcome after send is not a free retry. Always use a fresh
        // review directory for a new run; never append to an interrupted study.
        chargedMax += reservation(request);
        valid(chargedMax <= budget && attempts<rows.length, 'budget-exhausted');
        log({state: 'reserved', attempt: ++attempts, arm, step, round: item.round, reserved_micro_cny: chargedMax});
        result = await submit(request, step);
        if (step === 'compress') {
          diary = JSON.parse(result.text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')).diary;
          valid(typeof diary === 'string' && diary.length>0 && diary.length <= 2500, 'native-diary-invalid');
        } else if (!item.round) {
          blind.push({arm, question: context(arm)+'\n\n千夏：'+request.messages.at(-1).content, answer: result.text});
        }
      }
      const row = describe(item, request, meter, result);
      log({state: submit ? 'measured' : 'structural', ...row});
      report.push(row);
      valid(arm === 'D2' || !row.indicators?.protected_markers, 'protected-output');
    }
  } finally {closeSync(ledger);}
  if (blind.length) {
    const {key, html} = makeBlind(blind);
    save(out, 'blind.html', html);
    save(out, 'keep-private-key.json', key);
  }
  const summary = summarize(report);
  const proof = {...run, attempts, blind_cards: blind.length, summary, rows: report};
  save(out, 'report.json', proof);
  return proof;
}

const options = Object.fromEntries(['upstream', 'out', 'suite', 'paid', 'budget-cny', 'reveal', 'grades'].map(k => [k, {type: 'string'}]));
export async function main(args) {
  const {values:v} = parseArgs({args, options, strict: true, allowPositionals: false});
  if (v.reveal !== undefined || v.grades !== undefined) {
    valid(v.reveal && v.grades && Object.keys(v).length === 2, 'reveal-args');
    return revealFiles(v.reveal, v.grades);
  }
  valid(Number(process.versions.node.split('.')[0]) >= 24, 'node-24-required');
  const suite = v.suite ?? 'all';
  valid(v.upstream && v.out && isAbsolute(v.out) && isAbsolute(v.upstream), 'absolute-paths-required');
  const selected = resolve(v.out);
  const out = join(realpathSync(dirname(selected)), basename(selected));
  valid(!inside(out, program) && !inside(out, realpathSync(v.upstream)) && !existsSync(out), 'fresh-separate-directory');
  const rows = loadPlan(v.upstream).filter(r => suite === 'all' || r.arm.startsWith(suite));
  const budget = validateStudy(rows, suite);
  const bill = v.paid !== undefined || v['budget-cny'] !== undefined;
  if (bill) {
    valid(!process.env.NODE_OPTIONS && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'unsafe-environment');
    paidPermission(v['budget-cny'], budget, v.paid, process.env.DEEPSEEK_API_KEY);
  }
  const proof = await assess({rows, suite, out, basis: bill ? 'live-sse-synthetic-input' : 'offline-wire-plan',
    submit: bill ? (request, step) => paidTurn(request, step, process.env.DEEPSEEK_API_KEY) : null});
  return {ok: true, suite, basis: proof.basis, planned: rows.length, attempts: proof.attempts, blind_cards: proof.blind_cards,
    reservation_cny: budget/1e6, plan_sha256: proof.plan_sha256, ...proof.summary};
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {console.log(JSON.stringify(await main(process.argv.slice(2)), null, 2));}
  catch (error) {
    // A provider error may include the key, chat or model output. Only expose
    // static messages; progress is a write-ahead record, not proof of billing.
    const approved = ['host-plan-failed', 'new-output-required', 'fresh-separate-directory', 'absolute-paths-required',
      'wrong-number-of-attempts', 'explicit-budget-required', 'credential-required', 'node-24-required',
      'incomplete-or-mismatched-batch', 'invalid-or-repeated-rating', 'missing-rating', 'protected-output'];
    const code = approved.includes(error?.message) ? error.message : 'incomplete-review-local-progress';
    console.error(JSON.stringify({ok: false, code, noRetry: true})); process.exitCode = 2;
  }
}
