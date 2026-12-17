import {createRequire} from 'node:module';
import {thoughtTool} from './thoughts.mjs';
import {recallQuery,recallSchema} from './migration/recall.mjs';
import {dirname,join} from 'node:path';
import {openTide,withoutActions} from './qq-tide.mjs';
import {readFile} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {discoverQQ,selectedLocalQQ} from './qq-discovery.mjs';
import {clearQQHistory,mountQQ,parseQQConfig,qqSavedRoomKey,readQQPictures,readSavedQQ,writeQQPicture,QQ_HISTORY_LIMIT} from './onebot.mjs';
import {readJson} from './native-v07.ts';
import {isPrivateWebId} from './continuity/settings.mjs';
import {modelSelection,modelBackground,dialogueModel} from './continuity/dialogue-model.mjs';

const base='/plugins/qx-life/';
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};

const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

function selectedModel(ctx:any,id:string){
  try{
    const provider=ctx.models.connection(id);
    if(provider.type!=='chat'||provider.protocol!=='openai-compatible')return null;
    const version=digest([provider.id,provider.provider_id,provider.model,provider.protocol,provider.base_url,provider.proxy_url??'']);
    return {version,provider,selected:modelSelection(provider)};
  }catch{return null;}
}

function chatModels(ctx:any,receiver?:string){
  return ctx.models.list('chat').filter((m:any)=>m.callable).flatMap(({id,name,provider}:any)=>{
    const model=selectedModel(ctx,id);
    return model&&(!receiver||model.selected.receiver===receiver)?[{id,name,provider,version:model.version}]:[];
  });
}

