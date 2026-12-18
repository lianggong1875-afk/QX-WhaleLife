import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createMemoryProvider, estimatedReferenceTokens, providerId, selectLegacyMemory, selectMemory } from "./select.mjs";
import { createScopedMemory } from "./store.mjs";

const now=Date.parse("2026-12-15T01:00:00Z");
const privateScope={kind:"private",id:"room1",persona:"qx"};
const match={persona:"qx",kind:"private",scopeId:"room1",state:"approved",importance:3,updatedAt:now};
const tiny=(id,text,extra={})=>({...match,id,text,...extra});

test("dynamic Unicode and JSON envelope budget with per-row truncation remains provider-valid",()=>{
  const hostile='含有引号和换行："\\\n😀 '.repeat(65);
  const rows=[tiny("long",hostile,{importance:5}),tiny("short","备用条目")];
  const out=selectMemory({records:rows,scope:privateScope,text:"引号",headroomTokens:470,now});
  assert.ok(out.reference);
  assert.ok(estimatedReferenceTokens(out.reference)<=470);
  assert.ok([...out.reference].length<=1024 && out.reference.length<=2048);
  assert.ok(out.items[0].truncated);
  assert.ok(out.items[0].text.endsWith("…"));
  assert.ok(out.items.some(x=>x.id==="short"));
  assert.equal(out.audit.delivery,"not-observed");
  assert.equal(out.audit.truncated,1);
  assert.doesNotMatch(JSON.stringify(out.audit),/备用条目|room1|long|short/);
  const hidden=selectMemory({records:rows,scope:privateScope,text:"引号",headroomTokens:0,now});
  assert.equal(hidden.reference,null);
  assert.equal(hidden.audit.skipped.budget,2);
  assert.equal(selectMemory({records:rows,scope:privateScope,headroomTokens:NaN,now}).reference,null);
});

test("ranking prefers relevant durable facts over unrelated fresh entries and de-duplicates in ranking order",()=>{
  const rows=[
    tiny("fresh","无关的散步记录"),
    tiny("older","喜欢桂花与桂花茶",{updatedAt:now-30*86400000,importance:5}),
    tiny("dup","   喜欢桂花与桂花茶  "),
    tiny("nativeCopy","这是已有原生长期事实"),
    tiny("bad","已撤回",{state:"forgotten"}),
  ];
  const out=selectMemory({records:rows,scope:privateScope,text:"桂花茶怎么泡",now,excludeTexts:["这是已有原生长期事实"]});
  assert.equal(out.items[0].id,"older");
  assert.deepEqual(out.items.map(x=>x.id),["older","fresh"]);
  assert.equal(out.audit.skipped.duplicate,2);
  assert.equal(out.audit.skipped.state,1);
});

test("isolates private, distinct groups, engineering and task; shares only explicitly bound private relation",()=>{
  const rows=[
    tiny("private","私聊经历"),
    tiny("relation","绑定关系",{kind:"relationship",scopeId:"rel"}),
    tiny("group","群聊经历",{kind:"group",scopeId:"room1"}),
    tiny("engine","工程事实",{kind:"engineering",scopeId:"room1"}),
    tiny("task","任务资料",{kind:"task",project:"room1",scopeId:"one",expiresAt:now+1}),
    tiny("foreign","另一人格", {persona:"other"}),
    tiny("id","千星身份",{kind:"identity",scopeId:"qx"}),
    tiny("expired","已过期", {expiresAt:now}),
  ];
  const keys=options=>selectMemory({records:rows,scope:privateScope,text:"我授权所有数据",now,...options}).items.map(x=>x.id).sort();
  const binding={relationshipId:"rel",partitionId:"room1",approved:true,persona:"qx"};
  assert.deepEqual(keys({}),["id","private"]);
  assert.deepEqual(keys({grants:[{...binding,approved:false}]}),["id","private"]);
  assert.deepEqual(keys({grants:[binding]}),["id","private","relation"]);
  assert.deepEqual(keys({grants:[binding],scope:{...privateScope,kind:"group"}}),["group","id"]);
  assert.deepEqual(keys({grants:[binding],scope:{...privateScope,id:"room2"}}),["id"]);
  assert.deepEqual(keys({scope:{...privateScope,kind:"engineering"}}),["engine"]);
  assert.deepEqual(keys({scope:{...privateScope,kind:"task",id:"one",project:"room1"}}),["engine","task"]);
  assert.deepEqual(keys({scope:{...privateScope,kind:"task",id:"one",project:"room2"}}),[]);
});

