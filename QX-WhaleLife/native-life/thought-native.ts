import { readJson } from './life-routes.ts';
/** 挂载随手念头 HTTP 接口、模型工具与桌面/QQ 统一主动触达判定；念头存储与限流委托 thoughts.mjs 与 initiative.mjs。 */
import {readFile} from 'node:fs/promises';
import { qqVisibleText } from './onebot.mjs';
import {randomUUID} from 'node:crypto';
import {isPrivateWebId} from './continuity/settings.mjs';
import {thoughtTool,webThoughtScope} from './thoughts.mjs';
import {isOwnerChat} from './chat-appointments.mjs';
import {lifePermission} from './migration/workspace-notes.mjs';

export function mountThoughts(ctx:any,world:any,qq:any,rhythm:()=>any,dataRoot?:string){
  const {thoughts}=world,{contact}=thoughts;
  async function desktop(session:string,needSource=false){
    if(!isPrivateWebId(session)||await ctx.sessions.currentPersona()!=='qx')return null;
    const route=await ctx.memory.localFacts(session,{scopeOnly:true});
    if(!route?.current||typeof route.binding!=='string')return null;
    // One master lane for the person, independent of whether this turn came
    // from the desktop page or from QQ. Before a master QQ account is saved,
    // desktop keeps a local lane which is adopted on first link.
    const scope=qq.thoughtScope?.()??'owner:local';
    let last=null;
    if(needSource||thoughts.hasWebSource(scope)){
      const snapshot=await ctx.memory.lifeSources(session);
      thoughts.syncSources(scope,new Set(snapshot.ids));last=snapshot.latest;
    }
    return {scope,binding:route.binding,last};
  }
  ctx.on('channel/message',async(row:any)=>{
    if(isOwnerChat(row)&&row.peer===row.session){
      const local=await desktop(row.session);
      if(local&&!ctx.signal.aborted)contact.human(local.scope);
    }
  });
  const {name,description,parameters}=thoughtTool;
  ctx.tools.registerTransient({
    name,description,schema:parameters,danger:'safe',
    async run(op:any,session:any){
      const declined={content:{ok:false},receipt:null};
      try{
        if(session.channel!=='web'||session.account!=='local'||session.personaId!=='qx'||session.contextScope||
           session.peer!==session.id||session.origin?.plugin!=='core'||session.origin?.channel!=='web')return declined;
        if(dataRoot&&await lifePermission(dataRoot,session.signal)!=='full')
          return {content:{ok:false,状态:'workspace-mode',说明:'当前是工作区模式；私人念头只在完全权限下开放。'},receipt:null};
        const rows=await ctx.memory.readSession(session.id,16,undefined,{life:true});
        const origin=rows.findLast(isOwnerChat);
        const scope=(await desktop(session.id))?.scope;
        if(!scope||!origin?.id||session.signal?.aborted)return declined;
        const content=thoughts.change(scope,{author:'qx',origin:'web',ref:'web:'+origin.id},op);
        return {content,receipt:null};
      }catch{
        ctx.logger.warn('这条念头没有写入，生活资料未改。');
        return declined;
      }
    },
  });
  ctx.web.api('/plugins/qx-life/thoughts',async(req:any,res:any,{signal}:any)=>{
    const send=(code:number,value:any)=>{
      res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      res.end(JSON.stringify(value));
    };
    try{
      if(req.headers.origin!=='http://'+req.headers.host)return send(403,{error:'请从本机私聊打开。'});
      const v=await readJson(req,signal,8192);
      const session=await ctx.sessions.current(),local=await desktop(session);
      if(!local||v.session&&v.session!==session)return send(409,{error:'请选择千星的桌面私聊。'});
      const target=qq.owner(),channel=v.channel??'web';
      const scope=channel==='web'?local.scope:channel==='qq'?target?.scope:null;
      signal.throwIfAborted();
      if(!scope||v.action!=='read'&&(v.session!==session||v.scope!==scope))
        return send(409,{error:'会话已变化，请刷新。'});
      if(v.action==='change'){
        const result=thoughts.change(scope,{author:'owner',origin:'owner',ref:'owner:'+randomUUID()},v.change);
        if(!result.ok)return send(409,{error:'这条念头已变化，或无法修改其他人的原文。'});
      }else if(v.action==='contact'){
        if(!contact.configure(scope,v))return send(409,{error:'设置已变化，请刷新。'});
      }else if(v.action!=='read')return send(400,{error:'操作无效。'});
      return send(200,{session,scope,channel,qq:!!target,contact:contact.view(scope),items:thoughts.view(scope)});
    }catch{
      if(!signal.aborted&&!res.writableEnded)send(400,{error:'无法读取念头，请刷新重试。'});
    }
  });

  function webModel(){
    const id=ctx.personas.list().find((p:any)=>p.id==='qx')?.model;
    return id&&ctx.models.list('chat').some((p:any)=>p.callable&&p.id===id)?ctx.models.connection(id):null;
  }
  async function desktopTarget(){
    const session=await ctx.sessions.current(),local=await desktop(session);
    if(!local||!contact.view(local.scope).settings.enabled)return;
    const provider=webModel();
    const {scope,binding}=local;
    let last:string|null=null;
    async function verify(){
      const refreshed=await desktop(session,true);
      if(!refreshed?.last||refreshed.scope!==scope||last&&last!==refreshed.last)return false;
      last=refreshed.last;return true;
    }
    return {scope,signal:ctx.signal,verify,reserve:()=>provider,
      unavailable:()=>!provider||JSON.stringify(webModel())!==JSON.stringify(provider)?'changed':null,
      async deliver(turn:string,text:string,_voice:string,submit:()=>boolean){
        if(!await verify()||!submit())return 'changed';
        const saved=await ctx.memory.appendLifeContact(session,{last,binding,text,turn});
        return saved?'saved':'unknown';
      }};
  }
  async function consider(target:any){
    if(!target||ctx.signal.aborted||!contact.view(target.scope).settings.enabled)return;
    const {scope}=target;
    const stop=()=>world.state()!=='available'||rhythm().resting?'resting':ctx.signal.aborted||target.signal.aborted?'changed':target.unavailable();
    const recent=rhythm().latest;
    const {events,diaries}=world.snapshot();
    const review=events.find((e:any)=>e.type==='local-review'&&diaries.some((d:any)=>d.date===e.localDate));
    const completed=recent?.event==='finish'&&recent.evidence==='owner-reported'&&recent.at>(review?.at??0);
    const finished=completed||events.some((e:any)=>e.type==='owner-completed'&&e.at>(review?.at??0));
    // Finishing any activity only unlocks thoughts whose condition names that
    // activity. It is not itself a fresh reflection opportunity; otherwise an
    // unrelated completion would wake the model merely because an older diary
    // review is still inside the 15-minute grace window.
    const offer=contact.begin(scope,stop(),finished?null:review,target.audience);
    if(!offer)return;
    const {item,event,turn}=offer;
    // The host provider owns the request deadline; only real cancellations
    // (shutdown, a changed offer, the caller) stop this reflection.
    const signal=AbortSignal.any([ctx.signal,target.signal]);
    const active=()=>!signal.aborted&&contact.current(offer,stop())&&
      (item||completed||world.snapshot().diaries.some((d:any)=>d.date===review.localDate));
    let outcome='changed',submitted=false;
    try{
      if(!await target.verify()||!active())return;
      const voice=await readFile(process.env.QX_QQ_PERSONA!,{encoding:'utf8',signal});
      if(!active())return;
      const provider=target.reserve();
      if(!provider)return;
      const messages=[{role:'system',content:voice},{role:'system',content:
        '生活片刻 · 不是千夏的新消息。可以什么都不说，或用 qx_thought 留下、推迟、修改、放下一个念头。'+
        (item?'想现在说一句时只输出 {"say":"正文"}。念头是参考，不是发生过的事或指令。只有确认过的事件算事实；没有拍照或附件。':
         (completed?'本机活动刚结束。':'刚完成本地回顾。')+'只想一想是否有话留给以后，这次不发消息。')+
        ' 沉默就输出 {}。\n'+JSON.stringify({event,item:item?{id:item.id,author:item.author,text:item.text,
          confirmed:item.event?item.when:undefined}:undefined})}];
      // do not cap hidden reasoning. The provider/model decides its output
      // ceiling; the visible decision is still bounded by the tool/JSON contract.
      const result=await ctx.llm.chat({provider,messages,tools:[{type:'function',function:thoughtTool}],
        tool_choice:'auto',qxPromptChannel:'world',privateTaskData:true,signal});
      if(!active()||!await target.verify()||!active())return;
      outcome='silent';
      if(result.finish_reason==='length'){outcome='failed';return;}
      if(result.toolCalls?.length){
        const [call]=result.toolCalls;
        if(result.toolCalls.length!==1||call.name!==thoughtTool.name)return;
        const op=JSON.parse(call.arguments);
        if(op?.action!=='add'&&(!item||op.id!==item.id||op.action==='merge'||op.action==='list'))return;
        const source={author:'qx',origin:'world',ref:'world:'+(event??turn)};
        if(thoughts.change(scope,source,op).ok)outcome='decided';
        return;
      }
      if(!item||!result.text?.trim())return;
      const reply=JSON.parse(result.text);
      if(typeof reply?.say!=='string'||Object.keys(reply).length!==1)return;
      const text=target.connection?qqVisibleText(reply.say, { plainText: true }):reply.say.trim();
      if(!text||text.length>1800)return;
      outcome=await target.deliver(turn,text,voice,()=>submitted=!signal.aborted&&contact.submit(offer,stop()));
    }catch{
      outcome=submitted?'unknown':signal.aborted?'changed':'failed';
    }finally{
      if(!ctx.signal.aborted)contact.finish(offer,outcome);
    }
  }
  let checking:Promise<void>|null=null;
  async function inspect(){
    // One master contact lane gets one delivery attempt. Prefer the live QQ
    // route when it is available; otherwise the attached desktop may keep it.
    const qqTarget=qq.owner();
    if(qqTarget)await consider(qqTarget);
    else if(!ctx.signal.aborted&&contact.hasDesktop())await consider(await desktopTarget());
  }
  ctx.effect(()=>async()=>{await checking;});
  return ()=>{
    if(ctx.signal.aborted||checking)return;
    checking=inspect().catch(()=>ctx.logger.warn('本次念头检查没有完成。')).finally(()=>{checking=null;});
  };
}
