// Synthetic Windows/Linux acceptance. The installed profile is never opened.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, lstatSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {isAbsolute, join, relative} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {QX_OWNER as owner, openContinuitySettings} from '../continuity/settings.mjs';
import {admitOwnerTurn, openArbiter} from '../continuity/arbiter.mjs';
import {openMemory} from '../migration/index.mjs';
import {createScopedMemory} from '../memory/core/store.mjs';
import {openHippocampus} from '../continuity/hippocampus.mjs';
import {openDialogue} from '../continuity/extract.mjs';
import {openCacheDashboard} from '../continuity/cache-dashboard.mjs';
import {openPrivateCycle} from '../life/private-cycle.mjs';
import {createLifecycleLedger} from '../memory/lifecycle/store.mjs';
import {openScopedVectorIndex} from '../memory/hybrid/index.mjs';
import {createMemoryProvider, localSemanticModel} from '../memory/hybrid/providers.mjs';
import {openCloudMemory} from '../memory/cloud.mjs';

const upstream = process.argv[2];
if (process.argv.length !== 3 || !isAbsolute(upstream ?? '')) {
  console.log(JSON.stringify({ok: false, error: 'expected-pinned-source-only'}));
  process.exit(2);
}
const cli = fileURLToPath(new URL('read-only-memory.mjs', import.meta.url));
const data = mkdtempSync(join(tmpdir(), 'qx-readonly-proof-')), host = join(data, 'host');
const session = 'web_'+'1'.repeat(32), other = 'web_'+'2'.repeat(32);
const scope = {id: session, kind: 'private', persona: 'qx'};
const write = (path, value) => writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
function seal() {
  return readdirSync(data, {recursive: true, withFileTypes: true}).filter(x => x.isFile()).map(x => {
    const path = join(x.parentPath, x.name);
    return [relative(data, path), lstatSync(path).mtimeMs, createHash('sha256').update(readFileSync(path)).digest('hex')];
  }).sort();
}
async function check(phase, expected = 0) {
  stage = phase;
  const before = seal();
  const child = spawn(process.execPath, [cli, '--upstream', upstream, '--data', data],
    {stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true});
  let raw = '';
  child.stdout.setEncoding('utf8').on('data', chunk => {raw += chunk;});
  const [code] = await once(child, 'close');
  assert.deepEqual(seal(), before);
  const out = JSON.parse(raw);
  networkSockets += out.networkSockets;
  assert.equal(out.networkSockets, 0, phase+' reached the transport layer');
  assert.equal(code, expected);
  assert.equal(out.ok, expected === 0);
  assert.doesNotMatch(JSON.stringify(out), /合成|纪念|私人|样本|NEVER_EXPORT|web_|目录|127\.0\.0|memory\/|\.sqlite|纪要/u);
  return out;
}
let stage = 'fixture', networkSockets = 0, receipt;
const hits = [];
const trap = createServer((req, res) => {
  const path = (req.url ?? '').split('?')[0];
  const safe = /^\/(?:v1\/(?:embeddings|rerank|chat\/completions|responses|models))?$/u;
  const entry = {stage, at: Date.now(), method: req.method, path: safe.test(path) ? path : 'other',
    key: req.headers.authorization === 'Bearer NEVER_EXPORT_THIS_KEY', marker: false};
  hits.push(entry);
  let text = '';
  req.setEncoding('utf8');
  req.on('data', part => {
    text += part;
    entry.marker ||= /synthetic|NEVER_EXPORT|合成|纪念/u.test(text);
    text = text.slice(-16);
  });
  req.on('end', () => res.writeHead(500).end());
});
trap.listen(0, '127.0.0.1'); await once(trap, 'listening');
try {
  const dir = join(host, 'memory', 'sessions', session, 'episodes');
  mkdirSync(dir, {recursive: true}); mkdirSync(join(host, 'memory', 'personas')); mkdirSync(join(host, 'config'));
  const cfg = JSON.parse(readFileSync(join(upstream, 'config.example.json'), 'utf8'));
  const model = {id: 'test', name: '隔离', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+trap.address().port+'/v1', api_key: 'NEVER_EXPORT_THIS_KEY'};
  const embed = {id: 'embed', name: '隔离向量', type: 'embedding', model: 'synthetic-v07', dimensions: 3, provider: 'test', enabled: true};
  write(join(host, 'config', 'config.json'), {...cfg, memory: {root: 'memory', diary_enabled: false}, providers: [model],
    models: [{id: 'chat', name: '隔离', type: 'chat', model: 'synthetic', provider: 'test', context_window: 32768, enabled: true}, embed],
    model_bindings: {chat: 'chat'}, personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model: 'chat', permission: 'ask'}},
    channels: {...cfg.channels, web: {persona: 'qx', permission: 'ask'}}});
  write(join(host, 'memory', 'personas', 'qx.md'), '合成身份\n合成关系\n合成称呼');
  const index = join(host, 'memory', 'index.json'), meta = {version: 1, current_session: session, sessions: {[session]: {}, [other]: {channel_bindings: {qq: {}}}}};
  write(index, meta);
  write(join(dir, '2026-12.jsonl'), {session, text: 'NEVER_EXPORT_CHAT \ufffd', role: 'user'});
  const memory = openArbiter(data, owner);
  const policy = openContinuitySettings(data);
  const hip = openHippocampus(policy.db, owner, {memory});
  openDialogue(policy.db, owner); openCacheDashboard(policy.db, owner);
  await openPrivateCycle(join(data, 'qx-memory.sqlite'), {}).close();
  const files = [{name: '私人.jsonl', text: ['海边纪念贝壳', '花园散步日落', '清晨乘坐渡轮', '玻璃花器', '广场祈愿', '很久以前'].map((text, i) =>
    JSON.stringify({text, kind: 'history', id: 'example'+i, status: i<3 ? 'current' : 'candidate'})).join('\n')}];
  const selection = memory.preview(files);
  const imported = memory.import(files, selection.digest);
  const replay = memory.import(files, selection.digest);
  assert.equal(replay.batchId, imported.batchId); assert.equal(replay.inserted, 0); assert.equal(replay.replayed, true);
  hip.run({manual: true});
  const evidence = createLifecycleLedger(join(host, 'qx-evidence-v06.sqlite'));
  const vectors = openScopedVectorIndex(join(host, 'qx-vectors-v07.sqlite'));
  const embedding = localSemanticModel({connection: () => ({...model, ...embed, provider_id: model.id})}, embed.id, 'embedding');
  const provider = createMemoryProvider({enabled: true, embedding});
  for (const [i, room] of [session, session, other].entries()) {
    const row = evidence.record({persona: 'qx', kind: 'private', scopeId: room}, {id: 'archived'+i, text: '合成证据'+i,
      tier: 'daily', classification: 'experience', occurredAt: Date.now()-3000}, {id: 'ok'+i, type: 'activity-completed'});
    if (i !== 1)vectors.put({scope: {...scope, id: room}, record: row, providerKey: provider.providerKey, vector: [1, 0, 0]});
  }
  evidence.close(); vectors.close();
  const opts = new DatabaseSync(join(host, 'qx-semantic-preferences-v07.sqlite'));
  opts.exec('CREATE TABLE qx_semantic_v07(scope TEXT PRIMARY KEY,embed TEXT NOT NULL,rerank TEXT,embed_hash TEXT NOT NULL,rerank_hash TEXT,ambient INTEGER NOT NULL) STRICT');
  opts.prepare('INSERT INTO qx_semantic_v07 VALUES(?,?,NULL,?,NULL,0)').run(session, embed.id, embedding.attestation);
  opts.close();
  const cloudDir = join(data, 'qx-cloud-memory');
  const cloud = openCloudMemory({dir: cloudDir, scope: owner, readRecords: () => memory.indexable({audit: true}),
    fetchImpl: async(_, {body}) => Response.json({data: JSON.parse(body).input.map((_, index) => ({index, embedding: [1, 0]}))})});
  cloud.configure({enabled: true, baseUrl: model.base_url, dimensions: 2, fullChunks: false, rerank: false, dailyLimit: 9});
  assert.equal((await cloud.sync()).added, 3);
  cloud.close(); memory.close(); policy.close();
  const good = await check('intact');
  assert.deepEqual(good.problems, []);
  assert.equal(good.history.excludedSessions, 1);
  assert.equal(good.manual.ready, 1);
  assert.equal(good.manual.eligible, 2);
  assert.equal(good.wire.stops, 7);
  assert.equal(good.wire.providerCalls, 0);
  assert.equal(good.wire.skipped, 0);
  assert.equal(good.manual.ambient, false);
  assert.equal(good.cloud.fullChunks, false);
  assert.equal(good.cloud.dailyLimit, 9);
  assert.equal(good.cloud.usedToday, 1);
  assert.equal(good.wire.conditional.filter(x => x.included).length, 3);
  assert.deepEqual(good.wire.shortSamples, []);
  assert.equal(good.legacy.groups.manualImport.total, 6);
  const legacy = () => {
    const db = openMemory(data, owner), memory = openArbiter(data, owner);
    try {
      const at = Date.now()-3000;
      const original = {id: 'old-fixture-message', type: 'message', role: 'user', persona_id: 'qx', account: 'local',
        origin: {plugin: 'core', channel: 'web', platform: '控制台'}, channel: 'web', session, external_message_id: 'web_fixture_old_auto',
        ts: new Date(at).toISOString(), text: '这段是使用旧算法收进来的合成原话。'};
      const source = admitOwnerTurn(original, owner, at);
      assert.ok(source?.lineId);
      write(join(dir, '2025-03.jsonl'), original);
      const old = db.write({id: 'old-auto', kind: 'preference', text: original.text, source: '主人私人聊天', evidence: 'owner-statement', observedAt: at});
      const missing = db.write({id: 'missing-auto', kind: 'preference', text: '合成旧算法但没有原话的条目。', source: '主人私人聊天', evidence: 'owner-statement', observedAt: at});
      const legacyDb = new DatabaseSync(join(data, 'qx-memory.sqlite'));
      try {legacyDb.prepare('INSERT INTO qx_hip_receipts VALUES (?,?,?,?,?,?,?,?)')
        .run(owner, source.id, source.signature, at, at, 'auto', old.id, source.lineId);}
      finally {legacyDb.close();}
      const note = memory.recordOwnerNote({kind: 'relationship', text: '这回由主人在桌面明确保存一条关系手记。'});
      const scoped = createScopedMemory(join(host, 'qx-reviewed-memory.sqlite'));
      try {scoped.candidate({...scope, scopeId: scope.id}, {id: 'fixture-old-archive', text: '旧会话补记测试', origin: '已保存', importance: 3});}
      finally {scoped.close();}
      assert.ok(memory.current(note.id) && !memory.current(old.id) && !memory.current(missing.id));
      assert.ok(!memory.records({history: true}).some(x => [old.id, missing.id].includes(x.id)));
      assert.equal(db.write({id: 'old-auto', kind: 'preference', text: original.text, source: '主人私人聊天', evidence: 'owner-statement', observedAt: at}).inserted, false);
    } finally {memory.close(); db.close();}
  };
  legacy();
  const preview = await check('legacy-source-preview', 1);
  assert.equal(preview.legacy.groups.ownerConfirmed.total, 1);
  assert.equal(preview.legacy.groups.manualImport.total, 6);
  assert.deepEqual(preview.legacy.groups.automatic, {total: 2, locatable: 1, verifiedWeb: 1, locatableRatio: .5});
  assert.equal(preview.legacy.groups.sessionNotes.total, 1);
  assert.equal(preview.legacy.withoutLocator, 1);
  assert.equal(preview.legacy.automaticNotVerifiedInDesktop, 1);
  assert.equal(preview.legacy.projections.filter(x => x.verifiedWeb).length, 1);
  assert.equal(preview.legacy.projections.filter(x => x.decision === 'old-rule-awaits-review').length, 2);
  assert.ok(preview.legacy.projections.every(x => /^[a-f0-9]{12}$/u.test(x.tag)));
  const current = openArbiter(data, owner), uploads = [];
  const repair = openCloudMemory({dir: cloudDir, scope: owner, readRecords: () => current.indexable({audit: true}),
    fetchImpl: async(_, {body}) => {
      const {input} = JSON.parse(body); uploads.push(...input);
      return Response.json({data: input.map((_, index) => ({index, embedding: [1, 0]}))});
    }});
  try {
    assert.equal((await repair.sync()).added, 1);
    assert.equal((await repair.sync()).added, 0);
    assert.equal(uploads.length, 1);
    assert.ok(uploads[0].includes('由主人在桌面明确保存'));
  } finally {repair.close(); current.close();}
  const corrupt = join(dir, '2026-10.jsonl');
  writeFileSync(corrupt, Buffer.concat([Buffer.from('{"text":"'), Buffer.from([0xff, 0x9d]), Buffer.from('"}\n{"text":"晴朗"}\n')]));
  const invalid = await check('bad-utf8', 1);
  assert.deepEqual(invalid.problems, ['jsonl']);
  assert.equal(invalid.history.malformed, 1);
  assert.equal(invalid.history.rows, 4);
  write(corrupt, {text: '晴朗'});
  const file = join(cloudDir, 'qx-semantic.sqlite');
  const patch = new DatabaseSync(file);
  patch.exec("DROP TABLE vector_sources; UPDATE settings SET cfg=json_remove(cfg,'$.fullChunks')");
  const [a, b, c] = patch.prepare('SELECT fingerprint FROM vectors').all();
  patch.prepare('UPDATE vectors SET data=NULL,pendingSince=?,ticket=? WHERE fingerprint=?').run(Date.now(), 'queued', a.fingerprint);
  patch.prepare('UPDATE vectors SET data=zeroblob(8) WHERE fingerprint=?').run(b.fingerprint);
  patch.prepare('DELETE FROM vectors WHERE fingerprint=?').run(c.fingerprint);
  patch.close();
  write(join(dir, '2026-11.jsonl'), '{}\n{"broken":\n');
  const bad = await check('damaged-index', 1);
  const {coverage} = bad.cloud;
  assert.deepEqual([coverage.pending, coverage.invalid, coverage.missing, coverage.excluded], [1, 1, 1, 5]);
  assert.deepEqual(bad.problems, ['jsonl', 'cloud-index']);
  const altered = new DatabaseSync(join(data, 'qx-memory.sqlite'));
  altered.exec("UPDATE qx_cache_config SET policy=json_set(policy,'$.revision',1,'$.mode','saving'),revision=1;");
  const saving = await check('saving', 1);
  assert.equal(saving.wire.limit, 1);
  assert.ok(saving.wire.conditional.every(x => x.included));
  altered.exec('UPDATE qx_private_options SET paused=1');
  altered.close();
  assert.equal((await check('paused', 1)).wire.conditional.filter(x => x.included).length, 0);
  const configPath = join(host, 'config', 'config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  write(configPath, {...config, providers: [{...model, protocol: 'unsupported'}]});
  assert.ok((await check('unsupported', 2)).error);
  write(configPath, config);
  write(index, {...meta, current_session: other});
  assert.equal((await check('unverified-scope', 2)).error, 'unverified-scope');
  assert.deepEqual(hits, []);
  receipt = {ok: true, networkSockets, externalRequests: hits.length, sqliteFiles: good.snapshot, sessionScope: good.scope, readonly: true, manual: good.manual, legacy: {...preview.legacy, incrementalRepair: uploads.length, repeatEffects: 0},
    wire: good.wire, damaged: coverage, malformed: bad.history.malformed, invalidUtf8: invalid.history.malformed, pausedAndBound: true};
} catch (error) {
  console.error(error);
  process.exitCode = 1;
  receipt = {ok: false, error: 'synthetic-check-failed', stage, networkSockets, hits};
} finally {trap.close(); rmSync(data, {recursive: true, force: true});}
console.log(JSON.stringify(receipt));
