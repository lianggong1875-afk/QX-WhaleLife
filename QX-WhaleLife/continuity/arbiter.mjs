// Owner-private authority. Keep 0.10 qx_memories as the *only* fact table.
// Other producers may attest an event by reference, never by quoting it into facts.
import {randomUUID} from 'node:crypto';
import {extractDialogue} from './extract.mjs';
import {meaningOperations} from './semantic-memory.mjs';
import {preflightInheritance} from './inheritance.mjs';
import {choose,rankTargets} from '../migration/recall.mjs';
import {openMemory} from '../migration/index.mjs';
import {isPrivateWebId} from './settings.mjs';
import {digest,folded,normalize,readSelection} from '../migration/format.mjs';

const DAY=86_400_000;
// Trusted, in-process extensions only. Keep statements/transactions on the same
// physical connection as fact writes; never put a database handle on the API.
const bindings=new WeakMap();
export function bindOwnerLedger(api,owner){
  const link=bindings.get(api);
  if(!link||link.owner!==owner)throw Error('记忆账户不匹配');
  return link;
}
const stable=kind=>kind==='identity'||kind==='relationship';
const plain=x=>!!x&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype;
const bad=message=>{throw Error(message);};
const unsafe=/(?:[\x00-\x1f\x7f\u2028\u2029]|(?:api[_ -]?key|password|cookie|token|密钥|密码|验证码)\s*[:：=]|\bBearer\s|\bsk-[\w-]{12,}|-----BEGIN .*PRIVATE KEY-----)/iu;
const textOK=(v,n)=>typeof v==='string'&&v.length<=n&&!!v.trim()&&!unsafe.test(v);
const integer=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const within=(m,t)=>(m.observedAt==null||m.observedAt<=t)&&(m.expiresAt==null||m.expiresAt>t);
const types=new Set(['world','diary','model','agent','plugin','compression','handoff','expression',
  'dsh','engineering','review','native','raw','receipt','web','virtual','summary']);
const visible=` FROM qx_memories m JOIN qx_batches b USING(owner,batchId)
                 WHERE m.owner=? AND b.withdrawnAt IS NULL `;
const changes=`SELECT c.seq AS version,c.action,c.at,c.successor,a.actor,a.reason,a.ref
               FROM qx_memory_changes c LEFT JOIN qx_rulings a ON a.seq=c.seq
               WHERE c.owner=? AND c.id=? `;
const ddl=`CREATE INDEX IF NOT EXISTS qx_memory_revision ON qx_memory_changes(owner,id,seq);
  CREATE INDEX IF NOT EXISTS qx_memory_successor ON qx_memory_changes(owner,successor);
  CREATE TABLE IF NOT EXISTS qx_rulings(
    seq INTEGER PRIMARY KEY REFERENCES qx_memory_changes(seq),
    actor TEXT NOT NULL, reason TEXT NOT NULL, ref TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS qx_source_links(
    owner TEXT NOT NULL, receipt TEXT NOT NULL, producer TEXT NOT NULL, signature TEXT NOT NULL,
    memoryId TEXT, registeredAt INTEGER NOT NULL,
    PRIMARY KEY(owner,receipt), FOREIGN KEY(owner,memoryId) REFERENCES qx_memories(owner,id)
  ) STRICT;`;

const semanticDDL=`
  CREATE TABLE IF NOT EXISTS qx_semantic_receipts(
    owner TEXT NOT NULL,id TEXT NOT NULL,channel TEXT NOT NULL,scope TEXT NOT NULL,
    nativeId TEXT NOT NULL,signature TEXT NOT NULL,lineId TEXT NOT NULL,
    observedAt INTEGER NOT NULL,state TEXT NOT NULL,
    PRIMARY KEY(owner,id), UNIQUE(owner,channel,scope,nativeId)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS qx_semantic_queue ON qx_semantic_receipts(owner,state,channel,observedAt);
  CREATE TABLE IF NOT EXISTS qx_semantic_claims(
    owner TEXT NOT NULL,id TEXT NOT NULL,source TEXT NOT NULL,body TEXT NOT NULL,
    PRIMARY KEY(owner,id), FOREIGN KEY(owner,id) REFERENCES qx_memories(owner,id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS qx_semantic_sources ON qx_semantic_claims(owner,source);`;
const timeDDL=`
  CREATE TABLE IF NOT EXISTS qx_fact_times(
    owner TEXT NOT NULL,id TEXT NOT NULL,sentAt INTEGER,eventAt TEXT,eventPrecision TEXT,
    validFrom INTEGER,validTo INTEGER,recordedAt INTEGER NOT NULL,importedAt INTEGER,
    lastMentionedAt INTEGER,lastConfirmedAt INTEGER,PRIMARY KEY(owner,id),
    FOREIGN KEY(owner,id) REFERENCES qx_memories(owner,id)
  ) STRICT;`;

export function stateOf(row,t){
  if(row.status!=='current')return row.status;
  if(row.expiresAt!=null&&row.expiresAt<=t)return 'expired';
  return within(row,t)?'current':'future';
}
function describe(change){
  const defaults={created:'初次记录',superseded:change.successor?'新版取代':'不再有效',
    current:'本人确认',rejected:'本人拒绝',restored:'本人恢复',withdrawn:'来源已撤回'};
  return {...change,reason:change.reason??defaults[change.action]??change.action,
    actor:change.actor??(['current','rejected','restored','withdrawn'].includes(change.action)?'owner':'ledger')};
}
function command(value,allowed=[]){
  const opts=typeof value==='string'?{reason:value}:value??{};
  if(!plain(opts)||Object.keys(opts).some(key=>!['reason','expectedVersion',...allowed].includes(key))||
     (opts.reason!==undefined&&opts.reason!==''&&!textOK(opts.reason,180))||
     (opts.expectedVersion!==undefined&&!integer(opts.expectedVersion,1,Number.MAX_SAFE_INTEGER)))
    bad('记忆变更字段不合法');
  return opts.reason===''?{...opts,reason:undefined}:opts;
}
const stamp=v=>integer(v,0,8.64e15)?v:null;
const unlocated=row=>!row.file||!row.sourceId||!Number.isSafeInteger(row.line)||row.line<1;

// Scan each history body once, even if many retired claims share a prefix.
// Failure links keep matching at the longest viable suffix of the same body.
function retiredSubstrings(needles){
  if(needles.size<8)return body=>{for(const needle of needles)if(body.includes(needle))return true;return false;};
  const root={edges:new Map(),fail:null,matched:false};
  function step(node,char){
    while(node){
      const next=node.edges?.get(char);
      if(next)return next;
      node=node.fail;
    }
    return root;
  }
  for(const needle of needles){
    let node=root;
    for(let i=0;i<needle.length;i++){
      const char=needle.charCodeAt(i),edges=node.edges??=new Map();
      if(!edges.has(char))edges.set(char,{edges:null,fail:null,matched:false});
      node=edges.get(char);
    }
    node.matched=true;
  }
  const queue=[...root.edges.values()];
  for(const node of queue)node.fail=root;
  for(const node of queue){
    if(!node.edges)continue;
    for(const [char,child] of node.edges){
      child.fail=step(node.fail,char);
      child.matched ||= child.fail.matched;
      queue.push(child);
    }
  }
  return body=>{
    let node=root;
    // Use UTF-16 units, so this is identical to String.includes().
    for(let i=0;i<body.length;i++){
      node=step(node,body.charCodeAt(i));
      if(node.matched)return true;
    }
    return false;
  };
}
// Fragments such as “好” or “OK” do not establish a second provenance link.
const substantialLiteral=text=>typeof text==='string'&&[...text.replace(/[\s\p{P}]/gu,'')].length>=12;
const nativeNoteMessage=(row,session)=>row?.type==='message'&&row.session===session&&row.persona_id==='qx'&&
  row.account==='local'&&row.channel==='web'&&row.origin?.plugin==='core'&&row.origin.channel==='web';
const hasNoteSources=row=>Array.isArray(row.qx_note_sources)&&row.qx_note_sources.length>0;

