import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { EventEmitter } from 'node:events';

import { deployManagedLife } from '../native-runtime/plugin-deploy.mjs';
import { previousDesktopProgram } from '../native-runtime/previous-program.mjs';
import { readAppointment, syncCancelledCommitments, cstMinute } from '../native-life/chat-appointments.mjs';
import { classify } from '../continuity/hippocampus-model.mjs';
import { openArbiter, bindOwnerLedger, admitOwnerTurn } from '../continuity/arbiter.mjs';
import { openHippocampus } from '../continuity/hippocampus.mjs';
import { createLifeEngine } from '../native-life/world-v06.mjs';
import { mountQQ } from '../native-life/onebot.mjs';
import { createUpdater } from '../updater.mjs';
import { lifePermission } from '../migration/workspace-notes.mjs';
import { openAssetVault } from '../assets/vault.mjs';
import { openNotebook } from '../assets/notebook.mjs';

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = dirname(projectRoot);
const cleanDir = dir => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {} };

test('P0-1: deployManagedLife upgrades cleanly from published main commits (including 2b5b63e) and still rejects unknown edits', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-upgrade-main-'));
  const revisions = ['dca3c91864eee1e3a7fb4334ce16e284865d8f85', '2b5b63e4c3a136c1ec32cce6e0c1216c11af3ba9',
    'adc219aa1a613ffdd3e47d155d18a439180375e5'];
  const publishedFile = (sha, path) => execFileSync('git', ['-C', repoRoot, 'show', `${sha}:QX-WhaleLife/${path}`], {
    maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
  });
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const current = git(repoRoot, 'rev-parse', 'HEAD');
  try {
    for (const sha of revisions) {
      const installRoot = join(dir, sha.slice(0, 7));
      const data = join(installRoot, 'native-life');
      const hostDir = join(data, 'host');
      const managed = join(installRoot, '.qx-desktop');
      const repo = join(installRoot, 'qx-workspace');
      const stage = join(managed, 'stage/src/QX-WhaleLife');
      mkdirSync(stage, { recursive: true });
      git(repoRoot, 'clone', '--shared', '--no-checkout', repoRoot, repo);
      git(repo, 'update-ref', 'HEAD', sha);
      const proof = { root: installRoot, old: sha, target: current, prior: 'present', candidate: 'pending' };
      writeFileSync(join(managed, 'update-pending.json'), JSON.stringify(proof));
      const pluginDir = join(hostDir, 'plugins', 'qx-life');
      // A renamed file still belongs to the old program. Read that commit's manifest as text.
      const manifest = publishedFile(sha, 'native-runtime/program-integrity.mjs').toString('utf8');
      const list = /export const managedProgramFiles=Object\.freeze\(\[([\s\S]*?)\]\);/u.exec(manifest)?.[1];
      assert.match(list ?? '', /^\s*(?:'[a-z0-9._/+-]+',?\s*)+$/iu, sha);
      for (const [, rel] of list.matchAll(/'([^']+)'/gu)) {
        const buf = publishedFile(sha, rel.includes('/') ? rel : 'native-life/' + rel);
        const out = join(pluginDir, rel);
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, buf);
      }
      const prev = await deployManagedLife(hostDir, projectRoot, 'test-upg-prev', {
        preview: true, previous: () => previousDesktopProgram(data, stage, true),
      });
      assert.equal(prev.ok, true);
      assert.equal(prev.status, 'recognized-baseline');

      git(repo, 'update-ref', 'HEAD', current);
      writeFileSync(join(managed, 'update-committed.json'), JSON.stringify({ ...proof, candidate: 'present' }));
      const previous = () => previousDesktopProgram(data, join(repo, 'QX-WhaleLife'));
      const txn = await deployManagedLife(hostDir, projectRoot, 'test-upg-run', { previous });
      assert.ok(txn);
      await txn.commit();

      writeFileSync(join(pluginDir, 'onebot.mjs'), '// local unknown edit\n', 'utf8');
      await assert.rejects(
        () => deployManagedLife(hostDir, projectRoot, 'test-upg-bad', { preview: true, previous }),
        /不是上次成功版本/
      );
      assert.equal(readFileSync(join(pluginDir, 'onebot.mjs'), 'utf8'), '// local unknown edit\n');
    }
  } finally {
    cleanDir(dir);
  }
});

