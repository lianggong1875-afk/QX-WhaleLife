import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import { once } from "node:events";
import {mkdtemp,rm} from "node:fs/promises";
import {createRequire} from "node:module";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {mountQQ,messageEvent,parseQQConfig,qqBubbles,qqSavedRoomKey,readSavedQQ} from "./onebot.mjs";

const hostRoot=process.env.WHALELIFE_ROOT??resolve("../wl-validation/upstream");
const WebSocket=createRequire(join(hostRoot,"package.json"))("ws");
const token="fixture-only-token-67";
function opts(url,overrides={}){
  return {enabled:true,mode:"reply",confirmIsolatedTestAccount:true,confirmFixedAccountEndpoint:true,url,account:"99",accessToken:token,
    allowPrivate:["101"],groups:[{id:"222",mode:"mention"},{id:"333",mode:"listen"}],...overrides};
}
function msg(v={}){
  return {post_type:"message",message_type:"group",self_id:99,user_id:101,group_id:222,message_id:-53,
    message:[{type:"at",data:{qq:"99"}},{type:"text",data:{text:"QQ_CANARY"}}],...v};
}
async function until(callback){
  const stop=Date.now()+10000;
  for(;;){const v=await callback();if(v)return v;if(Date.now()>stop)throw Error("test wait timed out");await delay(20);}
}
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),"qx-onebot-"));
  let app;
  let ws;
  let realAccount=99;
  let withhold=false;
  let onSend;
  const calls=[],credentials=[];
  const server=new WebSocket.Server({host:"127.0.0.1",port:0});
  await once(server,"listening");
  t.after(async()=>{
    await app?.close();
    for(const p of server.clients)p.terminate();
    await new Promise(r=>server.close(r));
    await rm(root,{recursive:true,force:true});
  });
  server.on("connection",(s,req)=>{
    ws=s;credentials.push(req.headers.authorization);
    s.on("message",raw=>{
      const v=JSON.parse(raw.toString());
      calls.push(v);
      if(v.action==="get_login_info"){
        s.send(JSON.stringify({echo:v.echo,status:"ok",retcode:0,data:{user_id:realAccount}}));
        return;
      }
      onSend?.(v,s);
      if(!withhold)s.send(JSON.stringify({echo:v.echo,status:"ok",retcode:0,data:{message_id:String(770 + calls.length)}}));
    });
  });
  return {
    root,url:"ws://127.0.0.1:"+server.address().port,
    set app(value){app=value;}, calls,credentials,
    set realAccount(value){realAccount=value;},set withhold(value){withhold=value;},set onSend(fn){onSend=fn;},
    emit:event=>ws.send(JSON.stringify(event)),
    drop:()=>ws.terminate(),
  };
}
test("QQ configuration and channel scope fail closed; visible text is not trusted mention metadata",()=>{
  assert.throws(()=>parseQQConfig(opts("ws://example.invalid:1234")),/loopback/);
  assert.throws(()=>parseQQConfig(opts("ws://127.0.0.1:1234",{confirmIsolatedTestAccount:false})),/acknowledgement/);
  assert.throws(()=>parseQQConfig(opts("ws://127.0.0.1:1234",{modelMode:"configured"})),/model data transfer/);
  assert.throws(()=>parseQQConfig(opts("ws://127.0.0.1:1234",{groups:[{id:"1",mode:"other"}]})),/scope/);
  assert.equal(parseQQConfig({enabled:false}),null);
  const c=parseQQConfig(opts("ws://127.0.0.1:1234"));
  assert.equal(messageEvent(msg({user_id:99}),c),null);
  assert.equal(messageEvent(msg({group_id:777}),c),null);
  assert.equal(messageEvent(msg({user_id:9007199254740994}),c),null);
  assert.equal(messageEvent(msg({message:[{type:"text",data:{text:"[CQ:at,qq=99] @99"}}]}),c).shouldReply,false);
  assert.equal(messageEvent(msg({group_id:333}),c).shouldReply,false);
  assert.equal(messageEvent(msg(),c).shouldReply,true);
  assert.equal(messageEvent(msg({message_type:"private",user_id:109}),c),null);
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

test("older QQ archive stays readable without writing; resumed retention stores only the scoped reply ID", async t => {
  const f = await fixture(t), config = parseQQConfig(opts(f.url));
  const database = join(f.root, "qq.sqlite"), key = qqSavedRoomKey(config, "group:222");
  const db = new DatabaseSync(database);
  db.exec(`CREATE TABLE qq_receipts(account,kind,peer,id,status,receipt,updated,PRIMARY KEY(account,kind,peer,id));
    CREATE TABLE qq_bodies(binding,account,kind,peer,id,at,sender,text,answer,revision,
      PRIMARY KEY(account,kind,peer,id));`);
  db.prepare("INSERT INTO qq_receipts VALUES(?,?,?,?,?,?,?)").run("99", "group", "222", "10", "sent", "-18", 1);
  db.prepare("INSERT INTO qq_bodies VALUES(?,?,?,?,?,?,?,?,?,?)").run(key.split(":")[0], "99", "group", "222",
    "10", 1, "101", "OLD_GROUP_SOURCE", "OLD_CONFIRMED_ANSWER", null);
  assert.equal(readSavedQQ(database, key).savedRoom.rows[0].answerId, "-18");
  assert.equal(db.prepare("SELECT count(*) AS n FROM pragma_table_info('qq_bodies') WHERE name='replyTo'").get().n, 0);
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
  recall(222, -18); // Withdrawing a sent answer must not withdraw the original incoming message.
  await until(() => client.status().counts.answer_recalled === 1);
  assert.equal(client.history("group", "333")[0].status, "recalled");
  assert.deepEqual(client.history("group", "222").map(r => r.status), ["answer_recalled", "observed"]);
  const original = readSavedQQ(database, key).savedRoom.rows[0];
  assert.equal(original.text, "OLD_GROUP_SOURCE");
  assert.equal(original.answer, null, "even a previous program reading qq_bodies cannot recover the withdrawn answer");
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

test("outcome unknown persists and cannot be replayed on reconnect or restart", {timeout:20000}, async t=>{
  const f=await fixture(t), config=parseQQConfig(opts(f.url));
  f.withhold=true;
  const args={WebSocket,config,database:join(f.root,"qq-test.sqlite"),timeout:250,reconnectDelay:30,
    runTurn:async()=>({status:"generated",text:"fixture answer"})};
  let client=mountQQ(args);
  f.app={close:()=>client.close()};
  await until(()=>client.status().state==="ready");
  f.emit(msg());
  await until(()=>f.calls.some(x=>x.action==="send_group_msg"));
  f.drop();
  await until(()=>f.credentials.length>=2&&client.status().state==="ready"&&client.status().counts.uncertain===1);
  assert.equal(client.status().counts.uncertain,1);
  f.emit(msg());
  await delay(50);
  client.close();
  client=mountQQ(args);
  await until(()=>client.status().state==="ready");
  f.emit(msg());
  await delay(70);
  assert.equal(client.status().counts.uncertain,1);
  assert.equal(f.calls.filter(x=>x.action==="send_group_msg").length,1);
});
test("wrong account and observe mode never generate or submit a reply", {timeout:15000},async t=>{
  const f=await fixture(t);
  f.realAccount=123;
  const database=join(f.root,"qq-test.sqlite");
  let calls=0;
  const runTurn=async()=>{calls++;return {status:"generated",text:"no"};};
  let client=mountQQ({WebSocket,config:parseQQConfig(opts(f.url)),database,runTurn});
  f.app={close:()=>client.close()};
  await until(()=>client.status().state==="account-mismatch");
  assert.equal(calls,0);
  client.close();
  f.realAccount=99;
  client=mountQQ({WebSocket,config:parseQQConfig(opts(f.url,{mode:"observe",confirmIsolatedTestAccount:false})),database,runTurn});
  await until(()=>client.status().state==="ready");
  f.emit(msg());
  await until(()=>client.status().counts.observed===1);
  assert.equal(calls,0);
  assert.equal(f.calls.filter(x=>x.action.startsWith("send_")).length,0);
});

test("same-socket account drift during generation prevents external send", {timeout:15000},async t=>{
  const f=await fixture(t);
  let release,created=false;
  const runTurn=()=>{created=true;return new Promise(yes=>{release=yes;});};
  const client=mountQQ({WebSocket,config:parseQQConfig(opts(f.url)),database:join(f.root,"qq.sqlite"),runTurn});
  f.app={close:()=>client.close()};
  await until(()=>client.status().state==="ready");
  f.emit(msg());
  await until(()=>created);
  f.realAccount=100;
  release({status:"generated",text:"old account reply"});
  await until(()=>client.status().state==="account-mismatch"&&client.status().counts.not_sent===1);
  assert.equal(f.calls.filter(x=>x.action.startsWith("send_")).length,0);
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

for (const loseSecond of [false, true]) {
  test('private QQ bubbles keep one history turn, second ACK lost = ' + loseSecond, async t => {
    const f = await fixture(t);
    const parts = ['今天开花了。'.repeat(7), '我还想跟你说。'.repeat(6), '明天接着画。'.repeat(7)];
    const text = parts.join('\n');
    const sends = [];
    let turns = 0;
    f.onSend = call => {
      if (call.action !== 'send_private_msg') return;
      sends.push(call.params.message);
      if (loseSecond && sends.length === 2) f.withhold = true;
    };
    const client = mountQQ({
      WebSocket, config: parseQQConfig(opts(f.url)), database: join(f.root, 'bubbles.sqlite'),
      keepHistory: true, timeout: 250,
      runTurn: async () => { turns++; return { status: 'generated', text }; },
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
    assert.equal(rows[0].answer, loseSecond ? null : text);
    if (!loseSecond) {
      const ids = rows[0].answerId.split(',');
      assert.equal(new Set(ids).size, 3);
      f.emit({ post_type: 'notice', notice_type: 'friend_recall', self_id: 99, user_id: 101, message_id: ids[1] });
      await until(() => client.history('private', '101')[0].status === 'answer_recalled');
      assert.equal(client.history('private', '101')[0].answer, null);
    }
  });
}
