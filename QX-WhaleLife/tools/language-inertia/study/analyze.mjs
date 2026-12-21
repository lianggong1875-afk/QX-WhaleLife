// Offline, read-only analysis of live evidence. Normal style summaries exclude failed partial text.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { analyze, countChars, contrastPhrases, layoutCounts, reportLike, rhetoricalQuestion } from '../metrics.mjs';
import { layerSummary } from '../v11-structure.mjs';
import { SCRIPTS } from './stimulus.mjs';

export const DELIVERY = Object.freeze(['complete_visible', 'quiet_no_visible', 'empty_no_visible', 'failed_with_partial', 'failed_no_visible', 'interrupted_unknown']);

export function classifyTurn(row) {
  const text = String(row.reply ?? '').trim();
  if (row.failure) return text ? 'failed_with_partial' : 'failed_no_visible';
  if (text) return 'complete_visible';
  return row.quiet ? 'quiet_no_visible' : 'empty_no_visible';
}

export function readRows(root, sessionId) {
  const path = join(root, 'sessions', sessionId, 'turns.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split(/\r?\n/u).filter(Boolean).map((line, index) => {
    try { return JSON.parse(line); } catch { throw new Error(`${sessionId}: invalid JSON line ${index + 1}`); }
  });
}

function addUsage(total, usage = {}) {
  const prompt = Number(usage.prompt_tokens) || 0;
  const completion = Number(usage.completion_tokens) || 0;
  const detailReasoning = usage.completion_tokens_details?.reasoning_tokens;
  const legacyReasoning = usage.completion_thinking_tokens;
  const reasoning = typeof detailReasoning === 'number' ? detailReasoning : (typeof legacyReasoning === 'number' ? legacyReasoning : 0);
  const cacheHit = typeof usage.prompt_cache_hit_tokens === 'number' ? usage.prompt_cache_hit_tokens
    : (typeof usage.prompt_tokens_details?.cached_tokens === 'number' ? usage.prompt_tokens_details.cached_tokens
      : (typeof usage.cache_read_input_tokens === 'number' ? usage.cache_read_input_tokens : 0));
  const cacheMiss = typeof usage.prompt_cache_miss_tokens === 'number' ? usage.prompt_cache_miss_tokens : Math.max(0, prompt - cacheHit);
  total.promptTokens += prompt;
  total.completionTokens += completion;
  total.totalTokens += Number(usage.total_tokens) || prompt + completion;
  total.reasoningTokens += reasoning;
  total.cacheHitTokens += cacheHit;
  total.cacheMissTokens += cacheMiss;
  total.credit += Number(usage.credit) || 0;
}

export function summarizeUsage(rows) {
  const total = { requests: 0, http200: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, reasoningTokens: 0, cacheHitTokens: 0, cacheMissTokens: 0, credit: 0 };
  const finishes = {};
  for (const row of rows) for (const request of row.requests ?? []) {
    total.requests += 1;
    if (request.status === 200) total.http200 += 1;
    addUsage(total, request.usage ?? {});
    const finish = String(request.finish ?? 'none');
    finishes[finish] = (finishes[finish] ?? 0) + 1;
  }
  total.finishes = finishes;
  return total;
}

export function summarizeWindow(rows) {
  const deliveries = Object.fromEntries(DELIVERY.map((key) => [key, 0]));
  for (const row of rows) deliveries[classifyTurn(row)] += 1;
  const normal = rows.filter((row) => classifyTurn(row) === 'complete_visible');
  const shaped = normal.map((row) => {
    const text = row.reply;
    return { turn: row.turn, chars: countChars(text), contrast: contrastPhrases(text).length, reportLike: reportLike(text, 'chat'), rhetoricalEnd: rhetoricalQuestion(text), layout: layoutCounts(text) };
  });
  const sum = (key) => shaped.reduce((total, row) => total + Number(row[key]), 0);
  const metrics = analyze(normal.map((row) => ({ turn: row.turn, text: row.reply, scene: 'chat', user: row.user })));
  const paragraphs = layerSummary(normal).paragraphBlocks;
  return {
    attempted: rows.length,
    planned: rows.length,
    deliveries,
    normalVisibleTurns: normal.length,
    visibleRate: rows.length ? normal.length / rows.length : null,
    failures: deliveries.failed_with_partial + deliveries.failed_no_visible,
    failureRate: rows.length ? (deliveries.failed_with_partial + deliveries.failed_no_visible) / rows.length : null,
    meanNormalChars: shaped.length ? sum('chars') / shaped.length : null,
    minNormalChars: shaped.length ? Math.min(...shaped.map((row) => row.chars)) : null,
    maxNormalChars: shaped.length ? Math.max(...shaped.map((row) => row.chars)) : null,
    shapeOnly: {
      turns: shaped.length,
      contrastHits: sum('contrast'), rhetoricalEndTurns: sum('rhetoricalEnd'), reportLikeTurns: sum('reportLike'),
      headingsTurns: shaped.filter((row) => row.layout.headings > 0).length,
      bulletLineTurns: shaped.filter((row) => row.layout.bulletLines > 0).length,
      dashPresentTurns: shaped.filter((row) => row.layout.dashes > 0).length,
      colonHits: shaped.reduce((total, row) => total + row.layout.colons, 0),
      newlines: shaped.reduce((total, row) => total + row.layout.newlines, 0),
      paragraphBlocksExactlyThree: paragraphs.exactlyThree,
      longestConsecutiveThreeBlocks: paragraphs.longestConsecutiveThree,
      paragraphBlockDistribution: paragraphs.distribution,
    },
    metrics,
    usage: summarizeUsage(rows),
  };
}

