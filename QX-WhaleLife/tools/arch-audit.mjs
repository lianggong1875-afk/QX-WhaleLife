#!/usr/bin/env node
// Read-only architecture census for QX-WhaleLife.
// Usage: node tools/arch-audit.mjs [--root .] [--json out.json]
// TypeScript is reused from the pinned host checkout (or QX_TS_PATH) so the
// audit needs no install of its own. See docs/ARCHITECTURE-AUDIT.md for scope.
import {readdirSync, readFileSync, statSync, writeFileSync, existsSync, mkdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {dirname, extname, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const root = resolve(arg('--root', resolve(here, '..')));
const jsonOut = arg('--json', '');
const hostRoot = process.env.WHALELIFE_ROOT || resolve(root, '..', '..', 'whalelife-qx');
const git = (...gitArgs) => { try { return execFileSync('git', ['-C', root, ...gitArgs], {encoding: 'utf8'}).trim(); } catch { return null; } };
const gitHead = git('rev-parse', 'HEAD');
const explicitCommit = arg('--commit', '');
if (explicitCommit && gitHead && explicitCommit !== gitHead)
  throw Error(`--commit ${explicitCommit} is not this checkout's HEAD ${gitHead}`);
// Audit snapshots never feed back into the census; other tracked edits still
// mark the measured tree as dirty so a report cannot claim it is a clean SHA.
const dirtyCode = git('status', '--porcelain', '--', '.', ':(exclude)audit');
const measuredCommit = gitHead ?? (explicitCommit || null);
const measuredDirty = gitHead === null ? null : Boolean(dirtyCode);
const ts = (() => {
  try { return createRequire(join(hostRoot, 'package.json'))(process.env.QX_TS_PATH || 'typescript'); }
  catch (e) { throw Error(`TypeScript is required for the AST census (looked under WHALELIFE_ROOT=${hostRoot}): ${e.message}`); }
})();
const rel = p => relative(root, p).split(sep).join('/');
const CODE = new Set(['.mjs', '.js', '.ts', '.cjs']);
const FRONT = new Set(['.html', '.css', '.js']);

function walk(dir) {
  const out = [];
  for (const ent of readdirSync(dir, {withFileTypes: true})) {
    if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'audit') continue;
    const p = join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(p));
    else if (ent.isFile()) out.push(p);
  }
  return out;
}

