/** 人生时间线合成规模性能基准脚本：实测 100 / 1,000 / 10,000 / 100,000 条记录的投影构建、首屏查询、日期定位、搜索、内存与重启一致性。 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { openArbiter, bindOwnerLedger } from '../continuity/arbiter.mjs';
import { QX_OWNER } from '../continuity/settings.mjs';
import { openTimelineService } from '../timeline/service.mjs';

const SCALES = [100, 1_000, 10_000, 100_000];
const BASE_MS = Date.parse('2024-01-01T08:00:00+08:00');
const KINDS = ['event', 'history', 'preference', 'relationship', 'commitment'];

function seedMemories(memory, count) {
  const { db, owner, tx } = bindOwnerLedger(memory, QX_OWNER);
  const batchId = `bench-batch-${count}`;
  const insertBatch = db.prepare('INSERT INTO qx_batches VALUES(?,?,?,?,?,NULL,?,?)');
  const insertMem = db.prepare('INSERT INTO qx_memories VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const insertChg = db.prepare("INSERT INTO qx_memory_changes(owner,id,action,at,successor) VALUES(?,?,'created',?,NULL)");

  tx(() => {
    insertBatch.run(owner, batchId, `digest-${count}`, 'import', BASE_MS, count, count);
    for (let i = 0; i < count; i++) {
      const id = `mem-${String(i).padStart(40, '0')}`;
      const dayOffset = i % 1095;
      const ms = BASE_MS + dayOffset * 86_400_000 + (i % 86_400) * 1000;
      const kind = KINDS[i % KINDS.length];
      const tag = i % 97 === 0 ? '番茄生长观察' : '日常片段记录';
      const text = `第 ${i + 1} 段人生记录：${tag}，天气晴朗。`;
      insertMem.run(
        owner, id, batchId, `ext-${i}`, kind, text, '合成压测', `src-${i}`,
        'bench.jsonl', i + 1, 'recorded', ms, null, new Date(ms).toISOString(),
        null, 'current', 'current', '[]', ms,
      );
      insertChg.run(owner, id, ms);
    }
  });
}

function measure(fn) {
  const t0 = performance.now();
  const result = fn();
  return { ms: Number((performance.now() - t0).toFixed(2)), result };
}

async function runBenchmark() {
  const results = [];
  for (const scale of SCALES) {
    const dir = mkdtempSync(join(tmpdir(), `qx-tl-bench-${scale}-`));
    let memory = openArbiter(dir, QX_OWNER);
    try {
      seedMemories(memory, scale);
      const rssBefore = process.memoryUsage().rss;

      const timeline = openTimelineService({ memory, owner: QX_OWNER, dataRoot: dir });
      const coldFirst = measure(() => timeline.list({ mode: 'life', limit: 40 }));
      const warmFirst = measure(() => timeline.list({ mode: 'life', limit: 40 }));
      const cal = measure(() => timeline.calendar({ mode: 'life' }));
      const dateJump = measure(() => timeline.list({ mode: 'life', date: '2025-06-15', limit: 40 }));
      const search = measure(() => timeline.search({ mode: 'life', query: '番茄生长观察', limit: 40 }));

      const rssAfter = process.memoryUsage().rss;
      const sampleIds = warmFirst.result.items.slice(0, 5).map((e) => e.id);
      const totalBeforeRestart = warmFirst.result.total;

      // Verify restart determinism
      memory.close();
      memory = openArbiter(dir, QX_OWNER);
      const reopened = openTimelineService({ memory, owner: QX_OWNER, dataRoot: dir });
      const afterRestart = reopened.list({ mode: 'life', limit: 40 });
      const restartConsistent = afterRestart.total === totalBeforeRestart
        && JSON.stringify(afterRestart.items.slice(0, 5).map((e) => e.id)) === JSON.stringify(sampleIds);

      results.push({
        scale,
        totalEvents: totalBeforeRestart,
        coldBuildAndFirstPageMs: coldFirst.ms,
        warmFirstPageMs: warmFirst.ms,
        calendarMs: cal.ms,
        dateJumpMs: dateJump.ms,
        searchMs: search.ms,
        searchHits: search.result.total,
        rssDeltaMb: Number(((rssAfter - rssBefore) / (1024 * 1024)).toFixed(2)),
        restartConsistent,
      });
    } finally {
      memory.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    }
  }
  console.log(JSON.stringify(results, null, 2));
}

runBenchmark();
