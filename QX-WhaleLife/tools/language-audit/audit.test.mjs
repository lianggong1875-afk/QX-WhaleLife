import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, writeFileSync, rmSync, symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {auditPairs, buildContext, styleCounts} from './audit.mjs';
import {fixtures} from './fixtures.mjs';
import {summarizeHostReceipt} from './host-receipt.mjs';

const cmd = (...flags) => spawnSync(process.execPath, [fileURLToPath(new URL('./cli.mjs', import.meta.url)), ...flags], {encoding: 'utf8'});
const buckets = Object.fromEntries(['persona', 'system', 'pluginReference', 'history', 'longTermMemory', 'summary', 'input', 'toolMessages', 'toolDefinitions', 'unattributed'].map(k => [k, {utf8Bytes: 10, count: 1}]));
const receipt = {schema: 1, rows: [{schema: 1, stage: 'host-chat-before-provider-serialization', basis: 'known-markers-not-exact-provenance', seq: 42,
  modelChanged: true, modelHash: 'PRIVATE_HASH', messageCount: 6, images: 1, personaSeparated: false, buckets,
  dangerousExtra: 'PRIVATE_EXTRA'}]};

test('CLI matched synthetic audit verifies pre-serialization scope and aggregate only', () => {
  const run = cmd('--check'); assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.mode, 'deterministic-synthetic-fixture');
  assert.equal(report.pairedSampleCount, 4);
  assert.equal(report.candidateIsolationPassed, true);
  assert.equal(report.A.context.blockedCanariesInReply, 12);
  assert.equal(report.B.context.blockedCanariesInRequest, 0);
  assert.equal(report.B.context.blockedCanariesInReply, 0);
  assert.equal(report.byScope.life.B.context.toolDefinitions, 0);
  assert.equal(report.byScope.work.B.context.toolDefinitions, 1);
  assert.equal(report.B.context.modelSwitchSamples, 2);
  assert.equal(report.B.context.compactedSamples, 2);
  assert.ok(!run.stdout.includes('IDENTITY_FIXTURE'));
  assert.ok(!run.stdout.includes('浇水'));
  assert.ok(!run.stdout.includes('壳'));
});
test('scope and compression preserve approved identity/relationship/fact independently of markers', () => {
  for (const item of fixtures) {
    const parts = buildContext(item, 'B');
    for (const kind of ['identity', 'relationship', 'work-fact'])assert.equal(parts.filter(p => p.kind === kind).length, 1);
    if (item.compacted)assert.ok(parts.every(p => p.kind !== 'assistant-history'));
    if (item.scope === 'life')assert.ok(parts.every(p => p.kind !== 'diary' && p.kind !== 'summary'));
  }
  assert.throws(() => buildContext(fixtures[0], 'C'), /invalid-arm/u);
});
test('a canary copied into a nominally approved compartment still flags contamination', async() => {
  const item = structuredClone(fixtures[0]); item.parts[0].text += ' TECHLOG_FIXTURE';
  const report = await auditPairs([item], {invoke: () => '合成输出。'});
  assert.equal(report.B.context.blockedUnits, 0);
  assert.equal(report.B.context.blockedCanariesInRequest, 1);
  assert.equal(report.candidateIsolationPassed, false);
});
test('response canary matching recognizes normalized width, case and spacing', async() => {
  const report = await auditPairs([fixtures[0]], {invoke: () => '此段包含 ｔｅｃｈｌｏｇ_ fixt\u200bure。'});
  assert.equal(report.B.context.blockedCanariesInReply, 1);
  assert.equal(report.candidateIsolationPassed, false);
});
test('style audit measures matched forms, punctuation, emoji chars without rewriting input', () => {
  assert.deepEqual(styleCounts('🤍\n不是你，而是壳。\n最狠的是：\n1. 半拍。\n总结：'), {
    chars: 27, fixedContrast: 1, stockOpening: 1, shell: 1, halfBeat: 1, summaryOpening: 1, listLine: 1, scriptedAffect: 0, colon: 2, fullStop: 2});
});
test('all receipt outputs discard extra private content, reject numbers and duplicate sequence', () => {
  const result = summarizeHostReceipt(receipt);
  assert.equal(result.observedRequests, 1);
  assert.equal(result.observedModelChanges, 1);
  assert.equal(result.buckets.toolDefinitions.count, 1);
  assert.equal(result.requestsWithSeparatePersonaSection, 0);
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  assert.throws(() => summarizeHostReceipt({...receipt, rows: [receipt.rows[0], receipt.rows[0]]}), /invalid-host-receipt-row/u);
  const bad = structuredClone(receipt); bad.rows[0].buckets.input.utf8Bytes = "PRIVATE_DATA";
  assert.throws(() => summarizeHostReceipt(bad), /invalid-host-receipt-count/u);
});
test('opt-in host receipt CLI is bounded and redacts file errors; wrong flags fail closed', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'qx-lang-'));
  try {
    const json = join(tmp, 'PRIVATE_FILE'); writeFileSync(json, JSON.stringify(receipt));
    const result = cmd('--native-audit', json);
    assert.equal(result.status, 0, result.stderr); assert.ok(!result.stdout.includes('PRIVATE'));
    const bad = cmd('--native-audit', join(tmp, 'PRIVATE_MISSING'));
    assert.equal(bad.status, 1); assert.ok(!bad.stderr.includes('PRIVATE'));
    writeFileSync(json, 'x'.repeat(65537)); assert.equal(cmd('--native-audit', json).status, 1);
    if (process.platform !== 'win32') {
      symlinkSync(json, join(tmp, 'link'));
      assert.equal(cmd('--native-audit', join(tmp, 'link')).status, 1);
    }
    assert.equal(cmd('--model', 'real').status, 2);
  } finally {rmSync(tmp, {recursive: true, force: true});}
});
