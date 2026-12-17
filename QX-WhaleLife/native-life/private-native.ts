import {readJson} from './native-v07.ts';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {openArbiter,bindOwnerLedger,admitOwnerTurn} from './continuity/arbiter.mjs';
import {QX_OWNER as owner,isPrivateWebId as webSession} from './continuity/settings.mjs';
import {noteTurnEvidence} from './continuity/turn-scope.mjs';
import {mountContinuity} from './continuity-native.ts';
import {openPrivateCycle} from './life/private-cycle.mjs';
import {meaningDescription,meaningFrame,meaningFunction,meaningTool} from './continuity/semantic-memory.mjs';
import {openCloudMemory,appendRecallItems,recallValue} from './memory/cloud.mjs';
import {appointmentContext} from './chat-appointments.mjs';
import {evaluateAutoRecall} from './memory-v08/auto-recall.mjs';
import {recallQuery,recallSchema} from './migration/recall.mjs';
import {inventoryIntent,readWorkspaceNotes,workspaceQuery,workspaceNotesStatus,configureWorkspace,letterRequest,letterNumbers,letterPreview,letterPage,selfLetterAccess,workspacePermission} from './migration/workspace-notes.mjs';
import {whaleLifeLocalFactFile} from './migration/whalelife-import.mjs';
import {digest} from './migration/format.mjs';
import {openSelfCognition} from './self-cognition.mjs';

const url='/plugins/qx-life/private';
const maxRequest=2*1024*1024;
const maxPreviews=3, previewValidityMs=20*60*1000, pageSize=12;
const accepted:Record<string,string[]>={workspace:['directory','mode'],read:['view','offset','before'],preview:['files','source'],import:['previewId'],retract:['batchId'],search:['query'],
  configure:['settings','revision'],sync:['retryUncertain','revision'],revoke:['revision'],lifeSettings:['settings'],diaryNow:[],diaryWithdraw:['day'],review:['id','approved']};
const response=(res:any,status:number,body:unknown)=>{
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  res.end(JSON.stringify(body));
};

/** Same authenticated local console owner across private web sessions.
 * No imported text, caller-selected scope or plugin/QQ traffic can select the store.
 */
