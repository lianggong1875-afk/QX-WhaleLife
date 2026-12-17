import {createHash} from 'node:crypto';
import {bindOwnerLedger} from './continuity/arbiter.mjs';
import {openContinuitySettings,QX_OWNER} from './continuity/settings.mjs';
import {openDialogue,parseDialogueFile} from './continuity/extract.mjs';
import {openSamples} from './continuity/samples.mjs';
import {openHandoffs} from './continuity/handoff.mjs';
import {openQuotes} from './continuity/quote.mjs';
import {importWorldHome,isWorldHomeSource} from './continuity/world-home.mjs';
import {openHippocampus} from './continuity/hippocampus.mjs';
import {openCacheDashboard} from './continuity/cache-dashboard.mjs';

const actions:Record<string,string[]>={read:[],setup:['policy'],setFullFirst:['enabled'],refresh:[],importExamples:['name','text','source'],retractExamples:['sourceId'],importQuoteArchive:['name','text','source'],importWorldHome:['directory','confirmed'],quote:['query','id','role','engineering','source','sourceId','archiveSession'],quoteSessions:['source','sourceId'],revokeQuote:['id','source','sourceId','archiveSession'],hipRead:[],hipRun:[],hipExplain:['id'],hipRevise:['id','change'],hipReflect:['thought'],hipConfig:['config'],hipModels:[],hipPlan:['modelId','revision','confirmed'],cacheView:['period','activity','model'],cachePolicy:['policy'],select:['ids','scene','preference'],
  removeSample:['id'],preview:[],revokeHandoff:['id'],restoreHandoff:['id'],
  recordHistory:['id'],correct:['id','text','reason','expectedVersion'],retire:['id','reason','expectedVersion'],restore:['id','reason','expectedVersion']};
const send=(res:any,code:number,body:unknown)=>{
  res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  res.end(JSON.stringify(body));
};

