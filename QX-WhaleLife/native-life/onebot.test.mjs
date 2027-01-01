import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import { once } from "node:events";
import {mkdtemp, rm} from "node:fs/promises";
import {createRequire} from "node:module";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {mountQQ, messageEvent, parseQQConfig, qqBubbles, qqSavedRoomKey, qqVisibleText, readSavedQQ} from "./onebot.mjs";

const hostRoot = process.env.WHALELIFE_ROOT ?? resolve("../wl-validation/upstream");
const WebSocket = createRequire(join(hostRoot, "package.json"))("ws");
const token = "fixture-only-token-67";
function opts(url, overrides = {}) {
  return {enabled: true, mode: "reply", confirmIsolatedTestAccount: true, confirmFixedAccountEndpoint: true, url, account: "99", accessToken: token,
    allowPrivate: ["101"], groups: [{id: "222", mode: "mention"}, {id: "333", mode: "listen"}], ...overrides};
}
function msg(v = {}) {
  return {post_type: "message", message_type: "group", self_id: 99, user_id: 101, group_id: 222, message_id: -53,
    message: [{type: "at", data: {qq: "99"}}, {type: "text", data: {text: "QQ_CANARY"}}], ...v};
}
async function until(callback) {
  const stop = Date.now()+10000;
  for (;;) {const v = await callback(); if (v)return v; if (Date.now()>stop)throw Error("test wait timed out"); await delay(20);}
}
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "qx-onebot-"));
  let app;
  let ws;
  let realAccount = 99;
  let withhold = false;
  let onSend;
  const calls = [], credentials = [];
  const server = new WebSocket.Server({host: "127.0.0.1", port: 0});
  await once(server, "listening");
  t.after(async() => {
    await app?.close();
    for (const p of server.clients)p.terminate();
    await new Promise(r => server.close(r));
    await rm(root, {recursive: true, force: true});
  });
  server.on("connection", (s, req) => {
    ws = s; credentials.push(req.headers.authorization);
    s.on("message", raw => {
      const v = JSON.parse(raw.toString());
      calls.push(v);
      const state = { get_login_info: { user_id: realAccount }, get_status: { online: true, good: true } }[v.action];
      if (state) {
        s.send(JSON.stringify({ echo: v.echo, status: "ok", retcode: 0, data: state }));
        return;
      }
      onSend?.(v, s);
      if (!withhold)s.send(JSON.stringify({echo: v.echo, status: "ok", retcode: 0, data: {message_id: String(770 + calls.length)}}));
    });
  });
  return {
    root, url: "ws://127.0.0.1:"+server.address().port,
    set app(value) {app = value;}, calls, credentials,
    set realAccount(value) {realAccount = value;}, set withhold(value) {withhold = value;}, set onSend(fn) {onSend = fn;},
    emit: event => ws.send(JSON.stringify(event)),
    drop: () => ws.terminate(),
  };
}
test("a late QQ send acknowledgement remains valid after the shorter probe deadline", async t => {
  const f = await fixture(t), config = parseQQConfig(opts(f.url));
  f.withhold = true;
  f.onSend = (request, socket) => {
    setTimeout(() => socket.send(JSON.stringify({
      echo: request.echo, status: "ok", retcode: 0, data: { message_id: 1337 },
    })), 600);
  };
  const client = mountQQ({
    WebSocket, config, database: join(f.root, "late-ack.sqlite"),
    timeout: 300, deliveryTimeout: 1800,
    runTurn: () => ({ status: "generated", text: "late acknowledgement" }),
  });
  f.app = client;
  await until(() => client.status().state === "ready");
  f.emit(msg({ message_id: 405 }));
  await until(() => client.status().counts.sent === 1);
  assert.equal(client.status().counts.uncertain ?? 0, 0);
  assert.equal(f.calls.filter(call => call.action === "send_group_msg").length, 1);
});

const sendAck = (echo, message_id, self_id) => ({
  echo, status: 'ok', retcode: 0, data: { message_id }, ...(self_id !== undefined && { self_id }),
});

test('a matching echo from another account cannot confirm a send or allow replay after restart', async t => {
  const f = await fixture(t), config = { ...parseQQConfig(opts(f.url)), ownerOnly: true };
  const revoked = [];
  f.withhold = true;
  f.onSend = ({ echo }) => f.emit(sendAck(echo, 1401, 100));
  const setup = { WebSocket, config, database: join(f.root, 'wrong-ack.sqlite'),
    onRevoked: reason => revoked.push(reason), runTurn: assert.fail };
  let client = mountQQ(setup);
  f.app = { close: () => client.close() };
  const send = () => client.ownerTarget().send('wrong-ack', '测试消息', 'fixture', () => true);
  await until(() => client.status().state === 'ready');
  assert.equal(await send(), 'unknown');
  assert.equal(client.status().state, 'account-mismatch');
  assert.deepEqual(revoked, ['account-mismatch']);
  assert.deepEqual(client.status().counts, { uncertain: 1 });
  client.close();
  client = mountQQ(setup);
  await until(() => client.status().state === 'ready');
  assert.equal(await send(), 'unknown');
  assert.deepEqual(client.status().counts, { uncertain: 1 });
  assert.equal(f.calls.filter(call => call.action === 'send_private_msg').length, 1);
});

test('missing self_id is valid and duplicate or timed-out echoes cannot affect the next send', async t => {
  const f = await fixture(t), config = parseQQConfig(opts(f.url));
  const echoes = [];
  f.withhold = true;
  f.onSend = ({ echo }) => {
    echoes.push(echo);
    if (echoes.length === 1) f.emit(sendAck(echo, 1411));
    if (echoes.length === 3) {
      f.emit(sendAck(echoes[0], 1412, 100)); // Duplicate after success.
      f.emit(sendAck(echoes[1], 1413, 100)); // Late after timeout.
      f.emit(sendAck(echoes[1], 1414, 99));
      f.emit(sendAck(echo, 1415, '99'));
    }
  };
  const client = mountQQ({ WebSocket, config, database: join(f.root, 'late-echo.sqlite'),
    keepHistory: true, deliveryTimeout: 200, runTurn: () => ({ status: 'generated', text: '测试回复' }) });
  f.app = client;
  await until(() => client.status().state === 'ready');
  for (const id of [411, 412, 412, 413]) f.emit(msg({ message_id: id }));
  await until(() => echoes.length === 3 && client.status().activeTurns === 0);
  assert.equal(client.status().state, 'ready');
  assert.deepEqual(client.status().counts, { sent: 2, uncertain: 1 });
  assert.deepEqual(client.history('group', '222').map(row => [row.id, row.answerId]), [
    ['411', '1411'], ['412', null], ['413', '1415'],
  ]);
});

test('after reconnect only the current socket and current echo can acknowledge a send', async t => {
  const f = await fixture(t), config = parseQQConfig(opts(f.url));
  const sockets = [], echoes = [];
  class TrackedSocket extends WebSocket {
    constructor(...args) { super(...args); sockets.push(this); }
  }
  f.withhold = true;
  f.onSend = ({ echo }) => echoes.push(echo);
  const client = mountQQ({ WebSocket: TrackedSocket, config, database: join(f.root, 'old-socket.sqlite'),
    keepHistory: true, reconnectDelay: 30, runTurn: () => ({ status: 'generated', text: '测试回复' }) });
  f.app = client;
  await until(() => client.status().state === 'ready');
  f.emit(msg({ message_id: 421 }));
  await until(() => echoes.length === 1);
  f.drop();
  await until(() => sockets.length === 2 && client.status().state === 'ready');
  f.emit(msg({ message_id: 421 }));
  f.emit(msg({ message_id: 422 }));
  await until(() => echoes.length === 2);
  // Simulate callbacks queued on the closed socket, even with the new request's echo.
  for (const ack of [sendAck(echoes[0], 1421, 99), sendAck(echoes[1], 1422, 100), sendAck(echoes[1], 1423, 99)]) {
    sockets[0].emit('message', Buffer.from(JSON.stringify(ack)), false);
  }
  f.emit(sendAck(echoes[0], 1424, 100));
  f.emit(sendAck(echoes[1], 1425, 99));
  await until(() => client.status().activeTurns === 0);
  assert.equal(client.status().state, 'ready');
  assert.deepEqual(client.status().counts, { uncertain: 1, sent: 1 });
  assert.deepEqual(client.history('group', '222').map(row => [row.id, row.answerId]), [
    ['421', null], ['422', '1425'],
  ]);
  assert.equal(echoes.length, 2);
});

