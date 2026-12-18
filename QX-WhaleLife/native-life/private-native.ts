import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {openArbiter,bindOwnerLedger,admitOwnerTurn} from './continuity/arbiter.mjs';
import {QX_OWNER as owner,isPrivateWebId as webSession} from './continuity/settings.mjs';
import {mountContinuity} from './continuity-native.ts';
import {openPrivateCycle} from './life/private-cycle.mjs';
import {meaningDescription,meaningFrame,meaningFunction,meaningTool} from './continuity/semantic-memory.mjs';
import {openCloudMemory} from './memory/cloud.mjs';
import {whaleLifeLocalFactFile} from './migration/whalelife-import.mjs';
import {digest} from './migration/format.mjs';
import {openSelfCognition} from './self-cognition.mjs';
import {registerPrivateTools} from './private-tools.mjs';
import {registerPrivateApi} from './private-api.mjs';
import {createPrivateContext} from './private-context.mjs';
import {parseOwnerAppointment} from './chat-appointments.mjs';

function syncCancelledCommitments(world:any,source:any,targets:any[],args:any,warn?:(msg:string)=>void){
  if(!world||typeof world.changeByTitle!=='function'||!Array.isArray(args?.operations))return;
  const activities=typeof world.snapshot==='function'
    ?(world.snapshot().activities??[]).filter((a:any)=>a.kind==='appointment'&&a.source==='owner'&&['scheduled','due','missed'].includes(a.state))
    :[];
  for(const op of args.operations){
    if(op?.action!=='cancel')continue;
    const item=Number.isInteger(op.target)?targets[op.target]:targets.find((t:any)=>t?.slot===op.target);
    if(!item||item.kind!=='commitment'||typeof item.text!=='string')continue;
    let title=parseOwnerAppointment(item.text,'sem-probe',source?.at)?.title??null;
    if(!title){
      const matches=activities.filter((a:any)=>a.title&&item.text.includes(a.title));
      if(matches.length===1)title=matches[0].title;
    }
    if(!title)continue;
    const receiptId='sem-'+createHash('sha256').update(JSON.stringify([source?.id??'',title])).digest('hex').slice(0,48);
    try{world.changeByTitle({action:'cancel',title,receiptId},false);}catch{warn?.('语义取消未同步到生活日程。');}
  }
}