test('P0-2: updater migrates legacy fix/qx-013-stability release to main and rolls back cleanly while refusing non-main apply targets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-updater-legacy-'));
  try {
    const src = join(dir, 'src'), repo = join(dir, 'repo'), hostRoot = join(dir, 'host'), dataRoot = join(dir, 'data'), remote = join(dir, 'remote');
    for (const p of [src, hostRoot, dataRoot, remote]) mkdirSync(p, { recursive: true });
    const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const commit = (cwd, msg) => {
      git(cwd, 'add', '.');
      git(cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', msg);
      return git(cwd, 'rev-parse', 'HEAD');
    };
    git(remote, 'init', '--bare');
    git(hostRoot, 'init');
    writeFileSync(join(hostRoot, 'fixture'), 'host');
    const hostSha = commit(hostRoot, 'host');
    git(src, 'init', '-b', 'main');
    mkdirSync(join(src, 'QX-WhaleLife'), { recursive: true });
    writeFileSync(join(src, 'QX-WhaleLife', '.gitignore'), 'gateway.source.lock\n');
    const format = 'QX_WHALELIFE_TRIAL_V2';
    writeFileSync(join(dataRoot, 'qx-trial.marker'), format + '\n');
    const manifest = (channel, version) => JSON.stringify({
      version, trialDataFormat: format, whaleLifeCommit: hostSha, updateChannel: channel,
    });
    const mPath = join(src, 'QX-WhaleLife', 'desktop-release.json');
    writeFileSync(mPath, manifest('fix/qx-013-stability', '0.13.9'));
    const legacySha = commit(src, 'legacy release');
    git(src, 'remote', 'add', 'origin', remote);
    git(src, 'push', 'origin', 'main');
    git(dir, 'clone', '-b', 'main', remote, repo);

    writeFileSync(mPath, manifest('main', '0.13.10'));
    const mainSha = commit(src, 'main release');
    git(src, 'push', 'origin', 'main');

    const u = createUpdater({ repoRoot: repo, remote });
    const applied = await u.apply({ expected: mainSha, dataRoot, hostRoot });
    assert.equal(applied.state, 'updated');
    assert.equal(applied.previous, legacySha);
    assert.equal(applied.current, mainSha);
    assert.equal(git(repo, 'rev-parse', 'HEAD'), mainSha);

    const rolled = await u.rollback({ expected: legacySha, dataRoot, hostRoot });
    assert.equal(rolled.state, 'rolled-back');
    assert.equal(rolled.current, legacySha);
    assert.equal(git(repo, 'rev-parse', 'HEAD'), legacySha);

    // Refuses applying TO a legacy-channel commit
    writeFileSync(mPath, manifest('fix/qx-013-stability', '0.13.11'));
    const badTarget = commit(src, 'legacy target');
    git(src, 'push', 'origin', 'main');
    await assert.rejects(() => u.apply({ expected: badTarget, dataRoot, hostRoot }), /Invalid release manifest/i);
  } finally {
    cleanDir(dir);
  }
});

