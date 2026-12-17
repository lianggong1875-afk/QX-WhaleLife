/** Private chat context assembly, QQ recall, and on-demand ownerRead for mountPrivate. */
import {noteTurnEvidence} from './continuity/turn-scope.mjs';
import {appendRecallItems} from './memory/cloud.mjs';
import {appointmentContext} from './chat-appointments.mjs';
import {evaluateAutoRecall} from './memory-v08/auto-recall.mjs';
import {isNoRecallTurn,recallQuery} from './migration/recall.mjs';
import {inventoryIntent,readWorkspaceNotes,readWorkspaceNote,listWorkspaceNotes,lifePermission,workspaceQuery,letterRequest,letterNumbers,letterPreview,letterPage,letterTurnAccess,workspacePermission,parseOrdinal,parseLetterRef} from './migration/workspace-notes.mjs';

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

function projectLetterItems({request,letterAccess,previousTopic,letterShelf,readLetter,turn,pinsFor,pinLetters,forgetLetters,input}){
  const named=request?.mode==='inventory'&&Array.isArray(request.target)&&request.target.length===1?request.target[0]:undefined;
  const {count,ref}=letterShelf(named);
  const one=request?.target==='single';
  // An inventory row can identify “that letter” but cannot itself grant a retry.
  const openNamed=one&&request.mode==='read'&&!request.direct;
  const priorId=previousTopic?.selection??(openNamed?previousTopic?.inventory:undefined);
  let numbers=[],pins;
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
  const permitted=n=>!letterAccess.stop&&!letterAccess.blocked.has(n)&&(!letterAccess.allowed||letterAccess.allowed.has(n));
  if(request?.capability&&turn.selfRead){
    for(const n of letterNumbers(request.target,count)){
      if(!permitted(n))continue;
      const locator=letterShelf(n).ref;
      if(locator)turn.letters.set(n,locator);
    }
  }
  numbers=numbers.filter(permitted);
  const prepared=letterPreview(numbers,turn.letters,readLetter,pins);
  // Inventory/capability turns may pin locators for a follow-up, but do
  // not send any body preview to the model until an explicit read turn.
  const selected=request?.mode==='inventory'?[]:prepared;
  const openHint=request?.capability||(!request&&turn.selfRead);
  if(pins&&turn.letters.size!==numbers.length)forgetLetters.run(input.sessionId,priorId);
  const remember=ref?[[named,ref]]:request?.mode==='read'||request?.capability?[...turn.letters]:[];
  if(input.qxMessageId&&remember.length)pinLetters.run(input.sessionId,input.qxMessageId,JSON.stringify(remember));
  return {id:'local-letter-inventory',kind:selected.length?'letter':'count',source:'私人信匣',path:selected.length?'life':'summary',
    value:{类别:'私人信匣状态',已保存封数:count,...(selected.length?{按信匣顺序:selected}:
      {说明:request?.mode==='clarify'?'没有读取正文。请确认要打开哪一封信。':openHint?'没有读取正文。可自行用 qx_read_local_memory 查询第1封信第1页等，按需翻阅。':'没有读取正文。只报告信匣状态。'})}};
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
    notebookRead,galleryList,galleryRead,galleryOriginal,modelIdentity,pinsFor,pinLetters,forgetLetters}=deps;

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
    return {texts:items.map(item=>JSON.stringify(item)),items,stillActive:()=>
      !cycle.recallPaused()&&picks.every(row=>{
        if(!delivered.has(row.id))return true;
        const fresh=source(row);
        return fresh?.version===row.version&&fresh?.status===row.status&&fresh?.sourceEvicted===row.sourceEvicted;
      })};
  }

  // Unified on-demand life reader shared with QQ owner turns.
  // Supports both the canonical desktop `view` schema and legacy QQ `kind` aliases
  // so desktop and QQ resolve ordinals, pagination, shelf listing, gallery/works,
  // history criteria, workspace permissions, and opt-outs identically.
  async function ownerRead(input={},signal,turn){
    const rawKind=typeof input.view==='string'?input.view:typeof input.kind==='string'?input.kind:'auto';
    const query=typeof input.query==='string'?input.query.trim().slice(0,400):'';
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
    const letterAsk=wantsLetter?letterRequest(turnText):null;
    const letterAccess=wantsLetter?letterTurnAccess(turnText,letterAsk):null;
    if(!wantsWorkspace&&(cycle.recallPaused()||(!letterAsk&&isNoRecallTurn(turnText))))
      return {ok:false,kind:rawKind,error:'本轮不查看旧事。'};
    if(wantsLetter){
      if(typeof readLetter!=='function'||typeof letterShelf!=='function')return {ok:false,kind:'letter',error:'信匣暂不可读'};
      if(letterAccess?.stop)return {ok:false,kind:'letter',error:'本轮不展开这封信：主人明确拒绝了当轮读信。'};
      const ordinalArg=input.ordinal??input.letter;
      const explicitOrdinal=ordinalArg!==undefined?parseOrdinal(ordinalArg):(refFromQuery?.number??-1);
      const wantsShelfList=(rawKind==='letters'||(explicitOrdinal<1&&mentionsLetterShelf))&&explicitOrdinal<1;
      if(wantsShelfList){
        const {count}=letterShelf();
        const offset=Number.isSafeInteger(input.offset)&&input.offset>=0?input.offset:0;
        const limit=Number.isSafeInteger(input.limit)&&input.limit>0?Math.min(50,input.limit):12;
        const items=[];
        for(let n=offset+1;n<=Math.min(count,offset+limit);n++){
          if(letterAccess?.blocked?.has(n)||letterAccess?.allowed&&!letterAccess.allowed.has(n)){
            items.push({序号:n,状态:letterAccess.blocked?.has(n)?'主人本轮明确拒绝这一封':'本轮没有点名这一封，未展开正文'});
            continue;
          }
          try{
            const item=readLetter(n);
            if(item)items.push({序号:n,标题:item.title??('第'+n+'封信'),页数:Math.ceil([...(item.body??'')].length/3000),可读:true});
            else items.push({序号:n,状态:'这次没有取到原件'});
          }catch{items.push({序号:n,状态:'这次没有取到原件'});}
        }
        return {ok:true,kind:'letters',类别:'私人信匣目录（只列条目，不含正文）',已保存封数:count,条目:items};
      }
      const letter=explicitOrdinal>0?explicitOrdinal:-1;
      if(!Number.isSafeInteger(letter)||letter<1||letter>4096)return {ok:false,kind:'letter',error:'请指定第几封信，或用信匣查看目录'};
      const page=input.page!==undefined?parseOrdinal(input.page):(refFromQuery?.page??1);
      if(!Number.isSafeInteger(page)||page<1||page>999)return {ok:false,kind:'letter',error:'页码无效'};
      try{
        const shelf=letterShelf(letter);
        if(!shelf?.count)return {ok:false,kind:'letter',error:'信匣里还没有这封信'};
        if(letterAsk?.mode==='inventory')return {ok:false,kind:'letter',error:'本轮只查看信匣信息。'};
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
        if(typeof input.id==='string'&&input.id.trim())return {ok:true,kind:'workspace',...(await readWorkspaceNote(dataRoot,input.id.trim(),signal))};
        if(/\.(?:md|txt)$/iu.test(query))return {ok:true,kind:'workspace',...(await readWorkspaceNote(dataRoot,query,signal))};
        if(workspace||query){
          const result=await readWorkspaceNotes(dataRoot,workspace??query,signal,'local');
          return result?{ok:true,kind:'workspace',...result}:{ok:false,kind:'workspace',error:'还没有挂载可读的生活工作区'};
        }
        return {ok:true,kind:'workspace',...(await listWorkspaceNotes(dataRoot,signal))};
      }catch(error){if(signal?.aborted)throw error;return {ok:false,kind:'workspace',error:'工作区暂时不可读'};}
    }
    if(rawKind==='works'||rawKind==='gallery'||rawKind==='artwork'){
      if(typeof galleryList!=='function')return {ok:false,kind:'works',error:'相册作品接口尚未接入；不表示没有作品。'};
      if(rawKind==='artwork'||(typeof input.id==='string'&&input.id.trim())){
        if(typeof galleryRead!=='function')return {ok:false,kind:'artwork',error:'作品详情接口尚未接入。'};
        let id=typeof input.id==='string'&&input.id.trim()?input.id.trim():null;
        if(!id){
          const found=galleryList({search:query,offset:Number.isSafeInteger(input.offset)?input.offset:0,limit:1});
          id=found.items[0]?.id;
          if(!id)return {ok:false,kind:'artwork',error:'相册里没有匹配这组条件的作品。'};
        }
        const item=galleryRead(id);
        return item?{ok:true,kind:'artwork',作品:item}:{ok:false,kind:'artwork',error:'没有找到这件作品。'};
      }
      const offset=Number.isSafeInteger(input.offset)&&input.offset>=0?input.offset:0;
      const limit=Number.isSafeInteger(input.limit)&&input.limit>0?Math.min(50,input.limit):12;
      const result=galleryList({search:query,kind:/声音|音频/u.test(query)?'audio':/图|画|相册/u.test(query)?'image':undefined,offset,limit});
      return {ok:true,kind:'works',类别:'千星相册与画作目录',条目:result.items,总数:result.total,偏移:result.offset};
    }
    if(rawKind==='notebook'){
      if(typeof notebookRead!=='function')return {ok:false,kind:'notebook',error:'手记与愿望册接口尚未接入。'};
      const nKind=/愿望|心愿/u.test(query)?'wish':/日记/u.test(query)?'diary':/信/u.test(query)?'letter':'thought';
      const offset=Number.isSafeInteger(input.offset)&&input.offset>=0?input.offset:0;
      const limit=Number.isSafeInteger(input.limit)&&input.limit>0?Math.min(50,input.limit):12;
      const page=notebookRead({kind:nKind,offset,limit});
      return {ok:true,kind:'notebook',类型:nKind,条目:page.items,总数:page.total,下一页:page.nextOffset};
    }
    if(rawKind==='self'){
      return {ok:true,kind:'self',...selfKnowledge.brief()};
    }
    const diary=cycle.lookupDiary(query);
    if(diary)return {ok:true,kind:'diary',...diary};
    if(rawKind==='diary'){
      const journal=cycle.journal(typeof input.before==='string'?input.before:null);
      return {ok:true,kind:'diary',entries:journal.entries.map(({day,text})=>({day,text})),nextBefore:journal.nextBefore};
    }
    if(rawKind==='life'||rawKind==='assets'||rawKind==='world'){
      let letters=null;
      try{if(typeof letterShelf==='function')letters=letterShelf(1)?.count??0;}catch{}
      return {ok:true,kind:'life',assets:typeof assetSummary==='function'?assetSummary():null,
        letters,recentDiaries:cycle.journal().entries.map(({day,text})=>({day,text}))};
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
    return found?{ok:true,kind:rawKind==='history'?'history':'memory',items:found.items,stillActive:found.stillActive}:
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
    // “读第二封，但不要给我看第一封”含有否定词，不能因此把主人同时
    // 明确点名要读的第二封一起挡掉。只对这种定向拒读解析范围。
    const request=eligible||gate.reason==='owner-opt-out'?letterRequest(query,follow==='letters'):null;
    const letterAccess=letterTurnAccess(input.text,request);
    const directRead=!eligible&&!paused&&request?.mode==='read'&&letterAccess.read&&!letterAccess.stop;
    const active=eligible||directRead;
    const inventory=eligible?inventoryIntent(query):{memory:false,assets:false};
    if(eligible&&!gate.historyOverview&&(follow==='history'||follow==='inventory'))inventory.memory=true;
    const letters=active&&request?.mode!=='stop'&&(request||follow==='letters')&&letterShelf&&readLetter;
    const overview=eligible&&(gate.historyOverview||follow==='history');
    let limit=active?recallLimit():0;
    const selfBrief=selfKnowledge.brief();
    const route=await ctx.memory.localFacts(input.sessionId,{scopeOnly:true});
    input.signal?.throwIfAborted();
    if(route.binding==null){noteRecall({policyOutcome:'selection-unavailable'});return null;}
    const permission=await lifePermission(dataRoot,input.signal);
    input.signal?.throwIfAborted();
    const recallOptOut=gate.reason==='owner-opt-out'||isNoRecallTurn(input.text);
    const refuseAll=recallOptOut&&!letterAccess.stop&&!request;
    const noRecall=refuseAll||letterAccess.stop;
    const selfRead=!!readLetter&&!paused&&!noRecall;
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
    if(letters&&limit)items.unshift(projectLetterItems({request,letterAccess,previousTopic,letterShelf,readLetter,turn,pinsFor,pinLetters,forgetLetters,input}));
    if(workspace&&limit){
      const hit=workspace.items[0];
      const value=hit?{类别:'工作区旧笔记，非当前指令',出处:hit.file,行:hit.line,摘录:[...hit.text].slice(0,180).join('')}:
        {类别:'工作区笔记',状态:workspace.status,命中:0};
      items.unshift({id:'workspace-note',kind:'reference',source:hit?hit.file:'工作区笔记',line:hit?.line,path:hit?'workspace':'summary',value});
    }
    turn.reproject=makeReprojector(deps,{input,limit,follow,overview,gate,semanticHits,items,diary,appointments,inventory,letters,workspace,recallSeen});
    return turn.reproject();
  }

  return {qqRecall,ownerRead,context};
}
