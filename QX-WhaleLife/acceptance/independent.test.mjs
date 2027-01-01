// Counter-review fixtures independent of the feature module tests.
// No accounts, old profiles or external services. One OS-temp directory per integration test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {Readable} from 'node:stream';
import {deployManagedLife} from '../native-runtime/plugin-deploy.mjs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {acceptFile, safeName} from '../assets/asset-format.mjs';
import {openAssetVault} from '../assets/vault.mjs';
import {readWorld, writeWorld} from '../assets/world-import.mjs';

function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'qx-review-'));
  const source = join(root, '原屋 # [01]'), dest = join(root, '新屋 %23');
  mkdirSync(source);
  const vault = openAssetVault(dest);
  t.after(() => {vault.close(); rmSync(root, {recursive: true, force: true});});
  return {root, source, dest, vault};
}
const json = (name, row) => ({name, bytes: Buffer.from(JSON.stringify(row))});

test('independent: read-only upgrade fixture refuses an unverifiable launcher before creating the data root', t => {
  const {root, source} = fixture(t);
  const protectedData = join(root, 'no-install');
  // An arbitrary text input in place of the old release is never an executable baseline.
  mkdirSync(join(source, 'native-runtime'));
  writeFileSync(join(source, 'native-runtime/start.mjs'), 'throw Error("not an approved program");');
  const helper = fileURLToPath(new URL('upgrade-isolated.mjs', import.meta.url));
  const attempt = spawnSync(process.execPath, [helper, source, source, join(root, 'extract'), protectedData],
    {encoding: 'utf8', timeout: 15000, windowsHide: true});
  assert.equal(attempt.status, 1);
  const report = JSON.parse(attempt.stdout);
  assert.equal(report.failedAt, 'verify-program');
  assert.equal(report.ok, false);
  assert.equal(existsSync(protectedData), false);
  assert.equal(existsSync(join(root, 'extract')), false);
});


function resolvePowerShell() {
  const candidates = [
    process.env.QX_PWSH,
    'pwsh',
    join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe'),
    'powershell.exe',
  ].filter(Boolean);
  for (const exe of candidates) {
    if ((exe.includes('\\') || exe.includes('/')) && !existsSync(exe))continue;
    const probe = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'],
      {encoding: 'utf8', timeout: 5000, windowsHide: true});
    if (!probe.error && probe.status === 0) {
      return {exe, major: Number.parseInt(probe.stdout.trim(), 10) || 0};
    }
  }
  return null;
}

