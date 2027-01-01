import {test} from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync, symlinkSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {fileURLToPath, pathToFileURL} from "node:url";
import {BUCKETS, reviewContextAudit} from "./index.mjs";
const create = (seq = 1) => ({
  schema: 1, seq, modelRevision: 1, modelChanged: false, stage: "host-chat-before-provider-serialization", basis: "known-markers-not-exact-provenance",
  buckets: Object.fromEntries(BUCKETS.map(k => [k, {utf8Bytes: k === "input" ? seq*9 : 0, count: k === "input" ? 1 : 0}])),
  images: 0, messageCount: 2, personaSeparated: false,
});
const receipt = (rows) => ({schema: 1, rows});
const trial = (id = "SENSITIVE-SOURCE-NAME") => ({
  kind: "qx-move-outbound", stage: "trusted-loopback-provider-boundary", history: "excluded-by-design", otherSession: false,
  selected: 1, examined: 3, duplicates: 1, omitted: {"duplicate-content": 1, "irrelevant": 1}, estimatedTokens: 110, sources: [id],
});
const emptyTrial = () => ({...trial(), selected: 0, examined: 0, duplicates: 0, estimatedTokens: 0, sources: [], omitted: {"no-recall-intent": 1}});
test("0.8-style ring shows latest, previous, deltas and tool bytes without inventing compression or exact personas", () => {
  const a = create(), b = create(2);
  b.buckets.toolDefinitions = {utf8Bytes: 11, count: 1};
  b.buckets.summary = {utf8Bytes: 8, count: 1};
  b.modelRevision = 2; b.modelChanged = true;
  delete a.buckets.hostTime; // older 0.5 style is still honest, not an observed zero
  const r = reviewContextAudit(receipt([a, b]));
  assert.equal(r.latest.seq, 2); assert.equal(r.previous.seq, 1);
  assert.equal(r.comparison.modelRevisionDelta, 1);
  assert.equal(r.comparison.buckets.input.utf8Bytes, 9); assert.equal(r.comparison.buckets.hostTime, null);
  assert.equal(r.comparison.buckets.summary.utf8Bytes, 8); assert.equal(r.comparison.compressionPairMeasured, false);
  assert.equal(r.latest.hostBuckets.toolDefinitions.estimatedTokens, 4);
  assert.equal(r.trend.hostDuplicateCounts, null);
  assert.ok(r.unavailable.includes("exact-persona-or-system-origin"));
});
test("trial selects references and source membership without releasing raw IDs, no conflation with host duplicates", () => {
  const a = create(), b = {...create(2), move: trial()}, c = {...create(3), move: emptyTrial()};
  const r = reviewContextAudit(receipt([a, b, c]));
  assert.equal(r.latest.trial.duplicates, 0);
  assert.equal(r.previous.trial.duplicates, 1);
  assert.deepEqual(r.previous.trial.sourceSlots, [1]);
  assert.equal(r.trend.rows[0].duplicateReferencesSuppressed, null);
  assert.equal(r.trend.rows[1].duplicateReferencesSuppressed, 1);
  assert.equal(r.trend.rows[2].duplicateReferencesSuppressed, 0);
  assert.doesNotMatch(JSON.stringify(r), /SENSITIVE-SOURCE-NAME/);
  const only = reviewContextAudit(receipt([a, b, c]), {stage: "trial-receipt", sourceSlot: 1, redacted: true});
  assert.equal(only.shownRequests, 1); assert.equal(only.latest.seq, 2); assert.equal(only.previous, null);
  assert.equal(only.latest.trial.sourceCount, 1);
  assert.equal(only.latest.trial.sourceSlots, undefined);
  assert.doesNotMatch(JSON.stringify(only), /SENSITIVE-SOURCE-NAME/);
});
test("only stage or bucket members are shown; empty and hidden previous never implies zero", () => {
  const a = create(), b = {...create(2), move: trial()};
  b.buckets.toolDefinitions = {utf8Bytes: 3, count: 1};
  assert.equal(reviewContextAudit(receipt([])).latest, null);
  const bucket = reviewContextAudit(receipt([a, b]), {bucket: "toolDefinitions"});
  assert.equal(bucket.shownRequests, 1); assert.equal(bucket.comparison, null);
  assert.equal(reviewContextAudit(receipt([a, b]), {stage: "host-markers"}).latest.seq, 1);
  assert.equal(reviewContextAudit(receipt([a, b]), {sourceSlot: 96}).latest, null);
  assert.throws(() => reviewContextAudit(receipt([a, b]), {sourceSlot: 1, stage: "host-markers"}), /filter/);
});
test("strictly rejects raw debug payload, fabricated counters, invalid arrays and aliases", () => {
  for (const raw of [
    {...receipt([]), path: "raw-private"},
    receipt([{...create(), content: "raw-private"}]),
    receipt([{...create(), seq: 0}]),
    receipt([{...create(), toolCount: "raw-private"}]),
    receipt([{...create(), buckets: {...create().buckets, input: {utf8Bytes: 9, count: 1, estimatedTokens: "raw-private"}}}]),
    receipt([create(2), create(1)]),
    receipt([create(), {...create(2), modelRevision: 2}]),
    receipt([{...create(), basis: "exact"}]),
    receipt([{...create(), personaSeparated: true}]),
    receipt([{...create(), buckets: {...create().buckets, history: {utf8Bytes: 1, count: 0}}}]),
    receipt([{...create(), buckets: {...create().buckets, summary: {utf8Bytes: Infinity, count: 1}}}]),
    receipt([{...create(), move: {...trial(), sources: ["contains private text"]}}]),
    receipt([{...create(), move: {...trial(), otherSession: true}}]),
    receipt([{...create(), move: {...trial(), duplicates: 2}}]),
    receipt([{...create(), move: {...trial(), omitted: {...trial().omitted, "secret-label": 2}}}]),
    receipt(Array.from({length: 33}, (_, i) => create(i+1))),
  ])assert.throws(() => reviewContextAudit(raw), /invalid/);
});
test("CLI rejects malformed/oversized/linked files, redacts aliases, and never echoes private input", () => {
  const root = mkdtempSync(join(tmpdir(), "qx-audit-fixture-"));
  const exe = fileURLToPath(new URL("./cli.mjs", import.meta.url));
  const call = (...a) => spawnSync(process.execPath, [exe, ...a], {encoding: "utf8"});
  try {
    const good = join(root, "receipt.json"), bad = join(root, "PRIVATE-PATH-filename.json"), large = join(root, "large.json");
    writeFileSync(good, JSON.stringify(receipt([{...create(), move: trial()}])));
    writeFileSync(bad, JSON.stringify(receipt([{...create(), secret: "PRIVATE-USER-PROMPT"}])));
    writeFileSync(large, Buffer.alloc(262145, 1));
    const ok = call("--input", good, "--source-slot", "1", "--export");
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(ok.stdout).mode, "redacted-export");
    assert.doesNotMatch(ok.stdout, /SENSITIVE-SOURCE-NAME|sourceSlots/);
    for (const rejected of [call("--input", bad), call("--input", large), call("--input", root), call("--input", "//remote.invalid/file")]) {
      assert.notEqual(rejected.status, 0); assert.equal(rejected.stdout, ""); assert.doesNotMatch(rejected.stderr, /PRIVATE-PATH|PRIVATE-USER-PROMPT|remote.invalid/);
    }
    if (process.platform !== "win32") {
      const link = join(root, "link.json"); symlinkSync(good, link);
      const badLink = call("--input", link); assert.equal(badLink.status, 1); assert.equal(badLink.stdout, "");
    }
  } finally {rmSync(root, {recursive: true, force: true});}
});
test("consumes actual host summarizer and trial selector shapes without source leak", {skip: !process.env.QX_AUDIT_PROJECT}, async() => {
  const root = process.env.QX_AUDIT_PROJECT;
  const {installRequestAudit} = await import(pathToFileURL(join(root, "native-runtime", "request-audit.mjs")).href);
  const {chooseMovedReferences} = await import(pathToFileURL(join(root, "move", "reference.mjs")).href);
  const select = chooseMovedReferences({query: "以前的长期偏好，春天喝热茶吗？", records: [
    {state: "approved", text: "长期偏好：春天喝热茶。", provenance: {kind: "preference", evidence: "user_confirmed", sourceId: "DO-NOT-EXPORT-THIS-SOURCE", recordId: "opaque-receipt-1"}},
  ]});
  let actual;
  const llm = {chat: async() => "offline fixture"};
  installRequestAudit(llm, row => {actual = row;});
  await llm.chat({model: "DO-NOT-EXPORT-THIS-MODEL", messages: [
    {role: "system", content: "DO-NOT-EXPORT-THIS-PROMPT"}, {role: "user", content: select.reference}, {role: "user", content: "fixture"},
  ], tools: [{type: "function", function: {name: "DO-NOT-EXPORT-THIS-TOOL"}}]});
  assert.equal(actual.toolCount, 1);
  assert.ok(actual.buckets.toolDefinitions.estimatedTokens>0);
  const {selected, examined, duplicates, omitted, estimatedTokens} = select.notes;
  const r = reviewContextAudit(receipt([{...actual, move: {kind: "qx-move-outbound", stage: "trusted-loopback-provider-boundary",
    history: "excluded-by-design", otherSession: false, selected, examined, duplicates, omitted, estimatedTokens,
    sources: [...new Set(select.selection.map(r => r.source))],
  }}]), {redacted: true});
  assert.equal(r.shownRequests, 1);
  assert.equal(r.latest.trial.selected, 1);
  assert.equal(r.latest.hostBuckets.toolDefinitions.estimatedTokens, Math.ceil(actual.buckets.toolDefinitions.utf8Bytes/3));
  assert.doesNotMatch(JSON.stringify(r), /DO-NOT-EXPORT|热茶/);
});
