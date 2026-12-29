import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openBodyLedger, qqSavedRoomKey, readQQMeaningSources, readSavedQQ } from "./onebot-store.mjs";

const config = { account: "9001", url: "ws://127.0.0.1:19001" };
const key = qqSavedRoomKey(config, "private:9002");
const broken = '{"roomName":"不是正文",';
const display = { roomName: "纸船", nickname: "小舟", ranges: [[0, 1], [1, 2]] };

function archive(t, { legacy = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "qx-archive-"));
  const database = join(dir, "archive.sqlite");
  const db = new DatabaseSync(database);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.exec(`CREATE TABLE qq_receipts(account,kind,peer,id,status,receipt,updated,PRIMARY KEY(account,kind,peer,id));
    CREATE TABLE qq_bodies(binding,account,kind,peer,id,at,sender,text,answer,revision,
      ${legacy ? "" : "replyTo TEXT,media TEXT,display TEXT,"} PRIMARY KEY(account,kind,peer,id));`);
  const receipt = db.prepare("INSERT INTO qq_receipts VALUES(?,?,?,?,?,?,?)");
  const body = db.prepare(`INSERT INTO qq_bodies VALUES(?,?,?,?,?,?,?,?,?,?${legacy ? "" : ",?,?,?"})`);
  let at = 0;
  function add(id, text, metadata, { room = key, status = "observed", answerId = null, answer = null,
    context = null, replyTo = null, media = null } = {}) {
    const [binding, account, kind, peer] = room.split(":");
    receipt.run(account, kind, peer, id, status, answerId, ++at);
    body.run(binding, account, kind, peer, id, at, peer, text, answer, context,
      ...(legacy ? [] : [replyTo, media, metadata]));
  }
  return { db, database, add };
}

test("a truncated first display leaves both saved messages and their receipts intact", t => {
  const { database, add } = archive(t);
  add("17", "甲", broken, { status: "uncertain", answerId: "-80", answer: "前缀", context: "v1", media: "file" });
  add("18", "乙", JSON.stringify(display), { status: "sent", answerId: "-81,-82", answer: "好呀", replyTo: "17" });
  assert.deepEqual(readSavedQQ(database, key).savedRoom, { key, rows: [
    { id: "17", at: 1, sender: "9002", text: "甲", status: "uncertain", answerId: "-80", answer: "前缀",
      replyTo: null, media: "file" },
    { id: "18", at: 2, sender: "9002", text: "乙", status: "sent", answerId: "-81,-82", answer: "好呀",
      replyTo: "17", media: null, display },
  ] });
});

test("room listing tolerates a damaged latest display without borrowing a name from another room", t => {
  const { database, add } = archive(t);
  const other = qqSavedRoomKey(config, "private:9003");
  add("17", "甲", JSON.stringify({ roomName: "旧名" }));
  add("17", "乙", JSON.stringify(display), { room: other });
  add("18", "丙", broken);
  assert.deepEqual(readSavedQQ(database).archives.map(r => [r.key, r.name, r.count, r.at]), [
    [key, null, 2, 3], [other, "纸船", 1, 2],
  ]);
});

test("missing and non-object displays are omitted just like an absent display column", t => {
  const { database, add } = archive(t);
  const invalid = [null, "", "null", "true", "42", '"不是正文"', '[{"roomName":"不是房间"}]'];
  invalid.forEach((value, i) => add(String(i + 1), "正文", value));
  const rows = readSavedQQ(database, key).savedRoom.rows;
  assert.equal(rows.length, invalid.length);
  for (const row of rows) {
    assert.equal(Object.hasOwn(row, "display"), false);
    assert.equal(row.text, "正文");
  }
  assert.equal(readSavedQQ(database).archives[0].name, null);
});