test("QQ configuration and channel scope fail closed; visible text is not trusted mention metadata", () => {
  assert.throws(() => parseQQConfig(opts("ws://example.invalid:1234")), /loopback/);
  assert.throws(() => parseQQConfig(opts("ws://127.0.0.1:1234", {confirmIsolatedTestAccount: false})), /acknowledgement/);
  assert.throws(() => parseQQConfig(opts("ws://127.0.0.1:1234", {modelMode: "configured"})), /model data transfer/);
  assert.throws(() => parseQQConfig(opts("ws://127.0.0.1:1234", {groups: [{id: "1", mode: "other"}]})), /scope/);
  assert.equal(parseQQConfig({enabled: false}), null);
  const c = parseQQConfig(opts("ws://127.0.0.1:1234"));
  assert.equal(messageEvent(msg({user_id: 99}), c), null);
  assert.equal(messageEvent(msg({group_id: 777}), c), null);
  assert.equal(messageEvent(msg({user_id: 9007199254740994}), c), null);
  assert.equal(messageEvent(msg({message: [{type: "text", data: {text: "[CQ:at,qq=99] @99"}}]}), c).shouldReply, false);
  assert.equal(messageEvent(msg({group_id: 333}), c).shouldReply, false);
  assert.equal(messageEvent(msg(), c).shouldReply, true);
  assert.equal(messageEvent(msg({message_type: "private", user_id: 109}), c), null);
});
test("incoming QQ references come only from a single structured reply ID, not visible or forwarded text", () => {
  const config = parseQQConfig(opts("ws://127.0.0.1:1234"));
  const text = { type: "text", data: { text: "[CQ:reply,id=88] 嗯" } };
  const quote = { type: "reply", data: { id: "-9007199254740993", text: "FORGED_QUOTE" } };
  const parse = (...segments) => messageEvent(msg({ message: [...segments, text] }), config);
  assert.equal(parse(quote).replyTo, "-9007199254740993");
  assert.equal(parse(quote).text, text.data.text);
  assert.equal(parse().replyTo, null);
  assert.equal(parse({ type: "reply", data: { id: "unknown" } }).replyTo, null);
  assert.equal(parse(quote, { type: "reply", data: { id: "88" } }).replyTo, null);
});

test("pure and mixed QQ attachments are typed receipts, not owner text or reply triggers", () => {
  const config = { ...parseQQConfig(opts("ws://127.0.0.1:1234")), ownerOnly: true };
  const image = { type: "image", data: { url: "https://media.example.invalid/SYNTHETIC_IMAGE" } };
  const file = { type: "file", data: { file: "SYNTHETIC_FILE", path: "/fixture/discard", file_id: "fixture-id" } };
  const at = { type: "at", data: { qq: "99" } };
  const group = (...message) => messageEvent(msg({ message }), config);
  const privateFile = messageEvent(msg({ group_id: undefined, message_type: "private", sub_type: "friend", message: [file] }), config);
  assert.deepEqual([group(at, image)?.text, group(at, image)?.media, group(at, image)?.shouldReply], ["", "image", false]);
  assert.deepEqual([privateFile.text, privateFile.media, privateFile.shouldReply], ["", "file", false]);
  const mixed = group(at, file, { type: "text", data: { text: "看照片" } }, image, image);
  assert.deepEqual([mixed.text, mixed.media, mixed.shouldReply], ["看照片", "image,file", true]);
  assert.doesNotMatch(JSON.stringify([mixed, privateFile]), /SYNTHETIC_|fixture-id|\/fixture\/discard/);
  assert.equal(group({ type: "forward", data: { content: [image, file] } }), null);
  assert.equal(group(at, { type: "text", data: { text: "字".repeat(4001) } }, image), null);
  assert.equal(messageEvent(msg({ group_id: 777, message: [image] }), config), null);
  assert.equal(messageEvent(msg({ post_type: "notice", notice_type: "group_upload", file: file.data }), config), null);
});

test("media receipts share QQ dedupe, scoped quotes, retention and withdrawal without starting a turn", async t => {
  const f = await fixture(t), config = parseQQConfig(opts(f.url));
  const database = join(f.root, "media.sqlite");
  const client = mountQQ({ WebSocket, config, database, keepHistory: true, runTurn: assert.fail });
  f.app = client;
  await until(() => client.status().state === "ready");
  const image = { type: "image", data: { url: "https://media.example.invalid/SYNTHETIC_IMAGE" } };
  const file = { type: "file", data: { file: "SYNTHETIC_FILE", path: "/fixture/discard" } };
  const at = { type: "at", data: { qq: "99" } };
  for (const group_id of [222, 222, 333]) {
    f.emit(msg({ group_id, message_id: 42, message: [at, group_id === 222 ? image : file] }));
  }
  const target = { type: "reply", data: { id: 42 } };
  f.emit(msg({ group_id: 222, message_id: 43, message: [target, file] }));
  await until(() => client.status().counts.observed === 3);
  const key = qqSavedRoomKey(config, "group:222"), saved = () => readSavedQQ(database, key).savedRoom.rows;
  assert.deepEqual(client.history("group", "222").map(row => [row.id, row.text, row.media, row.replyTo]), [
    ["42", "", "image", null], ["43", "", "file", "42"],
  ]);
  assert.deepEqual(client.history("group", "333").map(row => row.media), ["file"]);
  assert.deepEqual(saved().map(row => row.media), ["image", "file"]);
  assert.doesNotMatch(JSON.stringify(saved()), /SYNTHETIC_|fixture\/discard/);
  f.emit({ post_type: "notice", notice_type: "group_recall", self_id: 99, user_id: 101, group_id: 222, message_id: 42 });
  await until(() => client.status().counts.recalled === 1);
  assert.equal(saved()[0].status, "recalled");
  assert.equal(saved()[0].media, null);
  assert.equal(client.history("group", "333")[0].media, "file");
  assert.deepEqual(f.calls.map(call => call.action), ["get_login_info"]);
});

