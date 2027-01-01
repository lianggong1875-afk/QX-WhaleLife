import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {openTools} from "./index.mjs";
import {queryMemeWiki} from "./memewiki.mjs";
const a = {kind: "private", id: "a"}, b = {kind: "private", id: "b"};
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "qx-terms-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const path = join(dir, "合成 词库.db"), db = new DatabaseSync(path);
  db.exec("CREATE TABLE memes(title TEXT,aliases TEXT,summary TEXT,origin TEXT,privateData TEXT)");
  const put = db.prepare("INSERT INTO memes VALUES(?,?,?,?,'NOT_IN_EXPORT')");
  put.run("番茄开花", "合成梗,TEST", "🌱 本机词条", null);
  put.run("番茄", null, "", "合成来源");
  put.run("番茄", null, "重复行不应挤掉第三条", null);
  put.run("番茄种植", null, "合成二", null);
  db.close();
  return {dir, path};
}
test("authorized MemeWiki SQLite query matches title, alias, ignored extra columns, never changes the file", t => {
  const {path, dir} = fixture(t), bytes = readFileSync(path);
  assert.throws(() => queryMemeWiki(path, {query: "番茄"}), /permission/);
  const query = value => queryMemeWiki(path, {authorized: true, query: value});
  assert.equal(query("番茄").records[0].definition, "合成来源");
  assert.equal(query("番茄").records.length, 3);
  assert.equal(query("Ｔｅｓｔ").records[0].term, "番茄开花");
  assert.equal(query("%").records.length, 0);
  const cli = spawnSync(process.execPath, [fileURLToPath(new URL("./memewiki.mjs", import.meta.url)), path, "--authorized-local-only"], {input: "合成梗\n", encoding: "utf8"});
  assert.equal(cli.status, 0); assert.doesNotMatch(cli.stdout, /NOT_IN_EXPORT/u);
  const store = openTools(":memory:");
  try {
    const pack = store.parseLocalTermPack(cli.stdout), review = store.previewTermPack(a, pack);
    assert.deepEqual(store.importTermPack(a, {pack, fingerprint: review.fingerprint, confirmed: true}), {added: 1, kept: 0});
    assert.equal(store.lookup(a, {query: "TEST"})[0].trust, "reference-only");
    assert.equal(store.lookup(b, {query: "TEST"}).length, 0);
  } finally {store.close();}
  assert.deepEqual(readFileSync(path), bytes); assert.equal(readdirSync(dir).length, 1);
});
test("live or schema-mismatched dictionary is refused without reading a view or silently copying a database", t => {
  const {dir, path} = fixture(t), opt = {query: "番茄", authorized: true};
  const view = join(dir, "unsupported.db"), db = new DatabaseSync(view);
  db.exec("CREATE VIEW memes AS SELECT 'A' title,'' aliases,'B' summary,'' origin"); db.close();
  assert.throws(() => queryMemeWiki(view, opt), /schema/);
  writeFileSync(path+"-wal", "");
  assert.throws(() => queryMemeWiki(path, opt), /static/);
  assert.throws(() => queryMemeWiki("m.db", opt), /absolute/);
});
test("JSON arrays, plain dictionaries and TSV share the original transaction and approval semantics", () => {
  const store = openTools(":memory:");
  try {
    for (const text of ['{"节气":"短释义"}', '[{"title":"白云","summary":"合成释义","aliases":"别称,测试名"}]',
      "词条\t释义\t来源\t别名\r\n橘子\t水果\t自写\t橘，橙"]) {
      const pack = store.parseLocalTermPack(text), p = store.previewTermPack(a, pack);
      assert.throws(() => store.importTermPack(b, {pack, fingerprint: p.fingerprint, confirmed: true}));
      assert.equal(store.importTermPack(a, {pack, fingerprint: p.fingerprint, confirmed: true}).added, 1);
    }
    assert.equal(store.lookup(a, {query: "测试名"})[0].term, "白云");
    assert.equal(store.lookup(a, {query: "橙"})[0].term, "橘子");
    assert.throws(() => store.parseLocalTermPack('{"api_key":"credential"}'));
    assert.throws(() => store.previewTermPack(a, store.parseLocalTermPack('{"schema":"other","records":[]}')));
  } finally {store.close();}
});

test("per-session switches survive a restart, block methods and hide old results without deleting records", t => {
  const dir = mkdtempSync(join(tmpdir(), "qx-options-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const path = join(dir, "tools.sqlite");
  let store = openTools(path);
  try {
    store.putTerms(a, [{term: "银杏", definition: "合成", source: "自编"}]);
    store.recordReading(a, {videoId: "BV1xx411c7mD", title: "示例", material: "title"});
    const initial = store.switches(a);
    assert.equal(store.configure(a, {...initial, meme: false}).revision, 1);
    assert.throws(() => store.configure(a, initial), /变化/);
    assert.throws(() => store.lookup(a, {query: "银杏"}), /停用/);
    assert.equal(store.snapshot(a).readings.length, 1);
    store.configure(a, {...store.switches(a), bili: false, novel: false});
    store.close(); store = openTools(path);
    assert.deepEqual(store.switches(b), initial);
    assert.equal(store.snapshot(a).termsCount, 0);
    assert.equal(store.snapshot(a).readings.length, 0);
    assert.throws(() => store.recordReading(a, {}), /停用/);
    assert.throws(() => store.readArt(a, "preview"), /停用/);
    store.configure(a, {...initial, revision: 2});
    assert.equal(store.lookup(a, {query: "银杏"}).length, 1);
    assert.equal(store.snapshot(a).readings.length, 1);
  } finally {store.close();}
});
