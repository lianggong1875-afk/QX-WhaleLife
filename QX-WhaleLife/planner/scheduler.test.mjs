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
test('selection failures are logged by default', async t => {
    const failure = new Error('selection failed');
    const warnings = [];
    t.mock.method(console, 'warn', (...args) => warnings.push(args));
    const f = fixture({ next: () => { throw failure; } });
    t.after(() => f.scheduler.close());
    await nextTurn();
    assert.deepEqual(warnings, [['[planner scheduler]', failure]]);
});

test('error observer failures are reported', async t => {
    const cause = new Error('selection failed');
    const failure = new Error('handler failed');
    const warnings = [];
    t.mock.method(console, 'warn', (...args) => warnings.push(args));
    for (const isAsync of [false, true]) {
        const seen = [];
        const f = fixture({
            next: () => { throw cause; },
            onError: error => {
                seen.push(error);
                if (isAsync) return Promise.reject(failure);
                throw failure;
            },
        });
        await nextTurn();
        assert.deepEqual(seen, [cause]);
        assert.deepEqual(warnings, [['[planner scheduler] error handler failed', failure]]);
        warnings.length = 0;
        f.scheduler.close();
    }
});
