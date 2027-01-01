import {createHomeLedger} from "./ledger.mjs";
import {createHomeApi} from "./native-api.mjs";
import {test} from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
const A = {kind: "private", ownerId: "ownerA", sessionId: "lane1", ownerVerified: true};
const B = {...A, sessionId: "lane2"};
const C = {...A, ownerId: "ownerC"};
const t0 = 1_800_000_000_000;
const add = (db, s, title = "Walk to the park", kind = "wish") => db.write(s, {action: "add", title, kind}).item;

test("persistent scope, normalization, pause, archive then re-add, and stale writes", async() => {
  const root = await mkdtemp(join(tmpdir(), "home-ledger-test-"));
  let db = createHomeLedger({file: join(root, "home.sqlite"), now: () => t0});
  try {
    const a = add(db, A, " Ａ wish  ", "todo");
    assert.equal(db.write(A, {action: "add", title: "a  wish", kind: "wish"}).item.id, a.id);
    assert.notEqual(add(db, B, "A wish").id, a.id);
    assert.notEqual(add(db, C, "A wish").id, a.id);
    assert.equal(db.get(A).items.length, 1);
    const off = db.write(A, {action: "pause", paused: true, version: 0});
    assert.deepEqual(off, {paused: true, version: 1});
    assert.throws(() => db.write(A, {action: "plan", id: a.id, rev: 1, plannedAt: t0+1}), /paused/);
    db.close(); db = createHomeLedger({file: join(root, "home.sqlite"), now: () => t0});
    assert.equal(db.get(A).paused, true);
    assert.equal(db.get(B).paused, false);
    assert.throws(() => db.write(A, {action: "pause", paused: false, version: 0}), /revision-conflict/);
    db.write(A, {action: "pause", paused: false, version: 1});
    const archived = db.write(A, {action: "archive", id: a.id, rev: 1}).item;
    assert.equal(archived.status, "archived");
    assert.notEqual(add(db, A, "a wish").id, a.id);
    assert.throws(() => db.write(B, {action: "archive", id: a.id, rev: 1}), /not-found/);
    assert.throws(() => db.get({...A, kind: "group"}), /forbidden/);
  } finally {db.close(); await rm(root, {force: true, recursive: true});}
});

test("future/past plans do not become actual; only explicit manual receipt, atomically once", () => {
  let t = t0; const db = createHomeLedger({file: ":memory:", now: () => t});
  try {
    const item = add(db, A); const interest = add(db, A, "Jazz", "interest");
    assert.throws(() => db.write(A, {action: "plan", id: interest.id, rev: 1, plannedAt: t+1}), /invalid-state/);
    assert.throws(() => db.write(A, {action: "plan", id: item.id, rev: 1, plannedAt: t-1}), /bad-input/);
    const planned = db.write(A, {action: "plan", id: item.id, rev: 1, plannedAt: t+10}).item;
    t += 90;
    assert.equal(db.get(A).items.find(i => i.id === item.id).actual, null);
    assert.throws(() => db.write(A, {action: "complete", id: item.id, rev: planned.rev, description: "Walked today"}), /confirmation-required/);
    assert.throws(() => db.write(A, {action: "complete", id: item.id, rev: planned.rev, confirmed: true, description: "Walked today", source: "agent"}), /bad-input/);
    assert.throws(() => db.write(A, {action: "complete", id: item.id, rev: planned.rev, confirmed: true, description: "x".repeat(481)}), /bad-input/);
    const saved = db.write(A, {action: "complete", id: item.id, rev: planned.rev, confirmed: true, description: "Walked today"});
    assert.equal(saved.item.status, "completed");
    assert.equal(saved.actual.evidence, "owner_reported");
    assert.equal(saved.actual.reportedAt, t);
    assert.equal(saved.item.plannedAt, t0+10);
    assert.equal(db.get(A).items.find(i => i.id === item.id).actual.id, saved.actual.id);
    assert.throws(() => db.write(A, {action: "complete", id: item.id, rev: planned.rev, confirmed: true, description: "Walked today"}), /revision-conflict/);
    assert.throws(() => db.write(A, {action: "complete", id: item.id, rev: saved.item.rev, confirmed: true, description: "Walked today"}), /invalid-state/);
  } finally {db.close();}
});