test('P1-7: free-form prose never direct-schedules World; traceable qx_life_plan(action=appointment) requires verified quote', async () => {
  const row = (text, id = 'web_m1') => ({
    type: 'message', role: 'user', channel: 'web', account: 'local',
    persona_id: 'qx', origin: { channel: 'web', plugin: 'core', platform: '控制台' },
    session: 'web_11111111111111111111111111111111',
    external_message_id: id, text, ts: '2026-12-18T02:00:00.000Z',
  });
  for (const prose of [
    '明天下午三点提醒我喝水只是小说里的台词',
    '明天下午三点提醒我喝水是小说台词',
    '明天下午三点提醒我喝水这只是念一下台词不用真的设提醒',
    '明天下午三点提醒我“喝水”',
    '明天下午三点提醒我喝水',
    '明天下午三点提醒我给阳台上新买的那几盆薄荷浇水顺便收衣服',
  ]) {
    assert.equal(readAppointment(row(prose)), null, prose);
  }
  const explicit = readAppointment(row('约定 2026-12-19 15:00 给阳台上新买的那几盆薄荷浇水顺便收衣服', 'web_msg_exp'));
  assert.equal(explicit?.action, 'schedule');
  assert.equal(explicit?.title, '给阳台上新买的那几盆薄荷浇水顺便收衣服');

  // Verify traceable qx_life_plan(action='appointment') via real deployed plugin layout
  const dir = mkdtempSync(join(tmpdir(), 'qx-plan-appt-'));
  const hostDir = join(dir, 'host');
  const now = Date.parse('2026-12-18T04:00:00.000Z');
  const world = createLifeEngine(':memory:', { now: () => now });
  try {
    const txn = await deployManagedLife(hostDir, projectRoot, 'test-plan-appt');
    await txn.commit();
    const { registerPrivateTools } = await import(pathToFileURL(join(hostDir, 'plugins', 'qx-life', 'private-tools.mjs')).href);
    const tools = new Map();
    const sid = 'web_11111111111111111111111111111111';
    const toolTurns = new Map([[sid, { messageId: 'm-99', userText: '明天下午三点提醒我给阳台上的盆栽浇水顺便收衣服' }]]);
    registerPrivateTools({
      ctx: { tools: { registerTransient: def => { tools.set(def.name, def); return () => {}; } } },
      dataRoot: dir, world, cycle: { recallPaused: () => false }, toolTurns,
      trusted: async () => sid, webSession: id => id === sid, warn: () => {},
    });
    const plan = tools.get('qx_life_plan');
    const sess = { id: sid, channel: 'web', account: 'local', personaId: 'qx', origin: { channel: 'web' } };
    const missingQuote = await plan.run({ action: 'appointment', title: '浇水', when: '明天下午三点', quote: '并不在原话里' }, sess);
    assert.equal(missingQuote.receipt.status, 'missing-quote');
    assert.equal(world.snapshot().activities.length, 0);

    const ok = await plan.run({
      action: 'appointment',
      title: '给阳台上的盆栽浇水顺便收衣服',
      when: '明天下午三点',
      quote: '明天下午三点提醒我给阳台上的盆栽浇水顺便收衣服',
    }, sess);
    assert.equal(ok.receipt.changed, true);
    const saved = world.snapshot().activities.find(a => a.id === ok.receipt.id);
    assert.equal(saved?.title, '给阳台上的盆栽浇水顺便收衣服');
    assert.equal(saved?.dueAt, cstMinute('2026-12-19 15:00'));
    assert.equal(saved?.kind, 'appointment');
    assert.equal(saved?.source, 'owner');
    // Owner appointment remains protected from autonomous cancellation
    const denied = await plan.run({ action: 'cancel', id: saved.id, rev: saved.rev }, sess);
    assert.equal(denied.receipt.status, 'owner-agreement');
  } finally {
    world.close();
    cleanDir(dir);
  }
});

