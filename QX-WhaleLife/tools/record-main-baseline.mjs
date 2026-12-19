import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { decodeMainBaselines, encodeMainBaselines, fingerprintProgramFile } from '../native-runtime/program-integrity.mjs';

const defaultFile = new URL('../native-runtime/qx-life-v01310-main-baselines.json', import.meta.url);

export async function recordMainBaseline(project, baselineFile = defaultFile) {
  const oldIntegrity = pathToFileURL(join(resolve(project), 'native-runtime', 'program-integrity.mjs'));
  const { managedProgramFiles } = await import(oldIntegrity.href);
  const reviewedText = new Set(managedProgramFiles.filter(path => !path.endsWith('.png')));
  const snapshot = {};
  for (const relative of managedProgramFiles) {
    const source = relative.includes('/') ? relative : join('native-life', relative);
    snapshot[relative] = fingerprintProgramFile(relative, await readFile(join(project, source)), reviewedText);
  }
  const data = JSON.parse(await readFile(baselineFile, 'utf8'));
  const history = decodeMainBaselines(data);
  const canonical = tree => JSON.stringify(Object.fromEntries(Object.entries(tree).sort(([a], [b]) => a.localeCompare(b))));
  if (history.some(tree => canonical(tree) === canonical(snapshot))) return false;
  const packed = Array.isArray(data) ? encodeMainBaselines(history) : data;
  const previous = history.at(-1) ?? {};
  const delta = encodeMainBaselines([previous, snapshot]).snapshots[1];
  packed.snapshots.push(delta);
  await writeFile(baselineFile, `${JSON.stringify(packed)}\n`, 'utf8');

  return true;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (!process.argv[2]) throw new Error('Specify the previous published project directory');
  const added = await recordMainBaseline(process.argv[2], process.argv[3] || defaultFile);
  console.log(added ? 'Recorded previous published tree' : 'Exact tree already recorded');
}
