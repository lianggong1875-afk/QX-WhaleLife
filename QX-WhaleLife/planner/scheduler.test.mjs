import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createPlannerScheduler } from './scheduler.mjs';

function fixture(options = {}) {
	const now = Date.UTC(2026, 11, 15);
	const item = { scope: 'room', kind: 'plan', windowKey: 'today', dueAt: now };
	const pending = new Map();
	let serial = 0;
	let runs = 0;
	const timers = {
		set(fn) { const id = ++serial; pending.set(id, fn); return id; },
		clear(id) { pending.delete(id); },
	};
	const planner = {
		settings: () => ({ enabled: true }),
		async run() { runs++; return { status: 'proposed' }; },
	};
	const scheduler = createPlannerScheduler(planner, { next: () => item, now: () => now, timers, ...options });
	return {
		scheduler, pending, runs: () => runs,
		fire() { const [id, fn] = pending.entries().next().value; pending.delete(id); fn(); },
	};
}

test('result observer failures are reported without rerunning the job', async t => {
	const failure = new Error('observer failed');
	const errors = [];
	for (const isAsync of [false, true]) {
		const f = fixture({
			onResult: () => { if (isAsync) return Promise.reject(failure); throw failure; },
			onError: error => errors.push(error),
		});
		t.after(() => f.scheduler.close());
		f.fire();
		await nextTurn();
		assert.deepEqual(errors, [failure]);
		assert.equal(f.runs(), 1);
		f.scheduler.arm();
		assert.equal(f.pending.size, 0);
		errors.length = 0;
	}
});

test('selection failures log their stage without the private error or stack', async t => {
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args));
  const f = fixture({ next() { throw new Error('SYNTHETIC_PRIVATE_REMINDER'); } });
  t.after(() => f.scheduler.close());
  await nextTurn();
  assert.deepEqual(warnings, [['[planner scheduler] selection failed']]);
});

test('failed error observers log no private data and cannot repeat completed work', async t => {
  const cause = new Error('SYNTHETIC_PRIVATE_RESULT');
  const failure = new Error('SYNTHETIC_PRIVATE_HANDLER');
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args));
  for (const isAsync of [false, true]) {
    const seen = [];
    const f = fixture({
      onResult() { throw cause; },
      onError(error) {
        seen.push(error);
        if (isAsync) return Promise.reject(failure);
        throw failure;
      },
    });
    t.after(() => f.scheduler.close());
    f.fire();
    await nextTurn();
    assert.deepEqual(seen, [cause]);
    assert.deepEqual(warnings, [['[planner scheduler] error handler failed']]);
    warnings.length = 0;
    f.scheduler.arm();
    assert.equal(f.pending.size, 0);
    assert.equal(f.runs(), 1);
  }
});
