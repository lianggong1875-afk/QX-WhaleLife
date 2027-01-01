import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {Worker} from 'node:worker_threads';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, linkSync, writeFileSync} from 'node:fs';
import {openAssetVault} from '../vault.mjs';
import {acceptFile, safeName, sha, maxFile} from '../asset-format.mjs';
import {deployManagedLife} from '../../native-runtime/plugin-deploy.mjs';

const f = (name, body) => ({name, bytes: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))});
const text = (v, i) => v.read(i.id).toString('utf8');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
function fixture(t) {
  const temp = mkdtempSync(join(realpathSync(tmpdir()), 'qx-asset-'));
  const old = join(temp, '旧家 # 场景%'), target = join(temp, '新家 ①');
  const dbFile = join(target, 'qx-assets.sqlite');
  mkdirSync(old);
  const dispose = [];
  const open = (owner, options) => {
    const v = openAssetVault(target, owner, options);
    dispose.push(v.close); return v;
  };
  t.after(() => {for (const close of dispose)close(); rmSync(temp, {recursive: true, force: true});});
  return {temp, old, target, dbFile, open, dispose};
}
function importOne(v, name, content, sourceId = '旧家资料') {
  const p = v.previewFiles([f(name, content)], sourceId);
  return {p, r: v.confirm(p.batchId, p.digest)};
}
function seedAlbum(sql, damaged = false) {
  sql.exec('PRAGMA user_version=1; CREATE TABLE photos(id TEXT,savedAt TEXT,attachmentId TEXT,ref TEXT,description TEXT,tags TEXT,data BLOB)');
  const put = sql.prepare('INSERT INTO photos VALUES(?,?,?,?,?,?,?)');
  for (const id of ['photo-1', 'photo-2']) {
    const data = damaged && id === 'photo-1' ? Buffer.from('not an image') : png;
    const ref = {attachmentId: id, mediaType: 'image/png', width: 1, height: 1, bytes: data.length};
    put.run(id, '2026-01-01T00:00:00Z', id, JSON.stringify(ref), 'test', '[]', data);
  }
}

test('vault: preview is inert, only selected content becomes active, replay is idempotent and cancellation frees payload', t => {
  const {open} = fixture(t), v = open();
  const p = v.previewFiles([f('认识/花草.md', '小屋'), f('日记/相同内容.txt', '小屋'), f('私人信匣/草案.md', '未确认'),
    f('life/wakes.jsonl', '{"source":"plan","sessionId":"CANARY"}\n{"ok":true}'), f('desktop.exe', 'never')]);
  assert.equal(p.summary.count, 4);
  assert.equal(p.summary.byKind.markdown.count, 2);
  assert.equal(p.summary.filtered, 1); assert.equal(p.summary.skipped, 1);
  assert.equal(v.list().length, 0);
  assert.throws(() => v.read(p.items[0].id), /inactive/);
  assert.throws(() => v.confirm(p.batchId, '0'.repeat(64)), /digest/);
  assert.throws(() => v.confirm(p.batchId, p.digest, ['0'.repeat(64)]), /selection/);
  assert.throws(() => v.confirm(p.batchId, p.digest, []), /selection/);
  const ids = p.items.filter(i => !i.name.includes('草案')).map(i => i.id);
  const r = v.confirm(p.batchId, p.digest, ids);
  assert.equal(r.excluded, 1); assert.equal(r.imported, 3); assert.equal(r.objects, 2);
  assert.deepEqual(v.report(p.batchId).reasons, [{reason: 'unsupported-file', count: 1}]);
  assert.equal(v.list().length, 3);
  assert.equal(v.db.prepare('SELECT count(*) n FROM ax_object').get().n, 2);
  assert.equal(v.db.prepare('SELECT count(*) n FROM ax_part').get().n, 2);
  assert.doesNotMatch(v.list().map(i => text(v, i)).join('\n'), /CANARY|未确认/);
  assert.equal(v.audit().objects, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(v.confirm(p.batchId, p.digest, [...ids].reverse()))), JSON.parse(JSON.stringify(r)));
  assert.throws(() => v.confirm(p.batchId, p.digest, ids.slice(1)), /selection/);
  assert.equal(v.report(p.batchId).state, 'committed');
  assert.throws(() => v.cancel(p.batchId), /state/);
  const q = v.previewFiles([f('f.txt', 'not yet')]);
  v.cancel(q.batchId); assert.equal(v.audit().objects, 2);
  assert.throws(() => v.confirm(q.batchId, q.digest), /state/);
  assert.equal(v.retract(p.batchId).released, 2); assert.equal(v.list().length, 0);
  assert.equal(v.report(p.batchId).state, 'retracted');
  assert.equal(v.retract(p.batchId).released, 0);
});

test('vault: incremental replacement, stale concurrent preview, selective retraction and owner isolation', t => {
  const {open} = fixture(t), a = open(), b = open(), other = open('other');
  const name = '作品/备忘.md';
  const first = importOne(a, name, '一'), id = first.p.items[0].id;
  assert.equal(a.lookup(id).hash, sha('一')); assert.equal(other.lookup(id), null);
  assert.throws(() => other.retract(first.p.batchId), /unknown-batch/);
  const idem = importOne(b, name, '一');
  assert.equal(idem.r.unchanged, 1); assert.equal(idem.r.imported, 0);
  assert.equal(a.lookup(id).batchId, first.p.batchId);
  const stale = b.previewFiles([f(name, '旧预览')], '旧家资料');
  const next = importOne(a, name, '二');
  assert.throws(() => b.confirm(stale.batchId, stale.digest), /stale/);
  b.cancel(stale.batchId);
  const last = importOne(a, name, '三');
  assert.equal(text(b, {id}), '三');
  b.retract(next.p.batchId);
  assert.equal(text(b, {id}), '三');
  assert.equal(b.retract(last.p.batchId).restored, 1);
  assert.equal(text(b, {id}), '一');
  const cross = importOne(other, name, '一');
  assert.notEqual(id, cross.p.items[0].id);
  b.retract(first.p.batchId);
  assert.equal(a.list().length, 0); assert.equal(other.list().length, 1);
  assert.throws(() => a.read(cross.p.items[0].id), /inactive/);
  assert.throws(() => other.read(cross.p.items[0].id, 2), /read-size/);
});

