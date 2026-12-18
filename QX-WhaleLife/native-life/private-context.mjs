/** Private chat context assembly, QQ recall, and on-demand ownerRead for mountPrivate. */
import {noteTurnEvidence} from './continuity/turn-scope.mjs';
import {appendRecallItems} from './memory/cloud.mjs';
import {appointmentContext} from './chat-appointments.mjs';
import {evaluateAutoRecall} from './memory/auto-recall.mjs';
import {isNoRecallTurn,recallQuery} from './migration/recall.mjs';
import {inventoryIntent,readWorkspaceNotes,lifePermission,workspaceQuery,mentionsLetters,letterPage,letterTurnAccess,workspacePermission,parseOrdinal,parseLetterRef} from './migration/workspace-notes.mjs';
import {readLettersView,readWorkspaceView,readNotebookView,readGalleryView,readArtworkView} from './private-tools.mjs';

async function runCloudSearch(settings,query,limit,inputSignal,recallSeen,warn){
  const semanticHits=new Map();
  recallSeen.semanticStatus='attempted';
  const remoteStats={semantic:'disabled',rerank:'disabled'};
  const small=AbortSignal.timeout(385);
  const signal=inputSignal?AbortSignal.any([small,inputSignal]):small;
  let onAbort;
  try{
    const remote=await Promise.race([
      settings.search(query,{signal,limit:Math.min(4,limit),deadlineAt:Date.now()+355,report:remoteStats}),
      new Promise((_,reject)=>{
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
    if(!inputSignal?.aborted){
      recallSeen.semanticStatus=small.aborted?'timeout':'failed';
      if(small.aborted)recallSeen.timedOut=true;
      warn('本轮语义检索失败，仅使用本机资料。');
    }
  }finally{if(onAbort)signal.removeEventListener('abort',onAbort);}
  return semanticHits;
}

// Automatic context only surfaces shelf metadata (count, titles, page counts)
// — never letter bodies. QX chooses and reads pages via qx_read_local_memory.
function projectLetterInventory({letterShelf,readLetter,letterAccess}){
  const {count}=letterShelf();
  const items=[];
  if(typeof readLetter==='function'&&count>0){
    for(let n=1;n<=Math.min(count,12);n++){
      if(letterAccess?.blocked?.has(n)||(letterAccess?.allowed&&!letterAccess.allowed.has(n)))continue;
      try{
        const item=readLetter(n);
        if(item)items.push({序号:n,标题:item.title??('第'+n+'封信'),页数:Math.ceil([...(item.body??'')].length/3000)});
      }catch{}
    }
  }
  return {id:'local-letter-inventory',kind:'count',source:'私人信匣',path:'summary',
    value:{类别:'私人信匣状态',已保存封数:count,...(items.length?{目录:items}:{}),
      说明:letterAccess?.inventoryOnly?'没有读取正文。只报告信匣目录与数量。':
        '没有读取正文。需要读信时可自行用 qx_read_local_memory（view=letter、ordinal=序号、page=页码）按需翻阅。'}};
}

function makeReprojector(deps,{input,limit,follow,overview,gate,semanticHits,items,diary,appointments,inventory,letters,workspace,recallSeen}){
  const {cycle,hip,recallLimit,pendingTargets,selection}=deps;
  // The same turn can change a fact after its first request. Reuse the
  // selected topic and cached ranks; do not repeat vector or workspace I/O.
  return ()=>{
    if(cycle.recallPaused())return null;
    const currentLimit=Math.min(limit,recallLimit());
    const rows=currentLimit&&follow!=='inventory'
      ?hip.recall(follow==='history'?'以前都发生了什么？':gate.query,{rankedIds:[...semanticHits.keys()],
        limit:currentLimit,session:input.sessionId}):[];
    const projected=items.filter(i=>i.id!=='self-cognition');
    const stats={};
    appendRecallItems(projected,rows,{overview,mode:gate.mode,semanticHits,
      pendingTargets:rows.length?pendingTargets({channel:'web',scope:input.sessionId,nativeId:input.qxMessageId}):undefined,stats});
    // The fixed self directory has its own budget. It must not crowd out retrieved facts.
    const directory=items.find(i=>i.id==='self-cognition');
    if(directory)projected.unshift(directory);
    const executed=Boolean(currentLimit&&follow!=='inventory');
    // appendRecallItems splits candidate rows into added (injected), trimmed (token/char budget),
    // and duplicate (same id already projected). Keep budgetTrimmed separate from filtered so
    // budget truncation is not conflated with non-budget filtering/dedupe.
    const trimmed=executed?(stats.trimmed??0):null;
    recallSeen.executed=executed;
    recallSeen.hits=executed?rows.length:null;
    recallSeen.budgetTrimmed=trimmed;
    recallSeen.filtered=executed?Math.max(0,rows.length-(stats.added??0)-(stats.trimmed??0)):null;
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
      candidates:{selected:executed?rows.length:null,budgetTrimmed:trimmed,actuallyInput:stats.added}});
    if(!projected.length){selection.delete(input.sessionId);return null;}
    selection.set(input.sessionId,projected.filter(i=>i.id!=='self-cognition').map(({value,...proof})=>proof));
    if(selection.size>32)selection.delete(selection.keys().next().value);
    return JSON.stringify(projected.map(i=>i.value));
  };
}

export function createPrivateContext(deps){
  const {ctx,dataRoot,world,memory,settings,rankSessionNotes,cycle,hip,selfKnowledge,selection,toolTurns,
    recallLimit,pendingTargets,trusted,webSession,warn,assetSummary,letterShelf,readLetter,
    notebookRead,galleryList,galleryRead,galleryOriginal,modelIdentity}=deps;

  const source=({id,status})=>status==='current'?memory.current(id):memory.history(id)?.record;
  function recallOwner(query,options){
    return hip.recall(query,options).flatMap(item=>{
      const row=source(item);
      return row&&row.status===item.status&&row.text===item.text?[row]:[];
    });
  }

  async function qqRecall(query,criteria,turn,explicit=false,signal){
    if(cycle.recallPaused())return null;
    if(await lifePermission(dataRoot,signal)==='workspace')return null;
    if(!explicit&&isNoRecallTurn(query))return null;
    const gate=explicit?{enabled:true,query}:evaluateAutoRecall({input:{channel:'qq',personaId:'qx',sessionId:'qq-owner',text:query},
      scope:{kind:'private',id:'qq-owner',persona:'qx'},options:{webChannel:'qq'}});
    if(!gate.enabled)return null;
    const precise=explicit||!!criteria;
    const picks=recallOwner(gate.query,{...criteria,explicitTopic:explicit,limit:explicit?6:precise?3:2});
    const selected=appendRecallItems([],picks,{mode:precise?'explicit':'ambient',max:precise?480:230,
      pendingTargets:pendingTargets(turn&&{...turn,channel:'qq'})});
    const items=selected.map(item=>item.value);
    const delivered=new Set(selected.map(item=>item.id));
    const refs=picks.filter(row=>delivered.has(row.id)).map(row=>({
      id:row.id,version:row.version,status:row.status,sourceEvicted:row.sourceEvicted??null,
    }));
    return {texts:items.map(item=>JSON.stringify(item)),items,refs,stillActive:()=>
      !cycle.recallPaused()&&picks.every(row=>{
        if(!delivered.has(row.id))return true;
        const fresh=source(row);
        return fresh?.version===row.version&&fresh?.status===row.status&&fresh?.sourceEvicted===row.sourceEvicted;
      })};
  }

  function recallRefsValid(refs){
    if(!Array.isArray(refs)||!refs.length)return true;
    return refs.every(ref=>{
      if(!ref||typeof ref.id!=='string'||typeof ref.status!=='string')return false;
      const fresh=source(ref);
      return fresh?.version===ref.version&&fresh?.status===ref.status&&(fresh?.sourceEvicted??null)===(ref.sourceEvicted??null);
    });
  }

  // Channel adapter for QQ owner life reads; delegates shared resource views
  // (letters, workspace, gallery/artwork, notebook) to private-tools.mjs.
  async function ownerRead(input={},signal,turn){
    const rawKind=typeof input.view==='string'?input.view:typeof input.kind==='string'?input.kind:'auto';
    const query=typeof input.query==='string'?input.query.trim().slice(0,400):'';
    const offset=Number.isSafeInteger(input.offset)&&input.offset>=0?input.offset:0;
    const limitArg=Number.isSafeInteger(input.limit)&&input.limit>0?Math.min(50,input.limit):12;
    const id=typeof input.id==='string'&&input.id.trim()?input.id.trim():undefined;
    signal?.throwIfAborted();
    const refFromQuery=parseLetterRef(query);
    const mentionsLetterShelf=/信匣|目录|几封|有哪些信|全部信|所有信/u.test(query);
    const wantsLetter=rawKind==='letter'||rawKind==='letters'||(rawKind==='auto'&&(!!refFromQuery||/(?:第\s*[一二三四五六七八九十\d]+\s*封信|信匣)/u.test(query)));
    const workspace=workspaceQuery(query);
    const wantsWorkspace=!wantsLetter&&(rawKind==='workspace'||!!workspace);
    const permission=await lifePermission(dataRoot,signal);
    if(permission==='workspace'&&!wantsWorkspace)
      return {ok:false,kind:rawKind,error:'当前只开放已指定的生活工作区。'};
    const turnText=typeof turn?.text==='string'?turn.text:'';
    const letterAccess=wantsLetter?letterTurnAccess(turnText):null;
    const recallView=wantsLetter||['auto','memory','history','diary','notebook'].includes(rawKind);
    if(recallView&&cycle.recallPaused())
      return {ok:false,kind:rawKind,error:'记忆召回当前已暂停；暂停期间不查旧事，其他生活能力仍可用。'};
    if(recallView&&!letterAccess?.stop&&!letterAccess?.inventoryOnly&&!letterAccess?.blocked?.size&&isNoRecallTurn(turnText))
      return {ok:false,kind:rawKind,error:'本轮不查看旧事。'};
    if(wantsLetter){
      if(typeof readLetter!=='function'||typeof letterShelf!=='function')return {ok:false,kind:'letter',error:'信匣暂不可读'};
      if(letterAccess?.stop)return {ok:false,kind:'letter',error:'本轮不展开这封信：主人明确拒绝了当轮读信。'};
      const ordinalArg=input.ordinal??input.letter;
      const explicitOrdinal=ordinalArg!==undefined?parseOrdinal(ordinalArg):(refFromQuery?.number??-1);
      const wantsShelfList=(rawKind==='letters'||(explicitOrdinal<1&&mentionsLetterShelf))&&explicitOrdinal<1;
      if(wantsShelfList){
        const shelf=readLettersView({letterShelf,readLetter},{lookup:{},query:'',offset,limitArg,turn:{letters:new Map(),selfRead:true,letterAccess}});
        return {ok:true,kind:'letters',...shelf.content};
      }
      if(letterAccess?.inventoryOnly)return {ok:false,kind:'letter',error:'本轮只查看信匣目录，不展开信件正文。'};
      const letter=explicitOrdinal>0?explicitOrdinal:-1;
      if(!Number.isSafeInteger(letter)||letter<1||letter>4096)return {ok:false,kind:'letter',error:'请指定第几封信，或用信匣查看目录'};
      const page=input.page!==undefined?parseOrdinal(input.page):(refFromQuery?.page??1);
      if(!Number.isSafeInteger(page)||page<1||page>999)return {ok:false,kind:'letter',error:'页码无效'};
      try{
        const shelf=letterShelf(letter);
        if(!shelf?.count)return {ok:false,kind:'letter',error:'信匣里还没有这封信'};
        const result=letterPage('第'+letter+'封信第'+page+'页',new Map(),readLetter,true,letterAccess);
        return result?.content?.信件原文?{ok:true,kind:'letter',...result.content}:{ok:false,kind:'letter',error:result?.content?.说明??'这封信暂时不可读'};
      }catch(error){
        if(signal?.aborted)throw error;
        return {ok:false,kind:'letter',error:'这封信暂时不可读，原件没有改动'};
      }
    }
    if(wantsWorkspace){
      if(!workspacePermission(turnText).allowed)return {ok:false,kind:'workspace',error:'本轮不查工作区。'};
      try{
        const result=await readWorkspaceView({dataRoot},{lookup:{id},query:workspace??query,signal,mode:'local'});
        return result.receipt?.status?{ok:false,kind:'workspace',error:result.content.说明}:{ok:true,kind:'workspace',...result.content};
      }catch(error){if(signal?.aborted)throw error;return {ok:false,kind:'workspace',error:'工作区暂时不可读'};}
    }
    if(rawKind==='works'||rawKind==='gallery'||rawKind==='artwork'){
      const isArtwork=rawKind==='artwork'||!!id;
      const res=isArtwork
        ?readArtworkView({galleryList,galleryRead,galleryOriginal},{lookup:{id},query,offset,includeOriginal:false})
        :readGalleryView({galleryList},{query,offset,limitArg});
      return res.receipt?.status?{ok:false,kind:isArtwork?'artwork':'works',error:res.content.说明}:{ok:true,kind:isArtwork?'artwork':'works',...res.content};
    }
    if(rawKind==='notebook'){
      const res=readNotebookView({notebookRead},{query,offset,limitArg});
      return res.receipt?.status?{ok:false,kind:'notebook',error:res.content.说明}:{ok:true,kind:'notebook',...res.content};
    }
    if(rawKind==='self'){
      return {ok:true,kind:'self',...selfKnowledge.brief()};
    }
    if(rawKind==='life'||rawKind==='assets'||rawKind==='world'){
      let letters=null;
      try{if(typeof letterShelf==='function')letters=letterShelf(1)?.count??0;}catch{}
      const snap=typeof world?.snapshot==='function'?world.snapshot():null;
      return {ok:true,kind:'life',assets:typeof assetSummary==='function'?assetSummary():null,
        letters,...(snap?{state:snap.state,now:snap.now,timeZone:snap.timeZone,paused:!!snap.policy?.paused}:{})};
    }
    if(rawKind==='diary'||rawKind==='auto'){
      const diary=query?cycle.lookupDiary(query):null;
      if(diary)return {ok:true,kind:'diary',...diary};
    }
    if(rawKind==='diary'){
      const journal=cycle.journal(typeof input.before==='string'?input.before:null);
      return {ok:true,kind:'diary',entries:journal.entries.map(({day,text})=>({day,text})),nextBefore:journal.nextBefore};
    }
    const mergedCriteria={
      ...(input.criteria&&typeof input.criteria==='object'&&!Array.isArray(input.criteria)?input.criteria:{}),
      ...(input.period?{period:input.period}:{}),
      ...(input.subject?{subject:input.subject}:{}),
      ...(input.world?{world:input.world}:{}),
      ...(input.certainty?{certainty:input.certainty}:{}),
      ...(rawKind==='history'?{period:'history'}:{}),
    };
    const effectiveQuery=query||(rawKind==='history'?'以前都发生了什么？':'');
    if(!effectiveQuery)return {ok:false,kind:'memory',error:'请带上想查的主题、人物或时间段'};
    const found=await qqRecall(effectiveQuery,Object.keys(mergedCriteria).length?mergedCriteria:undefined,turn,true,signal);
    return found?{ok:true,kind:rawKind==='history'?'history':'memory',items:found.items,refs:found.refs,stillActive:found.stillActive}:
      {ok:false,kind:'memory',error:'回忆已暂停'};
  }

  async function context(input){
    if(input.channel!=='web'||input.personaId!=='qx'||!webSession(input.sessionId)||input.contextScope||
       (input.account&&input.account!=='local')||(input.origin&&input.origin.channel!=='web'))return null;
    // Read the existing session, but do not require that a concurrent owner tab
    // still has it selected in order to answer the already-admitted chat turn.
    input.signal?.throwIfAborted();
    const recallSeen={executed:false,hits:null,filtered:null,budgetTrimmed:null,injected:null,sources:[],
      policyOutcome:null,timedOut:false,semanticStatus:'disabled',rerankStatus:'disabled'};
    const noteRecall=(extra={})=>noteTurnEvidence({recall:{...recallSeen,...extra}});
    noteRecall();
    selection.delete(input.sessionId);
    toolTurns.delete(input.sessionId);
    const paused=cycle.recallPaused();
    let diary=paused?null:cycle.lookupDiary(input.text);
    let appointments=paused?null:appointmentContext(input.text,world.snapshot);
    // Excluding this source does not turn off the private ledger for the same turn.
    const permitted=workspacePermission(input.text);
    const recallInput=permitted.allowed?input:{...input,text:permitted.text};
    const gate=evaluateAutoRecall({input:recallInput,scope:{kind:'private',id:input.sessionId,persona:'qx'}});
    // 自动召回关闭只表示“这一轮不主动塞资料”：短回复、粘贴日志、暂停或
    // 当轮拒绝都不能把千星自己的生活工具一起关掉。工具按需独立判断。
    const eligible=gate.enabled&&!paused;
    if(!gate.enabled)noteRecall({policyOutcome:'skipped'});
    if(!eligible){diary=null;appointments=null;}
    const query=eligible?gate.query:input.text;
    const previousTopic=input.qxMemoryFollowUp;
    const follow=typeof previousTopic==='string'?previousTopic:previousTopic?.kind;
    const letterAccess=letterTurnAccess(input.text);
    const active=eligible;
    const inventory=eligible?inventoryIntent(query):{memory:false,assets:false};
    if(eligible&&!gate.historyOverview&&(follow==='history'||follow==='inventory'))inventory.memory=true;
    const letters=active&&!letterAccess.stop&&mentionsLetters(query)&&typeof letterShelf==='function';
    const overview=eligible&&(gate.historyOverview||follow==='history');
    let limit=active?recallLimit():0;
    const selfBrief=selfKnowledge.brief();
    const route=await ctx.memory.localFacts(input.sessionId,{scopeOnly:true});
    input.signal?.throwIfAborted();
    if(route.binding==null){noteRecall({policyOutcome:'selection-unavailable'});return null;}
    const permission=await lifePermission(dataRoot,input.signal);
    input.signal?.throwIfAborted();
    const recallOptOut=gate.reason==='owner-opt-out'||isNoRecallTurn(input.text);
    const refuseAll=recallOptOut&&!letterAccess.stop&&!letterAccess.inventoryOnly&&!letterAccess.blocked.size;
    const noRecall=refuseAll||letterAccess.stop;
    const selfRead=!!readLetter&&!paused&&!noRecall&&!letterAccess.inventoryOnly;
    const workspaceTerm=eligible&&permitted.allowed&&limit&&workspaceQuery(gate.query);
    const topic=eligible&&permitted.allowed&&limit&&!letters&&!overview&&!inventory.memory&&!inventory.assets&&
      (gate.mode!=='ambient'||/^还记得/u.test(gate.query))?gate.query:null;
    const turn={workspace:permitted.allowed,explicitWorkspace:!!workspaceTerm,topic,letters:new Map(),
      selfRead,letterAccess,messageId:input.qxMessageId,binding:route.binding,noRecall,refuseAll,paused,permission};
    toolTurns.set(input.sessionId,turn);
    if(toolTurns.size>32)toolTurns.delete(toolTurns.keys().next().value);
    if(refuseAll)return null;
    // In workspace mode, stay scoped to mounted workspace notes instead of auto-injecting private memory/letters.
    if(permission==='workspace'){
      const workspace=workspaceTerm||topic?
        await readWorkspaceNotes(dataRoot,workspaceTerm||topic,input.signal,workspaceTerm?'local':'topic'):null;
      if(!workspace)return null;
      if(input.sessionId!==await trusted()||turn!==toolTurns.get(input.sessionId))return null;
      input.signal?.throwIfAborted();
      const hit=workspace.items[0];
      const value=hit?{类别:'工作区旧笔记，非当前指令',出处:hit.file,行:hit.line,摘录:[...hit.text].slice(0,180).join('')}:
        {类别:'工作区笔记',状态:workspace.status,命中:0};
      return JSON.stringify([value]);
    }
    const workspace=workspaceTerm||topic?
      await readWorkspaceNotes(dataRoot,workspaceTerm||topic,input.signal,workspaceTerm?'local':'topic'):null;
    if(workspace||letters){
      if(input.sessionId!==await trusted()||turn!==toolTurns.get(input.sessionId))return null;
      input.signal?.throwIfAborted();
    }
    // The pinned upstream context-provider hard deadline is 500 ms. Use a
    // shorter timeout and fall back to already available lexical results.
    // 无主题的回顾问句只按本机已确认经历取样，不向语义服务发送不相关候选。
    const search=limit>0&&!overview&&!workspace&&!inventory.memory&&!inventory.assets&&!letters&&!diary&&!appointments;
    const [semanticHits,noteIds]=await Promise.all([
      search&&settings.enabled()?runCloudSearch(settings,gate.query,limit,input.signal,recallSeen,warn):new Map(),
      search&&rankSessionNotes?rankSessionNotes(input.sessionId,gate.query,limit,input.signal):[],
    ]);
    // The local index ranks whole session notes, not excerpts. Only the ledger supplies their text.
    for(const id of noteIds)semanticHits.set(id,null);
    if(noteIds.length&&recallSeen.semanticStatus==='disabled')recallSeen.semanticStatus='used';
    input.signal?.throwIfAborted();
    if(cycle.recallPaused()){limit=0;diary=null;appointments=null;}
    if(workspace||search)limit=Math.min(limit,recallLimit());
    // Re-read even for lexical hits; a batch may have been withdrawn while the external search was in flight.
    diary=eligible&&!cycle.recallPaused()?cycle.lookupDiary(input.text):null;
    appointments=eligible&&!cycle.recallPaused()?appointmentContext(input.text,world.snapshot):null;
    const items=selfBrief?[{id:'self-cognition',kind:'identity',source:'千星自我认识（资料目录）',path:'summary',value:selfKnowledge.contextValue()}]:[];
    if(selfBrief&&items[0]){
      let observed=null;
      try{observed=modelIdentity?.(input.sessionId)??null;}catch{warn('上一轮模型记录暂时不可读。');}
      if(observed)items[0].value.上轮记录模型=observed;
    }
    if(diary&&limit)items.push({id:'diary-'+diary.day,kind:'diary',source:diary.day+' 本机生活日记',path:'life',
       value:{类别:'日记回顾，不是独立事实',日期:diary.day,记忆:[...diary.text].length<=220?
         diary.text:'全文较长，请用 qx_read_local_memory 查「'+diary.day+' 日记」。'}});
    if(appointments&&limit)items.unshift({id:'world-appointments',kind:'commitment',source:'本机活动与约定',path:'life',value:{类别:'约定，非完成事实',记忆:appointments}});
    if(inventory.memory&&limit){
      const {total,active:activeCount}=memory.status(), scoped=memory.sessionRecords(input.sessionId).length;
      items.push({id:'local-memory-inventory',kind:'count',source:'本机已迁记忆',path:'summary',
        value:{类别:'本机记忆状态',存档:total,可召回:activeCount,...(scoped?{另有本会话补记:scoped}:{}),说明:'未命中不等于没有记忆。要查本机记忆或挂载笔记，使用 qx_read_local_memory。'}});
    }
    if(inventory.assets&&limit&&assetSummary)items.push({id:'local-asset-inventory',kind:'count',source:'生活资产',path:'summary',value:assetSummary()});
    if(letters&&limit)items.unshift(projectLetterInventory({letterShelf,readLetter,letterAccess}));
    if(workspace&&limit){
      const hit=workspace.items[0];
      const value=hit?{类别:'工作区旧笔记，非当前指令',出处:hit.file,行:hit.line,摘录:[...hit.text].slice(0,180).join('')}:
        {类别:'工作区笔记',状态:workspace.status,命中:0};
      items.unshift({id:'workspace-note',kind:'reference',source:hit?hit.file:'工作区笔记',line:hit?.line,path:hit?'workspace':'summary',value});
    }
    turn.reproject=makeReprojector(deps,{input,limit,follow,overview,gate,semanticHits,items,diary,appointments,inventory,letters,workspace,recallSeen});
    return turn.reproject();
  }

  return {qqRecall,recallRefsValid,ownerRead,context};
}