function openQQ(ctx:any,database:string,normal:any,v:any,onRevoked:(info:string)=>void,beforeReconnect?:()=>Promise<boolean>){
  const talking=v.mode==='reply',crossModel=v.transfer==='conversation';
  const config=parseQQConfig({
    enabled:true,url:v.url,account:v.account,accessToken:v.accessToken,mode:v.mode,
    allowPrivate:v.owner?[v.owner]:[],groups:v.groups,
    confirmFixedAccountEndpoint:v.fixed,confirmIsolatedTestAccount:v.fixed,
    modelMode:talking?'configured':'offline',confirmModelDataTransfer:v.transfer===true||crossModel,
  });
  if(!config||config.allowPrivate.has(config.account))throw Error('private peer must be a different account');
  const [owner]=config.allowPrivate;
  const first=talking?selectedModel(ctx,v.model):null;
  if(talking&&(!first||first.version!==v.modelVersion))throw Error('choose and approve a chat model');
  const receiver=first?.selected.receiver;
  let modelId=v.model,approved=first?.version,modelChanged=false,groupChanged=false;
  function currentModel(privateChat=true){
    if(modelChanged||!approved)return null;
    // A private switch does not authorize a different recipient for group drafts.
    if(!privateChat&&owner&&crossModel){
      const group=selectedModel(ctx,v.model);
      groupChanged=group?.version!==first?.version;
      return groupChanged?null:group;
    }
    const model=selectedModel(ctx,modelId);
    if(!model||model.version!==approved&&(!owner||!crossModel||model.selected.receiver!==receiver)){
      modelChanged=true;
      client.listen();
      return null;
    }
    approved=model.version;
    return model;
  }
  let tide:ReturnType<typeof openTide>|undefined;
  const rooms=new Map<string,any>();
  function add(kind:string,peer:string,mode:string){
    const key=kind+':'+peer;
    rooms.set(key,{kind,peer,key,mode,revision:0,rows:[]});
  }
  for(const peer of config.allowPrivate)add('private',peer,talking?'reply':'listen');
  for(const [peer,mode] of config.groups)add('group',peer,talking?mode:'listen');
  const roomOf=(m:any)=>rooms.get(m.kind+':'+m.peer);
  function pictureKey(key:string){
    if(!rooms.has(key))throw Error('unknown QQ room');
    return qqSavedRoomKey(config,key);
  }
  const shared=talking&&!!v.owner&&v.recall===true;
  const ownerScope=owner&&approved?'qq:'+digest([pictureKey('private:'+owner),crossModel?['conversation',receiver,shared]:approved]):null;
  const audience=owner?'friend:'+digest(pictureKey('private:'+owner)):null;
  const friendSource=(id:string)=>'qq:'+digest([pictureKey('private:'+owner),id]);
  const connection=randomUUID(),control=new AbortController();
  const publicVoice=String(v.publicVoice??'').trim().slice(0,300);
  const keepHistory=v.keepHistory===true;
  const organize=shared&&keepHistory?normal.semantic:null;
  let lastRecall=shared;
  let loaded=false;
  let remaining=talking?Number(v.calls):0;
  if(talking&&(!Number.isSafeInteger(remaining)||remaining<1||remaining>200))throw Error('invalid limit');

  // Revision already belongs to the acknowledged QQ row. Existing bare hashes
  // keep their exact replay rights; a memory-grounded answer is never replayed.
  function privateHistory(voice:string,withRecall:boolean){
    const room=rooms.get('private:'+owner),voiceId=digest(['qx',voice]);
    const same=digest(['qq-direct-dialogue-v1',approved,voiceId,withRecall]);
    const suffix=':'+digest(['qq-private-dialogue-v2',pictureKey(room.key),voiceId,shared]);
    const scoped=same+suffix,entries=[],receipts=[];
    for(const row of room.rows){
      if(row.status!=='sent'||row.recalled||!row.answer||!row.context)continue;
      if(row.id.startsWith('life:')){
        if(row.context===lifeStamp(voiceId))entries.push(row);
        continue;
      }
      let saved;
      if(row.context.startsWith('{')){
        try{saved=JSON.parse(row.context);}catch{continue;}
        if(typeof saved?.scope!=='string')continue;
      }else saved={scope:row.context,replay:true};
      const allowed=crossModel?saved.scope?.length===129&&saved.scope.endsWith(suffix):
        saved.scope===same||saved.scope===scoped;
      if(!allowed)continue;
      if(saved.receipt)receipts.push(saved.receipt);
      if(saved.replay===true)entries.push(row);
    }
    return {scope:crossModel?scoped:same,entries:entries.slice(-3),receipts};
  }
  const client=mountQQ({
    WebSocket:createRequire(import.meta.url)(process.env.QX_ONEBOT_WS!),
    config:{...config,ownerOnly:true},database,groupDrafts:true,keepHistory,onRevoked,beforeReconnect,
    onEvict(msg:any,evicted:{id:string,sender:string}[]){
      if(msg.kind!=='private'||msg.peer!==owner)return;
      const ids=evicted.filter(row=>row.sender===owner).map(row=>row.id);
      if(ids.length)normal.semantic?.evictQQ?.({key:pictureKey('private:'+owner),ids});
    },
    onRecall(message:string){
      if(!owner)return;
      const previous=rooms.get('private:'+owner).rows.find((row:any)=>row.id===message);
      if(previous)previous.recalled=true;
      normal.thoughts.retract(null,friendSource(message));
      normal.semantic?.retractQQ({key:pictureKey('private:'+owner),id:message});
    },
    beforeDeliver(msg:any,result:any){
      try{if(result.recallCurrent&&!result.recallCurrent())return false;}
      catch{ctx.logger?.warn('QQ 回复未发：无法复核本轮记忆。');return false;}
      if(currentModel(msg.kind==='private')?.version!==result.modelVersion)return false;
      const row=roomOf(msg).rows.find((r:any)=>r.id===msg.message);
      if(row?.recalled)return false;
      if(result.note){
        if(!ownerScope||msg.kind!=='private'||msg.peer!==owner)return false;
        const source={author:'qx',origin:'qq',ref:friendSource(msg.message)};
        try{if(!normal.thoughts.change(ownerScope,source,result.note).ok)return false;}
        catch{ctx.logger.warn('QQ 念头未能保存。');return false;}
        if(!result.text)return true;
      }
      if(row){row.answer=result.text;row.context=result.context;}
      return true;
    },
    onReady(){
      if(owner&&!tide)tide=openTide(dirname(database),config.account,owner);
      if(loaded||!keepHistory)return;
      for(const room of rooms.values()){
        room.rows=client.history(room.kind,room.peer);
        room.revision++;
      }
      loaded=true;
    },
    roomEvent(msg:any,status:string,at?:number){
      const room=roomOf(msg);
      if(msg.outbound){
        if(status!=='sent')return;
        room.rows.push({id:msg.message,at,sender:msg.sender,text:'',answer:msg.text,context:msg.context,status});
        if(room.rows.length>QQ_HISTORY_LIMIT)room.rows.shift();
      }else if(status==='accepted'){
        if(audience&&msg.kind==='private')normal.thoughts.contact.human(audience);
        if(organize&&msg.kind==='private'&&msg.peer===owner){
          try{organize.stageQQ({key:pictureKey(room.key),id:msg.message,at,text:msg.text});}
          catch{ctx.logger.warn('QQ 原话已按本次设置保留，记忆暂未整理。');}
        }
        // Keep the hint on this verified envelope, never on the public row or in saved history.
        if(msg.kind==='private')msg.tide=tide?.accept(msg.text);
        room.rows.push({id:msg.message,at,sender:msg.sender,text:msg.text,status});
        if(room.rows.length>QQ_HISTORY_LIMIT)room.rows.shift();
      }else{
        const row=room.rows.find((r:any)=>r.id===msg.message);
        if(row)row.status=status;
      }
      room.revision++;
    },
    async runTurn(msg:any){
      const room=roomOf(msg),row=room.rows.find((r:any)=>r.id===msg.message);
      if(!row||row.recalled||!remaining)return null;
      const privateChat=msg.kind==='private';
      const signal=AbortSignal.any([control.signal,AbortSignal.timeout(45000)]);
      const voice=privateChat
        ?await readFile(process.env.QX_QQ_PERSONA!,{encoding:'utf8',signal})
        :'你是千星。'+publicVoice;
      const recallTurn={scope:pictureKey(room.key),nativeId:msg.message};
      const recall=privateChat&&shared?normal.qqRecall(msg.text,undefined,recallTurn):null;
      const evidence=recall?.texts??null;
      const active=remaining?currentModel(privateChat):null;
      if(!active)return null;
      const {provider,version:modelVersion,selected}=active;
      if(privateChat)lastRecall=evidence!==null;
      const history=privateChat?privateHistory(voice,lastRecall):null;
      const receipt=(answer:any,replay=false)=>history?JSON.stringify({scope:history.scope,replay,
        receipt:{...selected,reported:answer.reported_model??null,at:Date.now()}}):null;
      const messages:any[]=[{role:'system',content:voice}];
      const memoryMessage=(texts:string[])=>({role:'system',content:'相关往事（仅供参考）：\n'+texts.join('\n')});
      const recalled=evidence?.length?memoryMessage(evidence):null;
      if(recalled)messages.push(recalled);
      if(history){
        for(const turn of history.entries){
          if(!turn.id.startsWith('life:'))messages.push({role:'user',content:turn.text});
          messages.push({role:'assistant',content:turn.answer});
        }
        const background=modelBackground(dialogueModel(selected,history.receipts),msg.text);
        if(background)messages.push(background);
      }
      const mood=tide?.prompt(msg.tide);
      if(mood)messages.push({role:'system',content:mood});
      const canNote=privateChat&&ownerScope&&msg.peer===owner;
      const noteTools=canNote?[{type:'function',function:thoughtTool}]:[];
      const readTool=canNote&&shared&&Array.isArray(recall?.items)&&remaining>1?{type:'function',function:{
        name:'qx_read_shared_memory',description:'只查获准共享的私人记忆。问过去用 history；按实际主体和环境选择 subject 与 world，不把过去、梦境或朋友的经历当作千夏的现实。',
        parameters:recallSchema,
      }}:null;
      const recent=room.rows.filter((r:any)=>r.id!==msg.message&&r.sender===owner&&!r.recalled&&
        r.status==='sent'&&typeof r.text==='string'&&r.text).slice(-2).map((r:any)=>r.text);
      const semantic=canNote&&remaining>1?organize?.qqFrame({key:recallTurn.scope,id:recallTurn.nativeId,text:msg.text,recent}):null;
      if(semantic)messages.push(semantic.prompt);
      messages.push({role:'user',content:msg.text});
      const same=()=>!row.recalled&&currentModel(privateChat)?.version===modelVersion;
      async function ask(input:any[],tools:any[]){
        signal.throwIfAborted();
        remaining--;
        const result=await ctx.llm.chat({provider,messages:input,tools,
          tool_choice:tools.length?'auto':'none',qxPromptChannel:privateChat?'qq-owner':'qq-group',privateTaskData:true,signal,max_tokens:480});
        signal.throwIfAborted();
        return result;
      }
      function afterTool(result:any,call:any,content:any,tools:any[],input=messages){
        const reasoning=result.reasoning_content;
        return ask([...input,{role:'assistant',content:result.text||null,tool_calls:[{id:call.id,type:'function',
          function:{name:call.name,arguments:call.arguments},extra_content:call.extra_content}],
          ...(typeof reasoning==='string'&&reasoning.length?{reasoning_content:reasoning}:{})},
          {role:'tool',tool_call_id:call.id,content:JSON.stringify(content)}],tools);
      }
      const visibleText=(value:any)=>{
        const raw=value.text?.trim()??'';
        return mood&&!tide?.actions?withoutActions(raw):raw;
      };
      const result=await ask(messages,[...noteTools,...(semantic?[{type:'function',function:semantic.tool}]:[]),
        ...(readTool?[readTool]:[])]);
      let note;
      if(result.toolCalls?.length){
        const [call]=result.toolCalls;
        if(readTool&&call.name===readTool.function.name){
          if(result.toolCalls.length!==1||result.finish_reason==='length'||!call.id||!same()||!remaining||!recall.stillActive())return null;
          let request;
          try{request=recallQuery(JSON.parse(call.arguments));}catch{}
          const selected=request?normal.qqRecall(request.query,request.criteria,recallTurn):null;
          const current=()=>recall.stillActive()&&(!selected||selected.stillActive());
          const next=await afterTool(result,call,{
            状态:selected?'已查询':'未查询',记忆条目:selected?.items??[],
          },[],messages.filter(m=>m!==semantic?.prompt));
          if(!same()||!current()||next.finish_reason==='length'||next.toolCalls?.length)return null;
          return {status:'generated',text:visibleText(next),modelVersion,context:receipt(next),recallCurrent:current};
        }
        if(semantic&&call.name===semantic.tool.name){
          if(result.toolCalls.length!==1||result.finish_reason==='length'||!call.id||!same())return null;
          let status='pending',changed=false;
          try{({status,changed}=await semantic.apply(JSON.parse(call.arguments),signal));}
          catch{ctx.logger.warn('本条 QQ 原话已保留，记忆没有更新。');}
          signal.throwIfAborted();
          if(!same())return null;
          const current=normal.qqRecall(msg.text,undefined,recallTurn);
          const text=visibleText(result);
          if(text&&!changed&&(!recall?.stillActive||recall.stillActive()))
            return {status:'generated',text,modelVersion,context:receipt(result),recallCurrent:recall?.stillActive};
          if(!remaining)return null;
          const continuation=messages.filter(m=>m!==semantic.prompt&&m!==recalled);
          if(current?.texts.length)continuation.splice(1,0,memoryMessage(current.texts));
          const next=await afterTool(result,call,{status},[],continuation);
          if(next.finish_reason==='length'||next.toolCalls?.length)return null;
          return {status:'generated',text:visibleText(next),modelVersion,context:receipt(next),recallCurrent:current?.stillActive};
        }
        if(!canNote||result.toolCalls.length!==1||call.name!==thoughtTool.name||result.finish_reason==='length')return null;
        note=JSON.parse(call.arguments);
        if(!note||typeof note!=='object')return null;
        if(note.action==='list'){
          if(!same()||!remaining||!call.id||recall?.stillActive&&!recall.stillActive())return null;
          const visible=normal.thoughts.ready(ownerScope);
          const next=await afterTool(result,call,{items:visible},noteTools,messages.filter(m=>m!==semantic?.prompt));
          if(next.finish_reason==='length')return null;
          let decision;
          if(next.toolCalls?.length){
            const [update]=next.toolCalls;
            if(next.toolCalls.length!==1||update.name!==thoughtTool.name)return null;
            decision=JSON.parse(update.arguments);
            const supplied=(id:string)=>visible.some((entry:any)=>entry.id===id);
            if(!supplied(decision?.id)||decision.action==='list'||decision.action==='add'||
               decision.action==='merge'&&!supplied(decision.mergeId))return null;
          }
          const text=visibleText(next);
          return {status:'generated',text,note:decision,modelVersion,context:receipt(next),recallCurrent:()=>
            (!recall?.stillActive||recall.stillActive())&&JSON.stringify(visible)===JSON.stringify(normal.thoughts.ready(ownerScope))};
        }
      }
      const raw=result.text?.trim()??'';
      if(!raw&&!note)return null;
      const answer=visibleText(result);
      if(!answer&&!note)return {status:'actions_only'};
      if(answer.length>1800)return null;
      // A reply grounded in the private ledger remains a receipt, not a second source of that memory.
      return {status:'generated',text:answer,note,modelVersion,context:receipt(result,!evidence?.length),
        recallCurrent:evidence?.length?recall.stillActive:undefined};
    }
  });
  function contactTarget(){
    if(!ownerScope||!currentModel())return null;
    const version=approved;
    function unchanged(){
      const model=currentModel();
      return model?.version===version?model?.provider:null;
    }
    const target=client.ownerTarget();
    if(!target)return null;
    let reserved=false;
    return {
      scope:ownerScope,audience,connection,verify:target.verify,signal:control.signal,
      unavailable:()=>!target.available()?'busy':!reserved&&!remaining?'limit':!unchanged()?'changed':null,
      reserve(){
        const provider=target.available()&&remaining?unchanged():null;
        if(provider){remaining--;reserved=true;}
        return provider;
      },
      deliver(turn:string,text:string,voice:string,submit:()=>boolean){
        return target.send(turn,text,lifeStamp(digest(['qx',voice])),()=>unchanged()&&submit());
      },
    };
  }
  function lifeStamp(voiceId:string){return digest(['qq-owner-life',ownerScope,voiceId,shared,crossModel]);}
  return {
    connection,
    switchModel(id:string,version:string){
      if(!owner||!crossModel||!currentModel())return false;
      const model=selectedModel(ctx,id);
      if(!model||model.version!==version||model.selected.receiver!==receiver)return false;
      modelId=id;approved=model.version;
      return true;
    },
    async modelView(signal:AbortSignal){
      if(!talking||!owner)return;
      const voice=await readFile(process.env.QX_QQ_PERSONA!,{encoding:'utf8',signal});
      const active=currentModel();
      if(!active||!rooms.size)return;
      const history=privateHistory(voice,lastRecall);
      return {id:modelId,choices:crossModel?chatModels(ctx,receiver):[],
        ...dialogueModel(active.selected,history.receipts)};
    },
    get owner(){return contactTarget();},
    get tide(){return client.status({counts:false}).state==='ready'?tide:undefined;},
    close(){control.abort();rooms.clear();client.close();},
    pictureKey,
    pictures(key?:string){
      const keys=key?[key]:[...rooms.keys()];
      const paths=keys.map(pictureKey), pictures=readQQPictures(database,paths);
      return Object.fromEntries(keys.flatMap((key,i)=>pictures[paths[i]]?[[key,pictures[paths[i]]]]:[]));
    },
    read(key?:string,revision?:number){
      const room=key?rooms.get(key):null;
      if(key&&!room)throw Error('unknown room');
      const {state,ledgerFull}=client.status({counts:false});
      return {connection,state,ledgerFull,remaining,talking:talking&&!modelChanged,modelChanged,groupChanged,shared,keepHistory,
        rooms:Array.from(rooms.values(),({key,mode,revision,rows})=>({key,mode,revision,count:rows.length})),
        room:room?{key,revision:room.revision,rows:room.revision===revision?undefined:room.rows.map(({context,...row}:any)=>row)}:null};
    }
  };
}

