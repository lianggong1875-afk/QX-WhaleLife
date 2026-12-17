import {readJson} from "./native-v07.ts";
import {readTrialBinding} from "./move-v10/trial-gate.mjs";
import {archiveSearch,snapshotActive,trialStatus} from "./move-v10/ledger.mjs";

export function mountMovePage(ctx:any,{dataRoot,isolatedMove}:any){
  ctx.web.api("/plugins/qx-life/move-status",async(req:any,res:any,{signal}:any)=>{
    const send=(status:number,value:any)=>{
      res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});
      res.end(JSON.stringify(value));
    };
    try{
      const op=await readJson(req,signal,3000);
      if(!isolatedMove)return op.action==="locate"?send(200,{trial:false}):send(403,{error:"试迁历史不在普通环境开放。"});
      const session=await ctx.sessions.current();
      if(typeof session!=="string"||!/^web_[a-f0-9]{32}$/u.test(session)||await ctx.sessions.currentPersona()!=="qx")
        return send(403,{error:"请先进入千星本机试迁私聊。"});
      signal.throwIfAborted();
      let binding:any=null;
      try{binding=readTrialBinding(dataRoot);}catch{}
      if(op.action==="locate"){
        return send(200,{trial:true,session,linked:binding?.sessionId===session});
      }
      if(!binding||binding.sessionId!==session||op.session!==session)
        return send(409,{error:"当前私聊不是这份试迁的绑定会话。"});
      if(op.action==="read"){
        const counts=trialStatus(binding);
        const snapshot=snapshotActive(binding);
        return send(200,{trial:true,projection:snapshot.projection,selected:snapshot.records.length,
          batches:counts.batches.filter((b:any)=>binding.batches.includes(b.batchId)).map((b:any)=>({retracted:b.retractedAt!==null,records:b.recordCount??b.selected??null})),
          automatedReminders:false,nativeHistoryInModel:false});
      }
      if(op.action==="archive"&&op.confirmLocal===true){
        if(typeof op.query!=="string"||op.query.trim().length<2||op.query.length>120)return send(400,{error:"请输入要追溯的词。"});
        const results=archiveSearch({...binding,query:op.query,limit:5});
        return send(200,{historyOnly:true,results});
      }
      return send(400,{error:"无效的试迁查询。"});
    }catch{if(!signal.aborted&&!res.writableEnded)send(400,{error:"试迁资料不可读。请检查隔离账本是否还在。"});}
  });
}
