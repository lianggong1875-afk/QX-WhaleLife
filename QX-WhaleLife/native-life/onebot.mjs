import {DatabaseSync} from "node:sqlite";
import {createHash,randomUUID} from "node:crypto";
import {existsSync} from "node:fs";

const BYTES = 256 * 1024;
const MODES = new Set(["mention","listen"]);
const MAX_JOBS = 32;
const MAX_RECEIPTS = 100_000;
const numeric = value => {
  // Reject imprecise JSON numbers. A gateway may encode larger identifiers as strings.
  if (typeof value === "number" && !Number.isSafeInteger(value)) return null;
  if (typeof value !== "number" && typeof value !== "string") return null;
  const s = String(value);
  return /^[1-9][0-9]{0,19}$/.test(s) ? s : null;
};
const actionId = value => {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return null;
  if (typeof value !== "number" && typeof value !== "string") return null;
  const s=String(value);
  return /^-?[1-9][0-9]{0,19}$/.test(s) ? s : null;
};
function partText(segments){return segments.filter(s=>s?.type==="text"&&typeof s.data?.text==="string").map(s=>s.data.text).join("").trim();}
function checkedIDs(list, label){
  if(!Array.isArray(list)||list.length>128||list.some(id=>numeric(id)===null))throw Error("Invalid QQ "+label);
  return new Set(list.map(numeric));
}
export function parseQQConfig(config){
  if(config==null||config.enabled===false)return null;
  if(config.enabled!==true||!["observe","reply"].includes(config.mode))throw Error("QQ access requires an explicit observe or reply mode");
  const endpoint=new URL(config.url);
  if(endpoint.protocol!=="ws:"||!["127.0.0.1","[::1]"].includes(endpoint.hostname)||
     !endpoint.port||endpoint.username||endpoint.password||endpoint.search||endpoint.hash)throw Error("QQ trial requires an explicit loopback WebSocket endpoint");
  const account=numeric(config.account);
  if(!account)throw Error("QQ requires a fixed account ID");
  if(typeof config.accessToken!=="string"||!/^[!-~]{12,256}$/.test(config.accessToken))throw Error("QQ requires a separate test endpoint token");
  const allowPrivate=checkedIDs(config.allowPrivate??[],"private allowlist");
  const groupList=config.groups??[];
  if(!Array.isArray(groupList)||groupList.length>128)throw Error("Invalid QQ group allowlist");
  const groups=new Map();
  for(const scope of groupList){
    const group=numeric(scope?.id);
    if(!group||groups.has(group)||!MODES.has(scope.mode))throw Error("Invalid or duplicate QQ group scope");
    groups.set(group,scope.mode);
  }
  if(!allowPrivate.size&&!groups.size)throw Error("QQ requires at least one allowlisted private chat or group");
  const reply=config.mode==="reply";
  if(reply&&(config.confirmIsolatedTestAccount!==true||config.confirmFixedAccountEndpoint!==true))
    throw Error("QQ reply mode requires isolated test account and fixed-account endpoint acknowledgement");
  const modelMode=config.modelMode??"offline";
  if(!["offline","configured"].includes(modelMode)||
     (modelMode==="configured"&&config.confirmModelDataTransfer!==true))
    throw Error("QQ model data transfer requires separate explicit acknowledgement");
  return {url:endpoint.href,account,accessToken:config.accessToken,allowPrivate,groups,reply,modelMode};
}

export function messageEvent(m, config){
  if(m?.post_type!=="message"||numeric(m.self_id)!==config.account)return null;
  const sender=numeric(m.user_id), message=actionId(m.message_id);
  if(!sender||!message||sender===config.account)return null;
  const group=m.message_type==="group";
  if(!group&&m.message_type!=="private")return null;
  if(!group&&config.ownerOnly&&(m.group_id!=null||m.sub_type!=="friend"))return null;
  if(m.sender?.user_id!=null&&numeric(m.sender.user_id)!==sender)return null;
  const peer=group?numeric(m.group_id):sender;
  if(!peer||(group?!config.groups.has(peer):!config.allowPrivate.has(peer)))return null;
  // Never parse mention or reply metadata from someone’s visible text.
  if(!Array.isArray(m.message)||m.message.length>96)return null;
  const addressed=!group||m.message.some(s=>s?.type==="at"&&numeric(s.data?.qq)===config.account);
  const text=partText(m.message);
  if(!text||text.length>4000)return null;
  const kind=group?"group":"private";
  return {kind,sender,message,peer,text,
    shouldReply:config.reply&&(!group||(config.groups.get(peer)==="mention"&&addressed))};
}