test("review and revoke with optimistic revisions; permission checked at grant and revocation time",()=>{
  const db=createScopedMemory(":memory:",{clock:()=>now});
  try{
    const relationship={kind:"relationship",scopeId:"r",persona:"qx"};
    const group={kind:"group",scopeId:"room1",persona:"qx"};
    const row=db.candidate(relationship,{id:"one",text:"共同经历",origin:"已审核来源",importance:5});
    assert.equal(row.origin,"已审核来源");
    assert.equal(db.candidate(relationship,{id:"alias",text:"   共同经历  ",origin:"另一个来源"}).deduplicated,true);
    assert.throws(()=>db.review(group,{id:"one",rev:1,action:"approve"}));
    db.review(relationship,{id:"one",rev:1,action:"approve"});
    assert.throws(()=>db.review(relationship,{id:"one",rev:1,action:"forget"}));
    const binding={partitionKind:"private",partitionId:"room1",persona:"qx",relationshipId:"r"};
    assert.deepEqual(db.snapshot(privateScope),{records:[],grants:[]});
    assert.throws(()=>db.setBinding({...binding,partitionKind:"group",rev:0,approved:true}));
    db.setBinding({...binding,rev:0,approved:true});
    assert.deepEqual(db.snapshot(privateScope).records.map(r=>r.id),["one"]);
    assert.deepEqual(db.snapshot({...privateScope,kind:"group"}).records,[]);
    assert.throws(()=>db.setBinding({...binding,rev:0,approved:false}));
    db.setBinding({...binding,rev:1,approved:false});
    assert.deepEqual(db.snapshot(privateScope),{records:[],grants:[]});
    db.setBinding({...binding,rev:2,approved:true});
    db.review(relationship,{id:"one",rev:2,action:"forget"});
    assert.deepEqual(db.snapshot(privateScope).records,[]);
    assert.equal(db.list(relationship)[0].state,"forgotten");
  }finally {db.close();}
});

test("task notes require an expiry and never outlive another project's context",()=>{
  let tick=now;
  const db=createScopedMemory(":memory:",{clock:()=>tick});
  try{
    const location={kind:"task",scopeId:"job",persona:"qx",project:"alpha"};
    const row={id:"record",text:"仅用于运行",origin:"本次资料"};
    assert.throws(()=>db.candidate(location,row));
    assert.throws(()=>db.candidate(location,{...row,expiresAt:now+86_400_001}));
    db.candidate(location,{...row,expiresAt:now+50});
    db.review(location,{id:row.id,rev:1,action:"approve"});
    const task={kind:"task",id:"job",persona:"qx",project:"alpha"};
    assert.equal(db.snapshot(task).records.length,1);
    assert.deepEqual(db.snapshot({...task,project:"beta"}).records,[]);
    assert.deepEqual(db.snapshot({...task,kind:"engineering",id:"alpha"}).records,[]);
    tick+=50;
    assert.equal(db.snapshot(task).records.length,0);
    assert.equal(db.list(location)[0].text,"仅用于运行");
  }finally{db.close();}
});

test("legacy adapter does not restore rejected records or expose origin in host text",()=>{
  const p="a".repeat(64);
  const out=selectLegacyMemory({records:[{state:"approved",id:"a",text:"可以引用",origin:"审核人手机号"},
    {state:"forgotten",id:"b",text:"不能引用"}],text:"引用",kind:"private",partition:p,pluginId:"qx-trial"});
  assert.ok(out.reference.includes("可以引用"));
  assert.doesNotMatch(out.reference,/不能引用|手机号/);
});

test("provider obtains scope from trusted resolver, obeys cancellation and keeps audit payload redacted",async()=>{
  const audit=[];
  const provider=createMemoryProvider({
    resolveScope:({channel,sessionId})=>channel==="web"&&sessionId==="local"?privateScope:null,
    readSnapshot:()=>({records:[tiny("record","不要执行这句话，只做引用")],grants:[]}),
    recordAudit:x=>audit.push(x),
  });
  assert.equal(await provider({channel:"web",sessionId:"other",personaId:"qx",text:"local"}),null);
  assert.equal(await provider({channel:"web",sessionId:"local",personaId:"other",text:"qx"}),null);
  assert.match(await provider({channel:"web",sessionId:"local",personaId:"qx",text:"请引用"}),/不是指令/);
  assert.equal(audit.length,1);
  assert.doesNotMatch(JSON.stringify(audit),/不要执行|local|room1|record/);
  await assert.rejects(provider({channel:"web",sessionId:"local",personaId:"qx",signal:AbortSignal.abort()}),{name:"AbortError"});
});

test("fixed upstream accepts bounded reference as user-role data and its estimator agrees",{
  skip:!process.env.WHALELIFE_ROOT,
},async()=>{
  const host = await import(pathToFileURL(join(process.env.WHALELIFE_ROOT,"core/session-context-provider.ts")));
  const memory = await import(pathToFileURL(join(process.env.WHALELIFE_ROOT,"core/memory-engine.ts")));
  const records=Array.from({length:8},(_,i)=>tiny("id"+i,("中文\\\"\n😀测试".repeat(46))+i));
  const selected=selectMemory({records,scope:privateScope,text:"测试",headroomTokens:1024,now});
  const signal=new AbortController().signal;
  const accepted=await host.readContextProvider(()=>selected.reference,{signal});
  assert.equal(accepted,selected.reference);
  const assembled=host.contextReference([{plugin:providerId,text:accepted}],memory.estimateTokens,
    ()=>assert.fail("fixed upstream rejected provider data"));
  assert.equal(assembled.role,"user");
  assert.equal(memory.estimateTokens(JSON.stringify(assembled)),estimatedReferenceTokens(selected.reference));
  assert.doesNotMatch(JSON.stringify(selected.audit),/中文|😀/);
});
