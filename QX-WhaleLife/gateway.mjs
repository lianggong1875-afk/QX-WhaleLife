import {createRequire} from "node:module";
import {createServer} from "node:http";
import {fork,execFileSync} from "node:child_process";
import {createHash,randomBytes,randomUUID} from "node:crypto";
import {mkdir,open,readFile,readdir,realpath,rm} from "node:fs/promises";
import {resolve,join,relative,isAbsolute} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {identity,id,route,scope,snippet} from "./policy.mjs";
import {createWorld} from "./native-life/world.mjs";
import {createNotes} from "./notes.mjs";
import {selectLegacyMemory} from "./memory/core/select.mjs";
import {mountQQ,parseQQConfig} from "./native-life/onebot.mjs";
import {createJobs} from "./jobs.mjs";
import {HOST_PIN} from "./native-runtime/host-release.mjs";
const here=resolve(fileURLToPath(new URL(".",import.meta.url)));
const marker="QX_WHALELIFE_TRIAL_V2\n";
const validHost=(host,port)=>host==="127.0.0.1:"+port;
const MAX_BODY=24000;
class InputError extends Error { constructor(message,status=400){super(message);this.status=status;} }
async function body(req){
  if(req.headers["content-type"]?.split(";")[0]!=="application/json") throw new InputError("仅支持 JSON",415);
  const parts=[];let total=0;
  for await(const b of req){ total+=b.length;if(total>MAX_BODY) throw new InputError("请求太大",413);parts.push(b); }
  let v;
  try {v=JSON.parse(Buffer.concat(parts).toString("utf8"));} catch {throw new InputError("JSON 格式错误");}
  if(!v||typeof v!=="object"||Array.isArray(v)) throw new InputError("需要 JSON 对象");
  return v;
}
function profile(v){
  if(!v) return null;
  const u=new URL(v.baseUrl);
  if(u.username||u.password||u.search||u.hash||!(u.protocol==="https:"||
    u.protocol==="http:"&&["127.0.0.1","localhost","[::1]"].includes(u.hostname))) throw Error("模型地址须为 HTTPS 或本机 HTTP");
  if(typeof v.model!=="string"||!v.model.trim()||typeof v.apiKey!=="string") throw Error("模型配置不完整");
  return {baseUrl:u.href,model:v.model,apiKey:v.apiKey};
}
function requestClose(close){
  void close().catch(error=>{
    console.error(error.message);process.exitCode=1;
  });
}
export async function start({hostRoot,dataRoot,port=0,profiles={},qq,idleWorkerMs=120000}){
  if(!Number.isSafeInteger(idleWorkerMs)||idleWorkerMs<50||idleWorkerMs>3600000) throw Error("无效空闲回收时间");
  if(!hostRoot||!dataRoot) throw Error("必须明示上游和独立试验数据目录");
  hostRoot=await realpath(resolve(hostRoot));dataRoot=resolve(dataRoot);
  const rev=execFileSync("git",["-C",hostRoot,"rev-parse","HEAD"],{encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();
  if(rev!==HOST_PIN||execFileSync("git",["-C",hostRoot,"status","--porcelain","--untracked-files=no"],{encoding:"utf8"}).trim()) throw Error("上游需为安装依赖后的干净锁定版本");
  const qqConfig=parseQQConfig(qq);
  const models={private:profile(profiles.private),group:profile(profiles.group),engineering:profile(profiles.engineering)};
  await mkdir(dataRoot,{recursive:true,mode:0o700}); dataRoot=await realpath(dataRoot);
  const within=(a,b)=>{const r=relative(a,b);return r===""||(!r.startsWith("..")&&!isAbsolute(r));};
  if(within(hostRoot,dataRoot)||within(dataRoot,hostRoot)) throw Error("数据目录与上游必须互相独立");
  let stateLock,sourceHold,server,jobs,notes,world,qqBridge,endpointRecord,stopping=false,closing;
  const work=new Map();
  const lock=join(dataRoot,"gateway.lock");
  const sourceLock=join(here,"gateway.source.lock");
  const instance=randomUUID();
  function stopEntry(entry){
    if(!entry?.child||entry.child.exitCode!==null||entry.child.signalCode!==null) return Promise.resolve();
    return new Promise(resolveDone=>{
      const timer=setTimeout(()=>entry.child.kill("SIGKILL"),2200);
      timer.unref();
      entry.child.once("exit",()=>{clearTimeout(timer);resolveDone();});
      if(entry.child.connected) entry.child.send({op:"stop"},()=>{});
    });
  }
  function close(){
    return closing??=Promise.resolve().then(async()=>{
      const listener=server?.listening?new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve())):undefined;
      server?.closeAllConnections();
      const results=await Promise.allSettled([
        listener,...[jobs,qqBridge,notes,world].map(resource=>Promise.resolve().then(()=>resource?.close())),
        ...[...work.values()].map(entry=>entry.retiring??stopEntry(entry))
      ]);
      const cleanup=await Promise.allSettled([
        stateLock&&stateLock.close().then(async()=>{
          try{if(endpointRecord)await rm(endpointRecord,{force:true});}finally{await rm(lock,{force:true});}
        }),
        sourceHold&&sourceHold.close().then(()=>rm(sourceLock,{force:true}))
      ]);
      const errors=[...results,...cleanup].filter(r=>r.status==="rejected").map(r=>r.reason);
      if(errors.length)throw new AggregateError(errors,"千星试验服务没有完全关闭");
    });
  }
  try{
    const existing=await readdir(dataRoot);
    if(existing.length&&await readFile(join(dataRoot,"qx-trial.marker"),"utf8").catch(()=>null)!==marker) throw Error("数据目录非空且不是千星试验目录");
    sourceHold=await open(sourceLock,"wx",0o600);
    stateLock=await open(lock,"wx",0o600);
    await (await open(join(dataRoot,"qx-trial.marker"),"a",0o600)).close();
    const {writeFile}=await import("node:fs/promises");
    await writeFile(join(dataRoot,"qx-trial.marker"),marker,{mode:0o600});
    const rootFor=async key=>{
      const p=join(dataRoot,"whale-"+key);
      await mkdir(p,{mode:0o700}).catch(e=>{if(e.code!=="EEXIST") throw e;});
      if(await realpath(p)!==p) throw Error("不接受重定向试验数据目录");
      return p;
    };
    async function worker(key,kind,workerProfile){
      if(closing||stopping) throw Error("closing");
      const prior=work.get(key);
      if(prior?.retiring){await prior.retiring;return worker(key,kind,workerProfile);}
      if(prior)return prior.ready;
      if(work.size>=16) throw new InputError("试验区最多同时打开 16 个空间",429);
      // Claim the key synchronously before awaiting mkdir, to prevent split workers on concurrent ingress.
      let resolveReady,rejectReady;
      const ready=new Promise((yes,no)=>{resolveReady=yes;rejectReady=no;});
      work.set(key,{ready,child:null});
      try{
        const root=await rootFor(key);
        if(closing||stopping) throw Error("closing");
        const env={PATH:process.env.PATH??"",SystemRoot:process.env.SystemRoot??"",TEMP:process.env.TEMP??"",TMP:process.env.TMP??""};
        if(workerProfile) env.QX_WORKER_PROFILE=JSON.stringify(workerProfile);
        const child=fork(join(here,"worker.mjs"),[hostRoot,root,kind],{env,stdio:["ignore","ignore","ignore","ipc"],execArgv:[]});
        const entry={ready,child,pending:new Map(),checkedOut:0,idleTimer:null,retiring:null};
        work.set(key,entry);
        const timer=setTimeout(()=>{rejectReady(Error("WhaleLife 启动超时"));child.kill();},15000);
        child.on("message",m=>{
          if(Object.hasOwn(m,"ready")){
            clearTimeout(timer);
            if(m.ready)resolveReady(entry);else{rejectReady(Error("WhaleLife 启动失败"));child.kill();}
            return;
          }
          const settle=entry.pending.get(m.req);if(settle)settle(m);
        });
        function died(){
          clearTimeout(timer);
          clearTimeout(entry.idleTimer);
          if(work.get(key)===entry)work.delete(key);
          rejectReady(Error("WhaleLife 工作进程退出"));
          for(const finish of [...entry.pending.values()])finish({ok:false,uncertain:true});
        }
        child.once("error",died);child.once("exit",died);
      }catch(error){work.delete(key);rejectReady(error);}
      return ready;
    }
    const scheduleIdle=(key,entry)=>{
      clearTimeout(entry.idleTimer);
      if(closing||stopping||entry.pending.size||entry.checkedOut||entry.retiring||work.get(key)!==entry) return;
      entry.idleTimer=setTimeout(()=>{
        if(closing||stopping||entry.pending.size||entry.checkedOut||entry.retiring||work.get(key)!==entry) return;
        entry.retiring=stopEntry(entry).then(()=>{if(work.get(key)===entry)work.delete(key);});
      },idleWorkerMs);
      entry.idleTimer.unref();
    };
    async function call(key,kind,op,data,signal,workerProfile=models[kind]){
      signal?.throwIfAborted();
      const entry=await worker(key,kind,workerProfile);
      const {child,pending}=entry;
      clearTimeout(entry.idleTimer);
      entry.checkedOut++;
      try{
        signal?.throwIfAborted();
        if(pending.size>=16)throw new InputError("该空间请求队列已满",429);
        const req=randomUUID();
        return await new Promise((ok,no)=>{
          function finish(m){clearTimeout(timer);pending.delete(req);signal?.removeEventListener("abort",abort);if(m.ok)ok(m.value);else no(Object.assign(Error("任务未确认完成"),{uncertain:!!m.uncertain}));}
          function abort(){
            if(child.connected)child.send({op:"abort",req},()=>{});
            if(kind==="engineering"){
              // An interrupted engineering runner gets retired before the outcome is recorded.
              entry.retiring??=stopEntry(entry);
              void entry.retiring.then(()=>finish({ok:false,uncertain:true}));
            }else finish({ok:false,uncertain:true});
          }
          const timer=setTimeout(abort,45000);
          pending.set(req,finish);signal?.addEventListener("abort",abort,{once:true});
          child.send({req,op,data},error=>{if(error)finish({ok:false});});
        });
      }finally{entry.checkedOut--;scheduleIdle(key,entry);}
    }
    jobs=createJobs(join(dataRoot,"jobs.sqlite"),({id,text,signal})=>call("engineering","engineering","execute",{id,text},signal));
    notes=createNotes(join(dataRoot,"notes.sqlite"));
    world=createWorld(join(dataRoot,"life-world.sqlite"));
    const pickNotes=(partition,kind,text)=>selectLegacyMemory({
      records:notes.list(partition),kind,partition,text,pluginId:"qx-trial",
    }).reference;
    // Use the same locked ws dependency as the pinned WhaleLife host.
    if(qqConfig) {
      const WebSocket=createRequire(join(hostRoot,"package.json"))("ws");
      qqBridge=mountQQ({WebSocket,config:qqConfig,database:join(dataRoot,"qq-receipts.sqlite"),
        async runTurn(msg,account){
          const partition=createHash("sha256").update(JSON.stringify(["qx-qq-v1",account,msg.kind,msg.peer])).digest("hex");
          return call(partition,msg.kind,"chat",{message:{peer:"qq-"+msg.peer,
            sender:"qq-"+msg.sender,messageId:"qq-"+msg.message,text:msg.text},reference:pickNotes(partition,msg.kind,msg.text)},
            undefined, qqConfig.modelMode==="configured"?models[msg.kind]:null);
        },
      });
    }
    const token=randomBytes(32).toString("hex");
    const version=JSON.parse(await readFile(join(here,"desktop-release.json"),"utf8")).version;
    function worldScope(kind,room) {
      if(kind!=="private")throw new InputError("生活世界只在所选私聊房间可用",403);
      try{return {kind,partition:scope(kind,room)};}catch(e){throw new InputError(e.message);}
    }
    function worldCall(fn){try{return fn();}catch(e){if(e.statusCode)throw new InputError(e.message,e.statusCode);throw e;}}
    const staticFiles=new Map([["/","index.html"],["/app.js","app.js"],["/style.css","style.css"]]);
    server=createServer(async(req,res)=>{
      res.setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");
      res.setHeader("Content-Security-Policy","default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
      const localPort=server.address()?.port;
      const json=(s,data)=>{if(!res.destroyed){res.writeHead(s,{"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify(data));}};
      try{
        if(!validHost(req.headers.host,localPort)||req.headers.origin&&req.headers.origin!=="http://127.0.0.1:"+localPort) throw new InputError("仅支持本地同源操作",403);
        const url=new URL(req.url,"http://127.0.0.1");
        const p=url.pathname;
        if(stopping) throw new InputError("服务正在停止",503);
        if(req.method==="GET"&&staticFiles.has(p)){
          const f=staticFiles.get(p);
          const mime=f.endsWith(".html")?"text/html":f.endsWith(".js")?"text/javascript":"text/css";
          const bytes=await readFile(join(here,"ui",f));
          res.writeHead(200,{"Content-Type":mime+"; charset=utf-8"});res.end(bytes);return;
        }
        if(req.method==="GET"&&p==="/api/status") return json(200,{identity,version,instance,pid:process.pid,mode:Object.values(models).some(Boolean)?"opt-in-model":"offline",token,workers:{resident:work.size,ready:[...work.values()].filter(e=>e.child&&!e.retiring).length},qq:qqBridge?.status()??{state:"disabled"}});
        if(req.headers["x-qx-token"]!==token) throw new InputError("需要本次控制台令牌",403);
        if(req.method==="GET"&&p==="/api/world")
          return json(200,{world:worldCall(()=>world.get(worldScope(url.searchParams.get("kind"),url.searchParams.get("room"))))});
        if(req.method==="GET"&&p==="/api/jobs")return json(200,{jobs:jobs.list()});
        if(req.method==="GET"&&p==="/api/returns"){
          if(url.searchParams.get("kind")!=="private")throw new InputError("回传收件箱只对私聊开放",403);
          let room;try{room=id(url.searchParams.get("room"));}catch(e){throw new InputError(e.message);}
          return json(200,{returns:jobs.returns(room)});
        }
        if(req.method==="GET"&&p==="/api/notes"){
          let k;try{k=scope(url.searchParams.get("kind"),url.searchParams.get("room"));}catch(e){throw new InputError(e.message);}
          return json(200,{notes:notes.list(k)});
        }
        if(req.method!=="POST")throw new InputError("未知入口",404);
        const v=await body(req);
        if(stopping) throw new InputError("服务正在停止",503);
        if(p==="/api/world")
          return json(200,{world:worldCall(()=>world.update(worldScope(v.kind,v.room),v))});
        if(p==="/api/admin/stop"){
          if(v.confirm!==true)throw new InputError("需要明确停止此服务",409);
          if(jobs.hasActive() || [...work.values()].some(x=>!x.child || x.pending.size || x.checkedOut) ||
             (qqBridge && qqBridge.status().activeTurns>0))
            throw new InputError("正在处理任务或对话，请完成后再停止",409);
          // Freeze all admissions before publishing the success response. The
          // actual close starts after the reply is flushed.
          stopping=true;qqBridge?.freeze();
          // Reply first; normal close then releases both locks and owned workers.
          res.once("finish",()=>setImmediate(()=>requestClose(close)));
          return json(200,{status:"stopping"});
        }
        if(p==="/api/chat"){
          let r;try{r=route(v);}catch(e){throw new InputError(e.message);}
          if(!r.allow)return json(200,{status:"silent"});
          return json(200,await call(r.partition,r.kind,"chat",{message:{peer:r.room,sender:r.sender,messageId:r.messageId,text:r.text},reference:pickNotes(r.partition,r.kind,r.text)}));
        }
        if(p==="/api/notes"||p==="/api/notes/review"){
          try{
            const k=scope(v.kind,v.room);
            return json(200,{note:p==="/api/notes"?notes.candidate(k,v):notes.review(k,v)});
          }catch(e){throw new InputError(e.message,409);}
        }
        if(p.startsWith("/api/jobs")){
          try {
            id(v.id);
            if(p==="/api/jobs")return json(202,{job:await jobs.submit({id:v.id,text:snippet(v.text)})});
            if(p==="/api/jobs/cancel")return json(200,{job:await jobs.cancel(v.id)});
            if(p==="/api/jobs/return")return json(200,{job:await jobs.handoff({id:v.id,room:id(v.room)})});
          }catch(e){throw new InputError(e.message,409);}
        }
        throw new InputError("未知入口",404);
      }catch(e){json(e.status??503,{error:e.status?e.message:"请求未完成，未确认结果"});}
    });
    server.requestTimeout=50000;
    await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(port,"127.0.0.1",resolve);});
    const url="http://127.0.0.1:"+server.address().port;
    const endpointPath=join(dataRoot,"gateway.endpoint.json");
    const file=await open(endpointPath,"wx",0o600).catch(async e=>{
      if(e.code!=="EEXIST")throw e;
      // A persisted endpoint is only a convenience. There is no need to overwrite links.
      const {lstat}=await import("node:fs/promises");
      const stat=await lstat(endpointPath);
      if(!stat.isFile()||stat.isSymbolicLink())throw e;
      await rm(endpointPath);
      return open(endpointPath,"wx",0o600);
    });
    endpointRecord=endpointPath;
    try{await file.writeFile(JSON.stringify({url,pid:process.pid,instance,identity:identity.id}));}finally{await file.close();}
    return {url,close};
  } catch(error) {
    try{await close();}catch(shutdown){throw new AggregateError([error,shutdown],"千星试验服务启动失败，且未能完全清理");}
    throw error;
  }
}
if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [, , hostRoot,dataRoot,configPath]=process.argv;
  const config=configPath?JSON.parse(await readFile(resolve(configPath),"utf8")):{};
  const wrapped=Object.hasOwn(config,"profiles")||Object.hasOwn(config,"qq");
  const app=await start({hostRoot,dataRoot,profiles:wrapped?(config.profiles??{}):config,qq:wrapped?config.qq:undefined});
  console.log(app.url);
  for(const sig of ["SIGTERM","SIGINT"])process.once(sig,()=>requestClose(app.close));
}
