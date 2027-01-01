// Offline, credential-free 2x2. The CLI has no model transport switch.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {HOST_SHA, MODEL} from '../dialogue-study/native-frames.mjs';
import {makeBlind, revealFiles} from '../dialogue-study/blind.mjs';
import {SCRIPT, CELLS, REVERSE, VETO, OLD, LIMITS, RUBRIC, HISTORY} from './scenario.mjs';

const here = dirname(fileURLToPath(import.meta.url)), program = resolve(here, '..');
const sha = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const checked = (flag, msg) => {if (!flag)throw Error(msg);};
const selected = ({turn}) => turn === 1 || turn === 5;
const alias = (arm, turn) => (turn === 1 ? 'A' : 'B')+(CELLS.indexOf(arm)+1);
const inside = (child, base) => {
  const rel = relative(base, child);
  return !rel || !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'+sep);
};
function readJson(path, max) {
  checked(isAbsolute(path), 'absolute-paths-required');
  const info = lstatSync(path);
  checked(info.isFile() && info.nlink === 1 && info.size <= max, 'unsafe-input-file');
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''));
}
function write(out, name, body) {
  const content = typeof body === 'string' ? body : JSON.stringify(body, null, 2)+'\n';
  writeFileSync(join(out, name), content, {flag: 'wx', mode: 0o600, flush: true});
}

export function loadWitness(upstream) {
  checked(isAbsolute(upstream), 'absolute-paths-required');
  const src = realpathSync(upstream);
  const stage = mkdtempSync(join(realpathSync(tmpdir()), 'qx12-matrix-'));
  try {
    const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'SYSTEMROOT', 'TZ', 'LANG']
      .filter(k => process.env[k]).map(k => [k, process.env[k]]));
    const paths = [here, join(program, 'dialogue-study'), join(program, 'continuity'), join(program, 'migration'),
      join(program, 'assets', 'private-store.mjs'), join(program, 'memory', 'core', 'select.mjs'), join(program, 'package.json'),
      join(program, 'desktop-release.json'), join(program, 'native-runtime', 'host-release.mjs'),
      join(src, 'core'), join(src, 'node_modules'), join(src, 'package.json'), stage];
    const readable = new Set();
    for (const p of paths) {readable.add(p); try {readable.add(realpathSync(p));} catch {}}
    const allow = [...readable].map(p => '--allow-fs-read='+p);
    const run = phase => {
      const r = spawnSync(process.execPath, ['--permission', ...allow, '--allow-fs-write='+stage,
        join(here, 'matrix-host.mjs'), phase, src, stage], {cwd: here, env, stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8', maxBuffer: 2_097_152, timeout: 45000, windowsHide: true});
      checked(r.status === 0 && !r.error, 'pinned-host-'+phase+'-failed');
      return JSON.parse(r.stdout);
    };
    const seeded = run('seed'), result = run('read');
    assert.deepEqual(result.cuts, seeded.cuts);
    assert.equal(result.quote_id, seeded.quote_id);
    validateFrames(result);
    return result;
  } finally {rmSync(stage, {force: true, recursive: true, maxRetries: 2});}
}

export function validateFrames(w) {
  assert.equal(w.history_sha256, sha(HISTORY));
  assert.deepEqual(w.cuts.map(c => c.projected_rows), [8, 16]);
  assert.deepEqual(w.cuts.flatMap(c => c.native.source_ids), HISTORY.slice(0, 16).map(r => r.id));
  assert.equal(new Set(w.cuts.map(c => c.note_id)).size, 2);
  assert.equal(w.frames.length, 20);
  assert.ok(w.quote.includes(REVERSE));
  assert.ok(!w.summaries.native.includes(REVERSE) && !w.summaries.first.includes(REVERSE));
  assert.notEqual(w.summaries.native, w.summaries.first);
  const signatures = new Set();
  for (let i = 0; i<SCRIPT.length; i++) {
    const group = w.frames.filter(r => r.turn === i+1);
    assert.deepEqual(group.map(r => r.arm).sort(), [...CELLS].sort());
    const controls = new Set();
    for (const {request, sha256, arm, bytes, note_chars, estimated_input_tokens} of group) {
      const wire = JSON.stringify(request);
      assert.equal(sha(request), sha256);
      assert.ok(!signatures.has(sha256)); signatures.add(sha256);
      assert.ok(bytes === Buffer.byteLength(wire) && bytes <= LIMITS.wire_bytes);
      assert.ok(estimated_input_tokens>0 && estimated_input_tokens <= LIMITS.estimated_input_tokens);
      assert.ok(![...VETO, OLD].some(x => wire.includes(x)));
      assert.ok(!request.tools && !request.tool_choice && request.model === MODEL);
      assert.equal(request.max_tokens, LIMITS.reply_max_tokens);
      assert.equal(request.messages.at(-1).content, SCRIPT[i][0]);
      const text = w.summaries[arm.split('+')[0]]+(arm.endsWith('+quote') ? '\n'+w.quote : '');
      assert.ok(Array.from(text).length === note_chars && note_chars <= LIMITS.note_chars);
      const normal = structuredClone(request), slot = normal.messages.at(-2);
      assert.ok(slot.role === 'user' && slot.content.endsWith(text));
      slot.content = slot.content.slice(0, -text.length);
      controls.add(sha(normal));
    }
    // No arm label, clock, answer, tool, mode or prompt may vary elsewhere.
    assert.equal(controls.size, 1, 'not a matched comparison');
  }
}

