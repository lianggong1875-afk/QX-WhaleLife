import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dailyAllowance, dailyBudget, dailyPrefix} from '../daily-budget.mjs';

const policy = {memory_mode: 'diary', history_enabled: true, diary_enabled: true,
  compression_trigger_percent: 75, compression_target_percent: 45};
test('an explicit diary budget never rewrites full or legacy behaviour, nor double-charges output', () => {
  const wide = {...policy, budget_tokens: 65536};
  for (const change of [{memory_mode: 'full'}, {memory_mode: 'legacy'}, {history_enabled: false}, {budget_tokens: 6000}]) {
    assert.equal(dailyBudget({...wide, ...change}, 32768-2048), null);
  }
  assert.deepEqual(dailyBudget(wide, 32768-2048), {requested: 65536, input: 30720, trigger: 23040, target: 13824});
  assert.deepEqual(dailyBudget(wide, Infinity), {requested: 65536, input: null, trigger: null, target: null});
  assert.equal(dailyAllowance({daily: {day: new Date().toISOString().slice(0, 10), diary: 19600},
    settings: {daily_memory_tokens: 20000}}, 1000000), 400);
  assert.equal(dailyAllowance({settings: {daily_memory_tokens: 0}}, 1000000), 0);
});
test('32K and 64K occupancy boundaries, fixed material and complete recent exchanges', () => {
  const rows = Array.from({length: 100}, (_, i) => ({role: i%2 ? 'assistant' : 'user', id: i}));
  for (const budget_tokens of [32768, 65536]) {
    const budget = dailyBudget({...policy, budget_tokens}, 1000000-2048);
    const select = (options = {}) => dailyPrefix({budget, rows, measured: budget.trigger, fixed: 4000,
      outputTokens: 2048, prefix: () => rows.slice(0, 80), remainingCost: () => budget.target, ...options});
    assert.deepEqual(select({measured: budget.trigger-1}), []);
    assert.deepEqual(select(), rows.slice(0, 60));
    assert.deepEqual(select({measured: budget.trigger+1, prefix: () => rows.slice(0, 2)}), rows.slice(0, 20));
    assert.deepEqual(select({fixed: budget.trigger}), []);
    assert.deepEqual(select({rows: [rows[0]], prefix: () => []}), []);
  }
});
