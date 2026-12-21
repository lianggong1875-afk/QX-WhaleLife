// Detached, resumable study worker. It never reads personal chats or writes the daily installation.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTEXT_WINDOW, MAX_ATTEMPTS_PER_TURN, MODEL, REASONING_EFFORT, allSessions, parseSession, plannedTurns, STAGES } from './plan.mjs';
import { SessionRuntime, appendJson, atomicJson, readGateway, readJsonLines, recoverInflight, sha256 } from './runtime.mjs';
import { chooseCandidate } from './selection.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const product = dirname(dirname(dirname(here)));
const args = process.argv.slice(2);
const option = (name) => { const index = args.indexOf(name); return index < 0 ? null : args[index + 1]; };
const mode = option('--mode') ?? 'run';
const rootArg = option('--evidence-root');
const gatewayConfig = option('--gateway-config');
const upstream = option('--upstream');
assert.ok(['pilot', 'run'].includes(mode));
for (const [label, value] of [['evidence root', rootArg], ['gateway config', gatewayConfig], ['upstream checkout', upstream]]) {
  assert.ok(isAbsolute(value ?? ''), `${label} must be an absolute path`);
}
mkdirSync(rootArg, { recursive: true });
const root = realpathSync(rootArg);
const repo = realpathSync(product);
assert.ok(!root.startsWith(`${repo}\\`) && !root.startsWith(`${repo}/`), 'raw evidence must remain outside the repository');

function hashFile(path) { return createHash('sha256').update(readFileSync(path)).digest('hex'); }