test("older QQ archive stays readable without writing; resumed retention adds scoped reply and media fields", async t => {
  const f = await fixture(t), config = parseQQConfig(opts(f.url));
  const database = join(f.root, "qq.sqlite"), key = qqSavedRoomKey(config, "group:222");
  const db = new DatabaseSync(database);
  db.exec(`CREATE TABLE qq_receipts(account,kind,peer,id,status,receipt,updated,PRIMARY KEY(account,kind,peer,id));
    CREATE TABLE qq_bodies(binding,account,kind,peer,id,at,sender,text,answer,revision,
      PRIMARY KEY(account,kind,peer,id));`);
  db.prepare("INSERT INTO qq_receipts VALUES(?,?,?,?,?,?,?)").run("99", "group", "222", "10", "sent", "-18", 1);
  db.prepare("INSERT INTO qq_bodies VALUES(?,?,?,?,?,?,?,?,?,?)").run(key.split(":")[0], "99", "group", "222",
    "10", 1, "101", "OLD_GROUP_SOURCE", "OLD_CONFIRMED_ANSWER", null);
  const old = readSavedQQ(database, key).savedRoom.rows[0];
  assert.equal(old.answerId, "-18");
  assert.equal(old.media, null);
  assert.equal(db.prepare("SELECT count(*) AS n FROM pragma_table_info('qq_bodies') WHERE name IN ('replyTo','media')")
    .get().n, 0);
  db.close();

  const client = mountQQ({ WebSocket, config, database, keepHistory: true, runTurn: assert.fail });
  f.app = client;
  await until(() => client.status().state === "ready");
  for (const group_id of [222, 333]) {
    f.emit(msg({ group_id, message_id: 20, message: [{ type: "reply", data: { id: -18, text: "FORGED_QUOTE" } },
      { type: "text", data: { text: "收到" } }] }));
  }
  await until(() => client.status().counts.observed === 2);
  const ownRoom = client.history("group", "222"), otherRoom = client.history("group", "333");
  assert.deepEqual(ownRoom.map(r => [r.id, r.answerId, r.replyTo]), [["10", "-18", null], ["20", null, "-18"]]);
  assert.deepEqual(otherRoom.map(r => r.text), ["收到"]);
  assert.doesNotMatch(JSON.stringify([ownRoom, otherRoom]), /FORGED_QUOTE/);
  assert.deepEqual(f.calls.map(call => call.action), ["get_login_info"]);
  const saved = readSavedQQ(database, key).savedRoom;
  assert.equal(saved.rows[1].replyTo, "-18");
  assert.equal(saved.rows[0].answerId, "-18");
  const recall = (group_id, message_id) => f.emit({ post_type: "notice", notice_type: "group_recall",
    self_id: 99, user_id: 101, group_id, message_id });
  recall(333, 20); // Same inbound ID exists in 222. Its row must remain untouched.
  const archiveDb = new DatabaseSync(database);
  try {
    archiveDb.exec("UPDATE qq_bodies SET display='{',revision='stale' WHERE id='10'");
    recall(222, -18); // Withdrawing a sent answer must not withdraw the original incoming message.
    await until(() => client.status().counts.answer_recalled === 1);
    assert.equal(client.history("group", "333")[0].status, "recalled");
    assert.deepEqual(client.history("group", "222").map(r => r.status), ["answer_recalled", "observed"]);
    const original = readSavedQQ(database, key).savedRoom.rows[0];
    assert.equal(original.text, "OLD_GROUP_SOURCE");
    assert.equal(archiveDb.prepare("SELECT count(*) n FROM qq_bodies WHERE id='10' AND answer IS NULL " +
      "AND revision IS NULL AND display IS NULL").get().n, 1);
    assert.equal(original.answer, null, "even a previous program reading qq_bodies cannot recover the withdrawn answer");
  } finally { archiveDb.close(); }
  recall(222, 10);
  await until(() => client.history("group", "222")[0].status === "recalled");
  recall(222, -18);
  f.emit(msg({ group_id: 222, message_id: 21, message: [{ type: "text", data: { text: "收尾" } }] }));
  await until(() => client.history("group", "222").length === 3);
  assert.equal(client.history("group", "222")[0].status, "recalled", "later answer notices cannot reveal a withdrawn incoming body");
});
test("shared OneBot transport replies once per addressed room with the original quote", { timeout: 25000 }, async t => {
  const f = await fixture(t);
  const turns = [];
  const client = mountQQ({
    WebSocket,
    config: parseQQConfig(opts(f.url)),
    database: join(f.root, "qq-test.sqlite"),
    async runTurn({ kind, peer, message, text }, account) {
      turns.push({ account, kind, peer, message, text });
      return { status: "generated", text: "fixture: " + text };
    },
  });
  f.app = { close: () => client.close() };
  await until(() => client.status().state === "ready");
  assert.deepEqual(f.credentials, ["Bearer " + token]);

  f.emit(msg({ message_id: 1, group_id: 333 }));
  f.emit(msg({ message_id: 2, message: [{ type: "text", data: { text: "[CQ:at,qq=99] @99" } }] }));
  f.emit(msg({ message_id: 3, group_id: 444 }));
  f.emit(msg({ message_id: 4, message_type: "private", user_id: 109 }));
  f.emit(msg());
  f.emit(msg());
  // OneBot IDs can be equal across separate conversation scopes.
  const privateMessage = msg({
    message_type: "private", sub_type: "friend", group_id: undefined,
    message: [{ type: "text", data: { text: "PRIVATE_CANARY" } }],
  });
  f.emit(privateMessage);
  f.emit(privateMessage);

  await until(() => client.status().counts.sent === 2);
  assert.deepEqual(client.status().counts, { observed: 2, sent: 2 });
  assert.deepEqual(turns.sort((a, b) => a.kind.localeCompare(b.kind)), [
    { account: "99", kind: "group", peer: "222", message: "-53", text: "QQ_CANARY" },
    { account: "99", kind: "private", peer: "101", message: "-53", text: "PRIVATE_CANARY" },
  ]);
  const replies = f.calls.filter(call => call.action.startsWith("send_"));
  assert.equal(replies.length, 2);
  const group = replies.find(call => call.action === "send_group_msg").params;
  const privateReply = replies.find(call => call.action === "send_private_msg").params;
  assert.equal(group.group_id, 222);
  assert.equal(privateReply.user_id, 101);
  assert.deepEqual(group.message, [
    { type: "reply", data: { id: "-53" } },
    { type: "text", data: { text: "fixture: QQ_CANARY" } },
  ]);
  assert.deepEqual(privateReply.message, [
    { type: "reply", data: { id: "-53" } },
    { type: "text", data: { text: "fixture: PRIVATE_CANARY" } },
  ]);
});

test("outcome unknown persists and cannot be replayed on reconnect or restart", {timeout: 20000}, async t => {
  const f = await fixture(t), config = parseQQConfig(opts(f.url));
  f.withhold = true;
  const args = {WebSocket, config, database: join(f.root, "qq-test.sqlite"), timeout: 250, reconnectDelay: 30,
    runTurn: async() => ({status: "generated", text: "fixture answer"})};
  let client = mountQQ(args);
  f.app = {close: () => client.close()};
  await until(() => client.status().state === "ready");
  f.emit(msg());
  await until(() => f.calls.some(x => x.action === "send_group_msg"));
  f.drop();
  await until(() => f.credentials.length >= 2 && client.status().state === "ready" && client.status().counts.uncertain === 1);
  assert.equal(client.status().counts.uncertain, 1);
  f.emit(msg());
  await delay(50);
  client.close();
  client = mountQQ(args);
  await until(() => client.status().state === "ready");
  f.emit(msg());
  await delay(70);
  assert.equal(client.status().counts.uncertain, 1);
  assert.equal(f.calls.filter(x => x.action === "send_group_msg").length, 1);
});
test("wrong account and observe mode never generate or submit a reply", {timeout: 15000}, async t => {
  const f = await fixture(t);
  f.realAccount = 123;
  const database = join(f.root, "qq-test.sqlite");
  let calls = 0;
  const runTurn = async() => {calls++; return {status: "generated", text: "no"};};
  let client = mountQQ({WebSocket, config: parseQQConfig(opts(f.url)), database, runTurn});
  f.app = {close: () => client.close()};
  await until(() => client.status().state === "account-mismatch");
  assert.equal(calls, 0);
  client.close();
  f.realAccount = 99;
  client = mountQQ({WebSocket, config: parseQQConfig(opts(f.url, {mode: "observe", confirmIsolatedTestAccount: false})), database, runTurn});
  await until(() => client.status().state === "ready");
  f.emit(msg());
  await until(() => client.status().counts.observed === 1);
  assert.equal(calls, 0);
  assert.equal(f.calls.filter(x => x.action.startsWith("send_")).length, 0);
});

