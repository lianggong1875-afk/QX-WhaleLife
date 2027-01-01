// Reproducible memory ledger performance benchmark across 100 / 1000 / 5000 / 10000 active facts.
// Measures cold open, cold first paged read, hot cache read, post-create / post-edit / post-withdraw first read,
// mixed read/write stream, current/history search, hippocampus recall, and RSS delta (P50 / P95 / max).
import {mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {performance} from 'node:perf_hooks';
import {openArbiter} from '../continuity/arbiter.mjs';
import {openContinuitySettings, QX_OWNER} from '../continuity/settings.mjs';
import {openHippocampus} from '../continuity/hippocampus.mjs';

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a-b);
  const pick = p => sorted.length ? +sorted[Math.min(sorted.length-1, Math.floor((sorted.length-1)*p))].toFixed(3) : 0;
  return {n: sorted.length, p50: pick(0.5), p95: pick(0.95), max: pick(1)};
}

function measure(fn, runs = 15) {
  const samples = [];
  for (let i = 0; i<runs; i++) {
    const t0 = performance.now();
    fn(i);
    samples.push(performance.now()-t0);
  }
  return stats(samples);
}

function makeBatch(count, baseTime) {
  const kinds = ['preference', 'history', 'state', 'plan', 'relationship'];
  const lines = [];
  for (let i = 0; i<count; i++) {
    const kind = kinds[i%kinds.length];
    const tag = i%25 === 0 ? '蓝莓藤图案' : i%19 === 0 ? '草莓吐司' : '普通日程'+i;
    lines.push(JSON.stringify({
      id: `bench_${count}_${i}`,
      kind,
      status: 'current',
      scope: 'private',
      text: `第${i}条合成记忆：关于${tag}的记录内容`,
      source: '合成基准',
      observedAt: baseTime-count*100+i*100,
    }));
  }
  return [{name: `bench-${count}.jsonl`, text: lines.join('\n')+'\n'}];
}