export const QQ_HISTORY_LIMIT=100;

const archiveKey=/^([0-9a-f]{64}):([1-9]\d{0,19}):(private|group):([1-9]\d{0,19})$/u;
const hasTable=(db,name)=>db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
const hasArchive=db=>hasTable(db,"qq_bodies");
const bindingOf=config=>createHash("sha256").update("onebot-v11\0"+config.url).digest("hex");
export const qqSavedRoomKey=(config,key)=>[bindingOf(config),config.account,key].join(":");

function roomPictures(db,keys){
  if(!keys.length||!hasTable(db,"qq_avatar"))return {};
  const get=db.prepare("SELECT webp FROM qq_avatar WHERE room=?");
  return Object.fromEntries(keys.flatMap(key=>{
    const bytes=get.get(key)?.webp;
    return bytes?[[key,Buffer.from(bytes).toString("base64")]]:[];
  }));
}
export function readQQPictures(database,keys){
  if(!keys.length||!existsSync(database))return {};
  const db=new DatabaseSync(database,{readOnly:true});
  try{return roomPictures(db,keys);}finally{db.close();}
}
function avatarBytes(value){
  if(typeof value!=="string"||value.length>12000||!/^[A-Za-z0-9+/]+={0,2}$/u.test(value))throw Error("invalid QQ avatar");
  const bytes=Buffer.from(value,"base64");
  // Chrome encodes the chosen crop as a small, opaque 96 × 96 WebP. No paths/URLs or metadata are stored.
  if(bytes.length<30||bytes.toString("base64")!==value||bytes.toString("ascii",0,4)!=="RIFF"||
     bytes.readUInt32LE(4)!==bytes.length-8||bytes.toString("ascii",8,12)!=="WEBP")throw Error("invalid QQ avatar");
  for(let at=12;at+8<=bytes.length;){
    const size=bytes.readUInt32LE(at+4),end=at+8+size+(size%2);
    if(end>bytes.length)break;
    if(size>=10&&bytes.toString("ascii",at,at+4)==="VP8 "&&bytes.readUIntLE(at+11,3)===0x2a019d&&
      (bytes.readUInt16LE(at+14)&0x3fff)===96&&(bytes.readUInt16LE(at+16)&0x3fff)===96){
      const picture=Buffer.concat([bytes.subarray(0,12),bytes.subarray(at,end)]);
      picture.writeUInt32LE(picture.length-8,4);
      return picture;
    }
    at=end;
  }
  throw Error("invalid QQ avatar");
}
export function writeQQPicture(database,key,image,archived){
  const match=typeof key==="string"?archiveKey.exec(key):null;
  if(!match||!existsSync(database))throw Error("unknown QQ room");
  const bytes=image===null?null:avatarBytes(image);
  const db=new DatabaseSync(database);
  try{
    if(archived&&(!hasArchive(db)||!db.prepare("SELECT 1 FROM qq_bodies WHERE binding=? AND account=? AND kind=? AND peer=? LIMIT 1").get(...match.slice(1))))
      throw Error("unknown saved QQ room");
    if(bytes){
      db.exec("CREATE TABLE IF NOT EXISTS qq_avatar (room TEXT PRIMARY KEY,webp BLOB NOT NULL)");
      db.prepare("INSERT INTO qq_avatar VALUES (?,?) ON CONFLICT(room) DO UPDATE SET webp=excluded.webp").run(key,bytes);
    }else if(hasTable(db,"qq_avatar"))db.prepare("DELETE FROM qq_avatar WHERE room=?").run(key);
  }finally{db.close();}
}
const readBodyRoom=db=>db.prepare("SELECT b.id,b.at,b.sender,b.text,b.answer,b.revision AS context,r.status FROM qq_bodies b "+
  "JOIN qq_receipts r USING(account,kind,peer,id) WHERE b.binding=? AND b.account=? AND b.kind=? AND b.peer=? ORDER BY b.rowid DESC LIMIT ?");

