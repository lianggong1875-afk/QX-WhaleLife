import test from 'node:test';
import assert from 'node:assert/strict';
import {auditHygiene, privateArtifactKind} from './arch-audit-hygiene.mjs';

test('sensitive artifacts: only repo path and fixed type, even if text access would throw', () => {
  const paths = ['.env.local', '.ssh/id_ed25519', 'cfg/secrets.json', 'storage/store.sqlite-wal',
    'native-data/sample.ts', 'diaries/2024.json', 'sessions/a/notes.md', 'keys/client.pfx'];
  const files = new Map(paths.map(path => [path, {get text() { throw Error('must not access'); }}]));
  const rows = auditHygiene(files);
  assert.deepEqual(rows.map(r => r.path).sort(), paths.sort());
  for (const item of rows) {
    assert.equal(item.kind, privateArtifactKind(item.path));
    assert.deepEqual(Object.keys(item).sort(), ['kind', 'path', 'reason']);
  }
  for (const path of ['.env.example', '.env.sample', 'native-life/private-native.ts', 'memory/index.mjs']) {
    assert.equal(privateArtifactKind(path), null);
  }
});

test('duplicate artifacts require a nonempty known blob and same family; legal notices are not removal clues', () => {
  const blob = {size: 100, oid: 'a'.repeat(40), get text() { throw Error('metadata only'); }};
  const files = new Map(['docs/page.md', 'old/page.md', 'app/portrait.png', 'docs/LICENSE.md', 'a.zip'].map(p => [p, blob]));
  files.set('other.doc.md', {size: 100, oid: null});
  files.set('other.png', {size: 0, oid: blob.oid});
  for (const p of ['linked/first.md', 'else/second.md']) files.set(p, {size: 100, oid: blob.oid, type: 'symlink'});
  const rows = auditHygiene(files);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].related, ['old/page.md']);
  assert.equal(rows[0].path, 'docs/page.md');
  assert.equal(rows[0].kind, 'identical-artifacts');
  assert.deepEqual(auditHygiene(new Map([...files].reverse())), rows);
});

test('logs, generated files, and large packed resources are review clues, not automatic corrections', () => {
  const files = new Map(['bin/engine.dll', 'logs/run.log', 'cache/tsconfig.tsbuildinfo', 'asset/large.glb',
    'docs/path.md', 'build/release.mjs'].map(path => [path, {size: path.includes('large') ? 6 * 1024 * 1024 : 12}]));
  const rows = new Map(auditHygiene(files).map(r => [r.path, r]));
  assert.equal(rows.get('logs/run.log').kind, 'log-or-temporary');
  assert.equal(rows.get('asset/large.glb').size, 6 * 1024 * 1024);
  assert.equal(rows.get('bin/engine.dll').kind, 'build-output');
  assert.equal(rows.get('cache/tsconfig.tsbuildinfo').kind, 'cache-or-generated');
  assert.equal(rows.has('docs/path.md'), false);
  assert.equal(rows.has('build/release.mjs'), false);
});

test('version directory candidates group source paths and do not imply obsolete fixtures, migrations or protocols', () => {
  const dirs = ['life-v99', 'nested/life-v99', 'data/sources-v1.4', 'verify-v07', 'install-v05',
    'migration-v10', 'protocols/adapter-v2', 'api-v1', 'docs/archive-v2', 'vendor/tool-v1'];
  const files = new Map(dirs.flatMap(d => ['a.ts', 'b.mjs'].map(f => [d + '/' + f, {}])));
  assert.deepEqual(auditHygiene(files).map(x => x.path), ['data/sources-v1.4', 'life-v99', 'nested/life-v99']);
});

test('source personal paths give only source file and line, not literal contents', () => {
  const files = new Map([
    ['src/a.ts', {text: 'const a = 1;\nconst p = "C:\\\\Users\\\\fixture_user_473\\\\dir";'}],
    ['src/b.mjs', {text: 'let file = "/home/fixture_user_473/data.bin";'}],
    ['src/c.mjs', {text: 'let file = "/home/<name>/file";'}],
    ['src/d.mjs', {text: 'let file = "C:/Users/Public/shared";'}],
  ]);
  const rows = auditHygiene(files);
  assert.deepEqual(rows.map(({path, line}) => [path, line]), [['src/a.ts', 2], ['src/b.mjs', 1]]);
  assert.ok(rows.every(r => r.kind === 'personal-absolute-path'));
  assert.ok(!JSON.stringify(rows).includes('fixture_user_473'));
});
