import test from "node:test";
import assert from "node:assert/strict";
import {benchmark, fixtureDigest, verifyNoReinforcement} from "./benchmark.mjs";
import {checkpoints, historicalDay} from "./fixtures.mjs";

test("fixed 1.0 long-term benchmark repeats exactly at five checkpoints and separately at multi-year horizon", async() => {
  const first = await benchmark(), second = await benchmark();
  assert.equal(first.fixtureDigest, fixtureDigest);
  assert.deepEqual(first, second);
  assert.deepEqual(first.cases.map(x => x.day), [...checkpoints, historicalDay]);
  assert.equal(first.cases.at(-1).years, 5);
  assert.equal(first.totals.baseline.cases, 63);
  assert.ok(first.totals.baseline.staleItems>0);
  assert.equal(first.totals.policyDefault.staleItems, 0);
  assert.equal(first.totals.policyWithSyntheticVectors.staleItems, 0);
  assert.equal(first.totals.policyDefault.irrelevantItems, 0);
  assert.equal(first.totals.policyWithSyntheticVectors.irrelevantItems, 0);
  assert.equal(first.totals.policyDefault.technicalNoRecall, 5);
  assert.equal(first.totals.policyWithSyntheticVectors.technicalNoRecall, 5);
  for (const values of Object.values(first.totals)) {
    assert.equal(values.crossScopeItems, 0);
    assert.equal(values.duplicateReferenceItems, 0);
    assert.equal(values.repeatedResultDrift, 0);
    assert.equal(values.importantRetained, values.importantQueries);
  }
  const final = first.cases.at(-1).engines;
  assert.equal(final.policyWithSyntheticVectors.authorizedHistoryHits, 2);
  assert.equal(final.policyDefault.authorizedHistoryHits, 1);
  // Report genuine lexical omissions and avoid representing hand-assigned semantic vectors as a real model.
  assert.ok(first.totals.policyDefault.relevantHits<first.totals.policyDefault.relevantExpected);
  assert.equal(first.evidence, "synthetic-lexical-and-manual-vector-fixtures-no-real-model");
});
test("1,095 actual SQLite read/recall cycles never turn a short-term state into an enduring fact", async() => {
  const result = await verifyNoReinforcement();
  assert.equal(result.readOnlyQueries, 1095);
  assert.equal(result.automaticStateChanged, false);
  assert.deepEqual(result.coexistence.map(x => x.day), checkpoints);
  assert.ok(result.coexistence.every(x => x.storedFacts === 3 && x.persistedPreference && x.preferenceVisible && x.temporaryDoesNotReplacePreference));
  assert.deepEqual(result.coexistence.map(x => x.temporaryVisibleWhenAsked), [true, false, false, false, false]);
  assert.deepEqual(result.manualReactivation, {
    priorPhase: "archive", nextPhase: "active", revisionIncrement: 1, independentlyConfirmedAtDay365: true,
  });
});
