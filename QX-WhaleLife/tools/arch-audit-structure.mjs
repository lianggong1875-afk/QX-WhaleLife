// Source census for one immutable file set; it never resolves imports on the live filesystem.
import {createHash} from 'node:crypto';
import {posix} from 'node:path';

export const isSource = path => /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path);

export function classify(path, scope = 'product') {
  const base = posix.basename(path);
  if (/(^|\/)(?:node_modules|vendor|upstream|third[_-]party)\//i.test(path)) return 'third-party';
  if (/(^|\/)(?:archive|archives|audit|install-v\d+)\/|^native-runtime\/qx-life-v.*\.json$/i.test(path)) return 'archive';
  if (/(^|\/)(?:dist|build|obj|bin\/(?:Debug|Release)|generated|coverage|__pycache__)\//i.test(path) ||
      /(?:\.bundle|\.min)\.[cm]?[jt]s$|\.map$|\.tsbuildinfo$/i.test(base)) return 'generated';
  if (/\.(md|txt|rst)$/i.test(base) || /^licen[sc]e\b/i.test(base)) return 'doc';
  if (/^(?:verify-v\d+|host-trials|dialogue-study|performance-lab)\/|(?:^|\/)(?:e2e|acceptance)\//i.test(path) || /^(?:accept-|Invoke-QX-Acceptance|Test-QX-(?:Tray|Desktop))/i.test(base)) return 'acceptance';
  if (/(^|\/)(?:integration|fixtures?|__fixtures__)\//i.test(path) || /(?:^|[.-])(?:probe|fixture|sim|smoke)(?:[.-]|$)/i.test(base) ||
      /^(?:fake-|verify-|stress-)|(?:browser|render)-test\./i.test(base)) return 'integration-test';
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(base)) return 'unit-test';
  if (/(^|\/)(?:tests?|__tests__)\//i.test(path) || /^test[-_]/i.test(base)) return 'integration-test';
  if (/(^|\/)(?:tools|benchmarks|context-audit-v\d+|memory-bench-v\d+|language-v\d+)\//i.test(path) || /^rebuild\.[mc]?js$/i.test(base)) return 'tool';
  if (/^(?:installer|scripts)\//i.test(path) || /^(?:Install|Deploy|Start|Open|Update)-.*\.ps1$/i.test(base)) return 'installer';
  if (/^migration(?:-v\d+|\/windows)\//.test(path) || /(?:^|\/)(?:migrations\/|migration\/.*(?:import|dry-run)|Import-[^/]+\.ps1$)/i.test(path)) return 'migration';
  if (/\.(?:jsonl?|ya?ml|toml|csproj)$/i.test(base) || base.startsWith('.')) return 'config';
  if (isSource(path) || /\.(?:cs|xaml|html|css|ps1|sh|py)$/i.test(base)) return scope === 'host' ? 'production-host' : 'production';
  if (/\.(?:png|jpe?g|gif|webp|svg|ico|woff2?|glb|wasm|zip|exe|dll)$/i.test(base)) return 'asset';
  return 'other';
}

// Parser-delimited leaves distinguish a real comment from "//" in template tails, regex or JSX.
// In the gaps between leaves only trivia remains; a mixed code/comment line counts as code.
function lineCounts(ts, sf) {
  const text = sf.text;
  const total = text ? sf.getLineStarts().length - Number(/[\n\r\u2028\u2029]$/.test(text)) : 0;
  const kinds = new Uint8Array(total); // blank, comment, code
  const line = at => sf.getLineAndCharacterOfPosition(at).line;
  let previous = 0;
  function gap(end) {
    const trivia = text.slice(previous, end);
    for (const m of trivia.matchAll(/\/\/[^\n\r\u2028\u2029]*|\/\*[\s\S]*?(?:\*\/|$)|^#![^\n\r]*/g)) {
      const from = previous + m.index;
      for (let i = line(from); i <= line(from + m[0].length - 1); i++) if (!kinds[i]) kinds[i] = 1;
    }
  }
  function visit(node) {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    if (node.kind > ts.SyntaxKind.LastToken) { for (const child of node.getChildren(sf)) visit(child); return; }
    if (node.kind === ts.SyntaxKind.EndOfFileToken || node.end <= previous) return;
    const start = node.getStart(sf);
    gap(start);
    if (start < node.end) kinds.fill(2, line(start), line(node.end - 1) + 1);
    previous = node.end;
  }
  visit(sf);
  gap(text.length);
  const lines = {total, code: 0, comment: 0, blank: 0};
  for (const k of kinds) lines[['blank', 'comment', 'code'][k]]++;
  return lines;
}

function functionInfo(ts, sf, node, file, lineOf) {
  const K = ts.SyntaxKind;
  const loops = [K.IfStatement,K.ForStatement,K.ForInStatement,K.ForOfStatement,K.WhileStatement,K.DoStatement,K.SwitchStatement];
  let complexity = 1, depth = 0;
  function visit(n, level) {
    if (ts.isFunctionLike(n)) return;
    const branch = loops.includes(n.kind) || n.kind === K.CatchClause;
    if (branch || n.kind === K.ConditionalExpression || ts.isBinaryExpression(n) &&
        [K.AmpersandAmpersandToken,K.BarBarToken,K.QuestionQuestionToken].includes(n.operatorToken.kind)) complexity++;
    const next = level + Number(branch || n.kind === K.TryStatement);
    depth = Math.max(next, depth);
    ts.forEachChild(n, c => visit(c, next));
  }
  visit(node.body, 0);
  const parent = node.parent;
  const label = node.name ?? ((ts.isPropertyAssignment(parent) || ts.isVariableDeclaration(parent)) && parent.name);
  let name = '<closure>';
  if (label) name = ts.isIdentifier(label) || ts.isPrivateIdentifier(label) ? label.text : '<computed>';
  else if (ts.isConstructorDeclaration(node)) name = 'constructor';
  let kind = 'method';
  if (ts.isArrowFunction(node)) kind = 'arrow';
  else if (ts.isFunctionExpression(node)) kind = 'function-expr';
  else if (ts.isFunctionDeclaration(node)) kind = 'function';
  const line = lineOf(node.getStart(sf));
  return {file, name, kind, line, lines: lineOf(node.end - 1) - line + 1, parameters: node.parameters.length,
    complexity, depth, test: ts.isCallExpression(parent) && /^(?:it|test|describe)$/.test(parent.expression.getText(sf)),
    fingerprint: createHash('sha256').update(node.body.getText(sf)).digest('hex')};
}

// "*" means an unknown member may be consumed (namespace, dynamic import, CJS).
function imported(ts, n) {
  const list = n.importClause?.namedBindings ?? n.exportClause;
  if (n.importClause?.isTypeOnly || n.isTypeOnly) return null;
  const names = n.importClause?.name ? ['default'] : [];
  if (!list) return ts.isExportDeclaration(n) ? ['*'] : names;
  if (!list.elements) return ['*'];
  for (const el of list.elements) if (!el.isTypeOnly) names.push((el.propertyName ?? el.name).text);
  return names.length || !list.elements.length ? names : null;
}

export function analyzeFile(ts, file, text, onAst, scope = 'product') {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const lineOf = pos => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const functions = [], imports = [], exports = [];
  function visit(n) {
    const line = () => lineOf(n.getStart(sf));
    if (ts.isFunctionLike(n) && n.body) functions.push(functionInfo(ts, sf, n, file, lineOf));
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteralLike(n.moduleSpecifier)) {
      const names = imported(ts, n);
      if (names) imports.push({spec:n.moduleSpecifier.text, dynamic:false, names, line:line()});
    } else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
        ts.isIdentifier(n.expression) && n.expression.text === 'require' && /\.(?:cjs|cts)$/i.test(file))) {
      const arg = n.arguments[0], spec = arg && ts.isStringLiteralLike(arg) ? arg.text : null;
      imports.push({spec, dynamic:true, names:['*'], line:line(),
        ...(spec === null && arg ? {expressionKey:createHash('sha256').update(arg.getText(sf)).digest('hex')} : {})});
    }
    if (n.parent === sf) {
      const add = (name, at=n) => exports.push({name, line:lineOf(at.getStart(sf))});
      if (ts.isExportDeclaration(n) && !n.isTypeOnly && n.exportClause) {
        if (ts.isNamedExports(n.exportClause)) { for (const el of n.exportClause.elements) if (!el.isTypeOnly) add(el.name.text, el); }
        else add(n.exportClause.name.text);
      } else if (n.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
        if (n.modifiers.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) add('default');
        else if (ts.isVariableStatement(n)) {
          for (const d of n.declarationList.declarations) if (ts.isIdentifier(d.name)) add(d.name.text, d);
        } else if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n) || ts.isEnumDeclaration(n)) && n.name) add(n.name.text);
      } else if (ts.isExportAssignment(n) && !n.isExportEquals) add('default');
    }
    ts.forEachChild(n, visit);
  }
  visit(sf);
  onAst?.(sf);
  return {file, cat:classify(file, scope), lines:lineCounts(ts, sf), functions, imports, exports,
    parseErrors:sf.parseDiagnostics.map(d => ({code:d.code, line:lineOf(d.start ?? 0)}))};
}