test("same-socket account drift during generation prevents external send", {timeout: 15000}, async t => {
  const f = await fixture(t);
  let release, created = false;
  const runTurn = () => {created = true; return new Promise(yes => {release = yes;});};
  const client = mountQQ({WebSocket, config: parseQQConfig(opts(f.url)), database: join(f.root, "qq.sqlite"), runTurn});
  f.app = {close: () => client.close()};
  await until(() => client.status().state === "ready");
  f.emit(msg());
  await until(() => created);
  f.realAccount = 100;
  release({status: "generated", text: "old account reply"});
  await until(() => client.status().state === "account-mismatch" && client.status().counts.not_sent === 1);
  assert.equal(f.calls.filter(x => x.action.startsWith("send_")).length, 0);
});

test('QQ splits paragraphs, preserves emoji and links, and bounds burst size', () => {
  assert.deepEqual(qqBubbles('回来了呀'), ['回来了呀']);
  const emoji = '👩🏽‍💻';
  const text = emoji.repeat(87);
  assert.deepEqual(qqBubbles(text), [emoji.repeat(44), emoji.repeat(43)]);
  const url = 'https://example.com/' + 'a'.repeat(150);
  assert.ok(qqBubbles('开头'.repeat(30) + url + '。后面'.repeat(40)).some(part => part.includes(url)));
  const long = '今天一起吃饭。'.repeat(350);
  const chunks = qqBubbles(long);
  assert.ok(chunks.length > 1 && chunks.length <= 6);
  assert.equal(chunks.join(''), long);
});

test('QQ keeps closing punctuation with the sentence and avoids peeling off a short opener', () => {
  const quote = '我在巷口看到一只猫，冲我歪了歪脑袋，像是在问我“就这？”';
  const rest = '，我又摸出一根小鱼干' + '它才满意'.repeat(11);
  const bubbles = qqBubbles(quote + rest);
  assert.equal(bubbles.join(''), quote + rest);
  assert.ok(bubbles[0].endsWith('？”，'));
  const opener = '对了，差点忘记和你讲了。';
  const first = '花盆里的种子终于发芽了。'.repeat(3);
  const last = '明天拍给你看。'.repeat(6);
  assert.deepEqual(qqBubbles(opener + '\n' + first + last), [opener + '\n' + first, last]);
});

const multiBubbleReply = ['今天开花了。'.repeat(7), '我还想跟你说。'.repeat(6), '明天接着画。'.repeat(7)];
const ownerMessage = (message_id) => msg({ message_id, message_type: 'private', group_id: undefined,
  message: [{ type: 'text', data: { text: '后来呢' } }] });

for (const change of ['account-mismatch', 'local-config-changed', 'recall']) {
  test('QQ stops remaining bubbles after ' + change, async t => {
    const f = await fixture(t);
    const frames = [];
    let localCurrent = true;
    const database = join(f.root, 'bubbles.sqlite'), config = parseQQConfig(opts(f.url));
    const client = mountQQ({ WebSocket, config, database, keepHistory: true, timeout: 250,
      ...(change === 'local-config-changed' ? { beforeReconnect: async () => localCurrent } : {}),
      runTurn: async () => ({ status: 'generated', text: multiBubbleReply.join('\n') }) });
    f.app = client;
    await until(() => client.status().state === 'ready');

    f.onSend = call => {
      if (call.action !== 'send_private_msg') return;
      frames.push(call.params.message);
      if (frames.length === 1 && change === 'account-mismatch') f.realAccount = 100;
      if (frames.length === 1 && change === 'local-config-changed') localCurrent = false;
      if (frames.length === 2 && change === 'recall') {
        const message_id = String(770 + f.calls.length);
        setTimeout(() => f.emit({ post_type: 'notice', notice_type: 'friend_recall',
          self_id: 99, user_id: 101, message_id }), 40);
      }
    };
    f.emit(ownerMessage('205'));
    const count = change === 'recall' ? 2 : 1;
    const outcome = change === 'recall' ? 'answer_recalled' : 'uncertain';
    await until(() => {
      const state = client.status();
      return state.counts[outcome] === 1 || state.counts.sent === 1;
    });
    await delay(change === 'recall' ? 500 : 30);
    assert.deepEqual(frames.map(frame => frame.at(-1).data.text), multiBubbleReply.slice(0, count));
    const saved = readSavedQQ(database, qqSavedRoomKey(config, 'private:101')).savedRoom.rows;
    assert.equal(saved[0].status, outcome);
    assert.equal(saved[0].answerId.split(',').length, count);
    assert.equal(saved[0].answer, change === 'recall' ? null : multiBubbleReply[0]);
    assert.equal(saved[0].text, '后来呢');
    if (change !== 'recall') assert.equal(client.status().state, change);
  });
}

for (const loseSecond of [false, true]) {
  test('private QQ bubbles keep one history turn, second ACK lost = ' + loseSecond, async t => {
    const f = await fixture(t);
    const parts = multiBubbleReply;
    const text = parts.join('\n');
    const sends = [], rooms = new Map();
    let turns = 0;
    f.onSend = call => {
      if (call.action !== 'send_private_msg') return;
      sends.push(call.params.message);
      if (loseSecond && sends.length === 2) f.withhold = true;
    };
    const client = mountQQ({
      WebSocket, config: parseQQConfig(opts(f.url)), database: join(f.root, 'bubbles.sqlite'),
      keepHistory: true, timeout: 250,
      runTurn: async () => { turns++; return { status: 'generated', text, context: 'whole-turn' }; },
      roomEvent: (event, status, at) => mergeRoomEvent(rooms, event, status, at),
    });
    f.app = client;
    await until(() => client.status().state === 'ready');
    const incoming = msg({ message_type: 'private', group_id: undefined, message: [{ type: 'text', data: { text: '后来呢' } }] });
    f.emit(incoming);
    await until(() => client.status().counts[loseSecond ? 'uncertain' : 'sent'] === 1);
    f.emit(incoming);
    await delay(60);
    assert.equal(turns, 1);
    assert.equal(sends[0][0].type, 'reply');
    assert.ok(sends.slice(1).every(message => message.length === 1));
    assert.deepEqual(sends.map(message => message.at(-1).data.text), parts.slice(0, loseSecond ? 2 : 3));
    const rows = client.history('private', '101');
    assert.equal(rows.length, 1);
    assert.deepEqual([...rooms.values()], rows);
    assert.equal(rows[0].answer, loseSecond ? parts[0] : text);
    assert.equal(rows[0].context, loseSecond ? null : 'whole-turn');
    const confirmed = sends.slice(0, loseSecond ? 1 : 3).map(message => message.at(-1).data.text);
    assert.deepEqual(rows[0].display.ranges.map(([start, end]) => rows[0].answer.slice(start, end)), confirmed);
    assert.ok(rows[0].display.processing <= rows[0].display.prepared);
    assert.ok(rows[0].display.prepared <= rows[0].display.submitted);
    assert.ok(rows[0].display.submitted <= rows[0].display.acknowledged);
    if (loseSecond) assert.equal(rows[0].display.reason, 'no_confirmation');
    if (loseSecond) {
      assert.equal(rows[0].answerId.split(',').length, 1);
      client.close();
      const reopened = mountQQ({ WebSocket, config: parseQQConfig(opts(f.url)), database: join(f.root, 'bubbles.sqlite'),
        keepHistory: true, timeout: 250, runTurn: assert.fail });
      f.app = reopened;
      await until(() => reopened.status().state === 'ready');
      f.emit(incoming);
      await delay(80);
      assert.equal(sends.length, 2, 'restart must not continue a partially acknowledged reply');
      assert.equal(reopened.history('private', '101')[0].answer, parts[0]);
    }
    if (!loseSecond) {
      const ids = rows[0].answerId.split(',');
      assert.equal(new Set(ids).size, 3);
      f.emit({ ...ownerMessage('206'), message: [{ type: 'reply', data: { id: ids[1] } }, { type: 'image' }] });
      await until(() => client.history('private', '101')[1]?.replyTo === ids[1]);
      assert.equal(turns, 1, 'quoting a bubble with only media must not create a second model turn');
      f.emit({ post_type: 'notice', notice_type: 'friend_recall', self_id: 99, user_id: 101, message_id: ids[1] });
      await until(() => client.history('private', '101')[0].status === 'answer_recalled');
      const history = client.history('private', '101');
      assert.deepEqual([...rooms.values()], history);
      assert.equal(history[0].answer, null);
      assert.equal(history[0].context, null);
      assert.equal(history[0].display.ranges, undefined);
    }
  });
}


