/** 语义记忆整理结果的落地控制器，处理新鲜度校验、冲突记录、短期状态与长期偏好分流及去重合并；依赖 semantic-memory.mjs、arbiter-schema.mjs 与 migration/recall.mjs。 */
import {meaningOperations} from './semantic-memory.mjs';
import {choose,rankTargets} from '../migration/recall.mjs';
import {digest,folded,normalize} from '../migration/format.mjs';
import {DAY,stable,bad,textOK,unlocated,stateOf,editRef} from './arbiter-schema.mjs';

const sameSource=(row,source)=>row&&row.signature===source.signature&&row.lineId===source.lineId&&row.observedAt===source.at;
const isDurable=row=>['identity','relationship'].includes(row?.kind)||
  row?.kind==='preference'||row?.claim?.persistence==='lasting';

function checkSemanticFreshness(ctx,views,ops,source,t){
  const {owner,stmts}=ctx;
  const {find,typed}=views;
  for(const {old} of ops){
    if(!old)continue;
    const fresh=find(old.id);
    if(!fresh||stateOf(fresh,t)!=='current'||(fresh.observedAt??fresh.createdAt)>source.at||
       stmts.last.get(owner,old.id).version!==old.version)return false;
    const prior=typed(old.id);
    if(prior&&JSON.parse(prior.body).evidenceIds.some(line=>(stmts.evidenceSource.get(owner,line)?.observedAt??0)>source.at))
      return false;
  }
  return true;
}

function applySemanticOperation(ctx,views,matchingFacts,state,op,ordinal){
  const {owner,api,stmts,replace}=ctx;
  const {find,putTime,touchTime}=views;
  const {source,t,ref,created,deferred}=state;
  const {action,old,kind,text,claim}=op;
  if(action==='noop')return;
  if(action==='conflict'||claim?.certainty==='uncertain')state.conflict=true;
  if(action==='conflict'&&old){
    stmts.link.run(owner,'semantic-conflict-'+digest([source.id,old.id]),'semantic-conflict',source.id,old.id,t);
    state.changed=true;
  }
  if(action==='cancel'||action==='retire'){
    deferred.push({action,old,ordinal});
    return;
  }
  if(!claim)return;
  const inactive=claim.certainty==='uncertain'||action==='conflict'||claim.persistence==='uncertain';
  // Persistence is a semantic decision by the model, not a keyword
  // guess here. A lasting trait recorded under the old state kind is
  // normalized to a long-term preference. A temporary exception stays
  // a short state and never displaces an established preference.
  const lastingState=kind==='state'&&claim.persistence==='lasting'&&claim.world==='real';
  const temporaryPreference=kind==='preference'&&claim.persistence==='temporary';
  const storedKind=lastingState?'preference':temporaryPreference?'state':kind;
  const temporary=!inactive&&(storedKind==='state'||claim.persistence==='temporary');
  const expiresAt=temporary?source.at+7*DAY:undefined;
  // 临时状态对长期偏好发起 revise 时降级为独立 create，避免短期例外顶掉稳定偏好。
  const separate=action==='revise'&&old&&isDurable(old)&&temporary;
  const revision=action==='revise'&&!separate?old:null;
  const sameKind=revision?.kind===storedKind;
  const externalId=ordinal||separate?source.id+':'+ordinal:source.id;
  const item=normalize({id:externalId,text,kind:storedKind,source:source.channel==='world'?'千星生活原始凭据':'主人私人聊天',
    observedAt:source.at,expiresAt,status:inactive?'candidate':'current',
    evidence:source.channel==='world'?'verified-life-event':'owner-grounded-model',
    ...(sameKind&&{supersedes:[revision.id]})},
    {scopeId:owner,file:'本机生活',line:1,automatic:true}).item;
  if(item.status!==(inactive?'candidate':'current'))bad('语义结果不是可采用的记忆');
  function closeRevision(next,alreadyLinked=false){
    // Same-kind writes already link this predecessor. A semantic promotion links only the explicit target.
    if(!alreadyLinked)replace(revision.id,next,t);
    stmts.annotate.run(stmts.last.get(owner,revision.id).version,'semantic','新的原话修订了这一项',ref);
  }
  const existing=!inactive?matchingFacts(storedKind,text,claim,item.expiresAt,revision?source.lineId:null):null;
  if(existing){
    if(existing.status==='current'){
      const before=existing.claim.evidenceIds;
      if(!before.includes(source.lineId)){
        const primary=before.map(id=>stmts.evidenceSource.get(owner,id)).find(row=>row&&!row.state.startsWith('evicted'));
        stmts.advanceClaim.run(primary?.id??source.id,JSON.stringify({...existing.claim,evidenceIds:[...before,source.lineId]}),owner,existing.id);
        touchTime(existing.id,source.at,claim.persistence!=='uncertain');
        state.changed=true;
      }
      if(revision&&revision.id!==existing.id){
        closeRevision(existing.id);
        state.changed=true;
      }
      return;
    }
    if(!old&&(existing.observedAt??existing.createdAt)>=source.at)return;
  }
  const result=api.write({...item,id:externalId});
  if(result.status!==item.status)bad('记忆状态已变化');
  stmts.annotateClaim.run(owner,result.id,source.id,JSON.stringify(claim));
  if(result.inserted){
    stmts.annotate.run(stmts.last.get(owner,result.id).version,'semantic',separate?'稳定偏好旁记录的临时状态':
      lastingState?'长期有效的个人属性，按偏好保存':temporaryPreference?'临时体验，不改变长期偏好':
      '从已核对的原始经历理解',ref);
    if(revision&&result.status==='current')closeRevision(result.id,sameKind);
    const stored=find(result.id);
    putTime(stored,source.at,claim,temporary,inactive);
    created.push({id:result.id,kind:storedKind,subject:claim.subject,world:claim.world,
      status:stored?.status??item.status,temporary});
    state.changed=true;
  }
}

