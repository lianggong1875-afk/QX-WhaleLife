import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeEvidence, classifyTurn, summarizeUsage, summarizeWindow } from './analyze.mjs';

const usage = (prompt, completion, credit) => ({ prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion, completion_tokens_details: { reasoning_tokens: 3 }, prompt_cache_hit_tokens: 2, credit });

test('failed partial text, quiet turns and unknown interrupts never enter normal style metrics', () => {
  const rows = [
    { turn: 1, reply: '不是这样，而是那样。', requests: [{ status: 200, finish: 'stop', usage: usage(100, 20, 0.1) }] },
    { turn: 2, reply: '回复中断：模型请求超时，请检查服务。', failure: 'timeout', requests: [{ status: 200, finish: 'stop', usage: usage(200, 30, 0.2) }] },
    { turn: 3, reply: '', quiet: true, requests: [{ status: 200, finish: 'stop', usage: usage(300, 10, 0.3) }] },
    { turn: 4, failure: 'interrupted', billingUnknown: true, requests: [] },
    { turn: 5, reply: '那就先放着。', normalVisible: true, requests: [{ status: 200, finish: 'tool_calls', usage: usage(400, 40, 0.4) }] },
  ];
  assert.deepEqual(rows.map(classifyTurn), ['complete_visible', 'failed_with_partial', 'quiet_no_visible', 'failed_no_visible', 'complete_visible']);
  const window = summarizeWindow(rows);
  assert.equal(window.normalVisibleTurns, 2);
  assert.equal(window.failures, 2);
  assert.equal(window.shapeOnly.rhetoricalEndTurns, 0);
  assert.equal(window.shapeOnly.contrastHits, 1);
  assert.equal(window.metrics.counts.assistantTurns, 2);
  assert.equal(window.metrics.counts.visibleChars, 10 + 6);
  assert.equal(window.usage.requests, 4);
  assert.equal(window.usage.promptTokens, 1000);
  assert.equal(window.usage.completionTokens, 100);
  assert.equal(window.usage.reasoningTokens, 12);
  assert.equal(window.usage.cacheHitTokens, 8);
  assert.equal(window.usage.cacheMissTokens, 992);
  assert.ok(Math.abs(window.usage.credit - 1) < 1e-9);
  assert.equal(window.usage.finishes.tool_calls, 1);
});

test('legacy successful rows remain readable while old pilot timeout rows are excluded', () => {
  assert.equal(classifyTurn({ reply: '正常回答', requests: [] }), 'complete_visible');
  assert.equal(classifyTurn({ reply: '部分正文，故障提示在后面', failure: '回复中断', requests: [] }), 'failed_with_partial');
});

test('usage accepts legacy reasoning/cache fields without double counting', () => {
  const total = summarizeUsage([{ requests: [{ status: 200, finish: 'stop', usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18, completion_thinking_tokens: 5, cache_read_input_tokens: 4, prompt_cache_miss_tokens: 6, credit: 0.125 } }] }]);
  assert.equal(total.reasoningTokens, 5);
  assert.equal(total.cacheHitTokens, 4);
  assert.equal(total.cacheMissTokens, 6);
  assert.equal(total.credit, 0.125);
});

test('checkpoint report is read-only and marks missing batches rather than inventing visibility', () => {
  const root = mkdtempSync(join(tmpdir(), 'inertia-analyze-'));
  try {
    mkdirSync(join(root, 'sessions', 'A-dev-a'), { recursive: true });
    const rows = Array.from({ length: 25 }, (_, index) => ({ turn: index + 1, reply: `普通回答${index + 1}`, requests: [{ status: 200, finish: 'stop', usage: usage(10, 5, 0.01) }] }));
    rows[6] = { ...rows[6], reply: '这不是完整输出', failure: 'host_model_timeout', requests: rows[6].requests };
    writeFileSync(join(root, 'sessions', 'A-dev-a', 'turns.jsonl'), rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
    const report = analyzeEvidence(root);
    assert.equal(report.sessions['A-dev-a'].normalVisibleTurns, 24);
    assert.equal(report.checkpoints.length, 1);
    assert.equal(report.checkpoints[0].cumulative.normalVisibleTurns, 24);
    assert.equal(report.checkpoints[0].cumulative.deliveries.failed_with_partial, 1);
    assert.equal(report.checkpoints[0].cumulative.shapeOnly.turns, 24);
    assert.equal(report.totals.usedRequests, 25);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