function createSemanticBridge({ctx,world,cycle,hip,toolTurns,liveMeaning,changed,warn,ledger}){
  const {stage,openSource,semanticQueue,semanticTargets,applySemantics,semanticStatus,retract,evictQQ,clearSemanticQQ,isLegacySource}=ledger;
  const takeMeaning=()=>cycle.shouldCapture()&&!ctx.signal.aborted;
  const captureMeaning=()=>takeMeaning()&&!cycle.recallPaused()&&hip.currentConfig().enabled;
  const brief=(list:string[])=>list.filter(x=>typeof x==='string'&&x.trim()).slice(-2).map(x=>[...x].slice(0,150).join(''));
  function frameFor(channel:string,scope:string,nativeId:string,text:string,recent:string[]=[]){
    if(!captureMeaning())return null;
    const source=openSource(channel,scope,nativeId,text);
    if(!source)return null;
    const prior=brief(recent);
    const targets=semanticTargets(source.text,prior,channel==='qq');
    let prompt=meaningFrame(source,targets,prior);
    while(targets.length&&[...prompt.content].length>1000){targets.pop();prompt=meaningFrame(source,targets,prior);}
    if([...prompt.content].length>1000)return null;
    return {source,prompt,tool:meaningFunction,apply(args:any,signal?:AbortSignal){
      if(signal?.aborted||!captureMeaning())return {status:'pending',changed:false};
      const result=applySemantics(source,targets,args);
      if(result.changed){
        syncCancelledCommitments(world,source,targets,args,warn);
        changed();
      }
      return result;
    }};
  }
  async function readMeaning({session,signal,recheck,excluded}:any){
    if(!captureMeaning())return [];
    // Backfill only prior entries whose original ID once produced a claim.
    // Unreviewed import batches or unrelated sessions are not new assertions.
    if(!recheck&&session&&!semanticQueue('web',1,excluded).length){
      for(const row of await ctx.memory.meaningSources(session)){
        const source=admitOwnerTurn(row,owner,Date.now());
        if(source&&isLegacySource(source.id))stage(source);
      }
    }
    const queue=recheck??semanticQueue('web',12,excluded),scopes=new Map<string,string[]>();
    for(const row of queue){
      if(!scopes.has(row.scope))scopes.set(row.scope,[]);
      scopes.get(row.scope)?.push(row.nativeId);
    }
    const ready=new Map<string,any>();
    for(const [scope,ids] of scopes){
      signal.throwIfAborted();
      if(!captureMeaning())return [];
      const rows=await ctx.memory.meaningSources(scope,ids);
      const prior:string[]=[];
      for(const row of rows){
        const source=admitOwnerTurn(row,owner,Date.now());
        if(!source)continue;
        if(ids.includes(row.id)){
          const saved=openSource('web',scope,row.id,source.text);
          if(saved)ready.set(saved.id,{...saved,recent:brief(prior)});
        }
        prior.push(source.text);
      }
    }
    signal.throwIfAborted();
    return queue.flatMap((row:any)=>ready.has(row.id)?[ready.get(row.id)]:[]);
  }
  let removeMeaning:(()=>void)|undefined;
  function refreshMeaningTool(){
    if(!captureMeaning()){
      removeMeaning?.();removeMeaning=undefined;liveMeaning.clear();
      return;
    }
    removeMeaning??=ctx.tools.registerTransient({
      name:meaningTool,description:meaningDescription,schema:meaningFunction.parameters,danger:'safe',
      async run(args:any,session:any){
        const frame=liveMeaning.get(session.id);
        let result={status:'pending',changed:false};
        if(frame?.source.nativeId===session.qxMemoryTurn&&!session.contextScope&&session.channel==='web'&&
          session.account==='local'&&session.personaId==='qx'){
          try{
            const rows=await ctx.memory.readSession(session.id,100,undefined,{life:true});
            const origin=rows.find((row:any)=>row.id===frame.source.nativeId);
            const current=admitOwnerTurn(origin,owner,Date.now());
            if(!session.signal?.aborted&&liveMeaning.get(session.id)===frame&&current?.signature===frame.source.signature&&
              (await ctx.memory.localFacts(session.id,{scopeOnly:true})).binding!=null&&
              !session.signal?.aborted&&liveMeaning.get(session.id)===frame)result=frame.apply(args,session.signal);
          }catch{warn('记忆判断未生效，原始消息仍保留。');}
        }
        return {content:result,receipt:{status:result.status}};
      },
    });
  }
  const semantic={
    async webPrompt(input:any){
      if(input.channel!=='web'||input.personaId!=='qx'||input.contextScope||!input.qxMessageId)return null;
      if(input.refresh===true){
        const turn=toolTurns.get(input.sessionId);
        if(turn?.messageId!==input.qxMessageId||!turn.reproject)return null;
        const route=await ctx.memory.localFacts(input.sessionId,{scopeOnly:true});
        if(input.signal?.aborted||route.binding!==turn.binding||toolTurns.get(input.sessionId)!==turn)return null;
        return turn.reproject();
      }
      const prior=(input.prior??[]).flatMap((row:any)=>{
        const accepted=admitOwnerTurn(row,owner,Date.now());
        return accepted&&accepted.scope===input.sessionId?[accepted.text]:[];
      });
      const frame=frameFor('web',input.sessionId,input.qxMessageId,input.text,prior);
      if(!frame)return null;
      liveMeaning.delete(input.sessionId);
      liveMeaning.set(input.sessionId,frame);
      if(liveMeaning.size>32)liveMeaning.delete(liveMeaning.keys().next().value!);
      return frame.prompt.content;
    },
    stageQQ({key,id,at,text}:any){
      if(!takeMeaning()||typeof text!=='string'||!text.trim()||text.length>2400||
        !Number.isSafeInteger(at)||at<0||at>Date.now())return null;
      const original='qq-'+digest([key,id]);
      return stage({id:original,scope:key,nativeId:id,lineId:original,channel:'qq',actor:'owner',at,text:text.trim(),signature:digest(text.trim())});
    },
    qqFrame:({key,id,text,recent}:any)=>frameFor('qq',key,id,text,recent),
    retractQQ:({key,id}:any)=>{if(retract('qq',key,id))changed();},
    clearQQ:()=>{if(clearSemanticQQ())changed();},
    evictQQ:({key,ids}:any)=>{if(evictQQ(key,ids))changed();},
    status:semanticStatus,
  };
  return {takeMeaning,readMeaning,refreshMeaningTool,semantic};
}