test('vault: cross-process checkpoint recovery including committed bytes before an unclean worker exit', t => {
  const {target, open} = fixture(t);
  const url = new URL('../vault.mjs', import.meta.url).href;
  const body = "import {openAssetVault} from "+JSON.stringify(url)+";"+
    "import {writeSync} from 'node:fs';"+
    "const v=openAssetVault("+JSON.stringify(target)+");const {batchId}=v.begin('test');"+
    "v.append(batchId,{name:'起点.md',bytes:Buffer.from('abc')});writeSync(1,batchId);"+
    "v.db.exec('BEGIN IMMEDIATE');v.append(batchId,{name:'外层未提交.md',bytes:Buffer.from('def')});process.exit(37);";
  const worker = spawnSync(process.execPath, ['--input-type=module', '-e', body], {encoding: 'utf8', timeout: 10000, windowsHide: true});
  assert.equal(worker.status, 37, worker.stderr);
  const id = worker.stdout;
  const v = open();
  assert.equal(v.batches()[0].batchId, id); assert.equal(v.batches()[0].count, 1);
  assert.equal(v.append(id, f('起点.md', 'abc')).resumed, true);
  assert.throws(() => v.append(id, f('起点.md', 'changed')), /conflict/);
  v.append(id, f('下一站.md', 'ghi'));
  const p = v.seal(id); assert.equal(p.summary.count, 2); v.close();
  const w = open();
  assert.equal(w.seal(id).digest, p.digest); assert.equal(w.confirm(id, p.digest).verified, true);
  assert.equal(w.audit().objects, 2);
  assert.doesNotMatch(JSON.stringify(w.list()), /外层未提交/);
});

test('vault: staging expiration cannot erase a committed object with the same bytes', t => {
  const {open} = fixture(t); let now = 1000;
  const v = open(undefined, {now: () => now});
  const {p} = importOne(v, '保留.md', '共同字节');
  const expired = v.previewFiles([f('待确认.md', '共同字节'), f('临时.md', '另一个对象')]);
  assert.equal(v.db.prepare('SELECT count(*) n FROM ax_object').get().n, 2);
  now += 49*3600*1000;
  assert.throws(() => v.confirm(expired.batchId, expired.digest), /expired/);
  v.cleanup();
  assert.equal(v.batches().find(i => i.batchId === expired.batchId).state, 'expired');
  assert.equal(v.db.prepare('SELECT count(*) n FROM ax_object').get().n, 1);
  assert.equal(text(v, p.items[0]), '共同字节');
});

test('vault: SQL fault, forged manifest, object damage and invalid rollback are detected before visibility', t => {
  const {open} = fixture(t), v = open();
  const p = v.previewFiles([f('01.md', 'canary'), f('02.md', 'test')]);
  v.db.exec("CREATE TEMP TRIGGER break_check BEFORE UPDATE ON ax_batch WHEN NEW.state='committed' BEGIN SELECT RAISE(ABORT,'synthetic-write-failure'); END;");
  assert.throws(() => v.confirm(p.batchId, p.digest, [p.items[0].id]), /synthetic-write/);
  assert.equal(v.list().length, 0); assert.equal(v.seal(p.batchId).items.length, 2);
  v.db.exec('DROP TRIGGER break_check');
  v.db.prepare("UPDATE ax_entry SET name='forged.md' WHERE id=?").run(p.items[0].id);
  assert.throws(() => v.confirm(p.batchId, p.digest), /corrupt-preview/); v.cancel(p.batchId);
  const first = importOne(v, '日记.txt', 'old'), second = importOne(v, '日记.txt', 'new');
  v.db.prepare("UPDATE ax_part SET body=x'000102' WHERE hash=?").run(first.p.items[0].hash);
  assert.throws(() => v.retract(second.p.batchId), /corrupt-object/);
  assert.equal(text(v, second.p.items[0]), 'new');
  v.db.prepare("UPDATE ax_part SET body=x'030405' WHERE hash=?").run(second.p.items[0].hash);
  assert.throws(() => v.audit(), /corrupt-object/);
  assert.throws(() => v.read(second.p.items[0].id), /corrupt-object/);
});

