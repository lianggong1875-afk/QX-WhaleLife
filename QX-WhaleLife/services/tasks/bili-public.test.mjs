import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {openPublicLookup} from "../../life/public-lookup.mjs";
import {createBiliReader, videoIdOf} from "./bili.mjs";

const bvid = "BV1xx411c7mD";
const json = data => Response.json({code: 0, data});
test("public share links use one budget debit, never forward share metadata, keep only bounded chapter names", async t => {
  const db = new DatabaseSync(":memory:"), calls = [];
  const api = openPublicLookup(db, {transport: async(url, options) => {
    calls.push({url: url.href, options});
    return json({title: "公开视频", bvid, desc: "公开简介", state: 0, rights: {pay: 0},
      pages: Array.from({length: 28}, (_, i) => ({page: i+1, part: "标题"+i, cid: "NO_PRIVATE_IDS"}))});
  }});
  t.after(() => {api.close(); db.close();});
  assert.equal(videoIdOf("https://m.bilibili.com/video/AV123/"), "av123");
  const videoId = "https://www.bilibili.com/video/"+bvid+"/?share_session_id=NOT_OUTBOUND&p=2#fragment";
  assert.equal((await api.lookup({action: "biliMetadata", videoId})).reason, "not-authorized");
  const r = await api.lookup({action: "biliMetadata", videoId, confirmPublic: true});
  assert.equal(api.status().usedToday, 1); assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.bilibili.com/x/web-interface/view?bvid="+bvid);
  assert.equal(r.result.chapters.length, 24); assert.equal(r.result.watched, false);
  assert.deepEqual(r.result.chapters[2], {page: 3, title: "标题2"});
  assert.doesNotMatch(JSON.stringify({calls, r}), /NO_PRIVATE|NOT_OUTBOUND|fragment/u);
});
test("rejects unsafe links, invalid opt-in and obvious credentials before outbound request", async() => {
  let calls = 0;
  const reader = createBiliReader({enabled: true, transport: () => {calls++; throw Error();}});
  assert.throws(() => createBiliReader({enabled: "true"}));
  for (const url of ["http://bilibili.com/video/"+bvid, "https://www.bilibili.com@else.invalid/video/"+bvid,
    "https://b23.tv/abc", "https://m.bilibili.com/video/"+bvid+"/../etc", "https://else.invalid/"]) {
    await assert.rejects(reader.metadata(url)); await assert.rejects(reader.search(url));
  }
  await assert.rejects(reader.search("SESSDATA=private"));
  assert.equal(calls, 0);
});
test("no summaries from restricted items and no redirects or fallback probes", async() => {
  for (const flags of [{state: -1}, {rights: {pay: 1}}, {rights: {only_vip: true}}, {is_upower_exclusive: 1}]) {
    let calls = 0;
    const data = {title: "fixture", desc: "RESTRICTED", bvid, ...flags};
    const reader = createBiliReader({enabled: true, transport: async url => {calls++; return json(url.pathname.endsWith("view") ? data : {result: [data]});}});
    assert.deepEqual(await reader.metadata(bvid), {ok: false, reason: "provider-restricted"});
    assert.deepEqual(await reader.search("fixture"), {ok: true, results: []}); assert.equal(calls, 2);
  }
});