test('independent: Windows lifecycle review rejects missing inputs and cannot start a trial installation',
  {skip: process.platform !== 'win32', timeout: 30000}, t => {
    const shell = resolvePowerShell();
    if (!shell)return t.skip('Neither pwsh nor powershell.exe is available on this host');
    const {root, source} = fixture(t);
    const entry = fileURLToPath(new URL('../installer/Invoke-QX-Acceptance.ps1', import.meta.url));
    let scriptEntry = entry;
    if (shell.major<7) {
      // Invoke-QX-Acceptance.ps1 declares `#requires -Version 7.4` for full review runs;
      // when only Windows PowerShell 5.1 is present, run an isolated temp copy with the
      // #requires directive stripped, $project pinned to the real repo root, and UTF-8 BOM
      // (Windows PowerShell 5.1 parses BOM-less UTF-8 scripts as ANSI code page).
      const projectRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]+$/u, '').replaceAll("'", "''");
      const body = readFileSync(entry, 'utf8')
        .replace(/^#requires\s+-Version\s+[^\r\n]+\r?\n/u, '')
        .replace('$ErrorActionPreference=\'Stop\'', '$ErrorActionPreference=\'Stop\'; $IsWindows=$true; $OutputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)')
        .replace('$project=Split-Path $PSScriptRoot -Parent', `$project='${projectRoot}'`);
      scriptEntry = join(root, 'Invoke-QX-Acceptance-ps51.ps1');
      writeFileSync(scriptEntry, '\uFEFF'+body, 'utf8');
    }
    const report = join(root, 'not-created');
    const current = '0'.repeat(40);
    const partial = ['-Commit', current, '-Chromium', join(source, 'unused-browser.exe')];
    const previous = ['-PreviousCommit', '1'.repeat(40)];
    const cases = [
      {args: ['-LifecycleReview', ...partial], error: /-PreviousCommit/u},
      {args: ['-LifecycleReview', '-PreviousCommit', 'invalid', ...partial], error: /-PreviousCommit/u},
      {args: ['-ReleaseReview', '-PreviousCommit', current, ...partial], error: /-PreviousCommit/u},
      {args: ['-LifecycleReview', '-InstallTrial', ...previous, ...partial], error: /-InstallTrial/u},
      {args: ['-ReleaseReview'], error: /-Chromium/u},
      {args: ['-LifecycleReview', '-DshElectron', entry, ...previous, ...partial], error: /-DshCoreArchive/u},
    ];
    for (const {args, error} of cases) {
      const result = spawnSync(shell.exe, ['-NoProfile', '-NonInteractive', '-File', scriptEntry, '-WhaleLife', source, '-ReportDir', report, ...args],
        {encoding: 'utf8', timeout: 8000, windowsHide: true});
      assert.ifError(result.error);
      assert.equal(result.status, 2, args.join(' '));
      const combined = (result.stdout+result.stderr).replace(/\r?\n/gu, '');
      assert.match(combined, error);
      assert.equal(existsSync(report), false);
    }
  });

test('independent: Windows paths and normalized names cannot nominate a source outside the selected directory', () => {
  for (const path of ['../private.md', './x.md', 'C:\\archive\\day.md', '\\\\remote\\share\\book.md',
    'a/COM¹.txt', 'a/aux.md', 'b/name:stream.md', 'a/．．/f.md', 'a/ａ／ｂ.md', 'a/note.md.', 'a/node_modules/x.md', 'a/logs/x.md']) {
    assert.throws(() => safeName(path), /invalid-name|excluded-path/u);
  }
  const long = ['旧家', ...Array(24).fill('散记与画册 体验版'), '100% # [特别].md'].join('/');
  assert.equal(safeName(long), long);
});

test('independent: service cookie aliases and signed URLs are not imported as harmless metadata', () => {
  const got = acceptFile(json('works/meta.json', {caption: '晴天', settings: {
    SESSDATA: 'SYNTHETIC_1', bili_jct: 'SYNTHETIC_2', skey: 'SYNTHETIC_3',
    api_token_raw: 'SYNTHETIC_4', tokenValue: 'SYNTHETIC_5', access_hash: 'SYNTHETIC_6',
    preview: 'https://example.invalid/demo.png?sig=SYNTHETIC_7', fullwidth: {'ｃｏｏｋｉｅ': 'SYNTHETIC_8'},
  }}));
  assert.equal(got.warning, 'filtered-fields');
  assert.doesNotMatch(got.bytes.toString('utf8'), /SYNTHETIC_/u);
  assert.equal(JSON.parse(got.bytes).caption, '晴天');
  for (const key of ['SESSDATA', 'bili_jct', 'skey']) {
    assert.throws(() => acceptFile({name: '记录.md', bytes: Buffer.from('备注 '+key+'=SYNTHETIC_9')}), /sensitive-text/u);
  }
  const cfg = acceptFile(json('config.json', {wakeTime: '09:00', reviewTime: '21:00', language: 'zh', access_token: 'remove', runCommand: 'never'}));
  assert.deepEqual(JSON.parse(cfg.bytes), {wakeTime: '09:00', reviewTime: '21:00', language: 'zh'});
});

