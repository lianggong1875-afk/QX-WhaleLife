#!/usr/bin/env node
// Complete inventory of the live WhaleLife source overlay. It imports the
// production hostEditGroups() instead of keeping a second hand-copied list,
// then walks the same sequential rewrite contract against a fixed checkout.
import {readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {hostEditGroups} from '../native-runtime/qx-memory-authority.mjs';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const hostRoot = resolve(option('--host') ?? process.env.WHALELIFE_ROOT ?? '');
const root = resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
let pin = null;
try { pin = JSON.parse(readFileSync(join(root, 'desktop-release.json'), 'utf8')).whaleLifeCommit ?? null; } catch {}
let hostHead = null;
try { hostHead = execFileSync('git', ['-C', hostRoot, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim(); } catch {}

const groups = hostEditGroups(option('--host-data') ?? null);
const sources = new Map();
for (const [file, edits] of Object.entries({
  'qx-prompt-host': ['promptSessionEdits', 'promptContextEdits', 'promptWebEdits', 'promptPluginEdits'],
  'qx-prompt-console': ['promptBrowserEdits'], 'qx-shell-console': ['shellBrowserEdits'],
  'qx-model-host': ['modelSessionEdits', 'modelReplyEdits', 'modelTransportEdits'],
  'qx-chat-rewind': ['rewindBrowserEdits', 'rewindWebEdits', 'rewindEngineEdits', 'rewindMemoryEdits', 'rewindAdminEdits'],
  'qx-chat-documents': ['documentBrowserEdits', 'documentServerEdits', 'documentSessionEdits'],
  'qx-tool-activity': ['toolActivityBrowserEdits', 'toolActivityInputEdits', 'toolActivitySessionEdits', 'toolActivityWebEdits'],
})) {
  for (const key of edits) sources.set(`${file}.${key}`, file);
}

const operations = [];
let applied = 0, failed = 0, notAttempted = 0;
const perFile = {}, perGroup = {}, perModule = {};
const summarize = (map, key, n) => { map[key] = (map[key] ?? 0) + n; };
const files = [...new Set(groups.map(g => g.file))];
for (const file of files) {
  const relative = file === 'context.js' ? 'core/ui/context.js' : file === 'app.js' ? 'core/ui/app.js' : join('core', file);
  let original, text;
  try { text = readFileSync(join(hostRoot, relative), 'utf8').replace(/\r\n/g, '\n'); original = text; }
  catch (error) {
    for (const g of groups.filter(g => g.file === file)) for (const [from] of g.edits) {
      operations.push({file, module: g.module, feature: g.feature, external: g.module !== 'qx-memory-authority',
        status: 'not-attempted', reason: `host file unreadable: ${error.code ?? error.message}`});
      notAttempted++;
    }
    continue;
  }
  let fileStopped = false;
  for (const g of groups.filter(g => g.file === file)) {
    summarize(perGroup, `${g.module}.${g.feature}`, g.edits.length);
    summarize(perModule, g.module, g.edits.length);
    summarize(perFile, file, g.edits.length);
    for (const [index, [from, to]] of g.edits.entries()) {
      const external = g.module !== 'qx-memory-authority';
      const op = {file, module: g.module, feature: g.feature, index: index + 1, external,
        origin: sources.get(`${g.module}.${g.feature}`) ?? 'definition-in-qx-memory-authority',
        classification: external ? 'external-export' : g.feature === 'memoryEdits' ? 'dynamic-generated' : 'internal-defined'};
      if (typeof from !== 'string' || typeof to !== 'string') {
        Object.assign(op, {status: 'failed', reason: 'edit is not a [from,to] string tuple'}); failed++;
      } else if (fileStopped) {
        Object.assign(op, {status: 'not-attempted', reason: 'earlier edit in this host file failed'});
        notAttempted++;
      } else {
        const first = text.indexOf(from);
        const second = first >= 0 ? text.indexOf(from, first + from.length) : -1;
        const originalCount = original.split(from).length - 1;
        const originalStart = originalCount === 1 ? original.indexOf(from) : null;
        Object.assign(op, {from, length: from.length, originalCount, originalStart,
          originalLine: originalStart === null ? null : original.slice(0, originalStart).split('\n').length});
        if (first < 0 || second !== -1) {
          Object.assign(op, {status: 'failed', occurrencesAtApply: first < 0 ? 0 : originalCount,
            reason: first < 0 ? 'anchor missing at apply time' : 'anchor is not unique at apply time'});
          failed++;
          fileStopped = true;
        } else {
          text = text.slice(0, first) + to + text.slice(first + from.length);
          Object.assign(op, {status: 'applied', at: first, line: text.slice(0, first).split('\n').length,
            dependsOnEarlier: originalCount !== 1});
          applied++;
        }
      }
      operations.push(op);
    }
  }
}

const distinctFrom = new Set(operations.filter(o => o.from !== undefined).map(o => `${o.file}\0${o.from}`));
const appliedOps = operations.filter(o => o.status === 'applied');
const byKey = (list, key) => {
  const map = new Map();
  for (const op of list) { if (!map.has(op[key])) map.set(op[key], []); map.get(op[key]).push(op); }
  return [...map].filter(([, list]) => list.length > 1).map(([value, list]) => ({value,
    count: list.length, ops: list.map(o => ({module: o.module, feature: o.feature, index: o.index, status: o.status}))}));
};
const duplicateAnchors = byKey(appliedOps, 'from');
const sharedOriginalPositions = appliedOps.filter(o => o.originalStart !== null)
  .reduce((acc, op) => { const key = `${op.file}\0${op.originalStart}`; (acc[key] ??= []).push(op); return acc; }, {});
const overlaps = Object.values(sharedOriginalPositions).filter(list => list.length > 1).map(list => ({
  file: list[0].file, originalStart: list[0].originalStart,
  ops: list.map(o => ({module: o.module, feature: o.feature, index: o.index, length: o.length}))
}));
const summary = {
  operations: operations.length,
  externalExportedEdits: operations.filter(o => o.classification === 'external-export').length,
  internalDefinedEdits: operations.filter(o => o.classification === 'internal-defined').length,
  dynamicGeneratedEdits: operations.filter(o => o.classification === 'dynamic-generated').length,
  applied, failed, notAttempted,
  distinctAnchors: distinctFrom.size,
  uniqueAnchorsAtApply: appliedOps.filter(o => o.originalCount === 1).length,
  perFile, perGroup, perModule,
  duplicateAnchors, orderDependencies: appliedOps.filter(o => o.dependsOnEarlier).map(o => ({
    file: o.file, module: o.module, feature: o.feature, index: o.index, originalCount: o.originalCount})),
  sharedOriginalPositions: overlaps
};
const report = {pin, hostRoot, hostHead, pinMatchesHost: pin === null || hostHead === null ? null : pin === hostHead, summary, operations};
if (args.includes('--json')) console.log(JSON.stringify(report, null, 1));
else {
  console.log(`Host ${hostRoot} @ ${hostHead ?? 'unknown'} (release pin ${pin ?? 'unknown'}, match: ${report.pinMatchesHost})`);
  console.log(`TOTAL ${summary.operations} operations = external ${summary.externalExportedEdits} + internal ${summary.internalDefinedEdits} + dynamic ${summary.dynamicGeneratedEdits}`);
  for (const [file, n] of Object.entries(perFile).sort((a, b) => b[1] - a[1])) {
    const rows = operations.filter(o => o.file === file);
    console.log(`${String(n).padStart(3)}  ${file}  applied ${rows.filter(o => o.status === 'applied').length}/${rows.length}`);
  }
  console.log(`Applied ${applied}, failed ${failed}, not attempted ${notAttempted}; distinct anchors ${summary.distinctAnchors}, unique at apply ${summary.uniqueAnchorsAtApply}`);
  console.log(`Duplicate anchors: ${duplicateAnchors.length}; order-dependent edits: ${summary.orderDependencies.length}; shared original positions: ${overlaps.length}`);
  if (failed) process.exitCode = 1;
}
