import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {classify, isSource, analyzeFile, managedDeployment, moduleGraph} from './arch-audit-structure.mjs';

const require = createRequire(resolve(process.env.WHALELIFE_ROOT || '.', 'package.json'));
const ts = require(process.env.QX_TS_PATH || 'typescript');
const read = (file, text) => analyzeFile(ts, file, text);

test('owned product, owned host, vendored, generated, archive, fixtures and ops stay distinct', () => {
  for (const [path, expected] of Object.entries({
    'native-runtime/start.mjs':'production','native-life/index.ts':'production','desktop/Program.cs':'production',
    'room/src/upstream/kit.js':'third-party','vendor/ui.js':'third-party','room/room.bundle.js':'generated',
    'module/test.test.mjs':'unit-test','tests/browser.py':'integration-test','verify-v07/read.mjs':'acceptance',
    'migration/windows/inventory.mjs':'migration','dialogue-study/lab.mjs':'acceptance',
    'tools/arch-audit.mjs':'tool','migration-v07/dry-run.mjs':'migration','installer/Start-QX.ps1':'installer',
    'docs/archive/early.md':'archive','install-v06/Install-QX.ps1':'archive','room/logo.png':'asset','docs/current.md':'doc'
  })) assert.equal(classify(path), expected, path);
  assert.equal(classify('core/app.ts', 'host'), 'production-host');
  assert.ok(isSource('index.mts')); assert.ok(!isSource('desktop/Program.cs'));
});

test('real parser token boundaries count multiline interpolated template, regex and JSDoc trivia once', () => {
  const src = ['/** prose',' * still prose',' */','const t = \x60start \x24{1 + 2}',
    '// literal, not a comment','/* inside the template */','\x60; // real comment',
    '', 'const rx = /[/*]/g;', '// trailing only', ''].join('\n');
  assert.deepEqual(read('sample.ts', src).lines, {total:10, code:5, comment:4, blank:1});
  assert.deepEqual(read('x.js', '').lines, {total:0, code:0, comment:0, blank:0});
  assert.deepEqual(read('x.js', '\n').lines, {total:1, code:0, comment:0, blank:1});
});

test('functions, arrow, methods and nested decisions have non-overlapping branch responsibility', () => {
  const src = [
    'export function outer(x, y) {',
    '  const small = z => z && y ? 1 : 2;',
    '  if (x) { if (y) return small(x); }',
    '}', 'export class Cart { run(v) { return v || 0; } }'
  ].join('\n');
  const f = read('a.ts', src).functions;
  assert.deepEqual(f.map(n => [n.name,n.kind,n.line,n.parameters,n.complexity,n.depth]), [
    ['outer','function',1,2,3,2],['small','arrow',2,1,3,0],['run','method',5,1,2,0]
  ]);
  assert.equal(read('elsewhere.ts', src).functions[0].fingerprint, f[0].fingerprint);
  assert.equal(read('m.js', "export const o={['never-print-this']() {}};").functions[0].name, '<computed>');
});

test('literal static vs dynamic cycles; computed import and unknown relative stay unresolved', () => {
  const files = [
    read('src/a.ts', "import {b} from './b.js'; export const a=b;"),
    read('src/b.ts', "export const b=1; import('./a.js'); import(name); import('./missing.js');"),
    read('src/s.ts', "import './t.ts';"),read('src/t.ts',"import './s.ts';"),
    read('src/u.ts',"import type { T } from './w.ts'; export const u=0;"),
    read('src/w.ts',"import './u.ts'; export type T = 0;")
  ];
  const graph = moduleGraph(files);
  assert.deepEqual(graph.staticCycles, [['src/s.ts','src/t.ts']]);
  assert.deepEqual(graph.cyclesIfDynamicIncluded, [['src/a.ts','src/b.ts'],['src/s.ts','src/t.ts']]);
  assert.deepEqual(graph.unresolved.map(r=>[r.spec,r.line]), [[null,1],['./missing.js',1]]);
});