test('vault: Windows Unicode aliases, traversal, symlinks, hardlinks, irrelevant files and a genuine long directory', t => {
  const {old, open, target, temp} = fixture(t);
  const v = open(), out = join(temp, 'external.md'); writeFileSync(out, 'OUTSIDE');
  const link = join(old, 'untrusted.md');
  linkSync(out, link);
  const ex = join(temp, 'extra'); mkdirSync(ex); writeFileSync(join(ex, 'private.md'), 'PRIVATE');
  symlinkSync(ex, join(old, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const s of ['cache', 'node_modules', 'logs', 'tmp', '.git']) {mkdirSync(join(old, s)); writeFileSync(join(old, s, 'f.txt'), 'CANARY');}
  const dir = join(old, ...Array(21).fill('千星资料（旧）#甲 演示区'));
  mkdirSync(dir, {recursive: true});
  writeFileSync(join(dir, '回忆 [100%] 🌱.md'), 'safe');
  assert.throws(() => v.previewDirectory(target), /overlap/);
  assert.throws(() => v.previewDirectory(join(old, 'linked')), /unsafe-directory/);
  const p = v.previewDirectory(old);
  assert.equal(p.items.length, 1, JSON.stringify(p.skipped));
  assert.ok(p.summary.skipped >= 7);
  assert.ok(p.items[0].name.length>260);
  v.confirm(p.batchId, p.digest);
  assert.equal(text(v, v.list()[0]), 'safe'); assert.equal(readFileSync(out, 'utf8'), 'OUTSIDE');
  assert.equal(safeName('旧家\\日记\\花瓣.md'), '旧家/日记/花瓣.md');
  for (const path of ['../bad.txt', 'x//y.txt', 'C:\\x.txt', '\\\\server\\x', 'foo:stream', 'NUL.txt', 'nul .', 'C:/a/t.txt', '..\\secret', 'cache/a.md', 'logs/a.md', 'a/COM¹.jpg', 'a/‥/x.md', 'x/aux.md', 'x/\u202efoo.jpg'])assert.throws(() => safeName(path), path);
  for (const label of ['../家', 'C:\\token', 'https://invalid.test', 'sk-testabcdefgh', 'x\u0000y'])assert.throws(() => v.begin(label));
});

test('vault: nested credential and runtime grants removed, UTF-8 checked and only inert config fields retained', () => {
  const safe = acceptFile(f('world.json', {message: 'test', workspacePermission: 'CANARY', turnPrompt: 'CANARY', desktopEnabled: true,
    qqUserId: 'CANARY', wechatPartner: 'CANARY', partnerContact: {text: 'CANARY'}, headers: {authorization: 'CANARY'},
    nested: {'api_key': 'CANARY', secret: 'CANARY', apiTokenValue: 'CANARY', plan: '休息'}, future: {counter: 255}}));
  assert.equal(safe.warning, 'filtered-fields');
  assert.deepEqual(JSON.parse(safe.bytes), {message: 'test', nested: {plan: '休息'}, future: {counter: 255}});
  const config = acceptFile(f('old-plugin/settings.json', {wakeHour: 8, timezone: 'UTC', debug: true, command: 'CANARY', apiKey: 'CANARY'}));
  assert.equal(config.kind, 'config'); assert.deepEqual(JSON.parse(config.bytes), {wakeHour: 8, timezone: 'UTC'});
  for (const name of ['Cookies.txt', 'old/session_token.json', 'keys.exe', 'x.svg', 'x.dll', 'cache/remote.json', 'logs/old.jsonl', 'a/.env']) {
    assert.throws(() => acceptFile(f(name, 'raw')), name);
  }
  const large = acceptFile(f('legacy.json', '{"a":9007199254740993,"size":1.002300,"password":"no"}'));
  assert.equal(large.bytes.toString(), '{"a":9007199254740993,"size":1.002300}');
  assert.throws(() => acceptFile({name: 'x.md', bytes: Buffer.from([0xff])}), /utf8/);
  assert.throws(() => acceptFile(f('x.md', 'Authorization: Bearer SOME_RAW_TOKEN')), /sensitive/);
  assert.throws(() => acceptFile(f('x.jsonl', '{"a":1}\ninvalid')), /invalid-json/);
  assert.throws(() => acceptFile(f('x.sqlite', 'fake bytes')), /local-cli/);
  assert.throws(() => acceptFile({name: 'x.txt', bytes: new Uint8Array(0)}), /invalid-size/);
  assert.equal(maxFile, 64*1024*1024);
});

test('vault: invalid image payloads, wrong MIME, trailing script and CRC damage rejected', () => {
  const img = png;
  assert.equal(acceptFile({name: 'x.png', bytes: img}).mime, 'image/png');
  const bad = Buffer.from(img); bad[bad.length-1]^=1;
  for (const bytes of [bad, img.subarray(0, 30), Buffer.concat([img, Buffer.from('<script>')]), Buffer.from('<svg/>')]) {
    assert.throws(() => acceptFile({name: 'x.png', bytes}), /image/);
  }
  assert.throws(() => acceptFile({name: 'x.png', bytes: img, mime: 'image/gif'}), /mime/);
  assert.throws(() => acceptFile({name: 'x.gif', bytes: img}), /image/);
  assert.throws(() => acceptFile({name: 'x.wav', bytes: img}), /audio/);
});

test('vault: closing a WAL database leaves no new sidecars and exported values come from logical rows only', t => {
  const {old, open} = fixture(t), v = open();
  const file = join(old, '记忆 #%.sqlite');
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE notes(id INTEGER,text TEXT,password TEXT);"+
    "INSERT INTO notes VALUES(1,'今天画画','CANARY');CREATE TABLE tokens(token TEXT);INSERT INTO tokens VALUES('BANNED');"+
    "CREATE VIEW diary AS SELECT token AS text FROM tokens;");
  db.close();
  const before = sha(readFileSync(file));
  const p = v.previewDirectory(old);
  assert.equal(p.items.length, 1, JSON.stringify(p.skipped));
  assert.deepEqual(readdirSync(old), ['记忆 #%.sqlite']);
  assert.equal(sha(readFileSync(file)), before);
  v.confirm(p.batchId, p.digest);
  assert.deepEqual(JSON.parse(text(v, p.items[0])), {format: 'qx-sqlite-v1', tables: {notes: [{id: 1, text: '今天画画'}]}});
  writeFileSync(file+'-wal', 'alone');
  const blocked = v.previewDirectory(old);
  assert.equal(blocked.summary.count, 0); assert.equal(blocked.skipped[0].reason, 'sqlite-incomplete-sidecars');
  assert.equal(existsSync(file+'-shm'), false);
});

test('vault CLI: preview, two-step confirmation, audit, retry, rollback, source-overlap and argument defenses', t => {
  const {old, target, open} = fixture(t);
  const cli = fileURLToPath(new URL('../import-cli.mjs', import.meta.url));
  const run = (args, ok = true) => {
    const p = spawnSync(process.execPath, [cli, ...args], {encoding: 'utf8', timeout: 10000, windowsHide: true});
    assert.equal(p.status, ok ? 0 : 1, p.stderr);
    return ok ? JSON.parse(p.stdout) : p.stderr;
  };
  const paper = join(old, '日记.md');
  writeFileSync(paper, 'one'); writeFileSync(join(old, '旧稿.md'), 'discard');
  const refused = join(old, 'bad');
  run(['preview', '--target', refused, '--source', old], false); assert(!existsSync(refused));
  const common = ['--target', target];
  const p = run(['preview', '--source', old, ...common]); assert.equal(p.summary.count, 2);
  const selected = p.items.find(i => i.name === '日记.md').id;
  const confirm = ['confirm', ...common, '--batch', p.batchId, '--digest', p.digest];
  run(confirm, false); run([...confirm, '--all', '--ids', selected], false);
  assert.equal(run(['audit', ...common]).count, 0);
  writeFileSync(paper, 'source changed after preview');
  assert.deepEqual(run(['show', ...common, '--batch', p.batchId]), p);
  const args = [...confirm, '--ids', selected];
  const report = run(args);
  assert.equal(report.imported, 1); assert.equal(report.excluded, 1);
  assert.deepEqual(run(args), report);
  const results = run(['list', ...common]);
  assert.equal(results[0].state, 'committed');
  const v = open();
  assert.equal(text(v, {id: selected}), 'one');
  const next = run(['preview', '--source', old, ...common]);
  run(['confirm', ...common, '--batch', next.batchId, '--digest', next.digest, '--ids', selected]);
  assert.equal(text(v, {id: selected}), 'source changed after preview');
  assert.equal(run(['retract', ...common, '--batch', next.batchId, '--yes']).restored, 1);
  assert.equal(text(v, {id: selected}), 'one');
  run(['retract', ...common, '--batch', p.batchId], false);
  assert.equal(run(['audit', ...common]).count, 1);
  run(['retract', ...common, '--batch', p.batchId, '--yes']);
  assert.equal(run(['audit', ...common]).count, 0);
  run(['cleanup', ...common, '--yes']);
  assert.equal(readFileSync(paper, 'utf8'), 'source changed after preview');
  const {batchId} = v.begin(p.sourceId);
  v.append(batchId, f('temporarily missing.md', 'restore'));
  const resume = ['preview', '--source', old, ...common, '--resume', batchId];
  assert.match(run(resume, false), /source-changed.*恢复.*取消/);
  assert.match(run(['show', ...common, '--batch', batchId], false), /not-sealed/);
  writeFileSync(join(old, 'temporarily missing.md'), 'restore');
  assert.equal(run(resume).summary.count, 3);
  run(['cancel', ...common, '--batch', batchId]);
  assert.equal(v.audit().count, 0);
});