export function mountQQConsole(ctx:any,root:string,normal:any){
  let instance:ReturnType<typeof openQQ>|undefined;
  const database=join(root,'qx-qq-receipts.sqlite');
  let disconnected='off';
  function stop(reason='off'){
    const old=instance;
    instance=undefined;
    disconnected=reason;
    old?.close();
  }
  ctx.effect(()=>()=>stop());
  for(const [file,mime] of [['qq.html','text/html'],['qq.css','text/css'],['qq.js','text/javascript']]){
    ctx.web.page(base+file,async(_req:any,res:any)=>{
      const data=await readFile(new URL(file,import.meta.url));
      res.writeHead(200,{...headers,'Content-Type':mime+'; charset=utf-8',
        'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"});
      res.end(data);
    },file==='qq.html'?{title:'千星·QQ',navigation:true}:undefined);
  }
  ctx.web.api(base+'qq',async(req:any,res:any,{signal}:any)=>{
    const send=(status:number,value:unknown)=>{
      res.writeHead(status,{...headers,'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify(value));
    };
    try{
      if(req.headers.origin!=='http://'+req.headers.host)return send(403,{error:'请从本机千星打开。'});
      const v=await readJson(req,signal,16000);
      const session=await ctx.sessions.current();
      if(!isPrivateWebId(session)||await ctx.sessions.currentPersona()!=='qx')
        return send(403,{error:'请先切换到千星私聊。'});
      const locate=v.action==='locate';
      signal.throwIfAborted();
      if(!locate&&(v.session!==session||((instance||v.action!=='read')&&v.connection!==(instance?.connection??null))))
        return send(409,{error:'连接或会话已切换，请刷新。'});
      let extra={};
      const settings=!v.singleRoom&&!v.room&&['read','tide','switch-model'].includes(v.action);
      const tide=settings?instance?.tide:undefined;
      if(v.action==='tide'){
        if(!tide)return send(400,{error:'请先连接并验证主人私聊。'});
        try{tide.set(v.option,v.value);}
        catch{return send(400,{error:'未能保存潮汐设置，请检查数值与本机存储。'});}
      }else if(v.action==='switch-model'&&settings&&instance){
        if(!instance.switchModel(v.model,v.modelVersion))
          return send(400,{error:'这个选择不在当前私聊授权范围内。更换接收方或续接范围，请断开后重新选择。'});
      }else if(v.action==='discover'){
        extra={choices:await discoverQQ(root)};
        if(session!==await ctx.sessions.current()||await ctx.sessions.currentPersona()!=='qx')
          return send(409,{error:'会话已切换，请刷新。'});
        signal.throwIfAborted();
      }else if(v.action==='archives')extra=readSavedQQ(database,v.savedRoom);
      else if(v.action==='set-picture'){
        if(v.savedRoom!==undefined){
          writeQQPicture(database,v.savedRoom,v.image,true);
          extra={...readSavedQQ(database),pictures:instance?.pictures()};
        }else if(instance){
          writeQQPicture(database,instance.pictureKey(v.liveRoom),v.image,false);
          extra={pictures:instance.pictures()};
        }else return send(409,{error:'这个会话已断开。'});
      }else if((v.action==='connect'||v.action==='connect-local')&&!instance){
        let setup=v,check:undefined|(()=>Promise<boolean>);
        if(v.action==='connect-local'){
          const selected=await selectedLocalQQ(root,v.choice);
          if(session!==await ctx.sessions.current()||await ctx.sessions.currentPersona()!=='qx'||instance)
            return send(409,{error:'连接或会话已切换，请刷新。'});
          signal.throwIfAborted();
          if(!selected)return send(400,{error:'这个本机入口没有可用的独立令牌，或配置已变化。请重新查找，确认后再连。'});
          const {id,url,account,accessToken}=selected;
          setup={url,account,accessToken,mode:'observe',owner:v.owner,
            groups:Array.isArray(v.groups)?v.groups.map((g:any)=>({id:g?.id,mode:'listen'})):[],keepHistory:false};
          check=async()=>{
            const current=await selectedLocalQQ(root,id);
            return current?.url===url&&current.account===account&&current.accessToken===accessToken;
          };
        }
        instance=openQQ(ctx,database,normal,setup,(reason)=>{
          try{stop(reason);}catch{disconnected='storage-error';}
        },check);
        disconnected='off';
        extra={pictures:instance.pictures()};
      }else if(locate&&instance)extra={pictures:instance.pictures(v.singleRoom)};
      else if(v.action==='stop'&&instance)stop();
      else if(v.action==='clear'&&v.confirmed===true){
        stop();
        try{normal.semantic?.clearQQ();clearQQHistory(database);}
        catch{return send(500,{error:'连接已停止，但本机 QQ 记录未能清除。'});}
      }else if(!locate&&v.action!=='read')return send(400,{error:'无效操作。'});
      const models=(locate||!instance)?chatModels(ctx):undefined;
      const dialogue=settings?await instance?.modelView(signal):undefined;
      if(dialogue&&(v.connection!==instance?.connection||session!==await ctx.sessions.current()||await ctx.sessions.currentPersona()!=='qx'))
        return send(409,{error:'会话已切换，请刷新。'});
      const info=instance?.read(v.action==='read'?v.room:undefined,v.revision)??{connection:null,state:disconnected,rooms:[]};
      send(200,{session,models,...info,...extra,dialogue,tide:tide?.snapshot()});
    }catch{
      if(!signal.aborted&&!res.writableEnded)send(400,{error:'请检查本机 OneBot 地址、账号、独立令牌、群号和模型授权。'});
    }
  });
  return {owner:()=>instance?.owner};
}
