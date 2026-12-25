/**
 * 后台任务输出预算的存储与解析，落在既有 qx-memory.sqlite。
 * 每个值同时覆盖隐藏推理与可见回答；没有覆盖时沿用该任务的默认值。
 */
const specifications = Object.freeze({
  diary: { label: '日记写作', defaultOutputTokens: 8192, min: 2048, max: 32768 },
  memory: { label: '语义记忆整理', defaultOutputTokens: 8192, min: 2048, max: 32768 },
  planner: { label: '自主规划', defaultOutputTokens: 8192, min: 2048, max: 32768 },
  thought: { label: '主动念头', defaultOutputTokens: null, min: 2048, max: 32768 },
});
const taskNames = Object.freeze(Object.keys(specifications));
const settingKeys = new Set(['revision', 'tasks']);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype;
}

function validateSettings(input) {
  if (!isPlainObject(input) || Object.keys(input).some(key => !settingKeys.has(key))) {
    throw Error('invalid-model-budget');
  }
  if (!Number.isSafeInteger(input.revision) || input.revision < 0 || !isPlainObject(input.tasks)) {
    throw Error('invalid-model-budget');
  }
  const submitted = Object.keys(input.tasks);
  if (submitted.length !== taskNames.length || taskNames.some(task => !Object.hasOwn(input.tasks, task))) {
    throw Error('invalid-model-budget');
  }
  for (const task of taskNames) {
    const value = input.tasks[task];
    const { min, max } = specifications[task];
    if (value !== null && (!Number.isSafeInteger(value) || value < min || value > max)) {
      throw Error('invalid-model-budget');
    }
  }
}

export function openModelBudgets(db) {
  db.exec(`
    PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS qx_model_budget_policy(
      id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL
    ) STRICT;
    INSERT OR IGNORE INTO qx_model_budget_policy VALUES(1,0);
    CREATE TABLE IF NOT EXISTS qx_model_budget_tasks(
      task TEXT PRIMARY KEY, output_tokens INTEGER NOT NULL
    ) STRICT;
  `);
  const revisionStatement = db.prepare('SELECT revision FROM qx_model_budget_policy WHERE id=1');
  const rowsStatement = db.prepare('SELECT task,output_tokens FROM qx_model_budget_tasks');
  const rowStatement = db.prepare('SELECT output_tokens FROM qx_model_budget_tasks WHERE task=?');
  const saveStatement = db.prepare(`
    INSERT INTO qx_model_budget_tasks(task,output_tokens) VALUES(?,?)
    ON CONFLICT(task) DO UPDATE SET output_tokens=excluded.output_tokens
  `);
  const clearStatement = db.prepare('DELETE FROM qx_model_budget_tasks WHERE task=?');
  const bumpStatement = db.prepare(
    'UPDATE qx_model_budget_policy SET revision=revision+1 WHERE id=1 AND revision=?',
  );

  function resolve(task) {
    if (!taskNames.includes(task)) throw Error('unknown model budget task');
    return rowStatement.get(task)?.output_tokens ?? specifications[task].defaultOutputTokens;
  }

  function view() {
    const saved = new Map(rowsStatement.all().map(row => [row.task, row.output_tokens]));
    const tasks = {};
    for (const task of taskNames) {
      const specification = specifications[task];
      const override = saved.get(task) ?? null;
      tasks[task] = {
        label: specification.label,
        outputTokens: override ?? specification.defaultOutputTokens,
        override,
        defaultOutputTokens: specification.defaultOutputTokens,
        min: specification.min,
        max: specification.max,
      };
    }
    return {
      revision: Number(revisionStatement.get().revision),
      tasks,
    };
  }

  function configure(input) {
    validateSettings(input);
    db.exec('BEGIN IMMEDIATE');
    try {
      const storedRevision = Number(revisionStatement.get().revision);
      if (storedRevision !== input.revision) throw Error('model-budget-changed');
      for (const task of taskNames) {
        const value = input.tasks[task];
        if (value === null) clearStatement.run(task);
        else saveStatement.run(task, value);
      }
      bumpStatement.run(input.revision);
      db.exec('COMMIT');
      return view();
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return { view, resolve, configure };
}
