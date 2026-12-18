import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve, join} from 'node:path';
import {collectEvidence, groupEvidence} from './arch-audit-evidence.mjs';

const require = createRequire(join(resolve(process.env.WHALELIFE_ROOT || '.'), 'package.json'));
const ts = require(process.env.QX_TS_PATH || 'typescript');
function findings(files) {
  const records = Object.entries(files).flatMap(([name, source]) =>
    collectEvidence(ts, ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true), name));
  return groupEvidence(records);
}

test('equal regex values get both symbols/lines, no source text; flags/order/whitespace matter', () => {
  const p = '/(?:橙子|西柚)/';
  const groups = findings({
    'first.ts': '\nconst citrus = ' + p + 'iu;',
    'second.ts': 'const melon = /梨|桃/iu;\nconst taste = ' + p + 'ui;\nconst unflagged = ' + p + ';',
    'third.ts': 'const order = /(?:西柚|橙子)/iu; const literalSpace = /(?:橙子 |西柚)/iu;'
  });
  assert.deepEqual(groups.map(g => [g.kind, g.locations.map(l => [l.path,l.line,l.symbol])]), [
    ['duplicate-regex', [['first.ts',2,'citrus'],['second.ts',2,'taste']]]
  ]);
  assert.doesNotMatch(JSON.stringify(groups), /橙子|西柚/);
});

test('full blocks and guard pairs survive comments/layout but retain literal contents and source lines', () => {
  const source = 'function show(v) {\n if (!a) return;\n if (!b) return;\n return "a b";\n}';
  const groups = findings({
    'before.ts': source,
    'after.ts':'const render = v => { /*note*/ if (!a) return ; if (!b) return; return "a b"; };',
    'other.ts': source.replace('"a b"', '"a   b"').replaceAll('!b', '!other')
  });
  const block = groups.find(g => g.kind === 'duplicate-block');
  assert.deepEqual(block.locations.map(l => [l.symbol, l.line, l.endLine]), [['show', 2, 4],['render', 1, 1]]);
  assert.equal(groups.find(g => g.kind === 'repeated-guards').locations.length, 2);
  const changed = findings({'a.ts':source,'b.ts':source.replace('"a b"', '"a   b"')});
  assert.ok(!changed.some(g => g.kind === 'duplicate-block'));
});

test('only uncommented empty catch or lone simple defaults; keep rationale and real recovery out', () => {
  const groups = findings({'c.ts': `
    function one(){try { step() } catch {}}
    function two(){try { step() } catch(e){return []}}
    function note(){try { step() } catch {/* optional addon */}}
    function cancel(){try { step() } catch(e){if (e.cancelled) return; throw e}}
    function logging(){try { step() } catch(e){log(e);return false}}
  `});
  assert.deepEqual(groups.map(g => [g.kind,g.locations[0].symbol]), [['empty-catch','one'],['catch-default','two']]);
});

test('single unchanged parameter forwarding only; no transformed, optional, async, computed or default argument', () => {
  const groups = findings({'f.ts': `
    const keep = (x, y) => store.read(x, y);
    const swapped = (x, y) => store.read(y, x);
    const compute = x => lookup().read(x);
    const fallback = (x=1) => run(x);
    const addOne = x => run(x + 1);
    const safe = x => store?.read(x);
    async function promise(x) { return run(x) }
    const extra = x => run(x, null);
  `});
  assert.deepEqual(groups.map(g => [g.kind,g.locations[0].symbol]), [['forwarder','keep']]);
});

test('stable keys do not include file/name/location for duplicate groups or expose literals', () => {
  const regular = 'const a = /fixed private token/gu;';
  const before = findings({'a.ts': regular,'b.ts':regular});
  const after = findings({'moved.ts':'\n'+regular,'b.ts':regular.replace(' a ', ' changed ')});
  assert.deepEqual(after.map(g=>g.key),before.map(g=>g.key));
  assert.doesNotMatch(JSON.stringify(after),/fixed private token/);
});

test('syntax fingerprints retain const vs let, for slots and syntax affected by a newline', () => {
  const twins = (a, b) => findings({'one.ts': 'function first(){'+a+'}', 'two.ts':'function second(){'+b+'}'}).filter(g=>g.kind === 'duplicate-block');
  assert.equal(twins('let x = 3; use(x); done();','const x = 3; use(x); done();').length, 0);
  assert.equal(twins('start(); for (a; b;) work(); stop();','start(); for (; a; b) work(); stop();').length, 0);
  assert.equal(twins('test(); ping(); return delta;', 'test(); ping(); return\n delta;').length, 0);
});
