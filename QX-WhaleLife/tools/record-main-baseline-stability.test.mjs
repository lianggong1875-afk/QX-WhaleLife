import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordMainBaseline } from './record-main-baseline.mjs';

test('recording appends without rewriting prior delta snapshots', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qx-delta-'));
  const project = join(dir, 'project'), baseline = join(dir, 'baseline.json');
  try {
    await mkdir(join(project, 'native-runtime'), { recursive: true });
    await mkdir(join(project, 'native-life'), { recursive: true });
    await writeFile(join(project, 'native-runtime', 'program-integrity.mjs'), 'export const managedProgramFiles = ["a.mjs"];');
    await writeFile(join(project, 'native-life', 'a.mjs'), 'new');
    const one = { raw: '1'.repeat(64), lf: '1'.repeat(64) };
    const two = { raw: '2'.repeat(64), lf: '2'.repeat(64) };
    const before = { format: 'qx-main-baselines-delta-v1', snapshots: [
      { set: { a: one, b: one }, remove: [] },
      { set: { b: two, a: two }, remove: [] },
    ] };
    await writeFile(baseline, JSON.stringify(before));
    assert.equal(await recordMainBaseline(project, baseline), true);
    const after = JSON.parse(await readFile(baseline, 'utf8'));
    assert.equal(after.snapshots.length, 3);
    assert.equal(JSON.stringify(after.snapshots.slice(0, -1)), JSON.stringify(before.snapshots));
    assert.deepEqual(after.snapshots.at(-1).remove.sort(), ['a', 'b']);
    assert.ok(after.snapshots.at(-1).set['a.mjs']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
