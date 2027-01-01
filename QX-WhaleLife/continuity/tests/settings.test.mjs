import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openMemory} from '../../migration/index.mjs';
import {openContinuitySettings, QX_OWNER, isPrivateWebId} from '../settings.mjs';

test('native and opt-out are default; reversible changes persist without replacing memory', t => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-policy-'));
  let a, b;
  t.after(() => {
    try {a?.close();} finally {
      try {b?.close();} finally {rmSync(dir, {recursive: true, force: true});}
    }
  });
  openMemory(dir, QX_OWNER).close();
  a = openContinuitySettings(dir); b = openContinuitySettings(dir);
  const defaults = {revision: 0, mode: 'native', samples: false, cache: false, lean: false};
  assert.deepEqual(a.read(), defaults);
  assert.throws(() => a.update({...defaults, scope: 'qq'}), /invalid/);
  assert.throws(() => a.update({...defaults, cache: 1}), /invalid/);
  assert.deepEqual(a.update({...defaults, mode: 'guarded', samples: true, cache: true, lean: false}),
      {revision: 1, mode: 'guarded', samples: true, cache: true, lean: false});
  assert.throws(() => b.update(defaults), /changed/);
  assert.deepEqual(b.update({...defaults, revision: 1}), {...defaults, revision: 2});
  assert.deepEqual(a.read(), {...defaults, revision: 2});
});
test('first-person shortcut belongs to one session and never rewrites the common policy', t => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-full-first-'));
  openMemory(dir, QX_OWNER).close();
  const a = openContinuitySettings(dir), b = openContinuitySettings(dir);
  t.after(() => {a.close(); b.close(); rmSync(dir, {recursive: true, force: true});});
  const selected = 'web_'+'a'.repeat(32), other = 'web_'+'b'.repeat(32);
  const policy = a.update({...a.read(), mode: 'native', samples: true, cache: true, lean: true});
  assert.equal(a.fullFirst(selected), false);
  assert.equal(a.setFullFirst(selected, true), true);
  assert.equal(b.fullFirst(selected), true);
  assert.equal(b.fullFirst(other), false);
  assert.deepEqual(b.read(), policy);
  assert.throws(() => b.setFullFirst('qq_group', true), /invalid/);
  assert.throws(() => b.setFullFirst(selected, 1), /invalid/);
  assert.equal(b.setFullFirst(selected, false), false);
  assert.equal(a.fullFirst(selected), false);
  assert.deepEqual(a.read(), policy);
});
test('private id restricted and a linked memory DB refused', t => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-policy-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  assert.equal(isPrivateWebId('web_'+'a'.repeat(32)), true);
  assert.equal(isPrivateWebId('qq_'+'a'.repeat(32)), false);
  if (process.platform === 'win32')return;
  symlinkSync('/etc/passwd', join(dir, 'qx-memory.sqlite'));
  assert.throws(() => openContinuitySettings(dir), /not a managed/);
});