// Tarjan components, as in the original census. A component is not a claimed execution order.
function findCycles(graph) {
  let index = 0;
  const stack = [], onStack = new Set(), indices = new Map(), low = new Map(), cycles = [];
  function strong(v) {
    indices.set(v, index); low.set(v, index++); stack.push(v); onStack.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!indices.has(w)) { strong(w); low.set(v, Math.min(low.get(v), low.get(w))); }
      else if (onStack.has(w)) low.set(v, Math.min(low.get(v), indices.get(w)));
    }
    if (low.get(v) !== indices.get(v)) return;
    const component = [];
    let w;
    do { w = stack.pop(); onStack.delete(w); component.push(w); } while (w !== v);
    if (component.length > 1 || graph.get(v)?.has(v)) cycles.push(component.sort());
  }
  for (const v of graph.keys()) if (!indices.has(v)) strong(v);
  return cycles.sort((a, b) => a[0].localeCompare(b[0]));
}

const extensions = ['.mjs','.js','.ts','.mts','.cjs','.cts','.jsx','.tsx'];
function targetOf(file, spec, paths) {
  const stem = posix.join(posix.dirname(file), spec);
  if (paths.has(stem)) return stem;
  const mapped = {'.js':['.ts','.tsx'], '.jsx':['.tsx'], '.mjs':['.mts'], '.cjs':['.cts']}[posix.extname(stem)];
  const choices = mapped ? mapped.map(ext => stem.slice(0, -posix.extname(stem).length) + ext) :
    extensions.flatMap(ext => [stem + ext, stem + '/index' + ext]);
  return choices.find(p => paths.has(p));
}

