import {fileURLToPath} from 'node:url';
import {readJson} from './native-v07.ts';
import {sendJson as reply,ownerSession} from './life-routes.ts';
import {openRegistry} from './registry/store.mjs';
import {RegistryError,toPath} from './registry/sdk.mjs';
import {verifyPackage} from './registry/package.mjs';

const route='/plugins/qx-life/registry';
const actions=new Set(['locate','read','install','upgrade','enable','pause','disable','uninstall','grant','revoke','invoke']);
export function mountRegistry(ctx:any){
  const store=openRegistry(fileURLToPath(new URL('../../qx-registry-v10.sqlite',import.meta.url)));
  ctx.effect(()=>()=>store.close());
  ctx.web.api(route,async(req:any,res:any,{signal}:any)=>{
    try{
      const body=await readJson(req,signal,36_000);
      const session=await ownerSession(ctx);
      if(!session||!toPath(session))return reply(res,403,{error:'private-scope-required'});
      if(body.action==='locate')return reply(res,200,{session});
      if(body.session!==session)return reply(res,409,{error:'session-changed'});
      if(!actions.has(body.action))return reply(res,400,{error:'invalid-operation'});
      if((body.action==='install'||body.action==='upgrade')&&body.bundle!==undefined){
        if(body.confirm!==true)return reply(res,403,{error:'confirmation-required'});
        if(body.manifest!==undefined)return reply(res,400,{error:'invalid-package'});
        body.manifest=verifyPackage(body.bundle);
      }
      if(session!==await ownerSession(ctx))return reply(res,409,{error:'session-changed'});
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
