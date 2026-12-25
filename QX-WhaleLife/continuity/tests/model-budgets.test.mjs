import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openModelBudgets } from '../model-budgets.mjs';

test('后台任务输出预算持久化、校验范围并以乐观锁避免覆盖', t => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-model-budgets-'));
  const path = join(dir, 'qx-memory.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let db = new DatabaseSync(path);
  let budgets = openModelBudgets(db);
  const defaults = budgets.view();
  assert.equal(defaults.revision, 0);
  assert.deepEqual(
    Object.fromEntries(Object.entries(defaults.tasks).map(([task, spec]) => [task, spec.outputTokens])),
    { diary: 8192, memory: 8192, planner: 8192, thought: null },
  );
  assert.ok(Object.values(defaults.tasks).every(spec => spec.override === null));
  assert.deepEqual(
    ['diary', 'memory', 'planner', 'thought'].map(task => budgets.resolve(task)),
    [8192, 8192, 8192, null],
  );
  const tasks = { diary: 4096, memory: 16384, planner: null, thought: 8192 };
  const invalid = [
    { revision: 0, tasks: { ...tasks, diary: 2047 } },
    { revision: 0, tasks: { ...tasks, memory: 32769 } },
    { revision: 0, tasks: { ...tasks, planner: 4096.5 } },
    { revision: 0, tasks: { ...tasks, thought: true } },
    { revision: 0, tasks: { diary: 8192, memory: 8192, planner: 8192 } },
    { revision: 0, tasks: { ...tasks, extra: 8192 } },
    { revision: 0, tasks, extra: true },
    { revision: -1, tasks },
  ];
  for (const input of invalid) assert.throws(() => budgets.configure(input), /invalid-model-budget/u);
  assert.throws(() => budgets.configure({ revision: 1, tasks }), /model-budget-changed/u);
  assert.deepEqual(budgets.view(), defaults);
  const saved = budgets.configure({ revision: 0, tasks });
  assert.equal(saved.revision, 1);
  assert.equal(saved.tasks.diary.outputTokens, 4096);
  assert.equal(saved.tasks.diary.override, 4096);
  assert.equal(saved.tasks.planner.outputTokens, 8192);
  assert.equal(saved.tasks.planner.override, null);
  assert.equal(saved.tasks.thought.outputTokens, 8192);
  assert.equal(budgets.resolve('memory'), 16384);
  assert.throws(() => budgets.configure({ revision: 0, tasks }), /model-budget-changed/u);
  db.close();
  db = new DatabaseSync(path);
  budgets = openModelBudgets(db);
  assert.deepEqual(budgets.view(), saved);
  const reset = budgets.configure({
    revision: 1,
    tasks: { diary: null, memory: null, planner: null, thought: null },
  });
  assert.equal(reset.revision, 2);
  assert.deepEqual(
    Object.fromEntries(Object.entries(reset.tasks).map(([task, spec]) => [task, spec.outputTokens])),
    { diary: 8192, memory: 8192, planner: 8192, thought: null },
  );
  assert.equal(db.prepare('SELECT count(*) AS n FROM qx_model_budget_tasks').get().n, 0);
  assert.equal(budgets.resolve('thought'), null);
  db.close();
});
