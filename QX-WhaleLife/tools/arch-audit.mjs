#!/usr/bin/env node
import {execFileSync} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {changedFiles, readSnapshot, resolveCommit} from './arch-audit-git.mjs';
import {analyzeFile, classify, isSource, managedDeployment, moduleGraph} from './arch-audit-structure.mjs';
import {collectEvidence, groupEvidence} from './arch-audit-evidence.mjs';
import {auditHygiene, privateArtifactKind} from './arch-audit-hygiene.mjs';
import {compare, markdown, summarize} from './arch-audit-report.mjs';

const {values: args} = parseArgs({options: {
  root: {type: 'string'}, base: {type: 'string'}, head: {type: 'string'},
  commit: {type: 'string'}, 'working-tree': {type: 'boolean'},
  'host-root': {type: 'string'}, 'host-base': {type: 'string'}, 'host-head': {type: 'string'},
  json: {type: 'string'}, help: {type: 'boolean'},
}});
if (args.help) {
  console.log('node tools/arch-audit.mjs [--root DIR] [--base REF] [--head REF | --working-tree] [--host-root DIR [--host-base REF --host-head REF]] [--json FILE]');
  process.exit(0);
}
const root = resolve(args.root ?? fileURLToPath(new URL('..', import.meta.url)));
if (args.head && args['working-tree']) throw Error('不能同时指定 --head 和 --working-tree。');
if ((args['host-base'] || args['host-head']) && !args['host-root']) throw Error('比较宿主需指定 --host-root。');
const head = args['working-tree'] || (!args.base && !args.head && !args.commit) ? null : resolveCommit(root, args.head ?? args.commit ?? 'HEAD');
if (args.commit && (head !== resolveCommit(root, args.commit) || head !== resolveCommit(root, 'HEAD'))) {
  throw Error('--commit 必须与 HEAD 相同；审计其他提交请使用 --head。');
}

const compilerRoot = resolve(process.env.WHALELIFE_ROOT ?? args['host-root'] ?? resolve(root, '..', '..', 'whalelife-qx'));
let ts;
try {
  ts = createRequire(resolve(compilerRoot, 'package.json'))(process.env.QX_TS_PATH ?? 'typescript');
} catch (cause) {
  throw Error('未找到已有的 TypeScript。请设置 WHALELIFE_ROOT，或以 QX_TS_PATH 指定 TypeScript 入口。', {cause});
}

function census(directory, ref, scope) {
  const chosen = path => isSource(path) && !privateArtifactKind(path) &&
    !['third-party', 'generated', 'archive', 'asset'].includes(classify(path, scope));
  const snapshot = readSnapshot(directory, ref, chosen);
  const {files, revision} = snapshot;
  const categories = {};
  const rows = [];
  const observations = [];
  for (const [file, entry] of files) {
    const kind = classify(file, scope);
    categories[kind] ??= {files: 0, code: 0, comment: 0, blank: 0};
    const tally = categories[kind];
    tally.files++;
    if (typeof entry.text !== 'string') continue;
    const row = analyzeFile(ts, file, entry.text, ast => {
      if (['production', 'production-host', 'frontend', 'tool'].includes(kind)) {
        observations.push(...collectEvidence(ts, ast, file));
      }
    }, scope);
    rows.push({...row, cat: kind});
    for (const key of ['code', 'comment', 'blank']) tally[key] += row.lines[key];
  }
  const graph = moduleGraph(rows, files.keys(), scope === 'product' ? managedDeployment(ts, files) : undefined);
  return {snapshot, report: summarize({revision, categories, rows, graph,
    evidence: groupEvidence(observations), hygiene: auditHygiene(files)})};
}

function audit(directory, before, after, scope) {
  const baseline = before ? census(directory, resolveCommit(directory, before), scope) : null;
  const candidate = baseline && baseline.snapshot.revision === after ? baseline : census(directory, after, scope);
  const delta = baseline ? compare(baseline.report, candidate.report, changedFiles(directory, before, after, {
    before: baseline.snapshot, after: candidate.snapshot,
  })) : null;
  return {baseline: baseline?.report ?? null, candidate: candidate.report, delta};
}

const product = audit(root, args.base ?? (args['working-tree'] ? 'HEAD' : null), head, 'product');
const host = args['host-root'] ? audit(resolve(args['host-root']), args['host-base'],
  args['host-head'] || args['host-base'] ? resolveCommit(args['host-root'], args['host-head'] ?? 'HEAD') : null, 'host') : null;
const repoRoot = execFileSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], {encoding: 'utf8'}).trimEnd();
const prefix = relative(repoRoot, root).split(sep).join('/');
const repositoryHygiene = prefix ? auditHygiene(new Map([...readSnapshot(repoRoot, head).files]
  .filter(([file]) => !file.startsWith(prefix + '/')))) : [];
const result = {schema: 3, product, host, repositoryHygiene};
if (args.json) {
  const file = resolve(args.json);
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, JSON.stringify(result, null, 2) + '\n', {flag: 'wx'});
}
console.log(markdown(result));
