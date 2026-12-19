/** Static AST guard verifying browser UI scripts have zero undeclared free identifiers (catches refactor closure leaks). */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import { managedProgramFiles } from '../native-runtime/program-integrity.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const UI_FILES = [
  'native-life/life.js', 'native-life/private-ui.js', 'native-life/continuity-ui.js',
  'native-life/continuity-tools-ui.js', 'native-life/registry-ui.js', 'native-life/novel-ui.js',
  'native-life/dispatch-ui.js',
  'native-life/thought-ui.js', 'native-life/assets.js', 'native-life/notebook-ui.js', 'native-life/gallery-ui.js',
  'native-life/portrait-ui.js', 'native-life/wallpaper-ui.js', 'native-life/qq.js',
  ...managedProgramFiles.filter(file => file.startsWith('starmap/') && file.endsWith('.js')),
  'home/home.js', 'ui/app.js',
];

const BROWSER_GLOBALS = new Set([
  'window', 'document', 'location', 'history', 'navigator', 'console', 'fetch', 'URL', 'URLSearchParams',
  'Headers', 'Request', 'Response', 'AbortController', 'AbortSignal', 'WebSocket', 'Event', 'CustomEvent',
  'HTMLElement', 'Element', 'Node', 'NodeList', 'FormData', 'Blob', 'File', 'FileReader', 'Image', 'Option',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame',
  'queueMicrotask', 'structuredClone', 'crypto', 'performance', 'Intl', 'JSON', 'Math', 'Date', 'Number',
  'String', 'Boolean', 'Array', 'Object', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Symbol', 'Promise', 'Error',
  'TypeError', 'SyntaxError', 'RangeError', 'ReferenceError', 'RegExp', 'BigInt', 'Reflect', 'Proxy',
  'Uint8Array', 'Uint16Array', 'Uint32Array', 'Int8Array', 'Int16Array', 'Int32Array', 'Float32Array',
  'Float64Array', 'ArrayBuffer', 'DataView', 'TextEncoder', 'TextDecoder', 'atob', 'btoa',
  'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'parseInt', 'parseFloat',
  'isNaN', 'isFinite', 'Infinity', 'NaN', 'undefined', 'globalThis', 'localStorage', 'sessionStorage',
  'alert', 'confirm', 'prompt', 'MutationObserver', 'ResizeObserver', 'IntersectionObserver', 'Audio',
  'MediaRecorder', 'CSS', 'getComputedStyle', 'matchMedia', 'dispatchEvent', 'addEventListener',
  'removeEventListener', 'DOMParser', 'XMLSerializer', 'ReadableStream', 'WritableStream', 'TransformStream',
  'HTMLCanvasElement', 'HTMLImageElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLButtonElement',
  'PointerEvent', 'KeyboardEvent', 'MouseEvent', 'WheelEvent', 'FocusEvent', 'InputEvent', 'ClipboardEvent',
  'FileList', 'DataTransfer', 'scrollTo', 'devicePixelRatio', 'innerWidth', 'innerHeight', 'arguments',
  'this', 'AudioContext', 'createImageBitmap', 'BroadcastChannel', 'DOMException', 'getSelection',
]);

function loadTypeScript() {
  const candidates = [
    process.env.WHALELIFE_ROOT,
    resolve(ROOT, '..', '..', 'whalelife-gemini-host'),
    resolve(ROOT, '..', '..', 'whalelife-pinned'),
    resolve(ROOT, '..', '..', 'whalelife-qx'),
  ].filter(Boolean);
  for (const dir of candidates) {
    const pkg = join(dir, 'package.json');
    if (!existsSync(pkg)) continue;
    try { return createRequire(pkg)('typescript'); } catch {}
  }
  return null;
}

