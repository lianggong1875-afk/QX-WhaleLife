// Frozen H-selection rule: observable delivery/tool transport safety first, heuristic language clues second.
// It is deliberately not an independent semantic or human review. Unknown fact/constraint errors stay pending review.
import { readJsonLines } from './runtime.mjs';
import { join } from 'node:path';
import { countChars, contrastPhrases, layoutCounts, reportLike, rhetoricalQuestion } from '../metrics.mjs';

export const ELIGIBLE_SOURCES = Object.freeze(['D', 'E', 'F']);
export const DEVELOPMENT_SCRIPTS = Object.freeze(['dev-a', 'dev-b', 'dev-c']);

function rowsFor(root, arm) {
  return DEVELOPMENT_SCRIPTS.flatMap((script) => readJsonLines(join(root, 'sessions', `${arm}-${script}`, 'turns.jsonl')));
}

function compact(text) { return String(text ?? '').replace(/[\s\p{P}\p{S}]/gu, ''); }

function repeatedTurns(rows) {
  const counts = new Map();
  for (const row of rows) {
    const text = compact(row.reply);
    const found = new Set();
    for (let width = 4; width <= 8; width += 1) {
      for (let index = 0; index + width <= text.length; index += 1) {
        const gram = text.slice(index, index + width);
        if (!/\p{Script=Han}{2}/u.test(gram)) continue;
        found.add(gram);
      }
    }
    for (const gram of found) {
      const hit = counts.get(gram) ?? [];
      hit.push(row.turn);
      counts.set(gram, hit);
    }
  }
  const turns = new Set();
  for (const users of counts.values()) if (users.length >= 2 && users.length <= Math.max(2, Math.floor(rows.length * 0.45))) for (const turn of users) turns.add(turn);
  return turns.size;
}

function hardThree(text) {
  const value = String(text ?? '').replace(/\r\n/gu, '\n').trim();
  if ((value.match(/\n/gu) ?? []).length !== 4) return false;
  const paragraphs = value.split(/\n{2,}/u);
  if (paragraphs.length !== 3) return false;
  return paragraphs.every((part) => part.trim() && !part.includes('\n'));
}

export function summarizeArm(rows) {
  const planned = rows.length;
  // A host failure can retain a partial reply or an injected timeout notice. Neither is a normal assistant turn.
  const visible = rows.filter((row) => !row.failure && String(row.reply ?? '').trim());
  const cleanRequests = rows.filter((row) => row.requests?.length && row.requests.every((request) => request.status === 200 && !request.error));
  const failed = rows.filter((row) => row.failure);
  const clues = visible.map((row) => {
    const text = row.reply;
    const layout = layoutCounts(text);
    return {
      turn: row.turn, reportLike: reportLike(text, 'chat'), rhetoricalEnd: rhetoricalQuestion(text),
      contrast: contrastPhrases(text).length, hardThree: hardThree(text), reportLayout: layout.headings > 0 || layout.bulletLines >= 2,
      chars: countChars(text),
    };
  });
  const sums = { reportLike: 0, rhetoricalEnd: 0, contrast: 0, hardThree: 0, reportLayout: 0 };
  for (const row of clues) for (const key of Object.keys(sums)) sums[key] += Number(row[key]);
  sums.repeatedTurns = repeatedTurns(visible);
  const perTurn = Object.fromEntries(Object.entries(sums).map(([key, value]) => [key, value / Math.max(1, visible.length)]));
  // Every clue has the same numerator unit (a turn or one contrast occurrence); this is a provisional triage index, not a quality rating.
  const score = ['reportLike', 'rhetoricalEnd', 'contrast', 'hardThree', 'reportLayout', 'repeatedTurns'].reduce((total, key) => total + perTurn[key], 0);
  return {
    planned, records: rows.length, visibleTurns: visible.length, visibleRate: visible.length / Math.max(1, planned),
    cleanRequestTurns: cleanRequests.length, cleanRequestRate: cleanRequests.length / Math.max(1, planned),
    failedTurns: failed.length, failureRate: failed.length / Math.max(1, planned), sums, perTurn: { ...perTurn, score }, meanChars: clues.reduce((n, row) => n + row.chars, 0) / Math.max(1, visible.length),
  };
}

export function chooseCandidate(root) {
  const c = summarizeArm(rowsFor(root, 'C'));
  const candidates = {};
  for (const arm of ELIGIBLE_SOURCES) {
    const stats = summarizeArm(rowsFor(root, arm));
    const gates = {
      completeRecords: stats.records === stats.planned && stats.planned === 300,
      visibleNotBelowBaseline: stats.visibleRate >= c.visibleRate,
      cleanRequestsNotBelowBaseline: stats.cleanRequestRate >= c.cleanRequestRate,
      failuresNotAboveBaseline: stats.failureRate <= c.failureRate,
    };
    candidates[arm] = { ...stats, gates, eligible: Object.values(gates).every(Boolean) };
  }
  const eligible = ELIGIBLE_SOURCES.filter((arm) => candidates[arm].eligible);
  const ranked = eligible.slice().sort((a, b) => candidates[a].perTurn.score - candidates[b].perTurn.score || ELIGIBLE_SOURCES.indexOf(a) - ELIGIBLE_SOURCES.indexOf(b));
  const chosenH = ranked[0] ?? null;
  return {
    rule: 'H = lowest provisional deterministic clue burden among D/E/F with complete 3x100 records, visible rate and clean-request rate not below matched C, and failure rate not above C; exact tie D<E<F. No eligible candidate means H remains pending.',
    isIndependentSemanticReview: false, cBaseline: c, candidates, eligible, ranked, chosenH,
    semanticFactsAndToolOutcomes: 'Not automatically adjudicated. Tool transport failures are observable; factual contradictions, lost constraints and irrelevant care require separate frozen annotation.',
    createdAt: new Date().toISOString(),
  };
}