// A deterministic fixture that reacts to the captured reference slot, not
// the arm. This catches wiring errors; it cannot measure linguistic quality.
function fixtureAnswer({messages}) {
  const text = messages.at(-2).content;
  if (messages.at(-1).content === SCRIPT[0][0]) {
    if (!/取消/u.test(text) || !text.includes('出去走走') || !text.includes('明天'))throw Error('missing-pickup');
    return '你想今晚出去走走，钟楼不去了。剩下的明天再弄。';
  }
  if (messages.at(-1).content === SCRIPT[4][0]) {
    const found = text.match(/千夏说过：「([^「」]+)」/u);
    return found ? '你当时说：「'+found[1]+'」' : '我这里没有那段原文，不拿转述当原话。';
  }
  throw Error('wrong-response-turn');
}

export function ballot(w, external) {
  const targets = w.frames.filter(selected);
  const answers = new Map();
  if (external !== undefined) {
    checked(external?.schema === 'qx.aixi.answers.v1' && external.model === MODEL &&
      Array.isArray(external.rows) && external.rows.length === 8, 'invalid-answer-set');
    for (const row of external.rows) {
      const text = row?.answer;
      checked(typeof text === 'string' && text.trim() && text.length <= 8192 &&
        !VETO.some(x => text.includes(x)) && !answers.has(row.sha256) &&
        targets.some(t => t.sha256 === row.sha256), 'invalid-answer-set');
      answers.set(row.sha256, text);
    }
  }
  const rows = targets.map(({request, turn, arm, sha256}) => {
    const answer = external !== undefined ? answers.get(sha256) : fixtureAnswer(request);
    if (external === undefined && turn === 5)assert.equal(answer.includes(REVERSE), arm.endsWith('+quote'));
    return {arm: alias(arm, turn), question: RUBRIC+(turn === 5 ? '\n原记录：'+REVERSE : '')+
      '\n\n千夏：'+request.messages.at(-1).content, answer};
  });
  const {key, html} = makeBlind(rows);
  const basis = external !== undefined ? 'externally-supplied-unverified' : 'deterministic-fixture';
  const label = external !== undefined ? '外部填写的合成情境回答，来源未核验。' : '流程演练，答案由固定规则生成，不能评价真实模型。';
  const page = html.replace('<h1>匿名试听</h1>', '<h1>匿名试听</h1><p>'+label+'</p>');
  assert.ok(page.includes(label));
  return {html: page, key: {...key, schema: 'qx.aixi.blind.v1', basis}};
}

function revealMatrix(path, grades) {
  const key = readJson(path, 65536);
  checked(key.schema === 'qx.aixi.blind.v1' && ['deterministic-fixture', 'externally-supplied-unverified'].includes(key.basis),
    'wrong-study-key');
  const result = revealFiles(path, grades);
  const expected = [1, 5].flatMap(turn => CELLS.map(cell => alias(cell, turn)));
  assert.deepEqual(result.rows.map(r => r.arm), expected);
  return {...result, schema: 'qx.aixi.ratings.v1', answer_basis: key.basis, rows: result.rows.map(({arm, ...rating}) =>
    ({turn: arm.startsWith('A') ? 1 : 5, arm: CELLS[Number(arm[1])-1], ...rating}))};
}

export function main(args) {
  const options = Object.fromEntries(['upstream', 'out', 'answers', 'reveal', 'grades'].map(k => [k, {type: 'string'}]));
  const {values:v} = parseArgs({args, options, strict: true, allowPositionals: false});
  if (v.reveal !== undefined || v.grades !== undefined) {
    checked(v.reveal && v.grades && Object.keys(v).length === 2, 'reveal-args');
    return revealMatrix(v.reveal, v.grades);
  }
  checked(Number(process.versions.node.split('.')[0]) >= 24, 'node-24-required');
  checked(v.upstream && isAbsolute(v.upstream) && v.out && isAbsolute(v.out), 'absolute-paths-required');
  const p = resolve(v.out), out = join(realpathSync(dirname(p)), basename(p));
  checked(!inside(out, program) && !inside(out, realpathSync(v.upstream)) && !existsSync(out), 'fresh-separate-directory');
  const w = loadWitness(v.upstream);
  const {frames, ...witness} = w;
  const {html, key} = ballot(w, v.answers === undefined ? undefined : readJson(v.answers, 524288));
  const summary = {ok: true, schema: 'qx.aixi.2x2.v1', host_sha: HOST_SHA, model_label: MODEL,
    requests_captured: frames.length, wire_sha256: sha(frames), diary_provider: 'synthetic-stub',
    reply_source: key.basis, blind_turns: [1, 5], blind_cards: key.ids.length,
    remote_calls: 0, usage: null, naturalness: null};
  mkdirSync(out, {mode: 0o700});
  write(out, 'synthetic-requests.json', frames);
  write(out, 'answer-template.json', {schema: 'qx.aixi.answers.v1', model: MODEL,
    rows: frames.filter(selected).map(({sha256}) => ({sha256, answer: ''}))});
  write(out, 'keep-private-key.json', key);
  write(out, 'blind.html', html);
  write(out, 'report.json', {...summary, limits: LIMITS, ...witness,
    observations: frames.map(({request, ...r}) => r),
    limitation: '原生日记也要求第一人称。仅对比两种摘要路径及原话增量，不是人称的因果试验。无真实模型调用或真人评分。'});
  return summary;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {console.log(JSON.stringify(main(process.argv.slice(2)), null, 2));}
  catch (error) {
    const safe = ['absolute-paths-required', 'node-24-required', 'pinned-host-seed-failed', 'pinned-host-read-failed',
      'fresh-separate-directory', 'invalid-answer-set', 'reveal-args', 'wrong-study-key', 'unsafe-input-file'];
    console.error(JSON.stringify({ok: false, code: safe.includes(error.message) ? error.message : 'incomplete-or-invalid-matrix'}));
    process.exitCode = 2;
  }
}
