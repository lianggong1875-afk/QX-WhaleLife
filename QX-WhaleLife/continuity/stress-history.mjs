// Synthetic load only: seed a disposable SQLite and call the actual private
// history admission guard. No files from an existing installation or provider.
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {performance} from 'node:perf_hooks';
// Optionally run the exact same fixture against a separate source checkout.
const [source = resolve(import.meta.dirname, '..'), maxArg, retiredArg] = process.argv.slice(2);
const {openArbiter, ownerTurnId} = await import(pathToFileURL(resolve(source, 'continuity/arbiter.mjs')));
const {digest} = await import(pathToFileURL(resolve(source, 'migration/format.mjs')));
const scope = 'bench-owner', t = Date.parse('2026-12-16T00:00:00+08:00');
const history = Number(maxArg ?? 100_000), retired = Number(retiredArg ?? 2000);
assert.ok([5_000, 10_000, 50_000, 100_000].includes(history) && Number.isSafeInteger(retired) && retired >= 0 && retired <= 50_000,
  'usage: node continuity/stress-history.mjs [source] [5000|10000|50000|100000] [retired 0–50000]');
const root = mkdtempSync(join(tmpdir(), 'qx-stress-history-'));
const ledger = openArbiter(root, scope, {now: () => t});
const place = 'web_'+'a'.repeat(32), expected = new Set();
const phrase = (i) => `本机私人季节记录：蓝图纸风筝${String(i).padStart(6, '0')}需要上蜡后存好。`;
const rows = Array.from({length: history}, (_, i) => {
  const id = 'sample-'+i, messageId = 'web_test'+i;
  const hidden = retired>0 && i%149 === 0;
  if (hidden)expected.add(id);
  return {id, session: place, ref: {messageId}, text: hidden ? `还记得吗？${phrase(i%retired)}这是过去的说法。` : `今天做了第 ${i} 号素描，大雁从溪流顶飞过。`};
});
try {
  const db = new DatabaseSync(join(root, 'qx-memory.sqlite'));
  try {
    db.exec('BEGIN');
    const batch = db.prepare("INSERT INTO qx_batches VALUES(?,?,?,'automatic',?,NULL,?,?)");
    const memory = db.prepare("INSERT INTO qx_memories VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    const receipt = db.prepare("INSERT INTO qx_source_links VALUES(?,?,?,?,?,?)");
    const active = 5000;
    batch.run(scope, 'generated-large', 'fixture-digest', t-1000, retired+active, retired+active);
    const count = retired+active;
    for (let i = 0; i<count; i++) {
      const id = 'mem-'+i.toString(16).padStart(40, '0');
      const ext = i<retired ? `retired-detail-${i}` : ownerTurnId(place, `web_test${(i-retired)*17}1`);
      const status = i<retired ? 'superseded' : 'current';
      memory.run(scope, id, 'generated-large', ext, 'history', i<retired ? phrase(i) : `最近对第 ${i} 篇小说感兴趣。`, '合成', 'fixture', 'bench', i+1, 'checked', t-1000, null, null, null, status, 'current', '[]', t-1000);
      if (i >= retired && i%3 === 0)receipt.run(scope, 'receipt-'+digest([scope, 'owner-chat', ext]), 'owner-chat', ext, id, t-1000);
    }
    db.exec('COMMIT');
  } finally {db.close();}
  const out = [];
  for (const n of [5_000, 10_000, 50_000, 100_000].filter(x => x <= history)) {
    const input = rows.slice(0, n), actualExpected = input.filter(r => expected.has(r.id)).map(r => r.id);
    const ms = [];
    for (let i = 0; i<3; i++) {
      const start = performance.now(), result = ledger.invalidated({matching: input});
      ms.push(performance.now()-start);
      assert.deepEqual(new Set(result.map(r => r.id)), new Set(actualExpected));
    }
    ms.sort((a, b) => a-b);
    out.push({rows: n, retired, hits: actualExpected.length, timesMs: ms.map(x => Math.round(x)), rssMiB: Math.round(process.memoryUsage().rss/1024**2), maxRssMiB: Math.round(process.resourceUsage().maxRSS/1024)});
    console.log(JSON.stringify(out.at(-1)));
  }
} finally {ledger.close(); rmSync(root, {recursive: true, force: true});}
