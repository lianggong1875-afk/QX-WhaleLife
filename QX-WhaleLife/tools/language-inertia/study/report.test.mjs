// Offline report checks on synthetic rows; no model, network, or real conversation is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allSessions } from './plan.mjs';
import { buildReport, renderMarkdown } from './report.mjs';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'qx-study-report-'));
  const freeze = { study: 'synthetic-test', productSHA: 'frozen-sha', hostSHA: 'host-sha', sourceHashes: {} };
  writeFileSync(join(root, 'freeze.json'), JSON.stringify(freeze));
  writeFileSync(join(root, 'status.json'), JSON.stringify({ state: 'complete', updatedAt: '2026-01-01T00:00:00.000Z', productSHA: 'executed-sha', chosenH: null }));
  for (const session of allSessions()) {
    if (session.id.startsWith('H-')) continue;
    const folder = join(root, 'sessions', session.id);
    mkdirSync(folder, { recursive: true });
    const rows = Array.from({ length: session.turns }, (_, index) => ({
      turn: index + 1,
      reply: '固定合成回复。',
      failure: null,
      quiet: false,
      normalVisible: true,
      requests: [{ status: 200, finish: 'stop', toolNames: [], compressionCandidate: false, messages: 2, usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13, credit: 0.01 } }],
    }));
    writeFileSync(join(folder, 'turns.jsonl'), `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
  }
  return root;
}

test('terminal pending-H report stays aggregate-only and counts failures separately', () => {
  const root = fixture();
  try {
    const report = buildReport(root);
    assert.equal(report.terminal, true);
    assert.equal(report.plannedIfHEligible, 3000);
    assert.equal(report.plannedIfHPending, 2400);
    assert.equal(report.executedPlan, 2400);
    assert.equal(report.records, 2400);
    assert.equal(report.model.executedProductSHA, 'executed-sha');
    assert.equal(report.arms.H.records, 0);
    assert.match(report.arms.H.notRunReason, /six-hundred/u);
    assert.equal(report.requests.requests, 2400);
    assert.ok(Math.abs(report.requests.credit - 24) < 1e-9);
    const markdown = renderMarkdown(report);
    assert.match(markdown, /待定；未运行/u);
    assert.doesNotMatch(markdown, /固定合成回复/u);
    assert.doesNotMatch(markdown, new RegExp(root.replace(/\\/gu, '\\\\'), 'u'));
    const truncated = join(root, 'sessions', 'A-dev-a', 'turns.jsonl');
    const rows = readFileSync(truncated, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    writeFileSync(truncated, `${rows.slice(0, 99).map((row) => JSON.stringify(row)).join('\n')}\n`);
    assert.equal(buildReport(root).terminal, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
