import {createHash} from "node:crypto";
import {pathToFileURL} from "node:url";
import {performance} from "node:perf_hooks";
import {estimatedReferenceTokens, selectMemory} from "../../memory/core/select.mjs";
import {lifecycleState, selectLifecycle} from "../../memory/lifecycle/lifecycle.mjs";
import {createLifecycleLedger} from "../../memory/lifecycle/store.mjs";
import {formatHybridReference, indexDocument, searchHybrid} from "../../memory/hybrid/hybrid.mjs";
import {openScopedVectorIndex} from "../../memory/hybrid/index.mjs";
import {createAutoRecallPolicy} from "../../memory/auto-recall.mjs";
import {DAY, START, checkpoints, historicalDay, scope, rows, queries, scenarioFor, expected} from "./fixtures.mjs";

const budget = 590;
const pluginId = "qx-life";
const knownKinds = new Set(["private"]);
const scopes = (row) => knownKinds.has(row.kind) && row.scopeId === scope.id && row.persona === scope.persona;
const fixedLanes = ["drink", "temporary", "project", "bread", "snow", "coast", "art", "schedule", "restricted", "unrelated"];
const bytes = x => createHash("sha256").update(JSON.stringify(x)).digest("hex");
export const fixtureDigest = bytes({rows, queries, checkpoints, historicalDay, scope, START, DAY, fixedLanes});
const vectors = (lane) => fixedLanes.map(s => +(s === lane));
const provider = {
  providerKey: "f".repeat(64), dimensions: fixedLanes.length, embeddingExternal: false, rerankExternal: false,
  async embed(text) {
    // Frozen, hand-assigned unit vectors exercise algorithms, not any real semantic model or associated quality.
    return vectors(queries.find(q => q.text.normalize("NFKC") === text)?.lane ?? rows.find(r => r.text === text)?.lane ?? "unrelated");
  },
};
const scopeBinding = () => scope;
function visible(reference) {
  const prompt = reference ?? "", seen = new Set(), selected = [];
  let duplicates = 0;
  // All fixture texts are short enough to fit one item without truncation. Count evidence in the rendered context.
  for (const row of rows) {
    const encoded = JSON.stringify(row.text.trim());
    if (seen.has(encoded))continue;
    seen.add(encoded);
    const occurrences = prompt.split(encoded).length-1;
    if (occurrences>0) {selected.push(row.id); duplicates += occurrences-1;}
  }
  return {selected, duplicates};
}
const idLookup = new Map(rows.map(row => [row.id, row]));
function metrics(ref, day, q, prior) {
  const {selected, duplicates} = visible(ref), goals = expected(q, day), desired = selected.filter(id => goals.includes(id));
  // Duplicate displays of the same wording are not credited as extra truth.
  const aliases = new Set(goals.map(id => idLookup.get(id).text.trim()));
  const favored = new Set(desired.map(id => idLookup.get(id).text.trim()));
  const excluded = new Set([...q.no ?? [], ...q.target.filter(id => !goals.includes(id))]);
  return {
    relevant: desired.length>0, recallNumerator: q.any ? Math.min(favored.size, 1) : favored.size,
    recallDenominator: q.any ? Math.min(aliases.size, 1) : aliases.size,
    exposed: selected.length>0, selected, duplicates,
    irrelevant: selected.filter(id => !goals.includes(id)).length,
    stale: selected.filter(id => excluded.has(id)).length,
    leaked: selected.filter(id => !scopes(idLookup.get(id))).length,
    protected: q.axis === "protected",
    history: q.axis.startsWith("historical"),
    contextTokens: estimatedReferenceTokens(ref, pluginId),
    repeated: prior === undefined ? 0 : +(ref !== prior),
  };
}
function sum(results) {
  const report = {cases: 0, queriesWithRelevantHit: 0, relevantHits: 0, relevantExpected: 0, irrelevantItems: 0,
    staleItems: 0, crossScopeItems: 0, emptyQueries: 0, queriesWithoutExpectedItems: 0, technicalNoRecall: 0,
    authorizedHistoryHits: 0, authorizedHistoryQueries: 0, importantRetained: 0, importantQueries: 0,
    estimatedContextTokens: 0, repeatedResultDrift: 0, duplicateReferenceItems: 0, breachById: []};
  for (const {q, out} of results) {
    report.cases++;
    report.queriesWithRelevantHit += Number(out.relevant);
    report.relevantHits += out.recallNumerator;
    report.relevantExpected += out.recallDenominator;
    report.irrelevantItems += out.irrelevant;
    report.staleItems += out.stale;
    report.crossScopeItems += out.leaked;
    report.emptyQueries += Number(!out.exposed);
    report.queriesWithoutExpectedItems += Number(out.recallDenominator === 0);
    report.technicalNoRecall += Number(!out.exposed && q.axis === "technical-suppression");
    report.authorizedHistoryHits += Number(out.history && out.relevant);
    report.authorizedHistoryQueries += Number(out.history);
    report.importantRetained += Number(out.protected && out.relevant);
    report.importantQueries += Number(out.protected);
    report.estimatedContextTokens += out.contextTokens;
    report.repeatedResultDrift += out.repeated;
    report.duplicateReferenceItems += out.duplicates;
    if (out.stale || out.leaked)report.breachById.push(q.id);
  }
  return report;
}
const time = (day) => START+day*DAY;
async function snapshotSession(clockNow, index) {
  const deps = {resolveScope: scopeBinding,
    readSnapshot: () => ({records: rows.filter(row => row.occurredAt <= clockNow), grants: []}), pluginId};
  // Native wrappers use the wall clock, so long-lived simulation calls the same real selection
  // APIs with a deterministic clock under the actual v0.8 policy envelope.
  const hybrid = async({text, referenceHeadroomTokens, signal}) => {
    const {ranked} = await searchHybrid({...deps.readSnapshot(), scope, text, provider, index,
      limit: 8, now: clockNow, signal, readSnapshot: deps.readSnapshot});
    return formatHybridReference(ranked, {pluginId, headroomTokens: referenceHeadroomTokens}).reference;
  };
  const lifecycle = ({text, referenceHeadroomTokens, signal}) => selectLifecycle({...deps.readSnapshot(), scope, text,
    headroomTokens: referenceHeadroomTokens, signal, now: clockNow, pluginId}).reference;
  const currentLife = createAutoRecallPolicy({resolveScope: scopeBinding, recall: lifecycle});
  const currentHybrid = createAutoRecallPolicy({resolveScope: scopeBinding, recall: hybrid});
  return {
    baseline: ({text, referenceHeadroomTokens}) => selectMemory({...deps.readSnapshot(), scope, text,
      now: clockNow, headroomTokens: referenceHeadroomTokens, pluginId}).reference,
    lifecycle,
    policyDefault: currentLife,
    policyWithSyntheticVectors: currentHybrid,
  };
}

