/** 挂载会话级本机向量检索偏好与混合搜索接口；严禁调用外部语义服务，底层委托 memory/hybrid/* 与本地 SQLite。 */
import {closeSync,lstatSync,openSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {createMemoryProvider,localSemanticModel} from './memory/hybrid/providers.mjs';
import {openScopedVectorIndex} from './memory/hybrid/index.mjs';
import {indexDocument,searchHybrid} from './memory/hybrid/hybrid.mjs';
import {readJson} from './native-v07.ts';

const id=(value:any)=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,96}$/u.test(value);
const local=(name:string)=>fileURLToPath(new URL('../../'+name,import.meta.url));
export function mountSemantic(ctx:any,readSnapshot:(scope:any)=>any){
  const f=local('qx-semantic-preferences-v07.sqlite');
  try{closeSync(openSync(f,'wx',0o600));}catch(e:any){if(e.code!=='EEXIST')throw e;}
  const stat=lstatSync(f);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)throw Error('Invalid retrieval preferences');
  const db=new DatabaseSync(f);
  const activity=new Set<Promise<unknown>>();
  const shutdown=new AbortController();
  let index:ReturnType<typeof openScopedVectorIndex>|undefined;
  ctx.effect(()=>async()=>{
    shutdown.abort();await Promise.allSettled([...activity]);
    try{index?.close();}finally{db.close();}
  });
  db.exec('CREATE TABLE IF NOT EXISTS qx_semantic_v07(scope TEXT PRIMARY KEY,embed TEXT NOT NULL,rerank TEXT,embed_hash TEXT NOT NULL,rerank_hash TEXT,ambient INTEGER NOT NULL CHECK(ambient IN(0,1))) STRICT');
  const get=db.prepare('SELECT * FROM qx_semantic_v07 WHERE scope=?');
  const set=db.prepare('INSERT OR REPLACE INTO qx_semantic_v07 VALUES(?,?,?,?,?,?)');
  const del=db.prepare('DELETE FROM qx_semantic_v07 WHERE scope=?');
  const vectors=index=openScopedVectorIndex(local('qx-vectors-v07.sqlite'));
  const generations=new Map<string,AbortController>();
  function revoke(key:string){generations.get(key)?.abort();generations.delete(key);}
  function currentGeneration(key:string){
    let c=generations.get(key);
    if(!c){
      // 限制并发代次句柄上限并淘汰最旧会话，防止长驻进程 AbortController 泄漏。
      if(generations.size>=256)revoke(generations.keys().next().value!);
      c=new AbortController();generations.set(key,c);
    }
    return c.signal;
  }
  function provider(scope:string,ambient=false){
    const binding=get.get(scope) as any;
    if(!binding||(ambient&&!binding.ambient))return null;
    const embedding=localSemanticModel(ctx.models,binding.embed,'embedding'),rerank=binding.rerank?localSemanticModel(ctx.models,binding.rerank,'rerank'):null;
    if(!embedding||embedding.attestation!==binding.embed_hash||(binding.rerank&&rerank?.attestation!==binding.rerank_hash))return null;
    return createMemoryProvider({enabled:true,allowExternal:false,embedding,...(rerank?{rerank}:{}),timeoutMs:ambient?125:2500});
  }
  async function track(p:Promise<any>){
    activity.add(p);try{return await p;}finally{activity.delete(p);}
  }
  ctx.web.api('/plugins/qx-life/semantic',async(req:any,res:any,{signal}:any)=>{
    const reply=(status:number,data:any)=>{
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      res.end(JSON.stringify(data));
    };
    try{
      const body=await readJson(req,signal);
      const session=await ctx.sessions.current();
      if(!id(session)||await ctx.sessions.currentPersona()!=='qx')return reply(403,{error:'请选择千星的本机对话。'});
      if(body.action==='locate')return reply(200,{session});
      if(body.session!==session)return reply(409,{error:'会话已切换，请刷新。'});
      const route=await ctx.memory.localFacts(session,{scopeOnly:true});
      if(!route.current||route.binding==null)return reply(403,{error:'请选择千星桌面私聊。'});
      const scope={kind:'private',id:session,persona:'qx'};
      const stop=AbortSignal.any([signal,shutdown.signal,currentGeneration(session)]);
      let result;
      if(body.action==='configure'){
        if(body.enabled===false){del.run(session);revoke(session);}
        else{
          if(body.enabled!==true||body.confirmLocal!==true||typeof body.ambient!=='boolean')return reply(400,{error:'需要明确确认本机模型和用法。'});
          const emb=localSemanticModel(ctx.models,body.embedding,'embedding'), rr=body.rerank?localSemanticModel(ctx.models,body.rerank,'rerank'):null;
          if(!emb||(body.rerank&&!rr))return reply(400,{error:'只能选择已配置在本机环回地址的合规模型；向量维度必须已设。'});
          set.run(session,emb.id,rr?.id??null,emb.attestation,rr?.attestation??null,Number(body.ambient));
          revoke(session);
        }
      }else if(body.action==='index'){
        const config=provider(session);if(!config)return reply(409,{error:'先选择并确认本机嵌入模型。'});
        const snapshot=readSnapshot(scope);
        const record=snapshot.records.find((row:any)=>row.id===body.id&&row.rev===body.rev);
        if(!record)return reply(409,{error:'该记录版本已经改变。'});
        result=await track(indexDocument({...snapshot,record,scope,index:vectors,provider:config,readSnapshot,signal:stop}));
      }else if(body.action==='search'){
        const snapshot=readSnapshot(scope);
        result=await track(searchHybrid({...snapshot,scope,text:body.text,index:vectors,provider:provider(session),readSnapshot,signal:stop}));
      }else if(body.action!=='read')return reply(400,{error:'无效请求'});
      const standard=(t:string)=>ctx.models.list(t).filter((m:any)=>localSemanticModel(ctx.models,m.id,t)).map((m:any)=>({id:m.id,name:m.name}));
      const cfg=get.get(session) as any;
      return reply(200,{settings:cfg?{embedding:cfg.embed,rerank:cfg.rerank,ambient:!!cfg.ambient}:null,
        models:{embedding:standard('embedding'),rerank:standard('rerank')},result});
    }catch{if(!res.writableEnded&&!signal.aborted)reply(400,{error:'本机语义检索无法完成。'});}
  });
  return {
    forget(scope:any,id:string,revision:number){return vectors.forget({scope,id,revision});},
    async rankSessionNotes(session:string,text:string,limit:number,signal:AbortSignal){
      const selected=provider(session,true);
      if(!selected)return [];
      const scope={kind:'private',id:session,persona:'qx'};
      const stop=AbortSignal.any([signal,AbortSignal.timeout(320),shutdown.signal,currentGeneration(session)]);
      try{
        const {ranked}=await track(searchHybrid({...readSnapshot(scope),scope,text,limit:Math.min(8,limit),indexedOnly:true,
          readSnapshot,index:vectors,provider:selected,signal:stop}));
        return ranked.map((row:any)=>row.id);
      }catch{
        signal.throwIfAborted();
        if(!stop.aborted)ctx.logger.warn('本轮本机会话索引不可读；仍按当前账本检索。');
        return [];
      }
    },
  };
}
