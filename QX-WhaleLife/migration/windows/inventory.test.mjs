import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { mkdtemp, mkdir, writeFile, link, symlink, rm, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { inventory } from "./inventory.mjs";

const cli = fileURLToPath(new URL("./inventory.mjs", import.meta.url));
const add = (a, ...b) => path.join(a, ...b);
async function setup(t) {
  const root = await mkdtemp(add(os.tmpdir(), "千星 stage "));
  t.after(() => rm(root, {recursive: true, force: true}));
  return root;
}
function spec(root, sources) {return {format: "qx-inventory-source-list-v1", root, sources};}
const sample = observed_at => ({id: "never-echo-id", kind: "history", text: "NEVER_ECHO_PRIVATE_BODY", scope: "private", observed_at});
const run = (f, expected = 0) => {
  try {
    const value = JSON.parse(execFileSync(process.execPath, [cli, "--spec", f], {encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]}));
    assert.equal(expected, 0); return value;
  } catch (e) {if (expected === 0)throw e; assert.equal(e.status, expected); return JSON.parse(e.stdout);}
};

test("metadata-only JSONL, malformed records and private field names never printed", async t => {
  const root = await setup(t), doc = add(root, "entries.jsonl"), config = add(root, "operator.json");
  await writeFile(doc, JSON.stringify({...sample("2025-06-02T00:30:00+03:00"), "NEVER_ECHO_UNKNOWN_FIELD": 2})+"\r\n"+
     JSON.stringify(sample("2025-06-03T15:20:10Z"))+"\r\n"+'{"broken-DO_NOT_PRINT":\n'+"[]\n"+
     JSON.stringify(sample("2025-02-31T12:00:00Z"))+"\n"+JSON.stringify(sample(null)));
  await writeFile(config, JSON.stringify(spec(root, [{type: "diary", path: doc}])));
  const report = run(config), r = report.sources[0], encoded = JSON.stringify(report);
  assert.equal(r.records, 4); assert.equal(r.malformedRows, 2); assert.equal(r.unknownFieldOccurrences, 1);
  assert.equal(r.invalidObservedAt, 1); assert.equal(r.missingObservedAt, 1);
  assert.deepEqual(r.range, {firstUtcDate: "2025-06-01", lastUtcDate: "2025-06-03"});
  assert.equal(r.state, "partial"); assert.equal(report.valuesExported, false);
  assert.doesNotMatch(encoded, /NEVER_ECHO|DO_NOT_PRINT|entries\.jsonl|operator\.json/);
  assert.ok(report.missingSources.includes("dsh-world"));
});

test("identical paths and hardlinks never double-count; alias-kind mismatch explicit", async t => {
  const root = await setup(t), folder = add(root, "目录"), f = add(folder, "a.jsonl"), f2 = add(root, "B.jsonl");
  await mkdir(folder); await writeFile(f, JSON.stringify(sample(null)));
  await link(f, f2);
  const report = await inventory(spec(root, [
    {type: "diary", path: folder}, {type: "diary", path: folder}, {type: "note", path: f2}, {type: "diary", path: f},
  ]));
  assert.equal(report.filesUnique, 1); assert.deepEqual(report.sources.map(r => r.records), [1, 0, 0, 0]);
  assert.deepEqual(report.sources[1].aliasedSources, [1]); assert.equal(report.sources[1].state, "alias");
  assert.equal(report.sources[2].blockers["alias-declared-under-other-type"], 1);
});

test("linked directory/source and unsupported artifacts are classified, not followed", async t => {
  const root = await setup(t), folder = add(root, "staging"), secret = add(root, "unread.jsonl"), join = add(folder, "link.jsonl");
  await mkdir(folder); await writeFile(secret, JSON.stringify(sample(null)));
  try {await symlink(secret, join);} catch (e) {if (process.platform === "win32" && e.code === "EPERM") {t.skip("creating a privileged Windows symbolic link requires permission"); return;}throw e;}
  await writeFile(add(folder, "cache.sqlite"), "DO_NOT_READ_SQLITE");
  await writeFile(add(folder, "paper.md"), "# Never decode HTML, archives or markdown in inventory");
  const result = await inventory(spec(root, [{type: "dsh-world", path: folder}, {type: "horon", path: "C:\\Horon\\real.sqlite"}]));
  const a = result.sources[0]; assert.equal(a.records, 0); assert.equal(a.blockers["linked-path-refused"], 1);
  assert.equal(a.blockers["database-not-opened"], 1); assert.equal(a.blockers["unsupported-structure-not-read"], 1);
  assert.equal(result.sources[1].blockers["horon-official-interface-required"], 1); assert.equal(result.sources[1].files, 0);
  assert.equal(await readFile(secret, "utf8"), JSON.stringify(sample(null)));
});

test("an unstaged target, cache, unknown JSON shape, and nonexistent source are distinct blockers", async t => {
  const root = await setup(t), json = add(root, "structured.json"), cache = add(root, "custom.faiss");
  await writeFile(json, JSON.stringify({records: [sample(null)], "DO_NOT_EMIT_META_KEY": 1}));
  await writeFile(cache, "vector mock");
  const result = await inventory(spec(root, [
    {type: "hard-fact", path: json},
    {type: "custom-index", path: cache},
    {type: "chat-archive", path: os.tmpdir()},
    {type: "recognition", path: add(root, "missing.json")},
  ]));
  assert.equal(result.sources[0].blockers["json-shape-required"], 1);
  assert.equal(result.sources[1].blockers["custom-index-cache-not-read"], 1);
  assert.equal(result.sources[2].blockers["outside-staging-or-protected-path"], 1);
  assert.equal(result.sources[3].blockers["missing-source"], 1);
  const allowed = await inventory(spec(root, [{type: "hard-fact", path: json, shape: "records-envelope"}]));
  assert.equal(allowed.sources[0].records, 1);
  assert.equal(allowed.sources[0].unknownFieldOccurrences, 1);
  assert.doesNotMatch(JSON.stringify(allowed), /DO_NOT_EMIT/);
});

test("malformed or unexpected specification produces redacted error", async t => {
  const root = await setup(t), cfg = add(root, "spec.json");
  await writeFile(cfg, "not json SENSITIVE_INVALID");
  assert.deepEqual(run(cfg, 2), {format: "qx-redacted-inventory-v1", mode: "read-only", ok: false, blocker: "invalid-spec-json"});
});

test("known installed and private roots are refused even if declared as staging", async t => {
  const root = await setup(t);
  for (const name of ["0DSH-Official", "0QX-WhaleLife-Trial", "native-life", ".horon", "whalelife-pinned", "qx-workspace"]) {
    const nested = add(root, name); await mkdir(nested);
    await assert.rejects(inventory(spec(nested, [])), {reason: "protected-or-drive-root"});
  }
});
