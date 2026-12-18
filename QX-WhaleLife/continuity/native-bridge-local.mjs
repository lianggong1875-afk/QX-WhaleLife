/** Local quote/novel UI-only routes, temporary view projection, and localReply
 * handling for QX native-bridge. */
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {isPrivateWebId,isUnboundSession} from './settings.mjs';
import {parseQuoteAsk} from './quote.mjs';
import {parseWorldHomeQuote,worldHomeAnswer} from './world-home.mjs';
import {parseNovelDraftAsk,parseNovelResultAsk,prepareNovelChatDraft} from '../services/novel/novel-protocol.mjs';
import {readSpecialtySwitches} from '../runtime-tools/index.mjs';
import {openNovelLibrary} from '../services/novel/novel-library.mjs';

export function mountLocalRoutes({runtime,dataRoot,contextPolicy,pluginActive,localRows,dialogue,quotes}){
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

  const recognizeLocal=text=>parseNovelDraftAsk(text)??parseNovelResultAsk(text)??(pluginActive()?(parseWorldHomeQuote(text)??parseQuoteAsk(text)):null);
  async function localReply(ask,{sessionId,signal,policy}){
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
  }
  function displayLocal(session,text,result,{drawing,historyEnabled,historyScope}){
    if(!drawing&&session!==selected)return;
    localViews.delete(session);
    localViews.set(session,{expiresAt:Date.now()+30*60*1000,
      ...(drawing?{artwork:result?.artwork,draft:result?.draft,requiresDrawing:result?.found===true}:
        {quote:{historyEnabled,historyScope},valid:result?.valid}),
      row:{id:(drawing?'qx-art-':'qx-quote-')+randomUUID(),type:'message',role:'assistant',session,persona_id:'qx',text,ts:new Date().toISOString()}});
    if(localViews.size>32)localViews.delete(localViews.keys().next().value);
  }
  function attachObservers(){
    runtime.sessions.current=observeCurrent;
    runtime.sessions.updateContext=observeContext;
  }
  function cleanup(){
    if(runtime.sessions.current===observeCurrent)runtime.sessions.current=originalCurrent;
    if(runtime.sessions.updateContext===observeContext)runtime.sessions.updateContext=originalContext;
    localViews.clear();
    removeQuoteRoute?.();removeArtworkRoute?.();removeOperatorPage?.();
    if(runtime.memory.readConversationPage===displayPage)runtime.memory.readConversationPage=readConversationPage;
  }
  return {localViews,clearQuote,recognizeLocal,localReply,displayLocal,attachObservers,cleanup};
}
