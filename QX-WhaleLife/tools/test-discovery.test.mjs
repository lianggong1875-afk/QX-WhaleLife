import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('test discovery includes nested tests but excludes dependencies and host flows', (t) => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const pattern = pkg.scripts.test.match(/"(\*\*\/\*\.test\.mjs)"$/)?.[1];
  assert.equal(pattern, '**/*.test.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'qx-test-discovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'new', 'deep'), { recursive: true });
  mkdirSync(join(dir, 'node_modules', 'dependency'), { recursive: true });
  const source = (name) => `import test from 'node:test'; test('${name}', () => {});\n`;
  writeFileSync(join(dir, 'root.test.mjs'), source('root sentinel'));
  writeFileSync(join(dir, 'new', 'deep', 'nested.test.mjs'), source('nested sentinel'));
  writeFileSync(join(dir, 'node_modules', 'dependency', 'unwanted.test.mjs'), "throw Error('unexpected');");
  writeFileSync(join(dir, 'new', 'host-flow.mjs'), "throw Error('unexpected');");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--test', pattern], { cwd: dir, encoding: 'utf8', env });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /root sentinel/);
  assert.match(result.stdout, /nested sentinel/);
});
