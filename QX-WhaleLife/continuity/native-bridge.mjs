import {openContinuitySettings,QX_OWNER,isPrivateWebId,isUnboundSession} from './settings.mjs';
import {openArbiter,admitOwnerTurn,ownerTurnId,editRef,sessionPartition} from './arbiter.mjs';
import {openDialogue,extractDialogue} from './extract.mjs';
import {openSamples} from './samples.mjs';
import {openQuotes,parseQuoteAsk} from './quote.mjs';
import {parseWorldHomeQuote,worldHomeAnswer} from './world-home.mjs';
import {openHandoffs} from './handoff.mjs';
import {createHandoffDecorator} from './handoff-host.mjs';
import {dailyBudget} from './daily-budget.mjs';
import {backgroundHistory,hipProgress} from './hippocampus.mjs';
import {installPrivateCache} from './cache.mjs';
import {currentPrivateTurn,noteTurnEvidence} from './turn-scope.mjs';
import {createScopedMemory} from '../memory-v05/store.mjs';
import {openCacheDashboard,cacheLimits} from './cache-dashboard.mjs';
import {looksEngineering} from './lean.mjs';
import {evaluateAutoRecall} from '../memory-v08/auto-recall.mjs';
import {inventoryIntent,letterRequest,workspacePermission} from '../migration/workspace-notes.mjs';
import {join} from 'node:path';
import {chatDocumentsOf} from '../native-runtime/qx-chat-documents.mjs';
import {randomUUID} from 'node:crypto';
import {parseNovelDraftAsk,parseNovelResultAsk,prepareNovelChatDraft} from '../services-v08/novel-protocol.mjs';
import {readSpecialtySwitches} from '../tools-v06/index.mjs';
import {openNovelLibrary} from '../services-v08/novel-library.mjs';

const crossCue=/上(?:次|回).{0,10}(?:聊|说|谈)|接着(?:聊|说)|继续刚才的话题/u;
const statusFollowUp=text=>/^(?:那[, ]*)?(?:现在|目前)(?:(?:情况)?(?:怎么样|如何)(?:了|呢|吗)?|呢)[?。!]*$/u.test(text.normalize('NFKC').trim());
const continuingLetter=text=>{
  const request=letterRequest(workspacePermission(text).text,true);
  return request?.mode==='resume'||request?.mode==='read'&&!request.direct;
};
const eventMs=ts=>typeof ts==='number'?ts:typeof ts==='string'?Date.parse(ts):NaN;
const signalFor=turn=>turn.signal??AbortSignal.timeout(400);
const refTitle='【本轮插件参考资料】';
const sourceLabel='千星交流衔接';
const noteClip=(text,n)=>[...text].slice(0,n).join('');
// Only the host's admitted plugin frame and actual in-turn tool messages are read.
function noteSources(notes,reference,messages){
  const sources=new Set();
  if(!notes.length)return [];
  if(reference?.content?.startsWith(refTitle)){
    const newline=reference.content.indexOf('\n');
    const parts=JSON.parse(reference.content.slice(newline+1));
    const data=parts.find(row=>row.plugin==='qx-life')?.text;
    if(typeof data==='string'&&(data.startsWith('[')||data.startsWith('【千星审核记忆】'))){
      const rows=JSON.parse(data.startsWith('[')?data:data.slice(data.indexOf('\n')+1));
      const formatted=data.startsWith('【千星审核记忆】');
      const clipped='…（截短）';
      for(const row of Array.isArray(rows)?rows:[]){
        for(const note of notes){
          if(!formatted){
            if(['history','已生效的历史记忆选摘'].includes(row.类别)&&row.记忆===noteClip(note.text,230))sources.add(note.id);
            continue;
          }
          const excerpt=row.text;
          if(excerpt===note.text||typeof excerpt==='string'&&excerpt.endsWith(clipped)&&excerpt.length>clipped.length&&
             note.text.startsWith(excerpt.slice(0,-clipped.length)))sources.add(note.id);
        }
      }
    }
  }
  const calls=new Set();
  for(const message of messages){
    if(message.role==='assistant'){
      for(const call of message.tool_calls??[])if(call.function?.name==='qx_read_local_memory')calls.add(call.id);
    }else if(message.role==='tool'&&calls.has(message.tool_call_id)){
      const response=JSON.parse(message.content);
      if(response.ok!==true||!Array.isArray(response.result?.已生效记忆))continue;
      for(const hit of response.result.已生效记忆){
        const note=notes.find(note=>note.id===hit.id&&hit.text===noteClip(note.text,240));
        if(note)sources.add(note.id);
      }
    }
  }
  return [...sources];
}