test('vault: repeated folder checkpoints suppress duplicate skipped entries and retain original JSONL line offsets', t => {
  const {open, old} = fixture(t), v = open(), sourceId = '测试房间';
  const {batchId} = v.begin(sourceId);
  const ignored = f('file.exe', 'bad');
  assert.equal(v.append(batchId, ignored).ok, false);
  assert.equal(v.append(batchId, ignored).resumed, true);
  const body = '{"first":true}\n\n{"third":3,"apiKey":"discard"}\n';
  writeFileSync(join(old, ignored.name), ignored.bytes);
  writeFileSync(join(old, 'diary.jsonl'), body);
  const p = v.previewDirectory(old, {resume: batchId, sourceId});
  assert.equal(p.summary.skipped, 1);
  assert.equal(p.summary.count, 1);
  const report = v.confirm(batchId, p.digest);
  assert.equal(report.byKind.jsonl.count, 1);
  assert.equal(text(v, p.items[0]), '{"first":true}\n\n{"third":3}\n');
});

test('vault: two worker threads contend for a path; one digest commits and the stale proposal stays invisible', async t => {
  const {target, open} = fixture(t), v = open();
  const proposals = [1, 2].map(i => v.previewFiles([f('活动.md', '活动'+i)], '房间'));
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const script = [
    "import {workerData as d,parentPort} from 'node:worker_threads';",
    "const {openAssetVault}=await import(d.entry);const db=openAssetVault(d.target);",
    "Atomics.add(d.gate,0,1); Atomics.notify(d.gate,0);",
    "if(Atomics.load(d.gate,0)<2)Atomics.wait(d.gate,0,1,5000);",
    "try{const receipt=db.confirm(d.batchId,d.digest);parentPort.postMessage(receipt.verified?'ok':'bad');}",
    "catch(e){parentPort.postMessage(e.message);}finally{db.close();}"
  ].join('\n');
  const jobs = proposals.map(({batchId, digest}) => new Promise((resolve, reject) => {
    const w = new Worker(new URL('data:text/javascript,'+encodeURIComponent(script)), {workerData: {
      entry: new URL('../vault.mjs', import.meta.url).href, gate, target, batchId, digest}});
    let result;
    w.once('message', r => {result = r;}); w.once('error', reject);
    w.once('exit', code => code ? reject(Error('worker did not exit cleanly')) : resolve(result));
  }));
  const rows = await Promise.all(jobs);
  assert.deepEqual(rows.sort(), ['ok', 'stale-preview']);
  assert.equal(v.audit().count, 1);
  assert.equal(v.batches().filter(b => b.state === 'preview').length, 1);
});

test('vault: damaged SQLite photo or schema cannot commit a partial album; other files remain reviewable', t => {
  const {open, old} = fixture(t), v = open(); mkdirSync(join(old, 'photos'));
  const sql = new DatabaseSync(join(old, 'photos', 'album.sqlite'));
  try {
    sql.exec('PRAGMA journal_mode=WAL');
    seedAlbum(sql, true);
    writeFileSync(join(old, 'diary.md'), 'ordinary note');
    const p = v.previewDirectory(old); assert.equal(p.summary.count, 1); assert.equal(p.summary.skipped, 1);
    assert.equal(p.items[0].name, 'diary.md');
    assert.equal(v.db.prepare('SELECT count(*) n FROM ax_object').get().n, 1);
    v.confirm(p.batchId, p.digest); assert.equal(v.audit().objects, 1);
    assert.equal(sql.prepare('SELECT count(*) n FROM photos').get().n, 2);
  } finally {sql.close();}
});

test('vault: reject truncated disguised audio while accepting a tiny PCM sample and checking its origin', t => {
  const {open} = fixture(t), v = open();
  const data = Buffer.alloc(48);
  data.write('RIFF'); data.writeUInt32LE(40, 4); data.write('WAVEfmt ', 8); data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22); data.writeUInt32LE(16000, 24);
  data.writeUInt32LE(32000, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(4, 40); data.writeUInt32LE(77, 44);
  const p = v.previewFiles([{name: '声音/合成.wav', bytes: data},
    f('伪装.mp3', 'ID3<script>bad</script>'), f('伪装.ogg', 'OggS<script>bad</script>'),
    f('伪装.flac', 'fLaC<script>bad</script>')]);
  assert.equal(p.summary.count, 1); assert.equal(p.summary.skipped, 3);
  assert.equal(p.items[0].kind, 'audio'); assert.equal(p.items[0].mime, 'audio/wav');
  v.confirm(p.batchId, p.digest);
  assert.deepEqual(v.read(p.items[0].id), data);
  assert.equal(v.lookup(p.items[0].id).batchId, p.batchId);
});

test('directory resume cannot seal files missing from the new scan', t => {
  const {old, open} = fixture(t), v = open();
  const {batchId} = v.begin('rescan');
  v.append(batchId, f('first.md', 'private text'));
  writeFileSync(join(old, 'second.md'), 'second');
  const resume = () => v.previewDirectory(old, {sourceId: 'rescan', resume: batchId});
  assert.throws(resume, /source-changed/);
  assert.equal(v.list().length, 0);
  writeFileSync(join(old, 'first.md'), 'private text');
  const plan = resume();
  assert.equal(plan.summary.count, 2);
  assert.equal(v.confirm(batchId, plan.digest).count, 2);
});

