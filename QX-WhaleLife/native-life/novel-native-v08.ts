import {MAX_NOVEL_JOB_BYTES,previewNovelArt} from './services/novel/novel-protocol.mjs';
import {readJson} from './native-v07.ts';
import {openNovelLibrary,migrateNovelLibrary} from './services/novel/novel-library.mjs';

const route='/plugins/qx-life/novel-art';
const safeId=(v:any)=>typeof v==='string'&&/^web_[a-f0-9]{32}$/u.test(v);
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const json=(res:any,status:number,value:any)=>{
  res.writeHead(status,{...headers,'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(value));
};
export function mountNovelArt(ctx:any,dataRoot:string,localSwitches?:(id:string)=>{novel:boolean}){
  const library=openNovelLibrary(dataRoot);
  // Pinned WhaleLife forks isolated plugins with inherited environment. Never
  // give this host the provider token or a paid route (see operator handoff).
  ctx.web.api(route,async(req:any,res:any,{signal}:any)=>{
    try{
      const body=await readJson(req,signal,MAX_NOVEL_JOB_BYTES);
      const session=await ctx.sessions.current();
      if(!safeId(session)||await ctx.sessions.currentPersona()!=='qx')return json(res,403,{error:'请选择千星的本机私聊。'});
      if(localSwitches&&!localSwitches(session).novel)return json(res,403,{error:'此会话已停用出图预览。'});
      if(body.action==='locate')return json(res,200,{session,enabled:false});
      if(body.session!==session)return json(res,409,{error:'会话已切换。'});
      signal.throwIfAborted();
      if(['catalogImportPreview','catalogImport'].includes(body.action)){
        const apply=body.action==='catalogImport';
        if(req.headers.origin!=='http://'+req.headers.host||typeof body.directory!=='string'||body.directory.length>480||
          (apply&&(typeof body.digest!=='string'||!/^[a-f0-9]{64}$/u.test(body.digest))))return json(res,400,{error:'请选择本机 NovelAI 资料目录并核对预览。'});
        const stillOwner=async()=>!signal.aborted&&session===await ctx.sessions.current()&&await ctx.sessions.currentPersona()==='qx';
        try{
          const result=await migrateNovelLibrary(body.directory,dataRoot,{apply,expected:apply?body.digest:undefined,stillOwner});
          if(!await stillOwner())return json(res,409,{error:'会话已切换，请重新打开工作台。'});
          return json(res,200,result);
        }catch(e:any){
          const message=e?.message;
          return json(res,409,{error:typeof message==='string'&&/^[\u4e00-\u9fff]/u.test(message)&&message.length<=100
            ?message:'未能读取该资料目录。请选择旧 NovelAI 存放 library.json 和 codex 的目录。'});
        }
      }
      if(['catalog','catalogSearch','catalogItem'].includes(body.action)){
        const result=await library.view(body);
        if(session!==await ctx.sessions.current()||await ctx.sessions.currentPersona()!=='qx')return json(res,409,{error:'会话已切换。'});
        signal.throwIfAborted();
        return json(res,200,result);
      }
      if(body.action==='preview'){
        const draft=await library.compose(body.draft,body.styleId);
        if(session!==await ctx.sessions.current()||await ctx.sessions.currentPersona()!=='qx')return json(res,409,{error:'会话已切换。'});
        signal.throwIfAborted();
        const reviewed=previewNovelArt(draft);
        return json(res,200,{enabled:false,draft,model:reviewed.model,width:reviewed.width,height:reviewed.height,input:reviewed.input,
          negative:reviewed.negative,characters:reviewed.characters,steps:reviewed.steps,endpoint:reviewed.url,seed:body.draft.seed,
          requestHash:reviewed.requestHash,estimateUnits:null,billing:'not-observed'});
      }
      return json(res,409,{error:'桌面内实际出图未开放。预览不会向外发送。'});
    }catch(error:any){
      if(!res.writableEnded&&!signal.aborted)json(res,400,{error:error?.message?.startsWith('合成后的主提示词超过')?error.message:'未能预览，请检查画面、角色和参数。'});
    }
  });
}