for (const loseSecond of [false, true]) {
  test('proactive QQ bubbles preserve a single life row, second ACK lost = ' + loseSecond, async t => {
    const f = await fixture(t), database = join(f.root, 'proactive.sqlite');
    const config = { ...parseQQConfig(opts(f.url)), ownerOnly: true };
    const outgoing = [];
    f.onSend = call => {
      assert.equal(call.action, 'send_private_msg');
      assert.deepEqual(call.params.message.map(segment => segment.type), ['text']);
      outgoing.push(call.params.message[0].data.text);
      if (loseSecond && outgoing.length === 2) f.withhold = true;
    };
    const rooms = new Map();
    const setup = { WebSocket, config, database, keepHistory: true, timeout: 200, runTurn: assert.fail,
      roomEvent: (event, status, at) => mergeRoomEvent(rooms, event, status, at) };
    const client = mountQQ(setup);
    f.app = client;
    await until(() => client.status().state === 'ready');
    const text = multiBubbleReply.join('\n');
    const sent = await client.ownerTarget().send('fixture-long', text, 'proactive-context', () => true);
    assert.equal(sent, loseSecond ? 'unknown' : 'sent');
    assert.equal(client.status().state, 'ready');
    assert.deepEqual(outgoing, multiBubbleReply.slice(0, loseSecond ? 2 : 3));

    const archived = () => readSavedQQ(database, qqSavedRoomKey(config, 'private:101')).savedRoom.rows;
    const saved = archived();
    assert.equal(saved.length, 1);
    assert.equal(saved[0].id, 'life:fixture-long');
    assert.equal(saved[0].answerId.split(',').length, loseSecond ? 1 : 3);
    assert.equal(saved[0].status, loseSecond ? 'uncertain' : 'sent');
    assert.equal(saved[0].answer, loseSecond ? multiBubbleReply[0] : text);
    assert.deepEqual([...rooms.values()], client.history('private', '101'));
    assert.equal(rooms.get('private:101:life:fixture-long').context, loseSecond ? null : 'proactive-context');

    client.close();
    f.withhold = false;
    const reopened = mountQQ(setup);
    f.app = reopened;
    await until(() => reopened.status().state === 'ready');
    const retry = await reopened.ownerTarget().send('fixture-long', text, 'proactive-context', () => true);
    assert.equal(retry, 'unknown');
    assert.equal(outgoing.length, loseSecond ? 2 : 3);
    assert.deepEqual(archived(), saved);
    assert.deepEqual(reopened.history('private', '101'), [...rooms.values()]);
  });
}

test('proactive QQ bubbles serialize concurrent sends in one private room', async t => {
  const f = await fixture(t), config = { ...parseQQConfig(opts(f.url)), ownerOnly: true };
  const outgoing = [];
  f.onSend = call => {
    if (call.action === 'send_private_msg') outgoing.push(call.params.message[0].data.text);
  };
  const client = mountQQ({ WebSocket, config, database: join(f.root, 'concurrent.sqlite'), timeout: 200,
    runTurn: assert.fail });
  f.app = client;
  await until(() => client.status().state === 'ready');
  const target = client.ownerTarget(), other = client.ownerTarget();
  const secondParts = multiBubbleReply.map(part => '第二轮' + part);
  const first = multiBubbleReply.join('\n'), second = secondParts.join('\n');
  assert.ok(qqBubbles(first).length > 1);
  assert.ok(qqBubbles(second).length > 1);
  assert.equal(target.available(), true);
  const firstDone = target.send('concurrent-first', first, 'first-context', () => {
    assert.equal(other.available(), false);
    return target.available();
  });
  const secondDone = other.send('concurrent-second', second, 'second-context', () => {
    assert.equal(target.available(), false);
    return other.available();
  });
  assert.equal(other.available(), false);
  assert.equal(await target.verify(), false);
  assert.equal(await firstDone, 'sent');
  assert.equal(target.available(), false);
  assert.equal(await secondDone, 'sent');
  assert.deepEqual(outgoing, [...qqBubbles(first), ...qqBubbles(second)]);
  assert.deepEqual(outgoing, [...multiBubbleReply, ...secondParts]);
  assert.equal(target.available(), true);
  assert.equal(await other.verify(), true);
  assert.deepEqual(client.status().counts, { sent: 2 });
});

test('a throwing proactive submit releases the queue and preserves the next send', async t => {
  const f = await fixture(t), config = { ...parseQQConfig(opts(f.url)), ownerOnly: true };
  const client = mountQQ({ WebSocket, config, database: join(f.root, 'submit.sqlite'), runTurn: assert.fail });
  f.app = client;
  await until(() => client.status().state === 'ready');
  const target = client.ownerTarget(), submissions = [];
  const failed = target.send('broken', '第一轮', 'first', () => {
    submissions.push('broken');
    throw Error('submit failed');
  });
  const next = target.send('next', '第二轮', 'second', () => { submissions.push('next'); return true; });
  await assert.rejects(failed, /submit failed/);
  assert.equal(await next, 'sent');
  assert.deepEqual(submissions, ['broken', 'next']);
  assert.equal(target.available(), true);
  assert.deepEqual(client.status().counts, { sent: 1 });
  assert.deepEqual(f.calls.filter(call => call.action === 'send_private_msg')
    .map(call => call.params.message[0].data.text), ['第二轮']);
});

test('queued proactive sends respect pause at admission and do not replay a lost ACK', async t => {
  const f = await fixture(t), config = { ...parseQQConfig(opts(f.url)), ownerOnly: true };
  const client = mountQQ({ WebSocket, config, database: join(f.root, 'queued.sqlite'), deliveryTimeout: 150,
    runTurn: assert.fail });
  f.app = client;
  await until(() => client.status().state === 'ready');
  const target = client.ownerTarget();
  const outgoing = [];
  f.onSend = call => {
    outgoing.push(call.params.message[0].data.text);
    f.withhold = outgoing.length === 1;
  };
  const first = target.send('lost', '回执丢失', 'first', () => true);
  await until(() => outgoing.length === 1);
  client.freeze();
  const paused = target.send('paused', '暂停期间', 'paused', assert.fail);
  client.resume();
  const duplicate = target.send('lost', '回执丢失', 'first', () => true);
  const next = target.send('next', '下一轮', 'next', () => true);
  assert.deepEqual(await Promise.all([first, paused, duplicate, next]), ['unknown', 'changed', 'unknown', 'sent']);
  assert.deepEqual(outgoing, ['回执丢失', '下一轮']);
  assert.deepEqual(client.status().counts, { uncertain: 1, sent: 1 });
  assert.equal(target.available(), true);
});