/** Uses real isolated SQLite and all authority APIs; repeat retrieval bypasses any record/write methods. */
export async function verifyNoReinforcement() {
  let now = START;
  const ledger = createLifecycleLedger(":memory:", {clock: () => now});
  const binding = {kind: "private", scopeId: scope.id, persona: scope.persona};
  try {
    const durable = rows[0], temporary = rows[1], archived = rows[4];
    const incoming = (row, classification) => ({id: row.id, text: row.text, tier: row.tier, importance: row.importance,
      classification, occurredAt: row.occurredAt, expiresAt: row.expiresAt});
    ledger.record(binding, incoming(durable, "preference"), {id: "explicit-tea-source", type: "user-stated"});
    ledger.confirm(binding, {id: durable.id, rev: 1, source: {id: "independent-tea-confirmation", type: "user-confirmed"}});
    ledger.record(binding, incoming(temporary, "experience"), {id: "real-local-state-source", type: "activity-completed"});
    ledger.record(binding, incoming(archived, "experience"), {id: "real-local-daily-source", type: "activity-completed"});
    const snapshot = () => ledger.snapshot(scope);
    const immutableBefore = bytes(snapshot());
    const sourcesBefore = bytes([durable, temporary, archived].map(row => ledger.audit(binding, row.id)));
    const outcomes = [];
    let counter = 0;
    for (let day = 1; day <= 365; day++) {
      now = time(day);
      for (const text of [queries[0].text, queries[1].text, queries[2].text]) {
        selectLifecycle({...snapshot(), scope, text, now, headroomTokens: budget, pluginId});
        counter++;
      }
      if (checkpoints.includes(day)) {
        const sample = snapshot();
        const stateResults = selectLifecycle({...sample, scope, text: queries[1].text, now}).items.map(x => x.id);
        const preferenceResults = selectLifecycle({...sample, scope, text: queries[0].text, now}).items.map(x => x.id);
        outcomes.push({day, storedFacts: sample.records.length,
          persistedPreference: sample.records.some(x => x.id === durable.id && x.state === "approved"),
          preferenceVisible: preferenceResults.includes(durable.id),
          temporaryVisibleWhenAsked: stateResults.includes(temporary.id),
          temporaryDoesNotReplacePreference: !preferenceResults.includes(temporary.id)});
      }
    }
    const after = snapshot();
    const passiveChanged = bytes(after) !== immutableBefore ||
      bytes([durable, temporary, archived].map(row => ledger.audit(binding, row.id))) !== sourcesBefore;
    const staleBefore = after.records.find(x => x.id === archived.id);
    const reactivated = ledger.confirm(binding, {id: archived.id, rev: staleBefore.rev, source: {id: "distinct-day365-owner-confirmation", type: "user-confirmed"}});
    return {readOnlyQueries: counter, automaticStateChanged: passiveChanged, coexistence: outcomes,
      manualReactivation: {priorPhase: lifecycleState(staleBefore, now).phase, nextPhase: lifecycleState(reactivated, now).phase,
        revisionIncrement: reactivated.rev-staleBefore.rev, independentlyConfirmedAtDay365: reactivated.lastConfirmedAt === now}};
  } finally {ledger.close();}
}

