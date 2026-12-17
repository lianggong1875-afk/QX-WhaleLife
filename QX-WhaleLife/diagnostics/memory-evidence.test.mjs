import test from 'node:test';
import assert from 'node:assert/strict';
import {buildMemoryEvidence, diagnoseMemoryGap, buildAnonymousReport} from './memory-evidence.mjs';

const codes = (raw) => diagnoseMemoryGap(buildMemoryEvidence(raw)).findings.map(f => f.code);

test('missing evidence stays unknown; observed zero stays zero', () => {
  const empty = buildMemoryEvidence({});
  assert.equal(empty.recall.hits, null);
  assert.equal(empty.writes.written, null);
  assert.equal(empty.admission.state, 'unknown');
  assert.equal(diagnoseMemoryGap(empty).stageStates.recall, 'unknown');
  const zero = buildMemoryEvidence({recall: {hits: 0, rawArchiveExists: true, executed: true}, writes: {written: 0}});
  assert.equal(zero.recall.hits, 0);
  assert.equal(zero.writes.written, 0);
  assert.equal(zero.archive.rawExists, true);
  const d = diagnoseMemoryGap(zero);
  assert.equal(d.stageStates.recall, 'zero-hits');
  assert.ok(d.findings.some(f => f.code === 'zero-hits' && f.level === 'info'));
});

test('Codex counterexample: failed write, timeout, missing archive, zero hits all surface', () => {
  const e = buildMemoryEvidence({turn: {receivedAt: 1}, writes: {failed: 1},
    recall: {timedOut: true, rawArchiveExists: false, hits: 0, injected: 0}});
  const d = diagnoseMemoryGap(e);
  const got = d.findings.map(f => f.code);
  for (const code of ['memory-write-failed', 'recall-timeout', 'raw-archive-missing']) assert.ok(got.includes(code), code);
  assert.equal(got.includes('zero-hits'), false, 'a timed-out search did not observe a zero-hit result');
  assert.equal(d.stageStates.writes, 'failed');
  assert.equal(d.stageStates.recall, 'timeout');
  assert.equal(d.stageStates.injection, 'not-injected');
});

test('backlog, clock skew, budget trim, target miss and incomplete request are distinct', () => {
  const e = buildMemoryEvidence({turn: {receivedAt: 1, hostTime: 1_000, pluginTime: 71_050},
    admission: {outcome: 'admitted', reason: 'owner-chat'}, formation: {entered: true, pending: 3, taskId: 'job1'},
    candidates: {selected: 10, budgetTrimmed: 6, actuallyInput: 4, targetCovered: false},
    writes: {written: 2, updated: 1, retiredOldFacts: 0, failed: 0},
    recall: {rawArchiveExists: true, executed: true, hits: 5, filtered: 1, injected: 4},
    request: {relatedMaterialDelivered: true, completed: false}});
  const d = diagnoseMemoryGap(e);
  const got = d.findings.map(f => f.code);
  assert.equal(e.message.clockSkewMs, 70_050);
  for (const code of ['clock-skew', 'formation-pending', 'budget-trimmed', 'target-not-covered',
    'model-request-incomplete', 'material-delivered-model-use-unknown']) assert.ok(got.includes(code), code);
  assert.equal(got.includes('update-without-retirement'), false, 'updating a fact need not retire an old one');
  assert.equal(e.finalRequest.modelUsedMaterial, null);
});

test('admission, not-executed and filter/injection distinctions do not blur failure and normal outcomes', () => {
  const rejected = diagnoseMemoryGap(buildMemoryEvidence({admission: {outcome: 'rejected', reason: 'clock-outside-simulated'},
    recall: {executed: false, hits: 0, injected: 0}}));
  const r = rejected.findings.map(f => f.code);
  for (const code of ['admission-rejected', 'recall-not-executed']) assert.ok(r.includes(code), code);
  assert.equal(r.includes('zero-hits'), false, 'unexecuted recall is not a zero-hit search');
  assert.equal(rejected.findings.find(f => f.code === 'admission-rejected').detail, 'clock-outside-simulated');

  const filtered = codes({recall: {executed: true, hits: 3, filtered: 3, injected: 0}});
  assert.ok(filtered.includes('all-hits-filtered'));
  const dropped = codes({recall: {executed: true, hits: 3, filtered: 1, injected: 0}});
  assert.ok(dropped.includes('hits-not-injected'));
  const notInput = codes({recall: {executed: true, hits: 3, filtered: 0, injected: 3}, candidates: {actuallyInput: 0}});
  assert.ok(notInput.includes('material-not-in-input'));
  const trimmed = codes({recall: {executed: true, hits: 3, filtered: 3, injected: 0},
    candidates: {budgetTrimmed: 3, actuallyInput: 0}});
  assert.ok(trimmed.includes('hits-explained-by-budget-trim'));
  assert.equal(trimmed.includes('all-hits-filtered'), false, 'budget trimming is not a lifecycle filter');

  const partial = codes({tools: [{name: 'thought_add', ok: true, partial: false},
    {name: 'thought_list', ok: true, partial: true}, {name: 'letter_read', ok: false}]});
  assert.ok(partial.includes('tool-return-partial'));
  assert.ok(partial.includes('tool-failed'));
  const unchanged = diagnoseMemoryGap(buildMemoryEvidence({turn: {receivedAt: 1}, formation: {entered: true},
    writes: {written: 0, updated: 0, retiredOldFacts: 0, failed: 0}}));
  assert.equal(unchanged.stageStates.writes, 'no-change');
  assert.ok(unchanged.findings.some(f => f.code === 'writes-unchanged' && f.level === 'info'));
  assert.equal(unchanged.findings.some(f => f.level === 'warn'), false);
});

test('anonymous export keeps counts and reasons but drops internal ids and private strings', () => {
  const evidence = buildMemoryEvidence({
    turn: {receivedAt: 1_763_000_000_000, channel: 'web', sessionId: 'web_0123456789abcdef0123456789abcdef'},
    formation: {taskId: 'job-secret-42'}, admission: {outcome: 'rejected', reason: 'private letter text C:\\Users\\example-user\\letter.txt'},
    recall: {timedOut: true, rawArchiveExists: false, hits: 0, injected: 0}, writes: {failed: 1},
    tools: [{name: 'letter_read', ok: false}, {name: 'qx_read_local_memory', ok: true, partial: true}]
  });
  const report = buildAnonymousReport(evidence, {qxVersion: '0.13.10', hostSha: '5bd86346aeaa93957298c38fc0720bf7f2de3afb',
    model: 'test-model', turnMs: 1234.4, toolDefinitionCount: 12, messageCount: 8});
  const text = JSON.stringify(report);
  for (const secret of ['web_0123456789', 'job-secret-42', 'private letter', 'example-user', 'letter.txt']) {
    assert.equal(text.includes(secret), false, secret);
  }
  assert.equal(report.turn.channelType, 'web');
  assert.match(report.turn.correlationId, /^[a-f0-9]{8}$/);
  assert.equal(report.memory.writes.failed, 1);
  assert.equal(report.memory.recall.hits, 0);
  assert.equal(report.timings.turnMs, 1234);
  assert.ok(report.findings.some(f => f.code === 'memory-write-failed'));
  assert.equal(report.findings.every(f => !('detail' in f)), true);
  assert.equal(report.tools[1].status, 'partial');
});