// Follow only native source IDs and adjacent exact repeats; this also runs on a cold recovery copy.
export function linkedSessionNoteReplies(session,rows,deniesSource){
  const hidden=new Set();
  let previousNoteReply,promptId;
  for(const row of rows){
    if(row?.type!=='message')continue;
    if(!nativeNoteMessage(row,session)){previousNoteReply=promptId=undefined;continue;}
    if(row.role==='user'){promptId=row.id;continue;}
    if(row.role!=='assistant')continue;
    const linked=hasNoteSources(row);
    const denied=linked&&row.qx_note_sources.some(deniesSource);
    const repeated=!linked&&previousNoteReply&&row.text===previousNoteReply&&
      typeof promptId==='string'&&promptId===row.qx_turn&&row.context_policy?.history_enabled===true;
    promptId=undefined;
    if(denied||repeated)hidden.add(row);
    previousNoteReply=repeated||denied&&substantialLiteral(row.text)?row.text:undefined;
  }
  return hidden;
}
function echoesShortNote(text,notes){
  const body=text.trim();
  if(notes.has(body))return true;
  // Accept an attributed whole quote, not an arbitrary short match inside a reply.
  const quote=/^(?:(?:我(?:还)?)?记得(?:原[文话])?|原[文话](?:是)?)\s*[:：]\s*(.+)$/su.exec(body)?.[1];
  if(!quote)return false;
  const literal=quote.replace(/^(?:“(.+)”|「(.+)」|"(.+)")\s*[。.!！?？]?$/su,'$1$2$3').trim();
  return notes.has(literal)&&substantialLiteral(literal);
}
function privateReference(x,owner){
  return x&&typeof x==='object'&&(x.scope==null||x.scope==='private'||x.scope===owner)&&
    (x.owner==null||x.owner===owner)&&!x.groupId&&!x.group_id&&!x.context_scope&&
    (!x.channel||x.channel==='web')&&!x.withdrawn&&!x.revoked;
}
export function privateRow(x,owner){
  return !!x&&typeof x==='object'&&[undefined,null,'private',owner].includes(x.scope)&&
    (x.owner==null||x.owner===owner)&&(!x.channel||x.channel==='web')&&
    ['sender','sender_id','senderId','senderProfile','group','groupId','group_id','context_scope',
     'contextScope','is_group','isGroup','otherUserId','withdrawn','revoked','branch','taskId',
     'tool_calls','toolCalls','tool_call_id','generated','quoted','is_summary','forwarded'].every(k=>!x[k]);
}
export const ownerTurnId=(session,messageId)=>'local-'+digest([session,messageId]).slice(0,32);
export const editRef=(owner,id)=>id?'ref-'+digest([owner,id]).slice(0,40):null;
export function admitOwnerTurn(row,owner,at){
  if(!plain(row)||row.role!=='user'||!/^web_[\w-]{4,40}$/u.test(row.external_message_id??'')||
    !/^web_[a-f0-9]{32}$/u.test(row.session??'')||!textOK(row.text?.replace?.(/[\r\n\t]/gu,' '),4096)||
    row.context_policy?.history_enabled===false||!privateRow(row,owner)||!privateRow(row.origin,owner)||
    [row.meta,row.metadata,row.routing,row.provenance,row.context,row.identity,row.metadata?.identity,row.meta?.identity]
      .some(x=>x!=null&&!privateRow(x,owner)))return null;
  // The external ID deduplicates the turn but does not prove a persisted original.
  const [line]=extractDialogue([{...row,id:row.id??row.external_message_id}],
    {scope:owner,source:'whalelife',session:row.session,sourceId:row.session});
  if(!line?.eligible||line.kind!=='user'||line.ts==null||line.expiresAt!=null)return null;
  const observed=typeof line.ts==='string'?Date.parse(line.ts):line.ts;
  if(!integer(observed,0,at))return null;
  return {id:ownerTurnId(row.session,row.external_message_id),
    at:observed,lineId:row.id!=null?line.id:null,nativeId:row.id??null,text:row.text.trim(),signature:digest(row.text.trim()),
    channel:'web',scope:row.session,actor:'owner'};
}

export function sessionPartition(owner,session){
  if(!isPrivateWebId(session))bad('请先选择千星桌面对话');
  return JSON.stringify([owner,'web',session]);
}
/** The host supplies dataRoot, owner, clock and source *outside* user text,
 * model arguments or plugin payloads. The returned service is not itself a tool.
 */
