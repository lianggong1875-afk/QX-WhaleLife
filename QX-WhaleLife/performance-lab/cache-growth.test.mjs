import test from 'node:test';
import assert from 'node:assert/strict';
import {HOST_SHA} from '../dialogue-study/native-frames.mjs';
import {compareBytes, observe, summarize, runCacheGrowth, incrementalProjection} from './cache-growth.mjs';

const frame = (text, tools = []) => JSON.stringify({model: 'fixture-only', messages: [{role: 'system', content: '固定'},
  {role: 'user', content: text}], tools});

test('UTF-8 byte positions distinguish a cold frame, exact match, extension, and an edit inside a multibyte character', () => {
  assert.deepEqual(compareBytes(null, '花'), {prefix: null, diff: null});
  assert.deepEqual(compareBytes('花', '花'), {prefix: 3, diff: null});
  assert.deepEqual(compareBytes('花', '花🌷'), {prefix: 3, diff: 3});
  assert.deepEqual(compareBytes('花🌷', '花'), {prefix: 3, diff: 3});
  assert.deepEqual(compareBytes('🌸', '🌷'), {prefix: 3, diff: 3});
  assert.deepEqual(compareBytes('a', 'b'), {prefix: 0, diff: 0});
});

test('A scope change cannot contribute to the reusable volume; no raw history survives in the report', () => {
  const see = observe();
  const a = frame('CANARY_ONLY_ABC'), b = frame('CANARY_ONLY_ABD');
  const r1 = see(1, 'start', a, 'dm'), r2 = see(2, 'next', b, 'dm'), r3 = see(3, 'other', b, 'group');
  const r4 = see(4, 'again', b, 'group'), r5 = see(5, 'resume', a, 'dm');
  assert.equal(r1.prefix_bytes, null); assert.equal(r2.diff_message, 2);
  assert.equal(r3.prefix_bytes, null); assert.equal(r3.diff_message, null);
  assert.equal(r4.prefix_bytes, r4.input_bytes); assert.equal(r4.diff_offset, null);
  assert.equal(r5.prefix_bytes, null);
  const m = summarize([r1, r2, r3, r4, r5]);
  assert.equal(m.pairs, 2);
  assert.equal(m.adjacent_repeated_bytes, r2.prefix_bytes+r4.prefix_bytes);
  assert.equal(summarize([r1]).stable_share, null);
  assert.doesNotMatch(JSON.stringify(m), /CANARY|group|固定/u);
});

test('A tool-only change reduces the projection before the first message, independent of JSON wire ordering', () => {
  const see = observe();
  const txt = '花'.repeat(150);
  see(1, 'start', frame(txt), 'a');
  const changed = see(2, 'load', frame(txt, [{type: 'function', function: {name: 'garden'}}]), 'a');
  assert.equal(changed.tool_changed, true);
  assert.equal(changed.break_at, 'tools');
  assert.equal(changed.diff_message, null);
  assert.ok(changed.diff_offset<changed.wire_diff_offset);
  assert.equal(changed.meter_bytes, 0);
  assert.ok(changed.prefix_bytes>0);
});

test('Incremental assembly cannot resurrect corrected or withdrawn material, scopes, tools or clocks', () => {
  const extend = incrementalProjection();
  const request = (history, time = 'old_clock', tools = ['old_tool']) => ({tools, messages: [{role: 'system', content: 'identity'},
    ...history.map(content => ({role: 'user', content})), {role: 'system', content: time}, {role: 'user', content: 'now'}]});
  const old = request(['old_fact']);
  assert.equal(extend('life', old).reused, 0);
  old.messages[1].content = 'changed_elsewhere';
  const current = request(['old_fact', 'new_fact'], 'new_clock', []);
  const fast = extend('life', current);
  assert.deepEqual(fast, {request: current, reused: 1});
  assert.doesNotMatch(JSON.stringify(fast.request), /old_clock|old_tool|changed_elsewhere/);
  const corrected = request(['corrected_fact', 'new_fact']);
  assert.deepEqual(extend('life', corrected), {request: corrected, reused: 0});
  assert.equal(extend('engineering', corrected).reused, 0);
  const revoked = request([]);
  assert.deepEqual(extend('engineering', revoked), {request: revoked, reused: 0});
  const tool = request(['bad']); tool.messages[1].role = 'tool';
  assert.throws(() => extend('engineering', tool));
});

if (process.env.WHALELIFE_ROOT) {
  test('Pinned 20/100 and lifecycle A–E: real serialization, paired inputs, transient tool cycle, restart, isolation, no credentials', () => {
    const result = runCacheGrowth(process.env.WHALELIFE_ROOT);
    assert.equal(result.pin, HOST_SHA);
    assert.equal(result.captures, 700);
    assert.equal(result.actualVendorCalls, 0); assert.equal(result.usage, null);
    assert.equal(result.restart.matched_frames, 5);
    assert.equal(result.scopes.activities.length, 10); assert.equal(result.scopes.foreign_markers, 0);
    const {A, B, C, D, E} = result.byArm;
    assert.deepEqual(A.chat100, B.chat100); assert.deepEqual(B.chat100, C.chat100);
    assert.ok(E.chat100.input_bytes<D.chat100.input_bytes && D.chat100.input_bytes<A.chat100.input_bytes);
    assert.ok(B.lifecycle20.stable_share>A.lifecycle20.stable_share);
    assert.ok(E.lifecycle20.stable_share<A.lifecycle20.stable_share);
    for (const arm of [A, B, C, D, E]) {
      assert.equal(arm.chat100.pairs, 99); assert.equal(arm.chat20.pairs, 19);
      assert.deepEqual(arm.chat100.trend.slice(0, 20), arm.chat20.trend);
      assert.equal(arm.lifecycle20.turns, 20); assert.equal(arm.lifecycle20.requests, 21);
      const rows = Object.fromEntries(arm.lifecycle20.trend.map(row => [row[1],
        Object.fromEntries(result.fields.map((k, i) => [k, row[i]]))]));
      assert.ok(rows.midnight_tool.tool_count>0);
      assert.equal(rows.midnight_tool.tool_count, rows.tool_result.tool_count);
      assert.equal(rows.change_model.prefix_bytes, null);
      assert.equal(rows.restart.prefix_bytes, null);
      assert.ok(rows.idle_30_days.prefix_bytes>0);
      assert.equal(rows.withdraw_snapshot.diff_message, 2);
      if (arm === D || arm === E)assert.equal(rows.release_tool.tool_count, 0);
      const cases = arm.sensitivity;
      assert.equal(cases.early_dynamic.wire_equal, arm === C || arm === E);
      assert.equal(cases.schema_key_order.wire_equal, arm !== A);
      assert.ok(cases.plugin_tool_order.wire_equal);
      assert.equal(cases.attachment_description.diff_message, 14);
      assert.equal(cases.changing_id.diff_message, 1);
      assert.equal(cases.status.diff_message, 24);
      assert.ok(!cases.fact_change.wire_equal);
    }
    assert.doesNotMatch(JSON.stringify(result), /synthetic-not-a-key|花圃|ONLY_SCOPE_|web_[a-f0-9]{32}|chat\/completions/u);
  });
}
