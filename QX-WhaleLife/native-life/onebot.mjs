import {DatabaseSync} from "node:sqlite";
import {randomUUID} from "node:crypto";
import {
  numeric, actionId, parseQQConfig, messageEvent, QQ_HISTORY_LIMIT,
  qqSavedRoomKey, readQQPictures, writeQQPicture, readSavedQQ, openBodyLedger, clearQQHistory,
} from "./onebot-store.mjs";
export {
  parseQQConfig, messageEvent, QQ_HISTORY_LIMIT,
  qqSavedRoomKey, readQQPictures, writeQQPicture, readSavedQQ, clearQQHistory,
};

const BYTES = 256 * 1024;
const MAX_JOBS = 32;
const MAX_RECEIPTS = 100_000;

export function mountQQ({WebSocket,config,database,runTurn,roomEvent,onReady,onRevoked,onRecall,onEvict,beforeDeliver,beforeReconnect,keepHistory=false,groupDrafts=false,retryOffline=false,timeout=2500,reconnectDelay=1000}){
  const db=new DatabaseSync(database);
  try{db.exec(`CREATE TABLE IF NOT EXISTS qq_receipts (
    account TEXT NOT NULL, kind TEXT NOT NULL, peer TEXT NOT NULL, id TEXT NOT NULL,
    status TEXT NOT NULL, receipt TEXT, updated INTEGER NOT NULL,
    PRIMARY KEY(account,kind,peer,id)
  );
  UPDATE qq_receipts SET status='uncertain' WHERE status='submitting';
  UPDATE qq_receipts SET status='interrupted' WHERE status='accepted';`);}catch(e){db.close();throw e;}
  let history;
  try{if(keepHistory)history=openBodyLedger(db,config);}catch(e){db.close();throw e;}
  function atomic(fn){
    db.exec("BEGIN");
    try{const value=fn();db.exec("COMMIT");return value;}
    catch(e){db.exec("ROLLBACK");throw e;}
  }
  const claim=db.prepare("INSERT OR IGNORE INTO qq_receipts VALUES (?,?,?,?,'accepted',NULL,?)");
  const update=db.prepare("UPDATE qq_receipts SET status=?, receipt=?, updated=? WHERE account=? AND kind=? AND peer=? AND id=?");
  let receiptCount=db.prepare("SELECT COUNT(*) AS n FROM qq_receipts").get().n;
  const tally=db.prepare("SELECT status,COUNT(*) AS count FROM qq_receipts GROUP BY status");
  let socket, reconnectTimer, closing=false, paused=false, state="connecting", reconnectAttempts=0;
  const busy=new Set(), pending=new Map(), turns=new Map();
  const actions=()=>Object.fromEntries(tally.all().map(({status,count})=>[status,count]));
  const stat=(msg,status,receipt=null,result=null)=>{
    if(closing)return;
    function save(){
      update.run(status,receipt,Date.now(),config.account,msg.kind,msg.peer,msg.message);
      if(history&&result)history.answer(msg,result);
    }
    try{if(history&&result)atomic(save);else save();}
    catch{rejectBinding(socket,"storage-error");return;}
    roomEvent?.(msg,status);
  };
  function rpc(ws,action,params={}){
    if(closing||ws!==socket||ws.readyState!==WebSocket.OPEN)return Promise.reject(Error("transport unavailable"));
    const echo=randomUUID();
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>finish(null),timeout);
      function finish(result){
        clearTimeout(timer);pending.delete(echo);
        if(result===null)reject(Error("no transport confirmation"));else resolve(result);
      }
      pending.set(echo,{ws,finish});
      try {ws.send(JSON.stringify({action,params,echo}),e=>{if(e)finish(null);});}catch{finish(null);}
    });
  }
  function scheduleReconnect(ws){
    clearTimeout(reconnectTimer);
    state="disconnected";
    const wait=Math.min(reconnectDelay*2**Math.min(reconnectAttempts++,5),30000);
    reconnectTimer=setTimeout(async()=>{
      if(beforeReconnect){
        let allowed=false;
        try{allowed=await beforeReconnect();}catch{}
        if(ws!==socket||closing)return;
        if(!allowed){rejectBinding(ws,"local-config-changed");return;}
      }
      if(ws!==socket||closing)return;
      connect();
    },wait);
    reconnectTimer.unref();
  }
  function markDisconnected(ws){
    for(const p of [...pending.values()])if(p.ws===ws)p.finish(null);
    if(ws!==socket||closing)return;
    scheduleReconnect(ws);
  }
  function rejectBinding(ws,reason) {
    if(ws!==socket||closing)return;
    state=reason;
    clearTimeout(reconnectTimer);
    ws.removeAllListeners("close");
    for(const p of [...pending.values()])if(p.ws===ws)p.finish(null);
    ws.terminate();
    onRevoked?.(reason);
  }
  function exactAccount(x) {
    return x?.status==="ok"&&x.retcode===0&&numeric(x.data?.user_id)===config.account;
  }
  async function bindingFault(ws) {
    const statusCheck=config.ownerOnly?rpc(ws,"get_status").catch(error=>{
      if(ws.readyState!==WebSocket.OPEN)throw error;
      return null;
    }):null;
    const [identity,status]=await Promise.all([rpc(ws,"get_login_info"),statusCheck]);
    if(!exactAccount(identity))return "account-mismatch";
    if(config.ownerOnly){
      if(status?.status!=="ok"||status.retcode!==0||status.data?.online!==true||status.data.good!==true)
        return status?.data?.online===false?"offline":"status-unverified";
    }
    return null;
  }
  function connect(){
    if(closing)return;
    state="connecting";
    const ws=new WebSocket(config.url,{headers:{Authorization:"Bearer "+config.accessToken},maxPayload:BYTES,handshakeTimeout:timeout,followRedirects:false,perMessageDeflate:false});
    socket=ws;
    ws.on("error",()=>{}); // close owns settlement/reconnect
    ws.once("close",()=>markDisconnected(ws));
    ws.once("open",async ()=>{
      try{
        const fault=await bindingFault(ws);
        if(ws!==socket||closing)return;
        if(fault){
          // Offline/status-unverified can be a temporary network loss. In
          // production it enters the same reconnect loop as a closed socket;
          // an account mismatch remains terminal and is never retried.
          if(retryOffline&&(fault==='offline'||fault==='status-unverified')){state='disconnected';ws.terminate();return;}
          rejectBinding(ws,fault);return;
        }
        state="ready";
        reconnectAttempts=0;
        try{onReady?.();}catch{rejectBinding(ws,"storage-error");}
      }catch{if(ws===socket&&!closing)ws.terminate();}
    });
    ws.on("message",(raw,isBinary)=>{
      if(closing||ws!==socket||isBinary||raw.length>BYTES)return;
      let m;try{m=JSON.parse(raw.toString("utf8"));}catch{return;}
      if(typeof m?.echo==="string"){
        const p=pending.get(m.echo);
        if(p?.ws===ws)p.finish(m);
        return;
      }
      const observedAccount=numeric(m?.self_id);
      if(observedAccount&&observedAccount!==config.account){
        rejectBinding(ws,"account-mismatch");return;
      }
      if(config.ownerOnly&&observedAccount===config.account&&m.post_type==="meta_event"&&
         (m.meta_event_type==="heartbeat"&&m.status?.online===false||
          m.meta_event_type==="lifecycle"&&m.sub_type==="disable")){
        if(retryOffline){state='disconnected';ws.terminate();return;}
        rejectBinding(ws,"offline");return;
      }
      if(state!=="ready")return;
      if(onRecall&&m.post_type==='notice'&&m.notice_type==='friend_recall'&&observedAccount===config.account&&
         config.allowPrivate.has(numeric(m.user_id))&&actionId(m.message_id)){
        try{
          const id=actionId(m.message_id);
          onRecall(id);
          update.run('recalled',null,Date.now(),config.account,'private',numeric(m.user_id),id);
        }catch{rejectBinding(ws,'storage-error');}
        return;
      }
      if(paused)return;
      const msg=messageEvent(m,config);
      if(!msg||busy.size>=MAX_JOBS||receiptCount>=MAX_RECEIPTS)return;
      const at=Date.now();
      const admit=()=>{
        if(!claim.run(config.account,msg.kind,msg.peer,msg.message,at).changes)return false;
        return history?history.add(msg,at):[];
      };
      let evicted;
      try{evicted=history?atomic(admit):admit();if(!evicted)return;}
      catch{rejectBinding(ws,"storage-error");return;}
      receiptCount++;
      try{
        if(evicted.length)onEvict?.(msg,evicted);
        roomEvent?.(msg,"accepted",at);
      }
      catch{rejectBinding(ws,"storage-error");return;}
      if(!msg.shouldReply){stat(msg,"observed");return;}
      const room=msg.kind+":"+msg.peer;
      const task=(turns.get(room)??Promise.resolve()).then(()=>{
        if(closing||ws!==socket||state!=="ready"){stat(msg,"not_sent");return;}
        return turn(ws,msg);
      });
      turns.set(room,task);busy.add(task);
      const finish=()=>{busy.delete(task);if(turns.get(room)===task)turns.delete(room);};
      void task.then(finish,finish);
    });
  }
  async function turn(ws,msg){
    let v;
    try{v=await runTurn(msg,config.account);}
    catch{stat(msg,"generation_failed");return;}
    if(closing)return;
    if(typeof v?.text!=="string"||(!v.text.trim()&&!(msg.kind==="private"&&v.note))||v.status!=="generated"||v.duplicate||v.text.length>1800){
      stat(msg,v?.status==="actions_only"?"actions_only":"not_sent");return;
    }
    if(ws!==socket||state!=="ready"||ws.readyState!==WebSocket.OPEN){stat(msg,"not_sent");return;}
    if(groupDrafts&&msg.kind==="group"){
      if(beforeDeliver&&!beforeDeliver(msg,v)){stat(msg,"not_sent");return;}
      stat(msg,"draft",null,v);return;
    }
    try {
      const fault=await bindingFault(ws);
      if(fault){stat(msg,"not_sent");rejectBinding(ws,fault);return;}
    } catch {stat(msg,"not_sent");return;}
    if(closing||ws!==socket||state!=="ready"||ws.readyState!==WebSocket.OPEN){stat(msg,"not_sent");return;}
    if(beforeDeliver&&!beforeDeliver(msg,v)){stat(msg,"not_sent");return;}
    if(!v.text.trim()){stat(msg,"noted");return;}
    // The reply segment uses only the ID of the trusted incoming message in this peer.
    const idField=msg.kind==="group"?"group_id":"user_id";
    const asSafeNumber=Number(msg.peer);
    const peer=Number.isSafeInteger(asSafeNumber)?asSafeNumber:msg.peer;
    stat(msg,"submitting");
    if(closing||state!=="ready")return;
    try{
      const reply=await rpc(ws,msg.kind==="group"?"send_group_msg":"send_private_msg",{[idField]:peer,message:[
        {type:"reply",data:{id:msg.message}},{type:"text",data:{text:v.text}},
      ]});
      const receipt=reply.status==="ok"&&reply.retcode===0?actionId(reply.data?.message_id):null;
      // Provider error after submission does not prove no delivery; there is no replay.
      stat(msg,receipt?"sent":"uncertain",receipt,receipt?v:null);
    }catch{stat(msg,"uncertain");}
  }
  // Use the already authenticated friend connection. A proactive turn has no inbound/reply segment.
  function ownerTarget(){
    if(!config.ownerOnly||config.allowPrivate.size!==1||!config.reply||paused||closing||state!=='ready')return null;
    const [peer]=config.allowPrivate,ws=socket;
    const available=()=>!closing&&!paused&&state==='ready'&&config.reply&&ws===socket&&
      ws.readyState===WebSocket.OPEN&&!busy.size&&receiptCount<MAX_RECEIPTS;
    async function verify(){
      if(!available())return false;
      const fault=await bindingFault(ws);
      if(fault){rejectBinding(ws,fault);return false;}
      return available();
    }
    async function send(turn,text,context,submit){
      if(!text||text.length>1800||!await verify()||!available())return 'changed';
      const id='life:'+turn,at=Date.now();
      const msg={kind:'private',peer,message:id,text:'',sender:config.account,outbound:true};
      if(!submit())return 'changed';
      try{
        if(!claim.run(config.account,'private',peer,id,at).changes)return 'unknown';
        receiptCount++;
        update.run('submitting',null,at,config.account,'private',peer,id);
        const reply=await rpc(ws,'send_private_msg',{user_id:Number.isSafeInteger(Number(peer))?Number(peer):peer,
          message:[{type:'text',data:{text}}]});
        if(closing)return 'unknown';
        const receipt=reply.status==='ok'&&reply.retcode===0?actionId(reply.data?.message_id):null;
        const result={text,context};
        const evicted=atomic(()=>{
          update.run(receipt?'sent':'uncertain',receipt,Date.now(),config.account,'private',peer,id);
          if(!receipt||!history)return [];
          const removed=history.add(msg,at);
          history.answer(msg,result);
          return removed;
        });
        if(!receipt)return 'unknown';
        try{
          if(evicted.length)onEvict?.(msg,evicted);
          roomEvent?.({...msg,...result},'sent',at);
        }catch{rejectBinding(ws,'storage-error');}
        return 'sent';
      }catch{
        if(!closing)stat(msg,'uncertain');
        return 'unknown';
      }
    }
    return {verify,available,send};
  }
  try{connect();}catch(e){db.close();throw e;}
  return {
    ownerTarget,
    freeze(){paused=true;},
    resume(){paused=false;},
    isPaused(){return paused;},
    reconnectNow(){
      if(closing||!['disconnected','offline','status-unverified'].includes(state))return false;
      clearTimeout(reconnectTimer);
      connect();
      return true;
    },
    listen(){config.reply=false;},
    history(kind,peer){
      return state==="ready"&&history&&(kind==="private"?config.allowPrivate.has(peer):kind==="group"&&config.groups.has(peer))?history.read(kind,peer):[];
    },
    status:({counts=true}={})=>({state,activeTurns:busy.size,mode:config.reply?"reply":"observe",ledgerFull:receiptCount>=MAX_RECEIPTS,counts:closing||!counts?{}:actions()}),
    close(){
      if(closing)return;
      // Closing while sending leaves a persisted unknown outcome. Never retry it on startup.
      closing=true;state="stopped";clearTimeout(reconnectTimer);
      for(const p of [...pending.values()])p.finish(null);
      socket?.terminate();
      try{db.exec("UPDATE qq_receipts SET status='uncertain' WHERE status='submitting'; UPDATE qq_receipts SET status='interrupted' WHERE status='accepted';");}
      finally{db.close();}
    },
  };
}