/** Same authenticated local console owner across private web sessions.
 * No imported text, caller-selected scope or plugin/QQ traffic can select the store.
 */
export function mountPrivate(ctx:any,dataRoot:string,world:any,{rankSessionNotes,onIdleCycle=()=>{},assetSummary,letterShelf,readLetter,notebookRead,notebookSources,galleryList,galleryRead,galleryOriginal,selfModel}:any={}) {
  const memory=openArbiter(dataRoot,owner);
  ctx.effect(()=>()=>memory.close());
  const selfKnowledge=selfModel??openSelfCognition({memory,assets:assetSummary});
  const warn=(message:string)=>ctx.logger?.warn(message);
  const record=(producer:string,id:string,kind:string)=>{
    try{memory.contribute(producer,{id,kind});}
    catch{warn('原记录已保留，但未能关联到私人记忆。');}
  };
  const trusted=async()=>{
    const [persona,session]=await Promise.all([ctx.sessions.currentPersona(),ctx.sessions.current()]);
    return persona==='qx'&&webSession(session)?session:null;
  };
  async function localArchivePreview(session:string,signal:AbortSignal):Promise<{file:{name:string,text:string}}|{status:number,error:string}> {
    let file;
    try {
      const snapshot=await ctx.memory.localFacts(session);
      if(snapshot?.qxPrivateArchive!==true)return {status:409,error:'请在千星桌面程序的记忆管理中查看旧事实。'};
      file=whaleLifeLocalFactFile(session,snapshot);
    }catch(error:any){
      signal.throwIfAborted();
      if(error?.message==='qx-unverified-native-fact-source')
        return {status:403,error:'此会话包含其他渠道或已删除，不能作为私人旧事实来源。'};
      return {status:503,error:'暂时无法读取此会话的旧事实；原档没有改动。'};
    }
    const current=await trusted();
    signal.throwIfAborted();
    if(session!==current)return {status:409,error:'会话已切换，请重新查看。'};
    return file?{file}:{status:404,error:'当前会话没有旧的独立事实。'};
  }
  const settings=openCloudMemory({dir:join(dataRoot,'qx-cloud-memory'),scope:owner,readRecords:()=>memory.indexable({audit:true})});
  ctx.effect(()=>()=>settings.close());
  const cycle=openPrivateCycle(join(dataRoot,'qx-memory.sqlite'),{
    models:()=>ctx.models.list('chat'),connection:(id:string)=>ctx.models.connection(id),
    chat:(input:any)=>ctx.llm.chat({...input,privateTaskData:true,qxPromptChannel:'diary'}),events:()=>world.recentEvents(),
    memories:()=>memory.records().filter((r:any)=>String(r.batchId).startsWith('event-')),
    onSaved:(day:string)=>record('diary','private-diary-'+day,'diary'),
    active:(manual:boolean)=>{const state=world.state();return state==='available'||(manual&&state==='quiet');},
  });
  ctx.effect(()=>()=>cycle.close());
  const previews=new Map<string,any>(), selection=new Map<string,unknown>(), toolTurns=new Map<string,any>(), liveMeaning=new Map<string,any>();
  const background=()=>{
    if(!ctx.signal.aborted&&settings.enabled(true)&&settings.status({verify:false}).due)
      void settings.sync({signal:ctx.signal}).catch(()=>warn('语义索引后台同步未完成。'));
  };
  const changed=()=>{selfKnowledge.invalidate();selection.clear();background();};
  const ledger=bindOwnerLedger(memory,owner);
  let readMeaningFn:any=async()=>[];
  const {hip,cachePolicy,reviewPending,modelIdentity,modelHistory}=mountContinuity(ctx,{dataRoot,memory,world,cycle,trusted,changed,
    readMeaning:(arg:any)=>readMeaningFn(arg),
    onSemanticsApplied:({source,targets,args}:any)=>syncCancelledCommitments(world,source,targets,args,warn)});
  const recallLimit=()=>{const limits=cachePolicy();return limits.revision===0?5:limits.recallCount;};
  const {takeMeaning,readMeaning,refreshMeaningTool,semantic}=createSemanticBridge({ctx,world,cycle,hip,toolTurns,liveMeaning,changed,warn,ledger});
  readMeaningFn=readMeaning;
  refreshMeaningTool();
  ctx.effect(()=>ctx.memory.registerMeaning(semantic.webPrompt));
  const {stage,originalIds,pendingTargets}=ledger;
  registerPrivateTools({ctx,dataRoot,world,memory,cycle,hip,selfKnowledge,recallLimit,pendingTargets,originalIds,
    toolTurns,trusted,webSession,warn,letterShelf,readLetter,notebookRead,galleryList,galleryRead,galleryOriginal,modelIdentity,modelHistory});
  ctx.on('channel/reply',(row:any)=>{
    if(row.role==='assistant')toolTurns.delete(row.session);
    if(liveMeaning.get(row.session)?.source.nativeId===row.qx_turn)liveMeaning.delete(row.session);
  });
  ctx.on('channel/message',(row:any)=>{
    toolTurns.delete(row.session);
    if(!takeMeaning())return;
    try{stage(admitOwnerTurn(row,owner,Date.now()));}
    catch{warn('原始消息已保留，未能排入记忆整理。');}
  });
  async function review(){
    background();
    await cycle.run({signal:ctx.signal});
    if(ctx.signal.aborted)return;
    const snapshot=world.snapshot();
    if(snapshot.state==='available'){
      await reviewPending(ctx.signal);
      if(!ctx.signal.aborted)await hip.run({manual:false,world:snapshot,diary:cycle.latestDiary()});
    }
  }
  let reviewing:Promise<void>|null=null;
  const timer=setInterval(()=>{
    if(ctx.signal.aborted)return;
    try{onIdleCycle(world.snapshot());}catch{warn('本次作息检查未完成。');}
    if(!reviewing)reviewing=review().catch(()=>warn('本次日记或记忆整理未完成。')).finally(()=>{reviewing=null;});
  },60_000);
  timer.unref?.();
  ctx.effect(()=>async()=>{
    clearInterval(timer);previews.clear();selection.clear();toolTurns.clear();liveMeaning.clear();
    await reviewing;
  });
  registerPrivateApi({ctx,dataRoot,memory,settings,cycle,previews,selection,toolTurns,trusted,changed,background,refreshMeaningTool,localArchivePreview});
  const {qqRecall,recallRefsValid,ownerRead,context}=createPrivateContext({ctx,dataRoot,world,memory,settings,rankSessionNotes,cycle,hip,selfKnowledge,selection,toolTurns,
    recallLimit,pendingTargets,trusted,webSession,warn,assetSummary,letterShelf,readLetter,notebookRead,galleryList,galleryRead,galleryOriginal,modelIdentity});
  return {
    semantic,
    sessionNotes:memory.sessionNotes,
    editSessionNote(session:string,archive:any[],v:any){memory.editSessionNote(session,archive,v);selection.delete(session);},
    projectExperiences:{current:memory.current,search:memory.searchOwnerNotes},
    memoryOverview(){const {total,active,counts}=memory.status();return {total,active,pending:counts.candidate,paused:cycle.recallPaused()};},
    starReview(){return {memories:memory.records(),journal:cycle.journal()};},
    invalidateSelf(){selfKnowledge.invalidate();},
    qqRecall,recallRefsValid,ownerRead,
    registerWorldReceipt(id:string){return memory.contribute('world',{id,kind:'owner-confirmed-completion'});},
    context,
  };
}