test('directory preview refuses a file changed by an ordinary save while other files stage', t => {
  const {old, open} = fixture(t), v = open();
  const first = join(old, '01.md');
  writeFileSync(first, 'before'); writeFileSync(join(old, '02.md'), 'another file');
  v.db.function('save_first', () => {writeFileSync(first, 'resaved content'); return 1;});
  v.db.exec("CREATE TEMP TRIGGER source_saves AFTER INSERT ON ax_entry WHEN NEW.name='02.md' BEGIN SELECT save_first(); END");
  assert.throws(() => v.previewDirectory(old), /source-changed/);
  assert.equal(v.batches()[0].state, 'cancelled');
  assert.equal(v.audit().count, 0);
  assert.equal(v.db.prepare('SELECT count(*) AS n FROM ax_object').get().n, 0);
  v.db.exec('DROP TRIGGER source_saves');
  const p = v.previewDirectory(old);
  v.confirm(p.batchId, p.digest);
  assert.equal(text(v, p.items[0]), 'resaved content');
});

test('directory preview cannot silently miss a new file added after enumeration', t => {
  const {old, open} = fixture(t), v = open();
  writeFileSync(join(old, 'first.md'), 'before');
  v.db.function('save_new', () => {writeFileSync(join(old, 'new.md'), 'a new record'); return 1;});
  v.db.exec('CREATE TEMP TRIGGER source_adds AFTER INSERT ON ax_entry BEGIN SELECT save_new(); END');
  assert.throws(() => v.previewDirectory(old), /source-changed/);
  assert.equal(v.audit().count, 0);
  v.db.exec('DROP TRIGGER source_adds');
  const p = v.previewDirectory(old);
  assert.deepEqual(p.items.map(x => x.name), ['first.md', 'new.md']);
});

test('the active source retains the recovery warning even when the sanitized bytes are unchanged', t => {
  const {open} = fixture(t), v = open();
  const name = 'life/wakes.jsonl', body = '{"known":true}\n';
  const first = importOne(v, name, body);
  const repaired = importOne(v, name, body+'{"partial":');
  assert.equal(repaired.p.items[0].hash, first.p.items[0].hash);
  assert.equal(repaired.r.imported, 1);
  assert.equal(v.list()[0].warning, 'recovered-jsonl');
  assert.equal(v.audit().objects, 1);
  v.retract(repaired.p.batchId);
  assert.equal(v.list()[0].warning, '');
});

test('a destination write failure must not be reported as a skipped SQLite source', t => {
  const {old, open} = fixture(t), v = open();
  const db = new DatabaseSync(join(old, 'notes.sqlite'));
  try {db.exec("CREATE TABLE notes(id INTEGER,text TEXT);INSERT INTO notes VALUES(1,'hello')");}
  finally {db.close();}
  v.db.exec("CREATE TEMP TRIGGER fail_write BEFORE INSERT ON ax_part BEGIN SELECT RAISE(ABORT,'destination-write'); END");
  assert.throws(() => v.previewDirectory(old), /destination-write/);
  assert.equal(v.list().length, 0);
  v.db.exec('DROP TRIGGER fail_write');
  assert.equal(v.previewDirectory(old).summary.count, 1);
});

test('directory resume propagates a nested name conflict instead of skipping its parent', t => {
  const {old, open} = fixture(t), v = open();
  const {batchId} = v.begin('subdir');
  v.append(batchId, f('notes/day.md', 'before'));
  mkdirSync(join(old, 'notes'));
  writeFileSync(join(old, 'notes', 'day.md'), 'after');
  assert.throws(() => v.previewDirectory(old, {sourceId: 'subdir', resume: batchId}), /source-conflict/);
  assert.equal(v.list().length, 0);
});

test('rescan rejects a newly excluded file; restoring it clears obsolete skip receipts', t => {
  const {old, open} = fixture(t), v = open(), sourceId = 'rescan';
  const {batchId} = v.begin(sourceId);
  v.append(batchId, f('diary.md', 'note'));
  v.append(batchId, f('removed.exe', 'skip'));
  const path = join(old, 'diary.md');
  writeFileSync(path, 'Authorization: Bearer CANARY');
  const retry = () => v.previewDirectory(old, {sourceId, resume: batchId});
  assert.throws(retry, /source-changed/);
  assert.equal(v.batches()[0].state, 'open');
  assert.equal(v.list().length, 0);
  writeFileSync(path, 'note');
  const p = retry();
  assert.deepEqual(p.skipped, []);
  assert.equal(v.confirm(batchId, p.digest).skipped, 0);
  assert.equal(text(v, p.items[0]), 'note');
});

test('rescan cannot conceal a newly filtered field just because the projected bytes are unchanged', t => {
  const {old, open} = fixture(t), v = open(), sourceId = 'rescan';
  const {batchId} = v.begin(sourceId);
  v.append(batchId, f('index.json', {title: '春天'}));
  writeFileSync(join(old, 'index.json'), JSON.stringify({title: '春天', qqUserId: 'CANARY'}));
  assert.throws(() => v.previewDirectory(old, {sourceId, resume: batchId}), /source-conflict/);
  v.cancel(batchId);
  const next = v.previewDirectory(old, {sourceId});
  assert.equal(next.summary.filtered, 1);
  assert.equal(v.confirm(next.batchId, next.digest).filtered, 1);
  assert.equal(text(v, next.items[0]), '{"title":"春天"}');
});

test('losing a scan race cannot cancel the sealed snapshot owned by another window', t => {
  const {open, old} = fixture(t), a = open(), b = open(), sourceId = 'shared';
  writeFileSync(join(old, 'memo.md'), 'snapshot');
  let winner;
  assert.throws(() => a.previewDirectory(old, {sourceId, onBegin(batchId) {
    winner = b.previewDirectory(old, {sourceId, resume: batchId});
  }}), /wrong-batch-state/);
  assert.equal(b.batches()[0].state, 'preview');
  const {batchId, digest, items} = winner;
  const r = b.confirm(batchId, digest);
  assert.deepEqual(a.confirm(batchId, digest), r);
  assert.equal(text(a, items[0]), 'snapshot');
});

test('album index write fault rolls back all photos and their new bytes before retry', t => {
  const {open, old} = fixture(t), v = open(), sourceId = 'album';
  mkdirSync(join(old, 'photos'));
  const sql = new DatabaseSync(join(old, 'photos', 'album.sqlite'));
  try {seedAlbum(sql);} finally {sql.close();}
  const {batchId} = v.begin(sourceId);
  const retry = () => v.previewDirectory(old, {sourceId, resume: batchId});
  v.db.exec("CREATE TEMP TRIGGER reject_index BEFORE INSERT ON ax_entry WHEN NEW.name LIKE '%/index.json' BEGIN SELECT RAISE(ABORT,'destination-index'); END");
  assert.throws(retry, /destination-index/);
  for (const table of ['ax_entry', 'ax_object', 'ax_part', 'ax_skip'])assert.equal(v.db.prepare('SELECT count(*) n FROM '+table).get().n, 0, table);
  assert.equal(v.batches()[0].count, 0);
  v.db.exec('DROP TRIGGER reject_index');
  const p = retry();
  assert.equal(v.confirm(batchId, p.digest).imported, 3);
  assert.equal(v.audit().objects, 2);
});