export function readSavedQQ(database, key){
  const match=typeof key==='string'?archiveKey.exec(key):null;
  if(key!=null&&!match)throw Error("invalid saved QQ room");
  if(!existsSync(database))return {archives:[]};
  const db=new DatabaseSync(database,{readOnly:true});
  try{
    if(!hasArchive(db))return {archives:[]};
    if(match){
      const rows=readBodyRoom(db).all(...match.slice(1),QQ_HISTORY_LIMIT).reverse().map(({context,...row})=>row);
      return {savedRoom:{key,rows}};
    }
    const archives=db.prepare("SELECT binding,account,kind,peer,COUNT(*) AS count,MAX(at) AS at FROM qq_bodies "+
      "GROUP BY binding,account,kind,peer ORDER BY at DESC,peer").all().map(({binding,account,kind,peer,count,at})=>({
        key:[binding,account,kind,peer].join(":"),account,kind,peer,source:binding.slice(0,6),count,at
      }));
    const pictures=roomPictures(db,archives.map(room=>room.key));
    return {archives:archives.map(room=>({...room,picture:pictures[room.key]}))};
  }finally{db.close();}
}

// Keep the receipt table unchanged: rolling back the program must still recognize its receipts.
function openBodyLedger(db,config){
  db.exec("PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS qq_bodies ("+
    "binding TEXT NOT NULL, account TEXT NOT NULL, kind TEXT NOT NULL, peer TEXT NOT NULL, id TEXT NOT NULL,"+
    "at INTEGER NOT NULL, sender TEXT NOT NULL, text TEXT NOT NULL, answer TEXT, revision TEXT,"+
    "PRIMARY KEY(account,kind,peer,id), FOREIGN KEY(account,kind,peer,id) REFERENCES qq_receipts(account,kind,peer,id));"+
    "CREATE INDEX IF NOT EXISTS qq_body_room ON qq_bodies(binding,account,kind,peer)");
  const binding=bindingOf(config);
  const prefix=[binding,config.account];
  const room="binding=? AND account=? AND kind=? AND peer=?";
  const insert=db.prepare("INSERT INTO qq_bodies(binding,account,kind,peer,id,at,sender,text) VALUES(?,?,?,?,?,?,?,?)");
  const answer=db.prepare("UPDATE qq_bodies SET answer=?,revision=? WHERE "+room+" AND id=?");
  const trim=db.prepare("DELETE FROM qq_bodies WHERE rowid IN (SELECT rowid FROM qq_bodies WHERE "+room+" ORDER BY rowid DESC LIMIT -1 OFFSET ?) RETURNING id,sender");
  const read=readBodyRoom(db);
  return {
    add(msg,at){
      const scope=[...prefix,msg.kind,msg.peer];
      insert.run(...scope,msg.message,at,msg.sender,msg.text);
      return trim.all(...scope,QQ_HISTORY_LIMIT);
    },
    answer(msg,result){answer.run(result.text,result.context??null,...prefix,msg.kind,msg.peer,msg.message);},
    read:(kind,peer)=>read.all(...prefix,kind,peer,QQ_HISTORY_LIMIT).reverse(),
  };
}

export function clearQQHistory(database){
  if(!existsSync(database))return;
  const db=new DatabaseSync(database);
  try{
    db.exec("PRAGMA secure_delete=ON;");
    if(hasArchive(db))db.exec("DELETE FROM qq_bodies;");
    if(hasTable(db,"qq_avatar"))db.exec("DELETE FROM qq_avatar;");
  }finally{db.close();}
}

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