test('a queued proactive send rechecks the account before submitting', async t => {
  const f = await fixture(t), config = { ...parseQQConfig(opts(f.url)), ownerOnly: true };
  const client = mountQQ({ WebSocket, config, database: join(f.root, 'queued-account.sqlite'), runTurn: assert.fail });
  f.app = client;
  await until(() => client.status().state === 'ready');
  const target = client.ownerTarget();
  f.onSend = () => { f.realAccount = 100; };
  const first = target.send('first', '第一轮', 'first', () => true);
  const next = target.send('next', '第二轮', 'next', assert.fail);
  assert.deepEqual(await Promise.all([first, next]), ['sent', 'changed']);
  assert.equal(client.status().state, 'account-mismatch');
  assert.deepEqual(client.status().counts, { sent: 1 });
  assert.equal(f.calls.filter(call => call.action === 'send_private_msg').length, 1);
});

const friendRecall = (message_id, user_id = 101) =>
  ({ post_type: 'notice', notice_type: 'friend_recall', self_id: 99, user_id, message_id });

// roomEvent is a patch keyed by the original message, even for an answer recall.
function mergeRoomEvent(rows, event, status, at) {
  const { kind, peer, message: id, sender, text, replyTo = null, media = null } = event;
  const key = [kind, peer, id].join(':');
  const previous = rows.get(key) ?? { id, at, sender, text, replyTo, media, answer: null, context: null, answerId: null };
  const row = { ...previous, status, display: structuredClone(event.display ?? previous.display ?? {}) };
  for (const field of ['answer', 'context', 'answerId']) {
    if (event[field] !== undefined) row[field] = event[field];
  }
  if (status === 'recalled' || status === 'answer_recalled') {
    row.answer = row.context = null;
    delete row.display.ranges;
  }
  rows.set(key, row);
  return row;
}

test('roomEvent distinguishes missing and undefined fields from explicit clears and withdrawals', () => {
  const rooms = new Map();
  const source = { kind: 'private', peer: '101', message: '800' };
  const merge = (patch, status) => mergeRoomEvent(rooms, { ...source, ...patch }, status, 1);
  const confirmed = { answerId: '-801', answer: '已确认', context: 'fixture-version' };
  merge(confirmed, 'submitting');
  for (const patch of [{}, { answer: undefined, context: undefined }]) {
    const row = merge(patch, 'uncertain');
    assert.deepEqual([row.answer, row.context], [confirmed.answer, confirmed.context]);
  }
  const cleared = merge({ answer: null, context: null }, 'uncertain');
  assert.deepEqual([cleared.answer, cleared.context], [null, null]);
  for (const status of ['recalled', 'answer_recalled']) {
    merge(confirmed, 'sent');
    const row = merge({}, status);
    assert.deepEqual([row.answer, row.context, row.answerId], [null, null, '-801']);
  }
  assert.equal(rooms.size, 1);
});

const repeatedParagraph = '今天开花🌙。'.repeat(7);
const repeatedParts = [repeatedParagraph, repeatedParagraph, multiBubbleReply[2]];
const repeatedText = repeatedParts.join('\n\n');
const repeatedRanges = repeatedParts.map((part, i) => {
  const start = i * (repeatedParts[0].length + 2);
  return [start, start + part.length];
});
const bubbleIds = ['-801', '802', '803'];

async function bubbleLoop(t, onSecond) {
  assert.deepEqual(qqBubbles(repeatedText), repeatedParts);
  const f = await fixture(t), config = parseQQConfig(opts(f.url));
  const database = join(f.root, 'three-bubbles.sqlite'), key = qqSavedRoomKey(config, 'private:101');
  const sends = [], events = [], recalls = [], rooms = new Map();
  let turns = 0, firstAck;
  f.withhold = true;
  f.onSend = ({ params, echo }) => {
    sends.push(params.message.at(-1).data.text);
    if (sends.length === 2) {
      firstAck = history()[0];
      if (onSecond) return onSecond(f, echo);
    }
    f.emit(sendAck(echo, bubbleIds[sends.length - 1]));
  };
  const setup = { WebSocket, config, database, keepHistory: true, deliveryTimeout: 200, reconnectDelay: 30,
    runTurn() { turns++; return { status: 'generated', text: repeatedText, context: 'whole-turn' }; },
    roomEvent(event, status, at) {
      const row = mergeRoomEvent(rooms, event, status, at);
      if (event.kind === 'private') events.push({ event: structuredClone(event), row });
    },
    onRecall: id => recalls.push(id) };
  let client = mountQQ(setup);
  f.app = { close: () => client.close() };
  const ready = () => client.status().state === 'ready';
  const history = () => client.history('private', '101');
  const incoming = ownerMessage(800);
  await until(ready);
  // Observe writes to the answer columns independently of how much a callback includes.
  const audit = new DatabaseSync(database);
  let answerWrites;
  try {
    audit.exec(`CREATE TABLE fixture_writes (id TEXT);
      CREATE TRIGGER count_answer_writes AFTER UPDATE OF answer,revision ON qq_bodies
      WHEN NEW.kind='private' AND NEW.peer='101'
      BEGIN INSERT INTO fixture_writes VALUES (NEW.id); END;`);
    f.emit(msg({ group_id: 333, message_id: 800 })); // Same source ID in a listen-only room.
    f.emit(incoming);
    await until(() => sends.length >= 2 && ready() && client.status().activeTurns === 0);
    answerWrites = audit.prepare('SELECT count(*) AS n FROM fixture_writes WHERE id=?').get('800').n;
  } finally { audit.close(); }
  const rows = history();
  assert.equal(rows.length, 1);
  const other = client.history('group', '333');
  assert.equal(other[0].status, 'observed');
  assert.deepEqual(rooms.get('group:333:800'), other[0]);
  const updates = events.map(({ row }) => row).filter(row => row.answerId);
  assert.deepEqual(updates[0], firstAck);
  assert.equal(firstAck.status, 'submitting');
  assert.equal(firstAck.answerId, bubbleIds[0]);
  assert.equal(firstAck.answer, repeatedParts[0]);
  assert.equal(firstAck.context, null);
  assert.deepEqual(firstAck.display.ranges, repeatedRanges.slice(0, 1));
  assert.deepEqual(rooms.get('private:101:800'), rows[0]);
  const { context, ...saved } = rows[0];
  client.close();
  assert.deepEqual(readSavedQQ(database, key).savedRoom.rows, [saved]);
  client = mountQQ(setup);
  await until(ready);
  f.emit(incoming);
  f.emit(msg({ group_id: 333 })); // Fence the duplicate with a listen-only event.
  await until(() => client.status().counts.observed === 2 && client.status().activeTurns === 0);
  assert.equal(turns, 1);
  assert.deepEqual(history(), rows);
  assert.deepEqual(client.history('group', '333')[0], other[0]);
  assert.deepEqual(rooms.get('private:101:800'), history()[0]);
  return { row: rows[0], sends, events, updates, recalls, answerWrites };
}

