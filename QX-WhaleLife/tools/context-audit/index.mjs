// Review fixed numeric QX audit receipts offline. Do not ingest prompts, providers,
// arbitrary debug traces or anything from outside the user-selected receipt file.
export const BUCKETS = Object.freeze(["persona", "system", "pluginReference", "history", "longTermMemory", "summary", "input", "toolMessages", "toolDefinitions", "hostTime", "unattributed"]);
const OMIT_ITEMS = new Set(["query-suppressed", "no-recall-intent", "invalid-input", "not-current-reviewable-fact", "expired", "untrusted-or-oversize", "irrelevant", "duplicate-content", "budget"]);
const preGate = new Set(["query-suppressed", "no-recall-intent", "invalid-input"]);
const originalSummary = "host-chat-before-provider-serialization";
const markerBasis = "known-markers-not-exact-provenance";
const trialStage = "trusted-loopback-provider-boundary";
const RING = 32, MAX_BYTES = 100000000, MAX_COUNT = 1000000;
const own = (o, k) => Object.hasOwn(o, k);
const int = (x, max) => Number.isSafeInteger(x) && x >= 0 && x <= max;
const object = o => o !== null && typeof o === "object" && !Array.isArray(o) && (Object.getPrototypeOf(o) === Object.prototype || Object.getPrototypeOf(o) === null);
const listed = (value, keys) => object(value) && Object.keys(value).every(k => keys.includes(k));
const exact = (value, keys) => listed(value, keys) && keys.every(k => own(value, k));
const assertion = (yes, code = "invalid-context-audit") => {if (!yes)throw Error(code);};
// Approximate heuristic only. No reported or billed usage, no provider tokenization.
const estimate = bytes => Math.ceil(bytes/3);
const roleCounts = (object) => Object.fromEntries(BUCKETS.map(key => [key, object[key] ?? null]));
function validateMove(r, slots) {
  const keys = ["kind", "stage", "history", "otherSession", "selected", "examined", "duplicates", "omitted", "estimatedTokens", "sources"];
  assertion(exact(r, keys) && r.kind === "qx-move-outbound" && r.stage === trialStage && r.history === "excluded-by-design" &&
    typeof r.otherSession === "boolean" && int(r.selected, 3) && int(r.examined, 100) && int(r.duplicates, 100) &&
    r.selected <= r.examined && int(r.estimatedTokens, 380) &&
    Array.isArray(r.sources) && r.sources.length <= r.selected && r.sources.length <= 3 &&
    r.sources.every(s => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/u.test(s)) &&
    new Set(r.sources).size === r.sources.length && Object.keys(r.omitted ?? {}).length <= OMIT_ITEMS.size &&
    object(r.omitted) && Object.entries(r.omitted).every(([k, v]) => OMIT_ITEMS.has(k) && int(v, 100) && v>0), "invalid-trial-audit");
  const gated = Object.keys(r.omitted).filter(k => preGate.has(k));
  const itemSkipped = Object.entries(r.omitted).filter(([k]) => !preGate.has(k)).reduce((n, [, v]) => n+v, 0);
  assertion(r.duplicates === (r.omitted["duplicate-content"] ?? 0) && r.selected+itemSkipped === r.examined &&
    (r.selected>0 ? r.sources.length>0 && r.estimatedTokens>0 : r.sources.length === 0 && r.estimatedTokens === 0) &&
    (!r.otherSession || r.examined === 0) &&
    (!gated.length || (gated.length === 1 && r.omitted[gated[0]] === 1 && r.examined === 0 && itemSkipped === 0)), "invalid-trial-audit");
  const membership = r.sources.map(id => {
    if (!slots.has(id))slots.set(id, slots.size+1);
    return slots.get(id);
  });
  return {stage: trialStage, history: "excluded-by-design-reported", otherSession: r.otherSession,
    selected: r.selected, examined: r.examined, duplicates: r.duplicates, omitted: {...r.omitted},
    estimatedTokens: r.estimatedTokens, sourceSlots: membership};
}
function validate(input) {
  assertion(exact(input, ["schema", "rows"]) && input.schema === 1 && Array.isArray(input.rows) && input.rows.length <= RING);
  const fixes = ["seq", "modelRevision", "modelChanged", "schema", "stage", "basis", "buckets", "images", "messageCount", "personaSeparated"];
  const slots = new Map(), rows = [];
  for (const raw of input.rows) {
    const previous = rows.at(-1);
    assertion(listed(raw, [...fixes, "move", "toolCount"]) && fixes.every(k => own(raw, k)) && raw.schema === 1 &&
      raw.stage === originalSummary && raw.basis === markerBasis && raw.personaSeparated === false &&
      int(raw.seq, Number.MAX_SAFE_INTEGER) && raw.seq>0 && (!previous || raw.seq>previous.seq) &&
      int(raw.modelRevision, raw.seq) && raw.modelRevision>0 && typeof raw.modelChanged === "boolean" &&
      int(raw.images, MAX_COUNT) && int(raw.messageCount, MAX_COUNT) &&
      (!own(raw, "toolCount") || int(raw.toolCount, MAX_COUNT)));
    if (previous && raw.seq === previous.seq+1)
      assertion(raw.modelRevision === previous.modelRevision+Number(raw.modelChanged));
    assertion(listed(raw.buckets, BUCKETS) && BUCKETS.filter(k => k !== "hostTime").every(k => own(raw.buckets, k)));
    const entries = Object.create(null);
    for (const [name, rec] of Object.entries(raw.buckets)) {
      assertion(listed(rec, ["utf8Bytes", "count", "estimatedTokens"]) && int(rec.utf8Bytes, MAX_BYTES) && int(rec.count, MAX_COUNT) &&
        (!own(rec, "estimatedTokens") || int(rec.estimatedTokens, rec.utf8Bytes)) &&
        (rec.count>0 || rec.utf8Bytes === 0));
      entries[name] = {utf8Bytes: rec.utf8Bytes, fragments: rec.count, estimatedTokens: estimate(rec.utf8Bytes)};
    }
    rows.push({seq: raw.seq, modelRevision: raw.modelRevision, modelChanged: raw.modelChanged, images: raw.images,
      messageCount: raw.messageCount, hostBuckets: roleCounts(entries), trial: own(raw, "move") ? validateMove(raw.move, slots) : null});
  }
  return rows;
}
function filterRows(rows, {stage = "all", sourceSlot, bucket} = {}) {
  assertion(["all", "host-markers", "trial-receipt"].includes(stage), "invalid-filter");
  assertion(sourceSlot === undefined || int(sourceSlot, RING*3) && sourceSlot>0, "invalid-filter");
  assertion(bucket === undefined || BUCKETS.includes(bucket), "invalid-filter");
  if (sourceSlot !== undefined && stage === "host-markers")assertion(false, "invalid-filter");
  return rows.filter(row =>
    (stage !== "trial-receipt" || row.trial !== null) &&
    (stage !== "host-markers" || row.trial === null) &&
    (sourceSlot === undefined || row.trial?.sourceSlots.includes(sourceSlot)) &&
    (bucket === undefined || (row.hostBuckets[bucket]?.fragments ?? 0)>0));
}
function bucketDelta(first, next) {
  return first === null || next === null ? null : {
    utf8Bytes: next.utf8Bytes-first.utf8Bytes, fragments: next.fragments-first.fragments,
    estimatedTokens: next.estimatedTokens-first.estimatedTokens,
  };
}
function comparison(previous, latest) {
  if (!previous || !latest)return null;
  return {previousSeq: previous.seq, latestSeq: latest.seq, interveningUnshown: latest.seq-previous.seq-1,
    sameStage: !!previous.trial === !!latest.trial, modelRevisionDelta: latest.modelRevision-previous.modelRevision,
    basis: "different-requests-not-causal-delta",
    buckets: Object.fromEntries(BUCKETS.map(k => [k, bucketDelta(previous.hostBuckets[k], latest.hostBuckets[k])])),
    // Comparing two requests is not equivalent to inspecting before/after compaction.
    compressionPairMeasured: false,
  };
}
export function reviewContextAudit(input, {stage = "all", sourceSlot, bucket, redacted = false} = {}) {
  assertion(typeof redacted === "boolean", "invalid-filter");
  const rows = validate(input);
  const shown = filterRows(rows, {stage, sourceSlot, bucket});
  const final = shown.at(-1) ?? null;
  const lastIndex = final ? rows.findIndex(r => r.seq === final.seq) : -1;
  const previous = lastIndex>0 ? rows[lastIndex-1] : null;
  const comparisonBase = lastIndex>0 && shown.some(row => row.seq === previous.seq) ? previous : null;
  // In export even ephemeral slot membership is discarded. Per-source filters
  // select turns only; statistics are not attributed to that source alone.
  const rendered = shown.map(row => redacted && row.trial ? {
    ...row, trial: {...Object.fromEntries(Object.entries(row.trial).filter(([k]) => k !== "sourceSlots")), sourceCount: row.trial.sourceSlots.length},
  } : row);
  const trial = shown.filter(row => !!row.trial);
  return {
    schema: 1, mode: redacted ? "redacted-export" : "local-metadata-review",
    archivedRequests: rows.length, shownRequests: shown.length, stageFilter: stage,
    bucketFilter: bucket ?? null, sourceMembershipFilter: sourceSlot !== undefined,
    hostEvidence: "inferred-from-structure-not-exact-source-provenance",
    trialEvidence: "receipt-reports-loopback-boundary-not-provider-wire-body-or-usage",
    costEstimate: "heuristic-ceil-utf8-bytes-divided-by-3-only-not-tokenizer-or-cost",
    trialEstimate: "reported-selector-estimate-not-billed",
    modelIdentity: "local-revision-ordinal-no-model-name",
    unavailable: ["exact-persona-or-system-origin", "plugin-attribution-for-host-markers", "host-duplicate-injection", "source-specific-token-or-character-count", "paired-compression-delta", "exact-provider-token-usage", "change-injection-settings"],
    // Filtered reports do not include data for rows hidden by the active filters.
    latest: rendered.at(-1) ?? null, previous: comparisonBase ? rendered.find(r => r.seq === comparisonBase.seq) : null,
    comparison: comparison(comparisonBase, final),
    trend: {
      descriptions: "duplicates are suppressed references in observed trial receipts, not actual host duplicates injected",
      observedTrialRows: trial.length,
      hostDuplicateCounts: null,
      rows: rendered.map(row => ({seq: row.seq, modelRevision: row.modelRevision,
        utf8Bytes: Object.values(row.hostBuckets).reduce((n, b) => n+(b?.utf8Bytes ?? 0), 0),
        toolDefinitionUtf8Bytes: row.hostBuckets.toolDefinitions?.utf8Bytes ?? null,
        summaryUtf8Bytes: row.hostBuckets.summary?.utf8Bytes ?? null,
        duplicateReferencesSuppressed: row.trial?.duplicates ?? null,
        selectedTrialReferences: row.trial?.selected ?? null,
      })),
    },
  };
}