export function managedDeployment(ts, files) {
  const manifest = files.get('native-runtime/program-integrity.mjs')?.text;
  const deployed = new Map();
  if (!manifest) return deployed;
  const source = ts.createSourceFile('program-integrity.mjs', manifest, ts.ScriptTarget.Latest);
  const declaration = source.statements.filter(ts.isVariableStatement).flatMap(n => [...n.declarationList.declarations])
    .find(n => ts.isIdentifier(n.name) && n.name.text === 'managedProgramFiles');
  let array = declaration?.initializer;
  if (array && ts.isCallExpression(array) && array.arguments.length === 1 &&
      ts.isPropertyAccessExpression(array.expression) && array.expression.name.text === 'freeze' &&
      ts.isIdentifier(array.expression.expression) && array.expression.expression.text === 'Object') {
    array = array.arguments[0];
  }
  // Treat this snapshot's manifest as data, never load the module. A computed list is not evidence.
  if (!array || source.parseDiagnostics.length || !ts.isArrayLiteralExpression(array) ||
      !array.elements.every(ts.isStringLiteralLike)) return deployed;
  for (const entry of array.elements) {
    const target = entry.text;
    // Matches the managed plugin installer: bare names come from native-life, the rest from product root.
    if (target.includes('\\') || /^[a-z]:/i.test(target) ||
        target.split('/').some(part => !part || part === '.' || part === '..')) continue;
    const file = target.includes('/') ? target : 'native-life/' + target;
    if (files.get(file)?.type === 'file') deployed.set(target, file);
  }
  return deployed;
}

export function moduleGraph(rows, paths = rows.map(r => r.file), deployed = new Map()) {
  const known = new Set(paths), links = new Map(), refs = new Map(), unresolved = [];
  const installedAs = new Map([...deployed].map(([path, file]) => [file, path]));
  for (const {file, imports} of rows) for (const imp of imports) {
    if (imp.spec && !imp.spec.startsWith('.')) continue;
    const physical = imp.spec && targetOf(file, imp.spec, known);
    const mounted = installedAs.get(file);
    const to = physical || (imp.spec && mounted ? deployed.get(targetOf(mounted, imp.spec, deployed)) : undefined);
    if (!to) {
      const {line, spec, dynamic, expressionKey} = imp;
      unresolved.push({file, line, spec, dynamic, ...(expressionKey ? {expressionKey} : {})});
      continue;
    }
    const key = [file, to, imp.dynamic].join('\0');
    if (!links.has(key)) links.set(key, {from:file, to, dynamic:imp.dynamic, line:imp.line,
      ...(!physical ? {via:'managed-plugin'} : {})});
    if (!refs.has(to)) refs.set(to, new Set());
    for (const name of imp.names) refs.get(to).add(name);
  }
  const edges = [...links.values()];
  const graph = new Map(rows.map(r => [r.file, new Set()]));
  for (const e of edges) if (!e.dynamic) graph.get(e.from).add(e.to);
  const staticCycles = findCycles(graph);
  for (const e of edges) if (e.dynamic) graph.get(e.from).add(e.to);
  const unreferencedExports = [];
  for (const row of rows) {
    const used = refs.get(row.file);
    if (used?.has('*')) continue;
    for (const e of row.exports) if (!used?.has(e.name))
      unreferencedExports.push({file:row.file,...e, references:0});
  }
  return {edges, staticCycles, cyclesIfDynamicIncluded:findCycles(graph), unreferencedExports, unresolved};
}
