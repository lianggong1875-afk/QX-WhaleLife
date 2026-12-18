import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { EventEmitter } from 'node:events';

import { deployManagedLife } from '../native-runtime/plugin-deploy.mjs';
import { managedProgramFiles } from '../native-runtime/program-integrity.mjs';
import { readAppointment } from '../native-life/chat-appointments.mjs';
import { classify } from '../continuity/hippocampus-model.mjs';
import { openArbiter, bindOwnerLedger, admitOwnerTurn } from '../continuity/arbiter.mjs';
import { openHippocampus } from '../continuity/hippocampus.mjs';
import { createLifeEngine } from '../native-life/world-v06.mjs';
import { mountQQ } from '../native-life/onebot.mjs';

const projectRoot = join(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const repoRoot = dirname(projectRoot);
const cleanDir = dir => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {} };

test('P0-1: deployManagedLife upgrades cleanly from published main commits and still rejects unknown edits', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-upgrade-main-'));
  try {
    const hostDir = join(dir, 'host');
    const pluginDir = join(hostDir, 'plugins', 'qx-life');
    const sha = 'dca3c91864eee1e3a7fb4334ce16e284865d8f85';
    for (const rel of managedProgramFiles) {
      const gitPath = `QX-WhaleLife/${rel.includes('/') ? rel : 'native-life/' + rel}`;
      const buf = execFileSync('git', ['-C', repoRoot, 'show', `${sha}:${gitPath}`], { maxBuffer: 16 * 1024 * 1024 });
      const out = join(pluginDir, rel);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, buf);
    }
    const prev = await deployManagedLife(hostDir, projectRoot, 'test-upg-1', { preview: true });
    assert.equal(prev.ok, true);
    assert.equal(prev.status, 'recognized-baseline');

    const txn = await deployManagedLife(hostDir, projectRoot, 'test-upg-2');
    assert.ok(txn);
    await txn.commit();

    writeFileSync(join(pluginDir, 'onebot.mjs'), '// local unknown edit\n', 'utf8');
    await assert.rejects(
      () => deployManagedLife(hostDir, projectRoot, 'test-upg-3', { preview: true }),
      /不是可识别的已发布版本/
    );
  } finally {
    cleanDir(dir);
  }
});

test('P1-7: declarative/quoted prose mentioning 提醒我 does not schedule, while short imperative reminder still works', () => {
  const ref = Date.parse('2026-12-18T10:00:00+08:00');
  const row = (text, id = 'web_m1') => ({
    type: 'message', role: 'user', channel: 'web', account: 'local',
    persona_id: 'qx', origin: { channel: 'web', plugin: 'core', platform: '控制台' },
    session: 'web_11111111111111111111111111111111',
    external_message_id: id, text, ts: '2026-12-18T02:00:00.000Z',
  });
  assert.equal(readAppointment(row('明天下午三点提醒我喝水只是小说里的台词')), null);
  assert.equal(readAppointment(row('明天下午三点提醒我喝水这只是念一下台词不用真的设提醒')), null);
  assert.equal(readAppointment(row('明天下午三点提醒我“喝水”')), null);
  const ok = readAppointment(row('明天下午三点提醒我喝水', 'web_msg_ok'));
  assert.equal(ok?.action, 'schedule');
  assert.equal(ok?.title, '喝水');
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
    const dueAt = Date.now() + 24 * 3600 * 1000;
    world.schedule({ id: 'appt-1', title: '喝水', dueAt });
    assert.equal(world.snapshot().activities.find(a => a.title === '喝水')?.state, 'scheduled');

    const now = Date.now();
    const mkTurn = (id, extId, text, at) => ({ id, type: 'message', role: 'user', channel: 'web', account: 'local', persona_id: 'qx', origin: { channel: 'web', plugin: 'core', platform: '控制台' }, session: 'web_11111111111111111111111111111111', external_message_id: extId, text, ts: new Date(at).toISOString() });
    ledger.stage(admitOwnerTurn(mkTurn('n-c1', 'web_msg_c1', '明天下午三点提醒我喝水', now), 'owner', now));
    const src1 = ledger.openSource('web', 'web_11111111111111111111111111111111', 'n-c1', '明天下午三点提醒我喝水');
    ledger.applySemantics(src1, [], {
      operations: [{ action: 'create', kind: 'commitment', text: '明天下午三点提醒我喝水', subject: 'owner', world: 'real', certainty: 'stated', quote: '明天下午三点提醒我喝水' }],
    });
    const commitRow = arbiter.records().find(r => r.kind === 'commitment' && r.status === 'current');
    assert.ok(commitRow);

    const synced = [];
    const hip = openHippocampus(ledger.db, 'owner', {
      memory: arbiter,
      onSemanticsApplied({ source, targets, args }) {
        synced.push({ source, targets, args });
        for (const op of args.operations) {
          if (op.action !== 'cancel') continue;
          const item = Number.isInteger(op.target) ? targets[op.target] : targets.find(t => t?.slot === op.target);
          if (item?.kind === 'commitment' && item.text.includes('喝水')) {
            world.changeByTitle({ action: 'cancel', title: '喝水', receiptId: 'sem-test-1' }, false);
          }
        }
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
    assert.equal(world.snapshot().activities.find(a => a.title === '喝水')?.state, 'cancelled');
  } finally {
    world.close();
    arbiter.close();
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