function category(relPath) {
  const base = relPath.split('/').pop();
  if (base.endsWith('.test.mjs')) return 'test';
  if (/^(verify-|install-)/.test(relPath) || relPath.startsWith('installer/') || relPath.startsWith('tests/') ||
      relPath.startsWith('desktop/') || relPath.endsWith('resources.mjs')) return 'acceptance';
  if (relPath.startsWith('native-runtime/qx-life-v') && relPath.endsWith('-files.json')) return 'manifest';
  if (/\.(md|txt)$/i.test(base)) return 'doc';
  if (/\.(json|ya?ml)$/i.test(base)) return 'config';
  if (FRONT.has(extname(base)) && (relPath.startsWith('room/') || /\/(assets|starmap|ui)\//.test(relPath)) ||
      FRONT.has(extname(base)) && /^(life|private-ui|gallery-ui|portrait-ui|wallpaper-ui|novel-ui|qq|qq.html|qq.css|continuity-ui|registry-ui|assets\.|thought-ui)/.test(base)) return 'frontend';
  if (CODE.has(extname(base))) return relPath.startsWith('native-life/') || relPath.startsWith('native-runtime/') ? 'production-host' : 'production';
  return 'other';
}

function lineKinds(text, sf) {
  const kinds = new Array(sf.getLineAndCharacterOfPosition(text.length).line + 1).fill('blank');
  const lineOf = pos => sf.getLineAndCharacterOfPosition(pos).line;
  for (const st of sf.statements) { /* ensure positions are resolvable */ }
  const scan = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
  let tok;
  while ((tok = scan.scan()) !== ts.SyntaxKind.EndOfFileToken) {
    if (tok === ts.SyntaxKind.WhitespaceTrivia || tok === ts.SyntaxKind.NewLineTrivia) continue;
    if (tok === ts.SyntaxKind.SingleLineCommentTrivia || tok === ts.SyntaxKind.MultiLineCommentTrivia) {
      for (let l = lineOf(scan.getTokenPos()); l <= lineOf(scan.getTextPos()); l++) kinds[l] = kinds[l] === 'code' ? 'code' : 'comment';
    } else {
      // A multi-line template literal is code on every line it covers, not
      // only the line where its opening backtick appears.
      const start=lineOf(scan.getTokenPos()),end=lineOf(Math.max(scan.getTokenPos(),scan.getTextPos()-1));
      for(let l=start;l<=end;l++)kinds[l]='code';
    }
  }
  return kinds;
}

function metrics(file, text) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  const kinds = lineKinds(text, sf);
  const lines = {total: kinds.length, code: 0, comment: 0, blank: 0};
  for (const k of kinds) lines[k]++;
  const functions = [];
  const imports = [];
  const exports = new Set();
  const calls = new Map();
  const isTestCall = n => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && /^(test|it|describe)$/.test(n.expression.text);

  function visit(node, fnCtx, testCtx) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) imports.push({spec: node.moduleSpecifier.text, dynamic: false});
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) imports.push({spec: node.moduleSpecifier.text, dynamic: false});
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const target = node.arguments[0];
      if (target && ts.isStringLiteral(target)) imports.push({spec: target.text, dynamic: true});
      else imports.push({spec: null, dynamic: true, nonLiteral: true,
        expression: target ? target.getText(sf).slice(0, 160) : ''});
    }
    if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) for (const e of node.exportClause.elements) exports.add(e.name.text);
    if (ts.isVariableStatement(node) && node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
      for (const d of node.declarationList.declarations) if (ts.isIdentifier(d.name)) exports.add(d.name.text);
    }
    if (ts.isFunctionDeclaration(node) && node.name) {
      if (node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) exports.add(node.name.text);
      record(node, 'function', node.name.text, fnCtx, testCtx);
      fnCtx = node; testCtx = testCtx || isTestCall(node);
    } else if (ts.isClassDeclaration(node) && node.name && node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) exports.add(node.name.text);
    else if (ts.isMethodDeclaration(node)) { record(node, 'method', node.name?.getText?.(sf) ?? '?', fnCtx, testCtx); fnCtx = node; }
    else if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      const parentName = ts.isVariableDeclaration(node.parent) ? node.parent.name.getText(sf) :
        ts.isPropertyAssignment(node.parent) ? node.parent.name.getText(sf) : '<closure>';
      record(node, ts.isArrowFunction(node) ? 'arrow' : 'function-expr', parentName, fnCtx, testCtx);
      fnCtx = node; testCtx = testCtx || isTestCall(node.parent) || testCtx;
    }
    ts.forEachChild(node, child => visit(child, fnCtx, testCtx));
  }
  function record(node, kind, name, fnCtx, testCtx) {
    if (!node.body) return;
    const start = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
    const end = sf.getLineAndCharacterOfPosition(node.getEnd()).line;
    let complexity = 1, depth = 0, maxDepth = 0;
    const inc = n => { if (n.kind === ts.SyntaxKind.IfStatement || n.kind === ts.SyntaxKind.ForStatement ||
      n.kind === ts.SyntaxKind.ForInStatement || n.kind === ts.SyntaxKind.ForOfStatement || n.kind === ts.SyntaxKind.WhileStatement ||
      n.kind === ts.SyntaxKind.DoStatement || n.kind === ts.SyntaxKind.SwitchStatement || n.kind === ts.SyntaxKind.CatchClause ||
      n.kind === ts.SyntaxKind.ConditionalExpression || n.kind === ts.SyntaxKind.BinaryExpression &&
      [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(n.operatorToken.kind)) complexity++; };
    function walkBody(n, nested) {
      inc(n);
      const isCtl = n.kind === ts.SyntaxKind.IfStatement || n.kind === ts.SyntaxKind.ForStatement || n.kind === ts.SyntaxKind.ForInStatement ||
        n.kind === ts.SyntaxKind.ForOfStatement || n.kind === ts.SyntaxKind.WhileStatement || n.kind === ts.SyntaxKind.DoStatement ||
        n.kind === ts.SyntaxKind.SwitchStatement || n.kind === ts.SyntaxKind.TryStatement || n.kind === ts.SyntaxKind.CatchClause;
      const d = nested + (isCtl ? 1 : 0);
      if (d > maxDepth) maxDepth = d;
      ts.forEachChild(n, c => { if (!ts.isFunctionLike(c) && c !== node) walkBody(c, d); });
    }
    if (node.body && !ts.isFunctionLike(node.body)) walkBody(node.body, 0);
    functions.push({file, name, kind, test: Boolean(testCtx), line: start + 1, lines: end - start + 1, complexity, depth: maxDepth});
  }
  visit(sf, null, false);
  // Duplicate/overloaded names inside one file are kept; the report counts them.
  return {lines, functions, imports, exports: [...exports]};
}

