import {mountLifeAssets} from "./assets-native.ts";
import {isMoveDataRoot,readTrialBinding,signMoveTurn} from "./move-v10/trial-gate.mjs";
import {mountPrivate} from "./private-native.ts";
import {mountQQConsole} from "./qq-native.ts";
import {mountThoughts} from "./thought-native.ts";
import {mountRegistry} from "./registry-v10.ts";
import {mountMovePage} from "./move-native-v10.ts";
import {mountHome} from "./home-v10/mount.mjs";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {randomUUID} from "node:crypto";
import {createScopedMemory} from "./memory-v05/store.mjs";
import {validId} from "./memory-v05/select.mjs";
import {createLifecycleLedger} from "./memory-v06/store.mjs";
import {createLifecycleProvider} from "./memory-v06/lifecycle.mjs";
import {mountSemantic} from "./semantic-native-v07.ts";
import {createAutoRecallPolicy} from "./memory-v08/auto-recall.mjs";
import {mountV07} from "./native-v07.ts";
import {mountNovelArt} from "./novel-native-v08.ts";
import {openTools} from "./tools-v06/index.mjs";
import {createLifeEngine,createLifeScheduler} from "./world-v06.mjs";
import {applyAppointment,readAppointment} from "./chat-appointments.mjs";
import {createWorld} from "./world.mjs";
import {mountCapabilities} from "./capabilities/catalog.mjs";
import {bookmarksCapability} from "./capabilities/bookmarks/index.mjs";

