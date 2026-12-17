export function apply(ctx: any) {
  if (!ctx.sessions.isolatedContext || !ctx.sessions.transientTaskData ||
      typeof ctx.sessions.registerContextProvider !== "function") throw Error("Missing QX host capabilities");
  const adapter = ctx.channels.register({
    id:"qx-local", account:"local", persona:"qx", permission:"off",
    async send() { /* transport is the synchronous local HTTP response; no external publication */ },
  });
  let reference:string|null=null;
  let chatTail=Promise.resolve();
  ctx.sessions.registerContextProvider(({channel,personaId}:any) =>
    channel==="qx-local" && personaId==="qx" ? reference : null);
  ctx.tools.register({
    name:"qx_text_stats", description:"统计当前任务提供的文字，不访问文件和网络。",
    schema:{text:{type:"string"}}, danger:"safe",
    run(args:any) {
      if (typeof args.text!=="string" || args.text.length>4000) throw Error("无效的任务材料");
      const paragraphs=args.text.trim().split(/\r?\n\s*\r?\n/).filter(Boolean).length;
      return {characters:[...args.text].length,paragraphs};
    },
  });
  ctx.provide("qx-trial",{
    chat(message:any, scopedReference:string|null,signal:AbortSignal) {
      // Provider only observes an immutable copy for this serialized turn.
      const run=chatTail.then(async()=>{
        reference=typeof scopedReference==="string"&&scopedReference.length<=2048?scopedReference:null;
        try{signal.throwIfAborted();return await adapter.receive(message,{signal});}finally{reference=null;}
      });
      chatTail=run.then(()=>{},()=>{});
      return run;
    },
    async execute(text:string,signal:AbortSignal) {
      const sessionId=await ctx.sessions.create("独立工程任务");
      return ctx.sessions.runTransient({sessionId,persona:"qx",permission:"ask",signal,
        text:"整理本次任务材料，必要时使用 qx_text_stats；直接返回简明条目。不要推定经过外部验证。",
        task:{data:{material:text}},context:{mode:"isolated",tools:["qx_text_stats"]}});
    },
  });
}