test('P1-8: stated real fact mentioning 语言习惯 or 旧仓库 is not misclassified as language/engineering and recalls cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-hip-facet-'));
  const arbiter = openArbiter(dir, 'owner');
  try {
    const ledger = bindOwnerLedger(arbiter, 'owner');
    const hip = openHippocampus(ledger.db, 'owner', { memory: arbiter });
    const factLang = {
      kind: 'history',
      text: '今天我在读一本讲语言习惯的回忆录',
      claim: { subject: 'owner', world: 'real', certainty: 'stated', evidenceIds: ['e1'] },
    };
    const factWarehouse = {
      kind: 'event',
      text: '周末去了旧仓库看陶展',
      claim: { subject: 'owner', world: 'real', certainty: 'stated', evidenceIds: ['e2'] },
    };
    assert.notEqual(classify(factLang), 'language');
    assert.notEqual(classify(factWarehouse), 'engineering');

    const now = Date.now();
    const rawTurn = { id: 'n-lang-1', type: 'message', role: 'user', channel: 'web', account: 'local', persona_id: 'qx', origin: { channel: 'web', plugin: 'core', platform: '控制台' }, session: 'web_11111111111111111111111111111111', external_message_id: 'web_msg_001', text: '今天我在读一本讲语言习惯的回忆录', ts: new Date(now).toISOString() };
    ledger.stage(admitOwnerTurn(rawTurn, 'owner', now));
    const src = ledger.openSource('web', 'web_11111111111111111111111111111111', 'n-lang-1', '今天我在读一本讲语言习惯的回忆录');
    assert.ok(src);
    const applied = ledger.applySemantics(src, [], {
      operations: [{ action: 'create', kind: 'history', text: '今天我在读一本讲语言习惯的回忆录', subject: 'owner', world: 'real', certainty: 'stated', quote: '今天我在读一本讲语言习惯的回忆录' }],
    });
    assert.equal(applied.changed, true);
    const statedRow = arbiter.records().find(r => r.claim?.certainty === 'stated');
    assert.ok(statedRow, 'stated claim row should exist');
    const recalled = hip.recall('语言习惯 回忆录', { limit: 5, rankedIds: [statedRow.id] });
    assert.ok(recalled.some(r => r.id === statedRow.id), 'stated fact mentioning 语言习惯 must be recallable');
  } finally {
    arbiter.close();
    cleanDir(dir);
  }
});