export function openArbiter(dataRoot,owner,{now=Date.now,readOnlyDb}={}){
  return openMemory(dataRoot,owner,{now,readOnlyDb,extend(api,{db,tx,read,insert,replace,bind,activeRecords,writeOwnerNote}){
    if(!readOnlyDb)tx(()=>db.exec(ddl+semanticDDL+timeDDL));
    const sql=s=>db.prepare(s);
    const hasSemantics=!!sql("SELECT 1 FROM sqlite_master WHERE name='qx_semantic_receipts'").get();
    const hasTimes=!!sql("SELECT 1 FROM sqlite_master WHERE name='qx_fact_times'").get();
    const one=sql('SELECT m.*,b.origin'+visible+'AND m.id=?');
    const last=sql(changes+'ORDER BY c.seq DESC LIMIT 1');
    const log=sql(changes+'ORDER BY c.seq');
    const annotate=sql('INSERT INTO qx_rulings VALUES(?,?,?,?)');
    const linked=sql('SELECT * FROM qx_source_links WHERE owner=? AND receipt=?');
    const link=sql('INSERT INTO qx_source_links VALUES(?,?,?,?,?,?)');
    const any=sql('SELECT 1 FROM qx_memories WHERE owner=? LIMIT 1');
    const notes=sql(`SELECT m.id,m.text,m.status,m.observedAt,m.expiresAt,b.withdrawnAt
      FROM qx_memories m JOIN qx_batches b USING(owner,batchId)
      WHERE m.owner=? AND b.origin='owner-note' AND m.kind=? ORDER BY m.createdAt DESC,m.id`);
    const legacyNoteTombstone=sql(`SELECT m.text,b.batchId FROM qx_memories m JOIN qx_batches b USING(owner,batchId)
      WHERE m.owner=? AND m.id=? AND b.origin='import' AND b.withdrawnAt IS NOT NULL`);
    const parents=sql('SELECT DISTINCT id FROM qx_memory_changes WHERE owner=? AND successor=?');
    // UNION, not UNION ALL: old snapshots may already contain duplicate links.
    const activeChild=sql(`WITH RECURSIVE tree(id) AS (
      VALUES(?) UNION SELECT c.successor FROM tree t JOIN qx_memory_changes c ON c.id=t.id
        WHERE c.owner=? AND c.successor IS NOT NULL
      UNION SELECT c.id FROM tree t JOIN qx_memory_changes c ON c.successor=t.id WHERE c.owner=?)
      SELECT 1 `+visible+` AND m.id IN tree AND m.id<>? AND m.status='current' LIMIT 1`);
    const activeSibling=sql('SELECT 1'+visible+`AND m.kind=? AND m.sourceId=? AND m.externalId=? AND m.id<>? AND m.status='current' LIMIT 1`);
    const confirmed=sql("SELECT 1 FROM qx_memory_changes WHERE owner=? AND id=? AND action='current' LIMIT 1");
    const explicit=sql("SELECT c.id FROM qx_memory_changes c LEFT JOIN qx_rulings a ON c.seq=a.seq WHERE c.owner=? AND "+
      "(c.action='current' OR c.action='created' AND a.actor='owner' AND a.ref IS NULL)");
    const claimQuery='SELECT c.id,c.source,c.body,r.state FROM qx_semantic_claims c JOIN qx_semantic_receipts r ON c.owner=r.owner AND c.source=r.id WHERE c.owner=?';
    const claimRows=hasSemantics?sql(claimQuery):null;
    const claimAt=hasSemantics?sql(claimQuery+' AND c.id=?'):null;
    const typed=id=>claimAt?.get(owner,id);
    const originalSources=hasSemantics?sql("SELECT lineId FROM qx_semantic_receipts WHERE owner=? "+
      "AND lineId IN (SELECT value FROM json_each(?)) AND state<>'withdrawn' AND state NOT LIKE 'evicted%' "+
      "AND (? IS NULL OR channel=? AND scope=?)"):null;
    function originalIds(claim,{channel=null,scope=null}={}){
      const ids=claim?.evidenceIds;
      if(!ids?.length||!originalSources)return [];
      const live=new Set(originalSources.all(owner,JSON.stringify(ids),channel,channel,scope).map(r=>r.lineId));
      return ids.filter(id=>live.has(id));
    }
    const contested=hasSemantics?sql("SELECT l.memoryId,max(r.observedAt) AS at FROM qx_source_links l "+
      "JOIN qx_semantic_receipts r ON l.owner=r.owner AND l.signature=r.id "+
      "WHERE l.owner=? AND l.producer='semantic-conflict' AND r.state IN ('conflict','evicted-conflict') GROUP BY l.memoryId"):null;
    function doubtful(row,at,claim){
      return at!=null&&at>=(row.observedAt??row.createdAt)&&
        !claim?.evidenceIds.some(id=>(evidenceSource.get(owner,id)?.observedAt??0)>at);
    }
    const clearLegacy=(row,manual)=>row.origin==='automatic'&&['owner-statement','owner-edit'].includes(row.evidence)&&
      (manual?!manual.has(row.id):!confirmed.get(owner,row.id)&&!explicitOne.get(owner,row.id));
    const explicitOne=sql("SELECT 1 FROM qx_memory_changes c JOIN qx_rulings a ON c.seq=a.seq "+
      "WHERE c.owner=? AND c.id=? AND c.action='created' AND a.actor='owner' AND a.ref IS NULL LIMIT 1");
    const facts= 'SELECT m.*,b.origin,c.seq AS version,a.reason FROM qx_memories m JOIN qx_batches b USING(owner,batchId) '+
      'JOIN qx_memory_changes c ON c.seq=(SELECT max(seq) FROM qx_memory_changes WHERE owner=m.owner AND id=m.id) '+
      'LEFT JOIN qx_rulings a ON a.seq=c.seq WHERE m.owner=? AND b.withdrawnAt IS NULL ';
    const newest=' ORDER BY m.createdAt DESC,m.line,m.id';
    const allRows=sql(facts+newest);
    const currentRows=sql(facts+"AND m.status='current' AND (m.observedAt IS NULL OR m.observedAt<=?) AND "+
      "(m.expiresAt IS NULL OR m.expiresAt>?)"+newest+' LIMIT ? OFFSET ?');
    // Semantic slots only need a small, conflict-filtered projection of
    // current non-stable facts. Avoid materializing full history rows and
    // provenance arrays for every ordinary chat turn.
    const semanticCandidates=hasSemantics?sql(
      "SELECT m.id,m.kind,m.text,m.status,m.observedAt,m.createdAt,b.origin,m.evidence,m.file,m.sourceId,m.line,c.seq AS version,"+
      "sc.body AS claimBody,r.state AS claimState FROM qx_memories m JOIN qx_batches b USING(owner,batchId) "+
      "JOIN qx_memory_changes c ON c.seq=(SELECT max(seq) FROM qx_memory_changes WHERE owner=m.owner AND id=m.id) "+
      "LEFT JOIN qx_semantic_claims sc ON sc.owner=m.owner AND sc.id=m.id "+
      "LEFT JOIN qx_semantic_receipts r ON r.owner=sc.owner AND r.id=sc.source "+
      "WHERE m.owner=? AND b.withdrawnAt IS NULL AND m.status='current' AND m.kind NOT IN ('identity','relationship') "+
      "AND (m.observedAt IS NULL OR m.observedAt<=?) AND (m.expiresAt IS NULL OR m.expiresAt>?) "+
      "ORDER BY m.createdAt DESC,m.line,m.id"):null;
    const duplicateRows=hasSemantics?sql(
      "SELECT m.id,m.kind,m.text,m.status,m.observedAt,m.createdAt,m.expiresAt,m.sourceId,m.externalId,m.source,m.evidence,m.file,m.line,m.supersedes,"+
      "b.origin,c.seq AS version,sc.body AS claimBody,r.state AS claimState "+
      "FROM qx_memories m JOIN qx_batches b USING(owner,batchId) "+
      "JOIN qx_memory_changes c ON c.seq=(SELECT max(seq) FROM qx_memory_changes WHERE owner=m.owner AND id=m.id) "+
      "LEFT JOIN qx_semantic_claims sc ON sc.owner=m.owner AND sc.id=m.id "+
      "LEFT JOIN qx_semantic_receipts r ON r.owner=sc.owner AND r.id=sc.source "+
      "WHERE m.owner=? AND b.withdrawnAt IS NULL AND m.kind=? AND m.status IN ('current','superseded','expired') "+
      "ORDER BY m.createdAt DESC,m.line,m.id"):null;
    const arch=sql(`SELECT m.id,m.kind,m.sourceId,m.observedAt,m.expiresAt,m.status `+visible+`AND
      (m.status<>'current' OR m.expiresAt<=? OR m.observedAt>?) ORDER BY m.createdAt DESC,m.id LIMIT 32`);
    const recent=sql(`SELECT m.id,m.kind,m.text,m.source,m.sourceId,m.observedAt,
        c.successor,a.reason,CASE WHEN m.status='superseded' THEN c.at ELSE m.expiresAt END AS at,
        CASE WHEN m.status='superseded' THEN 'superseded' ELSE 'expired' END AS status
      FROM qx_memories m JOIN qx_batches b USING(owner,batchId)
      JOIN qx_memory_changes c ON c.owner=m.owner AND c.id=m.id
      LEFT JOIN qx_rulings a ON a.seq=c.seq
      WHERE m.owner=? AND b.withdrawnAt IS NULL AND
      ((m.status='superseded' AND c.action='superseded') OR (m.status='current' AND m.expiresAt<=?))
      AND c.seq=(SELECT max(x.seq) FROM qx_memory_changes x WHERE x.owner=m.owner AND x.id=m.id)
      AND (CASE WHEN m.status='superseded' THEN c.at ELSE m.expiresAt END) BETWEEN ? AND ?
      ORDER BY at DESC,c.seq DESC LIMIT ?`);
    function find(id) {
      if(typeof id!=='string'||!/^mem-[0-9a-f]{40}$/u.test(id))return null;
      const row=one.get(owner,id);
      if(!row||typed(id)?.state==='withdrawn')return null;
      const {owner:omit,...record}=row;
      return {...record,supersedes:JSON.parse(record.supersedes)};
    }
    function eligible(row,t){
      if(!['superseded','expired'].includes(stateOf(row,t))||
         (row.originalStatus!=='current'&&!confirmed.get(owner,row.id))||
         row.observedAt!=null&&row.observedAt>t||activeChild.get(row.id,owner,owner,owner,row.id))return false;
      return !row.externalId||!activeSibling.get(owner,row.kind,row.sourceId,row.externalId,row.id);
    }
    function view(row,t=now()){
      if(!row)return null;
      const change=describe(last.get(owner,row.id)),base=stateOf(row,t);
      const rawClaim=typed(row.id),claim=rawClaim&&JSON.parse(rawClaim.body);
      const at=base==='current'&&contested?.all(owner).find(x=>x.memoryId===row.id)?.at;
      const conflict=base==='current'&&doubtful(row,at,claim);
      const old=clearLegacy(row),missing=unlocated(row),status=(old||missing||conflict)&&base==='current'?'candidate':base;
      return {...row,status,active:status==='current',version:change.version,
        ...(claim&&{claim,originalIds:originalIds(claim)}),...(old&&{unverified:true}),...(missing&&{unlocated:true}),...(conflict&&{conflict:true}),
        ...(rawClaim?.state.startsWith('evicted')&&{sourceEvicted:true}),
        reason:missing?'旧记录缺少可定位依据':old?'旧规则录入，待核对原话':conflict?'较新的相关原话含义未确定':
          status==='expired'?'有效期已结束':change.reason,
        successor:change.successor&&find(change.successor)?change.successor:null,
        canRestore:eligible(row,t)&&within(row,t)};
    }
    function history(id){
      return read(()=>{
        const record=view(find(id));if(!record)return null;
        const entries=log.all(owner,id).map(describe).map(c=>({...c,successor:c.successor&&find(c.successor)?c.successor:null}));
        if(record.status==='expired')entries.push({action:'expired',at:record.expiresAt,
          actor:'clock',reason:'有效期已结束',successor:null,version:record.version});
        return {record,changes:entries,
          predecessors:parents.all(owner,id).map(x=>x.id).filter(x=>find(x)),
          successors:[...new Set(entries.map(x=>x.successor).filter(Boolean))]};
      });
    }
    function projectRows(rows,{includeLegacy=false,history=false,includeCandidates=false,forAdjudication=false}={}){
      const manual=new Set(explicit.all(owner).map(r=>r.id));
      const claims=new Map((claimRows?.all(owner)??[]).map(r=>[r.id,r]));
      const disputes=new Map((contested?.all(owner)??[]).map(r=>[r.memoryId,r.at]));
      const t=now();
      return rows.flatMap(row=>{
        const proof=claims.get(row.id),unverified=clearLegacy(row,manual),missing=unlocated(row);
        if(proof?.state==='withdrawn')return [];
        if(unverified&&!includeLegacy||missing&&!includeCandidates)return [];
        const state=stateOf(row,t);
        const claim=proof&&JSON.parse(proof.body);
        const doubt=state==='current'&&doubtful(row,disputes.get(row.id),claim);
        if(doubt&&!forAdjudication&&!includeCandidates)return [];
        if(state!=='current'&&!(history&&['superseded','expired'].includes(state))&&
          !(includeCandidates&&['candidate','rejected','future'].includes(state)))return [];
        const {owner:_ignored,...fixed}=row;
        return [{...fixed,supersedes:typeof row.supersedes==='string'?JSON.parse(row.supersedes):row.supersedes,
          status:unverified||doubt||missing?'candidate':state,...(unverified&&{unverified:true,reason:'旧规则录入，待核对原话'}),
          ...(missing&&{unlocated:true,reason:'旧记录缺少可定位依据'}),
          ...(doubt&&{conflict:true,reason:'较新的相关原话含义未确定'}),
          ...(proof&&{claim}),...(proof?.state.startsWith('evicted')&&{sourceEvicted:true})}];
      });
    }
    const records=({history=false,includeCandidates=false,offset=0,limit=-1}={})=>read(()=>{
      const t=now();
      const rows=history||includeCandidates?allRows.all(owner):currentRows.all(owner,t,t,-1,0);
      const selected=projectRows(rows,{history,includeCandidates,includeLegacy:includeCandidates});
      return limit===-1?selected.slice(offset):selected.slice(offset,offset+limit);
    });
    const indexable=({audit=false}={})=>read(()=>{
      if(!audit)return records().filter(r=>r.kind!=='identity');
      const rows=api.indexable({audit:true});
      const manual=new Set(explicit.all(owner).map(r=>r.id));
      const claims=new Map((claimRows?.all(owner)??[]).map(r=>[r.id,r]));
      const disputes=new Map((contested?.all(owner)??[]).map(r=>[r.memoryId,r.at]));
      return rows.map(row=>{
        const proof=claims.get(row.id),claim=proof?JSON.parse(proof.body):null;
        return {...row,...(clearLegacy(row,manual)&&row.status==='current'&&{status:'candidate',unverified:true}),
          ...(row.status==='current'&&doubtful(row,disputes.get(row.id),claim)&&{status:'candidate',conflict:true}),
          ...(claim&&{claim}),...(proof?.state.startsWith('evicted')&&{sourceEvicted:true}),
          ...(proof?.state==='withdrawn'&&{status:'superseded',sourceWithdrawn:true})};
      });
    });
    function review(id,approved){
      return tx(()=>{
        const row=find(id);
        if(!row)bad('原始记录不存在或已撤回');
        if(unlocated(row)&&approved)bad('需要用可核对的新原话或手记补充，不能直接启用无出处的旧记录');
        if(stateOf(row,now())!=='current'||!clearLegacy(row)&&!unlocated(row))return api.review(id,approved);
        if(approved!==true&&approved!==false)bad('请选择保留或拒绝');
        if(!approved)return retire(id,{reason:'本人保留旧档，不作为当前事实'});
        const result=sql("INSERT INTO qx_memory_changes(owner,id,action,at) VALUES(?,?,'current',?)").run(owner,id,now());
        annotate.run(result.lastInsertRowid,'owner','本人核对旧原话并确认',null);
        return view(row);
      });
    }
    const sourceAt=hasSemantics?sql('SELECT * FROM qx_semantic_receipts WHERE owner=? AND id=?'):null;
    const timeGet=hasTimes?sql('SELECT * FROM qx_fact_times WHERE owner=? AND id=?'):null;
    const timePut=hasTimes?sql(`INSERT INTO qx_fact_times VALUES(?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(owner,id) DO UPDATE SET sentAt=coalesce(excluded.sentAt,qx_fact_times.sentAt),
        eventAt=coalesce(excluded.eventAt,qx_fact_times.eventAt),eventPrecision=excluded.eventPrecision,
        validFrom=excluded.validFrom,validTo=excluded.validTo,
        lastMentionedAt=max(coalesce(qx_fact_times.lastMentionedAt,0),coalesce(excluded.lastMentionedAt,0)),
        lastConfirmedAt=CASE WHEN excluded.lastConfirmedAt IS NULL THEN qx_fact_times.lastConfirmedAt
          ELSE max(coalesce(qx_fact_times.lastConfirmedAt,0),excluded.lastConfirmedAt) END`):null;
    const timeTouch=hasTimes?sql(`UPDATE qx_fact_times SET
      lastMentionedAt=max(coalesce(lastMentionedAt,0),?),
      lastConfirmedAt=coalesce(max(coalesce(lastConfirmedAt,0),?),lastConfirmedAt)
      WHERE owner=? AND id=?`):null;
    function putTime(record,at,claim,temporary,inactive){
      if(!record||!timePut)return;
      timePut.run(owner,record.id,at,claim.eventAt??null,claim.eventAt?'day':'unknown',record.observedAt??at,
        record.expiresAt??null,record.createdAt??now(),null,at,inactive?null:at);
    }
    function touchTime(id,at,confirmed){
      if(timeTouch)timeTouch.run(at,confirmed?at:null,owner,id);
    }
    function timeOf(id){
      const row=find(id);
      if(!row)return null;
      const side=timeGet?.get(owner,id),claim=typed(id)?JSON.parse(typed(id).body):row.claim;
      const state=stateOf(row,now()),lastChange=last.get(owner,id);
      return {id:row.id,status:state,sentAt:side?.sentAt??null,
        eventAt:side?.eventAt??claim?.eventAt??null,eventPrecision:side?.eventPrecision??(claim?.eventAt?'day':'unknown'),
        validFrom:row.observedAt??null,validTo:state==='expired'?row.expiresAt??null:
          row.status==='superseded'?lastChange?.at??null:row.expiresAt??null,recordedAt:row.createdAt,
        importedAt:row.origin==='import'?row.createdAt:side?.importedAt??null,
        lastMentionedAt:side?.lastMentionedAt??null,lastConfirmedAt:side?.lastConfirmedAt??null,
        originalObservedAt:row.originalObservedAt??null,originalExpiresAt:row.originalExpiresAt??null};
    }
    const sourceFor=hasSemantics?sql('SELECT * FROM qx_semantic_receipts WHERE owner=? AND channel=? AND scope=? AND nativeId=?'):null;
    const stageSource=hasSemantics?sql("INSERT OR IGNORE INTO qx_semantic_receipts VALUES(?,?,?,?,?,?,?,?,'pending')"):null;
    const sourceStatus=hasSemantics?sql('UPDATE qx_semantic_receipts SET state=? WHERE owner=? AND id=?'):null;
    const annotateClaim=hasSemantics?sql('INSERT OR IGNORE INTO qx_semantic_claims VALUES(?,?,?,?)'):null;
    const advanceClaim=hasSemantics?sql('UPDATE qx_semantic_claims SET source=?,body=? WHERE owner=? AND id=?'):null;
    const evidenceSource=hasSemantics?sql("SELECT id,observedAt,state FROM qx_semantic_receipts WHERE owner=? AND lineId=? AND state<>'withdrawn'"):null;
    const sameSource=(row,source)=>row&&row.signature===source.signature&&row.lineId===source.lineId&&row.observedAt===source.at;
    function stage(source){
      if(!source?.lineId||!source.nativeId||!textOK(source.text?.replace?.(/[\r\n\t]/gu,' '),4096))return null;
      return tx(()=>{
        const inserted=stageSource.run(owner,source.id,source.channel,source.scope,source.nativeId,source.signature,source.lineId,source.at);
        if(inserted.changes&&source.text&&source.actor==='owner'){
          // A unique topical match gives an as-of hint only. It never proposes a change.
          const t=now(),possible=projectRows(currentRows.all(owner,t,t,80,0));
          const matches=choose(possible.filter(row=>!stable(row.kind)&&source.at>(row.observedAt??row.createdAt)),source.text,{
            limit:2,now:source.at,ageWeightFor:(_,{lexical})=>lexical>=4?1:0,
          });
          if(matches.length===1)link.run(owner,'semantic-topic-'+digest([source.id,matches[0].id]),
            'semantic-topic',source.id,matches[0].id,now());
        }
        const pending=sourceAt.get(owner,source.id);
        return sameSource(pending,source)?pending.state:null;
      });
    }
    function openSource(channel,scope,nativeId,text){
      const saved=sourceFor.get(owner,channel,scope,nativeId);
      if(saved?.state!=='pending'||typeof text!=='string'||digest(text.trim())!==saved.signature)return null;
      return {...saved,actor:channel==='world'?'persona':'owner',at:saved.observedAt,text:text.trim()};
    }
    function semanticQueue(channel='web',limit=8,excluded=[]){
      return read(()=>sql("SELECT r.id,r.scope,r.nativeId,r.lineId,r.observedAt FROM qx_semantic_receipts r "+
        "WHERE r.owner=? AND r.state='pending' AND r.channel=? AND r.id NOT IN (SELECT value FROM json_each(?)) "+
        "ORDER BY EXISTS(SELECT 1 FROM qx_source_links l WHERE l.owner=r.owner AND l.producer='semantic-topic' AND l.signature=r.id) DESC,"+
        "r.observedAt,r.rowid LIMIT ?").all(owner,channel,JSON.stringify(excluded),limit));
    }
    function semanticStatus(){
      if(!hasSemantics)return {};
      return read(()=>Object.fromEntries(sql('SELECT state,count(*) n FROM qx_semantic_receipts WHERE owner=? GROUP BY state')
        .all(owner).map(({state,n})=>[state,n])));
    }
    function semanticTargets(query,recent=[],sharing=false){
      return read(()=>{
        const t=now(),manual=new Set(explicit.all(owner).map(r=>r.id)),disputes=new Map((contested?.all(owner)??[]).map(r=>[r.memoryId,r.at]));
        const options=[];
        for(const row of semanticCandidates?.all(owner,t,t)??[]){
          if(row.claimState==='withdrawn')continue;
          const {claimBody,claimState,...fixed}=row,claim=claimBody?JSON.parse(claimBody):null;
          if(clearLegacy(row,manual))continue;
          const missing=unlocated(row),doubt=missing||doubtful(row,disputes.get(row.id),claim);
          if(missing||doubt)continue;
          options.push({...fixed,...(claim&&{claim})});
        }
        const map=new Map();
        // Distinctive topic words outrank transition wording ("later", "now
        // mainly") and general preferences, which otherwise fill the window
        // with newly written facts while their older versions are omitted.
        const ranked=rankTargets(options,query,recent,{limit:sharing?4:10});
        for(const row of [...ranked,...options]){
          if(!map.has(row.id))map.set(row.id,row);
          if(map.size===(sharing?4:10))break;
        }
        return [...map.values()];
      });
    }
    function matchingFacts(kind,text,subject,world,expiresAt){
      const key=folded(text),t=now();
      for(const row of duplicateRows?.all(owner,kind)??[]){
        if(row.claimState==='withdrawn'||!row.text||folded(row.text)!==key)continue;
        const state=stateOf(row,t);
        if(!['current','expired','superseded'].includes(state))continue;
        const {claimBody,claimState,...fixed}=row,claim=claimBody?JSON.parse(claimBody):null;
        if(!claim||claim.subject!==subject||claim.world!==world||row.expiresAt!==expiresAt)continue;
        const manual=clearLegacy(row,new Set(explicit.all(owner).map(r=>r.id)));
        if(unlocated(row)||manual||doubtful(row,contested?.all(owner).find(r=>r.memoryId===row.id)?.at,claim))continue;
        return {...fixed,status:state,claim};
      }
      return null;
    }
    function applySemantics(source,targets,args){
      const ops=meaningOperations(args,source,targets);
      const reply=(status,changed=false)=>({status,changed});
      if(!ops)return reply('rejected');
      return tx(()=>{
        const saved=sourceAt.get(owner,source.id);
        if(!sameSource(saved,source)||saved.state==='withdrawn')return reply('withdrawn');
        if(saved.state!=='pending')return reply('duplicate');
        const t=now();
        for(const {old} of ops){
          if(!old)continue;
          const fresh=find(old.id);
          if(!fresh||stateOf(fresh,t)!=='current'||(fresh.observedAt??fresh.createdAt)>source.at||
             last.get(owner,old.id).version!==old.version)return reply('stale');
          const prior=typed(old.id);
          if(prior&&JSON.parse(prior.body).evidenceIds.some(line=>(evidenceSource.get(owner,line)?.observedAt??0)>source.at))
            return reply('stale');
        }
        const ref=editRef(owner,source.id);
        let changed=false,conflict=false;
        const created=[];
        const deferred=[];
        const durable=row=>['identity','relationship'].includes(row?.kind)||
          row?.kind==='preference'||row?.claim?.persistence==='lasting';
        for(let ordinal=0;ordinal<ops.length;ordinal++){
          const {action,old,kind,text,claim}=ops[ordinal];
          if(action==='noop')continue;
          if(action==='conflict'||claim?.certainty==='uncertain')conflict=true;
          if(action==='conflict'&&old){
            link.run(owner,'semantic-conflict-'+digest([source.id,old.id]),'semantic-conflict',source.id,old.id,t);
            changed=true;
          }
          if(action==='cancel'||action==='retire'){
            deferred.push({action,old,ordinal});
            continue;
          }
          if(!claim)continue;
          const uncertainPersistence=claim.persistence==='uncertain'||claim.persistence==='temporary';
          const inactive=claim.certainty==='uncertain'||action==='conflict'||uncertainPersistence&&claim.persistence==='uncertain';
          // Persistence is a semantic decision by the model, not a keyword
          // guess here. A lasting trait recorded under the old state kind is
          // normalized to a long-term preference. A temporary exception stays
          // a short state and never displaces an established preference.
          const lastingState=kind==='state'&&claim.persistence==='lasting'&&claim.world==='real';
          const temporaryPreference=kind==='preference'&&claim.persistence==='temporary';
          const storedKind=lastingState?'preference':temporaryPreference?'state':kind;
          const temporary=!inactive&&(storedKind==='state'||claim.persistence==='temporary');
          const expiresAt=temporary?source.at+7*DAY:undefined;
          const separate=action==='revise'&&old&&durable(old)&&temporary;
          const effectiveAction=separate?'create':action;
          const externalId=ordinal||separate?source.id+':'+ordinal:source.id;
          const item=normalize({id:externalId,text,kind:storedKind,source:source.channel==='world'?'千星生活原始凭据':'主人私人聊天',
            observedAt:source.at,expiresAt,status:inactive?'candidate':'current',
            evidence:source.channel==='world'?'verified-life-event':'owner-grounded-model',
            ...(effectiveAction==='revise'&&{supersedes:[old.id]})},
            {scopeId:owner,file:'本机生活',line:1,automatic:true}).item;
          if(item.status!==(inactive?'candidate':'current'))bad('语义结果不是可采用的记忆');
          const existing=!inactive&&!old?matchingFacts(storedKind,text,claim.subject,claim.world,item.expiresAt):null;
          if(!inactive&&!old&&existing){
            if(existing.status==='current'){
              const prior=typed(existing.id),before=existing.claim.evidenceIds;
              if(!before.includes(source.lineId)){
                const primary=before.map(id=>evidenceSource.get(owner,id)).find(row=>row&&!row.state.startsWith('evicted'));
                advanceClaim.run(primary?.id??source.id,JSON.stringify({...existing.claim,evidenceIds:[...before,source.lineId]}),owner,existing.id);
                touchTime(existing.id,source.at,claim.persistence!=='uncertain');
                changed=true;
              }
              continue;
            }
            if((existing.observedAt??existing.createdAt)>=source.at)continue;
          }
          if(effectiveAction==='revise'&&existing?.id===old.id&&existing.status==='current')continue;
          const result=api.write({...item,id:externalId});
          if(result.status!==item.status)bad('记忆状态已变化');
          annotateClaim.run(owner,result.id,source.id,JSON.stringify(claim));
          if(result.inserted){
            annotate.run(last.get(owner,result.id).version,'semantic',separate?'稳定偏好旁记录的临时状态':
              lastingState?'长期有效的个人属性，按偏好保存':temporaryPreference?'临时体验，不改变长期偏好':
              '从已核对的原始经历理解',ref);
            if(effectiveAction==='revise'){
              // api.write already closes the exact predecessor; attach its explanation.
              annotate.run(last.get(owner,old.id).version,'semantic','新的原话修订了这一项',ref);
            }
            const stored=find(result.id);
            putTime(stored,source.at,claim,temporary,inactive);
            created.push({id:result.id,kind:storedKind,subject:claim.subject,world:claim.world,
              status:stored?.status??item.status,temporary});
            changed=true;
          }
        }
        for(const {action,old} of deferred){
          const row=find(old.id);
          if(!row||stateOf(row,t)!=='current')continue;
          const proof=typed(row.id),oldClaim=proof?JSON.parse(proof.body):null;
          const pool=created.filter(x=>x.status==='current'&&x.id!==row.id&&x.kind===row.kind&&
            x.subject===oldClaim?.subject&&x.world===oldClaim?.world);
          const successor=pool.length===1?pool[0].id:null;
          // A brief state or explicit temporary exception is not a replacement
          // for a durable trait, even if the model bundled retire with create.
          if(durable(row)&&created.some(x=>x.temporary))continue;
          supersede(row,successor,t,action==='cancel'?'对话中取消':successor?'新版取代':'对话中不再有效',ref,'semantic');
          changed=true;
        }
        sourceStatus.run(conflict?'conflict':ops[0].action==='noop'?'noop':'applied',owner,source.id);
        return reply(conflict?'conflict':'applied',changed);
      });
    }
    function retractSource(source){
      if(!source||source.state==='withdrawn')return false;
      const linkedClaims=sql("SELECT c.id,c.body FROM qx_semantic_claims c, json_each(c.body,'$.evidenceIds') "+
        "WHERE c.owner=? AND value=?");
      for(const {id,body} of linkedClaims.all(owner,source.lineId)){
        const row=find(id);
        if(!row)continue;
        const claim=JSON.parse(body);
        const other=claim.evidenceIds.filter(line=>line!==source.lineId&&evidenceSource.get(owner,line));
        if(other.length){
          const remaining=other.map(line=>evidenceSource.get(owner,line));
          const primary=remaining.find(row=>!row.state.startsWith('evicted'))??remaining[0];
          advanceClaim.run(primary.id,JSON.stringify({...claim,evidenceIds:other}),owner,id);
          continue;
        }
        if(row?.status==='current')supersede(row,null,now(),'原始消息已撤回',editRef(owner,source.id),'source');
        else if(row?.status==='candidate')api.review(id,false);
      }
      const dependents=sql("SELECT c.id,c.seq FROM qx_memory_changes c JOIN qx_rulings a ON a.seq=c.seq "+
        "WHERE c.owner=? AND c.action='superseded' AND a.actor='semantic' AND a.ref=?");
      for(const {id,seq} of dependents.all(owner,editRef(owner,source.id))){
        const row=find(id);
        if(row?.status!=='superseded'||last.get(owner,id).version!==seq)continue;
        const entry=sql("INSERT INTO qx_memory_changes(owner,id,action,at) VALUES(?,?,'superseded',?)").run(owner,id,now());
        annotate.run(entry.lastInsertRowid,'source','产生失效判断的原话已撤回，先保留历史待核',null);
      }
      sourceStatus.run('withdrawn',owner,source.id);
      return true;
    }
    const latestPendingAt=()=>hasSemantics?
      sql("SELECT max(observedAt) AS at FROM qx_semantic_receipts WHERE owner=? AND state='pending'").get(owner).at:null;
    const pendingTargets=({channel=null,scope=null,nativeId=null}={})=>new Map(hasSemantics?sql("SELECT l.memoryId,max(r.observedAt) AS at "+
      "FROM qx_source_links l JOIN qx_semantic_receipts r ON l.owner=r.owner AND l.signature=r.id "+
      "WHERE l.owner=? AND l.producer='semantic-topic' AND r.state='pending' "+
      "AND NOT (r.channel IS ? AND r.scope IS ? AND r.nativeId IS ?) GROUP BY l.memoryId").all(owner,channel,scope,nativeId)
      .map(x=>[x.memoryId,x.at]):[]);
    const retract=(channel,scope,id)=>tx(()=>retractSource(sourceFor.get(owner,channel,scope,id)));
    function evictQQ(scope,ids){
      return tx(()=>{
        let changed=false;
        for(const id of new Set(ids)){
          const source=sourceFor.get(owner,'qq',scope,id);
          if(!source||source.state==='withdrawn'||source.state.startsWith('evicted'))continue;
          sourceStatus.run(source.state==='pending'?'evicted':'evicted-'+source.state,owner,source.id);
          const claims=sql('SELECT id,body FROM qx_semantic_claims WHERE owner=? AND source=?').all(owner,source.id);
          for(const row of claims){
            const original=JSON.parse(row.body).evidenceIds.map(line=>evidenceSource.get(owner,line))
              .find(proof=>proof&&!proof.state.startsWith('evicted'));
            if(original)advanceClaim.run(original.id,row.body,owner,row.id);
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
    const isLegacySource=id=>!!linked.get(owner,'receipt-'+digest([owner,'owner-chat',id]))||
      !!linked.get(owner,'edit-'+digest([owner,id]));
    function retractWebSources(rows){
      return tx(()=>{
        let changed=false;
        for(const row of rows)if(row.role==='user'&&retractSource(sourceFor.get(owner,'web',row.session,row.id)))changed=true;
        return changed;
      });
    }
    const inactive=`b.withdrawnAt IS NOT NULL OR m.status<>'current' OR m.expiresAt<=? OR m.observedAt>?`;
    const blocked=sql(`SELECT m.externalId,m.text FROM qx_memories m JOIN qx_batches b USING(owner,batchId)
      WHERE m.owner=? AND (${inactive})`);
    const blockedLinks=sql(`SELECT l.receipt FROM qx_source_links l
      LEFT JOIN qx_memories m ON m.owner=l.owner AND m.id=l.memoryId
      LEFT JOIN qx_batches b ON b.owner=m.owner AND b.batchId=m.batchId
      WHERE l.owner=? AND l.memoryId IS NOT NULL AND (m.id IS NULL OR b.batchId IS NULL OR ${inactive})`);
    const blockedSemantic=hasSemantics?sql("SELECT DISTINCT r.id FROM "+
      "qx_semantic_claims c JOIN qx_memories m USING(owner,id) JOIN qx_batches b USING(owner,batchId) "+
      "JOIN json_each(c.body,'$.evidenceIds') e JOIN qx_semantic_receipts r ON r.owner=c.owner AND r.lineId=e.value "+
      "WHERE c.owner=? AND r.channel='web' AND ("+inactive+")"):null;
    // This guard has no seven-day cliff. It never returns the wording (or
    // even the memory ID) of a withdrawn, superseded or unconfirmed source.
    function exclusions(rows){
      if(!Array.isArray(rows))bad('无效原话集合');
      if(!rows.length)return [];
      const key=text=>folded(text).replace(/[\s\p{P}]/gu,'');
      const ids=new Set(),matches=new Set(),t=now();
      const deniedLinks=new Set(blockedLinks.all(owner,t,t).map(row=>row.receipt));
      const sourceIds=new Set(),short=new Set(),long=new Set();
      for(const row of blockedSemantic?.all(owner,t,t)??[])sourceIds.add(row.id);
      for(const m of blocked.iterate(owner,t,t)){
        if(m.externalId)sourceIds.add(m.externalId);
        const needle=key(m.text);
        if(needle)(needle.length<4?short:long).add(needle);
      }
      const contains=retiredSubstrings(long);
      const hasText=short.size>0||long.size>0;
      for(const r of rows){
        if(!textOK(r?.id,256))continue;
        if(!privateReference(r,owner)||typeof r.text!=='string'||r.text.length>64000||r.eligible===false){
          ids.add(r.id);continue;
        }
        const message=r.ref?.messageId??r.ref?.rowId;
        const external=(deniedLinks.size||sourceIds.size)&&r.session&&message?ownerTurnId(r.session,message):null;
        if(deniedLinks.size&&external){
          const receipt='receipt-'+digest([owner,'owner-chat',external]);
          // A correction link is the fallback for messages with no owner receipt.
          if(deniedLinks.has(receipt)||deniedLinks.has('edit-'+digest([owner,external]))&&!linked.get(owner,receipt)){
            ids.add(r.id);continue;
          }
        }
        const body=hasText?key(r.text):null;
        if(sourceIds.has(external)||short.has(body)||body&&contains(body))matches.add(r.id);
        else matches.delete(r.id);
      }
      for(const id of matches)ids.add(id);
      return [...ids].map(id=>({id}));
    }
    function invalidated({days=7,limit=4,matching}={}){
      if(matching!==undefined)return read(()=>exclusions(matching));
      if(!integer(days,0,90)||!integer(limit,0,64))bad('失效查询范围不合法');
      const t=now();
      return read(()=>recent.all(owner,t,t-days*DAY,t,limit).map(row=>({...row,
        successor:row.successor&&find(row.successor)?row.successor:null,
        reason:row.reason??(row.status==='expired'?'有效期已结束':row.successor?'新版取代':'不再有效')})));
    }
    function checked(id,opts){
      const row=find(id);
      if(!row||opts.expectedVersion!=null&&last.get(owner,id).version!==opts.expectedVersion)
        bad('记录已变化，请重新核对');
      return row;
    }
    function retire(id,value){
      const opts=command(value,['sourceId']);
      if(opts.sourceId!=null&&!textOK(opts.sourceId,200))bad('无效的操作来源');
      return tx(()=>{
        const row=checked(id,opts);
        if(row.status==='superseded')return view(row);
        if(row.status!=='current')bad('只可停用现行记录');
        const t=now();
        supersede(row,null,t,opts.reason??'主人停用',editRef(owner,opts.sourceId));
        return view(find(id),t);
      });
    }
    function supersede(row,next,t,reason,ref,actor='owner'){
      // Different input files can point at the same normalized assertion.
      // Don't let a second copy reappear after retiring or correcting it.
      const original=typed(row.id);
      const same=api.records().filter(x=>x.id!==row.id&&x.id!==next&&x.kind===row.kind&&folded(x.text)===folded(row.text)&&
        (!original&&!typed(x.id)||original&&typed(x.id)?.body===original.body));
      for(const old of [row,...same]){
        replace(old.id,next,t);
        annotate.run(last.get(owner,old.id).version,actor,reason,ref);
      }
    }
    function markRestored(partition,id,t,reason){
      db.prepare("UPDATE qx_memories SET status='current' WHERE owner=? AND id=?").run(partition,id);
      const result=db.prepare("INSERT INTO qx_memory_changes(owner,id,action,at) VALUES(?,?,'restored',?)").run(partition,id,t);
      annotate.run(result.lastInsertRowid,'owner',reason,null);
    }
    function restore(id,value){
      const opts=command(value,['expiresAt']);
      return tx(()=>{
        const t=now(),old=checked(id,opts);
        if(stateOf(old,t)==='current')return view(old,t);
        if(!eligible(old,t))bad('存在新结论或来源未获确认，不可恢复');
        if(!within(old,t)){
          if(stamp(opts.expiresAt)==null||opts.expiresAt<=t)bad('过期记录须另设未来的有效期');
          // Reissue, never edit a historical expiry or silently extend its life.
          return revise(old,{...opts,text:old.text,reason:opts.reason??'主人重新确认有效期'},t,true);
        }
        if(opts.expiresAt!==undefined)bad('恢复原记录不能改写有效期');
        markRestored(owner,id,t,opts.reason??'主人恢复');
        return view(find(id),t);
      });
    }
    function revise(old,opts,t,renew=false){
      if(typeof opts.text!=='string'||!textOK(opts.text.replace(/[\r\n\t]/gu,' '),2000)||
        opts.sourceId!=null&&!textOK(opts.sourceId,200))bad('需要明确的本人修订');
      const expiry=opts.expiresAt??old.expiresAt;
      if(expiry!=null&&(stamp(expiry)==null||expiry<=t))bad('新结论不在有效期内');
      if(!renew&&stateOf(old,t)!=='current'){
        const step=last.get(owner,old.id),next=find(step.successor);
        if(next&&step.actor==='owner'&&stateOf(next,t)==='current'&&next.expiresAt===expiry&&
           folded(next.text)===folded(opts.text))return {...view(next,t),inserted:false};
        bad('原结论不再有效，请查阅最新版本');
      }
      if(!renew&&folded(old.text)===folded(opts.text)&&expiry===old.expiresAt)return {...view(old,t),inserted:false};
      const reason=opts.reason??'主人纠正';
      const ref=editRef(owner,opts.sourceId);
      const {item}=normalize({text:opts.text,kind:old.kind,id:'edit-'+digest([old.id,t,opts.text]),
        source:'主人修订',observedAt:new Date(t).toISOString(),expiresAt:expiry==null?null:new Date(expiry).toISOString(),
        status:'current',evidence:'owner-edit',supersedes:[old.id]},
        {scopeId:owner,file:'本人纠正',line:1});
      if(item.status!=='current')bad('未能核对修订');
      // Stable replay key is the record revision, not the wall clock of delivery.
      item.id='mem-'+digest([owner,old.id,last.get(owner,old.id).version,folded(item.text),expiry,ref]).slice(0,40);
      item.externalId='edit-'+item.id.slice(4);
      insert(item,old.batchId,t); // inherit the withdrawal boundary of the source
      const oldClaim=typed(old.id);
      if(oldClaim)annotateClaim.run(owner,item.id,oldClaim.source,oldClaim.body);
      annotate.run(last.get(owner,item.id).version,'owner',reason,ref);
      if(old.status==='current')supersede(old,item.id,t,reason,ref);
      else { // renewal of an already-retired version
        const step=db.prepare("INSERT INTO qx_memory_changes(owner,id,action,at,successor) VALUES(?,?,'superseded',?,?)")
          .run(owner,old.id,t,item.id);
        annotate.run(step.lastInsertRowid,'owner',reason,ref);
      }
      return {...view(find(item.id),t),inserted:true};
    }
    function correct(id,value){
      const opts=command(value,['text','sourceId','expiresAt']);
      return tx(()=>revise(checked(id,opts),opts,now()));
    }
    function contribute(producer,raw){
      if(producer==='recall'||producer==='semantic')return {decision:'read-only',inserted:false};
      if(!plain(raw)||!privateReference(raw,owner))bad('只接受本机私人来源');
      if(!types.has(producer))bad('未知记忆来源');
      const id=raw.id;
      if(!textOK(id,512))bad('缺少稳定事件编号');
      const key='receipt-'+digest([owner,producer,id]);
      const sig=digest([raw.kind??null,typeof raw.text==='string'?folded(raw.text):null,raw.memoryId??null]);
      return tx(()=>{
        const prior=linked.get(owner,key);
        if(prior){
          if(prior.signature!==sig)bad('同一事件内容冲突');
          return {receipt:key,inserted:false,decision:'reference'};
        }
        const target=raw.memoryId??null;
        if(target!==null&&!find(target))bad('找不到本账户中的原始记录');
        link.run(owner,key,producer,sig,target,now());
        return {receipt:key,decision:'reference',inserted:false};
      });
    }

    // Only claims actually created by a rewound owner message can block it.
    // A mention or link to an independently established fact is not a write.
    const rewindSource=sql("SELECT externalId,source,observedAt,createdAt FROM qx_memories WHERE owner=? AND id=?");
    const rewindCorrections=sql("SELECT c.successor FROM qx_memory_changes c JOIN qx_rulings r ON r.seq=c.seq WHERE c.owner=? AND r.ref=? AND r.actor='owner' AND c.successor IS NOT NULL");
    function chatRewindEffects(rows){
      return read(()=>{
        const captured=[];
        let active=false;
        for(const row of rows){
          if(row.role!=='user'||typeof row.external_message_id!=='string')continue;
          const source=ownerTurnId(row.session,row.external_message_id);
          const direct=linked.get(owner,'receipt-'+digest([owner,'owner-chat',source]))?.memoryId;
          const item=direct&&rewindSource.get(owner,direct);
          if(item?.externalId===source){
            if(view(find(direct))?.active)active=true;
            if(item.source==='主人私人聊天')captured.push(item.observedAt??item.createdAt);
          }
          for(const related of rewindCorrections.all(owner,editRef(owner,source)))
            if(view(find(related.successor))?.active)active=true;
        }
        return {active,captured};
      });
    }
    function layers({world,diary,continuity=[],archives=[],query=''}={}){
      return read(()=>{
        const t=now(),rows=records(),L0=[],hot=[],cold=[];
        const L4=arch.all(owner,t,t).map(x=>({...x,status:stateOf(x,t)}));
        const refs=list=>(Array.isArray(list)?list:[]).slice(0,64)
          .filter(x=>privateReference(x,owner)&&textOK(x.id,160)&&!x.id.startsWith('mem-'))
          .map(x=>({id:x.id,at:stamp(x.at??x.observedAt??x.ts),kind:'reference',evidence:'reference-only'}));
        const L2=refs(continuity).slice(-8);
        L4.push(...refs(continuity));
        L4.push(...refs(archives));
        const selected=new Map(query?choose(rows,query,{limit:5}).map((x,i)=>[x.id,2-i/10]):[]);
        for(const row of rows){
          if(stable(row.kind)){L0.push(row);continue;}
          const age=Math.max(0,t-(row.observedAt??row.createdAt))/DAY;
          const days=row.kind==='state'||row.kind==='commitment'?7:2;
          const relevant=selected.has(row.id);
          if(age>=days&&!relevant){cold.push(row);continue;}
          // Reheating is a projection, never evidence of higher confidence.
          hot.push({...row,heat:(selected.get(row.id)??0)+(row.kind==='commitment'?1:0)+Math.max(0,1-age/days)});
        }
        if(privateReference(world,owner)){
          for(const a of Array.isArray(world.activities)?world.activities:[]){
            if(a.source!=='owner'||a.kind!=='appointment'||!['scheduled','due'].includes(a.state)||
              !textOK(a.id,100)||!textOK(a.title,180)||stamp(a.dueAt)==null||!privateReference(a,owner))continue;
            if(a.dueAt>t+7*DAY)continue;
            hot.push({id:'world-'+a.id,kind:'commitment',text:a.title,dueAt:a.dueAt,state:a.state,version:a.rev,
              observedAt:stamp(a.createdAt),source:'World',sourceId:a.id,evidence:'plan',heat:5-(a.dueAt-t)/DAY/7});
          }
          for(const d of Array.isArray(world.diaries)?world.diaries:[]){
            if(d?.state==='active'&&textOK(d.date,10))cold.push({id:'world-diary-'+d.date,kind:'diary',
              source:'World',sourceId:d.date,observedAt:stamp(d.at),evidence:'review-only'});
          }
          for(const e of Array.isArray(world.events)?world.events:[]){
            if(textOK(e?.id,200))L4.push({id:'world-event-'+e.id,kind:'receipt',at:stamp(e.at),sourceId:e.id});
          }
        }
        if(diary?.status==='saved'&&textOK(diary.day,10)&&privateReference(diary,owner))
          cold.push({id:'diary-'+diary.day,kind:'diary',sourceId:diary.day,source:'本机日记',evidence:'review-only'});
        L0.sort((a,b)=>a.id.localeCompare(b.id));
        hot.sort((a,b)=>b.heat-a.heat||a.id.localeCompare(b.id));
        const L1=hot.slice(0,8);
        // Keep unused items available in the original ledger; never discard
        // them to fit a model's context. Archived text needs explicit search.
        const all=hot.slice(8).filter(x=>x.source!=='World').concat(cold);
        const L3=all.slice(0,32);
        return {L0:L0.slice(0,16),L1,L2,L3,L4:L4.slice(0,32),
          counts:{L0:L0.length,L1:L1.length,L2:L2.length,L3:all.length,L4:L4.length}};
      });
    }
    // The old note form emitted one exact JSONL batch. Match its tombstone, never use it as sharing provenance.
    function priorNoteWithdrawn(kind,text){
      const parse=value=>readSelection([{name:'私人手记.jsonl',
        text:JSON.stringify({kind,scope:'private',status:'current',text:value})+'\n'}],owner);
      const id=parse(text).items[0]?.id,old=id&&legacyNoteTombstone.get(owner,id);
      return old&&old.batchId==='batch-'+parse(old.text).fileDigest.slice(0,40);
    }
    function recordOwnerNote({kind,text}){
      if(!['history','preference','relationship','commitment'].includes(kind)||
        typeof text!=='string'||!textOK(text.replace(/[\r\n\t]/gu,' '),512))bad('无效的桌面手记');
      return tx(()=>{
        const key=folded(text);
        for(const row of notes.iterate(owner,kind)){
          if(folded(row.text)!==key)continue;
          if(row.withdrawnAt!=null)return {inserted:false,active:false,withdrawn:true};
          return {...view(find(row.id)),inserted:false};
        }
        if(priorNoteWithdrawn(kind,text))return {inserted:false,active:false,withdrawn:true};
        const row=writeOwnerNote({id:randomUUID(),kind,text,source:'主人手记',evidence:'owner-statement'});
        return {...view(find(row.id)),inserted:row.inserted};
      });
    }
    function searchOwnerNotes(query,limit){
      return read(()=>{
        const key=folded(query),t=now(),matches=[];
        for(const row of notes.iterate(owner,'history')){
          if(row.withdrawnAt!=null||stateOf(row,t)!=='current'||!folded(row.text).includes(key))continue;
          matches.push(view(find(row.id),t));
          if(matches.length>=limit)break;
        }
        return matches;
      });
    }
    const noteRows=sql('SELECT m.*, (SELECT count(*) FROM qx_memory_changes c WHERE c.owner=m.owner AND c.id=m.id) AS rev'+visible+'ORDER BY m.createdAt DESC,m.id');
    function sessionNotes(session,archive=[]){
      const t=now(),rows=noteRows.all(sessionPartition(owner,session));
      const selected=new Set(rows.map(r=>r.externalId));
      const notes=rows.map(r=>({
        id:r.id,rev:r.rev,kind:'private',scopeId:session,persona:'qx',project:'',archiveId:r.externalId,
        text:r.text,origin:r.source,importance:Number(r.evidence.split(':')[1]),updatedAt:r.observedAt,expiresAt:r.expiresAt,
        state:!within(r,t)?'expired':r.status==='current'?'approved':r.status==='superseded'?'forgotten':r.status,
      }));
      for(const r of archive){
        if(r.scopeId!==session||r.persona!=='qx'||r.kind!=='private'||selected.has(r.id))continue;
        const expired=r.expiresAt!=null&&r.expiresAt<=t;
        notes.push({...r,archive:true,state:expired?'expired':r.state==='approved'?'archived':r.state});
      }
      return notes;
    }
    function sessionNoteHistory(session,rows,archive,privateRoute){
      const notes=sessionNotes(session,archive);
      const active=privateRoute?notes.filter(r=>r.state==='approved'):[];
      const visible=new Set(active.map(r=>r.id));
      const activeArchives=new Set(active.map(r=>r.archiveId));
      // Unlinked old replies can only match the original or a known fixed-size excerpt.
      const known=[
        ...archive.filter(r=>['approved','forgotten'].includes(r.state)&&!activeArchives.has(r.id)),
        ...notes.filter(r=>!r.archive&&['approved','forgotten','expired'].includes(r.state)&&!visible.has(r.id))
      ];
      const long=new Set(),short=new Set();
      for(const {text} of known){
        const chars=[...text];
        if(chars.length<24){if(text)short.add(text);continue;}
        long.add(text);
        if(chars.length>230)long.add(chars.slice(0,230).join(''));
        if(chars.length>240)long.add(chars.slice(0,240).join(''));
      }
      const matches=retiredSubstrings(long),linked=linkedSessionNoteReplies(session,rows,id=>!visible.has(id));
      return rows.filter(row=>!linked.has(row)&&
        (!nativeNoteMessage(row,session)||row.role!=='assistant'||hasNoteSources(row)||typeof row.text!=='string'||
          !(short.size&&echoesShortNote(row.text,short))&&!matches(row.text)));
    }
    // Only a selected archive row enters the same ledger, scoped to the original web conversation.
    function editSessionNote(session,archive,v){
      const partition=sessionPartition(owner,session);
      const target=bind(partition).api;
      return tx(()=>{
        const notes=sessionNotes(session,archive);
        const duplicate=text=>notes.some(r=>!r.archive&&['candidate','approved'].includes(r.state)&&folded(r.text)===folded(text));
        function stage({text,origin,importance=3,id=randomUUID(),updatedAt,expiresAt}){
          if(typeof text!=='string'||!textOK(text.replace(/[\r\n\t]/gu,' '),1600)||!textOK(origin,160)||!integer(importance,1,5))bad('无效补记');
          if(duplicate(text))bad('这条补记已存在');
          return target.write({id,kind:'history',status:'candidate',text,source:origin,
            evidence:'session-note:'+importance,observedAt:updatedAt,expiresAt}).id;
        }
        if(v.action==='candidate'){stage({text:v.text,origin:v.origin,importance:v.importance});return;}
        const row=notes.find(r=>r.id===v.id);
        if(!row||row.rev!==v.rev)bad('补记已变更');
        if(v.action==='approve'&&['candidate','archived'].includes(row.state))target.review(row.archive?stage(row):row.id,true);
        else if(!row.archive&&row.state==='candidate'&&v.action==='reject')target.review(row.id,false);
        else if(!row.archive&&row.state==='approved'&&v.action==='forget')target.retire(row.id);
        else if(!row.archive&&row.state==='forgotten'&&v.action==='restore'&&!duplicate(row.text)){
          markRestored(partition,row.id,now(),'主人重新启用补记');
        }else bad('无效的补记操作');
      });
    }
    const {write:_rawWrite,...stock}=api;
    function status(){
      return read(()=>{
        const state=api.status(),reviewing=records({includeCandidates:true}).filter(x=>x.unverified||x.unlocated||x.conflict);
        return {...state,active:records().length,candidates:[...reviewing,...state.candidates
          .filter(row=>typed(row.id)?.state!=='withdrawn')].slice(0,50),
          counts:{...state.counts,candidate:state.counts.candidate+reviewing.length}};
      });
    }
    const service=Object.freeze({...stock,time:timeOf,
      preflightInheritance:files=>preflightInheritance(files,{existing:read(()=>records({history:true,includeCandidates:true}))}),
      retire,restore,correct,history,review,records,indexable,
      status,invalidated,layers,contribute,chatRewindEffects,retractWebSources,recordOwnerNote,searchOwnerNotes,
      hasLedger:()=>!!any.get(owner),
      hasSessionNotes:session=>!!any.get(sessionPartition(owner,session)),
      sessionRecords:session=>activeRecords(sessionPartition(owner,session)),sessionNotes,sessionNoteHistory,editSessionNote,
      current:id=>read(()=>{const row=view(find(id));return row?.active?row:null;}),
      recall:(query,options)=>choose(records(),query,{...options,now:now()}),
      search:(query,limit)=>read(()=>api.search(query,limit).filter(row=>typed(row.id)?.state!=='withdrawn').map(row=>view(row))),
    });
    bindings.set(service,Object.freeze({owner,db,tx,read,stage,openSource,semanticQueue,semanticStatus,semanticTargets,
      applySemantics,retract,evictQQ,clearSemanticQQ,isLegacySource,latestPendingAt,pendingTargets,originalIds}));
    return service;
  }});
}