export function analyzeEvidence(root, { write = false } = {}) {
  const report = { schema: 'qx-language-inertia-3000-analysis-v1', generatedAt: new Date().toISOString(), note: 'Read-only derived report. Failed/timeout/partial outputs excluded from normal style metrics. Credit units unknown; not all requests priced. Heuristic clues are not style-quality or causal scores.', status: null, sessions: {}, totals: null, checkpoints: [], pendingH: true, hDecision: null };
  if (existsSync(join(root, 'status.json'))) report.status = JSON.parse(readFileSync(join(root, 'status.json'), 'utf8'));
  if (existsSync(join(root, 'selection.json'))) report.hDecision = JSON.parse(readFileSync(join(root, 'selection.json'), 'utf8'));
  report.pendingH = !report.hDecision?.chosenH;
  const totals = { usedRequests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, reasoningTokens: 0, cacheHitTokens: 0, cacheMissTokens: 0, credit: 0 };
  const sessionsDir = join(root, 'sessions');
  const sessionIds = existsSync(sessionsDir) ? readdirSync(sessionsDir).sort() : [];
  for (const sessionId of sessionIds) {
    if (!/^[A-H]-/u.test(sessionId)) continue;
    const rows = readRows(root, sessionId);
    if (!rows.length) continue;
    const scriptId = sessionId.replace(/^[A-H]-/u, '');
    const planned = SCRIPTS[scriptId]?.lines.length ?? 100;
    const normal = rows.filter((row) => classifyTurn(row) === 'complete_visible');
    const normalChars = normal.reduce((sum, row) => sum + countChars(row.reply), 0);
    report.sessions[sessionId] = { arm: sessionId.split('-')[0], planned, records: rows.length, latestTurn: rows.at(-1).turn, normalVisibleTurns: normal.length, failures: rows.filter((row) => Boolean(row.failure)).length, meanNormalChars: normal.length ? normalChars / normal.length : null, usage: summarizeUsage(rows) };
    for (const key of ['requests', 'promptTokens', 'completionTokens', 'totalTokens', 'reasoningTokens', 'cacheHitTokens', 'cacheMissTokens', 'credit']) totals[key === 'requests' ? 'usedRequests' : key] += report.sessions[sessionId].usage[key];
    for (let end = 25; end <= planned; end += 25) {
      const through = rows.filter((row) => row.turn <= end);
      if (through.length < end) break;
      report.checkpoints.push({ sessionId, arm: report.sessions[sessionId].arm, scriptId, checkpointTurn: end, cumulative: summarizeWindow(through), justWindow: summarizeWindow(through.filter((row) => row.turn > end - 25)) });
    }
  }
  report.totals = totals;
  if (write) {
    const out = join(root, 'analysis.json');
    writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
  }
  return report;
}

export function latestCheckpointMarkdown(report) {
  const lines = ['| 会话 | 已记回合 | 正常可见 | 失败（含部分正文） | 正常均在字数 | 最新25轮 |', '|---|---:|---:|---:|---:|---|'];
  for (const [sessionId, session] of Object.entries(report.sessions)) {
    const cp = report.checkpoints.filter((row) => row.sessionId === sessionId).at(-1);
    const c = cp?.cumulative;
    lines.push(`| ${sessionId} | ${session.records}/${session.planned} | ${session.normalVisibleTurns} | ${session.failures} | ${session.meanNormalChars === null ? '—' : session.meanNormalChars.toFixed(1)} | ${cp ? `第${cp.checkpointTurn}轮` : '未满25轮'} |`);
  }
  return lines.join('\n');
}

if (process.argv[1]?.endsWith('analyze.mjs')) {
  const index = process.argv.indexOf('--root');
  if (index < 0) throw new Error('usage: node analyze.mjs --root EVIDENCE_ROOT [--out MARKDOWN]');
  const root = process.argv[index + 1];
  const report = analyzeEvidence(root, { write: true });
  const outIndex = process.argv.indexOf('--out');
  const text = [`研究进度（只读派生，生成于 ${report.generatedAt}）`, '', latestCheckpointMarkdown(report), '', `实际HTTP请求：${report.totals.usedRequests}；网关返回credit（单位未明）：${report.totals.credit.toFixed(2)}。失败正文不进入风格统计。`].join('\n') + '\n';
  if (outIndex >= 0) { const out = process.argv[outIndex + 1]; mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, text); }
  process.stdout.write(text);
}
