import {createServer} from "node:http";
import {once} from "node:events";
import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readdir,readFile,rm} from "node:fs/promises";
import {join,resolve} from "node:path";
import {tmpdir} from "node:os";
import {setTimeout as delay} from "node:timers/promises";
import {start} from "./gateway.mjs";
const hostRoot=process.env.WHALELIFE_ROOT??resolve("../wl-validation/upstream");
const privateMsg={kind:"private",room:"same",sender:"user",messageId:"m1",text:"PRIVATE_ONLY_CANARY",addressed:true};
const group={...privateMsg,kind:"group",text:"公开消息"};
test("the real HTTP entry point runs partitioned WhaleLife rooms, safe tool job and durable local return designation", {timeout:60000},async t=>{
  const dataRoot=await mkdtemp(join(tmpdir(),"qx-integration-"));
  let app;
  t.after(async()=>{await app?.close();await rm(dataRoot,{recursive:true,force:true});});
  async function launch(){app=await start({hostRoot,dataRoot});}
  await launch();
  async function status(){return (await fetch(app.url+"/api/status")).json();}
  let token=(await status()).token;
  assert.equal((await status()).identity.name,"千星");
  const release=JSON.parse(await readFile(new URL("./desktop-release.json",import.meta.url),"utf8"));
  assert.equal((await status()).version,release.version);
  const endpoint=JSON.parse(await readFile(join(dataRoot,"gateway.endpoint.json"),"utf8"));
  assert.equal(endpoint.url,app.url);
  assert.equal(endpoint.instance,(await status()).instance);
  async function post(path,data,headers={}){
    const res=await fetch(app.url+path,{method:"POST",headers:{"Content-Type":"application/json","X-QX-Token":token,...headers},body:JSON.stringify(data)});
    return [res.status,await res.json()];
  }
  async function list(){
    const r=await fetch(app.url+"/api/jobs",{headers:{"X-QX-Token":token}});
    return (await r.json()).jobs;
  }
  assert.equal((await fetch(app.url)).status,200);
  assert.equal((await fetch(app.url+"/app.js")).status,200);
  assert.equal((await fetch(app.url+"/api/jobs")).status,403);
  assert.equal((await post("/api/chat",privateMsg,{Origin:"http://example.invalid"}))[0],403);
  assert.deepEqual(await post("/api/chat",{...group,addressed:false}),[200,{status:"silent"}]);
  assert.equal((await readdir(dataRoot)).filter(f=>f.startsWith("whale-")).length,0);
  const [a,b]=await Promise.all([post("/api/chat",privateMsg),post("/api/chat",group)]);
  assert.equal(a[0],200,JSON.stringify(a));assert.equal(b[0],200,JSON.stringify(b));
  assert.equal(a[1].status,"generated");assert.equal(b[1].status,"generated");
  assert.match(a[1].text,/PRIVATE_ONLY_CANARY/);
  assert.doesNotMatch(b[1].text,/PRIVATE_ONLY_CANARY/);
  assert.equal((await post("/api/chat",group))[1].duplicate,true);
  const roots=(await readdir(dataRoot)).filter(f=>f.startsWith("whale-"));
  assert.equal(roots.length,2);
  const w={kind:"private",room:"same",revision:0};
  const plan=await post("/api/world",{...w,action:"add",time:"19:00",label:"QX_LIFE_FIXTURE"});
  assert.equal(plan[0],200,JSON.stringify(plan));
  assert.equal(plan[1].world.rows[0].label,"QX_LIFE_FIXTURE");
  assert.equal((await post("/api/world",{...w,kind:"group",action:"status",status:"blocked"}))[0],403);
  assert.equal((await post("/api/world",{...w,action:"status",status:"stale"}))[0],409);
  const receipt=await post("/api/jobs",{id:"job1",text:"甲乙\n\n丙丁"});
  assert.equal(receipt[0],202,JSON.stringify(receipt));
  let job;
  for(let attempts=0;attempts<160;attempts++){
    [job]=await list();if(!["running","queued"].includes(job?.status))break;
    await delay(50);
  }
  assert.equal(job?.status,"succeeded",JSON.stringify(job));
  assert.match(job.result,/6 字符，2 段/);
  assert.equal((await post("/api/jobs",{id:"job1",text:"different"}))[0],409);
  assert.equal((await post("/api/jobs/return",{id:"job1",room:"same"}))[1].job.room,"same");
  const inbox= (kind,room)=>fetch(app.url+`/api/returns?kind=${kind}&room=${room}`,{headers:{"X-QX-Token":token}});
  assert.equal((await inbox("group","same")).status,403);
  assert.deepEqual(await (await inbox("private","wrong")).json(),{returns:[]});
  assert.match((await (await inbox("private","same")).json()).returns[0].result,/6 字符/);
  await assert.rejects(start({hostRoot,dataRoot}),/EEXIST/);
  await app.close();
  await assert.rejects(readFile(join(dataRoot,"gateway.endpoint.json"),"utf8"),{code:"ENOENT"});
  await launch();
  token=(await status()).token;
  assert.equal((await post("/api/chat",group))[1].duplicate,true);
  assert.equal((await list())[0].room,"same");
  const getWorld=async (kind,room)=>fetch(app.url+"/api/world?"+new URLSearchParams({kind,room}),{headers:{"X-QX-Token":token}});
  assert.equal((await (await getWorld("private","same")).json()).world.rows[0].label,"QX_LIFE_FIXTURE");
  assert.deepEqual((await (await getWorld("private","other")).json()).world.rows,[]);
  assert.equal((await getWorld("group","same")).status,403);
  assert.equal((await post("/api/admin/stop",{confirm:false}))[0],409);
  assert.equal((await post("/api/admin/stop",{confirm:true}))[0],200);
  for(let n=0;n<200;n++){
    if(!(await readdir(dataRoot)).includes("gateway.endpoint.json"))break;
    await delay(20);
  }
  assert.ok(!(await readdir(dataRoot)).includes("gateway.endpoint.json"));
});