function createSemanticRetraction(ctx,views,ops){
  const {owner,now,tx,sql,api,stmts}=ctx;
  const {find}=views;

  function retractSource(source){
    if(!source||source.state==='withdrawn')return false;
    const linkedClaims=sql("SELECT c.id,c.body FROM qx_semantic_claims c, json_each(c.body,'$.evidenceIds') "+
      "WHERE c.owner=? AND value=?");
    for(const {id,body} of linkedClaims.all(owner,source.lineId)){
      const row=find(id);
      if(!row)continue;
      const claim=JSON.parse(body);
      const other=claim.evidenceIds.filter(line=>line!==source.lineId&&stmts.evidenceSource.get(owner,line));
      if(other.length){
        const remaining=other.map(line=>stmts.evidenceSource.get(owner,line));
        const primary=remaining.find(r=>!r.state.startsWith('evicted'))??remaining[0];
        stmts.advanceClaim.run(primary.id,JSON.stringify({...claim,evidenceIds:other}),owner,id);
        continue;
      }
      if(row?.status==='current')ops.supersede(row,null,now(),'原始消息已撤回',editRef(owner,source.id),'source');
      else if(row?.status==='candidate')api.review(id,false);
    }
    const dependents=sql("SELECT c.id,c.seq FROM qx_memory_changes c JOIN qx_rulings a ON a.seq=c.seq "+
      "WHERE c.owner=? AND c.action='superseded' AND a.actor='semantic' AND a.ref=?");
    for(const {id,seq} of dependents.all(owner,editRef(owner,source.id))){
      const row=find(id);
      if(row?.status!=='superseded'||stmts.last.get(owner,id).version!==seq)continue;
      const entry=sql("INSERT INTO qx_memory_changes(owner,id,action,at) VALUES(?,?,'superseded',?)").run(owner,id,now());
      stmts.annotate.run(entry.lastInsertRowid,'source','产生失效判断的原话已撤回，先保留历史待核',null);
    }
    stmts.sourceStatus.run('withdrawn',owner,source.id);
    return true;
  }
  const retract=(channel,scope,id)=>tx(()=>retractSource(stmts.sourceFor.get(owner,channel,scope,id)));
  function evictQQ(scope,ids){
    return tx(()=>{
      let changed=false;
      for(const id of new Set(ids)){
        const source=stmts.sourceFor.get(owner,'qq',scope,id);
        if(!source||source.state==='withdrawn'||source.state.startsWith('evicted'))continue;
        stmts.sourceStatus.run(source.state==='pending'?'evicted':'evicted-'+source.state,owner,source.id);
        const claims=sql('SELECT id,body FROM qx_semantic_claims WHERE owner=? AND source=?').all(owner,source.id);
        for(const row of claims){
          const original=JSON.parse(row.body).evidenceIds.map(line=>stmts.evidenceSource.get(owner,line))
            .find(proof=>proof&&!proof.state.startsWith('evicted'));
          if(original)stmts.advanceClaim.run(original.id,row.body,owner,row.id);
        }
        changed=true;
      }
      return changed;
    });
  }
  function clearSemanticQQ(){
    return tx(()=>{
      const sources=sql("SELECT * FROM qx_semantic_receipts WHERE owner=? AND channel='qq' AND state<>'withdrawn'").all(owner);
      for(const source of sources)retractSource(source);
      return sources.length;
    });
  }
  function retractWebSources(rows){
    return tx(()=>{
      let changed=false;
      for(const row of rows)if(row.role==='user'&&retractSource(stmts.sourceFor.get(owner,'web',row.session,row.id)))changed=true;
      return changed;
    });
  }
  return {retract,evictQQ,clearSemanticQQ,retractWebSources};
}

