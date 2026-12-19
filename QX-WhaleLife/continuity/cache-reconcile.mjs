/** 将单次完整实测缓存报告与主人核对账单进行本地对账的校验工具；不查询远端账户也不做估算分摊，依赖 cache-transport.mjs。 */
// Local reconciliation of one COMPLETE measured study with an explicitly
// owner-matched receipt. Never query an account or apportion a total as estimates.
import { lstatSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { COUNT } from './cache-transport.mjs';

const RECEIPT_FIELDS = [
  'schema',
  'matched_exclusive_run',
  'currency',
  'first_sent_at',
  'last_sent_at',
  'requests',
  'prompt_tokens',
  'completion_tokens',
  'input',
  'output',
  'total',
];

function requireMatch(match) {
  if (!match) {
    throw Error('billing-scope-or-totals-unmatched');
  }
}

function nonnegative(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function cost(amountText) {
  requireMatch(
    typeof amountText === 'string' &&
      /^(0|[1-9][0-9]{0,8})(\.[0-9]{1,12})?$/u.test(amountText),
  );
  const [whole, fractional = ''] = amountText.split('.');
  return BigInt(whole + fractional.padEnd(12, '0'));
}

export function reconcile(report, receipt) {
  const attemptCount = Object.hasOwn(COUNT, report?.suite) ? COUNT[report.suite] : 0;
  requireMatch(
    report?.schema === 'qx.study.v1' &&
      report.basis === 'live-sse-synthetic-input' &&
      attemptCount > 0 &&
      Array.isArray(report.rows) &&
      report.rows.length === attemptCount &&
      report.planned_attempts === attemptCount &&
      report.attempts === attemptCount,
  );
  requireMatch(
    receipt?.schema === 'qx.study-receipt.v1' &&
      receipt.matched_exclusive_run === true &&
      Object.keys(receipt).length === RECEIPT_FIELDS.length &&
      RECEIPT_FIELDS.every((field) => Object.hasOwn(receipt, field)) &&
      ['CNY', 'USD'].includes(receipt.currency) &&
      receipt.requests === attemptCount &&
      receipt.first_sent_at === report.rows[0].sent_at &&
      receipt.last_sent_at === report.rows.at(-1).sent_at,
  );

  let inputTokens = 0;
  let outputTokens = 0;
  let previousSentMs = -1;
  const seenRows = new Set();
  for (const row of report.rows) {
    const sentMs = Date.parse(row.sent_at);
    const rowId = JSON.stringify([row.arm, row.round, row.step]);
    requireMatch(
      Number.isFinite(sentMs) &&
        sentMs >= previousSentMs &&
        !seenRows.has(rowId) &&
        row.timing_basis === 'provider-sse-local-clock' &&
        nonnegative(row.metrics?.prompt_tokens) &&
        nonnegative(row.metrics?.completion_tokens) &&
        row.metrics.prompt_tokens > 0 &&
        row.metrics.completion_tokens > 0,
    );
    inputTokens += row.metrics.prompt_tokens;
    outputTokens += row.metrics.completion_tokens;
    previousSentMs = sentMs;
    seenRows.add(rowId);
  }

  requireMatch(
    nonnegative(inputTokens) &&
      nonnegative(outputTokens) &&
      inputTokens === receipt.prompt_tokens &&
      outputTokens === receipt.completion_tokens,
  );
  const total = cost(receipt.total);
  if (receipt.input !== null || receipt.output !== null) {
    requireMatch(cost(receipt.input) + cost(receipt.output) === total);
  }

  return {
    basis: 'owner-matched-receipt',
    provider_authenticated: false,
    scope: 'entire-study-including-warmup',
    requests: attemptCount,
    prompt_tokens: inputTokens,
    completion_tokens: outputTokens,
    currency: receipt.currency,
    input: receipt.input,
    output: receipt.output,
    total: receipt.total,
  };
}

function read(file) {
  const stats = lstatSync(file);
  requireMatch(
    stats.isFile() && !stats.isSymbolicLink() && stats.size <= 1_048_576,
  );
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    requireMatch(process.argv.length === 4);
    console.log(JSON.stringify(reconcile(read(process.argv[2]), read(process.argv[3]))));
  } catch {
    console.error('billing-scope-or-totals-unmatched');
    process.exitCode = 2;
  }
}