test('a sidecar appearing mid-projection invalidates every photo, including one staged before resume', t => {
  const {open, old} = fixture(t), v = open(), sourceId = 'album';
  mkdirSync(join(old, 'photos'));
  const file = join(old, 'photos', 'album.sqlite'), sql = new DatabaseSync(file);
  try {seedAlbum(sql);} finally {sql.close();}
  const {batchId} = v.begin(sourceId);
  v.append(batchId, {name: 'photos/album.sqlite/photo-2.png', bytes: png});
  v.db.function('appear', () => {writeFileSync(file+'-journal', 'changing'); return 1;});
  v.db.exec("CREATE TEMP TRIGGER observe_source AFTER INSERT ON ax_entry WHEN NEW.name LIKE '%/photo-1.png' BEGIN SELECT appear(); END");
  const retry = () => v.previewDirectory(old, {sourceId, resume: batchId});
  assert.throws(retry, /source-changed/);
  assert.equal(v.batches()[0].count, 1);
  assert.equal(v.list().length, 0);
  v.db.exec('DROP TRIGGER observe_source');
  rmSync(file+'-journal');
  const p = retry();
  assert.equal(p.summary.skipped, 0);
  assert.equal(v.confirm(batchId, p.digest).imported, 3);
});

test('SQLite notes retain bracketed prose, filter structured metadata and reject credential-only fields', t => {
  const {open, old} = fixture(t), v = open();
  const file = join(old, 'notes.sqlite'), sql = new DatabaseSync(file);
  try {
    sql.exec('CREATE TABLE notes(body TEXT,metadata TEXT)');
    sql.prepare('INSERT INTO notes VALUES (?,?)').run('[待办] 修窗', '{"value":9007199254740993,"qqUserId":"CANARY"}');
    const p = v.previewDirectory(old);
    v.confirm(p.batchId, p.digest);
    assert.deepEqual(JSON.parse(text(v, p.items[0])).tables.notes, [{body: '[待办] 修窗', metadata: '{"value":9007199254740993}'}]);
    sql.prepare('UPDATE notes SET metadata=?').run('{"qqUserId":"CANARY"}');
    const denied = v.previewDirectory(old);
    assert.equal(denied.items.length, 0);
    assert.equal(denied.skipped[0].reason, 'sensitive-text');
  } finally {sql.close();}
});

async function deployed(t) {
  const {temp, target, open, dispose} = fixture(t);
  await (await deployManagedLife(temp, fileURLToPath(new URL('../../', import.meta.url)), 'asset-test')).commit();
  const {openLifeAssets, mountLifeAssetRoutes} = await import(pathToFileURL(join(temp, 'plugins/qx-life/assets-native.ts')));
  const session = 'web_'+'a'.repeat(32), signal = new AbortController().signal, routes = {};
  const ctx = {signal, sessions: {current: () => session, currentPersona: () => 'qx'}, effect: fn => dispose.push(fn()),
    web: {page() {}, api: (path, fn) => routes[path.split('/').at(-1)] = fn}};
  const call = async(route, headers, body) => {
    const reply = {};
    const req = {method: 'POST', headers, [Symbol.asyncIterator]: () => body[Symbol.asyncIterator]?.() ?? body.values()};
    await routes[route](req, {writeHead: code => reply.code = code, end: data => reply.body = JSON.parse(data)}, {signal});
    return reply;
  };
  const post = route => (action, fields = {}) => call(route, {'content-type': 'application/json'}, [Buffer.from(JSON.stringify({action, session, ...fields}))]);
  const assets = openLifeAssets({dataRoot: target, world: {snapshot: () => ({activities: []})}});
  ctx.effect(() => () => assets.close());
  mountLifeAssetRoutes(ctx, assets, {ownerMemory: () => null, previousIdeas: () => [], starReview: () => ({memories: [], journal: {entries: [], nextBefore: null}})});
  const { chatSummary } = assets;
  return {open, call, session, state: post('assets-state'), gallery: post('gallery'), chatSummary};
}

test('a failed letter inventory is not reported as an empty shelf', async t => {
  const { open, chatSummary, state } = await deployed(t);
  const { db } = open();
  const change = { action: 'create', kind: 'letter', title: '合成信', body: '合成正文' };
  assert.equal((await state('notebookWrite', { change })).code, 200);
  assert.equal(chatSummary().私人信件, 1);
  db.exec('ALTER TABLE qx_notebook_entry RENAME TO fixture_unavailable');
  assert.equal(chatSummary().私人信件, '暂不可读');
  db.exec('ALTER TABLE fixture_unavailable RENAME TO qx_notebook_entry');
  assert.equal(chatSummary().私人信件, 1);
});

