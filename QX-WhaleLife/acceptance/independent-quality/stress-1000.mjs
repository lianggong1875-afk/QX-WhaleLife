// Independent 1000-turn synthetic QQ stress probe (local loopback only).
// This measures delivery, receipt durability, restart resume, request growth and latency.
// It does not claim real-provider, real-QQ or real-model semantic coverage.
// Usage: node stress-1000.mjs <absoluteProductRoot> <absoluteHostRoot> <absoluteOutputJson>
import { writeFile, mkdir, stat } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { openFixture } from './harness.mjs';

const [product, upstream, output] = process.argv.slice(2);
if (!isAbsolute(product ?? '') || !isAbsolute(upstream ?? '') || !isAbsolute(output ?? '')) {
  throw Error('usage: stress-1000.mjs <absoluteProductRoot> <absoluteHostRoot> <absoluteOutputJson>');
}
const receipt = {
  generatedAt: new Date().toISOString(), product, upstream, targetTurns: 1000,
  syntheticOnly: true, realQQ: false, paidModelCalls: 0, realModelSemanticEvaluation: false,
  checkpoints: [], restarts: [], notes: [
    'Latency is loopback QQ round-trip including test socket and polling; not provider TPS.',
    'Token estimates are character-count approximations, not a provider tokenizer.',
    'No compression or model switch is forced by this stress probe; seven-day acceptance covers those.',
    'SQLite time is one receipt-count query at each checkpoint, not the product transaction budget.',
  ],
};

const fx = await openFixture({ upstream, product, options: { tag: 'stress1000' } });
const replies = [];
fx.providerOptions.handler = async body => {
  const latest = [...(body.messages ?? [])].reverse().find(m => m.role === 'user');
  const m = /^压力轮次(\d+)/u.exec(latest?.content ?? '');
  const reply = m ? `合成压力回复${m[1]}` : '合成辅助回复';
  replies.push({ reply });
  return { content: reply };
};
const timings = [];
async function checkpoint(n, last, started) {
  const dbFile = fx.data + '/qx-qq-receipts.sqlite';
  let sqliteMs = null, receipts = null, dbBytes = null;
  try {
    dbBytes = (await stat(dbFile)).size;
    const db = new DatabaseSync(dbFile, { readOnly: true });
    const t = performance.now();
    receipts = db.prepare('SELECT count(*) AS count FROM qq_receipts').get().count;
    sqliteMs = +(performance.now() - t).toFixed(3);
    db.close();
  } catch (error) {
    receipt.sqliteError = String(error);
  }
  let rssBytes = null;
  try {
    const raw = execFileSync('powershell.exe', ['-NoProfile', '-Command',
      `(Get-Process -Id ${fx.child.pid}).WorkingSet64`], { encoding: 'utf8', timeout: 8000 }).trim();
    if (/^\d+$/.test(raw)) rssBytes = Number(raw);
  } catch {}
  const body = last;
  const messages = body?.messages ?? [];
  const approxChars = JSON.stringify(messages).length + JSON.stringify(body?.tools ?? []).length;
  receipt.checkpoints.push({
    n, elapsedMs: Math.round(performance.now() - started),
    providerRequests: fx.posted.length, deliveredReplies: replies.length,
    singletonAverageMs: +(timings.slice(-50).reduce((a, b) => a + b, 0) / Math.min(50, timings.length)).toFixed(2),
    lastRequest: body ? {
      bytes: Buffer.byteLength(JSON.stringify(body)), messageCount: messages.length,
      approxTokensCharsOver3: Math.round(approxChars / 3), tools: body.tools?.length ?? 0,
      toolMessages: messages.filter(m => m.role === 'tool').length,
      historyUserMessages: messages.filter(m => m.role === 'user').length,
      model: body.model,
    } : null,
    emptyReplies: replies.filter(x => !x.reply).length,
    receiptRows: receipts, sqliteQueryMs: sqliteMs, sqliteBytes: dbBytes, hostRssBytes: rssBytes,
    failures: fx.failures.length,
  });
  await writeFile(output, JSON.stringify(receipt, null, 2) + '\n');
}

try {
  const { life } = await fx.pr({ action: 'read' });
  await fx.pr({ action: 'lifeSettings', settings: { revision: life.revision, enabled: false, autoMemory: false,
    recallPaused: false, modelId: 'fixture', dailyAt: '23:59' } });
  await fx.openQQ({ recall: false, keepHistory: true, calls: 2000 });
  const started = performance.now();
  let last = null;
  for (let n = 1; n <= 1000; n++) {
    const before = fx.posted.length;
    const t = performance.now();
    const text = `压力轮次${String(n).padStart(4, '0')}：合成记录第${n}条，用一句话确认。`;
    const sent = await fx.sendQQ(text);
    timings.push(performance.now() - t);
    if (sent.row?.status !== 'sent') throw Error(`turn ${n} receipt status ${sent.row?.status}`);
    const turnReq = fx.posted.slice(before);
    if (!turnReq.length) throw Error(`turn ${n} no provider request`);
    last = turnReq.at(-1);
    if (n % 50 === 0) await checkpoint(n, last, started);
    if ([250, 500, 750].includes(n)) {
      const rt = performance.now();
      await fx.restart();
      let info = null;
      await fx.waitFor(async () => {
        if (!fx.peer || fx.peer.readyState !== 1) return false;
        const x = await fx.qq({ action: 'locate' });
        info = x;
        return Boolean(x.connection && x.state === 'ready');
      }, `QQ restored after restart ${n}`, 15000);
      fx.connection = info.connection;
      receipt.restarts.push({ afterTurn: n, ms: Math.round(performance.now() - rt),
        state: info.state, restored: true });
      const expected = `合成压力回复${String(n).padStart(4, '0')}`;
      const found = fx.talk.some(f => JSON.stringify(f.params?.message ?? []).includes(expected));
      if (!found) throw Error(`reply before restart ${n} missing from outgoing frames`);
    }
  }
  const finalRoom = await fx.readRoom();
  receipt.final = {
    completedTurns: 1000, providerRequests: fx.posted.length, deliveredReplies: replies.length,
    roomRows: finalRoom.rows?.length ?? null, lastStatus: finalRoom.rows?.at(-1)?.status ?? null,
    failures: fx.failures, elapsedMs: Math.round(performance.now() - started),
    p50Ms: +timings.slice().sort((a, b) => a - b)[Math.floor(timings.length * 0.5)].toFixed(2),
    p95Ms: +timings.slice().sort((a, b) => a - b)[Math.floor(timings.length * 0.95)].toFixed(2),
  };
  receipt.completed = true;
} catch (error) {
  receipt.completed = false;
  receipt.error = error?.stack ?? String(error);
} finally {
  receipt.wire = { providerRequests: fx.posted.length, oneBotFrames: fx.talk.length,
    failures: fx.failures, stage: fx.stage };
  await fx.close();
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(receipt, null, 2) + '\n');
}
console.log(JSON.stringify({ completed: receipt.completed, error: receipt.error?.split('\n')[0] ?? null,
  checkpoints: receipt.checkpoints.length, restarts: receipt.restarts, final: receipt.final ?? null,
  wire: receipt.wire }, null, 2));
if (!receipt.completed) process.exitCode = 1;