const files = walk(root).map(p => ({p, rel: rel(p), cat: category(rel(p))}));
const summary = {files: {}, lines: {allFilesTotal: 0, codeFilesTotal: 0, codeFiles: 0, code: 0, comment: 0, blank: 0}, functions: {}, perCategory: {}};
for (const f of files) summary.files[f.cat] = (summary.files[f.cat] || 0) + 1;
const callbacks = new Map();
const parsed = [];
for (const f of files) {
  const ext = extname(f.rel);
  const text = readFileSync(f.p, 'utf8');
  const count = text.length ? text.split(/\r?\n/).length : 0;
  summary.lines.allFilesTotal += count;
  if (!CODE.has(ext)) { parsed.push({...f, text}); continue; }
  summary.lines.codeFiles++;
  summary.lines.codeFilesTotal += count;
  const m = metrics(f.rel, text);
  parsed.push({...f, text, ...m});
  summary.lines.code += m.lines.code; summary.lines.comment += m.lines.comment; summary.lines.blank += m.lines.blank;
  for (const fn of m.functions) {
    const k = fn.test ? 'testCallback' : fn.kind === 'arrow' ? 'arrowClosure' : fn.kind;
    summary.functions[k] = (summary.functions[k] || 0) + 1;
    const scope = f.cat === 'test' || f.cat === 'acceptance' ? 'fixture' : 'runtime';
    const bucket = callbacks.get(scope) || [];
    bucket.push({...fn, cat: f.cat}); callbacks.set(scope, bucket);
  }
  for (const k of Object.keys(summary.functions)) void k;
}

// Resolve only literal relative imports against project files. Static cycles
// and cycles that also allow dynamic edges are reported separately; dynamic
// expressions, package imports and unresolved relative strings are listed
// instead of being treated as absent dependencies.
const staticEdge = new Map(), allEdge = new Map();
const dynamicResolution = [];
for (const f of parsed) {
  if (!f.imports) continue;
  const staticSet = new Set(), allSet = new Set();
  for (const imp of f.imports) {
    if (imp.spec === null) {
      dynamicResolution.push({file: f.rel, resolved: false, kind: 'non-literal', expression: imp.expression});
      continue;
    }
    if (!imp.spec.startsWith('.')) {
      if (imp.dynamic) dynamicResolution.push({file: f.rel, resolved: false, kind: 'package-or-absolute', spec: imp.spec});
      continue;
    }
    const base = resolve(root, dirname(f.rel), imp.spec);
    const cands = [base, base + '.mjs', base + '.js', base + '.ts', join(base, 'index.mjs'), join(base, 'index.js'), join(base, 'index.ts')];
    const hit = cands.find(c => existsSync(c) && statSync(c).isFile());
    if (hit) { allSet.add(rel(hit)); if (!imp.dynamic) staticSet.add(rel(hit)); }
    else if (imp.dynamic) dynamicResolution.push({file: f.rel, resolved: false, kind: 'unresolved-relative', spec: imp.spec});
    else dynamicResolution.push({file: f.rel, resolved: false, kind: 'unresolved-static', spec: imp.spec});
    if (imp.dynamic && hit) dynamicResolution.push({file: f.rel, resolved: true, kind: 'resolved-relative', spec: imp.spec, target: rel(hit)});
  }
  staticEdge.set(f.rel, [...staticSet]);
  allEdge.set(f.rel, [...allSet]);
}
function findCycles(graph) {
  let index = 0; const stack = [], on = new Set(), idx = new Map(), low = new Map(), cycles = [];
  function strong(v) {
    idx.set(v, index); low.set(v, index); index++; stack.push(v); on.add(v);
    for (const w of graph.get(v) || []) {
      if (!graph.has(w)) continue;
      if (!idx.has(w)) { strong(w); low.set(v, Math.min(low.get(v), low.get(w))); }
      else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
    }
    if (low.get(v) === idx.get(v)) {
      const comp = []; let w;
      do { w = stack.pop(); on.delete(w); comp.push(w); } while (w !== v);
      if (comp.length > 1 || (graph.get(v) || []).includes(v)) cycles.push(comp.sort());
    }
  }
  for (const v of graph.keys()) if (!idx.has(v)) strong(v);
  return cycles;
}
const staticCycles = findCycles(staticEdge);
const cyclesWithDynamic = findCycles(allEdge);
const cycles = staticCycles;

