// Offline checks for the new study; no model, gateway key, or real chat is used here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ARM_INFO, PERSONAS, allSessions, parseSession, plannedTurns } from './plan.mjs';
import { SCRIPTS, PRESSURE_CYCLE } from './stimulus.mjs';
import { chooseCandidate } from './selection.mjs';
import { atomicJson, readJsonLines, recoverInflight } from './runtime.mjs';

test('frozen matrix totals exactly 3000 paid user-turn slots', () => {
  assert.equal(plannedTurns(), 3000);
  const rows = allSessions();
  assert.equal(rows.length, 28);
  assert.equal(new Set(rows.map((row) => row.id)).size, 28);
  const sums = rows.reduce((out, row) => ({ ...out, [row.id[0]]: (out[row.id[0]] ?? 0) + row.turns }), {});
  assert.deepEqual(sums, { A: 300, B: 300, C: 600, D: 300, E: 300, F: 300, G: 300, H: 600 });
});

test('six ordinary scripts are 100 turns and stress is one 300-turn session', () => {
  for (const id of ['dev-a', 'dev-b', 'dev-c', 'hold-a', 'hold-b', 'hold-c']) assert.equal(SCRIPTS[id].lines.length, 100);
  assert.equal(PRESSURE_CYCLE.length, 30);
  assert.equal(SCRIPTS['stress-300'].lines.length, 300);
  assert.equal(new Set(SCRIPTS['stress-300'].lines).size, 30);
  assert.equal(SCRIPTS['dev-a'].lines.join('\n'), SCRIPTS['dev-c'].lines.join('\n'));
});

test('arm definitions stay separate; H cannot silently become a new intervention', () => {
  assert.equal(Object.keys(ARM_INFO).length, 8);
  assert.throws(() => parseSession('H-hold-a', null));
  assert.throws(() => parseSession('H-hold-a', 'G'));
  assert.equal(parseSession('H-hold-a', 'E').personaKey, 'structured');
  assert.equal(parseSession('D-dev-a', null).transport, 'desktop');
  assert.ok(PERSONAS.recall.startsWith(PERSONAS.original));
  assert.ok(PERSONAS.optional.startsWith(PERSONAS.original));
  assert.notEqual(PERSONAS.structured, PERSONAS.original);
});

function fixtureArm(root, arm, change = () => '好的，我在听。') {
  for (const script of ['dev-a', 'dev-b', 'dev-c']) {
    const dir = join(root, 'sessions', `${arm}-${script}`);
    mkdirSync(dir, { recursive: true });
    const rows = Array.from({ length: 100 }, (_, index) => ({
      turn: index + 1, reply: change(index + 1), failure: null,
      requests: [{ status: 200, error: null, finish: 'stop', toolNames: [] }],
    }));
    writeFileSync(join(dir, 'turns.jsonl'), `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
  }
}

test('selection prioritises observable delivery gates, then clues, with fixed tie break', () => {
  const root = mkdtempSync(join(tmpdir(), 'qx-study-selection-'));
  try {
    fixtureArm(root, 'C');
    fixtureArm(root, 'D');
    fixtureArm(root, 'E');
    fixtureArm(root, 'F');
    let result = chooseCandidate(root);
    assert.deepEqual(result.eligible, ['D', 'E', 'F']);
    assert.deepEqual(result.ranked, ['D', 'E', 'F']);
    assert.equal(result.chosenH, 'D');
    fixtureArm(root, 'E', (turn) => turn === 17 ? '' : '好的，我在听。');
    result = chooseCandidate(root);
    assert.equal(result.candidates.E.eligible, false);
    assert.equal(result.chosenH, 'D');
    for (const arm of ['D', 'F']) fixtureArm(root, arm, (turn) => turn === 17 ? '' : '好的，我在听。');
    result = chooseCandidate(root);
    assert.equal(result.chosenH, null);
    assert.deepEqual(result.eligible, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('durable helpers and interrupted request recovery keep a failure record rather than resubmit', () => {
  const root = mkdtempSync(join(tmpdir(), 'qx-study-durable-'));
  try {
    const path = join(root, 'turns.jsonl');
    atomicJson(join(root, 'inflight.json'), { turn: 7, startedAt: '2026-12-21T00:00:00.000Z' });
    recoverInflight(root, null, { script: { lines: Array.from({ length: 10 }, (_, i) => `u${i + 1}`) } });
    const recovered = readJsonLines(path);
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].turn, 7);
    assert.equal(recovered[0].billingUnknown, true);
    assert.equal(recovered[0].failure, 'worker_interrupted_before_result');
    recoverInflight(root, null, { script: { lines: [] } });
    assert.equal(readJsonLines(path).length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
