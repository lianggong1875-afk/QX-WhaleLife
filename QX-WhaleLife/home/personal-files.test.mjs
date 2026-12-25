import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { personalFiles, accessHomeFiles } from './personal-files.mjs';

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'qx-home-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, run: (op, write = true) => personalFiles(root, op, write) };
}

test('a note survives the creating session; plain browsing, UTF-8 paging, revision edits and moving use the same file', t => {
  const { root, run } = setup(t);
  assert.deepEqual(run({ action: 'list' }, false).entries, []);
  assert.equal(existsSync(join(root, 'personal-space')), false);
  assert.equal(run({ action: 'mkdir', path: '画室' }).kind, 'directory');
  const body = 'a'.repeat(8189) + '🌿\r\n' + '树影'.repeat(6500) + '\n最后一盏灯';
  assert.equal(run({ action: 'write', path: '便签.md', text: body }).ok, true);
  const original = run({ action: 'list' }).entries.find(entry => entry.name === '便签.md');
  let offset = 0, text = '';
  do {
    const page = personalFiles(root, { action: 'read', path: original.path, offset }, false);
    assert.equal(page.contentKind, 'partial');
    text += page.text;
    offset = page.nextOffset;
  } while (offset !== null);
  assert.equal(text, body);
  assert.equal(run({ action: 'search', query: '🌿\r\n树' }).entries[0].matched, 'text');
  assert.equal(run({ action: 'write', path: '便签.md', text: '误删原文' }).code, 'EEXIST');
  const changed = run({ action: 'write', path: '便签.md', revision: original.revision, text: '新的正文' });
  assert.equal(changed.ok, true);
  assert.equal(run({ action: 'write', path: '便签.md', revision: original.revision, text: '旧窗口' }).code, 'changed');
  assert.equal(run({ action: 'move', path: '便签.md', to: '画室' }).code, 'EEXIST');
  assert.equal(run({ action: 'move', path: '便签.md', to: '画室/想法.md' }).ok, true);
  assert.equal(readFileSync(join(root, 'personal-space', '画室', '想法.md'), 'utf8'), '新的正文');
  assert.equal(run({ action: 'read', path: '便签.md' }).code, 'ENOENT');
});

test('the file boundary honors the trusted mode, containment, binary metadata and existing granted root', async t => {
  const { root, run } = setup(t);
  assert.equal(run({ action: 'mkdir', path: '草稿' }, false).code, 'read-only');
  assert.equal(run({ action: 'read', path: '../outside.txt' }).code, 'outside');
  const outside = join(root, 'external');
  mkdirSync(outside);
  writeFileSync(join(outside, '测试.txt'), '外部夹具');
  run({ action: 'mkdir', path: '画室' });
  const home = join(root, 'personal-space');
  symlinkSync(outside, join(home, '快捷方式'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(run({ action: 'read', path: '快捷方式/测试.txt' }).code, 'link');
  linkSync(join(outside, '测试.txt'), join(home, '链接.txt'));
  assert.equal(run({ action: 'read', path: '链接.txt' }).code, 'not-file');
  assert.equal(run({ action: 'search', query: '外部夹具' }).entries.length, 0);
  writeFileSync(join(home, '音乐.bin'), Buffer.from([0, 1, 2]));
  assert.equal(run({ action: 'read', path: '音乐.bin' }).contentKind, 'metadata');
  const configPath = join(root, 'qx-workspace-notes.json');
  const change = config => writeFileSync(configPath, JSON.stringify(config));
  const open = (operation, current = true) => accessHomeFiles(root, operation, undefined, async () => current);
  const write = { action: 'write', path: '新.txt', text: '外部目标', space: 'external' };
  for (const permission of ['workspace', 'read-only']) {
    change(permission === 'read-only' ? { permission: 'workspace', readOnly: true, externalDirectory: outside } :
      { permission, externalDirectory: outside });
    assert.equal((await open(write)).code, permission === 'read-only' ? 'read-only' : 'outside');
    assert.equal(existsSync(join(outside, '新.txt')), false);
  }
  change({ permission: 'full' });
  assert.equal((await open(write)).code, 'outside');
  change({ permission: 'full', externalDirectory: outside });
  assert.equal((await open(write, false)).code, 'scope');
  assert.equal((await open(write)).ok, true);
  assert.equal(readFileSync(join(outside, '新.txt'), 'utf8'), '外部目标');
});
