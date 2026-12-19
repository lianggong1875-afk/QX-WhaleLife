/** qx-life 插件总装配入口，按依赖顺序初始化 World、记忆、资产、私聊、QQ、能力注册表与试迁隔离门禁；不承载具体业务逻辑。 */
import {mountLifeAssets} from "./assets-native.ts";
import {isMoveDataRoot,readTrialBinding,signMoveTurn} from "./move/trial-gate.mjs";
import {mountPrivate} from "./private-native.ts";
import {mountQQConsole} from "./qq-native.ts";
import {mountThoughts} from "./thought-native.ts";
import {mountRegistry} from "./registry-v10.ts";
import {mountMovePage} from "./move-native-v10.ts";
import {mountHome} from "./home/mount.mjs";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {createScopedMemory} from "./memory/core/store.mjs";
import {validId} from "./memory/core/select.mjs";
import {createLifecycleLedger} from "./memory/lifecycle/store.mjs";
import {mountSemantic} from "./semantic-native-v07.ts";
import {mountV07} from "./native-v07.ts";
import {mountNovelArt} from "./novel-native-v08.ts";
import {openTools} from "./runtime-tools/index.mjs";
import {createLifeEngine,createLifeScheduler} from "./world-v06.mjs";
import {applyAppointment,readAppointment} from "./chat-appointments.mjs";
import {mountCapabilities} from "./capabilities/catalog.mjs";
import {bookmarksCapability} from "./capabilities/bookmarks/index.mjs";
import {registerLifeApis,registerLifePages} from "./life-routes.ts";

export function apply(ctx:any) {
  const dataRoot=fileURLToPath(new URL("../../..",import.meta.url)).replace(/[\\/]$/u,"");
  const isolatedMove=isMoveDataRoot(dataRoot);

  // Only installed by the private native runtime. Durable data is a sibling
  // of plugins, not inside replaceable program files.
  const reviewPath=fileURLToPath(new URL("../../qx-reviewed-memory.sqlite",import.meta.url));
  const review=(isolatedMove||existsSync(reviewPath))
    ?createScopedMemory(reviewPath,{archiveOnly:!isolatedMove})
    :{list:()=>[],close(){}};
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
  let normal:any=null;
  const semantic=isolatedMove?null:mountSemantic(ctx,(scope:any)=>{
    const notes=normal.sessionNotes(scope.id).filter((r:any)=>r.state==="approved");
    return {records:[...notes,...ledger.snapshot(scope,[],{worldOnly:true}).records],grants:[]};
  });
  let considerContact:(()=>void)|undefined;
  if(!isolatedMove){
    assets=mountLifeAssets(ctx,{dataRoot,world,ownerMemory:()=>normal?.memoryOverview(),
      starReview:()=>normal.starReview(),onChanged:()=>normal?.invalidateSelf?.(),
      previousIdeas:(id:string)=>(legacyIdeas?.get({kind:"private",ownerId:"native-owner",sessionId:id},{limit:4}).items??[])
        .filter((item:any)=>item.status==="open"||item.status==="planned").map((item:any)=>({title:item.title}))});
    normal=mountPrivate(ctx,dataRoot,world,{rankSessionNotes:semantic!.rankSessionNotes,assetSummary:assets.chatSummary,letterShelf:assets.letterShelf,readLetter:assets.readLetter,
      notebookRead:assets.notebookRead,notebookSources:assets.notebookSources,galleryList:assets.galleryList,galleryRead:assets.galleryRead,
      galleryOriginal:assets.galleryOriginal,onIdleCycle:(snapshot:any)=>{assets.tick(snapshot);considerContact?.();}});
    const localSwitches=(id:string)=>tools.switches({kind:"private",id});
    mountV07(ctx,world,localSwitches,id=>assets.cottageSnapshot(id),normal.projectExperiences);
    mountNovelArt(ctx,dataRoot,localSwitches);
    const qq=mountQQConsole(ctx,dataRoot,{qqRecall:normal.qqRecall,recallRefsValid:normal.recallRefsValid,ownerRead:normal.ownerRead,thoughts:world.thoughts,semantic:normal.semantic,world});
    considerContact=mountThoughts(ctx,world,qq,assets.rhythm,dataRoot);
  }
  if(isolatedMove){
    ctx.sessions.registerContextProvider(async (input:any)=>{
      if(input.channel!=="web"||input.personaId!=="qx"||!validId(input.sessionId)||
        input.sessionId!==await ctx.sessions.current()||await ctx.sessions.currentPersona()!=="qx")return null;
      input.signal.throwIfAborted();
      try{return signMoveTurn(readTrialBinding(dataRoot),input);}catch{return null;}
    });
  }else{
    ctx.sessions.registerContextProvider(normal.context);
    // Test-only capability sample from the architecture task; opt-in so an
    // ordinary daily session never gains tools it did not ask for.
    if(process.env.QX_ENABLE_BOOKMARKS_SAMPLE==='1'){
      const capabilities=mountCapabilities(ctx,{dataRoot,entries:[bookmarksCapability]});
      ctx.effect(()=>()=>capabilities.dispose());
    }
  }
  registerLifePages(ctx,isolatedMove);
  registerLifeApis(ctx,{review,world,ledger,tools,semantic,normal,isolatedMove,
    getWorldMeta:()=>({lastChatActionOutcome,schedulerFault}),considerContact});
}