test('export candidate follows its defining module, alias/reexport/namespace and dynamic conservatively', () => {
  const files = [
    read('a.js', 'export const x=1, seen=2, never=0, $=3;'),
    read('b.js', 'export const x=1;'),read('c.js','export const compiled=1;'),
    read('entry.js', "import {x as y} from './a.js'; export {seen as z} from './a.js'; import('./c.js'); import './b.js';")
  ];
  const candidates = moduleGraph(files).unreferencedExports.map(r=>r.file+':'+r.name);
  assert.deepEqual(candidates.sort(), ['a.js:$','a.js:never','b.js:x','entry.js:z']);
  assert.ok(moduleGraph(files).unreferencedExports.every(r => r.line === 1 && r.references === 0));
});

test('managed plugin resolves both deployment directions, never overrides physical paths or guesses unmanaged paths', () => {
  const manifest = 'native-runtime/program-integrity.mjs';
  const files = new Map([
    ['native-life/index.ts', {text:"import {load} from './nested/use.mjs'; import('./bridge/use.mjs'); import('./bad.mjs'); import('./unlisted.mjs'); import('./中文.mjs'); import(name);"}],
    ['native-life/glue.mjs', {text:'export const glue=1;'}],
    ['native-life/same.mjs', {text:'export const same=2;'}],
    ['native-life/bridge/use.mjs', {text:'export const bridge=2;'}],
    ['unlisted.mjs', {text:'export const unlisted=2;'}],
    ['native-life/中文.mjs', {text:'export const title=2;'}],
    ['nested/use.mjs', {text:"import {same} from '../same.mjs'; export const load=(await import('../glue.mjs')).glue+same;"}],
    ['bridge/use.mjs', {text:'export const bridge=1;'}],
    ['same.mjs', {text:'export const same=1;'}],
    ['outside.mjs', {text:"import('./glue.mjs');"}],
    ['native-life/link.mjs', {type:'symlink'}],
  ].map(([p, entry]) => [p, {type:'file', ...entry}]));
  const rows = [...files].filter(([, x]) => x.text).map(([p, x]) => read(p, x.text));
  files.set(manifest, {type:'file', text:"throw Error('never execute'); export const managedProgramFiles=Object . freeze(['index.ts','glue.mjs','same.mjs','bridge/use.mjs','nested/use.mjs','link.mjs','中文.mjs']);"});
  const deployed = managedDeployment(ts, files);
  assert.equal(deployed.has('link.mjs'), false);
  assert.equal(deployed.get('中文.mjs'), 'native-life/中文.mjs');
  const graph = moduleGraph(rows, files.keys(), deployed);
  assert.deepEqual(graph.edges.map(({from,to,via}) => [from,to,via]), [
    ['native-life/index.ts','nested/use.mjs','managed-plugin'],
    ['native-life/index.ts','native-life/bridge/use.mjs',undefined],
    ['native-life/index.ts','native-life/中文.mjs',undefined],
    ['nested/use.mjs','same.mjs',undefined],
    ['nested/use.mjs','native-life/glue.mjs','managed-plugin']
  ]);
  assert.deepEqual(graph.unresolved.map(r => r.spec), ['./bad.mjs','./unlisted.mjs',null,'./glue.mjs']);
  assert.match(graph.unresolved.find(r => r.spec === null).expressionKey, /^[a-f0-9]{64}$/);
  assert.ok(!graph.unreferencedExports.some(e => e.file === 'nested/use.mjs' && e.name === 'load'));
  files.set(manifest, {type:'file', text:"export const managedProgramFiles=['index.ts','glue.mjs'];"});
  const historic = moduleGraph(rows, files.keys(), managedDeployment(ts, files));
  assert.ok(historic.unresolved.some(r => r.spec === './nested/use.mjs'));
  assert.ok(historic.unresolved.some(r => r.file === 'nested/use.mjs' && r.spec === '../glue.mjs'));
  files.set(manifest, {type:'file', text:"export const managedProgramFiles=['index.ts', ...other()];"});
  assert.equal(managedDeployment(ts, files).size, 0);
});
