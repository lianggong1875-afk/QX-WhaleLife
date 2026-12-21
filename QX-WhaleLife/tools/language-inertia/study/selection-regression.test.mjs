import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeArm } from './selection.mjs';

test('H triage never treats timeout notices or partial failed output as visible normal style evidence', () => {
  const ok = { reply: '那盆迷迭香又歪了。', requests: [{ status: 200 }] };
  const failure = { reply: '不是这样，而是那样。第一点：超时。第二点：请检查服务。第三点：请重试。\n\n这不是正常回答。', failure: 'host_model_timeout', requests: [{ status: 200, error: 'timeout' }] };
  const quiet = { reply: '', quiet: true, requests: [{ status: 200 }] };
  const arm = summarizeArm([ok, failure, quiet]);
  assert.equal(arm.planned, 3);
  assert.equal(arm.records, 3);
  assert.equal(arm.visibleTurns, 1);
  assert.equal(arm.failedTurns, 1);
  assert.equal(arm.cleanRequestTurns, 2);
  assert.equal(arm.sums.contrast, 0);
  assert.equal(arm.sums.reportLike, 0);
  assert.equal(arm.sums.hardThree, 0);
  assert.equal(arm.sums.repeatedTurns, 0);
  assert.equal(arm.meanChars, 9);
});
