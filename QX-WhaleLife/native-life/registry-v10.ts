import {fileURLToPath} from 'node:url';
import {readJson} from './native-v07.ts';
import {openRegistry} from './registry-v10/store.mjs';
import {RegistryError,toPath} from './registry-v10/sdk.mjs';
import {verifyPackage} from './registry-v10/package.mjs';

const route='/plugins/qx-life/registry';
const headers={'Cache-Control':'no-store','Content-Type':'application/json; charset=utf-8','X-Content-Type-Options':'nosniff'};
const reply=(res:any,status:number,data:unknown)=>{res.writeHead(status,headers);res.end(JSON.stringify(data));};
const actions=new Set(['locate','read','install','upgrade','enable','pause','disable','uninstall','grant','revoke','invoke']);
export function mountRegistry(ctx:any){
  const store=openRegistry(fileURLToPath(new URL('../../qx-registry-v10.sqlite',import.meta.url)));
  ctx.effect(()=>()=>store.close());
  ctx.web.api(route,async(req:any,res:any,{signal}:any)=>{
    try{
      const body=await readJson(req,signal,36_000);
      const persona=await ctx.sessions.currentPersona();
      const session=await ctx.sessions.current();
      if(persona!=='qx'||!toPath(session)||!/^web_[a-f0-9]{32}$/u.test(session))return reply(res,403,{error:'private-scope-required'});
      if(body.action==='locate')return reply(res,200,{session});
      if(body.session!==session)return reply(res,409,{error:'session-changed'});
      if(!actions.has(body.action))return reply(res,400,{error:'invalid-operation'});
      if((body.action==='install'||body.action==='upgrade')&&body.bundle!==undefined){
        if(body.confirm!==true)return reply(res,403,{error:'confirmation-required'});
        if(body.manifest!==undefined)return reply(res,400,{error:'invalid-package'});
        body.manifest=verifyPackage(body.bundle);
      }
      if(session!==await ctx.sessions.current()||await ctx.sessions.currentPersona()!=='qx')return reply(res,409,{error:'session-changed'});
      signal.throwIfAborted();
      const result=store.action(session,body,signal);
      return reply(res,200,result);
    }catch(e){
      if(!res.writableEnded&&!signal.aborted){
        if(e instanceof RegistryError)return reply(res,e.status,{error:e.code});
        return reply(res,400,{error:'invalid-registry-request'});
      }
    }
  });
}