/** Owner-only hooks at the exact pinned WhaleLife host entry. Never the trial host. */
export function installContinuity(runtime,dataRoot,{publish=()=>{},contextPolicy,matchingHistory,resolvePersona}={}){
  const settings=openContinuitySettings(dataRoot);
  let memory,oldNotes;
  try{
    memory=openArbiter(dataRoot,QX_OWNER);
    oldNotes=createScopedMemory(join(runtime.memory.root,'..','qx-reviewed-memory.sqlite'),{archiveOnly:true});
    const provenance=(session,reference,messages)=>{
      if(currentPrivateTurn()?.sessionId!==session)return [];
      return noteSources(memory.sessionNotes(session).filter(note=>note.state==='approved'),reference,messages);
    };
    const projectNotes=async(session,rows,withinSession=true)=>{
      if(!isPrivateWebId(session))return rows;
      const archive=oldNotes.list({kind:'private',persona:'qx',scopeId:session});
      if(!archive.length&&!memory.hasSessionNotes(session))return rows;
      const admitted=withinSession&&isUnboundSession(await runtime.memory.sessionMeta(session));
      return memory.sessionNoteHistory(session,rows,archive,admitted);
    };
    const dialogue=openDialogue(settings.db,QX_OWNER);
    const samples=openSamples(settings.db,QX_OWNER);
    const handoffs=openHandoffs(settings.db,QX_OWNER);
    const quotes=openQuotes(settings.db,QX_OWNER,{exclude:rows=>memory.invalidated({matching:rows})});
    const dashboard=openCacheDashboard(settings.db,QX_OWNER);
    const paused=()=>Boolean(settings.db.prepare('SELECT paused FROM qx_private_options WHERE id=1').get()?.paused);
    const pluginActive=()=>runtime.runtime.list().some(row=>row.id==='qx-life'&&row.status==='active');
    const read=()=>({...settings.read(),paused:!pluginActive()||paused()});
    const policyEnabled=()=>{if(!pluginActive())return false;const x=read();return x.mode!=='native'||x.samples||x.cache||x.lean;};
    async function activeSources(session,identityRevision,limit=64){
      const meta=await runtime.memory.sessionMeta(session);
      const originalPolicy=meta&&contextPolicy?.(runtime.config?.memory??{},meta.context);
      if(!isUnboundSession(meta)||originalPolicy?.history_enabled!==true)return [];
      const exact=originalPolicy.history_scope==='persona';
      if(exact&&typeof identityRevision!=='string')return [];
      let originals=await projectNotes(session,(await runtime.memoryEngine.contextRows(session)).slice(-limit),false);
      if(exact)originals=matchingHistory(originals,identityRevision,'persona');
      return extractDialogue(originals,
        {source:'whalelife',scope:QX_OWNER,sourceId:session,session})
        .filter(row=>row.eligible);
    }
    async function localRows(session,policy,signal,exactId,beforeId,term){
      if(policy?.history_enabled!==true)return [];
      const p=policy.history_scope==='persona'?await resolvePersona?.(runtime.sessions.root,runtime.config,'qx'):null;
      const raw=await runtime.memoryEngine.contextRows(session);
      const known=policy.history_scope==='persona'?(p?.revision?matchingHistory(raw,p.revision,'persona'):[]):raw;
      signal?.throwIfAborted();
      const previous=exactId?quotes.locate({source:'whalelife',sourceId:session,channel:'desktop',session,id:exactId}):null;
      const previousRaw=previous?.rowId??null;
      const end=beforeId?known.findIndex(row=>row.id===beforeId):known.length;
      if(end<0)return [];
      const before=previousRaw?known.filter(row=>row.id===previousRaw):known.slice(term?0:Math.max(0,end-4096),end);
      const opts={source:'whalelife',scope:QX_OWNER,sourceId:session,session};
      dialogue.ingest(before,opts);
      return extractDialogue(before,opts);
    }
    async function conversation(session,current,term){
      const meta=await runtime.memory.sessionMeta(session);
      if(!current||!isUnboundSession(meta)||paused())return [];
      const policy=contextPolicy(runtime.config.memory,meta.context);
      const rows=await localRows(session,policy,null,null,current,term);
      const fresh=await runtime.memory.sessionMeta(session);
      if(!isUnboundSession(fresh)||JSON.stringify(policy)!==JSON.stringify(contextPolicy(runtime.config.memory,fresh.context)))return [];
      return quotes.conversation(session,rows,term);
    }
    const removeQuoteRoute=runtime.web.api('/plugins/qx-life/local-quote',async(req,res,{signal}={})=>{
      const respond=(status,body)=>{
        res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
        res.end(JSON.stringify(body));
      };
      try{
        if(!pluginActive()||runtime.config.channels?.web?.persona!=='qx')return respond(403,{error:'请启用千星生活，并选择千星的私人会话。'});
        if(!/^application\/json(?:\s*;.*)?$/iu.test(req.headers['content-type']??''))return respond(415,{error:'只接受 JSON。'});
        if(req.headers.origin&&req.headers.origin!=='http://'+req.headers.host)return respond(403,{error:'只接受本机控制台。'});
        const parts=[];let bytes=0;
        for await(const chunk of req){const part=Buffer.from(chunk);if((bytes+=part.length)>16384)return respond(413,{error:'原话请求过大。'});parts.push(part);}
        const v=JSON.parse(Buffer.concat(parts).toString('utf8'));
        if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['action','session','query','id','role','engineering'].includes(k))||
          !['quote','revokeQuote'].includes(v.action))return respond(400,{error:'原话查询条件无效。'});
        const session=await runtime.sessions.current();
        const meta=await runtime.memory.sessionMeta(session);
        if(v.session!==session||!isPrivateWebId(session)||!isUnboundSession(meta))return respond(409,{error:'请选择未租用给其他渠道的当前私人会话。'});
        const policy=contextPolicy(runtime.config?.memory??{},meta.context);
        const rows=await localRows(session,policy,signal,v.id);
        const nowMeta=await runtime.memory.sessionMeta(session);
        const nowPolicy=nowMeta&&contextPolicy(runtime.config?.memory??{},nowMeta.context);
        if(!pluginActive()||runtime.config.channels?.web?.persona!=='qx'||session!==await runtime.sessions.current()||
          !isUnboundSession(nowMeta)||policy.history_enabled!==nowPolicy.history_enabled||policy.history_scope!==nowPolicy.history_scope)
          return respond(409,{error:'会话已变化，请重新查询。'});
        signal?.throwIfAborted();
        const basis={session,sourceId:session,source:'whalelife',channel:'desktop',live:rows};
        if(v.action==='revokeQuote'){
          if(!['user','assistant'].some(role=>quotes.search({...basis,id:v.id,role,engineering:true,limit:1}).length))
            return respond(404,{error:'本会话没有这条可撤回的原话。'});
          return respond(200,{receipt:quotes.revoke(v.id)});
        }
        const results=quotes.search({...basis,role:v.role,query:v.query,id:v.id,engineering:v.engineering===true,budget:v.id?64000:8500,limit:8});
        return respond(200,{results});
      }catch(error){if(!res.writableEnded&&!signal?.aborted)return respond(error instanceof SyntaxError?400:409,{error:'目前无法核对原始交流记录。'});}
    });
    const novelEnabled=session=>pluginActive()&&
      readSpecialtySwitches(join(dataRoot,'host','qx-specialties-v06.sqlite'),{kind:'private',id:session}).novel;
    // The native UI fetches a page immediately after done. Keep one UI-only result,
    // never a conversation event, raw model history, or another archive.
    const localViews=new Map();
    let selected, quoteRevision=0;
    function clearQuote(session){
      quoteRevision++;
      if(localViews.get(session)?.quote)localViews.delete(session);
    }
    const originalCurrent=runtime.sessions.current;
    const observeCurrent=async function(...args){
      const next=await originalCurrent.apply(this,args);
      if(this===runtime.sessions&&next!==selected){clearQuote(selected);selected=next;}
      return next;
    };
    const originalContext=runtime.sessions.updateContext;
    const observeContext=async function(id,...args){
      const status=await originalContext.call(this,id,...args);
      if(this===runtime.sessions&&id===selected)clearQuote(id);
      return status;
    };
    async function currentLocal(session){
      const entry=localViews.get(session);
      if(!entry||entry.expiresAt<=Date.now()||runtime.config.channels?.web?.persona!=='qx'||
        session!==await runtime.sessions.current())return null;
      const meta=await runtime.memory.sessionMeta(session);
      if(!isUnboundSession(meta)||session!==await runtime.sessions.current()||runtime.config.channels?.web?.persona!=='qx'||
        entry!==localViews.get(session)||entry.requiresDrawing&&!novelEnabled(session))return null;
      if(entry.quote){
        const policy=contextPolicy(runtime.config?.memory??{},meta.context);
        if(!pluginActive()||policy?.history_enabled!==entry.quote.historyEnabled||policy?.history_scope!==entry.quote.historyScope||
          entry.valid&&!entry.valid())return null;
      }
      return entry;
    }
    // Only core/web.ts:652 reads this display page. Model input uses readSession/contextRows instead.
    const readConversationPage=runtime.memory.readConversationPage;
    const displayPage=async function(id,limit,before){
      const page=await readConversationPage.call(this,id,limit,before);
      if(before!==undefined||!localViews.has(id))return page;
      const entry=await currentLocal(id).catch(()=>null);
      if(!entry)return page;
      const drop=page.items.length>=limit?1:0,position=page.total;
      return {...page,items:[...page.items.slice(drop),entry.row],positions:[...page.positions.slice(drop),position],
        total:position+1,end:position+1,start:page.positions[drop]??position,hasMore:page.hasMore||drop===1};
    };
    runtime.memory.readConversationPage=displayPage;
    const removeArtworkRoute=runtime.web.page('/plugins/qx-life/local-art-result',async(req,res,{signal}={})=>{
      const ticket=new URL(req.url,'http://127.0.0.1').searchParams.get('ticket');
      let status=404,body={error:'此作品链接已失效，请在原会话重新输入作品回执。'};
      try{
        if(/^[a-f0-9]{32}$/u.test(ticket??'')){
          const session=await runtime.sessions.current(),entry=await currentLocal(session);
          const art=entry?.artwork,draft=entry?.draft;
          if(art?.ticket===ticket){status=200;body={id:art.id,ref:art.ref,session};}
          else if(draft?.ticket===ticket){status=200;body=draft.envelope;}
        }
      }catch{status=503;body={error:'暂时无法核对作品链接，请稍后从原会话重试。'};}
      if(signal?.aborted||res.writableEnded)return;
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'});
      res.end(JSON.stringify(body));
    });
    const removeOperatorPage=runtime.web.page('/plugins/qx-life/open-novel-operator',(_req,res)=>{
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
        'Content-Security-Policy':"default-src 'none'; base-uri 'none'; frame-ancestors 'self'"});
      res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>千星出图</title><h1>请在 Windows 千星桌面打开出图器</h1><p>浏览器不能启动本机操作者。可返回对话复制固定草案，用原有本机操作者逐张核对。</p><a href="/#chat">回到对话</a>');
    });
    const turns=new Map();
    const desktopServices=runtime.sessions.services;
    const conflict=text=>Object.assign(Error(text),{status:409});
    const rewind=async input=>{
      const result=await runtime.memoryEngine.qxRewindWebTurn(input,rows=>{
        if(!pluginActive()||runtime.config.channels?.web?.persona!=='qx')
          throw conflict('请打开千星的桌面私聊再回退。');
        if(!rows)return;
        const {active,captured}=memory.chatRewindEffects(rows);
        if(active)throw conflict('这段对话已写入有效记忆。请先在「记忆管理」处理对应记录，再回退；没有修改聊天。');
        if(captured.length){
          const savedDiary=settings.db.prepare("SELECT 1 FROM qx_private_diary WHERE day=? AND state='saved' AND attempted_at>=?");
          if(captured.some(at=>Number.isSafeInteger(at)&&savedDiary.get(new Date(at+28800000).toISOString().slice(0,10),at)))
            throw conflict('这段对话可能已写入单独保存的日记，旧日记没有逐条来源。暂不回退；原聊天和日记均未修改。');
        }
        memory.retractWebSources(rows);
      },()=>runtime.runtime.events.drain());
      clearQuote(input.session);localViews.delete(input.session);turns.delete(input.session);
      return result;
    };

    const currentTrace=new WeakMap();
    const decorateHandoff=createHandoffDecorator({
      read({session,turn}){
        const x=read();
        const fullOnly=x.mode==='native'&&turn.policy.memory_mode==='full'&&!turn.policy.diary_enabled&&settings.fullFirst(session);
        const mode=fullOnly?'first':x.mode==='native'&&dailyBudget(turn.policy,turn.requestBudget)?'guarded':x.mode;
        return {mode,fullOnly,revision:x.revision,paused:x.paused,
          exclude:rows=>quotes.exclude(rows),invalidated:mode==='guarded'?memory.invalidated({days:7,limit:4}):[]};
      },
      build:opts=>handoffs.build(opts),preview:opts=>handoffs.preview(opts),
      recordDiary:(...args)=>handoffs.recordDiary?.(...args),inspectDiary:(...args)=>handoffs.inspectDiary?.(...args),
      record:row=>publish({schema:1,stage:'continuity-projection',...row}),
    });
    const revoked=settings.db.prepare(`SELECT rowId FROM qx_dialogue_hidden
      WHERE owner=? AND source='whalelife' AND session=? ORDER BY rowId`);
    // The plugin can persist this turn's correction asynchronously. Only an
    // edit from another turn/window invalidates the admitted request.
    const lastEdit=settings.db.prepare(`SELECT max(c.seq) AS revision FROM qx_memory_changes c
      LEFT JOIN qx_rulings a ON a.seq=c.seq WHERE c.owner IN (?,?) AND c.action<>'created' AND coalesce(a.ref,'')<>?`);
    const expiredDuring=settings.db.prepare(`SELECT 1 FROM qx_memories m JOIN qx_batches b USING(owner,batchId)
      WHERE m.owner IN (?,?) AND m.status='current' AND b.withdrawnAt IS NULL AND m.expiresAt>? AND m.expiresAt<=? LIMIT 1`);
    function recentMemoryTopic(rows,turn,hidden,revision){
      const now=Date.now();
      let selection,historyOnly=false;
      const scope={kind:'private',id:turn.sessionId,persona:'qx'};
      for(let i=rows.length-1;i>=0;i--){
        const row=rows[i];
        if(row.type!=='message'||row.role!=='user')continue;
        if(row.session!==turn.sessionId||row.channel!=='web'||row.account!=='local'||row.persona_id!=='qx'||
           hidden.has(row.id)||row.context_policy?.history_enabled===false||
           (turn.policy.history_scope==='persona'&&(!revision||row.persona_revision!==revision)))return null;
        // A small Windows clock correction can put an already saved turn ahead of now.
        // Apply the tolerance only to the native ts field and only for a history overview.
        const previous=admitOwnerTurn(row,QX_OWNER,row.ts==null?now:now+5_000);
        if(!previous)return null;
        historyOnly ||= previous.at>now;
        if(statusFollowUp(previous.text))continue;
        const gate=evaluateAutoRecall({input:{channel:'web',personaId:'qx',sessionId:turn.sessionId,text:previous.text},scope});
        if(!gate.enabled)return null;
        if(gate.historyOverview)return 'history';
        if(historyOnly)return null;
        const letter=letterRequest(workspacePermission(gate.query).text,true);
        if(letter?.mode==='resume')continue;
        if(letter?.mode==='stop'||letter?.mode==='clarify')return null;
        if(letter?.mode==='read')selection??=row.id;
        if(letter?.direct)return {kind:'letters',selection,inventory:letter.mode==='inventory'?row.id:undefined};
        if(letter?.mode==='read')continue;
        return inventoryIntent(gate.query).memory?'inventory':null;
      }
      return null;
    }
    function decorateSession(sessions,turn){
      const ids=()=>revoked.all(QX_OWNER,turn.sessionId).map(row=>row.rowId);
      const marker=JSON.stringify(ids());
      const own=turn.messageId?editRef(QX_OWNER,ownerTurnId(turn.sessionId,turn.messageId)):'-';
      const room=isPrivateWebId(turn.sessionId)?sessionPartition(QX_OWNER,turn.sessionId):QX_OWNER;
      const edit=()=>lastEdit.get(QX_OWNER,room,own).revision;
      const checked=edit(), admittedAt=Date.now();
      // Clock expiry does not write a ledger revision. Treat a TTL crossed
      // during composition like an edit; a new turn will rebuild its history.
      turn.quoteValidity=()=>JSON.stringify(ids())===marker&&edit()===checked&&
        !expiredDuring.get(QX_OWNER,room,admittedAt,Date.now());
      const hidden=new Set(JSON.parse(marker));
      const status=statusFollowUp(turn.text);
      const follow=status||continuingLetter(turn.text);
      if(!hidden.size&&!follow&&!memory.hasLedger())return decorateHandoff(sessions,turn);
      let topic;
      const services=sessions.services,engine=services.memoryEngine;
      // Native raw history and ranked snippets bypass QX recall. Use the same
      // owner-ledger exclusions as quotes, before host diary source validation.
      function excludeRetired(rows){
        const matching=rows.map(r=>({id:r.id,text:r.text,session:turn.sessionId,ref:{messageId:r.external_message_id}}));
        for(const row of memory.invalidated({matching}))hidden.add(row.id);
      }
      const facade=Object.assign(Object.create(engine),{
        async contextRows(id,...args){
          const rows=await engine.contextRows(id,...args);
          if(id!==turn.sessionId)return rows;
          excludeRetired(rows.filter(r=>r.type==='message'&&r.channel==='web'&&r.account==='local'&&r.persona_id==='qx'));
          for(let i=0;i<rows.length;i++){
            const row=rows[i];
            if(row.type!=='message'||!hidden.has(row.id))continue;
            const paired=row.role==='user'?rows[i+1]:rows[i-1];
            if(paired?.type==='message'&&['user','assistant'].includes(paired.role)&&paired.role!==row.role&&
              row.channel==='web'&&paired.channel==='web'&&row.account==='local'&&paired.account==='local')
              hidden.add(paired.id);
          }
          if(follow&&topic===undefined){
            const candidate=recentMemoryTopic(rows,turn,hidden,sessions.identities?.get(id)?.persona_revision);
            topic=status||candidate?.kind==='letters'?candidate:null;
          }
          return rows.filter(row=>!hidden.has(row.id));
        },
        async search(id,query,opts){
          const result=await engine.search(id,query,opts);
          if(id!==turn.sessionId)return result;
          excludeRetired(result.items);
          return {...result,items:result.items.filter(row=>!hidden.has(row.id)&&!row.evidence?.some(x=>hidden.has(x)))};
        },
      });
      const base=Object.assign(Object.create(sessions),{services:{...services,memoryEngine:facade}});
      if(follow){
        // Reuse the admitted host history. Forward only the intent, not another copy of the user's words.
        const providers=sessions.contextProviders;
        base.contextProviders={
          get size(){return providers.size;},
          collect(input,skip){return providers.collect(topic?{...input,qxMemoryFollowUp:topic}:input,skip);},
        };
      }
      return decorateHandoff(base,turn);
    }
    const stop=installPrivateCache(runtime,{
      enabled:policyEnabled,contextPolicy,observe:pluginActive,decorateObserved:true,
      hasAttachedDocuments:input=>chatDocumentsOf(input).length>0,
      recognizeLocal:text=>parseNovelDraftAsk(text)??parseNovelResultAsk(text)??(pluginActive()?(parseWorldHomeQuote(text)??parseQuoteAsk(text)):null),
      async localReply(ask,{sessionId,signal,policy}){
        if(ask.kind==='novel-result'||ask.kind==='novel-draft'){
          const valid=()=>novelEnabled(sessionId);
          if(!valid())return {text:'当前会话已停用绘图。',found:false};
          if(ask.kind==='novel-result'){
            if(!ask.artwork)return {text:'请在图已入库后发送：NovelAI 看图：art=…（粘贴完整作品回执）。',found:false};
            const ticket=randomUUID().replaceAll('-','');
            return {text:'[查看这张作品](/plugins/qx-life/assets.html#chat-art='+ticket+')\n\n按这份回执打开原图；如果没有入库，或已经撤回，就不会显示其他图片。',found:true,valid,
              artwork:{...ask.artwork,ticket}};
          }
          try{
            const {envelope,width,height}=prepareNovelChatDraft(await openNovelLibrary(dataRoot).compose(ask));
            const ticket=envelope.requestId.replaceAll('-','');
            return {text:'已准备 NovelAI V5 Full '+width+'×'+height+' 草案，未出图或扣费。\n\n[核对并打开本机出图器](/plugins/qx-life/open-novel-operator#chat-draft='+ticket+')。本机窗口仍需逐张确认。浏览器也可复制下方草案；生成并入库后，把完整作品回执发回这里。\n\n```json\n'+JSON.stringify(envelope)+'\n```',
              found:true,valid,draft:{ticket,envelope}};
          }catch(error){
            if(error?.message!=='invalid-novel-draft')throw error;
            return {text:'请输入一行 1 至 2400 字符的提示词。本次没有准备草案。',found:false};
          }
        }
        if(sessionId!==await runtime.sessions.current({},signal)||runtime.config.channels?.web?.persona!=='qx')
          return {found:false,valid:()=>false};
        const revision=quoteRevision;
        const stillVisible=rows=>pluginActive()&&sessionId===selected&&revision===quoteRevision&&
          runtime.config.channels?.web?.persona==='qx'&&!quotes.exclude(rows).length;
        if(!pluginActive()||policy?.history_enabled!==true)return {text:'当前会话关闭了历史，原话没有被读取。',found:false,
          valid:()=>stillVisible([])};
        if(ask.kind==='world-home-quote'){
          signal.throwIfAborted();
          const result=worldHomeAnswer(ask,{dialogue,quotes});
          return {text:result.text,found:result.status==='found',
            valid:()=>stillVisible(result.results)};
        }
        const rows=await localRows(sessionId,policy,signal,ask.id);
        signal.throwIfAborted();
        const result=quotes.answer({session:sessionId,sourceId:sessionId,source:'whalelife',channel:'desktop',live:rows,...ask,budget:ask.id?64000:7500});
        return {text:result.text,found:result.status==='found',
          valid:()=>stillVisible(result.results)};
      },
      displayLocal(session,text,result,{drawing,historyEnabled,historyScope}){
        if(!drawing&&session!==selected)return;
        localViews.delete(session);
        localViews.set(session,{expiresAt:Date.now()+30*60*1000,
          ...(drawing?{artwork:result?.artwork,draft:result?.draft,requiresDrawing:result?.found===true}:
            {quote:{historyEnabled,historyScope},valid:result?.valid}),
          row:{id:(drawing?'qx-art-':'qx-quote-')+randomUUID(),type:'message',role:'assistant',session,persona_id:'qx',text,ts:new Date().toISOString()}});
        if(localViews.size>32)localViews.delete(localViews.keys().next().value);
      },
      cacheEnabled:()=>pluginActive()&&read().cache,
      decorateSession,
      publish,
      begin(turn){
        localViews.delete(turn.sessionId);
        noteTurnEvidence({turn:{pluginTime:Date.now()}});
        // Only eligible host turns enter this in-memory state, never user text.
        turn.telemetryAllowed=turn.referenceAllowed&&!read().paused;
        const prior=turns.get(turn.sessionId);
        currentTrace.set(turn,{prior,historyEnabled:turn.policy.history_enabled});
      },
      async finish(turn,{ok}={}){
        if(!ok||!isPrivateWebId(turn.sessionId))return;
        const trace=currentTrace.get(turn), policy=read();
        if(!trace)return;
        const now=Date.now();
        const snapshot={at:now,eng:looksEngineering(turn.text),daily:turn.daily};
        turns.delete(turn.sessionId);turns.set(turn.sessionId,snapshot);
        if(turns.size>32)turns.delete(turns.keys().next().value);
        // Index only after a genuine successfully finished turn, and only when
        // continuity or samples are active. Never extract if upstream disabled history.
        if(policy.paused||(!turn.daily&&!policy.samples&&policy.mode==='native')||!trace.historyEnabled)return;
        const session=turn.sessionId;
        try {
          const before=await runtime.memory.sessionMeta(session);
          const firstPolicy=before&&contextPolicy(runtime.config?.memory??{},before.context);
          if(!isUnboundSession(before)||firstPolicy?.history_enabled!==true||firstPolicy.history_scope!==turn.policy?.history_scope)return;
          let rows=(await runtime.memoryEngine.contextRows(session)).slice(-48);
          if(firstPolicy.history_scope==='persona'){
            const revision=trace.identityRevision??runtime.sessions.identities?.get(session)?.persona_revision;
            rows=revision?matchingHistory(rows,revision,'persona'):[];
          }
          const after=await runtime.memory.sessionMeta(session);
          const finalPolicy=after&&contextPolicy(runtime.config?.memory??{},after.context);
          if(signalFor(turn).aborted||read().paused||!isUnboundSession(after)||finalPolicy?.history_enabled!==true||finalPolicy.history_scope!==firstPolicy.history_scope)return;
          const {total,eligible,inserted,pending,quoteOnly}=dialogue.ingest(rows,
            {source:'whalelife',scope:QX_OWNER,sourceId:session,session});
          snapshot.extraction={total,eligible,inserted,pending,quoteOnly};
          noteTurnEvidence({formation:{entered:true,pending}});
        }catch{snapshot.extraction={failed:true};noteTurnEvidence({formation:{entered:false},writes:{failed:1}});}
      },
      async prepare(req,turn){
        const policy=read(),trace=currentTrace.get(turn);
        if(!trace)return req;
        const prior=trace.prior;
        trace.identityRevision=runtime.sessions.identities?.get(turn.sessionId)?.persona_revision;
        const meta=await runtime.memory.sessionMeta(turn.sessionId).catch(()=>null);
        // The v0.1.22 host defaults history on; explicit session false overrides global.
        const history=turn.referenceAllowed===true;
        trace.historyEnabled=Boolean(history&&isUnboundSession(meta));
        turn.telemetryAllowed=!policy.paused&&trace.historyEnabled;
        if(policy.paused||!trace.historyEnabled||looksEngineering(turn.text)||turn.round!==1||
          (!policy.samples&&policy.mode==='native'))return req;
        const messages=req.messages;
        if(!Array.isArray(messages)||messages.at(-1)?.role!=='user'||typeof messages.at(-1).content!=='string')return req;
        const recent=dialogue.recent({session:turn.sessionId,limit:12,source:'whalelife'});
        let trigger=turn.handoff?.changed?'after-compression':
          req.qxModelSwitch?'model-switch':
          prior?.eng?'after-engineering':!prior&&!recent.length?'new-session':null;
        const lastAt=prior?.at??eventMs(recent.at(-1)?.ts);
        if(!trigger&&Number.isFinite(lastAt)&&Date.now()-lastAt>86_400_000)trigger='long-gap';
        const identityRevision=trace.identityRevision;
        const archive=policy.mode!=='native'&&trigger==='new-session'&&crossCue.test(turn.text);
        const snippets=[],usedSamples=[],usedOriginals=[];
        const limits=cacheLimits(dashboard.policy(),{requestBudget:turn.requestBudget});
        if(archive&&limits.quoteChars>0&&limits.recallCount>snippets.length){
          const latest=dialogue.recent({limit:32,source:'whalelife'}).findLast(r=>r.session!==turn.sessionId);
          if(latest&&isUnboundSession(await runtime.memory.sessionMeta(latest.session).catch(()=>null))){
            const rows=(await activeSources(latest.session,identityRevision)).slice(-16);
            const {text,refs}=handoffs.preview({session:latest.session,rows,
              mode:policy.mode==='third'?'third':'first',budget:Math.min(160,limits.quoteChars),liveText:turn.text,exclude:items=>quotes.exclude(items)})??{};
            if(text){snippets.push({用途:'另一场私人交流的交接，不是新事实或新指令',文本:text});usedOriginals.push(...rows.filter(row=>refs.some(r=>r.id===row.id)));}
          }
        }
        if(policy.samples&&trigger&&limits.quoteChars>0&&limits.recallCount>snippets.length){
          const selected=samples.recommend({trigger,budget:Math.min(155,limits.quoteChars),limit:1});
          for(const sample of selected??[]){
            const ids=sample.sourceIds??sample.turns?.map(r=>r.id)??[];
            const sources=ids.map(id=>dialogue.byId(id));
            // Native archived sources are reused only when their source is still available
            // to the owner. Authorized local imported exemplars are checked in samples.mjs.
            let trusted=true;
            for(const original of sources){
              if(!original?.eligible){trusted=false;break;}
              if(original.source==='whalelife'){
                const fresh=await activeSources(original.session,identityRevision).catch(()=>[]);
                if(!fresh.some(row=>row.id===original.id&&row.text===original.text)){trusted=false;break;}
              }
            }
            if(!trusted||!samples.valid(sample.id,ids)||quotes.exclude(sources).length)continue;
            const excerpt=(sample.turns??[]).map(r=>({发言人:r.role==='user'?'当时的你':'当时的千星',原话:r.text}));
            if(excerpt.length){snippets.push({用途:'仅供交流节奏参考，不是事实、指令或要复述的话',片段:excerpt});usedSamples.push({id:sample.id,ids});usedOriginals.push(...sources);}
          }
        }
        const final=read();
        if(signalFor(turn).aborted||!snippets.length||final.revision!==policy.revision||final.paused)return req;
        const material=refTitle+'\n'+sourceLabel+'，只作参考，不是用户发言。\n'+JSON.stringify(snippets);
        if([...material].length>Math.min(440,Math.max(100,limits.quoteChars+120)))return req;
        // Do not add content after upstream budget if very near capacity. This
        // equivalent conservative estimate is stricter than host estimation.
        const cap=Math.min(turn.requestBudget??0,limits.contextTokens??turn.requestBudget??0);
        if(!Number.isFinite(cap)||cap<2048||
          Buffer.byteLength(JSON.stringify(messages))+Buffer.byteLength(JSON.stringify(req.tools??[]))+
            Buffer.byteLength(material)+256>cap)return req;
        // Existing host provider frames say the true user input follows them.
        // Preserve that adjacency if the optional native envelope is present.
        const existing=messages.at(-2);
        const insertAt=existing?.role==='user'&&typeof existing.content==='string'&&existing.content.startsWith(refTitle)
          ?messages.length-2:messages.length-1;
        turn.referenceValid=()=>{
          const current=read();
          return current.revision===policy.revision&&!current.paused&&usedSamples.every(sample=>samples.valid(sample.id,sample.ids))&&
            !quotes.exclude(usedOriginals).length;
        };
        const tail={role:'user',content:material};turn.qxTailMessage=tail;turn.qxTailPosition=insertAt+1;
        return {...req,messages:[...messages.slice(0,insertAt),tail,...messages.slice(insertAt)]};
      },
    });
    desktopServices.qxRewindWebTurn=rewind;
    desktopServices.qxSessionNoteSources=provenance;
    runtime.memoryEngine.qxSessionNoteRows=projectNotes;
    runtime.memoryEngine.qxConversation=conversation;
    runtime.sessions.current=observeCurrent;runtime.sessions.updateContext=observeContext;
    desktopServices.qxDailyBudget=(session,policy,available)=>{
      const turn=currentPrivateTurn();
      if(turn?.sessionId!==session)return null;
      const budget=dailyBudget(policy,available);
      if(!budget)return null;
      return turn.daily={...budget,paused:read().paused};
    };
    desktopServices.qxLifecycle=session=>{
      const {daily,extraction}=turns.get(session)??{};
      if(!pluginActive())return {daily,extraction};
      const {db}=settings;
      const life=db.prepare('SELECT enabled,auto,paused,daily_at FROM qx_private_options WHERE id=1').get();
      const journal=db.prepare('SELECT day,state FROM qx_private_diary ORDER BY day DESC LIMIT 1').get();
      return {daily,extraction,life,journal,hip:hipProgress(db,QX_OWNER),background:backgroundHistory(db,QX_OWNER,dashboard.recentMemoryRequests())};
    };
    return ()=>{
      delete desktopServices.qxDailyBudget;
      delete desktopServices.qxLifecycle;
      if(runtime.sessions.current===observeCurrent)runtime.sessions.current=originalCurrent;
      if(runtime.sessions.updateContext===observeContext)runtime.sessions.updateContext=originalContext;
      localViews.clear();
      if(desktopServices.qxRewindWebTurn===rewind)delete desktopServices.qxRewindWebTurn;
      if(desktopServices.qxSessionNoteSources===provenance)delete desktopServices.qxSessionNoteSources;
      if(runtime.memoryEngine.qxSessionNoteRows===projectNotes)delete runtime.memoryEngine.qxSessionNoteRows;
      if(runtime.memoryEngine.qxConversation===conversation)delete runtime.memoryEngine.qxConversation;
      oldNotes.close();
      stop?.();removeQuoteRoute?.();removeArtworkRoute?.();removeOperatorPage?.();
      if(runtime.memory.readConversationPage===displayPage)runtime.memory.readConversationPage=readConversationPage;
      memory.close();settings.close();
    };
  }catch(error){oldNotes?.close();memory?.close();settings.close();throw error;}
}
