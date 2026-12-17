import {test} from "node:test";
import assert from "node:assert/strict";
import {access,mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {start} from "./gateway.mjs";
const hostRoot=process.env.WHALELIFE_ROOT??resolve("../wl-validation/upstream");
test("a diagnostic room starts on demand, releases idle workers, and reopens the same durable room",{timeout:25000},async t=>{
  const dataRoot=await mkdtemp(join(tmpdir(),"qx-idle-"));
  let app;
  t.after(async()=>{await app?.close();await rm(dataRoot,{recursive:true,force:true});});
  app=await start({hostRoot,dataRoot,idleWorkerMs:100});
  const status=async()=>(await fetch(app.url+"/api/status")).json();
  const {token}=await status();
  const say=async()=>(await fetch(app.url+"/api/chat",{method:"POST",
    headers:{"Content-Type":"application/json","X-QX-Token":token},
    body:JSON.stringify({kind:"private",room:"test",sender:"user",messageId:"id-1",text:"合成输入"}),
  })).json();
  assert.equal((await status()).workers.resident,0);
  const first=await say();
  assert.equal(first.status,"generated",JSON.stringify(first));
  assert.equal((await status()).workers.resident,1);
  const until=Date.now()+7500;
  while((await status()).workers.resident>0&&Date.now()<until)await delay(40);
  assert.equal((await status()).workers.resident,0);
  const reopened=await say();
  assert.equal(reopened.duplicate,true,JSON.stringify(reopened));
  assert.equal(reopened.sessionId,first.sessionId);
});

test("concurrent diagnostic shutdown waits for durable lock cleanup for both callers",async t=>{
  const dataRoot=await mkdtemp(join(tmpdir(),"qx-idle-close-"));
  let app;
  t.after(async()=>{await app?.close();await rm(dataRoot,{recursive:true,force:true});});
  app=await start({hostRoot,dataRoot});
  const lock=join(dataRoot,"gateway.lock");
  await access(lock);
  const closing=app.close();
  let secondFailure;
  try {
    await app.close();
    await assert.rejects(access(lock),{code:"ENOENT"});
  } catch(e) {secondFailure=e;}
  await closing;
  if(secondFailure)throw secondFailure;
});
