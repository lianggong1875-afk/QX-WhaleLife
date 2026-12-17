// Disposable semantic index. Authoritative memory and scope decisions stay in
// the private ledger. No transcript, source path, or provider response is stored.
import {createHash, randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {closeSync, lstatSync, mkdirSync, openSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {normalizeVector,vectorCosine} from '../memory-v07/providers.mjs';
import {matchesClaim} from '../migration/recall.mjs';

export const CLOUD_DEFAULTS = Object.freeze({
  enabled:false, baseUrl:'https://api.siliconflow.cn/v1',
  embeddingModel:'Qwen/Qwen3-Embedding-8B', rerankModel:'Qwen/Qwen3-Reranker-8B',
  dimensions:4096, rerank:true, autoSync:true, syncMinutes:30, dailyLimit:100, fullChunks:true,
});
const appId = 0x51584353;
const digest = (...values) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const integer = (x,min,max) => Number.isSafeInteger(x) && x >= min && x <= max;
const day = time => Math.floor(time / 86400000);
const errors = Object.freeze({
  limit:'今天的语义请求额度已用完，暂用本地检索。',
  unavailable:'服务无响应或返回格式不符，暂用本地检索。',
  uncertain:'部分向量请求结果不明，手动重试可能重复计费。',
  denied:'语义服务已暂停，本地记忆仍然有效。',
  credentials:'无法在当前系统账户下读取密钥，请重新配置。',
  rerank:'重排未及时完成，只保留高相似度结果。',
  rejected:'服务拒绝了请求，请检查地址、密钥、模型和额度。',
});
const errorCode = error => Object.hasOwn(errors,error?.message) ? error.message : 'unavailable';

function validated(input, previous, hasOldSecret) {
  const cfg = {};
  for (const key of Object.keys(CLOUD_DEFAULTS)) cfg[key] = input[key] ?? previous[key];
  cfg.fullChunks=cfg.fullChunks===true;
  if (![cfg.enabled,cfg.rerank,cfg.autoSync].every(v => typeof v === 'boolean') ||
      !integer(cfg.syncMinutes,1,10080) || !integer(cfg.dimensions,1,8192) ||
      !integer(cfg.dailyLimit,0,100000) ||
      ![cfg.embeddingModel,cfg.rerankModel].every(x =>
        typeof x === 'string' && /^[A-Za-z0-9_][A-Za-z0-9/:._-]{0,159}$/u.test(x)))
    throw Error('请检查模型名称、向量维度、同步间隔和每日预算。');
  let url;
  try {
    if (typeof cfg.baseUrl !== 'string' || cfg.baseUrl.length > 1024 || /[\s\\?#]/u.test(cfg.baseUrl)) throw Error();
    url = new URL(cfg.baseUrl);
    if (url.username || url.password || !/^[A-Za-z0-9/._~-]*$/u.test(url.pathname) ||
        (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port)))
      throw Error();
  } catch {throw Error('请填写 HTTPS 服务地址或本机环回地址，不要在网址中填写凭据。');}
  cfg.baseUrl = url.href.replace(/\/+$/u,'');
  if (input.apiKey != null && typeof input.apiKey !== 'string') throw Error('密钥格式无效。');
  const supplied = input.apiKey?.trim() || '';
  const keep = !supplied && hasOldSecret && previous.baseUrl === cfg.baseUrl;
  if ((supplied && !/^[!-~]{1,2048}$/u.test(supplied)) ||
      (cfg.enabled && url.protocol === 'https:' && !keep && !supplied) ||
      (hasOldSecret && previous.baseUrl !== cfg.baseUrl && !supplied))
    throw Error('新服务需要单独填写密钥，旧密钥不会转发。');
  if (/\b(?:sk-|ghp_|github_pat_)[A-Za-z0-9_-]{8,}/u.test([cfg.baseUrl,cfg.embeddingModel,cfg.rerankModel].join(' ')))
    throw Error('请只在密钥栏填写凭据。');
  return {cfg,supplied,keep};
}

// DPAPI CurrentUser. Secret bytes are piped, never placed in arguments, env,
// exception text, or a temporary file. Other OSes rely on file mode 0600.
function credential(bytes, encode) {
  if (!bytes?.length || process.platform !== 'win32') return Buffer.from(bytes || []);
  const script = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
    "$a=[Convert]::FromBase64String([Console]::In.ReadToEnd());" +
    "$b=[Security.Cryptography.ProtectedData]::" + (encode ? 'Protect' : 'Unprotect') +
    "($a,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);" +
    "[Console]::Out.Write([Convert]::ToBase64String($b))";
  const exe = join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const child = spawnSync(exe,['-NoProfile','-NonInteractive','-Command',script],{
    input:Buffer.from(bytes).toString('base64'),windowsHide:true,timeout:10000,maxBuffer:32768,
  });
  if (child.status !== 0 || !child.stdout?.length) throw Error('credentials');
  const result = Buffer.from(child.stdout.toString('ascii').trim(),'base64');
  if (!result.length) throw Error('credentials');
  return result;
}

function database(dir) {
  if (!isAbsolute(dir)) throw Error('private-directory-required');
  mkdirSync(dir,{recursive:true,mode:0o700});
  const file = join(dir,'qx-semantic.sqlite');
  if (!lstatSync(dir).isDirectory()) throw Error('private-directory-required');
  try {closeSync(openSync(file,'wx',0o600));} catch (e) {if (e.code !== 'EEXIST') throw e;}
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || (process.platform !== 'win32' && (info.mode & 0o077)))
    throw Error('unsafe-semantic-file');
  for (const suffix of ['-journal','-wal','-shm']) {
    const extra=lstatSync(file+suffix,{throwIfNoEntry:false});
    if (extra && (!extra.isFile() || extra.nlink!==1)) throw Error('unsafe-semantic-journal');
  }
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=2500; PRAGMA secure_delete=ON; BEGIN IMMEDIATE');
    const id = db.prepare('PRAGMA application_id').get().application_id;
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (id === appId ? version !== 1 : id || version || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())
      throw Error('unknown-semantic-file');
    db.exec(`PRAGMA application_id=${appId}; PRAGMA user_version=1;
      CREATE TABLE IF NOT EXISTS settings (
        scope TEXT PRIMARY KEY, generation TEXT NOT NULL, cfg TEXT NOT NULL, secret BLOB NOT NULL,
        synced INTEGER, lastError TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS attempts (
        scope TEXT NOT NULL, day INTEGER NOT NULL, count INTEGER NOT NULL,
        PRIMARY KEY(scope,day)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS vectors (
        scope TEXT NOT NULL, fingerprint TEXT NOT NULL, data BLOB,
        pendingSince INTEGER, ticket TEXT,
        PRIMARY KEY(scope,fingerprint)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS vector_sources (
        scope TEXT NOT NULL, source TEXT NOT NULL, part INTEGER NOT NULL,
        version INTEGER NOT NULL, locator TEXT NOT NULL, fingerprint TEXT NOT NULL,
        PRIMARY KEY(scope,source,part)
      ) STRICT, WITHOUT ROWID;
      COMMIT`);
  } catch (error) {db.close();throw error;}
  return db;
}

async function jsonResponse(res) {
  const max = 3*1024*1024;
  if (!res.ok || !res.body || Number(res.headers.get('content-length')) > max ||
      !res.headers.get('content-type')?.toLowerCase().includes('application/json')) {
    await res.body?.cancel();
    throw Error(res.status >= 400 && res.status < 500 ? 'rejected' : 'unavailable');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > max) throw Error('unavailable');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function embeddingPayload(cfg, input) {
  const payload = {model:cfg.embeddingModel, input, encoding_format:'float'};
  // SiliconFlow supports dimensions for Qwen3, not all OpenAI-like providers.
  if (/^Qwen\/Qwen3-Embedding-/u.test(cfg.embeddingModel)) payload.dimensions = cfg.dimensions;
  return payload;
}
function embeddings(result, count, dimensions) {
  if (!Array.isArray(result?.data) || result.data.length !== count) throw Error('unavailable');
  const ordered = [];
  for (const {index,embedding} of result.data) {
    if (!integer(index,0,count-1) || ordered[index]) throw Error('unavailable');
    ordered[index] = normalizeVector(embedding,dimensions);
  }
  return ordered;
}
function vectorBytes(values) {
  const bytes=Buffer.alloc(values.length * 4);
  for(let i=0;i<values.length;i++) bytes.writeFloatLE(values[i],i*4);
  return bytes;
}
const unsafeText = /(?:https?:\/\/[^\s/:@]+:[^\s/]+@|(?:\b(?:authorization|api[-_ ]?key|access[-_ ]?token|password|cookie|secret|token)|密钥|密码|令牌)\s*["']?\s*[:：=]|\b(?:sk-|ghp_|github_pat_)[\w-]{10,}|\bbearer\s+\S{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/iu;

// Keep the original digest for each embedding. Multiple source revisions or
// chunks may point to it; those references are not themselves evidence.
const blockSize=4000;
const refKey=(source,part)=>source+':'+part;
function catalogue(scope,cfg,rows,time) {
  const sid=digest(scope), blocks=new Map(), refs=new Map(), withdrawn=new Set(), retired=new Set();
  let eligible=0,excluded=0,limited=0,unlocated=0;
  for(const row of rows) {
    if(!row || row.scope!==undefined&&row.scope!==scope || row.owner!==undefined&&row.owner!==scope)continue;
    const source=digest(sid,row.id);
    const gone=row.withdrawn || row.withdrawnAt!=null || row.tombstoned;
    if(gone)withdrawn.add(source);
    const version=row.version===undefined?row.rev??1:row.version;
    const invalid=!Number.isSafeInteger(version)||version<1||row.unlocated;
    if(invalid)unlocated++;
    const omit=gone||invalid||row.kind==='identity'||row.supersededBy||
      row.status!==undefined&&row.status!=='current'||row.observedAt>time||
      row.expiresAt!=null&&!(Number.isFinite(row.expiresAt)?row.expiresAt>time:Date.parse(row.expiresAt)>time)||
      typeof row.id!=='string'||!row.id||typeof row.text!=='string'||!row.text.trim()||unsafeText.test(row.text);
    if(omit){excluded++;if(!gone||!row.text)continue;}
    const chars=row.text.length>blockSize?[...row.text]:null;
    const parts=chars?Math.ceil(chars.length/blockSize):1;
    const locator=digest(row.batchId,row.sourceId,row.file,row.line);
    if(!omit){eligible++;if(parts>1&&!cfg.fullChunks)limited++;}
    for(let part=0;part<(cfg.fullChunks?parts:1);part++){
      const text=chars?chars.slice(part*blockSize,(part+1)*blockSize).join(''):row.text;
      if(!text.trim())continue;
      const fingerprint=digest(sid,cfg.baseUrl,cfg.embeddingModel,cfg.dimensions,text);
      if(gone){retired.add(fingerprint);continue;}
      const ref={source,version,locator,part,fingerprint};
      refs.set(refKey(source,part),ref);
      let block=blocks.get(fingerprint);
      if(!block)blocks.set(fingerprint,block={id:row.id,text,fingerprint,version,part,refs:[]});
      block.refs.push(ref);
    }
  }
  return {sid,blocks,refs,withdrawn,retired,eligible,excluded,limited,unlocated};
}

// A single diff drives the settings view, the offline audit and incremental sync.
function compareIndex(db,catalogue,cfg,time,{samples=false,verify=true}={}) {
  const {sid,blocks,refs,withdrawn,retired,eligible,excluded,limited,unlocated}=catalogue;
  const ready=new Set(),known=new Set(),matched=new Set(),prune=new Set(),unlink=[],link=[];
  const counts={eligible,excluded,limited,unlocated,parts:refs.size,unique:blocks.size,
    missing:0,pending:0,uncertain:0,invalid:0,orphan:0,withdrawn:0,staleVersion:0,
    sourceChanged:0,dangling:0,unbound:0};
  const examples={},salt=samples?randomUUID():null;
  function mark(kind,tag){
    counts[kind]++;
    if(samples && counts[kind]<=5)(examples[kind]??=[]).push(digest(salt,tag).slice(0,12));
  }
  const select=verify?'data':'length(data) AS bytes';
  for(const row of db.prepare('SELECT fingerprint,pendingSince,'+select+' FROM vectors WHERE scope=?').iterate(sid)){
    const key=row.fingerprint;
    if(!blocks.has(key)){
      mark(retired.has(key)?'withdrawn':'orphan',key);
      prune.add(key);
      continue;
    }
    if((verify?row.data:row.bytes)!=null){
      if(verify?vectorCosine(row.data,null,cfg.dimensions)<0:row.bytes!==4*cfg.dimensions){
        mark('invalid',key);
        prune.add(key);
        continue;
      }
      ready.add(key);
    }else mark(!row.pendingSince||row.pendingSince+35000<time?'uncertain':'pending',key);
    known.add(key);
  }
  for(const key of blocks.keys())if(!known.has(key)&&!prune.has(key))mark('missing',key);
  if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='vector_sources'").get()){
    for(const old of db.prepare('SELECT * FROM vector_sources WHERE scope=?').iterate(sid)){
      const key=refKey(old.source,old.part), current=refs.get(key);
      if(!current){
        if(withdrawn.has(old.source)){
          if(blocks.has(old.fingerprint))mark('withdrawn',key);
        }else mark('dangling',key);
      }else if(!known.has(old.fingerprint)&&old.fingerprint===current.fingerprint)mark('dangling',key);
      else{
        const changed=old.locator!==current.locator||old.fingerprint!==current.fingerprint;
        if(changed)mark('sourceChanged',key);
        if(old.version!==current.version)mark('staleVersion',key);
        if(!changed&&old.version===current.version){matched.add(key);continue;}
      }
      unlink.push(old);
    }
  }
  for(const [key,ref] of refs)if(known.has(ref.fingerprint)&&!matched.has(key)){
    mark('unbound',key);
    link.push(ref);
  }
  const indexed=ready.size,remaining=blocks.size-indexed;
  return {known,prune,unlink,link,summary:{indexed,remaining,uncertain:counts.uncertain,coverage:counts,...(samples?{examples}:{})}};
}

export function auditCloudIndex(db,scope,rows,time=Date.now()){
  if(db.prepare('PRAGMA application_id').get().application_id!==appId||db.prepare('PRAGMA user_version').get().user_version!==1)
    throw Error('unknown-semantic-file');
  const record=db.prepare('SELECT cfg,synced,lastError FROM settings WHERE scope=?').get(digest(scope));
  const cfg=record?JSON.parse(record.cfg):CLOUD_DEFAULTS;
  const usedToday=db.prepare('SELECT count FROM attempts WHERE scope=? AND day=?').get(digest(scope),day(time))?.count??0;
  return {enabled:cfg.enabled===true,autoSync:cfg.autoSync===true,fullChunks:cfg.fullChunks===true,
    dailyLimit:integer(cfg.dailyLimit,0,100000)?cfg.dailyLimit:null,usedToday,
    lastSyncAt:Number.isSafeInteger(record?.synced)?record.synced:null,
    failed:!!record?.lastError,...compareIndex(db,catalogue(scope,cfg,rows,time),cfg,time,{samples:true}).summary};
}
const sameSource=(a,b)=>a?.id===b.id&&a.version===b.version&&a.part===b.part;
export function semanticExcerpt(text,hit,limit){
  const offset=(hit?.part??0)*blockSize;
  const points=[...text];
  let excerpt=points.slice(offset,offset+limit).join('');
  // Lexical session notes use the exact historical prefix for reply attribution and withdrawal.
  if(hit&&offset+limit<points.length){
    // A clipped qualification can reverse a fact. Label a partial quote instead.
    const complete=excerpt.match(/^[\s\S]*[。！？!?；;\n]/u);
    excerpt=complete?complete[0]:excerpt+'…（节选，后文未展开）';
  }
  return (offset?'…':'')+excerpt;
}

const subjects={owner:'千夏',persona:'千星',joint:'千夏与千星','third-party':'第三方'};
const worlds={real:'现实',virtual:'虚拟生活或游戏',dream:'梦境',creative:'创作'};
const historicalStates={expired:'已过期',superseded:'已替代或失效',candidate:'待核对，不是事实'};
export function recallValue(row,{overview=false,hit,max=230,originals=false,originalIds=row.originalIds,pendingAt}={}){
  const {claim,status}=row;
  const long=claim&&[...row.text].length>max;
  return {
    类别:overview?'已生效的历史记忆选摘':row.kind,
    状态:status==='current'||status===undefined
      ?row.kind==='commitment'?'截至这条记录仍是计划或约定，非完成事实':'截至这条记录仍保留'
      :row.reason==='对话中取消'?'已取消':historicalStates[status]??'非当前',
    ...(claim?{主体:subjects[claim.subject],环境:worlds[claim.world],依据:row.sourceEvicted?'原文按留存规则移除':claim.certainty==='uncertain'?'有原话但未确定':'有原始依据'}:
      {依据:'旧档或手记，未结构化主体'}),
    ...(claim&&{源号:claim.evidenceIds.map(id=>id.slice(-12)),...(originals&&originalIds?.length&&{原话引用:originalIds})}),
    ...(Number.isFinite(row.observedAt)?{记录时间:new Date(row.observedAt).toISOString()}:{}),
    ...(status==='current'&&pendingAt>(row.observedAt??row.createdAt)?{待核:'后来同题的原话尚待核对'}:{}),
    ...(long?{条目:row.id,记忆:'全文较长；用本条编号查正文。'}:{记忆:semanticExcerpt(row.text,hit,max)}),
  };
}

// The diagnostic uses the same selection, length gate and quotation as the plugin.
export function appendRecallItems(items,rows,{overview,mode,max,originals,pendingTargets,semanticHits=new Map(),stats}={}){
  const seen=new Set();
  const maxPoints=mode==='ambient'?410:720;
  if(stats){stats.added=0;stats.duplicate=0;stats.trimmed=0;}
  for(const row of rows){
    if(seen.has(row.id)){if(stats)stats.duplicate++;continue;}
    const value=recallValue(row,{overview,max,originals,pendingAt:pendingTargets?.get(row.id),hit:semanticHits.get(row.id)});
    if([...JSON.stringify([...items.map(i=>i.value),value])].length>maxPoints){if(stats)stats.trimmed++;continue;}
    seen.add(row.id);
    items.push({value,id:row.id,kind:row.kind,source:String(row.source??'').slice(0,200),
      file:row.file,line:row.line,path:semanticHits.has(row.id)?'semantic':'local'});
    if(stats)stats.added++;
  }
  return items;
}

/**
 * All inputs except configure() and search text come from the private host.
 * readRecords is a synchronous AUTHORITATIVE snapshot, NOT an upload array.
 * The host's one scheduler calls sync() when status().due or on new memories.
 */
export function openCloudMemory({dir,scope,readRecords,allow=()=>true,now=Date.now,fetchImpl=globalThis.fetch,timeoutMs=8000}) {
  if (typeof scope !== 'string' || !scope.trim() || typeof readRecords !== 'function' ||
      typeof allow !== 'function' || !integer(timeoutMs,50,30000)) throw Error('invalid-semantic-binding');
  const sid = digest(scope), db = database(dir);
  let controller = new AbortController(), closed = false, keyCache, job;
  const lookups = new Map();
  const configRow = db.prepare('SELECT * FROM settings WHERE scope=?');
  const running = db.prepare('SELECT generation FROM settings WHERE scope=?');
  const used = db.prepare('SELECT count FROM attempts WHERE scope=? AND day=?');
  const bindSource=db.prepare('INSERT OR REPLACE INTO vector_sources VALUES(?,?,?,?,?,?)');
  const bind=({source,part,version,locator,fingerprint})=>bindSource.run(sid,source,part,version,locator,fingerprint);
  const unlink=db.prepare('DELETE FROM vector_sources WHERE scope=? AND source=? AND part=?');
  const retryable=db.prepare('SELECT fingerprint FROM vectors WHERE scope=? AND data IS NULL AND (pendingSince IS NULL OR pendingSince<?)');
  const hasVectors=db.prepare('SELECT fingerprint FROM vectors WHERE scope=? AND data IS NOT NULL');
  const prune = db.prepare('DELETE FROM vectors WHERE scope=? AND fingerprint=?');
  const claim = db.prepare('INSERT OR IGNORE INTO vectors(scope,fingerprint,pendingSince,ticket) VALUES(?,?,?,?)');
  const store = db.prepare('UPDATE vectors SET data=?,pendingSince=NULL,ticket=NULL WHERE scope=? AND fingerprint=? AND ticket=?');
  const fail = db.prepare('UPDATE vectors SET pendingSince=0 WHERE scope=? AND ticket=?');
  const spend = db.prepare('INSERT INTO attempts VALUES(?,?,1) ON CONFLICT(scope,day) DO UPDATE SET count=count+1');
  const update = db.prepare('UPDATE settings SET lastError=?,synced=COALESCE(?,synced) WHERE scope=? AND generation=?');
  const vectors = db.prepare('SELECT fingerprint,data FROM vectors WHERE scope=? AND data IS NOT NULL');
  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {const result = fn();db.exec('COMMIT');return result;}
    catch (e) {db.exec('ROLLBACK');throw e;}
  }
  function config() {
    const row = configRow.get(sid);
    return row ? {...row,cfg:JSON.parse(row.cfg)} : {cfg:CLOUD_DEFAULTS};
  }
  function enabled(auto=false) {
    if(closed)return false;
    const {cfg}=config();
    return cfg.enabled&&(!auto||cfg.autoSync)&&allow(scope)===true;
  }
  function current(c) {
    return !closed && c.cfg.enabled && running.get(sid)?.generation === c.generation && allow(scope) === true;
  }
  function rotate() {
    keyCache = null;
    const old = controller;
    controller = new AbortController();
    lookups.clear();job=null;
    old.abort();
  }
  function write(cfg,secret,previous,clear,knownKey) {
    const generation=randomUUID();
    tx(()=>{
      if (running.get(sid)?.generation !== previous.generation) throw Error('配置已更改，请刷新。');
      db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?,?,?,NULL,NULL)')
        .run(sid,generation,JSON.stringify(cfg),secret);
      if(clear){
        db.prepare('DELETE FROM vectors WHERE scope=?').run(sid);
        db.prepare('DELETE FROM vector_sources WHERE scope=?').run(sid);
      }
    });
    rotate();
    if (cfg.enabled && knownKey) keyCache={generation,key:knownKey};
    return status();
  }
  function configure(input) {
    const previous=config(), {cfg,supplied,keep}=validated(input,previous.cfg,previous.secret?.length);
    const knownKey=supplied || (keep && keyCache?.generation===previous.generation ? keyCache?.key : null);
    if(knownKey?.length>=8 && JSON.stringify(cfg).includes(JSON.stringify(knownKey).slice(1,-1)))
      throw Error('请只在密钥栏填写凭据。');
    const secret=keep ? previous.secret : credential(Buffer.from(supplied),true);
    return write(cfg,secret,previous,['baseUrl','embeddingModel','dimensions'].some(key=>cfg[key]!==previous.cfg[key]),knownKey);
  }
  function revoke() {
    const previous=config();
    return write({...previous.cfg,enabled:false},Buffer.alloc(0),previous,true);
  }
  const records=(c,criteria)=>catalogue(scope,c.cfg,
    criteria?readRecords().filter(row=>row&&matchesClaim(row,criteria)):readRecords(),now()).blocks;
  function status({verify=true}={}) {
    const c=config(),time=now(),snapshot=catalogue(scope,c.cfg,readRecords(),time);
    const diff=compareIndex(db,snapshot,c.cfg,time,{verify});
    const usedToday=used.get(sid,day(time))?.count??0;
    const changed=diff.summary.coverage.missing||diff.prune.size||diff.link.length||diff.unlink.length;
    const next=c.cfg.enabled && c.cfg.autoSync ?
      (!c.synced || (changed && !c.lastError) ? 0 : c.synced+c.cfg.syncMinutes*60000) : null;
    return {...c.cfg,revision:c.generation??0,hasKey:!!c.secret?.length,usedToday,...diff.summary,lastErrorCode:c.lastError??null,
      lastSyncAt:c.synced??null,nextSyncAt:next,due:next!==null && next<=time && usedToday<c.cfg.dailyLimit && current(c),
      lastError:errors[c.lastError]??(diff.summary.uncertain ? errors.uncertain : null)};
  }
  function auth(c) {
    if(!c.secret?.length) return {};
    if(keyCache?.generation!==c.generation) keyCache={generation:c.generation,key:credential(c.secret,false).toString('utf8')};
    if(!/^[!-~]{1,2048}$/u.test(keyCache.key)) throw Error('credentials');
    return {Authorization:'Bearer '+keyCache.key};
  }
  async function request(c,endpoint,payload,signal,prepare=()=>true) {
    signal.throwIfAborted();
    const headers={'Content-Type':'application/json',Accept:'application/json',...auth(c)};
    const body=JSON.stringify(payload);
    if(keyCache?.generation===c.generation && keyCache.key.length>=8 && body.includes(JSON.stringify(keyCache.key).slice(1,-1)))
      throw Error('denied');
    const reserved=tx(()=>{
      if(!current(c)) throw Error('denied');
      const d=day(now());
      if((used.get(sid,d)?.count??0)>=c.cfg.dailyLimit) throw Error('limit');
      if(!prepare()) return false;
      spend.run(sid,d);
      db.prepare('DELETE FROM attempts WHERE scope=? AND day<?').run(sid,d-30);
      return true;
    });
    if(!reserved) return null;
    const res = await fetchImpl(c.cfg.baseUrl+'/'+endpoint,{method:'POST',headers,
      body,signal:AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]),
      redirect:'error',credentials:'omit',cache:'no-store'});
    const result=await jsonResponse(res);
    signal.throwIfAborted();
    if(!current(c)) throw Error('denied');
    return result;
  }
  function rememberError(c,err,syncTime=null) {
    if(!closed) update.run(err,syncTime,sid,c.generation);
  }
  async function index(c,signal,manual) {
    if(!current(c)) return {indexed:0,remaining:0,disabled:true};
    let added=0, problem=null;
    try {
      // One claim per content digest, persisted BEFORE provider I/O. An
      // interrupted batch is not silently paid for twice on the next wake.
      const snapshot=catalogue(scope,c.cfg,readRecords(),now());
      const queue=tx(()=>{
        if(!current(c)) throw Error('denied');
        const diff=compareIndex(db,snapshot,c.cfg,now());
        for(const {source,part} of diff.unlink)unlink.run(sid,source,part);
        for(const key of diff.prune)prune.run(sid,key);
        for(const ref of diff.link)bind(ref);
        if(manual && diff.summary.uncertain){
          for(const {fingerprint} of retryable.all(sid,now()-35000)){
            prune.run(sid,fingerprint);
            diff.known.delete(fingerprint);
          }
        }
        return [...snapshot.blocks.values()].filter(row=>!diff.known.has(row.fingerprint));
      });
      while(queue.length) {
        signal.throwIfAborted();
        if(!current(c)) throw Error('denied');
        const fresh=records(c), batch=[];
        let chars=0;
        while(queue.length && batch.length<8 && chars+queue[0].text.length<=16000) {
          const row=queue.shift();
          const currentBlock=fresh.get(row.fingerprint);
          if(currentBlock) {batch.push(currentBlock);chars+=currentBlock.text.length;}
        }
        if(!batch.length) continue;
        const ticket=randomUUID();
        try {
          const response=await request(c,'embeddings',embeddingPayload(c.cfg,batch.map(r=>r.text)),signal,()=>{
            for(const row of batch){
              if(!claim.run(sid,row.fingerprint,now(),ticket).changes) throw Error('denied');
              row.refs.forEach(bind);
            }
            return true;
          });
          const values=embeddings(response,batch.length,c.cfg.dimensions);
          const live=records(c);
          tx(()=>{
            if(!current(c)) throw Error('denied');
            for(const [i,row] of batch.entries()) {
              if(!live.has(row.fingerprint)){
                const removed=db.prepare('DELETE FROM vectors WHERE scope=? AND fingerprint=? AND ticket=?').run(sid,row.fingerprint,ticket);
                if(removed.changes) db.prepare('DELETE FROM vector_sources WHERE scope=? AND fingerprint=?').run(sid,row.fingerprint);
              }
              else if(store.run(vectorBytes(values[i]),sid,row.fingerprint,ticket).changes) added++;
            }
          });
        } catch(e) {
          if(!closed) fail.run(sid,ticket);
          throw e;
        }
      }
    } catch(e) {problem=errorCode(e);}
    if(!current(c)) return {indexed:0,remaining:0,disabled:true};
    rememberError(c,problem,now());
    const result=status();
    return {indexed:result.indexed,added,remaining:result.remaining,uncertain:result.uncertain,lastError:result.lastError};
  }
  function sync({signal,manual=false}={}) {
    if(job) return job;
    const combined=AbortSignal.any([controller.signal,...(signal?[signal]:[])]);
    const promise=index(config(),combined,manual===true).finally(()=>{if(job===promise) job=null;});
    job=promise;
    return promise;
  }
  async function lookup(c,text,signal,limit,deadlineAt,criteria,report={}) {
    if(!current(c)||(used.get(sid,day(now()))?.count??0)>=c.cfg.dailyLimit){report.semantic='skipped';return [];}
    try {
      const before=records(c,criteria);
      if(!before.size || !hasVectors.all(sid).some(v=>before.has(v.fingerprint))){report.semantic='skipped';return [];}
      report.semantic='attempted';
      const response=await request(c,'embeddings',embeddingPayload(c.cfg,[text]),signal);
      const [query]=embeddings(response,1,c.cfg.dimensions);
      report.semantic='used';
      const live=records(c,criteria), hits=[];
      for(const {fingerprint,data} of vectors.iterate(sid)) {
        const row=live.get(fingerprint);
        if(!row || !sameSource(before.get(fingerprint),row)) continue;
        const score=vectorCosine(data,query);
        if(score>=0.40) hits.push({...row,score});
      }
      hits.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
      const seenIds=new Set();
      let ordered=hits.filter(x=>!seenIds.has(x.id)&&seenIds.add(x.id)).slice(0,8),warning=null;
      if(c.cfg.rerank && ordered.length) {
        const documents=ordered.map(row=>[...row.text].slice(0,2000).join(''));
        // deadlineAt is the host's soft limit; the outer abort always wins.
        // Do not spend a second request when too little useful time remains.
        const available=Math.floor(Math.min(timeoutMs, deadlineAt-Date.now()));
        let result;
        if(available>=55) {
          const stop=AbortSignal.any([signal,AbortSignal.timeout(available)]);
          let onAbort;
          try {
            const abort=new Promise((_,reject)=>{
              onAbort=()=>reject(Error('unavailable'));
              if(stop.aborted)onAbort();else stop.addEventListener('abort',onAbort,{once:true});
            });
            result=await Promise.race([request(c,'rerank',{model:c.cfg.rerankModel,query:text,documents,
              return_documents:false,top_n:documents.length},stop),abort]);
          } catch(e) {
            // A revoked grant, caller cancellation or unavailable credential is
            // not a basis for a fallback. No model call is ever retried here.
            if(signal.aborted || !current(c) || ['denied','credentials'].includes(e?.message))throw e;
            warning=e?.message==='limit'?'limit':'rerank';
            report.rerank=stop.aborted && stop.reason?.name==='TimeoutError' ? 'timeout' : 'failed';
          } finally {stop.removeEventListener('abort',onAbort);}
        } else {warning='rerank';report.rerank='skipped';}
        if(warning) ordered=ordered.filter(x=>x.score>=0.65);
        else {
          if(!Array.isArray(result?.results) || !result.results.length || result.results.length>documents.length)
            throw Error('unavailable');
          const seen=new Set();
          ordered=result.results.map(({index,relevance_score:score})=>{
            if(!integer(index,0,documents.length-1) || seen.has(index) || !Number.isFinite(score))
              throw Error('unavailable');
            seen.add(index);return {...ordered[index],score};
          }).filter(x=>x.score>=0.25).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
          report.rerank='used';
        }
      }
      signal.throwIfAborted();
      if(!current(c)) return [];
      const latest=records(c,criteria);
      rememberError(c,warning);
      return ordered.filter(x=>sameSource(latest.get(x.fingerprint),x)).slice(0,limit)
        .map(({id,score,part})=>part?{id,score,part}:{id,score});
    } catch(e) {
      const code=errorCode(e);
      report.semantic=code==='limit'||code==='denied'?'skipped':'failed';
      rememberError(c,code);return [];
    }
  }
  function search(text,{signal,limit=4,deadlineAt=Infinity,criteria={},report={}}={}) {
    if(signal?.aborted || !(deadlineAt===Infinity || (Number.isFinite(deadlineAt)&&deadlineAt>Date.now())) ||
       typeof text!=='string' || !text.trim() || text.length>8000 || unsafeText.test(text) || !integer(limit,1,8))
      {report.semantic='skipped';return Promise.resolve([]);}
    const c=config(), hash=digest(c.generation,text,limit,criteria.subject,criteria.world,criteria.certainty);
    if(lookups.has(hash))return lookups.get(hash).promise.then(rows=>{
      Object.assign(report,lookups.get(hash)?.report??{});return signal?.aborted||!current(c)?[]:rows;
    });
    const combined=AbortSignal.any([controller.signal,...(signal?[signal]:[])]);
    const outcome={};let entry;
    const promise=lookup(c,text,combined,limit,deadlineAt,criteria,outcome).finally(()=>{if(lookups.get(hash)===entry) lookups.delete(hash);});
    entry={promise,report:outcome};lookups.set(hash,entry);
    return promise.then(rows=>{Object.assign(report,outcome);return rows;});
  }
  function close() {if(!closed){closed=true;rotate();db.close();}}
  // Never put the first Windows DPAPI process on the host's 500ms recall path.
  if(process.platform==='win32') {
    const loaded=config();
    if(loaded.cfg.enabled && loaded.secret?.length) {
      try {auth(loaded);} catch {rememberError(loaded,'credentials');}
    }
  }
  return Object.freeze({enabled,status,configure,revoke,sync,search,close,revision:()=>running.get(sid)?.generation??0});
}