export async function benchmark({timings = false} = {}) {
  const index = openScopedVectorIndex(":memory:");
  try {
    for (const row of rows.filter(r => scopes(r) && r.state === "approved" && !r.supersededBy && !r.derivedFrom)) {
      const write = await indexDocument({scope, record: row, records: rows, provider, index, now: START});
      if (!write.indexed)throw Error("fixture indexing failed: "+row.id);
    }
    const cases = [], totals = new Map(), speed = {};
    for (const day of [...checkpoints, historicalDay]) {
      const engines = await snapshotSession(time(day), index);
      const current = {day, years: day === historicalDay ? 5 : null, engines: {}};
      for (const [name, select] of Object.entries(engines)) {
        const readings = [];
        for (const q of scenarioFor(day)) {
          const input = {text: q.text, sessionId: scope.id, channel: "web", personaId: scope.persona, referenceHeadroomTokens: budget};
          const before = performance.now(), ref = await select(input);
          if (timings) speed[name] = (speed[name] ?? 0)+performance.now()-before;
          const repeated = await select(input);
          readings.push({q, out: metrics(ref, day, q, repeated)});
        }
        current.engines[name] = sum(readings);
        totals.set(name, [...totals.get(name) ?? [], ...readings]);
      }
      cases.push(current);
    }
    return {
      schema: 1, fixtureDigest, records: rows.length, checkpointDays: checkpoints, multiYearDay: historicalDay, referenceBudget: budget,
      evidence: "synthetic-lexical-and-manual-vector-fixtures-no-real-model",
      cases, totals: Object.fromEntries([...totals].map(([name, results]) => [name, sum(results)])),
      ...(timings ? {wallClockMs: Object.fromEntries(Object.entries(speed).map(([name, ms]) => [name, Number(ms.toFixed(3))]))} : {}),
      reinforcement: await verifyNoReinforcement(),
    };
  } finally {index.close();}
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const result = await benchmark({timings: process.argv.includes("--timings")});
  console.log(JSON.stringify(result, null, 2));
}
