// Dedicated capacity run, not part of npm test. Synthetic zero-filled PCM, no
// recordings, users, network or real source files. Keep one payload at a time.
import {mkdtempSync, realpathSync, rmSync, statfsSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {strict as assert} from 'node:assert';
import {openAssetVault} from '../vault.mjs';
const MiB = 1024**2, logical = Math.round(412.7*MiB/2)*2, chunk = 4*MiB;
const root = realpathSync(tmpdir());
const {bavail, bsize} = statfsSync(root);
if (bavail*bsize<3*logical)throw Error('空间不足：至少需要 1.3 GiB 可用临时空间；未写入任何测试数据。');
function pcm(n, id) {
  const b = Buffer.alloc(n);
  b.write('RIFF'); b.writeUInt32LE(n-8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24);
  b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(n-44, 40); b.writeUInt32LE(id, 44);
  return b;
}
const temp = mkdtempSync(join(root, 'qx-asset-volume-')), dbFile = join(temp, 'qx-assets.sqlite');
const size = () => statSync(dbFile).size;
const started = performance.now();
let vault;
try {
  const loads = [];
  for (let round = 1; round <= 2; round++) {
    vault = openAssetVault(temp);
    const {batchId} = vault.begin('synthetic-pcm');
    for (let i = 0; i*chunk<logical; i++) {
      const result = vault.append(batchId, {name: '声音/合成 '+i+'.wav', bytes: pcm(Math.min(logical-i*chunk, chunk), i)});
      assert(result.ok);
      if (i === 50) {vault.close(); vault = openAssetVault(temp);}
    }
    const p = vault.seal(batchId);
    assert.equal(p.summary.bytes, logical);
    const r = vault.confirm(batchId, p.digest, p.items.map(x => x.id));
    assert(r.verified);
    assert.equal(r.imported, round === 1 ? Math.ceil(logical/chunk) : 0);
    const audited = vault.audit();
    assert.equal(audited.bytes, logical);
    assert.equal(audited.objects, p.items.length);
    loads.push({batchId, count: r.count, imported: r.imported, unchanged: r.unchanged, verified: r.verified, db: size()});
    vault.close();
  }
  const increase = loads[1].db-loads[0].db;
  assert(increase<MiB);
  vault = openAssetVault(temp);
  vault.retract(loads[1].batchId); assert.equal(vault.audit().bytes, logical);
  vault.retract(loads[0].batchId); assert.equal(vault.audit().bytes, 0);
  vault.cleanup();
  const after = size();
  console.log(JSON.stringify({test: 'synthetic-pcm', version: process.version, platform: process.platform, logical,
    runs: loads.map(({batchId, ...row}) => row), increase, afterRetractAndVacuum: after, elapsedMs: Math.round(performance.now()-started),
    maxRSSKiB: process.resourceUsage().maxRSS}, null, 2));
} finally {
  vault?.close();
  rmSync(temp, {recursive: true, force: true});
}