test('P1-6: delayed hippocampus commitment cancellation triggers unified onSemanticsApplied sync to World', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-hip-cancel-'));
  const arbiter = openArbiter(dir, 'owner');
  const world = createLifeEngine(join(dir, 'world.sqlite'));
  try {
    const ledger = bindOwnerLedger(arbiter, 'owner');
    const now = Date.now();
    const tomorrowDay = new Date(now + 8 * 3600 * 1000 + 24 * 3600 * 1000).toISOString().slice(0, 10);
    const dueAt = cstMinute(`${tomorrowDay} 15:00`);
    world.schedule({ id: 'appt-1', title: '喝水', dueAt });
    assert.equal(world.snapshot().activities.find(a => a.title === '喝水')?.state, 'scheduled');
    const mkTurn = (id, extId, text, at) => ({ id, type: 'message', role: 'user', channel: 'web', account: 'local', persona_id: 'qx', origin: { channel: 'web', plugin: 'core', platform: '控制台' }, session: 'web_11111111111111111111111111111111', external_message_id: extId, text, ts: new Date(at).toISOString() });
    ledger.stage(admitOwnerTurn(mkTurn('n-c1', 'web_msg_c1', '明天下午三点提醒我喝水', now), 'owner', now));
    const src1 = ledger.openSource('web', 'web_11111111111111111111111111111111', 'n-c1', '明天下午三点提醒我喝水');
    ledger.applySemantics(src1, [], {
      operations: [{ action: 'create', kind: 'commitment', text: '明天下午三点提醒我喝水', subject: 'owner', world: 'real', certainty: 'stated', quote: '明天下午三点提醒我喝水' }],
    });
    const commitRow = arbiter.records().find(r => r.kind === 'commitment' && r.status === 'current');
    assert.ok(commitRow);

    const synced = [];
    const warnings = [];
    const hip = openHippocampus(ledger.db, 'owner', {
      memory: arbiter,
      onSemanticsApplied({ source, targets, args }) {
        synced.push({ source, targets, args });
        syncCancelledCommitments(world, source, targets, args, msg => warnings.push(msg));
      },
    });
    ledger.stage(admitOwnerTurn(mkTurn('n-c2', 'web_msg_c2', '喝水那件事啊还是算了，已经有人来接班啦', now + 1000), 'owner', now + 1000));
    const src2 = ledger.openSource('web', 'web_11111111111111111111111111111111', 'n-c2', '喝水那件事啊还是算了，已经有人来接班啦');
    const res = await hip.plan({
      authorize: true,
      maxCost: 0.08,
      readSources: async () => [src2],
      budget: { reserve: () => 't1', settle: () => true },
      provider: async () => ({
        finish_reason: 'stop',
        text: JSON.stringify({
          results: [{
            slot: 0,
            operations: [{ action: 'cancel', target: 0, quote: '喝水那件事啊还是算了' }],
          }],
        }),
      }),
    });
    assert.equal(res.status, 'applied');
    assert.equal(synced.length, 1);
    assert.equal(warnings.length, 0);
    assert.equal(world.snapshot().activities.find(a => a.title === '喝水')?.state, 'cancelled');

    // Duplicate same-title appointments on different dates cancel ONLY the matching date's activity.id
    const baseAt = Date.parse('2026-12-18T04:00:00.000Z');
    const world2 = createLifeEngine(':memory:', { now: () => baseAt });
    try {
      const a1 = world2.schedule({ id: 'dup-d1', title: '取快递', dueAt: cstMinute('2026-12-19 15:00') });
      const a2 = world2.schedule({ id: 'dup-d2', title: '取快递', dueAt: cstMinute('2026-12-20 15:00') });
      const w2 = [];
      syncCancelledCommitments(world2, { id: 's1', at: baseAt }, [
        { slot: 0, kind: 'commitment', text: '2026-12-19 15:00 去取快递', observedAt: baseAt },
      ], { operations: [{ action: 'cancel', target: 0 }] }, msg => w2.push(msg));
      assert.equal(w2.length, 0);
      assert.equal(world2.snapshot().activities.find(a => a.id === a1.id)?.state, 'cancelled');
      assert.equal(world2.snapshot().activities.find(a => a.id === a2.id)?.state, 'scheduled');

      // Ambiguous duplicate with no date cue refuses to guess and emits observable warning
      world2.schedule({ id: 'dup-d3', title: '取快递', dueAt: cstMinute('2026-12-21 15:00') });
      syncCancelledCommitments(world2, { id: 's2', at: baseAt }, [
        { slot: 0, kind: 'commitment', text: '取快递那件事', observedAt: baseAt },
      ], { operations: [{ action: 'cancel', target: 0 }] }, msg => w2.push(msg));
      assert.equal(w2.length, 1);
      assert.match(w2[0], /多项同名约定/);
      assert.equal(world2.snapshot().activities.filter(a => a.state === 'scheduled').length, 2);
    } finally {
      world2.close();
    }
  } finally {
    world.close();
    arbiter.close();
    cleanDir(dir);
  }
});

test('P2: corrupted config fails closed to workspace permission; letterShelf metadata never reads vault bodies', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-p2-review-'));
  try {
    // Missing config defaults to 'full'
    assert.equal(await lifePermission(dir), 'full');
    // Corrupted existing config fails closed to 'workspace'
    writeFileSync(join(dir, 'qx-workspace-notes.json'), '{broken json', 'utf8');
    assert.equal(await lifePermission(dir), 'workspace');

    // letterShelf() must return count + titles without calling vault.read()
    const vault = openAssetVault(dir, 'owner-p2');
    const origRead = vault.read.bind(vault);
    let bodyReads = 0;
    const spiedVault = { ...vault, read(...a) { bodyReads++; return origRead(...a); } };
    const book = openNotebook({ vault: spiedVault });
    try {
      const p = vault.previewFiles([{ name: '致未来的信.md', bytes: Buffer.from('SECRET_BODY_DO_NOT_READ') }], 'letters');
      vault.confirm(p.batchId, p.digest);
      book.inherit({ id: p.items[0].id, batchId: p.batchId, kind: 'letter', confirm: true });
      bodyReads = 0;
      const shelf = book.letterShelf();
      assert.equal(shelf.count, 1);
      assert.equal(shelf.items?.length, 1);
      assert.equal(shelf.items[0].title, '致未来的信.md');
      assert.equal(bodyReads, 0, 'letterShelf() must not read letter bodies from vault');
    } finally {
      book.close();
      vault.close();
    }
  } finally {
    cleanDir(dir);
  }
});