export function mountContinuity(ctx:any,{dataRoot,memory,world,cycle,trusted,changed,readMeaning}:any){
  const settings=openContinuitySettings(dataRoot);
  const {semanticStatus}=bindOwnerLedger(memory,QX_OWNER);
  let dialogue:any,samples:any,handoffs:any,quotes:any,hip:any,dashboard:any;
  try {
    dialogue=openDialogue(settings.db,QX_OWNER);
    samples=openSamples(settings.db,QX_OWNER);
    handoffs=openHandoffs(settings.db,QX_OWNER);
    quotes=openQuotes(settings.db,QX_OWNER,{exclude:(rows:any[])=>memory.invalidated({matching:rows})});
    hip=openHippocampus(settings.db,QX_OWNER,{memory});
    dashboard=openCacheDashboard(settings.db,QX_OWNER);
  } catch(error){settings.close();throw error;}
  ctx.effect(()=>()=>settings.close());
  const sessionRows=async(session:string,signal:AbortSignal,limit=96)=>{
    const rows=await ctx.memory.readSession(session,limit,undefined,{life:true});
    signal.throwIfAborted();
    if(session!==await trusted())throw Error('session changed');
    return rows;
  };
  const recent=(session:string)=>dialogue.recent({session,limit:24});
  const status=(session:string,parsed=recent(session))=>{
    const layers=memory.layers({world:world.snapshot(),diary:cycle.latestDiary(),continuity:parsed,archives:[]});
    return {session,policy:settings.read(),fullFirst:settings.fullFirst(session),counts:layers.counts,importedSources:dialogue.importedSources()};
  };
  function visible(recentRows:any[]){
    const rows=[...recentRows,...dialogue.list({limit:32,eligible:true,imported:true,forSamples:true}).reverse()];
    const excluded=new Set(quotes.exclude(rows).map((row:any)=>row.id));
    return rows.filter(row=>!excluded.has(row.id));
  }
  function candidates(rows:any[]){
    return rows.filter((r:any)=>!isWorldHomeSource(r.sourceId)&&typeof r.text==='string'&&[...r.text].length<=310)
      .map(({id,role,source,sourceId,text,ts}:any)=>({id,role,source,sourceId,text,ts}));
  }
  const lists=(session:string,cards=false)=>({samples:samples.list({cards}),handoffs:handoffs.list({session,limit:12,cards})});
  const sourceUpdate=(session:string)=>({rows:candidates(visible(recent(session))),importedSources:dialogue.importedSources(),preview:null});
  function reviewChoice(id:string,label:string,provider:any){
    let uri:URL;
    try{uri=new URL(provider?.base_url);}catch{return null;}
    if(uri.username||uri.password||uri.search||uri.hash||provider.proxy_url||provider.protocol!=='openai-compatible')return null;
    const loopback=uri.protocol==='http:'&&uri.hostname==='127.0.0.1'&&/^(?:\/v1\/?)?$/u.test(uri.pathname);
    const paid=uri.origin==='https://api.deepseek.com'&&/^\/(?:v1\/?)?$/u.test(uri.pathname)&&provider.model==='deepseek-flash';
    if(!loopback&&!paid)return null;
    const revision=createHash('sha256').update(JSON.stringify([id,provider.provider_id,provider.base_url,
      provider.model,provider.protocol,paid])).digest('hex');
    return {id,label,paid,revision,provider};
  }
  async function runPending(selected:any,session:string,signal:AbortSignal){
    const maxCost=.08,reserve=dashboard.budget({activity:'memory',currency:'CNY',maxCalls:1,maxCost,session});
    const provider=selected.provider;
    const pinned={...provider,parameters:{...provider.parameters,
      ...(selected.paid?{thinking:{type:'disabled'},response_format:{type:'json_object'}}:{})}};
    const result=await hip.plan({authorize:true,maxCost,signal,
      readSources:async (recheck:any,excluded?:string[])=>{
        if(cycle.recallPaused()||session!==await trusted())return [];
        const current=reviewChoice(selected.id,selected.label,ctx.models.connection(selected.id));
        if(current?.revision!==selected.revision)return [];
        return readMeaning({session,signal,recheck,excluded});
      },
      budget:{reserve:reserve.reserve,settle:(ticket:string,evidence:any)=>reserve.settle(ticket,{...evidence,provider})},
      provider:(input:any)=>ctx.llm.chat({...input,provider:pinned,tools:[],tool_choice:'none',privateTaskData:true,qxPromptChannel:'memory'}),
    });
    if(result.changed)changed();
    return result;
  }
  async function reviewPending(signal:AbortSignal){
    const provider=cycle.reviewConnection();
    const selected=provider&&reviewChoice(provider.id,provider.name,provider);
    const session=selected&&await trusted();
    if(session&&!signal.aborted)return runPending(selected,session,signal);
    return null;
  }
  // Optimizations default off; the panel reads native originals only after an explicit local action.
  ctx.web.api('/plugins/qx-life/continuity',async(req:any,res:any,{signal}:any)=>{
    try{
      if(req.method!=='POST')return send(res,405,{error:'请从千星生活面板操作。'});
      if(!/^application\/json(?:\s*;.*)?$/iu.test(req.headers['content-type']??''))return send(res,415,{error:'只接受 JSON。'});
      const origin=req.headers.origin;
      if(origin&&origin!=='http://'+req.headers.host)return send(res,403,{error:'只接受本机控制台请求。'});
      const parts:Buffer[]=[];let n=0;
      for await(const value of req){
        const part=Buffer.isBuffer(value)?value:Buffer.from(value);
        if((n+=part.length)>1048576)return send(res,413,{error:'请求太大。'});
        parts.push(part);
      }
      const v=JSON.parse(Buffer.concat(parts).toString('utf8'));
      if(!v||typeof v!=='object'||Array.isArray(v)||typeof v.action!=='string'||!Object.hasOwn(actions,v.action)||
        Object.keys(v).some(k=>!['action','session',...actions[v.action]].includes(k)))
        return send(res,400,{error:'不支持此操作。'});
      const session=await trusted();
      signal.throwIfAborted();
      if(!session)return send(res,403,{error:'请先选择千星桌面私聊。'});
      if(v.session!==session&&!(v.action==='read'&&v.session===undefined))
        return send(res,409,{error:'会话已切换，请重新打开此面板。'});
      if(v.action==='read')return send(res,200,{...status(session),...lists(session,true)});
      if(v.action==='setup')return send(res,200,{policy:settings.update(v.policy)});
      if(v.action==='setFullFirst')return send(res,200,{fullFirst:settings.setFullFirst(session,v.enabled)});
      if(v.action==='hipRead')return send(res,200,{memory:hip.view({limit:20,world:world.snapshot(),diary:cycle.latestDiary()}),semantic:semanticStatus()});
      if(v.action==='hipModels'||v.action==='hipPlan'){
        const approved=[];
        for(const m of await ctx.models.list('chat')){
          if(!m.callable||!m.id||v.action==='hipPlan'&&m.id!==v.modelId)continue;
          let connected;try{connected=await ctx.models.connection(m.id);}catch{continue;}
          const provider=connected?.provider??connected;
          const choice=reviewChoice(m.id,m.name,provider);
          if(choice)approved.push(choice);
        }
        signal.throwIfAborted();
        if(session!==await trusted())return send(res,409,{error:'会话已变化。'});
        if(v.action==='hipModels')return send(res,200,{choices:approved.map(({id,label,paid,revision})=>({id,label,paid,revision}))});
        const [selected]=approved;
        if(!selected||v.confirmed!==true)return send(res,400,{error:'请选择本机或官方 DeepSeek Flash，并明确确认本次整理。'});
        if(v.revision!==selected.revision)return send(res,409,{error:'模型配置已变化，请重新选择后再确认。'});
        if(world.snapshot().state==='paused'||cycle.recallPaused())return send(res,409,{error:'生活或记忆已暂停。'});
        const result=await runPending(selected,session,signal);
        return send(res,200,{result,semantic:semanticStatus()});
      }
      if(v.action==='hipExplain')return send(res,200,{trace:hip.explain(v.id)});
      if(v.action==='hipRevise'){
        const record=hip.revise(v.id,v.change);
        changed();return send(res,200,{record});
      }
      if(v.action==='hipReflect')return send(res,200,{record:hip.reflect(v.thought)});
      if(v.action==='hipConfig')return send(res,200,{config:hip.configure(v.config)});
      if(v.action==='hipRun'){
        const result=await hip.run({manual:true,world:world.snapshot(),diary:cycle.latestDiary()});
        return send(res,200,{result});
      }
      if(v.action==='cacheView')return send(res,200,{cache:dashboard.view({period:v.period,nativeSessionId:session,activity:v.activity,model:v.model})});
      if(v.action==='cachePolicy')return send(res,200,{policy:dashboard.updatePolicy(v.policy)});
      if(v.action==='quote'||v.action==='revokeQuote'||v.action==='quoteSessions'){
        const source=v.source;
        if(!['dsh','world'].includes(source)||typeof v.sourceId!=='string'||!(/^source-[a-f0-9]{64}$/u.test(v.sourceId)||v.source==='world'&&isWorldHomeSource(v.sourceId)))
          return send(res,400,{error:'请选择已授权的工程档案和有效批次。'});
        const selection={source,sourceId:v.sourceId,channel:source==='dsh'?'dsh-private':'world-private'};
        const sessions=quotes.sessions(selection);
        if(v.action==='quoteSessions')return send(res,200,{sessions});
        const archiveSession=v.archiveSession??(sessions.length===1?sessions[0]:undefined);
        if(!archiveSession||!sessions.includes(archiveSession))return send(res,200,{results:[],sessions});
        const base={...selection,session:archiveSession};
        if(v.action==='revokeQuote'){
          const trusted=quotes.search({...base,id:v.id,engineering:true,role:'user',limit:1}).length||
            quotes.search({...base,id:v.id,engineering:true,role:'assistant',limit:1}).length;
          if(!trusted)return send(res,404,{error:'未找到这条当前可见的原话。'});
          return send(res,200,{receipt:quotes.revoke(v.id)});
        }
        const results=quotes.search({...base,query:v.query,id:v.id,role:v.role,engineering:v.engineering===true,limit:8,budget:v.id?64000:8500});
        return send(res,200,{results});
      }
      if(v.action==='importWorldHome'){
        if(!origin||v.confirmed!==true||typeof v.directory!=='string'||v.directory.length>4096)
          return send(res,400,{error:'请在千星的私人原话页选择本机旧 World 目录，再明确接入。'});
        try{
          const receipt=importWorldHome({directory:v.directory,dataRoot,db:settings.db,scope:QX_OWNER,ownerConfirmed:true});
          return send(res,200,{receipt,importedSources:dialogue.importedSources()});
        }catch{
          return send(res,409,{error:'未接入。请选择原名称的旧 World 目录（内有 life.json、archive.sqlite），核对本机家会话未绑定其他渠道；若旧程序正在写入，请先关闭它再重试。已经撤回的档案不会自动恢复。'});
        }
      }
      if(v.action==='importExamples'||v.action==='importQuoteArchive'){
        if(!['move','dsh','world','diary'].includes(v.source)||typeof v.name!=='string'||
           !/^[^\/\\\u0000-\u001f]{1,160}$/u.test(v.name)||typeof v.text!=='string'||!v.text.trim())
          return send(res,400,{error:'请选择有权使用的本机私人资料文件。'});
        const engineering=v.action==='importQuoteArchive';
        if(engineering&&!['dsh','world'].includes(v.source))return send(res,400,{error:'只接受 DSH 或 World 的已授权私人工程导出。'});
        const sourceId='source-'+createHash('sha256').update(JSON.stringify([v.source,v.text,...(engineering?['engineering']:[])])).digest('hex');
        const rows=parseDialogueFile(v.name,v.text,v.source);
        const receipt=dialogue.ingest(rows,{source:v.source,scope:QX_OWNER,sourceId,ownerConfirmed:true,purpose:engineering?'engineering':'life'});
        if(engineering)return send(res,200,{receipt,sourceId,sessions:quotes.sessions({source:v.source,sourceId,channel:v.source==='dsh'?'dsh-private':'world-private'})});
        return send(res,200,{receipt,sourceId,...sourceUpdate(session)});
      }
      if(v.action==='retractExamples'){
        if(typeof v.sourceId!=='string'||!(/^source-[a-f0-9]{64}$/u.test(v.sourceId)||isWorldHomeSource(v.sourceId)))return send(res,400,{error:'无效来源。'});
        const receipt=dialogue.retract(v.sourceId);
        return send(res,200,{receipt,...sourceUpdate(session),samples:samples.list({cards:true})});
      }
      if(v.action==='refresh'||v.action==='preview'){
        const raw=await sessionRows(session,signal);
        signal.throwIfAborted();
        dialogue.ingest(raw,{source:'whalelife',scope:QX_OWNER,sourceId:session,session});
        const currentIds=new Set(raw.map((row:any)=>row.id));
        const parsed=recent(session).filter((row:any)=>currentIds.has(row.ref.rowId));
        const current=status(session,parsed),rows=visible(parsed);
        const mode=current.policy.mode==='native'&&current.fullFirst?'first':current.policy.mode;
        const preview=v.action==='preview'?handoffs.preview({
          session,rows:rows.filter(row=>row.source==='whalelife'),mode,invalidated:mode==='guarded'?memory.invalidated({days:7,limit:4}):[],
          exclude:(items:any[])=>quotes.exclude(items),budget:300,
        }):null;
        return send(res,200,{...current,rows:candidates(rows),...lists(session),preview});
      }
      if(v.action==='select'){
        if(!Array.isArray(v.ids)||!v.ids.length||v.ids.length>6||
           v.ids.some((id:unknown)=>{
             const row=dialogue.byId(id);
             return !row?.eligible||isWorldHomeSource(row.sourceId)||quotes.exclude([row]).length>0||(row.source==='whalelife'&&row.session!==session);
           }))
          return send(res,400,{error:'只能选择这个私聊的已提取原话。'});
        const sample=samples.select({ids:v.ids,scene:v.scene,preference:v.preference});
        return send(res,200,{sample,samples:samples.list({cards:true})});
      }
      if(v.action==='removeSample'){
        const sample=samples.revoke(v.id);
        return send(res,200,{sample,samples:samples.list({cards:true})});
      }
      if(v.action==='revokeHandoff'||v.action==='restoreHandoff'){
        const matching=handoffs.list({session,limit:30,cards:true}).some((r:any)=>r.id===v.id);
        if(!matching)return send(res,404,{error:'本会话未找到这条交接。'});
        const handoff=v.action==='revokeHandoff'?handoffs.revoke(v.id):handoffs.restore(v.id);
        return send(res,200,{handoff,handoffs:handoffs.list({session,limit:12,cards:true}),preview:null});
      }
      if(v.action==='recordHistory')return send(res,200,{history:memory.history(v.id)});
      let record;
      const revision=Number.isSafeInteger(v.expectedVersion)?v.expectedVersion:null;
      if(revision===null)return send(res,400,{error:'需要当前修订版本；请重新查找记忆。'});
      const options={expectedVersion:revision,...(v.reason?{reason:v.reason}:{})};
      if(v.action==='correct')record=memory.correct(v.id,{...options,text:v.text});
      else if(v.action==='retire')record=memory.retire(v.id,options);
      else if(v.action==='restore')record=memory.restore(v.id,options);
      else return send(res,400,{error:'不支持此操作。'});
      changed();return send(res,200,{record});
    }catch(error){
      if(signal.aborted||res.writableEnded)return;
      return send(res,error instanceof SyntaxError?400:409,{error:'未完成操作。检查数据来源、当前会话或记录版本后再试。'});
    }
  });
  return {hip,cachePolicy:()=>dashboard.policy(),modelIdentity:(id:string)=>dashboard.modelIdentity(id),
    modelHistory:(id:string)=>dashboard.modelHistory(id),reviewPending};
}