test("history keeps context, receipt IDs and recall masking independent of display parsing", t => {
  const { db, database, add } = archive(t);
  add("17", "原文", broken, { status: "sent", answerId: "-81", answer: "答复", context: "v1" });
  add("18", "已撤回", broken, { status: "recalled", answerId: "-82", media: "file" });
  add("19", "仍可见", "[]", { status: "answer_recalled", answerId: "-83", media: "image" });
  add("20", "后文", JSON.stringify(display));
  const rows = openBodyLedger(db, config).read("private", "9002");
  assert.deepEqual(rows.map(r => [r.id, r.status, r.answerId, r.answer, r.context, r.media, r.display]), [
    ["17", "sent", "-81", "答复", "v1", null, undefined],
    ["18", "recalled", "-82", null, null, null, undefined],
    ["19", "answer_recalled", "-83", null, null, "image", undefined],
    ["20", "observed", null, null, null, null, display],
  ]);
  const saved = readSavedQQ(database, key).savedRoom.rows;
  assert.equal(saved[1].media, null);
  assert.deepEqual(saved, rows.map(({ context, ...row }) => row));
});

test("meaning sources and prior text stay scoped and exclude recalled, outbound and empty messages", t => {
  const { database, add } = archive(t);
  add("17", "  起点  ", broken);
  add("18", "已撤回", broken, { status: "recalled" });
  add("19", "原话", "null", { status: "answer_recalled" });
  add("life:1", "主动消息", broken);
  add("20", "", broken, { media: "image" });
  add("21", "其他绑定", broken, { room: qqSavedRoomKey({ ...config, url: "ws://127.0.0.1:19002" }, "private:9002") });
  add("22", "其他账号", broken, { room: qqSavedRoomKey({ ...config, account: "9004" }, "private:9002") });
  add("23", "同号群", broken, { room: qqSavedRoomKey(config, "group:9002") });
  add("24", "其他私聊", broken, { room: qqSavedRoomKey(config, "private:9003") });
  add("25", "后文", JSON.stringify(display));
  const ids = ["17", "18", "19", "life:1", "20", "21", "22", "23", "24", "25"];
  const before = readFileSync(database);
  assert.deepEqual(readQQMeaningSources(database, key, ids), [
    { id: "17", text: "起点", prior: [] },
    { id: "19", text: "原话", prior: ["起点"] },
    { id: "25", text: "后文", prior: ["起点", "原话"] },
  ]);
  assert.equal(readSavedQQ(database).archives.length, 5);
  assert.deepEqual(readSavedQQ(database, key).savedRoom.rows.map(r => r.id), ["17", "18", "19", "life:1", "20", "25"]);
  assert.deepEqual(readFileSync(database), before);
});

test("reading a legacy archive without optional columns does not migrate it", t => {
  const { database, add } = archive(t, { legacy: true });
  add("17", "旧文", null, { status: "sent", answer: "旧答", answerId: "-81" });
  const before = readFileSync(database);
  assert.equal(readSavedQQ(database).archives[0].name, null);
  assert.deepEqual(readSavedQQ(database, key).savedRoom.rows, [
    { id: "17", at: 1, sender: "9002", text: "旧文", status: "sent", answer: "旧答", answerId: "-81",
      media: null, replyTo: null },
  ]);
  assert.deepEqual(readQQMeaningSources(database, key, ["17"]), [{ id: "17", text: "旧文", prior: [] }]);
  assert.deepEqual(readFileSync(database), before);
});

test("a missing receipts table still raises a database error", t => {
  const { db, database, add } = archive(t);
  add("17", "甲", broken);
  db.exec("DROP TABLE qq_receipts");
  assert.throws(() => readSavedQQ(database, key), /no such table: qq_receipts/);
  assert.throws(() => readQQMeaningSources(database, key, ["17"]), /no such table: qq_receipts/);
});

test("receipt state hides stale answer data in both live and saved views without mutating storage", t => {
  const { db, database, add } = archive(t);
  for (const [id, status] of [["17", "recalled"], ["18", "answer_recalled"]]) {
    add(id, "原话", JSON.stringify(display), { status, answerId: "-81", answer: "残留", context: "v1", media: "image" });
  }
  const ledger = openBodyLedger(db, config);
  for (const rows of [ledger.read("private", "9002"), readSavedQQ(database, key).savedRoom.rows]) {
    assert.deepEqual(rows.map(r => r.media), [null, "image"]);
    for (const row of rows) {
      assert.equal(row.answer, null);
      assert.equal(row.context ?? null, null);
      assert.equal(row.answerId, "-81");
      assert.equal(row.display.roomName, display.roomName);
      assert.equal(row.display.ranges, undefined);
    }
  }
  assert.equal(db.prepare("SELECT count(*) n FROM qq_bodies WHERE answer='残留'").get().n, 2);
});