test('deployed World reads distinguish oversize, malformed JSON and corrupt originals without hiding a healthy home', async t => {
  const {open, state} = await deployed(t), v = open(), {db, owner} = v;
  const cottage = {seed: 17, generator: 1, at: 'room', since: '2026-12-01T00:00:00Z', changes: {}};
  const p = v.previewFiles([
    f('待核对屋/cottage.json', cottage), f('正常屋/cottage.json', {...cottage, seed: 18}),
    f('待核对屋/life.json', {version: 1}), f('待核对屋/diary/2026-12-01.md', '合成记录依旧可浏览。'),
  ], '合成旧屋');
  v.confirm(p.batchId, p.digest);
  const source = p.items.find(x => x.name === '待核对屋/cottage.json');
  const healthy = p.items.find(x => x.name === '正常屋/cottage.json');
  const worldMap = (await state('world')).body.world.worlds;
  const id = worldMap.find(x => x.name === '待核对屋').id;
  const healthyId = worldMap.find(x => x.name === '正常屋').id;
  const read = async(worldId = id) => (await state('world', {worldId})).body.world;
  const oversized = importOne(v, source.name, {...cottage, oldExtra: '甲'.repeat(720000)}, '合成旧屋').p;
  assert.ok(oversized.items[0].size>2*1024*1024);
  const sizeFault = await read();
  assert.equal(sizeFault.issues[0].code, 'read-size'); assert.equal(sizeFault.cottage, null);
  assert.equal(sizeFault.canCreate, false); assert.equal(sizeFault.diaries.length, 1);
  assert.match(sizeFault.issues[0].message, /超过 2 MiB/u);
  assert.equal((await read(healthyId)).cottage.seed, 18);
  v.retract(oversized.batchId);
  // Reproduce a legacy bad JSON object with valid stored length and hash; intake rejects it today.
  const invalid = Buffer.from('{'), hash = sha(invalid);
  db.prepare('INSERT INTO ax_object VALUES(?,?,?)').run(owner, hash, invalid.length);
  db.prepare('INSERT INTO ax_part VALUES(?,?,0,?)').run(owner, hash, invalid);
  db.prepare('UPDATE ax_entry SET hash=?,size=? WHERE owner=? AND id=?').run(hash, invalid.length, owner, source.id);
  assert.deepEqual(v.read(source.id), invalid);
  assert.equal((await read()).issues[0].code, 'invalid-json');
  db.prepare('UPDATE ax_part SET body=zeroblob(length(body)) WHERE owner=? AND hash=?').run(owner, hash);
  const corrupted = await read();
  assert.equal(corrupted.issues[0].code, 'corrupt-object');
  assert.equal(corrupted.canCreate, false);
  assert.equal(corrupted.diaries.length, 1);
  assert.equal((await read(healthyId)).source.id, healthy.id);
});

test('deployed notebook keeps other letters when one original is corrupt or too long', async t => {
  const {open, state} = await deployed(t), v = open(), {db, owner} = v;
  const {p} = importOne(v, '一封合成信.md', '合成旧信正文');
  const good = await state('notebookWrite', {change: {action: 'create', kind: 'letter', title: '正常合成信', body: 'HARMLESS_FIXTURE'}});
  assert.equal(good.code, 200);
  const [original] = p.items;
  const linked = await state('inherit', {change: {kind: 'letter', id: original.id, confirm: true}});
  assert.equal(linked.code, 200);
  const {p:big} = importOne(v, '长合成文档.txt', '甲'.repeat(46000));
  const [bigOriginal] = big.items;
  const tooLarge = await state('inherit', {change: {kind: 'letter', id: bigOriginal.id, confirm: true}});
  assert.equal(tooLarge.code, 409); assert.match(tooLarge.body.error, /128 KiB/u);
  const now = Date.now(), id = randomUUID(); // A pre-existing link from an earlier store, not a new accepted import.
  db.prepare("INSERT INTO qx_notebook_entry VALUES(?,?,'letter','','','vault','reference',?,?,1,?,?,?)")
    .run(owner, id, now, now, bigOriginal.id, bigOriginal.hash, bigOriginal.batchId);
  db.prepare('UPDATE ax_part SET body=zeroblob(length(body)) WHERE owner=? AND hash=?').run(owner, original.hash);
  const view = await state('notebook', {query: {kind: 'letter'}});
  assert.equal(view.code, 200);
  const byTitle = Object.fromEntries(view.body.items.map(x => [x.title, x]));
  assert.equal(byTitle['正常合成信'].body, 'HARMLESS_FIXTURE');
  assert.equal(byTitle['一封合成信.md'].status, 'unavailable'); assert.equal(byTitle['一封合成信.md'].issue.code, 'corrupt-object');
  assert.equal(byTitle['长合成文档.txt'].status, 'unavailable'); assert.equal(byTitle['长合成文档.txt'].issue.code, 'document-too-large');
  assert.equal(byTitle['一封合成信.md'].body, ''); assert.equal(byTitle['长合成文档.txt'].body, '');
});

test('deployed asset reads distinguish an actual SQLite query failure from absent sources', async t => {
  const {open, state} = await deployed(t), v = open();
  const p = v.previewFiles([f('cottage.json', {seed: 17, generator: 1, at: 'room', since: '2026-12-01T00:00:00Z', changes: {}}),
    f('合成信.md', '只用来模拟真实 SQLite 查询故障。')], '合成故障');
  v.confirm(p.batchId, p.digest);
  assert.equal((await state('inherit', {change: {kind: 'letter', id: p.items.find(x => x.kind === 'markdown').id, confirm: true}})).code, 200);
  assert.equal((await state('world')).body.world.cottage.seed, 17);
  assert.equal((await state('notebook', {query: {kind: 'letter'}})).body.items[0].status, 'reference');
  v.db.exec('DROP TABLE ax_part'); // Disposable database; a real prepare/iterate error, not a mock.
  assert.throws(() => v.read(p.items[0].id), {code: 'ERR_SQLITE_ERROR'});
  for (const [action, args] of [['world', {}], ['notebook', {query: {kind: 'letter'}}]]) {
    const failure = await state(action, args);
    assert.equal(failure.code, 503);
    assert.deepEqual(Object.keys(failure.body), ['error']);
    assert.match(failure.body.error, /资产库暂时不能读取/u);
    assert.doesNotMatch(failure.body.error, /SQL|ax_part|合成信/u);
  }
});

test('deployed upload routes: rescan, outstanding upload, snapshot and replay', async t => {
  const {open, call, session, state} = await deployed(t);
  const {batchId} = (await state('begin')).body;
  const upload = (name, body) => call('assets-file', {'content-type': 'application/octet-stream', 'x-qx-session': session,
    'x-qx-batch': batchId, 'x-qx-name': name}, typeof body === 'string' ? [Buffer.from(body)] : body);
  const first = await upload('first.md', 'one');
  assert.equal(first.code, 200);
  await upload('obsolete.exe', 'skip');
  assert.equal((await state('begin', {batchId})).code, 200);
  const second = await upload('second.md', 'two');
  const ids = [second.body.item.id];
  const missing = await state('seal', {batchId, ids});
  assert.equal(missing.code, 409);
  assert.match(missing.body.error, /恢复.*取消/);
  assert.equal((await state('seal', {batchId})).code, 409);
  const changed = await upload('first.md', 'changed');
  assert.equal(changed.code, 409);
  assert.equal(changed.body.error, missing.body.error);
  const resumed = await upload('first.md', (async function*() {
    assert.equal((await state('seal', {batchId, partial: true})).code, 429);
    yield Buffer.from('one');
  })());
  assert.equal(resumed.code, 200);
  assert.equal(resumed.body.resumed, true);
  ids.push(resumed.body.item.id);
  const plan = (await state('seal', {batchId, ids})).body;
  assert.equal(plan.summary.skipped, 0);
  assert.equal((await state('seal', {batchId})).body.digest, plan.digest);
  const fields = {batchId, ids, digest: plan.digest, confirmed: true};
  const committed = await state('confirm', fields);
  assert.equal(committed.body.receipt.imported, 2);
  assert.deepEqual((await state('confirm', fields)).body.receipt, committed.body.receipt);
  assert.equal(open().audit().count, 2);
});