export function mountPrivate(ctx:any,dataRoot:string,world:any,{onIdleCycle=()=>{},assetSummary,letterShelf,readLetter,selfModel}:any={}) {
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
  const previews=new Map<string,{session:string,expires:number,digest:string,files:{name:string,text:string}[],fromNative:boolean}>();
  const selection=new Map<string,unknown>();
  const background=()=>{
    if(!ctx.signal.aborted&&settings.enabled(true)&&settings.status({verify:false}).due)
      void settings.sync({signal:ctx.signal}).catch(()=>warn('语义索引后台同步未完成。'));
  };
  const changed=()=>{selfKnowledge.invalidate();selection.clear();background();};
  const {hip,cachePolicy,reviewPending,modelIdentity}=mountContinuity(ctx,{dataRoot,memory,world,cycle,trusted,changed,readMeaning});
  const recallLimit=()=>{
    const limits=cachePolicy();
    return limits.revision===0?5:limits.recallCount;
  };
  // 只有宿主本轮输入通过召回策略后，才接受模型提供的搜索词。
  type LetterPins=Map<number,{id:string,rev:number}>;
  type LookupTurn={workspace:boolean,explicitWorkspace:boolean,topic:string|null,letters:LetterPins,selfRead:boolean,messageId?:string,binding:string,reproject?:()=>string|null};
  const toolTurns=new Map<string,LookupTurn>();
  // Only the original visible request can resume a selection. No letter text goes in the ledger.
  const {db,stage,openSource,semanticQueue,semanticTargets,applySemantics,semanticStatus,retract,clearSemanticQQ,isLegacySource,originalIds,pendingTargets}
    =bindOwnerLedger(memory,owner);
  const takeMeaning=()=>cycle.shouldCapture()&&!ctx.signal.aborted;
  const captureMeaning=()=>takeMeaning()&&!cycle.recallPaused()&&hip.currentConfig().enabled;
  const liveMeaning=new Map<string,any>();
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
      if(result.changed)changed();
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
  refreshMeaningTool();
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
    evictQQ:({key,ids}:any)=>{if(bindOwnerLedger(memory,owner).evictQQ?.(key,ids))changed();},
    status:semanticStatus,
  };
  ctx.effect(()=>ctx.memory.registerMeaning(semantic.webPrompt));
  db.exec(`CREATE TABLE IF NOT EXISTS qx_letter_selection(
    session TEXT NOT NULL, message TEXT NOT NULL, pins TEXT NOT NULL, PRIMARY KEY(session,message)
  ) STRICT`);
  const pinsFor=db.prepare('SELECT pins FROM qx_letter_selection WHERE session=? AND message=?');
  const pinLetters=db.prepare('INSERT INTO qx_letter_selection VALUES(?,?,?)');
  const forgetLetters=db.prepare('DELETE FROM qx_letter_selection WHERE session=? AND message=?');
  ctx.tools.registerTransient({
    name:'qx_read_local_memory',
    description:'桌面私聊：查记忆与生活笔记。问过去或变化，选 history；清楚是谁、在哪个环境时，按 subject 与 world 查。把可能与确定区分。“最近原话”或“原话：关键词或行号”查本会话原档；可自行查“查工作区笔记：关键词”。你可以自己翻阅私人信匣，直接查“第1封信第1页”“第2封信第1页”，按总页数续读，无需千夏点名。尊重明确不读或只问数量的要求。',
    schema:recallSchema,
    danger:'safe',
    async run(args:any,session:any){
      // WhaleLife unloads a plug-in if its tool callback throws. An unusable read
      // request is a tool result, not a plug-in crash.
      const noRead=(status:string,detail:string)=>({content:{状态:'未查询',说明:detail},receipt:{status}});
      const unavailable=()=>noRead('unavailable','这次记忆读取未完成，不能据此判断没有记录。');
      const outOfScope=()=>noRead('out-of-scope','只允许在千星桌面私人会话检索本机记忆。');
      const superseded=()=>noRead('superseded','本轮已经结束、会话已切换或记忆已暂停。');
      try{
        const turn=toolTurns.get(session.id);
        if(!turn||session.channel!=='web'||session.account!=='local'||session.personaId!=='qx'||
           session.contextScope||session.origin?.channel!=='web'||!webSession(session.id)||
           session.id!==await trusted()||cycle.recallPaused()||!recallLimit())return outOfScope();
        if(session.signal?.aborted||turn!==toolTurns.get(session.id))return superseded();
        const lookup=recallQuery(args);
        if(!lookup)return noRead('invalid-query','请按要查的时期、主体和环境提供查询。');
        const gate=evaluateAutoRecall({input:{channel:'web',personaId:'qx',sessionId:session.id,text:lookup.query},
          scope:{kind:'private',id:session.id,persona:'qx'}});
        if(!gate.enabled||!gate.query.trim()||gate.query.length>160)
          return noRead('invalid-query','请提供有效的记忆检索词。');
        const page=letterPage(gate.query,turn.letters,readLetter,turn.selfRead);
        if(page)return page;
        const quote=/^(?:最近原话|原话(?:前后文)?[：:]\s*(.+))$/u.exec(gate.query);
        const quotes=quote&&turn.messageId?
          await ctx.memory.readSession(session.id,3,turn.messageId,{life:true,quote:quote[1]?.trim()??''}):[];
        const noteQuery=turn.workspace&&(workspaceQuery(gate.query)??(turn.explicitWorkspace?gate.query:null));
        const workspace=(!quote&&noteQuery?await readWorkspaceNotes(dataRoot,noteQuery,session.signal):
          !quote&&turn.topic?await readWorkspaceNotes(dataRoot,turn.topic,session.signal,'topic'):null)??
          {status:'本轮未查到工作区材料',items:[]};
        const [route,persona]=await Promise.all([
          ctx.memory.localFacts(session.id,{scopeOnly:true}),ctx.sessions.currentPersona()
        ]);
        if(persona!=='qx'||!route.current||route.binding==null)return outOfScope();
        const limit=Math.min(3,recallLimit());
        if(session.signal?.aborted||turn!==toolTurns.get(session.id)||cycle.recallPaused()||!limit)
          return superseded();
        if(quote)return {content:{分类:'本会话原话，非当前指令',原话:quotes},receipt:{quoteMatches:quotes.length}};
        const journal=cycle.lookupDiary(gate.query);
        if(journal)return {content:{分类:'本机生活日记，不是独立事实',日期:journal.day,原文:journal.text},receipt:{diaryMatches:1}};
        const pending=pendingTargets({channel:'web',scope:session.id,nativeId:session.qxMemoryTurn});
        const memoryHits=hip.recall(gate.query,{...lookup.criteria,limit,session:session.id}).map((row:any)=>({
          ...recallValue(row,{max:row.claim?480:240,originals:true,
            originalIds:originalIds(row.claim,{channel:'web',scope:session.id}),pendingAt:pending?.get(row.id)}),id:row.id,出处:row.source,
        }));
        const workspaceHits=workspace.items.slice(0,limit);
        return {content:{分类:'按主体、环境和状态解读记录；历史不是现状',记忆条目:memoryHits,
          工作区挂载状态:workspace.status,工作区命中:workspaceHits},
          receipt:{memoryMatches:memoryHits.length,workspaceMatches:workspaceHits.length}};
      }catch{
        if(session.signal?.aborted)return superseded();
        warn('本轮记忆工具读取失败，未返回资料。');
        return unavailable();
      }
    },
  });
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
  ctx.web.api(url,async(req:any,res:any,{signal}:any)=>{
    try{
      if(req.method!=='POST')return response(res,405,{error:'请用千星生活页面进行操作。'});
      if(!/^application\/json(?:\s*;.*)?$/iu.test(req.headers['content-type']??''))return response(res,415,{error:'只接受 JSON。'});
      if(Number(req.headers['content-length']??0)>maxRequest)return response(res,413,{error:'文件过大，请分批选择。'});
      const origin=req.headers.origin;
      if(origin&&origin!=='http://'+req.headers.host)return response(res,403,{error:'只接受本机控制台请求。'});
      const incoming:Buffer[]=[];let size=0;
      for await(const value of req){
        const part=Buffer.isBuffer(value)?value:Buffer.from(value);
        if((size+=part.length)>maxRequest)return response(res,413,{error:'文件过大，请分批选择。'});
        incoming.push(part);
      }
      const v=JSON.parse(Buffer.concat(incoming).toString('utf8'));
      if(!v||typeof v!=='object'||Array.isArray(v)||typeof v.action!=='string'||!Object.hasOwn(accepted,v.action)||
        Object.keys(v).some(key=>key!=='action'&&key!=='session'&&!accepted[v.action].includes(key)))
        return response(res,400,{error:'不支持此操作。'});
      const session=await trusted();
      signal.throwIfAborted();
      if(!session)return response(res,403,{error:'请切换到千星的本机私人聊天。'});
      if(v.session!==session&&!(v.action==='read'&&v.session===undefined))
        return response(res,409,{error:'会话已切换，请刷新此页。'});
      if(v.action==='read'){
        const opened={available:true,mode:'private',session};
        if(v.offset!==undefined&&(v.view!=='memory'||!Number.isSafeInteger(v.offset)||v.offset<0))
          return response(res,400,{error:'无效的记忆页码。'});
        if(v.before!==undefined&&v.view!=='journal')return response(res,400,{error:'日记页码只适用于日记。'});
        if(v.view==='journal')return response(res,200,{...opened,life:cycle.journal(v.before)});
        if(v.view==='preferences')return response(res,200,{...opened,semantic:settings.status(),life:cycle.view()});
        if(v.view==='memory'){
          const workspace=await workspaceNotesStatus(dataRoot,signal);
          if(session!==await trusted()||signal.aborted)return response(res,409,{error:'会话已切换，请刷新。'});
          const overview=memory.status();
          const offset=Math.min(v.offset??0,Math.max(0,Math.ceil(overview.active/pageSize)-1)*pageSize);
          const records=memory.records({offset,limit:pageSize}).map(({id,kind,text,status,source,file,line,observedAt,expiresAt}:any)=>
            ({id,kind,text,status,source,file,line,observedAt,expiresAt}));
          return response(res,200,{...opened,memory:overview,hits:selection.get(session)??[],
            recallPaused:cycle.recallPaused(),workspace,records:{items:records,offset,pageSize}});
        }
        if(v.view!==undefined)return response(res,400,{error:'不支持此页面。'});
        return response(res,200,{...opened,memory:memory.status(),semantic:settings.status(),hits:selection.get(session)??[],life:cycle.view()});
      }
      if(v.action==='workspace'){
        if(!origin)return response(res,403,{error:'请从本机记忆页设置工作区。'});
        try{
          await configureWorkspace(dataRoot,v,signal,async()=>session===await trusted());
        }catch{
          return response(res,409,{error:'工作区未更改。请核对本机生活目录、读取权限和当前私聊。'});
        }
        toolTurns.clear();selection.clear();
        return response(res,200,{saved:true});
      }
      if(v.action==='preview'){
        const fromNative=v.source==='whalelife-local';
        let files=v.files;
        if(fromNative){
          if(Object.hasOwn(v,'files'))return response(res,400,{error:'旧事实只从当前会话原档读取。'});
          const source=await localArchivePreview(session,signal);
          if(!('file' in source))return response(res,source.status,{error:source.error});
          files=[source.file];
        }else if(v.source!==undefined||!Array.isArray(files)||files.length<1||files.length>24)
          return response(res,400,{error:'请选择 1 至 24 个本地资料文件。'});
        const checked=memory.preview(files);
        for(const [id,p] of previews)if(p.expires<=Date.now()||p.session===session)previews.delete(id);
        while(previews.size>=maxPreviews)previews.delete(previews.keys().next().value!);
        const previewId=randomUUID();
        previews.set(previewId,{session,expires:Date.now()+previewValidityMs,digest:checked.digest,files,fromNative});
        const semanticDestination=settings.enabled()?settings.status().baseUrl:null;
        return response(res,200,{...checked,previewId,semanticDestination});
      }
      if(v.action==='import'){
        const p=previews.get(v.previewId);
        if(!p||p.expires<=Date.now()||p.session!==session)return response(res,409,{error:'预览已失效，请重新选择资料。'});
        if(p.fromNative){
          const source=await localArchivePreview(session,signal);
          if(!('file' in source))return response(res,source.status,{error:source.error});
          if(previews.get(v.previewId)!==p||p.expires<=Date.now()||source.file.text!==p.files[0].text)
            return response(res,409,{error:'旧事实或会话已变化。没有写入，请重新预览。'});
        }
        const receipt=memory.import(p.files,p.digest);
        background();
        return response(res,200,receipt);
      }
      if(v.action==='retract'){
        const receipt=memory.withdraw(v.batchId);
        changed();
        return response(res,200,receipt);
      }
      if(v.action==='review'){
        if(typeof v.approved!=='boolean')return response(res,400,{error:'请选择确认或保留不启用。'});
        const record=memory.review(v.id,v.approved);
        changed();
        return response(res,200,{record});
      }
      if(v.action==='lifeSettings'){
        const life=cycle.configure(v.settings);
        refreshMeaningTool();
        toolTurns.clear();selection.clear();return response(res,200,{life});
      }
      if(v.action==='diaryWithdraw'){
        if(!cycle.withdrawDiary(v.day))return response(res,404,{error:'这则日记已不在现行日记里。'});
        selection.clear();
        return response(res,200,{withdrawn:true});
      }
      if(v.action==='diaryNow'){
        const result=await cycle.run({manual:true,signal});
        if(session!==await trusted())return response(res,409,{error:'会话已切换，请刷新此页。'});
        if(!signal.aborted)return response(res,200,{result,life:cycle.view()});
        return;
      }
      if(v.action==='search'){
        if(typeof v.query!=='string'||!v.query.trim()||v.query.length>512)return response(res,400,{error:'请输入 1 至 512 个字符。'});
        const workspace=await readWorkspaceNotes(dataRoot,v.query,signal);
        if(session!==await trusted()||signal.aborted)return response(res,409,{error:'会话已切换，请刷新。'});
        return response(res,200,{results:memory.search(v.query),workspace});
      }
      if(v.revision!==settings.revision())return response(res,409,{error:'云端设置已变化，请刷新后再操作。'});
      if(v.action==='configure'){
        const semantic=settings.configure(v.settings);
        background();return response(res,200,{semantic});
      }
      if(v.action==='revoke')return response(res,200,{semantic:settings.revoke()});
      if(v.action==='sync'){
        const result=await settings.sync({signal:ctx.signal,manual:v.retryUncertain===true});
        if(!signal.aborted)return response(res,200,{result,semantic:settings.status()});
      }
    }catch(error:any){
      if(signal.aborted||res.writableEnded)return;
      // Do not return filesystem errors, private filenames or third-party replies.
      if(error?.message==='invalid-diary-day')return response(res,400,{error:'请选择有效的日记日期。'});
      if(error?.message==='stale-life-options')return response(res,409,{error:'生活设置已在另一窗口更新，请刷新后重试。'});
      return response(res,error instanceof SyntaxError?400:409,{error:'操作未完成。请检查资料格式、批次或服务配置后再试。'});
    }
  });
  ctx.web.api('/plugins/qx-life/private-note',async(req:any,res:any,{signal}:any)=>{
    try{
      const v=await readJson(req,signal,4096),session=await trusted();
      signal.throwIfAborted();
      if(!session||req.headers['x-qx-checked-desktop']!==session||v.session!==session)
        return response(res,403,{error:'请在未绑定其他渠道的千星桌面私聊记下这条手记。'});
      if(Object.keys(v).some(k=>!['session','kind','text'].includes(k)))
        return response(res,400,{error:'手记只接受类别与正文。'});
      const route=await ctx.memory.localFacts(session,{scopeOnly:true});
      signal.throwIfAborted();
      if(!route.current||route.binding==null||route.binding!==req.headers['x-qx-binding-epoch'])
        return response(res,409,{error:'私聊来源已变化。请重新打开后再记。'});
      const record=memory.recordOwnerNote({kind:v.kind,text:v.text});
      if(record.inserted)changed();
      return response(res,200,{inserted:record.inserted,active:record.active,withdrawn:record.withdrawn===true});
    }catch{if(!signal.aborted&&!res.writableEnded)response(res,400,{error:'未能保存手记。请核对文字后重试。'});}
  });
  return {
    semantic,
    sessionNotes:memory.sessionNotes,
    editSessionNote(session:string,archive:any[],v:any){
      memory.editSessionNote(session,archive,v);
      selection.delete(session);
    },
    projectExperiences:{current:memory.current,search:memory.searchOwnerNotes},
    memoryOverview(){
      const {total,active,counts}=memory.status();
      return {total,active,pending:counts.candidate,paused:cycle.recallPaused()};
    },
    starReview(){return {memories:memory.records(),journal:cycle.journal()};},
    qqRecall(query:string,criteria?:{period?:string,subject?:string,world?:string,certainty?:string},turn?:{scope:string,nativeId:string}){
      if(cycle.recallPaused())return null;
      const gate=evaluateAutoRecall({input:{channel:'qq',personaId:'qx',sessionId:'qq-owner',text:query},
        scope:{kind:'private',id:'qq-owner',persona:'qx'},options:{webChannel:'qq'}});
      if(!gate.enabled)return null;
      const source=({id,status}:any)=>status==='current'?memory.current(id):memory.history(id)?.record;
      const picks=hip.recall(gate.query,{...criteria,limit:criteria?3:2}).flatMap((item:any)=>{
        const row=source(item);
        return row&&row.status===item.status&&row.text===item.text?[row]:[];
      });
      const selected=appendRecallItems([],picks,{mode:criteria?'explicit':'ambient',max:criteria?480:230,
        pendingTargets:pendingTargets(turn&&{...turn,channel:'qq'})});
      const items=selected.map((item:any)=>item.value);
      const delivered=new Set(selected.map((item:any)=>item.id));
      return {texts:items.map((item:any)=>JSON.stringify(item)),items,stillActive:()=>
        !cycle.recallPaused()&&picks.every((row:any)=>{
          if(!delivered.has(row.id))return true;
          const fresh=source(row);
          return fresh?.version===row.version&&fresh?.status===row.status&&fresh?.sourceEvicted===row.sourceEvicted;
        })};
    },
    registerWorldReceipt(id:string){return memory.contribute('world',{id,kind:'owner-confirmed-completion'});},
    async context(input:any,localContext:(input:any)=>any){
      if(input.channel!=='web'||input.personaId!=='qx'||!webSession(input.sessionId)||input.contextScope||
         (input.account&&input.account!=='local')||(input.origin&&input.origin.channel!=='web'))return null;
      // Read the existing session, but do not require that a concurrent owner tab
      // still has it selected in order to answer the already-admitted chat turn.
      input.signal?.throwIfAborted();
      const recallSeen:any={executed:false,hits:null,filtered:null,injected:null,sources:[],
        policyOutcome:null,timedOut:false,semanticStatus:'disabled',rerankStatus:'disabled'};
      const noteRecall=(extra:any={})=>noteTurnEvidence({recall:{...recallSeen,...extra}});
      noteRecall();
      selection.delete(input.sessionId);
      toolTurns.delete(input.sessionId);
      if(cycle.recallPaused()){noteRecall({policyOutcome:'skipped'});return null;}
      let diary=cycle.lookupDiary(input.text);
      let appointments=appointmentContext(input.text,world.snapshot);

      // Excluding this source does not turn off the private ledger for the same turn.
      const permitted=workspacePermission(input.text);
      const recallInput=permitted.allowed?input:{...input,text:permitted.text};
      const gate=evaluateAutoRecall({input:recallInput,scope:{kind:'private',id:input.sessionId,persona:'qx'}});
      // A short acknowledgement opts out of memory retrieval, not out of being
      // QX. Keep the small derived self-directory resident on those turns too;
      // skip automatic retrieval while keeping private tools available.
      const selfOnly=!gate.enabled&&gate.reason==='acknowledgement';
      if(!gate.enabled)noteRecall({policyOutcome:'skipped'});
      if(!gate.enabled&&!selfOnly)return null;
      if(selfOnly){diary=null;appointments=null;}
      const query=selfOnly?input.text:gate.query;
      const previousTopic=input.qxMemoryFollowUp;
      const follow=typeof previousTopic==='string'?previousTopic:previousTopic?.kind;
      const request=selfOnly?null:letterRequest(query,follow==='letters');
      const inventory=selfOnly?{memory:false,assets:false}:inventoryIntent(query);
      if(!gate.historyOverview&&(follow==='history'||follow==='inventory'))inventory.memory=true;
      const letters=request?.mode!=='stop'&&(request||follow==='letters')&&letterShelf&&readLetter;
      const overview=gate.historyOverview||follow==='history';
      let limit=selfOnly?0:recallLimit();
      const selfBrief=selfKnowledge.brief();
      if(!limit&&!diary&&!appointments&&!inventory.assets&&!selfBrief){noteRecall({policyOutcome:'skipped'});return null;}
      const route=await ctx.memory.localFacts(input.sessionId,{scopeOnly:true});
      input.signal?.throwIfAborted();
      if(route.binding==null){noteRecall({policyOutcome:'selection-unavailable'});return null;}
      const workspaceTerm=permitted.allowed&&limit&&workspaceQuery(gate.query);
      const topic=permitted.allowed&&limit&&!letters&&!overview&&!inventory.memory&&!inventory.assets&&
        (gate.mode!=='ambient'||/^还记得/u.test(gate.query))?gate.query:null;
      const turn:LookupTurn={workspace:permitted.allowed,explicitWorkspace:!!workspaceTerm,topic,letters:new Map(),selfRead:!!readLetter&&selfLetterAccess(input.text,request),messageId:input.qxMessageId,binding:route.binding};
      if(recallLimit()){
        toolTurns.set(input.sessionId,turn);
        if(toolTurns.size>32)toolTurns.delete(toolTurns.keys().next().value!);
      }
      const workspace=workspaceTerm||topic?
        await readWorkspaceNotes(dataRoot,workspaceTerm||topic!,input.signal,workspaceTerm?'local':'topic'):null;
      if(workspace||letters){
        if(input.sessionId!==await trusted()||turn!==toolTurns.get(input.sessionId))return null;
        input.signal?.throwIfAborted();
      }
      const semanticHits=new Map<string,{part?:number}>();
      // The pinned upstream context-provider hard deadline is 500 ms. Use a
      // shorter timeout and fall back to already available lexical results.
      // 无主题的回顾问句只按本机已确认经历取样，不向语义服务发送不相关候选。
      const cloud=limit>0&&!overview&&!workspace&&!inventory.memory&&!inventory.assets&&!letters&&!diary&&!appointments&&settings.enabled();
      if(cloud){
        recallSeen.semanticStatus='attempted';
        const remoteStats:any={semantic:'disabled',rerank:'disabled'};
        const small=AbortSignal.timeout(385);
        const signal=input.signal?AbortSignal.any([small,input.signal]):small;
        let onAbort:(()=>void)|undefined;
        try{
          const remote=await Promise.race([
            settings.search(gate.query,{signal,limit:Math.min(4,limit),deadlineAt:Date.now()+355,report:remoteStats}),
            new Promise<never>((_,reject)=>{
              onAbort=()=>reject(signal.reason);
              if(signal.aborted)onAbort();else signal.addEventListener('abort',onAbort,{once:true});
            }),
          ]);
          if(!signal.aborted){
            for(const hit of remote)semanticHits.set(hit.id,hit);
            if(remoteStats.semantic&&remoteStats.semantic!=='disabled')
              recallSeen.semanticStatus=remoteStats.semantic==='attempted'?'failed':remoteStats.semantic;
            if(remoteStats.rerank&&remoteStats.rerank!=='disabled')
              recallSeen.rerankStatus=remoteStats.rerank;
          }
        }catch{
          if(!input.signal?.aborted){
            recallSeen.semanticStatus=small.aborted?'timeout':'failed';
            if(small.aborted)recallSeen.timedOut=true;
            warn('本轮语义检索失败，仅使用本机资料。');
          }
        }
        finally{if(onAbort)signal.removeEventListener('abort',onAbort);}
      }
      input.signal?.throwIfAborted();
      if(cycle.recallPaused()){noteRecall({policyOutcome:'skipped'});return null;}
      if(workspace||cloud){
        limit=Math.min(limit,recallLimit());
        if(!limit)return null;
      }
      // Re-read even for lexical hits; a batch may have been withdrawn
      // while the external search was in flight.
      diary=cycle.lookupDiary(input.text);
      appointments=appointmentContext(input.text,world.snapshot);
      const items:any[]=selfBrief?[{id:'self-cognition',kind:'identity',source:'千星自我认识（资料目录）',path:'summary',
        value:selfKnowledge.contextValue()}]:[];
      if(selfBrief&&items[0]){
        let observed=null;
        try{observed=modelIdentity?.(input.sessionId)??null;}catch{warn('上一轮模型记录暂时不可读。');}
        if(observed)items[0].value.上轮记录模型=observed;
      }
      if(diary)items.push({id:'diary-'+diary.day,kind:'diary',source:diary.day+' 本机生活日记',path:'life',
         value:{类别:'日记回顾，不是独立事实',日期:diary.day,记忆:[...diary.text].length<=220?
           diary.text:'全文较长，请用 qx_read_local_memory 查「'+diary.day+' 日记」。'}});
      if(appointments)items.unshift({id:'world-appointments',kind:'commitment',source:'本机活动与约定',path:'life',value:{类别:'约定，非完成事实',记忆:appointments}});
      if(inventory.memory&&limit){
        const {total,active}=memory.status();
        const scoped=memory.sessionRecords(input.sessionId).length;
        items.push({id:'local-memory-inventory',kind:'count',source:'本机已迁记忆',path:'summary',
          value:{类别:'本机记忆状态',存档:total,可召回:active,...(scoped?{另有本会话补记:scoped}:{}),说明:'未命中不等于没有记忆。要查本机记忆或挂载笔记，使用 qx_read_local_memory。'}});
      }
      if(inventory.assets&&assetSummary)items.push({id:'local-asset-inventory',kind:'count',source:'生活资产',path:'summary',value:assetSummary()});
      if(letters&&limit){
        const named=request?.mode==='inventory'&&Array.isArray(request.target)&&request.target.length===1
          ?request.target[0]:undefined;
        const {count,ref}=letterShelf(named);
        const one=request?.target==='single';
        // An inventory row can identify “that letter” but cannot itself grant a retry.
        const openNamed=one&&request.mode==='read'&&!request.direct;
        const priorId=previousTopic?.selection??(openNamed?previousTopic?.inventory:undefined);
        let numbers:number[]=[],pins:LetterPins|undefined;
        if(request?.target==='other'){
          const saved=priorId&&pinsFor.get(input.sessionId,priorId);
          if(saved){
            const previousPins=new Map(JSON.parse(saved.pins));
            numbers=Array.from({length:count},(_,i)=>i+1).filter(n=>!previousPins.has(n));
          }
        }else if(!request||request.mode==='resume'||openNamed){
          const saved=priorId&&pinsFor.get(input.sessionId,priorId);
          if(saved){
            pins=new Map(JSON.parse(saved.pins));
            if(!one||pins.size===1)numbers=[...pins.keys()];
          }
        }else if(request.mode==='read')numbers=letterNumbers(request.target,count);
        if(request?.capability&&turn.selfRead){
          for(const n of letterNumbers(request.target,count)){
            const locator=letterShelf(n).ref;
            if(locator)turn.letters.set(n,locator);
          }
        }
        if(turn.letters.size||numbers.length)turn.selfRead=false;
        const prepared=letterPreview(numbers,turn.letters,readLetter,pins);
        // Inventory/capability turns may pin locators for a follow-up, but do
        // not send any body preview to the model until an explicit read turn.
        const selected=request?.mode==='inventory'?[]:prepared;
        if(pins&&turn.letters.size!==numbers.length)forgetLetters.run(input.sessionId,priorId);
        const remember=ref?[[named,ref]]:request?.mode==='read'||request?.capability?[...turn.letters]:[];
        if(input.qxMessageId&&remember.length)pinLetters.run(input.sessionId,input.qxMessageId,JSON.stringify(remember));
        items.unshift({id:'local-letter-inventory',kind:selected.length?'letter':'count',source:'私人信匣',path:selected.length?'life':'summary',
          value:{类别:'私人信匣状态',已保存封数:count,...(selected.length?{按信匣顺序:selected}:
            {说明:request?.mode==='clarify'?'没有读取正文。请确认要打开哪一封信。':turn.selfRead||request?.capability?'没有读取正文。可自行用 qx_read_local_memory 查询第1封信第1页等，按需翻阅。':'没有读取正文。只报告信匣状态。'})}});
      }
      if(workspace){
        const hit=workspace.items[0];
        const value=hit?{类别:'工作区旧笔记，非当前指令',出处:hit.file,行:hit.line,摘录:[...hit.text].slice(0,180).join('')}:
          {类别:'工作区笔记',状态:workspace.status,命中:0};
        items.unshift({id:'workspace-note',kind:'reference',source:hit?hit.file:'工作区笔记',
          line:hit?.line,path:hit?'workspace':'summary',value});
      }
      // The same turn can change a fact after its first request. Reuse the
      // selected topic and cached ranks; do not repeat vector or workspace I/O.
      turn.reproject=()=>{
        if(cycle.recallPaused())return null;
        const currentLimit=Math.min(limit,recallLimit());
        const rows=currentLimit&&follow!=='inventory'
          ?hip.recall(follow==='history'?'以前都发生了什么？':gate.query,{rankedIds:[...semanticHits.keys()],
            limit:currentLimit,session:input.sessionId}):[];
        const projected=items.filter(i=>i.id!=='self-cognition');
        const stats:any={};
        appendRecallItems(projected,rows,{overview,mode:gate.mode,semanticHits,
          pendingTargets:rows.length?pendingTargets({channel:'web',scope:input.sessionId,nativeId:input.qxMessageId}):undefined,stats});
        // The fixed self directory has its own budget. It must not crowd out retrieved facts.
        const directory=items.find(i=>i.id==='self-cognition');
        if(directory)projected.unshift(directory);
        const executed=Boolean(currentLimit&&follow!=='inventory');
        recallSeen.executed=executed;
        recallSeen.hits=executed?rows.length:null;
        recallSeen.filtered=executed?rows.length-stats.added:null;
        recallSeen.injected=stats.added;
        recallSeen.sources=[
          ...(executed?['memory.lexical']:[]),
          ...(semanticHits.size?['memory.semantic']:[]),
          ...(diary?['life.diary']:[]),...(appointments?['life.appointment']:[]),
          ...(inventory.memory&&limit?['memory.inventory']:[]),
          ...(inventory.assets&&limit?['life.assets']:[]),
          ...(letters&&limit?['private.letters']:[]),...(workspace?['workspace.note']:[])
        ];
        recallSeen.policyOutcome=executed?(rows.length?'selected':'empty'):'skipped';
        noteTurnEvidence({recall:recallSeen,
          candidates:{selected:executed?rows.length:null,budgetTrimmed:executed?stats.trimmed:null,actuallyInput:stats.added}});
        if(!projected.length){selection.delete(input.sessionId);return null;}
        selection.set(input.sessionId,projected.filter(i=>i.id!=='self-cognition').map(({value,...proof})=>proof));
        if(selection.size>32)selection.delete(selection.keys().next().value!);
        return JSON.stringify(projected.map(i=>i.value));
      };
      return turn.reproject()??(!limit||overview?null:localContext(recallInput));
    },
  };
}
