import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { typecheck } from './typecheck.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('native-life TypeScript boundaries pass against the paired host', () => {
  const { diagnostics } = typecheck();
  assert.deepEqual(diagnostics, []);
});

test('the paired host boundary rejects a wrong memory scope type', () => {
  const file = join(repoRoot, 'native-life', '__typecheck_negative__.ts');
  const source = [
    'import type { QxContext } from "./host-types.ts";',
    'declare const ctx: QxContext;',
    'ctx.memory.localFacts(123, { scopeOnly: true });',
    'ctx.sessions.registerContextProvider(123);',
  ].join('\n');
  const { diagnostics } = typecheck({ overrides: { [file]: source } });
  const wrongArguments = diagnostics.filter((item) => item.file && resolve(item.file) === file && /not assignable to parameter of type/u.test(item.text));
  assert.equal(wrongArguments.length, 2, JSON.stringify(diagnostics));
});