const sourceFiles = ['stimulus.mjs', 'plan.mjs', 'runtime.mjs', 'selection.mjs', 'worker.mjs', '../metrics.mjs'];
const sourceHashes = Object.fromEntries(sourceFiles.map((name) => [name, hashFile(join(here, name))]));
const hostPin = execFileSync('git', ['-C', upstream, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const productSHA = execFileSync('git', ['-C', product, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const dirty = Boolean(execFileSync('git', ['-C', product, 'status', '--porcelain'], { encoding: 'utf8' }).trim());
const freezePath = join(root, 'freeze.json');
const frozen = {
  format: 1, study: 'qx-language-inertia-3000-v1', syntheticOnly: true, frozenAt: new Date().toISOString(), mode,
  model: MODEL, reasoningEffort: REASONING_EFFORT, maxTokens: null, contextWindow: CONTEXT_WINDOW,
  maxAttemptsPerTurn: MAX_ATTEMPTS_PER_TURN, sourceHashes, productSHA, productWorktreeDirty: dirty, hostSHA: hostPin,
  plannedIfHEligible: plannedTurns(), plannedIfHPending: allSessions().filter((row) => !row.id.startsWith('H-')).reduce((sum, row) => sum + row.turns, 0),
};
if (existsSync(freezePath)) {
  const prior = JSON.parse(readFileSync(freezePath, 'utf8'));
  assert.deepEqual({ ...prior, mode: null, frozenAt: null }, { ...frozen, mode: null, frozenAt: null }, 'existing evidence belongs to different frozen instruments or code version');
} else {
  assert.equal(dirty, false, 'commit the frozen instruments before the first real request');
  writeFileSync(freezePath, `${JSON.stringify(frozen, null, 2)}\n`, { flag: 'wx' });
}

const lockPath = join(root, 'worker.lock.json');
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
if (existsSync(lockPath)) {
  const prior = JSON.parse(readFileSync(lockPath, 'utf8'));
  if (prior.pid !== process.pid && alive(prior.pid)) throw Error(`study worker already alive: pid ${prior.pid}`);
  renameSync(lockPath, `${lockPath}.stale-${Date.now()}`);
}
atomicJson(lockPath, { pid: process.pid, startedAt: new Date().toISOString(), mode, root });
const eventPath = join(root, 'worker-events.jsonl');
const statusPath = join(root, 'status.json');
const statePath = join(root, 'state.json');
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { created: true, chosenH: null };
const status = { pid: process.pid, mode, root, state: 'starting', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), productSHA, hostSHA: hostPin, chosenH: state.chosenH, sessionsDone: 0, sessionsTotal: 0, turnsDone: 0, turnsVisible: 0, turnsFailed: 0 };

function event(type, detail = {}) {
  const row = { at: new Date().toISOString(), type, pid: process.pid, ...detail };
  appendJson(eventPath, row);
  console.log(JSON.stringify({ at: row.at, type, ...detail }));
}
function saveStatus(patch = {}) {
  Object.assign(status, patch, { updatedAt: new Date().toISOString() });
  atomicJson(statusPath, status);
}
function saveState() { atomicJson(statePath, state); }

const key = readGateway(gatewayConfig);
let currentRuntime = null;

async function runSession(sessionId, chosenH, limit = null) {
  const info = parseSession(sessionId, chosenH);
  const sessionDir = join(root, 'sessions', sessionId);
  mkdirSync(sessionDir, { recursive: true });
  const runtime = new SessionRuntime({ sessionDir, info, key, product, upstream, hostPin });
  currentRuntime = runtime;
  recoverInflight(sessionDir, runtime, info);
  const turnsPath = join(sessionDir, 'turns.jsonl');
  let rows = readJsonLines(turnsPath);
  for (let index = 0; index < rows.length; index += 1) {
    assert.ok(rows[index].turn === index + 1, `non-sequential completed records in ${sessionId}`);
    assert.ok(!rows[index].malformed, `malformed completed record in ${sessionId}`);
  }
  const planned = info.script.lines.length;
  assert.ok(rows.length <= planned, `too many records in ${sessionId}`);
  if (limit === null && rows.length === planned) {
    saveStatus({ sessionsDone: status.sessionsDone + 1 });
    event('session-already-complete', { sessionId, completed: rows.length, visible: rows.filter((row) => String(row.reply ?? '').trim()).length });
    return rows;
  }
  const startedAt = new Date().toISOString();
  const ready = await runtime.start();
  assert.equal(ready.protocol.productWorktreeDirty, false, 'protocol did not record a clean frozen worktree');
  assert.equal(ready.protocol.productSHA, frozen.productSHA, 'session was initialized by another frozen product SHA');
  saveStatus({ state: mode === 'pilot' ? 'pilot' : 'running', currentSession: sessionId, currentArm: info.arm, currentTransport: info.transport, hostPid: ready.pid ?? null });
  event('session-start', { sessionId, arm: info.arm, sourceArm: info.sourceArm ?? null, scriptId: info.scriptId, transport: info.transport, already: rows.length, planned, readyMs: ready.readyMs, hostPid: ready.pid ?? null });
  let completed = rows.length;
  try {
    const history = [];
    if (info.transport === 'direct') {
      for (const row of rows) {
        history.push({ role: 'user', content: row.user });
        if (String(row.reply ?? '').trim()) history.push({ role: 'assistant', content: row.reply });
      }
    }
    const end = limit === null ? planned : Math.min(planned, rows.length + limit);
    let visible = rows.filter((row) => String(row.reply ?? '').trim()).length;
    let failed = rows.filter((row) => row.failure).length;
    for (let turn = rows.length + 1; turn <= end; turn += 1) {
      const text = info.script.lines[turn - 1];
      const marker = join(sessionDir, 'inflight.json');
      const startedAtTurn = new Date().toISOString();
      atomicJson(marker, { turn, startedAt: startedAtTurn, sessionId });
      const started = Date.now();
      const outcome = await runtime.ask(text, turn, history);
      const reply = String(outcome.visible ?? '');
      const record = {
        turn, user: text, reply, visibleChars: Array.from(reply).length, replySha256: sha256(reply), status: outcome.status ?? null,
        quiet: Boolean(outcome.quiet), startedAt: startedAtTurn, at: new Date().toISOString(), elapsedMs: Date.now() - started,
        failure: outcome.failure ?? null, billingUnknown: false, requests: outcome.requests,
      };
      appendJson(turnsPath, record);
      unlinkSync(marker);
      rows = [...rows, record];
      completed += 1;
      if (reply.trim()) visible += 1;
      if (record.failure) failed += 1;
      if (info.transport === 'direct') {
        history.push({ role: 'user', content: text });
        if (reply.trim()) history.push({ role: 'assistant', content: reply });
      }
      saveStatus({ turnsDone: status.turnsDone + 1, turnsVisible: status.turnsVisible + (reply.trim() ? 1 : 0), turnsFailed: status.turnsFailed + (record.failure ? 1 : 0) });
      event('turn-complete', { sessionId, arm: info.arm, turn, replyChars: record.visibleChars, requests: record.requests.length, http200: record.requests.filter((item) => item.status === 200).length, tools: record.requests.flatMap((item) => item.toolNames ?? []), failure: record.failure, elapsedMs: record.elapsedMs });
    }
    if (rows.length === planned) saveStatus({ sessionsDone: status.sessionsDone + 1 });
    event('session-stop', { sessionId, completed, planned, visible, failed });
    return rows;
  } finally {
    await runtime.close();
    currentRuntime = null;
  }
}

async function recount() {
  let turnsDone = 0; let turnsVisible = 0; let turnsFailed = 0; let sessionsDone = 0;
  for (const row of allSessions()) {
    if (row.id.startsWith('H-') && !state.chosenH) continue;
    const rows = readJsonLines(join(root, 'sessions', row.id, 'turns.jsonl'));
    turnsDone += rows.length;
    turnsVisible += rows.filter((item) => String(item.reply ?? '').trim()).length;
    turnsFailed += rows.filter((item) => item.failure).length;
    if (rows.length === row.turns) sessionsDone += 1;
  }
  saveStatus({ sessionsDone, turnsDone, turnsVisible, turnsFailed });
}

let failure = null;
try {
  event('worker-start', { mode, productSHA, hostSHA: hostPin, frozen });
  await recount();
  if (mode === 'pilot') {
    // Only two real user turns of each transport first used in the first batch. These same sessions resume, not duplicate.
    for (const sessionId of ['A-dev-a', 'B-dev-a', 'C-dev-a']) await runSession(sessionId, null, 2);
  } else {
    for (const stage of STAGES) {
      if (stage.requiresH && !state.chosenH) { event('stage-skipped-no-eligible-H', { stage: stage.id }); continue; }
      saveStatus({ currentStage: stage.id });
      event('stage-start', { stage: stage.id, title: stage.title, sessions: stage.sessions.length, chosenH: state.chosenH });
      for (const sessionId of stage.sessions) await runSession(sessionId, state.chosenH);
      if (stage.id === 'candidates') {
        let selection;
        if (existsSync(join(root, 'selection.json'))) selection = JSON.parse(readFileSync(join(root, 'selection.json'), 'utf8'));
        else { selection = chooseCandidate(root); atomicJson(join(root, 'selection.json'), selection); }
        state.chosenH = selection.chosenH;
        saveState();
        saveStatus({ chosenH: state.chosenH });
        event('H-selection', { chosenH: state.chosenH, eligible: selection.eligible, ranked: selection.ranked, rule: selection.rule });
      }
      event('stage-stop', { stage: stage.id });
    }
    saveStatus({ state: 'complete', currentSession: null, currentStage: null, hostPid: null, chosenH: state.chosenH, pendingH: !state.chosenH });
    event('worker-complete', { chosenH: state.chosenH, pendingH: !state.chosenH });
  }
} catch (error) {
  failure = error.stack ?? String(error);
  saveStatus({ state: 'failed', error: failure.slice(0, 2000) });
  event('worker-failure', { error: failure.slice(0, 2000) });
} finally {
  try { await currentRuntime?.close(); } catch (error) { event('close-warning', { error: String(error?.message ?? error) }); }
  await recount();
  try { const lock = JSON.parse(readFileSync(lockPath, 'utf8')); if (lock.pid === process.pid) unlinkSync(lockPath); } catch { /* a stale lock is harmless to the next owner check */ }
}
if (failure) process.exitCode = 1;
