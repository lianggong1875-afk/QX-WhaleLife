import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordMainBaseline } from './record-main-baseline.mjs';
import { decodeMainBaselines, fingerprintProgramFile } from '../native-runtime/program-integrity.mjs';

test('records and deduplicates a previous tree without changing history on failure', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qx-baseline-'));
  const project = join(dir, 'project');
  const baseline = join(dir, 'baseline.json');
  try {
    await mkdir(join(project, 'native-runtime'), { recursive: true });
    await mkdir(join(project, 'native-life'), { recursive: true });
    await mkdir(join(project, 'starmap'), { recursive: true });
    await writeFile(join(project, 'native-runtime', 'program-integrity.mjs'), 'export const managedProgramFiles = ["a.mjs", "starmap/view.js"];');
    await writeFile(join(project, 'native-life', 'a.mjs'), 'one\n');
    await writeFile(join(project, 'starmap', 'view.js'), 'two\n');
    await writeFile(baseline, '[]\n');
    assert.equal(await recordMainBaseline(project, baseline), true);
    const saved = await readFile(baseline, 'utf8');
    const history = decodeMainBaselines(JSON.parse(saved));
    const reviewed = new Set(['a.mjs', 'starmap/view.js']);
    assert.equal(history.length, 1);
    assert.deepEqual(history[0]['a.mjs'], fingerprintProgramFile('a.mjs', Buffer.from('one\n'), reviewed));
    assert.deepEqual(history[0]['starmap/view.js'], fingerprintProgramFile('starmap/view.js', Buffer.from('two\n'), reviewed));
    assert.equal(await recordMainBaseline(project, baseline), false);
    assert.equal(await readFile(baseline, 'utf8'), saved);
    await rm(join(project, 'starmap', 'view.js'));
    await assert.rejects(recordMainBaseline(project, baseline), /ENOENT/);
    assert.equal(await readFile(baseline, 'utf8'), saved);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