test("actual OpenAI-compatible HTTP requests using a loopback SSE fixture do not mix private history into group", {timeout:45000}, async t=>{
  const dataRoot=await mkdtemp(join(tmpdir(),"qx-live-http-"));
  const requests=[];
  const model=createServer(async(req,res)=>{
    const endpoint=new URL(req.url,"http://127.0.0.1").pathname;
    if(req.method==="GET"&&endpoint==="/v1/models"){
      res.writeHead(200,{"Content-Type":"application/json"});
      res.end(JSON.stringify({object:"list",data:[{id:"qx-local-http-fixture",object:"model"}]}));return;
    }
    if(req.method!=="POST"||endpoint!=="/v1/chat/completions"){res.writeHead(404).end();return;}
    const chunks=[];for await(const x of req)chunks.push(x);
    let request;
    try{request=JSON.parse(Buffer.concat(chunks).toString("utf8"));}
    catch{res.writeHead(400).end();return;}
    requests.push(request);
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    res.end('data: {"choices":[{"delta":{"content":"本地 SSE 测试成功"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  model.listen(0,"127.0.0.1");
  await once(model,"listening");
  let app;
  t.after(async()=>{await app?.close(); model.closeAllConnections();await new Promise(r=>model.close(r));await rm(dataRoot,{recursive:true,force:true});});
  const fake={baseUrl:`http://127.0.0.1:${model.address().port}/v1`,model:"qx-local-http-fixture",apiKey:"synthetic"};
  app=await start({hostRoot,dataRoot,profiles:{private:fake,group:fake}});
  const status=await (await fetch(app.url+"/api/status")).json();
  assert.equal(status.mode,"opt-in-model");
  async function post(path,data){
    const r=await fetch(app.url+path,{method:"POST",headers:{"Content-Type":"application/json","X-QX-Token":status.token},body:JSON.stringify(data)});
    return [r.status,await r.json()];
  }
  const n={kind:"private",room:"same",id:"fact1"};
  assert.equal((await post("/api/notes",{...n,text:"QX_APPROVED_NOTE_CANARY",origin:"synthetic"}))[1].note.state,"candidate");
  assert.equal((await post("/api/world",{kind:"private",room:"same",revision:0,action:"status",status:"QX_LIFE_PRIVATE_STATUS"}))[0],200);
  assert.match((await post("/api/chat",privateMsg))[1].text,/本地 SSE 测试成功/);
  assert.doesNotMatch(JSON.stringify(requests[0]),/QX_APPROVED_NOTE_CANARY/);
  assert.equal((await post("/api/notes/review",{...n,kind:"group",rev:1,action:"approve"}))[0],409);
  assert.equal((await post("/api/notes/review",{...n,rev:1,action:"approve"}))[1].note.state,"approved");
  assert.equal((await post("/api/notes/review",{...n,rev:1,action:"reject"}))[0],409);
  assert.match((await post("/api/chat",group))[1].text,/本地 SSE 测试成功/);
  assert.doesNotMatch(JSON.stringify(requests[1]),/PRIVATE_ONLY_CANARY|QX_APPROVED_NOTE_CANARY/);
  assert.match((await post("/api/chat",{...privateMsg,messageId:"m2",text:"PRIVATE_FOLLOWUP"}))[1].text,/本地 SSE 测试成功/);
  assert.match(JSON.stringify(requests[2]),/PRIVATE_ONLY_CANARY/);
  assert.match(JSON.stringify(requests[2]),/QX_APPROVED_NOTE_CANARY/);
  assert.equal((await post("/api/notes/review",{...n,rev:2,action:"forget"}))[1].note.state,"forgotten");
  assert.equal((await post("/api/chat",{...privateMsg,messageId:"m3",text:"PRIVATE_RECHECK"}))[0],200);
  assert.doesNotMatch(JSON.stringify(requests[3]),/QX_APPROVED_NOTE_CANARY/);
  assert.equal(requests.length,4);
  assert.doesNotMatch(JSON.stringify(requests),/QX_LIFE_PRIVATE_STATUS/);
});