export function runScaleBenchmark(count, {runs = 15} = {}) {
  const dir = mkdtempSync(join(tmpdir(), `qx-mem-bench-${count}-`));
  try {
    let clock = 1_750_000_000_000;
    const files = makeBatch(count, clock);
    const seed = openArbiter(dir, QX_OWNER, {now: () => clock});
    const preview = seed.preview(files);
    seed.import(files, preview.digest);
    // Add one superseded historical record so history search exercises real superseded rows.
    const oldFiles = [{name: 'hist-old.jsonl', text: JSON.stringify({id: 'hist_old_1', kind: 'preference', status: 'current', scope: 'private', text: '以前喜欢旧款松木香薰', source: '合成基准', observedAt: clock-500_000})+'\n'}];
    const oldP = seed.preview(oldFiles);
    seed.import(oldFiles, oldP.digest);
    const newFiles = [{name: 'hist-new.jsonl', text: JSON.stringify({id: 'hist_new_1', kind: 'preference', status: 'current', scope: 'private', text: '现在换成柑橘香薰', supersedes: ['hist_old_1'], source: '合成基准', observedAt: clock-100_000})+'\n'}];
    const newP = seed.preview(newFiles);
    seed.import(newFiles, newP.digest);
    seed.close();

    const rssBefore = process.memoryUsage().rss;

    // 1. Cold open + cold first paged read (12 items) across fresh handles
    const coldOpenSamples = [], coldFirstPageSamples = [];
    for (let i = 0; i<runs; i++) {
      const o0 = performance.now();
      const handle = openArbiter(dir, QX_OWNER, {now: () => clock});
      coldOpenSamples.push(performance.now()-o0);
      const r0 = performance.now();
      const page = handle.records({offset: 0, limit: 12});
      coldFirstPageSamples.push(performance.now()-r0);
      if (page.length !== Math.min(12, count+1))throw Error('unexpected cold page length');
      handle.close();
    }

    const m = openArbiter(dir, QX_OWNER, {now: () => clock});
    const cont = openContinuitySettings(dir);
    try {
    const hip = openHippocampus(cont.db, QX_OWNER, {memory: m, now: () => clock});

    // Warm full cache once so hot reads measure cached path
    m.records();
    const hotPage12 = measure(() => m.records({offset: 0, limit: 12}), runs);
    const hotFullRead = measure(() => m.records(), Math.min(runs, 7));

    // 2. Post-create first paged read & post-withdraw first paged read
    const postCreatePage12Samples = [], postWithdrawPage12Samples = [];
    for (let i = 0; i<runs; i++) {
      clock += 1000;
      const addFiles = [{name: `add-${i}.jsonl`, text: JSON.stringify({id: `add_${i}`, kind: 'preference', status: 'current', scope: 'private', text: `新增偏好第${i}条草莓奶昔`, source: '合成基准', observedAt: clock})+'\n'}];
      const p = m.preview(addFiles);
      const imp = m.import(addFiles, p.digest);
      const t0 = performance.now();
      const page = m.records({offset: 0, limit: 12});
      postCreatePage12Samples.push(performance.now()-t0);
      if (!page.length)throw Error('empty page after create');
      m.withdraw(imp.batchId);
      const t1 = performance.now();
      m.records({offset: 0, limit: 12});
      postWithdrawPage12Samples.push(performance.now()-t1);
    }

    // 3. Post-edit (owner correction) first paged read
    const postEditPage12Samples = [];
    const editTarget = m.records({offset: 0, limit: 1})[0];
    let curId = editTarget.id, curVersion = editTarget.version;
    for (let i = 0; i<Math.min(runs, 10); i++) {
      clock += 1000;
      const corrected = m.correct(curId, {text: `修订后的偏好第${i}版`, reason: '基准修订', expectedVersion: curVersion});
      const t0 = performance.now();
      const pageAfterEdit = m.records({offset: 0, limit: 12});
      postEditPage12Samples.push(performance.now()-t0);
      curId = corrected.id;
      curVersion = corrected.version;
    }

    // 4. Continuous mixed read/write (alternating import + paged read + status)
    const mixedSamples = [];
    for (let i = 0; i<runs; i++) {
      clock += 1000;
      const t0 = performance.now();
      if (i%3 === 0) {
        const f = [{name: `mix-${i}.jsonl`, text: JSON.stringify({id: `mix_${i}`, kind: 'state', status: 'current', scope: 'private', text: `混合状态${i}`, source: '合成基准', observedAt: clock})+'\n'}];
        m.import(f, m.preview(f).digest);
      }
      m.records({offset: 0, limit: 12});
      m.status();
      mixedSamples.push(performance.now()-t0);
    }

    // 5. Current search, history search, hippocampus recall
    const searchCurrent = measure(() => m.search('蓝莓藤图案', 5), runs);
    const searchHistory = measure(() => hip.recall('松木香薰', {limit: 5, period: 'history'}), runs);
    const hipRecall = measure(() => hip.recall('草莓吐司', {limit: 5}), runs);

    const rssAfter = process.memoryUsage().rss;
    return {
      count,
      coldOpenMs: stats(coldOpenSamples),
      coldFirstPage12Ms: stats(coldFirstPageSamples),
      hotCachePage12Ms: hotPage12,
      hotCacheFullMs: hotFullRead,
      postCreatePage12Ms: stats(postCreatePage12Samples),
      postEditPage12Ms: stats(postEditPage12Samples),
      postWithdrawPage12Ms: stats(postWithdrawPage12Samples),
      mixedReadWriteMs: stats(mixedSamples),
      searchCurrentMs: searchCurrent,
      searchHistoryMs: searchHistory,
      hippocampusRecallMs: hipRecall,
      rssDeltaMB: +((rssAfter-rssBefore)/(1024*1024)).toFixed(2),
    };
    } finally {
      cont.close();
      m.close();
    }
  } finally {
    rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 50});
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/').split('/').at(-1))) {
  const scales = (process.argv[2] ? process.argv[2].split(',').map(Number) : [100, 1000, 5000, 10000]).filter(n => Number.isFinite(n) && n>0);
  const runs = Number(process.argv[3]) || 15;
  const results = scales.map(n => runScaleBenchmark(n, {runs}));
  console.log(JSON.stringify({measuredAt: new Date().toISOString(), node: process.version, runs, results}, null, 2));
}