const dynamic = parsed.flatMap(f => (f.imports || []).filter(i => i.dynamic).map(i => ({
  file: f.rel, spec: i.spec, nonLiteral: i.nonLiteral === true, expression: i.expression ?? null})));
const dynamicResolved = dynamicResolution.filter(d => d.resolved);
const unresolvedDynamic = dynamicResolution.filter(d => !d.resolved);

// Unreferenced exports: identifier never occurs outside its defining file (counting all files).
const exportRows = [];
const words = new Map();
for (const f of parsed) {
  for (const m of f.text.matchAll(/[A-Za-z_$][\w$]{2,}/g)) words.set(m[0], (words.get(m[0]) || 0) + 1);
}
for (const f of parsed) for (const name of f.exports || []) {
  const own = (f.text.match(new RegExp(`\\b${name}\\b`, 'g')) || []).length;
  const total = words.get(name) || 0;
  if (name !== 'default' && total <= own) exportRows.push({file: f.rel, name});
}

// Near-duplicate blocks: six consecutive substantive normalized lines shared by distinct files.
const blockMap = new Map(); let dupWindows = 0;
const norm = l => l.replace(/\s+/g, ' ').trim();
for (const f of parsed) {
  if (!CODE.has(extname(f.rel)) || f.cat === 'test' || f.cat === 'acceptance') continue;
  const ls = f.text.split(/\r?\n/).map(norm).filter(l => l && !/^(\}|\]|\)|;|\/\/|\/\*|\*)/.test(l) && l.length > 12);
  for (let i = 0; i + 5 < ls.length; i++) {
    const key = ls.slice(i, i + 6).join('\n');
    const set = blockMap.get(key) || new Set(); const before = set.size; set.add(f.rel); blockMap.set(key, set);
    if (set.size > 1 && f.rel !== [...set][before - 1]) dupWindows++;
  }
}
const dupGroups = [...blockMap.entries()].filter(([, s]) => s.size > 1).map(([k, s]) => ({files: [...s], sample: k.split('\n')[0].slice(0, 120)}));

