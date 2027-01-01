/** 记忆生命周期选择算法（v0.5 vs v0.6）的受控离线消融基准测试脚本；不涉及真实向量模型或生产存储，依赖 fixtures.mjs 与 lifecycle.mjs。 */
import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";
import {pathToFileURL} from "node:url";
import {selectMemory, scopeAllows, checkedScope, fingerprint, estimatedReferenceTokens} from "../core/select.mjs";
import {selectLifecycle, lexicalScore} from "./lifecycle.mjs";
import {NOW, scope, records, queries} from "./fixtures.mjs";

const trusted = checkedScope(scope), budget = 480;
/** Controlled formula ablation, not DSH vector/re-ranker implementation; lexical scores are fixture proxies. */
function formula(query, withDecay) {
  const ranked = records.filter(row => scopeAllows(row, trusted, []) && row.state === "approved")
    .map(row => {
      const rel = lexicalScore(query.text, row), age = Math.max(0, (NOW-row.occurredAt)/86400000);
      const raw = row.tier === "cognition" ? .90+.10*Math.exp(-age/90) : .78+.22*Math.exp(-age/90);
      return {row, score: rel*(withDecay ? .85+.15*raw : 1)};
    }).filter(x => x.score>0).sort((a, b) => b.score-a.score || (a.row.id<b.row.id ? -1 : 1));
  const items = [];
  for (const {row} of ranked.slice(0, 8)) {
    const candidate = [...items, row];
    if (estimatedReferenceTokens(JSON.stringify(candidate.map(o => o.text)), "qx-life") <= budget)items.push(row);
  }
  return {items, reference: items.length ? JSON.stringify(items.map(o => o.text)) : null};
}
const algorithms = {
  "no-time-ablation": q => formula(q, false),
  "reported-dsh-formula-proxy": q => formula(q, true),
  "qx-0.5": q => selectMemory({records, scope, text: q.text, pluginId: "qx-life", now: NOW, headroomTokens: budget}),
  "qx-0.6-lifecycle": q => selectLifecycle({records, scope, text: q.text, mode: q.mode, pluginId: "qx-life", now: NOW, headroomTokens: budget}),
};
export function benchmark() {
  const results = {};
  for (const [name, algorithm] of Object.entries(algorithms)) {
    const stats = {relevantHits: 0, relevantTargets: 0, unrelatedInjected: 0, injected: 0, staleHits: 0, staleTraps: 0,
      importantRetained: 0, importantTargets: 0, historicalAnswered: 0, historicalQueries: 0, duplicateHits: 0, scopeLeaks: 0,
      estimatedContextTokens: 0, milliseconds: 0};
    for (const q of queries) {
      const start = performance.now(), result = algorithm(q);
      stats.milliseconds += performance.now()-start;
      const ids = result.items.map(v => v.id), selected = ids.map(id => records.find(x => x.id === id));
      const hits = q.expected.filter(id => ids.includes(id));
      stats.relevantHits += q.sameFact ? Math.min(1, hits.length) : hits.length;
      stats.relevantTargets += q.sameFact ? 1 : q.expected.length;
      stats.injected += ids.length;
      stats.unrelatedInjected += ids.filter(id => !q.expected.includes(id)).length;
      stats.staleHits += (q.stale ?? []).filter(id => ids.includes(id)).length;
      stats.staleTraps += q.stale?.length ?? 0;
      if (q.long) {stats.importantRetained += hits.length; stats.importantTargets += q.expected.length;}
      if (q.historical) {stats.historicalAnswered += hits.length>0 ? 1 : 0; stats.historicalQueries++;}
      stats.duplicateHits += selected.length-new Set(selected.map(row => fingerprint(row.text))).size;
      stats.scopeLeaks += selected.filter(row => !scopeAllows(row, trusted, [])).length;
      stats.estimatedContextTokens += estimatedReferenceTokens(result.reference, "qx-life");
    }
    for (const [a, b, c] of [
      ["relatedRecall", "relevantHits", "relevantTargets"], ["unrelatedRate", "unrelatedInjected", "injected"],
      ["staleMisuseRate", "staleHits", "staleTraps"], ["importantRetention", "importantRetained", "importantTargets"],
      ["historicalRecall", "historicalAnswered", "historicalQueries"], ["duplicateRate", "duplicateHits", "injected"],
    ])stats[a] = stats[c] ? Number((stats[b]/stats[c]).toFixed(4)) : 0;
    stats.milliseconds = Number(stats.milliseconds.toFixed(3));
    results[name] = stats;
  }
  return {schema: 1, fixturesSha256: createHash("sha256").update(JSON.stringify({NOW, scope, records, queries})).digest("hex"),
    rows: records.length, queries: queries.length, estimatedBudgetPerQuery: budget,
    caveats: ["DSH is a formula proxy using synthetic lexical scores; no upstream vector/rerank/reinforcement claim.",
      "Metrics assess retrieval over a narrow synthetic fixture set, not response quality, real-user history or production performance."], results};
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  console.log(JSON.stringify(benchmark(), null, 2));
