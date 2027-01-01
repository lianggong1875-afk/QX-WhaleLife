import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {validateManifest} from './sdk.mjs';
import {verifyPackage, buildPackage} from './package.mjs';
import {openRegistry} from './store.mjs';

const m = JSON.parse(readFileSync(new URL('./example.json', import.meta.url), 'utf8'));
const a = 'fixture_a', b = 'fixture_b';
const ok = (store, action, values = {}, scope = a) => store.action(scope, {action, confirm: true, ...values});
const invoke = {capability: 'example.find', key: 'first', input: {query: '纸篷'}};
function init(t, file = ':memory:') {
  const store = openRegistry(file); t.after(() => store.close());
  const install = manifest => ok(store, 'install', {manifest}).modules.find(x => x.id === manifest.id);
  const enabled = manifest => {const row = install(manifest); return ok(store, 'enable', {module: row.id, rev: row.rev}).modules.find(x => x.id === manifest.id);};
  const grant = (row, capability = 'example.find') => ok(store, 'grant', {module: row.id, rev: row.rev, capability});
  return {store, install, enabled, grant};
}
test('new data-only package declares safe operators; code, paid and autonomous objects fail closed', () => {
  assert.equal(verifyPackage(buildPackage(m)).version, '1.0.0');
  for (const patch of [{code: 'a'}, {host: 'unverified'}, {migration: 'delete'}])assert.throws(() => validateManifest({...m, ...patch}));
  for (const patch of [{operator: 'constructor'}, {cost: 'paid'}, {autonomous: true}, {permission: 'full'}]) {
    const x = structuredClone(m); Object.assign(x.capabilities[0], patch); assert.throws(() => validateManifest(x));
  }
  const sealed = buildPackage(m); sealed.manifest.name = '篡改'; assert.throws(() => verifyPackage(sealed), {code: 'package-digest-mismatch'});
});
test('scope, permission, input attestation, archive preservation and idempotency', t => {
  const {store, enabled, grant} = init(t); const row = enabled(m);
  assert.throws(() => store.action(a, {action: 'grant', module: row.id, rev: row.rev, capability: 'example.find'}), {code: 'confirmation-required'});
  assert.throws(() => ok(store, 'invoke', invoke), {code: 'permission-required'});
  grant(row);
  assert.throws(() => ok(store, 'invoke', {...invoke, input: {query: '纸篷', extra: 'no'}}), {code: 'invalid-input'});
  const first = ok(store, 'invoke', invoke).result;
  assert.equal(first.status, 'completed'); assert.equal(first.cost, 0); assert.match(first.result.matches[0], /纸篷/u);
  assert.equal(ok(store, 'invoke', invoke).result.id, first.id);
  assert.equal(ok(store, 'read').receipts.length, 1);
  assert.equal(ok(store, 'read', {}, b).receipts.length, 0);
  assert.throws(() => ok(store, 'invoke', invoke, b), {code: 'permission-required'});
  assert.throws(() => ok(store, 'invoke', {...invoke, input: {query: '暖岩'}}), {code: 'idempotency-conflict'});
  const paused = ok(store, 'pause', {module: row.id, rev: row.rev}).modules[0];
  assert.equal(paused.ui, null); assert.equal(ok(store, 'read').grants.length, 0);
  assert.throws(() => ok(store, 'invoke', invoke), {code: 'permission-required'});
  assert.equal(ok(store, 'uninstall', {module: row.id, rev: paused.rev}).receipts[0].id, first.id);
  assert.equal(ok(store, 'read').modules[0].state, 'uninstalled');
  assert.ok(ok(store, 'read').events.every(x => x.scope === a && x.id && x.at && x.source));
});
test('multiple approved providers require an explicit choice, stale revisions and revoked permission fail', t => {
  const {store, enabled, grant} = init(t);
  const one = enabled(m), two = enabled({...m, id: 'second-module'});
  grant(one); grant(two);
  assert.throws(() => ok(store, 'invoke', invoke), {code: 'provider-selection-required'});
  assert.equal(ok(store, 'invoke', {...invoke, provider: two.id}).result.module, two.id);
  assert.throws(() => ok(store, 'revoke', {module: two.id, rev: two.rev+1, capability: 'example.find'}), {code: 'stale-revision'});
  ok(store, 'revoke', {module: two.id, rev: two.rev, capability: 'example.find'});
  assert.throws(() => ok(store, 'invoke', {...invoke, provider: two.id}), {code: 'permission-required'});
});
test('dependency pin, active-dependent refusal, upgrade migration fence', t => {
  const {store, install, enabled} = init(t);
  const owner = install(m);
  const depend = {...m, id: 'dependent-module', dependencies: [{id: m.id, version: m.version}]};
  const dep = install(depend);
  assert.throws(() => ok(store, 'enable', {module: dep.id, rev: dep.rev}), {code: 'dependency-unavailable'});
  const activeOwner = ok(store, 'enable', {module: owner.id, rev: owner.rev}).modules.find(x => x.id === owner.id);
  const activeDep = ok(store, 'enable', {module: dep.id, rev: dep.rev}).modules.find(x => x.id === dep.id);
  assert.throws(() => ok(store, 'disable', {module: activeOwner.id, rev: activeOwner.rev}), {code: 'active-dependent'});
  ok(store, 'disable', {module: dep.id, rev: activeDep.rev});
  const paused = ok(store, 'disable', {module: owner.id, rev: activeOwner.rev}).modules.find(x => x.id === owner.id);
  assert.throws(() => ok(store, 'upgrade', {rev: paused.rev, manifest: {...m, version: '2.0.0', dataVersion: 3, migration: 'retain-v1'}}), {code: 'unsupported-config-migration'});
  const upgraded = ok(store, 'upgrade', {rev: paused.rev, manifest: {...m, version: '2.0.0', dataVersion: 2, migration: 'retain-v1'}}).modules.find(x => x.id === owner.id);
  assert.equal(upgraded.version, '2.0.0'); assert.equal(upgraded.state, 'disabled');
  assert.equal(typeof enabled, 'function');
});
test('restart restores accepted configuration and exact receipt, cancellation never dispatches', t => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-registry-')); t.after(() => rmSync(dir, {recursive: true, force: true}));
  const file = join(dir, 'data.sqlite'), {store, enabled, grant} = init(t, file);
  grant(enabled(m));
  assert.throws(() => store.action(a, {action: 'invoke', ...invoke}, AbortSignal.abort()));
  assert.equal(ok(store, 'read').receipts.length, 0);
  const first = ok(store, 'invoke', invoke).result;
  store.close();
  const again = openRegistry(file); try {
    assert.equal(ok(again, 'read').modules[0].state, 'enabled');
    assert.equal(ok(again, 'invoke', invoke).result.id, first.id);
  } finally {again.close();}
});