const runtimeFns = callbacks.get('runtime') || [];
const fixtureFns = callbacks.get('fixture') || [];
const longFns = runtimeFns.filter(f => f.lines > 120).sort((a, b) => b.lines - a.lines);
const rawFiles = parsed.filter(f => f.lines && CODE.has(extname(f.rel))).map(f => ({file: f.rel, cat: f.cat, ...f.lines, functions: f.functions.length}));
const longModules = rawFiles.filter(f => (f.cat === 'production' || f.cat === 'production-host') && f.code > 400).sort((a, b) => b.code - a.code);
const stats = {
  schema: 2, generatedAt: new Date().toISOString(),
  measured: {commit: measuredCommit, dirtyTrackedCode: measuredDirty, root},
  caveats: [
    'LOC 以扫描行计：code/comment/blank 是逐行分类，行内代码结束后的尾注释记为 code。',
    '函数为 AST 函数节点：普通函数/方法/箭头或函数表达式（含内部闭包）/测试回调；宿主替换字符串不是可解析函数，不计入函数长度。',
    '复杂度=1+if/循环/switch/catch/?:/&&/||/??；嵌套=控制结构最大深度（try 计一层）。仅作排序线索，不是缺陷判定。',
    '未使用导出按标识符在全部文件中的出现次数启发式判断，动态字符串引用可能产生误报。',
    '重复块=生产代码中 6 行连续非平凡归一化文本在 2 个以上不同文件中出现；仅作线索。',
    'verify-*/install-*/installer/desktop/tests 计为验收脚本；test、acceptance 内函数记为 fixture，不混入业务函数长度榜。'
  ],
  totals: summary,
  astFunctions: {runtime: runtimeFns.length, fixture: fixtureFns.length, longOver120Runtime: longFns.length},
  longRuntimeFunctionsTop: longFns.slice(0, 25),
  longModulesTop: longModules.slice(0, 30),
  cycles: staticCycles,
  dependencyAnalysis: {
    staticCycles, cyclesIfDynamicIncluded: cyclesWithDynamic,
    note: 'cycles cover resolvable literal imports only; conditional/string-assembled loads and runtime hooks are not claimed as covered'
  },
  dynamicImports: {total: dynamic.length, literal: dynamic.filter(d => !d.nonLiteral).length,
    nonLiteral: dynamic.filter(d => d.nonLiteral).length,
    resolvedRelative: dynamicResolved, unresolved: unresolvedDynamic, samples: dynamic.slice(0, 40)},
  unreferencedExports: {heuristicCount: exportRows.length, samples: exportRows.slice(0, 60)},
  duplicateBlocks: {windows: dupWindows, groups: dupGroups.length, samples: dupGroups.slice(0, 25)},
  filesLargest: rawFiles.sort((a, b) => b.total - a.total).slice(0, 25)
};
if (jsonOut) { mkdirSync(dirname(resolve(jsonOut)), {recursive: true}); writeFileSync(resolve(jsonOut), JSON.stringify(stats, null, 1)); }
const p = s => process.stdout.write(s + '\n');
p(`# QX-WhaleLife architecture census (${measuredCommit ?? 'unknown'}${measuredDirty ? ' + dirty tracked code' : ''})`);
p(`files: ${JSON.stringify(summary.files)}`);
p(`lines: ${JSON.stringify(summary.lines)}`);
p(`functions: ${JSON.stringify(summary.functions)} -> runtime ${runtimeFns.length}, fixture ${fixtureFns.length}`);
p(`long runtime functions >120 lines: ${longFns.length}`);
for (const f of longFns.slice(0, 15)) p(`  ${f.lines}L c=${f.complexity} d=${f.depth} ${f.file}:${f.line} ${f.kind} ${f.name}`);
p(`long prod modules >400 code lines: ${longModules.length}`);
for (const f of longModules.slice(0, 15)) p(`  ${f.code} code / ${f.total} total  ${f.file}`);
p(`static-literal import cycles: ${staticCycles.length} ${staticCycles.slice(0, 5).map(c => '[' + c.join(' -> ') + ']').join(' ')}`);
p(`cycles if dynamic edges included: ${cyclesWithDynamic.length}`);
p(`dynamic imports: ${dynamic.length} literal ${dynamic.length - dynamic.filter(d => d.nonLiteral).length}, non-literal ${dynamic.filter(d => d.nonLiteral).length}; resolved relative ${dynamicResolved.length}, unresolved/uncovered ${unresolvedDynamic.length}`);
p(`unreferenced exports (heuristic): ${exportRows.length}`);
p(`duplicate 6-line windows: ${dupWindows}, groups: ${dupGroups.length}`);
if (jsonOut) p(`json: ${resolve(jsonOut)}`);
