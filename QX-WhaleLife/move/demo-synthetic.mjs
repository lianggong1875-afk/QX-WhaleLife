/** 使用合成搬家样本验证预览、导入防重放、撤回与隔离目录清理的端到端自测脚本；绝不触碰真实日用数据，依赖 ledger.mjs。 */
import {mkdtempSync, readFileSync, realpathSync, rmSync} from 'node:fs';
import {join, isAbsolute, dirname, basename} from 'node:path';
import assert from 'node:assert/strict';
import {buildReview, createTrialTarget, importReviewed, previewBundle, retractBatch, snapshotActive, trialStatus} from './ledger.mjs';
const [flag, parent, ...extra] = process.argv.slice(2);
if (flag !== '--parent' || !isAbsolute(parent ?? '') || extra.length) {
 process.stderr.write('Use --parent ABS_TRIAL_PARENT for the synthetic demo.\n'); process.exit(2);
}
let work;
try {
  work = mkdtempSync(join(realpathSync(parent), 'qx-synthetic-run-'));
  const target = join(work, 'qx-move-trial-demo');
  const authority = JSON.parse(readFileSync(new URL('./synthetic-authority.json', import.meta.url), 'utf8'));
  const jsonl = readFileSync(new URL('./synthetic.jsonl', import.meta.url));
  const preview = previewBundle(jsonl, authority);
  assert.equal(preview.previewOnly, true); assert.equal(preview.issues.length, 0);
  const include = preview.items.filter(x => x.disposition !== 'blocked').map(x => x.id);
  const review = buildReview({jsonl, authority, include});
  const receipt = createTrialTarget({target, ownerId: authority.ownerId, sessionId: authority.sessionId});
  const opts = {target, ownerId: authority.ownerId, sessionId: authority.sessionId, seal: receipt.seal};
  const input = {...opts, jsonl, authority, review, confirmed: true};
  const first = importReviewed(input); const repeat = importReviewed(input);
  assert.equal(repeat.batchId, first.batchId); assert.equal(repeat.replayed, true);
  const current = snapshotActive({...opts, batches: [first.batchId]});
  const audited = trialStatus(opts);
  retractBatch({...opts, batchId: first.batchId, confirmed: true});
  const after = snapshotActive({...opts, batches: [first.batchId]});
  assert.equal(after.records.length, 0);
  assert.equal(audited.batches.length, 1);
  process.stdout.write(JSON.stringify({ok: true, synthetic: true, preview: preview.counts, selected: include.length,
    activeBefore: current.records.length, activeAfter: after.records.length, replayPrevented: repeat.replayed,
    ledgerAfter: trialStatus(opts).batches[0].status}, null, 2)+'\n');
} catch (e) {
 process.stderr.write('Synthetic move failed. No existing data was modified.\n'); process.exitCode = 1;
} finally {if (work && dirname(realpathSync(work)) === realpathSync(parent) && basename(work).startsWith('qx-synthetic-run-'))rmSync(work, {recursive: true, force: true});}