test('independent: a long blank margin in a private note does not hang intake', () => {
  // The old unanchored optional whitespace prefix took >1s for 32 KiB and scaled quadratically.
  // A separate child and a generous hard timeout protect the regression runner.
  const source = new URL('../assets/asset-format.mjs', import.meta.url).href;
  const body = "import {risky} from "+JSON.stringify(source)+"; if(risky(' '.repeat(256*1024)+'end')||!risky('note\\0x'))process.exit(3)";
  const probe = spawnSync(process.execPath, ['--input-type=module', '-e', body], {encoding: 'utf8', timeout: 10000, windowsHide: true});
  assert.equal(probe.status, 0);
});

test('independent: a live WAL yields the last commit across tables; later commit and rollback restore one prior projection', t => {
  const {source, vault} = fixture(t);
  const file = join(source, '文档 # [03] %.sqlite');
  const db = new DatabaseSync(file);
  try {
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
      CREATE TABLE notes(id INTEGER PRIMARY KEY,body TEXT,secret TEXT);
      CREATE TABLE events(seq INTEGER,title TEXT);
      CREATE TABLE auth(token TEXT);
      INSERT INTO auth VALUES ('CANARY_HIDDEN');
      BEGIN IMMEDIATE;
      INSERT INTO notes VALUES(1,'旧记录','CANARY_HIDDEN');
      INSERT INTO events VALUES(1,'旧约定'); COMMIT;
      BEGIN IMMEDIATE;
      INSERT INTO notes VALUES(2,'新记录','CANARY_HIDDEN');
      INSERT INTO events VALUES(2,'新约定');`);
    assert.ok(existsSync(file+'-wal'));
    const ingest = () => {
      const plan = vault.previewDirectory(source);
      assert.equal(plan.items.length, 1);
      assert.equal(plan.items[0].kind, 'sqlite');
      assert.equal(vault.confirm(plan.batchId, plan.digest).verified, true);
      return plan;
    };
    const check = n => {
      const live = vault.list(); assert.equal(live.length, 1);
      const text = vault.read(live[0].id).toString('utf8');
      assert.doesNotMatch(text, /CANARY_HIDDEN|CREATE TABLE/u);
      const {tables} = JSON.parse(text);
      assert.equal(tables.notes.length, n);
      assert.equal(tables.events.length, n);
      assert.deepEqual(tables.notes.map(x => x.id), tables.events.map(x => x.seq));
    };
    ingest(); check(1);
    db.exec('COMMIT');
    const next = ingest(); check(2);
    assert.equal(vault.retract(next.batchId).restored, 1);
    check(1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM events').get().n, 2);
  } finally {db.close();}
});

test('independent: a linked SQLite sidecar is not opened or written through', t => {
  const {root, dest, vault} = fixture(t);
  vault.close();
  const outside = join(root, 'untouched');
  writeFileSync(outside, 'OUTSIDE');
  linkSync(outside, join(dest, 'qx-assets.sqlite-wal'));
  assert.throws(() => openAssetVault(dest), /unsafe-store/u);
  assert.equal(readFileSync(outside, 'utf8'), 'OUTSIDE');
});

test('independent: 48 hours since sowing is not 48 watered hours; replay and withdrawal preserve the previous harvest', t => {
  const {vault} = fixture(t);
  const now = Date.parse('2026-12-15T16:00:00Z');
  const crop = {name: '小番茄', sownAt: '2026-12-14T00:00:00+08:00',
    countedAt: '2026-12-13T16:00:00Z', wateredUntil: '2026-12-14T16:00:00Z', growth: 0};
  const cottage = {seed: 101, generator: 1, at: 'garden', since: crop.sownAt, crop, changes: {}};
  const commit = () => {
    const plan = vault.previewFiles([json('cottage.json', cottage),
      json('activity/2026-12-14.jsonl', {time: crop.sownAt, tool: 'room', summary: '播种', outside: false, status: 'ok'})], 'move-01');
    const result = vault.confirm(plan.batchId, plan.digest);
    return result;
  };
  assert.equal(commit().imported, 2);
  const first = readWorld(vault, {now});
  assert.equal(first.cottage.crop.thirsty, true);
  assert.equal(first.cottage.crop.ageHours, 48);
  assert.equal(first.cottage.crop.growth, 24);
  assert.equal(first.history[0].beijing.slice(0, 19), '2026-12-14T00:00:00');
  const water = writeWorld(vault, {worldId: first.worldId, revision: first.revision, action: 'water'}, {now});
  const future = now+86400000;
  const picked = writeWorld(vault, {worldId: water.worldId, revision: water.revision, action: 'harvest'}, {now: future});
  assert.equal(picked.cottage.crop, null);
  assert.deepEqual(picked.inventory, [{name: '小番茄', count: 1}]);
  const second = commit(); assert.equal(second.imported, 0);
  vault.retract(second.batchId);
  const after = readWorld(vault, {now: future});
  assert.equal(after.revision, picked.revision);
  assert.equal(after.historyCount, picked.historyCount);
  assert.deepEqual(after.inventory, picked.inventory);
  assert.equal(after.cottage.crop, null);
});

test('independent: both default Chinese picker labels work; neither a filesystem address nor a secret can be a label', t => {
  const {vault} = fixture(t);
  for (const value of ['浏览器文件夹', '旧家资料', '旧家备忘 01']) {
    const {batchId} = vault.begin(value);
    assert.ok(vault.batches().some(row => row.batchId === batchId && row.sourceId === value));
    vault.cancel(batchId);
  }
  for (const value of ['../location', 'D:\\abc', 'https://example.invalid/x', 'sk-AAAAAAABBBCCCDDDEE', 'a\u0000b']) {
    assert.throws(() => vault.begin(value), /invalid-source/u);
  }
});

async function syntheticHost(run, corrupt) {
  const temp = mkdtempSync(join(realpathSync(tmpdir()), 'qx-deployed-'));
  const host = join(temp, 'host'), controller = new AbortController(), signal = controller.signal;
  const routes = new Map(), cleanup = [];
  mkdirSync(host);
  let failSession = false;
  try {
    const project = fileURLToPath(new URL('../', import.meta.url));
    await (await deployManagedLife(host, project, 'synthetic-entry')).commit();
    if (corrupt) {
      const damaged = join(temp, corrupt);
      mkdirSync(join(damaged, '..'), {recursive: true});
      writeFileSync(damaged, 'synthetic invalid SQLite');
    }
    const {apply} = await import(pathToFileURL(join(host, 'plugins/qx-life/index.ts')));
    const ctx = {signal,
      sessions: {current: async() => {
        if (failSession)throw Error('Synthetic session lookup failure');
        return 'web_'+'a'.repeat(32);
      }, currentPersona: async() => 'qx', list: async() => [], registerContextProvider() {}},
      models: {list: () => []}, memory: {readFacts: async() => [], localFacts: async() => ({text: '', current: true, binding: ''}),
        registerMeaning(listener) {assert.equal(typeof listener, 'function'); return () => {};}},
      tools: {registerTransient() {}}, on() {}, effect: f => cleanup.push(f()), web: {page() {}, api: (path, f) => routes.set(path, f)}};
    const callRoute = async (route, body) => {
      const req = Readable.from([Buffer.from(JSON.stringify(body))]);
      const reply = {};
      req.method = 'POST';
      req.headers = { 'content-type': 'application/json' };
      await routes.get(route)(req, {
        writeHead: (code) => { reply.code = code; },
        end: (data) => { reply.body = JSON.parse(data); },
      }, { signal });
      return reply;
    };
    await run({
      host,
      ctx,
      apply: () => apply(ctx),
      setFailure: (v) => { failSession = v; },
      call: (body) => callRoute('/plugins/qx-life/world', body),
      callRoute,
    });
  } finally {
    controller.abort();
    try {
      const released = await Promise.allSettled(cleanup.map(f => Promise.resolve().then(f)));
      assert.ok(released.every(r => r.status === 'fulfilled'), JSON.stringify(released));
    } finally {rmSync(temp, {recursive: true, force: true});}
  }
}

test('independent: a session lookup failure cannot leave an appointment written before the user retries', async() => {
  await syntheticHost(async api => {
    api.apply(); const appointment = {action: 'plan', title: '日程回归', dueAt: Date.now()+86400000};
    api.setFailure(true);
    assert.equal((await api.call(appointment)).code, 500);
    api.setFailure(false);
    assert.equal((await api.call({action: 'read'})).body.world.activities.length, 0);
    const retry = await api.call(appointment);
    assert.equal(retry.code, 200);
    assert.equal(retry.body.world.activities.filter(a => a.title === '日程回归').length, 1);
  });
});

test('independent: each simultaneous local semantic configuration replies with its own settings', async () => {
  await syntheticHost(async ({ ctx, apply, callRoute }) => {
    const route = '/plugins/qx-life/semantic';
    ctx.models.connection = id => ({
      type: 'embedding', protocol: 'openai-compatible', model: id,
      provider_id: 'fixture', base_url: 'http://127.0.0.1:1/v1', dimensions: 3,
    });
    apply();
    const session = (await callRoute(route, { action: 'locate' })).body.session;
    const release = Promise.withResolvers();
    const firstReady = Promise.withResolvers();
    const secondReady = Promise.withResolvers();
    const arrivals = [firstReady, secondReady];
    ctx.memory.localFacts = () => {
      arrivals.shift()?.resolve();
      return release.promise;
    };
    const configure = (embedding, ambient) => callRoute(route, {
      action: 'configure', session, enabled: true, confirmLocal: true, embedding, ambient,
    });

    const first = configure('fixture-a', false);
    await Promise.race([firstReady.promise, first]);
    const second = configure('fixture-b', true);
    await Promise.race([secondReady.promise, second]);
    release.resolve({ current: true, binding: 'fixture' });

    const responses = await Promise.all([first, second]);
    assert.deepEqual(responses.map(({ code, body }) => [code, body.settings]), [
      [200, { embedding: 'fixture-a', rerank: null, ambient: false }],
      [200, { embedding: 'fixture-b', rerank: null, ambient: true }],
    ]);
    assert.deepEqual((await callRoute(route, { action: 'read', session })).body.settings, responses[1].body.settings);
  });
});

test('independent: a failed native plugin startup releases all databases already opened', async() => {
  const touched = new Set(), proto = DatabaseSync.prototype;
  const original = ['exec', 'prepare'].map(name => [name, proto[name]]);
  for (const [name, method] of original)
    proto[name] = function(...args) {touched.add(this); return method.apply(this, args);};
  try {
    for (const leaf of ['qx-world-v06.sqlite',
      '../qx-cloud-memory/qx-semantic.sqlite', '../qx-memory.sqlite', '../qx-assets.sqlite']) {
      await syntheticHost(async api => assert.throws(api.apply), join('host', leaf));
      assert.deepEqual([...touched].filter(db => db.isOpen).map(db => db.location()), [], leaf);
      touched.clear();
    }
    const lazyStores = [
      'qx-registry-v10.sqlite',
      'qx-home-v10.sqlite',
      'qx-evidence-v06.sqlite',
      'qx-specialties-v06.sqlite',
      'qx-planner-models-v07.sqlite',
      'qx-planner-v07.sqlite',
      'qx-semantic-preferences-v07.sqlite',
      'qx-vectors-v07.sqlite',
    ];
    await syntheticHost(async api => {
      api.apply();
      for (const leaf of lazyStores) {
        assert.equal(existsSync(join(api.host, leaf)), false, `startup should not create ${leaf}`);
      }
      const session = (await api.callRoute('/plugins/qx-life/registry', { action: 'locate' })).body.session;
      const regRead = await api.callRoute('/plugins/qx-life/registry', { action: 'read', session });
      assert.equal(regRead.code, 200);
      assert.deepEqual(regRead.body, { modules: [], grants: [], receipts: [], events: [] });

      const homeRead = await api.callRoute('/plugins/qx-life/home-v10/state', { action: 'read', session });
      assert.equal(homeRead.code, 200);
      assert.deepEqual(homeRead.body, { paused: false, version: 0, nextOffset: null, items: [] });

      const memRead = await api.callRoute('/plugins/qx-life/memory', { action: 'read', session });
      assert.equal(memRead.code, 200);
      assert.deepEqual(memRead.body.notes, []);

      const specRead = await api.callRoute('/plugins/qx-life/specialties', { action: 'read', session });
      assert.equal(specRead.code, 200);
      assert.equal(specRead.body.value.termsCount, 0);

      const plannerRead = await api.callRoute('/plugins/qx-life/planner', { action: 'read', session });
      assert.equal(plannerRead.code, 200);
      assert.deepEqual(plannerRead.body.settings, { enabled: false, rev: 0 });
      assert.deepEqual(plannerRead.body.proposals, []);

      const biliGrant = await api.callRoute('/plugins/qx-life/connections', { action: 'biliGrant', session });
      assert.equal(biliGrant.code, 200);
      assert.deepEqual(biliGrant.body.result, { enabled: false, dailyLimit: 20, usedToday: 0, revision: 0 });

      const semRead = await api.callRoute('/plugins/qx-life/semantic', { action: 'read', session });
      assert.equal(semRead.code, 200);
      assert.equal(semRead.body.settings, null);

      const semSearch = await api.callRoute('/plugins/qx-life/semantic', { action: 'search', session, text: '测试' });
      assert.equal(semSearch.code, 200);
      assert.deepEqual(semSearch.body.result.ranked, []);

      for (const leaf of lazyStores) {
        assert.equal(existsSync(join(api.host, leaf)), false, `read-only access should not create ${leaf}`);
      }
    });
    assert.equal([...touched].filter(db => db.isOpen).length, 0);
    const corruptCases = [
      ['qx-registry-v10.sqlite', '/plugins/qx-life/registry', { action: 'read' }, 400],
      ['qx-home-v10.sqlite', '/plugins/qx-life/home-v10/state', { action: 'read' }, 500],
      ['qx-evidence-v06.sqlite', '/plugins/qx-life/memory', { action: 'read' }, 409],
      ['qx-specialties-v06.sqlite', '/plugins/qx-life/specialties', { action: 'read' }, 400],
      ['qx-planner-models-v07.sqlite', '/plugins/qx-life/planner', { action: 'read' }, 400],
      ['qx-planner-v07.sqlite', '/plugins/qx-life/planner', { action: 'read' }, 400],
      ['qx-semantic-preferences-v07.sqlite', '/plugins/qx-life/semantic', { action: 'read' }, 400],
      ['qx-vectors-v07.sqlite', '/plugins/qx-life/semantic', { action: 'search', text: '测试' }, 400],
    ];
    for (const [leaf, route, payload, expectedCode] of corruptCases) {
      await syntheticHost(async api => {
        api.apply();
        const session = (await api.callRoute('/plugins/qx-life/registry', { action: 'locate' })).body.session;
        const badRead = await api.callRoute(route, { ...payload, session });
        assert.equal(badRead.code, expectedCode, leaf);
      }, join('host', leaf));
      assert.deepEqual([...touched].filter(db => db.isOpen).map(db => db.location()), [], leaf);
      touched.clear();
    }
  } finally {
    for (const [name, method] of original)proto[name] = method;
    for (const db of touched)if (db.isOpen)db.close();
  }
});