for (const failure of ['rejection', 'timeout', 'disconnect', 'reused message ID']) {
  test('three bubbles stop after second ' + failure + ' and preserve only the first ACK across restart', async t => {
    const { row, sends, events, updates, answerWrites } = await bubbleLoop(t, (f, echo) => {
      if (failure === 'rejection') f.emit({ echo, status: 'failed', retcode: 1200, wording: 'FIXTURE_DETAIL' });
      if (failure === 'disconnect') f.drop();
      if (failure === 'reused message ID') f.emit(sendAck(echo, Number(bubbleIds[0])));
      // Timeout deliberately receives no reply.
    });
    assert.deepEqual(sends, repeatedParts.slice(0, 2));
    assert.equal(row.status, 'uncertain');
    assert.equal(row.answer, repeatedParts[0]);
    assert.equal(row.context, null);
    assert.equal(row.answerId, bubbleIds[0]);
    assert.deepEqual(row.display.ranges, [[0, repeatedParts[0].length]]);
    assert.equal(row.display.reason, failure === 'rejection' ? 'bridge_rejected'
      : failure === 'reused message ID' ? 'invalid_receipt' : 'no_confirmation');
    if (failure === 'rejection') {
      assert.equal(row.display.code, 1200);
      assert.doesNotMatch(JSON.stringify([row, events]), /FIXTURE_DETAIL/);
    }
    assert.deepEqual(updates.map(({ status, answerId, answer }) => [status, answerId, answer]), [
      ['submitting', row.answerId, row.answer], ['uncertain', row.answerId, row.answer],
    ]);
    assert.ok(events.every(({ event }) => event.answer == null || event.answer === row.answer));
    assert.doesNotMatch(JSON.stringify(events), /whole-turn|明天接着画/);
    assert.equal(answerWrites, 1, 'uncertain should only update display after the first ACK');
  });
}

test('three bubbles keep distinct ranges for repeated paragraphs at each ACK and after restart', async t => {
  const { row, sends, updates } = await bubbleLoop(t);
  assert.deepEqual(sends, repeatedParts);
  assert.equal(row.status, 'sent');
  assert.equal(row.context, 'whole-turn');
  assert.equal(row.answer, repeatedText);
  assert.equal(row.answerId, bubbleIds.join(','));
  assert.deepEqual(row.display.ranges, repeatedRanges);
  assert.equal(updates.length, 3);
  for (const [i, update] of updates.entries()) {
    assert.equal(update.answerId, bubbleIds.slice(0, i + 1).join(','));
    assert.equal(update.answer, repeatedParts.slice(0, i + 1).join('\n\n'));
    assert.equal(update.context, i === 2 ? 'whole-turn' : null);
    assert.deepEqual(update.display.ranges, repeatedRanges.slice(0, i + 1));
  }
});

for (const recall of ['second answer after ACK', 'source after ACK', 'first answer before second ACK', 'source before second ACK']) {
  test('three bubbles stop on recall of the ' + recall, async t => {
    const { row, sends, recalls, events } = await bubbleLoop(t, (f, echo) => {
      if (recall === 'first answer before second ACK') f.emit(friendRecall(bubbleIds[0]));
      if (recall === 'source before second ACK') f.emit(friendRecall(800));
      f.emit(sendAck(echo, bubbleIds[1]));
      if (recall === 'second answer after ACK') f.emit(friendRecall(bubbleIds[1]));
      if (recall === 'source after ACK') f.emit(friendRecall(800));
    });
    const incoming = recall.startsWith('source');
    assert.deepEqual(sends, repeatedParts.slice(0, 2));
    assert.deepEqual(recalls, incoming ? ['800'] : []);
    assert.equal(row.status, incoming ? 'recalled' : 'answer_recalled');
    assert.equal(row.answerId, bubbleIds.slice(0, 2).join(','));
    assert.equal(row.answer, null);
    assert.equal(row.context, null);
    assert.equal(row.display.ranges, undefined);
    const withdrawn = events.findIndex(update => update.row.status === row.status);
    assert.ok(withdrawn >= 0);
    for (const { event, row: merged } of events.slice(withdrawn)) {
      assert.equal(merged.status, row.status);
      assert.equal(merged.answer, null);
      assert.equal(merged.context, null);
      assert.equal(merged.display.ranges, undefined);
      assert.equal(event.answer ?? null, null);
      assert.equal(event.context ?? null, null);
      assert.equal(event.display?.ranges, undefined);
    }
  });
}

test('closing between repeated proactive bubbles preserves both confirmed ranges without resuming', async t => {
  const f = await fixture(t), config = { ...parseQQConfig(opts(f.url)), ownerOnly: true };
  const database = join(f.root, 'interrupted.sqlite'), sends = [];
  f.withhold = true;
  f.onSend = ({ params, echo }) => {
    sends.push(params.message.at(-1).data.text);
    f.emit(sendAck(echo, bubbleIds[sends.length - 1]));
  };
  const setup = { WebSocket, config, database, keepHistory: true, runTurn: assert.fail };
  let client = mountQQ(setup);
  f.app = { close: () => client.close() };
  const send = () => client.ownerTarget().send('interrupted', repeatedText, 'whole-turn', () => true);
  const history = () => client.history('private', '101');
  await until(() => client.status().state === 'ready');
  const pending = send();
  const ids = bubbleIds.slice(0, 2).join(',');
  await until(() => history()[0]?.answerId === ids);
  client.close();
  assert.equal(await pending, 'unknown');
  client = mountQQ(setup);
  await until(() => client.status().state === 'ready');
  assert.equal(await send(), 'unknown');
  assert.deepEqual(sends, repeatedParts.slice(0, 2));
  assert.equal(history().length, 1);
  const [row] = history();
  assert.equal(row.status, 'uncertain');
  assert.equal(row.answerId, ids);
  assert.equal(row.context, null);
  assert.equal(row.answer, repeatedParts.slice(0, 2).join('\n\n'));
  assert.deepEqual(row.display.ranges, repeatedRanges.slice(0, 2));
  assert.deepEqual(row.display.ranges.map(([start, end]) => row.answer.slice(start, end)), sends);
});

test('a recall notice before its message prevents a late inbound reply', async t => {
  const f = await fixture(t), config = parseQQConfig(opts(f.url));
  let turns = 0, recalls = 0;
  const client = mountQQ({ WebSocket, config, database: join(f.root, 'recall-order.sqlite'),
    onRecall: () => { recalls++; }, runTurn: async () => { turns++; return { status: 'generated', text: 'must not send' }; } });
  f.app = client;
  await until(() => client.status().state === 'ready');
  f.emit(friendRecall(600));
  f.emit(ownerMessage(600));
  f.emit(msg({ group_id: 333 })); // A listen-only message on the same socket fences the preceding events.
  await until(() => client.status().counts.observed === 1 && client.status().activeTurns === 0);
  assert.equal(turns, 0);
  assert.equal(recalls, 1);
  assert.equal(f.calls.filter(call => call.action === 'send_private_msg').length, 0);
  assert.deepEqual(client.status().counts, { recalled: 1, observed: 1 });
});