test('P1-9 & P1-10: QQ pause archives incoming messages without replying, and 100k receipt ledger auto-prunes instead of bricking', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-onebot-fixes-'));
  let client;
  try {
    const dbPath = join(dir, 'qq.sqlite');
    const seed = new DatabaseSync(dbPath);
    seed.exec(`CREATE TABLE qq_receipts (
      account TEXT NOT NULL, kind TEXT NOT NULL, peer TEXT NOT NULL, id TEXT NOT NULL,
      status TEXT NOT NULL, receipt TEXT, updated INTEGER NOT NULL,
      PRIMARY KEY(account,kind,peer,id)
    );`);
    seed.exec('BEGIN');
    const ins = seed.prepare("INSERT INTO qq_receipts VALUES ('10001','private','20002',?,'observed',NULL,?)");
    for (let i = 0; i < 100_000; i++) ins.run('old-' + i, 1000 + i);
    seed.exec('COMMIT');
    seed.close();

    let liveSocket;
    class FakeWS extends EventEmitter {
      static OPEN = 1;
      readyState = 1;
      constructor() {
        super();
        liveSocket = this;
        queueMicrotask(() => this.emit('open'));
      }
      send(raw, cb) {
        const frame = JSON.parse(raw);
        if (frame.action === 'get_login_info') {
          queueMicrotask(() => this.emit('message', Buffer.from(JSON.stringify({ echo: frame.echo, status: 'ok', retcode: 0, data: { user_id: 10001 } })), false));
        } else if (frame.action === 'get_status') {
          queueMicrotask(() => this.emit('message', Buffer.from(JSON.stringify({ echo: frame.echo, status: 'ok', retcode: 0, data: { online: true, good: true } })), false));
        }
        cb?.();
      }
      terminate() { this.readyState = 3; }
    }

    let turnsCalled = 0;
    const events = [];
    client = mountQQ({
      WebSocket: FakeWS,
      config: {
        url: 'ws://127.0.0.1:3303/',
        accessToken: 'tok',
        account: '10001',
        allowPrivate: new Set(['20002']),
        groups: new Map([['30003', { mode: 'listen', names: [] }]]),
        reply: true,
        ownerOnly: false,
      },
      database: dbPath,
      keepHistory: true,
      runTurn: async () => { turnsCalled++; return { status: 'generated', text: 'hi' }; },
      roomEvent: (msg, status) => events.push({ id: msg.message, status }),
    });

    await new Promise(r => setTimeout(r, 40));
    assert.equal(client.status().state, 'ready');
    assert.equal(client.status().ledgerFull, false);

    client.freeze();
    liveSocket.emit('message', Buffer.from(JSON.stringify({
      post_type: 'message', message_type: 'private', self_id: 10001, user_id: 20002,
      message_id: 900001, raw_message: '暂停时发来的消息', message: [{ type: 'text', data: { text: '暂停时发来的消息' } }],
    })), false);
    await new Promise(r => setTimeout(r, 30));

    assert.equal(turnsCalled, 0, 'paused must not invoke model reply');
    const hist = client.history('private', '20002');
    assert.equal(hist.length, 1, 'paused message must still be archived when keepHistory=true');
    assert.equal(hist[0].text, '暂停时发来的消息');
    assert.ok(events.some(e => e.id === '900001' && e.status === 'observed'));
  } finally {
    client?.close();
    cleanDir(dir);
  }
});