const base = "/plugins/qx-life/";
const scope = Object.freeze({kind:"private",partition:"native-desktop-owner"});
const headers = {"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
const send = (res:any,status:number,data:unknown) => {
  res.writeHead(status, {...headers,"Content-Type":"application/json; charset=utf-8"});
  res.end(JSON.stringify(data));
};

export function apply(ctx:any) {
  const dataRoot=fileURLToPath(new URL("../../..",import.meta.url)).replace(/[\\/]$/u,"");
  const isolatedMove=isMoveDataRoot(dataRoot);

  // Only installed by the private native runtime. No per-session selector in these routes.
  // Durable data is a sibling of plugins, not inside replaceable program files.
  const db = createWorld(fileURLToPath(new URL("../../qx-life.sqlite",import.meta.url)));
  ctx.effect(() => () => db.close());
  const review=createScopedMemory(fileURLToPath(new URL("../../qx-reviewed-memory.sqlite",import.meta.url)),{archiveOnly:!isolatedMove});
  ctx.effect(()=>()=>review.close());
  const world=createLifeEngine(fileURLToPath(new URL("../../qx-world-v06.sqlite",import.meta.url)));
  ctx.effect(()=>()=>world.close());
  let lastChatActionOutcome:string|null=null;
  let schedulerFault=false;
  const scheduleWake=createLifeScheduler(world,{onError:()=>{schedulerFault=true;}});
  ctx.effect(()=>()=>scheduleWake.close());
  const ledger=createLifecycleLedger(fileURLToPath(new URL("../../qx-evidence-v06.sqlite",import.meta.url)));
  ctx.effect(()=>()=>ledger.close());
  const tools=openTools(fileURLToPath(new URL("../../qx-specialties-v06.sqlite",import.meta.url)));
  ctx.effect(()=>()=>tools.close());
  ctx.on("channel/message",async(row:any)=>{
    if(ctx.signal.aborted||isolatedMove) return;
    const command=readAppointment(row);
    if(!command)return;
    try{
      let allowReview=false;
      if(row.peer===row.session&&(command.nextAction||command.action!=="schedule")){
        const route=await ctx.memory.localFacts(row.session,{scopeOnly:true});
        allowReview=!!route?.current&&typeof route.binding==="string";
      }
      if(ctx.signal.aborted||(command.nextAction&&!allowReview))return;
      lastChatActionOutcome=applyAppointment(world,command,allowReview)?"已处理聊天中的明确约定。":"没有唯一匹配的约定；未修改。";
    }catch{lastChatActionOutcome="未能处理聊天中的约定；请检查时间或重名事项。";}
  });
  let assets:any;
  mountRegistry(ctx);
  mountMovePage(ctx,{dataRoot,isolatedMove});
  const legacyIdeas=isolatedMove?null:mountHome(ctx,{
    file:fileURLToPath(new URL("../../qx-home-v10.sqlite",import.meta.url)),
    async resolveOwnerSession(){
      const persona=await ctx.sessions.currentPersona();
      const sessionId=await ctx.sessions.current();
      // Upstream Web route auth is already passed. Derive current owner room from the host,
      // never a body header, query string, or imported memory field.
      return persona==="qx"&&/^web_[a-f0-9]{32}$/u.test(sessionId)?{ownerVerified:true,kind:"private",ownerId:"native-owner",sessionId}:null;
    },
  });
  const recentSelections=new Map<string,unknown>();
  const recall={
    pluginId:"qx-life",
    resolveScope:({sessionId,channel,persona}:any)=>channel==="web"&&persona==="qx"&&validId(sessionId)
      ?{kind:"private",id:sessionId,persona}:null,
    readSnapshot:(value:any)=>{
      const active=normal.sessionNotes(value.id).filter((r:any)=>r.state==="approved");
      return {records:[...active,...ledger.snapshot(value,[],{worldOnly:true}).records],grants:[]};
    },
    recordAudit:(value:any,scope:any)=>{
      if(!validId(scope?.id))return;
      recentSelections.delete(scope.id);
      recentSelections.set(scope.id,value);
      if(recentSelections.size>32)recentSelections.delete(recentSelections.keys().next().value!);
    },
  };
  const semantic=isolatedMove?null:mountSemantic(ctx,{...recall,fallback:createLifecycleProvider(recall)});
  let normal:any=null;
  let considerContact:(()=>void)|undefined;
  if(!isolatedMove){
    assets=mountLifeAssets(ctx,{dataRoot,world,ownerMemory:()=>normal?.memoryOverview(),
      starReview:()=>normal.starReview(),
      previousIdeas:(id:string)=>(legacyIdeas?.get({kind:"private",ownerId:"native-owner",sessionId:id},{limit:4}).items??[])
        .filter((item:any)=>item.status==="open"||item.status==="planned").map((item:any)=>({title:item.title}))});
    normal=mountPrivate(ctx,dataRoot,world,{assetSummary:assets.chatSummary,letterShelf:assets.letterShelf,readLetter:assets.readLetter,onIdleCycle:(snapshot:any)=>{assets.tick(snapshot);considerContact?.();}});
    const localSwitches=(id:string)=>tools.switches({kind:"private",id});
    mountV07(ctx,world,localSwitches,id=>assets.cottageSnapshot(id),normal.projectExperiences);
    mountNovelArt(ctx,dataRoot,localSwitches);
    const qq=mountQQConsole(ctx,dataRoot,{qqRecall:normal.qqRecall,thoughts:world.thoughts,semantic:normal.semantic});
    considerContact=mountThoughts(ctx,world,qq,assets.rhythm);
  }
  if(isolatedMove){
    ctx.sessions.registerContextProvider(async (input:any)=>{
      if(input.channel!=="web"||input.personaId!=="qx"||!validId(input.sessionId)||
        input.sessionId!==await ctx.sessions.current()||await ctx.sessions.currentPersona()!=="qx")return null;
      input.signal.throwIfAborted();
      try{return signMoveTurn(readTrialBinding(dataRoot),input);}catch{return null;}
    });
  }else{
    const localContext=createAutoRecallPolicy({resolveScope:recall.resolveScope,recall:semantic!.context});
    ctx.sessions.registerContextProvider((input:any)=>normal!.context(input,localContext));
    // Test-only capability sample from the architecture task; opt-in so an
    // ordinary daily session never gains tools it did not ask for.
    if(process.env.QX_ENABLE_BOOKMARKS_SAMPLE==='1'){
      const capabilities=mountCapabilities(ctx,{dataRoot,entries:[bookmarksCapability]});
      ctx.effect(()=>()=>capabilities.dispose());
    }
  }
  for (const [part,type] of [["life.html","text/html"],["life.js","text/javascript"],["thought-ui.js","text/javascript"],["private-ui.js","text/javascript"],["novel-ui.js","text/javascript"],["life.css","text/css"],["registry-ui.js","text/javascript"],["continuity-ui.js","text/javascript"],["continuity-tools-ui.js","text/javascript"]]) {
    ctx.web.page(base+part, async (_req:any,res:any) => {
      const content=await readFile(new URL(part,import.meta.url));
      res.writeHead(200,{...headers,"Content-Type":type+"; charset=utf-8",
        "Content-Security-Policy":"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"});
      res.end(content);
    },part==="life.html"?{title:"千星生活",navigation:true}:undefined);
  }
  if(!isolatedMove)ctx.web.page(base+"private-memory",(_req:any,res:any)=>{
    res.writeHead(302,{...headers,Location:base+"life.html#memory"}).end();
  },{title:"千星·私人记忆"});
  ctx.web.api(base+"memory",async (req:any,res:any,{signal}:any)=>{
    try {
      if (!/^application\/json(?:\s*;.*)?$/i.test(req.headers["content-type"]??""))
        return send(res,415,{error:"只接受 JSON"});
      const parts:Buffer[]=[];
      let size=0;
      for await(const part of req){
        size+=part.length;
        if(size>8192)return send(res,413,{error:"请求太大"});
        parts.push(part);
      }
      signal.throwIfAborted();
      const v=JSON.parse(Buffer.concat(parts).toString("utf8"));
      if(!v||typeof v!=="object"||Array.isArray(v) ||
         Object.keys(v).some(k=>!["action","session","text","origin","importance","id","rev"].includes(k)))
        return send(res,400,{error:"无效操作"});
      const session=await ctx.sessions.current();
      const persona=await ctx.sessions.currentPersona();
      if(persona!=="qx"||!validId(session))return send(res,403,{error:"请先在原生聊天里选择千星会话。"});
      const spec={kind:"private",persona,scopeId:session};
      const opening=v.action==="read"&&v.session===undefined;
      let room:{session:string,name:string,trial?:boolean}|undefined;
      if(opening||v.action==="locate"){
        const sessions=await ctx.sessions.list();
        if(session!==await ctx.sessions.current()||persona!==await ctx.sessions.currentPersona())
          return send(res,409,{error:"当前会话已变更，请刷新后再操作。"});
        signal.throwIfAborted();
        room={session,name:sessions.find((item:any)=>item.id===session)?.name??"当前私聊"};
        if(!opening)return send(res,200,room);
        room.trial=isolatedMove;
      }
      if(!opening&&v.session!==session)return send(res,409,{error:"当前会话已变更，请刷新后再操作。"});
      if(normal){
        const route=await ctx.memory.localFacts(session,{scopeOnly:true});
        signal.throwIfAborted();
        if(!route.current||route.binding==null)return send(res,403,{error:"请选择千星桌面私聊。"});
      }
      if(v.action==="read"){
        const derived=ledger.snapshot({kind:"private",id:session,persona}).records
          .filter((row:any)=>row.state==="approved"&&row.text)
          .map((row:any)=>({...row,origin:"本机约定完成凭据",derived:true}));
        const archive=review.list(spec);
        const notes=normal?normal.sessionNotes(session,archive):archive;
        return send(res,200,{...room,notes:[...notes,...derived],selection:recentSelections.get(session)??null});
      }
      signal.throwIfAborted();
      let withdrawnRevision;
      if(v.action==="forgetEvidence")withdrawnRevision=ledger.withdraw(spec,v).rev;
      else if(normal)normal.editSessionNote(session,review.list(spec),v);
      else if(v.action==="candidate")review.candidate(spec,{id:randomUUID(),text:v.text,origin:v.origin,importance:v.importance});
      else if(["approve","reject","forget"].includes(v.action))review.review(spec,v);
      else return send(res,400,{error:"无效操作"});
      recentSelections.delete(session);
      if(v.action==="forgetEvidence"||v.action==="forget"){
        try{semantic?.forget({kind:"private",id:session,persona},v.id,withdrawnRevision??v.rev+1);}
        catch{ctx.logger.warn("补记已撤回，本机索引清理未完成。");}
      }
      return send(res,200,{ok:true});
    }catch(error:any){
      if(signal.aborted||res.writableEnded)return;
      send(res,error instanceof SyntaxError?400:409,{error:"审核未保存。请检查内容、会话或记录版本后重试。"});
    }
  });
  ctx.web.api(base+"world", async (req:any,res:any,{signal}:any)=>{
    try{
      if(!/^application\/json(?:\s*;.*)?$/i.test(req.headers["content-type"]??""))
        return send(res,415,{error:"只接受 JSON"});
      const parts:Buffer[]=[];let size=0;
      for await (const part of req){
        if((size+=part.length)>8192)return send(res,413,{error:"请求太大"});
        parts.push(part);
      }
      signal.throwIfAborted();
      const v=JSON.parse(Buffer.concat(parts).toString("utf8"));
      if(!v||typeof v!=="object"||Array.isArray(v))return send(res,400,{error:"无效操作"});
      if(await ctx.sessions.currentPersona()!=="qx")return send(res,403,{error:"请先在原生对话里切换到千星。"});
      const session=await ctx.sessions.current();
      signal.throwIfAborted();
      const allowed:any={read:[],plan:["title","dueAt","nextAction"],reschedule:["id","title","dueAt","rev"],cancel:["id","rev"],
        complete:["id","rev","session"],policy:["paused","quietStart","quietEnd","rev"],review:[],withdraw:["date"]};
      if(!Object.hasOwn(allowed,v.action)||Object.keys(v).some(k=>k!=="action"&&!allowed[v.action].includes(k)))
        return send(res,400,{error:"无效操作"});
      if(v.action==="plan")world.schedule({title:v.title,dueAt:v.dueAt,kind:"appointment",source:"owner",nextAction:v.nextAction});
      if(v.action==="reschedule")world.reschedule(v.id,{title:v.title,dueAt:v.dueAt,rev:v.rev});
      if(v.action==="cancel")world.cancel(v.id,v.rev);
      let evidenceSaved:null|boolean=null;
      if(v.action==="complete"){
        if(!validId(session)||v.session!==session)return send(res,409,{error:"当前会话已变化，请刷新后再确认完成。"});
        const entry=world.complete(v.id,v.rev);
        // Persist only the confirmed fact of completion, not a freeform subject that
        // could contain sensitive details. Never promote model text to real evidence.
        const proof="completion-"+entry.id;
        const when=new Date(entry.updatedAt).toISOString().slice(0,16);
        try{
          ledger.record({kind:"private",scopeId:session,persona:"qx"},
            {id:proof,text:"你确认完成了一项本机约定（"+when+" UTC）。",occurredAt:entry.updatedAt,tier:"daily",classification:"experience",importance:2},
            {type:"activity-completed",id:"world-"+proof});
          evidenceSaved=Boolean(normal?.registerWorldReceipt("world-"+proof));
        }catch {evidenceSaved=false;}
      }
      if(v.action==="policy")world.policy({paused:v.paused,quietStart:v.quietStart,quietEnd:v.quietEnd,rev:v.rev});
      if(v.action==="review")world.tick({reviewNow:true});
      if(v.action==="plan"||v.action==="reschedule")world.tick();
      if(v.action==="withdraw")world.revokeDiary(v.date);
      if(v.action==="complete"||v.action==="review")considerContact?.();
      return send(res,200,{world:world.snapshot(),lastChatActionOutcome,schedulerFault,evidenceSaved,session});
    }catch(error:any){
      if(signal.aborted||res.writableEnded)return;
      const code=[400,403,404,409].includes(error?.statusCode)?error.statusCode:error instanceof SyntaxError?400:500;
      return send(res,code,{error:code===409?"状态已变化，请刷新后重试。":code===404?"该项目已不存在。":code===500?"此时不能处理生活记录。":"请检查输入和约定时间。"});
    }
  });
  ctx.web.api(base+"specialties",async(req:any,res:any,{signal}:any)=>{
    try{
      if(!/^application\/json(?:\s*;.*)?$/i.test(req.headers["content-type"]??""))
        return send(res,415,{error:"只接受 JSON"});
      const parts:Buffer[]=[];
      let n=0;
      for await(const part of req){if((n+=part.length)>20000)return send(res,413,{error:"请求太大"});parts.push(part);}
      const v=JSON.parse(Buffer.concat(parts).toString("utf8"));
      if(!v||typeof v!=="object"||Array.isArray(v))return send(res,400,{error:"无效操作"});
      const session=await ctx.sessions.current();
      if(await ctx.sessions.currentPersona()!=="qx"||!validId(session)||!/^web_[a-f0-9]{32}$/u.test(session))return send(res,403,{error:"请选择千星的本机私聊。"});
      const current={kind:"private",id:session};
      signal.throwIfAborted();
      if(v.action==="locate")return send(res,200,{session});
      if(v.session!==session)return send(res,409,{error:"会话已切换，请刷新后重试。"});
      const x=v.input;
      let value;
      switch(v.action){
        case "read":value=tools.snapshot(current);break;
        case "switches":value=tools.configure(current,x);break;
        case "lookup":value=tools.lookup(current,{query:x?.query,limit:5});break;
        case "addTerm":value=tools.putTerms(current,[{term:x?.term,definition:x?.meaning,source:x?.source,...(x?.context?{context:x.context}:{})}]);break;
        case "termPackPreview":value=tools.previewTermPack(current,tools.parseLocalTermPack(x?.text));break;
        case "termPackImport":value=tools.importTermPack(current,{pack:tools.parseLocalTermPack(x?.text),fingerprint:x?.fingerprint,confirmed:x?.confirmed});break;
        case "reading":value=tools.recordReading(current,{videoId:x?.videoId,title:x?.title,material:x?.material,text:x?.text,candidate:x?.candidate===true});break;
        case "planArt":value=tools.planArt(current,{id:randomUUID(),prompt:x?.prompt,model:x?.model,styleTags:x?.styleTags,characterTags:x?.characterTags});break;
        case "simulateArt":value=tools.renderFixture(current,{id:x?.id});break;
        case "previewArt":{
          const preview=tools.readArt(current,x?.id);
          if(!preview)return send(res,404,{error:"没有本机测试图。"});
          value={image:"data:image/png;base64,"+preview.data.toString("base64"),kind:"local-fixture"};
          break;
        }
        case "createHandoff":value=tools.createHandoff(current,{id:randomUUID(),title:x?.title,summary:x?.summary});break;
        case "returnHandoff":value=tools.returnHandoff(current,{id:x?.id,summary:x?.summary,archiveRef:x?.archiveRef});break;
        default:return send(res,400,{error:"无效操作"});
      }
      return send(res,200,{value});
    }catch{
      if(signal.aborted||res.writableEnded)return;
      return send(res,400,{error:"未保存。请检查输入、会话与记录状态。"});
    }
  });
  ctx.web.api(base+"data", async (req:any,res:any,{signal}:any)=>{
    try {
      if (!/^application\/json(?:\s*;.*)?$/i.test(req.headers["content-type"]??""))
        return send(res,415,{error:"只接受 JSON"});
      const chunks:Buffer[]=[];
      let size=0;
      for await (const part of req) {
        size+=part.length;
        if(size>8192) return send(res,413,{error:"请求太大"});
        chunks.push(part);
      }
      signal.throwIfAborted();
      const input=JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!input || typeof input!=="object" || Array.isArray(input) ||
          Object.keys(input).some(k=>!["action","revision","id","time","label","status"].includes(k)))
        return send(res,400,{error:"无效请求"});
      return send(res,200,input.action==="read"?db.get(scope):db.update(scope,input));
    } catch(error:any){
      if(signal.aborted||res.writableEnded) return;
      const code=[400,403,404,409].includes(error?.statusCode)?error.statusCode:error instanceof SyntaxError?400:500;
      send(res,code,{error:code===409?"内容已变更，请刷新后再保存。":code===500?"暂时无法读取或保存。":"未能保存，请检查输入。"});
    }
  });
}
