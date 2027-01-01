// Consumes reviewed numeric receipts from the native-runtime audit hook only.
// Never accepts prompt/body text, model hashes, request IDs, or arbitrary labels into output.
const known = ['persona', 'system', 'pluginReference', 'history', 'longTermMemory', 'summary', 'input', 'toolMessages', 'toolDefinitions', 'unattributed'];
const int = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
export function summarizeHostReceipt(input) {
  if (input?.schema !== 1 || !Array.isArray(input.rows) || input.rows.length>32)throw Error('invalid-host-receipt');
  const buckets = Object.fromEntries(known.map(k => [k, {utf8Bytes: 0, count: 0}]));
  let changes = 0, totalMessages = 0, images = 0, separated = 0, previous = 0;
  for (const row of input.rows) {
    if (row?.schema !== 1 || row.stage !== 'host-chat-before-provider-serialization' ||
       row.basis !== 'known-markers-not-exact-provenance' || !int(row.seq, Number.MAX_SAFE_INTEGER) || row.seq <= previous ||
       !int(row.messageCount, 1_000_000) || !int(row.images, 1_000_000) || typeof row.modelChanged !== 'boolean' ||
       typeof row.personaSeparated !== 'boolean')throw Error('invalid-host-receipt-row');
    previous = row.seq;
    changes += Number(row.modelChanged); totalMessages += row.messageCount; images += row.images; separated += Number(row.personaSeparated);
    for (const key of known) {
      const r = row.buckets?.[key];
      if (!int(r?.utf8Bytes, 100_000_000) || !int(r?.count, 1_000_000))throw Error('invalid-host-receipt-count');
      buckets[key].utf8Bytes += r.utf8Bytes; buckets[key].count += r.count;
    }
  }
  return {schema: 1, mode: 'native-host-structural-receipts', observedRequests: input.rows.length,
    observedModelChanges: changes, totalMessages, images, requestsWithSeparatePersonaSection: separated, buckets,
    caveat: 'Before provider serialization, from bounded recent operator-enabled receipts; known markers only, not exact token or prompt provenance. Missing or zero receipts prove nothing about past requests.'};
}