test('early private and group recalls survive restart and only block the exact room and ID', async t => {
  const f = await fixture(t), config = parseQQConfig(opts(f.url, { allowPrivate: ['101', '222'] }));
  const turns = [], recalls = [];
  const setup = { WebSocket, config, database: join(f.root, 'scoped-recall.sqlite'), keepHistory: true,
    onRecall: (id, peer) => recalls.push([id, peer]),
    runTurn: ({ kind, peer, message }) => {
      turns.push([kind, peer, message]);
      return { status: 'generated', text: '正常回复' };
    } };
  let client = mountQQ(setup);
  f.app = { close: () => client.close() };
  await until(() => client.status().state === 'ready');
  f.emit(friendRecall(-610, 222));
  f.emit({ post_type: 'notice', notice_type: 'group_recall', self_id: 99, group_id: 222, user_id: 101, message_id: -611 });
  f.emit(friendRecall(-610, 999));
  f.emit(friendRecall('invalid'));
  f.emit(msg({ group_id: 333 }));
  await until(() => client.status().counts.observed === 1);
  assert.deepEqual(recalls, [['-610', '222']]);
  assert.deepEqual(client.status().counts, { recalled: 2, observed: 1 });
  client.close();
  client = mountQQ(setup);
  await until(() => client.status().state === 'ready');
  f.emit({ ...ownerMessage('-610'), user_id: 222 });
  f.emit(msg({ message_id: '-611' }));
  f.emit(ownerMessage(-610));
  f.emit(msg({ message_id: -610 }));
  f.emit({ ...ownerMessage(-611), user_id: 222 });
  await until(() => client.status().counts.sent >= 3 && client.status().activeTurns === 0);
  assert.deepEqual(turns.sort(), [['group', '222', '-610'], ['private', '101', '-610'], ['private', '222', '-611']]);
  assert.deepEqual(client.history('private', '222').map(row => row.id), ['-611']);
  assert.deepEqual(client.history('group', '222').map(row => row.id), ['-610']);
  assert.deepEqual(client.status().counts, { recalled: 2, observed: 1, sent: 3 });
});

test('withdrawing a known answer does not reserve its ID against a later inbound message', async t => {
  const f = await fixture(t), config = parseQQConfig(opts(f.url));
  const recalls = [], turns = [];
  const client = mountQQ({ WebSocket, config, database: join(f.root, 'answer-recall.sqlite'), keepHistory: true,
    onRecall: id => recalls.push(id),
    runTurn: ({ message }) => { turns.push(message); return { status: 'generated', text: '答复' }; } });
  f.app = client;
  await until(() => client.status().state === 'ready');
  f.emit(ownerMessage(620));
  await until(() => client.status().counts.sent === 1);
  const history = () => client.history('private', '101');
  const answerId = history()[0].answerId;
  f.emit(friendRecall(answerId));
  await until(() => client.status().counts.answer_recalled === 1);
  assert.deepEqual(client.status().counts, { answer_recalled: 1 });
  assert.deepEqual(recalls, []);
  assert.equal(history()[0].answer, null);
  assert.equal(history()[0].text, '后来呢');
  f.emit(ownerMessage(answerId));
  await until(() => client.status().counts.sent === 1);
  assert.deepEqual(turns, ['620', answerId]);
  f.emit(friendRecall(answerId)); // A duplicate notice still refers to the known answer.
  f.emit(msg({ group_id: 333 }));
  await until(() => client.status().counts.observed === 1);
  assert.deepEqual(history().map(row => row.status), ['answer_recalled', 'sent']);
  assert.deepEqual(recalls, []);
});

test('early recalls share receipt pruning without evicting uncertain outcomes', async t => {
  const f = await fixture(t), config = parseQQConfig(opts(f.url));
  const database = join(f.root, 'recall-capacity.sqlite');
  const db = new DatabaseSync(database);
  try {
    db.exec(`CREATE TABLE qq_receipts(account TEXT,kind TEXT,peer TEXT,id TEXT,status TEXT,receipt TEXT,updated INTEGER,
        PRIMARY KEY(account,kind,peer,id));
      INSERT INTO qq_receipts VALUES('99','private','101','640','uncertain',NULL,0);
      WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n < 99998)
      INSERT INTO qq_receipts SELECT '99','group','333',n,'recalled',NULL,1 FROM ids;`);
  } finally { db.close(); }
  const turns = [], fullAfterRecall = [];
  const client = mountQQ({ WebSocket, config, database,
    onRecall: () => fullAfterRecall.push(client.status({ counts: false }).ledgerFull),
    runTurn: ({ message }) => { turns.push(message); } });
  f.app = client;
  await until(() => client.status({ counts: false }).state === 'ready');
  f.emit(friendRecall(641));
  f.emit(friendRecall(642));
  f.emit(ownerMessage(640));
  f.emit(ownerMessage(641));
  f.emit(ownerMessage(642));
  f.emit(msg({ group_id: 333 }));
  await until(() => client.status().counts.observed === 1 && client.status().activeTurns === 0);
  const { ledgerFull, counts } = client.status();
  assert.deepEqual(fullAfterRecall, [true, false]);
  assert.equal(ledgerFull, false);
  assert.ok(counts.recalled >= 2 && counts.recalled + counts.observed + counts.uncertain < 100000);
  assert.equal(counts.uncertain, 1);
  assert.deepEqual(turns, []);
  assert.equal(f.calls.filter(call => call.action.startsWith('send_')).length, 0);
});

test('recalling an admitted message while it waits in a room skips generation', async t => {
  const f = await fixture(t), config = parseQQConfig(opts(f.url));
  const turns = [], first = Promise.withResolvers();
  const client = mountQQ({ WebSocket, config, database: join(f.root, 'waiting-recall.sqlite'),
    runTurn: ({ message }) => { turns.push(message); return first.promise; } });
  f.app = client;
  await until(() => client.status().state === 'ready');
  f.emit(ownerMessage(630));
  f.emit(ownerMessage(631));
  await until(() => turns.length === 1 && client.status().activeTurns === 2);
  f.emit(friendRecall(631));
  await until(() => client.status().counts.recalled === 1);
  first.resolve({ status: 'generated', text: '第一轮' });
  await until(() => client.status().activeTurns === 0);
  assert.deepEqual(turns, ['630']);
  assert.deepEqual(client.status().counts, { recalled: 1, sent: 1 });
  assert.equal(f.calls.filter(call => call.action === 'send_private_msg').length, 1);
});

test('QQ keeps Markdown and links while excluding provider text framing', () => {
  const example = '`<||DSML||calls>`，以及：\n```js\nconst shape = "普通代码";\n```';
  const damaged = '甲。</||DSML||invoke><||DSML||calls><||DSML||parameter>工具参数</||DSML||calls>乙。';
  assert.equal(qqVisibleText(damaged + example), '甲。乙。' + example);
  const link = '[看一看这个链接](https://example.invalid/' + 'long-link'.repeat(14) + ')';
  const inline = '`' + '🧑🏽‍💻'.repeat(40) + '`';
  const reply = '开头。' + '这一段很长。'.repeat(20) + link + '。' + inline + '。最后。';
  const parts = qqBubbles(reply);
  assert.ok(parts.some(part => part.includes(link)));
  assert.ok(parts.some(part => part.includes(inline)));
  assert.equal(parts.join(''), reply);
});

test('QQ preserves the bridge rejection code, not its private text or an invented disconnect', async t => {
  const f = await fixture(t), config = parseQQConfig(opts(f.url)), database = join(f.root, 'receipt.sqlite');
  f.withhold = true;
  f.onSend = (call, socket) => socket.send(JSON.stringify({
    echo: call.echo, status: 'failed', retcode: 1200, wording: 'PRIVATE_SERVER_OUTPUT',
  }));
  const client = mountQQ({ WebSocket, config, database, keepHistory: true,
    runTurn: async () => ({ status: 'generated', text: '这条未发出' }) });
  f.app = client;
  await until(() => client.status().state === 'ready');
  f.emit(ownerMessage('889'));
  await until(() => client.status().counts.send_rejected === 1);
  const row = readSavedQQ(database, qqSavedRoomKey(config, 'private:101')).savedRoom.rows[0];
  assert.equal(row.display.code, 1200);
  assert.equal(row.display.reason, 'bridge_rejected');
  assert.equal(row.answer, null);
  assert.doesNotMatch(JSON.stringify(row), /PRIVATE_SERVER_OUTPUT/u);
  assert.equal(client.status().state, 'ready');
  assert.equal(f.calls.filter(call => call.action === 'send_private_msg').length, 1);
});