function findUndeclared(ts, filePath, source) {
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const scopes = [new Set()];
  const declareName = name => scopes[scopes.length - 1].add(name);
  const declareBinding = node => {
    if (!node) return;
    if (ts.isIdentifier(node)) declareName(node.text);
    else if (ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node)) {
      for (const el of node.elements) if (ts.isBindingElement(el)) declareBinding(el.name);
    }
  };
  const hoist = stmts => {
    for (const s of stmts) {
      if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) && s.name) declareName(s.name.text);
      else if (ts.isVariableStatement(s)) {
        for (const d of s.declarationList.declarations) declareBinding(d.name);
      } else if (ts.isImportDeclaration(s) && s.importClause) {
        if (s.importClause.name) declareName(s.importClause.name.text);
        const nb = s.importClause.namedBindings;
        if (nb && ts.isNamespaceImport(nb)) declareName(nb.name.text);
        if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) declareName(el.name.text);
      }
    }
  };
  const undeclared = [];
  const isDeclared = name => BROWSER_GLOBALS.has(name) || scopes.some(s => s.has(name));
  const visit = node => {
    if (ts.isSourceFile(node)) { hoist(node.statements); node.statements.forEach(visit); return; }
    if (ts.isBlock(node)) { scopes.push(new Set()); hoist(node.statements); node.statements.forEach(visit); scopes.pop(); return; }
    if (ts.isSwitchStatement(node)) {
      visit(node.expression);
      scopes.push(new Set());
      for (const c of node.caseBlock.clauses) {
        if (ts.isCaseClause(c)) visit(c.expression);
        hoist(c.statements);
        c.statements.forEach(visit);
      }
      scopes.pop();
      return;
    }
    if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node)) {
      scopes.push(new Set());
      if (node.name && ts.isIdentifier(node.name)) declareName(node.name.text);
      for (const p of node.parameters) { declareBinding(p.name); if (p.initializer) visit(p.initializer); }
      if (node.body) {
        if (ts.isBlock(node.body)) { hoist(node.body.statements); node.body.statements.forEach(visit); }
        else visit(node.body);
      }
      scopes.pop();
      return;
    }
    if (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      scopes.push(new Set());
      if (node.initializer && ts.isVariableDeclarationList(node.initializer)) {
        for (const d of node.initializer.declarations) declareBinding(d.name);
      }
      ts.forEachChild(node, visit);
      scopes.pop();
      return;
    }
    if (ts.isCatchClause(node)) {
      scopes.push(new Set());
      if (node.variableDeclaration) declareBinding(node.variableDeclaration.name);
      if (node.block) { hoist(node.block.statements); node.block.statements.forEach(visit); }
      scopes.pop();
      return;
    }
    if (ts.isPropertyAccessExpression(node)) { visit(node.expression); return; }
    if (ts.isPropertyAssignment(node)) {
      if (ts.isComputedPropertyName(node.name)) visit(node.name.expression);
      visit(node.initializer);
      return;
    }
    if (ts.isShorthandPropertyAssignment(node)) {
      if (!isDeclared(node.name.text)) {
        const pos = sf.getLineAndCharacterOfPosition(node.name.getStart(sf));
        undeclared.push(`L${pos.line + 1}:${node.name.text}`);
      }
      return;
    }
    if (ts.isVariableDeclaration(node)) { declareBinding(node.name); if (node.initializer) visit(node.initializer); return; }
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isExportSpecifier(node) || ts.isMetaProperty(node)) return;
    if (ts.isLabeledStatement(node)) { visit(node.statement); return; }
    if (ts.isBreakStatement(node) || ts.isContinueStatement(node)) return;
    if (ts.isIdentifier(node)) {
      const p = node.parent;
      if (ts.isPropertyAssignment(p) && p.name === node) return;
      if (ts.isBindingElement(p) && (p.propertyName === node || p.name === node)) return;
      if (ts.isParameter(p) && p.name === node) return;
      if ((ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p)) && p.name === node) return;
      if (!isDeclared(node.text)) {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        undeclared.push(`L${pos.line + 1}:${node.text}`);
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return undeclared;
}

test('all production browser UI scripts have zero undeclared identifiers', t => {
  const ts = loadTypeScript();
  if (!ts) { t.skip('TypeScript not available in host checkout'); return; }
  const findings = [];
  for (const rel of UI_FILES) {
    const full = join(ROOT, rel);
    const bad = findUndeclared(ts, full, readFileSync(full, 'utf8'));
    if (bad.length) findings.push(`${rel}: ${bad.join(', ')}`);
  }
  assert.deepEqual(findings, []);
});
