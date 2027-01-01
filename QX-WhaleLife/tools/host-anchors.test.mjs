import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, copyFileSync, writeFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

test('host inventory checks both exit modes, pin and retired overlays', t => {
  const root = mkdtempSync(join(tmpdir(), 'qx-host-audit-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const host = join(root, 'host'), runtime = join(root, 'native-runtime'), script = join(root, 'tools', 'host-anchors.mjs');
  for (const dir of [join(root, 'tools'), runtime, join(host, 'core')])mkdirSync(dir, {recursive: true});
  copyFileSync(new URL('./host-anchors.mjs', import.meta.url), script);
  const git = (...args) => execFileSync('git', ['-C', host, ...args], {encoding: 'utf8'}).trim();
  git('init', '-q'); git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.org', 'commit', '--allow-empty', '--no-gpg-sign', '-qm', 'base');
  for (const name of ['index', 'session', 'qx-bridge', 'web'])writeFileSync(join(host, 'core', name+'.ts'), '');
  const pin = git('rev-parse', 'HEAD');
  const config = sha => writeFileSync(join(root, 'desktop-release.json'), JSON.stringify({whaleLifeCommit: sha}));
  writeFileSync(join(runtime, 'start.mjs'), "import('./loader.mjs')");
  const check = (ok, dir = host) => {
    for (const mode of [[], ['--json']]) {
      const r = spawnSync(process.execPath, [script, '--host', dir, ...mode], {encoding: 'utf8'});
      assert.equal(r.status, ok ? 0 : 1, r.stdout+r.stderr);
      if (mode.length)assert.equal(JSON.parse(r.stdout).ok, ok);
    }
  };
  config(pin); check(true); check(false, join(root, 'absent'));
  const diagnostic = dir => JSON.parse(
    spawnSync(process.execPath, [script, '--host', dir, '--json'], { encoding: 'utf8' }).stdout
  );
  const human = dir => spawnSync(process.execPath, [script, '--host', dir], { encoding: 'utf8' }).stdout;
  const valid = diagnostic(host);
  assert.equal(valid.pinError, null);
  assert.equal(valid.hostHeadError, null);
  const missing = diagnostic(join(root, 'absent'));
  assert.equal(missing.hostHead, null);
  assert.equal(typeof missing.hostHeadError, 'string');
  assert.ok(missing.hostHeadError);
  assert.match(human(join(root, 'absent')), /hostHeadError/);
  writeFileSync(join(root, 'desktop-release.json'), '{');
  const invalid = diagnostic(host);
  assert.equal(invalid.pin, null);
  assert.equal(typeof invalid.pinError, 'string');
  assert.ok(invalid.pinError);
  assert.match(human(host), /pinError/);
  config(pin);
  config('0'.repeat(40)); check(false); config(pin);
  writeFileSync(join(runtime, 'qx-model-host.mjs'), ''); check(false);
  rmSync(join(runtime, 'qx-model-host.mjs'));
  writeFileSync(join(runtime, 'loader.mjs'), 'registerHooks({})'); check(false);
});
