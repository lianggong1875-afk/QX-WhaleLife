/** Pure helpers and provenance / follow-up-topic inspection for QX native-bridge. */
import {admitOwnerTurn} from './arbiter.mjs';
import {evaluateAutoRecall} from '../memory-v08/auto-recall.mjs';
import {inventoryIntent,letterRequest,workspacePermission} from '../migration/workspace-notes.mjs';

export const crossCue=/上(?:次|回).{0,10}(?:聊|说|谈)|接着(?:聊|说)|继续刚才的话题/u;
export const statusFollowUp=text=>/^(?:那[, ]*)?(?:现在|目前)(?:(?:情况)?(?:怎么样|如何)(?:了|呢|吗)?|呢)[?。!]*$/u.test(text.normalize('NFKC').trim());
export const continuingLetter=text=>{
  const request=letterRequest(workspacePermission(text).text,true);
  return request?.mode==='resume'||request?.mode==='read'&&!request.direct;
};
export const eventMs=ts=>typeof ts==='number'?ts:typeof ts==='string'?Date.parse(ts):NaN;
export const signalFor=turn=>turn.signal??AbortSignal.timeout(400);
export const refTitle='【本轮插件参考资料】';
export const sourceLabel='千星交流衔接';
const noteClip=(text,n)=>[...text].slice(0,n).join('');

// Only the host's admitted plugin frame and actual in-turn tool messages are read.
export function noteSources(notes,reference,messages){
  const sources=new Set();
  if(!notes.length)return [];
  if(reference?.content?.startsWith(refTitle)){
    const newline=reference.content.indexOf('\n');
    const parts=JSON.parse(reference.content.slice(newline+1));
    const data=parts.find(row=>row.plugin==='qx-life')?.text;
    if(typeof data==='string'&&data.startsWith('[')){
      for(const row of JSON.parse(data)){
        if(!['history','已生效的历史记忆选摘'].includes(row.类别))continue;
        for(const note of notes)if(row.记忆===noteClip(note.text,230))sources.add(note.id);
      }
    }
  }
  const calls=new Set();
  for(const message of messages){
    if(message.role==='assistant'){
      for(const call of message.tool_calls??[])if(call.function?.name==='qx_read_local_memory')calls.add(call.id);
    }else if(message.role==='tool'&&calls.has(message.tool_call_id)){
      const response=JSON.parse(message.content);
      if(response.ok!==true||!Array.isArray(response.result?.记忆条目))continue;
      for(const hit of response.result.记忆条目){
        const note=notes.find(note=>note.id===hit.id&&hit.记忆===noteClip(note.text,240));
        if(note)sources.add(note.id);
      }
    }
  }
  return [...sources];
}

export function recentMemoryTopic(rows,turn,hidden,revision,owner){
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
    const previous=admitOwnerTurn(row,owner,row.ts==null?now:now+5_000);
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

export function createSessionDecorator({owner,settings,memory,decorateHandoff,editRef,ownerTurnId,isPrivateWebId,sessionPartition}){
  const revoked=settings.db.prepare(`SELECT rowId FROM qx_dialogue_hidden
    WHERE owner=? AND source='whalelife' AND session=? ORDER BY rowId`);
  // The plugin can persist this turn's correction asynchronously. Only an
  // edit from another turn/window invalidates the admitted request.
  const lastEdit=settings.db.prepare(`SELECT max(c.seq) AS revision FROM qx_memory_changes c
    LEFT JOIN qx_rulings a ON a.seq=c.seq WHERE c.owner IN (?,?) AND c.action<>'created' AND coalesce(a.ref,'')<>?`);
  const expiredDuring=settings.db.prepare(`SELECT 1 FROM qx_memories m JOIN qx_batches b USING(owner,batchId)
    WHERE m.owner IN (?,?) AND m.status='current' AND b.withdrawnAt IS NULL AND m.expiresAt>? AND m.expiresAt<=? LIMIT 1`);

  return function decorateSession(sessions,turn){
    const ids=()=>revoked.all(owner,turn.sessionId).map(row=>row.rowId);
    const marker=JSON.stringify(ids());
    const own=turn.messageId?editRef(owner,ownerTurnId(turn.sessionId,turn.messageId)):'-';
    const room=isPrivateWebId(turn.sessionId)?sessionPartition(owner,turn.sessionId):owner;
    const edit=()=>lastEdit.get(owner,room,own).revision;
    const checked=edit(), admittedAt=Date.now();
    // Clock expiry does not write a ledger revision. Treat a TTL crossed
    // during composition like an edit; a new turn will rebuild its history.
    turn.quoteValidity=()=>JSON.stringify(ids())===marker&&edit()===checked&&
      !expiredDuring.get(owner,room,admittedAt,Date.now());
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
          const candidate=recentMemoryTopic(rows,turn,hidden,sessions.identities?.get(id)?.persona_revision,owner);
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
  };
}