export function createSemanticController(ctx,views,ops){
  const {owner,now,tx,read,sql,hasSemantics,stmts}=ctx;
  const {find,typed,disputeMap,doubtful,clearLegacy,projectRows}=views;

  function stage(source){
    if(!source?.lineId||!source.nativeId||!textOK(source.text?.replace?.(/[\r\n\t]/gu,' '),4096))return null;
    return tx(()=>{
      const inserted=stmts.stageSource.run(owner,source.id,source.channel,source.scope,source.nativeId,source.signature,source.lineId,source.at);
      if(inserted.changes&&source.text&&source.actor==='owner'){
        // A unique topical match gives an as-of hint only. It never proposes a change.
        const t=now(),possible=projectRows(stmts.currentRows.all(owner,t,t,80,0));
        const matches=choose(possible.filter(row=>!stable(row.kind)&&source.at>(row.observedAt??row.createdAt)),source.text,{
          limit:2,now:source.at,ageWeightFor:(_,{lexical})=>lexical>=4?1:0,
        });
        if(matches.length===1)stmts.link.run(owner,'semantic-topic-'+digest([source.id,matches[0].id]),
          'semantic-topic',source.id,matches[0].id,now());
      }
      const pending=stmts.sourceAt.get(owner,source.id);
      return sameSource(pending,source)?pending.state:null;
    });
  }
  function openSource(channel,scope,nativeId,text){
    const saved=stmts.sourceFor.get(owner,channel,scope,nativeId);
    if(saved?.state!=='pending'||typeof text!=='string'||digest(text.trim())!==saved.signature)return null;
    return {...saved,actor:channel==='world'?'persona':'owner',at:saved.observedAt,text:text.trim()};
  }
  function semanticQueue(channel='web',limit=8,excluded=[]){
    const channels = Array.isArray(channel) ? channel : [channel];
    return read(()=>sql("SELECT r.id,r.channel,r.scope,r.nativeId,r.lineId,r.observedAt FROM qx_semantic_receipts r "+
      "WHERE r.owner=? AND r.state='pending' AND r.channel IN (SELECT value FROM json_each(?)) "+
      "AND r.id NOT IN (SELECT value FROM json_each(?)) "+
      "ORDER BY EXISTS(SELECT 1 FROM qx_source_links l WHERE l.owner=r.owner AND l.producer='semantic-topic' AND l.signature=r.id) DESC,"+
      "r.observedAt,r.rowid LIMIT ?").all(owner,JSON.stringify(channels),JSON.stringify(excluded),limit));
  }
  function semanticStatus(){
    if(!hasSemantics)return {};
    return read(()=>Object.fromEntries(sql('SELECT state,count(*) n FROM qx_semantic_receipts WHERE owner=? GROUP BY state')
      .all(owner).map(({state,n})=>[state,n])));
  }
  function semanticTargets(query,recent=[],sharing=false){
    return read(()=>{
      const t=now(),manual=new Set(stmts.explicit.all(owner).map(r=>r.id)),disputes=disputeMap(),options=[];
      for(const row of stmts.semanticCandidates?.all(owner,t,t)??[]){
        if(row.claimState==='withdrawn')continue;
        const {claimBody,claimState,...fixed}=row,claim=claimBody?JSON.parse(claimBody):null;
        if(clearLegacy(row,manual)||unlocated(row)||doubtful(row,disputes.get(row.id),claim))continue;
        options.push({...fixed,...(claim&&{claim})});
      }
      const map=new Map();
      // Distinctive topic words outrank transition wording ("later", "now
      // mainly") and general preferences, which otherwise fill the window
      // with newly written facts while their older versions are omitted.
      const ranked=rankTargets(options,query,recent,{limit:sharing?4:10});
      if (sharing) return ranked;
      for(const row of [...ranked,...options]){
        if(!map.has(row.id))map.set(row.id,row);
        if(map.size===10)break;
      }
      return [...map.values()];
    });
  }
  function matchingFacts(kind,text,proposal,expiresAt,revisionLine){
    const key=folded(text),t=now();
    let manualIds=null;
    for(const row of stmts.duplicateRows?.all(owner,kind)??[]){
      if(row.claimState==='withdrawn'||!row.text||folded(row.text)!==key)continue;
      const state=stateOf(row,t);
      if(!['current','expired','superseded'].includes(state))continue;
      const {claimBody,claimState,...fixed}=row,claim=claimBody?JSON.parse(claimBody):null;
      if(!claim||claim.subject!==proposal.subject||claim.world!==proposal.world||row.expiresAt!==expiresAt||
         claim.eventAt!==proposal.eventAt||claim.persistence!==proposal.persistence)continue;
      // Explicit revisions only converge on another assertion from this same source, not a similar past record.
      if(revisionLine&&!claim.evidenceIds.includes(revisionLine))continue;
      manualIds??=new Set(stmts.explicit.all(owner).map(r=>r.id));
      if(unlocated(row)||clearLegacy(row,manualIds)||doubtful(row,stmts.contestedOne?.get(owner,row.id)?.at,claim))continue;
      return {...fixed,status:state,claim};
    }
    return null;
  }
  function applySemantics(source,targets,args){
    const {operations:planned,rejection,reason}=meaningOperations(args,source,targets);
    const reply=(status,changed=false,extra)=>({status,changed,...extra});
    if(rejection)return reply('rejected',false,{rejection,reason:'本次操作未执行，之前的保存结果不变。'+reason});
    return tx(()=>{
      const saved=stmts.sourceAt.get(owner,source.id);
      if(!sameSource(saved,source)||saved.state==='withdrawn')return reply('withdrawn');
      if(saved.state!=='pending')return reply('duplicate');
      const t=now();
      if(!checkSemanticFreshness(ctx,views,planned,source,t))return reply('stale');
      const state={source,t,ref:editRef(owner,source.id),changed:false,conflict:false,created:[],deferred:[]};
      for(let ordinal=0;ordinal<planned.length;ordinal++)
        applySemanticOperation(ctx,views,matchingFacts,state,planned[ordinal],ordinal);
      for(const {action,old} of state.deferred){
        const row=find(old.id);
        if(!row||stateOf(row,t)!=='current')continue;
        const proof=typed(row.id),oldClaim=proof?JSON.parse(proof.body):null;
        const pool=state.created.filter(x=>x.status==='current'&&x.id!==row.id&&x.kind===row.kind&&
          x.subject===oldClaim?.subject&&x.world===oldClaim?.world);
        const successor=pool.length===1?pool[0].id:null;
        // A brief state or explicit temporary exception is not a replacement
        // for a durable trait, even if the model bundled retire with create.
        if(isDurable(row)&&state.created.some(x=>x.temporary))continue;
        ops.supersede(row,successor,t,action==='cancel'?'对话中取消':successor?'新版取代':'对话中不再有效',state.ref,'semantic');
        state.changed=true;
      }
      stmts.sourceStatus.run(state.conflict?'conflict':planned[0].action==='noop'?'noop':'applied',owner,source.id);
      return reply(state.conflict?'conflict':'applied',state.changed);
    });
  }
  const latestPendingAt=()=>hasSemantics?
    sql("SELECT max(observedAt) AS at FROM qx_semantic_receipts WHERE owner=? AND state='pending'").get(owner).at:null;
  const pendingTargets=({channel=null,scope=null,nativeId=null}={})=>new Map(hasSemantics?sql("SELECT l.memoryId,max(r.observedAt) AS at "+
    "FROM qx_source_links l JOIN qx_semantic_receipts r ON l.owner=r.owner AND l.signature=r.id "+
    "WHERE l.owner=? AND l.producer='semantic-topic' AND r.state='pending' "+
    "AND NOT (r.channel IS ? AND r.scope IS ? AND r.nativeId IS ?) GROUP BY l.memoryId").all(owner,channel,scope,nativeId)
    .map(x=>[x.memoryId,x.at]):[]);
  const isLegacySource=id=>!!stmts.linked.get(owner,'receipt-'+digest([owner,'owner-chat',id]))||
    !!stmts.linked.get(owner,'edit-'+digest([owner,id]));
  const retraction=createSemanticRetraction(ctx,views,ops);
  return {
    retractWebSources:retraction.retractWebSources,
    ledgerBindings:{
      stage,openSource,semanticQueue,semanticStatus,semanticTargets,applySemantics,
      retract:retraction.retract,evictQQ:retraction.evictQQ,clearSemanticQQ:retraction.clearSemanticQQ,
      isLegacySource,latestPendingAt,pendingTargets,
    },
  };
}