test("queue caps and indexes, deterministic pagination for identical timestamp", () => {
  const db = createHomeLedger({file: ":memory:", now: () => t0});
  try {
    for (let i = 0; i<25; i++)add(db, A, "item "+i);
    assert.throws(() => add(db, A, "item 999"), /queue-full/);
    const all = [];
    let offset = 0;
    do {const r = db.get(A, {limit: 7, offset}); all.push(...r.items); offset = r.nextOffset;} while (offset !== null);
    assert.equal(new Set(all.map(x => x.id)).size, 25);
    assert.throws(() => add(db, A, "bad\u202e text"), /bad-input/);
  } finally {db.close();}
});

test("native-style real local HTTP: denied callers/scopes, stale scope, no read or write on invalid mutation", async() => {
  const db = createHomeLedger({file: ":memory:"});
  let flip = false, n = 0;
  const handler = createHomeApi({ledger: db, resolveOwnerSession: req => {
    if (req.headers.authorization !== "fixture-auth")return null;
    if (req.headers["test-scope"] === "group")return {...A, kind: "group"};
    return flip && ++n === 2 ? B : A;
  }});
  const server = createServer((req, res) => void handler(req, res, {}));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const u = `http://127.0.0.1:${server.address().port}/home`;
  const call = (op, headers = {}) => fetch(u, {method: "POST", headers: {"Content-Type": "application/json", authorization: "fixture-auth", ...headers}, body: typeof op === "string" ? op : JSON.stringify(op)});
  try {
    assert.equal((await call({action: "locate"}, {authorization: "x"})).status, 403);
    assert.equal((await call({action: "locate"}, {"test-scope": "group"})).status, 403);
    assert.equal((await call({action: "locate"}, {"content-type": "text/plain"})).status, 415);
    assert.equal((await call("{")).status, 400);
    assert.equal((await call(" ".repeat(9000))).status, 413);
    assert.deepEqual(await (await call({action: "locate"})).json(), {session: A.sessionId});
    assert.equal((await call({action: "add", session: B.sessionId, kind: "todo", title: "hello"})).status, 409);
    assert.equal((await call({action: "add", session: A.sessionId, ownerId: B.ownerId, kind: "todo", title: "hello"})).status, 400);
    flip = true;
    assert.equal((await call({action: "add", session: A.sessionId, kind: "todo", title: "hello"})).status, 409);
    flip = false;
    assert.deepEqual((await (await call({action: "read", session: A.sessionId})).json()).items, []);
    const res = await call({action: "add", session: A.sessionId, kind: "todo", title: "hello"});
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal((await res.json()).item.title, "hello");
  } finally {await new Promise(resolve => server.close(resolve)); db.close();}
});

test("a failure after receipt insertion rolls back both receipt and state; a second process-style connection sees the retry once", async() => {
  const {DatabaseSync} = await import("node:sqlite");
  const root = await mkdtemp(join(tmpdir(), "home-fault-test-"));
  const file = join(root, "home.sqlite");
  const db1 = createHomeLedger({file, now: () => t0}), db2 = createHomeLedger({file, now: () => t0});
  const fault = new DatabaseSync(file);
  try {
    const item = add(db1, A);
    assert.equal(db2.write(A, {action: "add", title: item.title, kind: "todo"}).item.id, item.id);
    fault.exec("CREATE TRIGGER expect_rollback BEFORE UPDATE ON home_item WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT,'synthetic write failure'); END;");
    const completion = {action: "complete", id: item.id, rev: item.rev, description: "manual fixture", confirmed: true};
    assert.throws(() => db1.write(A, completion), /synthetic write failure/);
    assert.equal(fault.prepare("SELECT count(*) AS n FROM home_receipt").get().n, 0);
    assert.equal(db2.get(A).items[0].status, "open");
    fault.exec("DROP TRIGGER expect_rollback;");
    db2.write(A, completion);
    assert.throws(() => db1.write(A, completion), /revision-conflict/);
    assert.equal(fault.prepare("SELECT count(*) AS n FROM home_receipt").get().n, 1);
  } finally {fault.close(); db1.close(); db2.close(); await rm(root, {force: true, recursive: true});}
});