test('deployed gallery keeps a linked diary after it leaves the first page; deleting it hides the link', async t => {
  const {open, state, gallery} = await deployed(t);
  const v = open();
  const p = v.previewFiles([{name: 'pond.png', bytes: png}]);
  v.confirm(p.batchId, p.digest);
  const add = async title => (await state('notebookWrite', {change: {action: 'create', kind: 'diary', title, body: 'PRIVATE_BODY'}})).body.item;
  const first = await add('清晨记录');
  const {id, version} = (await gallery('list')).body.items[0];
  const links = () => gallery('links', {id, kind: 'diary', search: '清晨'});
  const entry = (await links()).body.items[0];
  const saved = (await gallery('save', {id, version, patch: {relations: [entry.id]}})).body.item;
  assert.deepEqual(saved.relations, [entry]);
  for (let i = 0; i<60; i++)await add('日记 '+i);
  const older = (await state('notebook', {query: {kind: 'diary', offset: 50}})).body.items;
  assert.ok(older.some(row => row.id === first.id));
  assert.deepEqual((await gallery('get', {id})).body.item.relations, [entry]);
  const options = (await links()).body;
  assert.deepEqual(options.items, [entry]);
  assert.doesNotMatch(JSON.stringify(options), /PRIVATE_BODY/);
  assert.equal((await state('notebookWrite', {change: {action: 'delete', id: first.id, rev: first.rev, confirm: true}})).body.deleted, true);
  assert.deepEqual((await gallery('get', {id})).body.item.relations, []);
});

test('deployed gallery resolves the whole authorized World history and preserves links on rollback', async t => {
  const {open, state, gallery} = await deployed(t);
  const v = open();
  const importBatch = (files, sourceId) => {
    const p = v.previewFiles(files, sourceId);
    v.confirm(p.batchId, p.digest);
    return p.batchId;
  };
  importBatch([{name: 'pond.png', bytes: png}], 'media');
  const log = (n, start = 0) => Array.from({length: n}, (_, i) => JSON.stringify({
    time: new Date(Date.UTC(2026, 0, 1, 0, start+i)).toISOString(), tool: 'world',
    summary: start+i === 0 ? 'FIRST_WALK' : 'Newer '+(start+i), outside: true, status: 'ok'
  })).join('\n')+'\n';
  const name = 'Home/activity/2026-01-01.jsonl';
  importBatch([f(name, log(100))], 'home');
  const {id, version} = (await gallery('list')).body.items[0];
  const find = search => gallery('links', {id, kind: 'experience', search});
  const old = (await find('FIRST_WALK')).body.items[0];
  const initial = await gallery('save', {id, version, patch: {relations: [old.id]}});
  assert.equal(initial.code, 200);
  const more = importBatch([f(name, log(101))], 'home');
  const world = (await state('world')).body.world;
  assert.equal(world.historyCount, 101);
  assert.ok(world.history.every(row => row.title !== 'FIRST_WALK'));
  assert.equal((await state('world', {worldId: world.worldId, offset: 100})).body.world.history[0].title, 'FIRST_WALK');
  assert.deepEqual((await find('FIRST_WALK')).body.items, [old]);

  const first = (await gallery('get', {id})).body.item;
  assert.deepEqual(first.relations, [old]);
  const other = importBatch([f(name, log(2, 250))], 'second-home');
  const recent = (await find('Newer 250')).body.items[0];
  assert.notEqual(recent.id, old.id);
  const replacement = importBatch([f(name, log(1, 200))], 'home');
  assert.deepEqual((await find('FIRST_WALK')).body.items, []);
  assert.deepEqual((await gallery('get', {id})).body.item.relations, []);
  const edited = (await gallery('save', {id, version: first.version, patch: {title: 'Pond', relations: [recent.id]}})).body.item;
  assert.deepEqual(edited.relations, [recent]);
  v.retract(replacement);
  assert.deepEqual((await gallery('get', {id})).body.item.relations, [recent, old]);
  v.retract(other);
  v.retract(more);
  assert.deepEqual((await gallery('get', {id})).body.item.relations, [old]);
});

test('deployed browser does not leave a private source label behind when starting a batch fails', async t => {
  const {open, state} = await deployed(t);
  const v = open();
  v.db.exec("CREATE TRIGGER deny_batch BEFORE INSERT ON ax_batch BEGIN SELECT RAISE(ABORT,'no-space'); END");
  assert.equal((await state('begin', {sourceId: '新的名字'})).code, 409);
  assert.equal(v.batches().length, 0);
  assert.equal(v.db.prepare('SELECT count(*) AS n FROM qx_asset_origin_label').get().n, 0);
});

test('deployed confirm and retract report the actual write even if refreshing the world fails', async t => {
  const {open, state} = await deployed(t), v = open();
  const {batchId, digest} = v.previewFiles([f('one.md', 'stable')]);
  v.db.exec('CREATE TABLE qx_cottage_local(wrong_schema TEXT)');
  for (const action of ['world', 'read']) {
    const failure = await state(action);
    assert.equal(failure.code, 503);
    assert.deepEqual(Object.keys(failure.body), ['error']);
  }
  const batchesOnly = await state('read', {view: 'batches'});
  assert.equal(batchesOnly.code, 200);
  assert.deepEqual(Object.keys(batchesOnly.body).sort(), ['batches', 'session']);
  assert.equal(batchesOnly.body.batches[0].batchId, batchId);
  assert.equal((await state('read', {view: 'unknown'})).code, 400);
  const commit = await state('confirm', {batchId, digest, confirmed: true});
  assert.equal(v.audit().count, 1);
  assert.equal(commit.code, 200);
  assert.equal(commit.body.receipt.imported, 1);
  const undo = await state('retract', {batchId, confirmed: true});
  assert.equal(v.audit().count, 0);
  assert.equal(undo.code, 200);
  assert.equal(undo.body.receipt.state, 'retracted');
});
