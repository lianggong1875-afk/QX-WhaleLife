/** 试验网关通过 IPC 拉起的单房间隔离工作子进程，负责启动宿主插件并按消息 ID 追踪可中止的对话/任务执行；不直接监听外部端口，依赖 policy.mjs。 */
import {cp, mkdir, writeFile} from "node:fs/promises";
import {randomBytes} from "node:crypto";
import {resolve,join} from "node:path";
import {pathToFileURL} from "node:url";
import {persona} from "./policy.mjs";
const [hostRoot,root,kind]=process.argv.slice(2);
const send = (value)=>process.connected && process.send(value);
let app, closed=false;
const active=new Map();
try {
  if (!["private","group","engineering"].includes(kind)||!hostRoot||!root) throw Error("invalid boot envelope");
  await mkdir(join(root,"config"),{recursive:true});
  await mkdir(join(root,"plugins"),{recursive:true});
  await cp(new URL("./plugin",import.meta.url),join(root,"plugins","qx-trial"),{recursive:true,force:true});
  await writeFile(join(root,"persona.md"),persona);
  const profile=process.env.QX_WORKER_PROFILE ? JSON.parse(process.env.QX_WORKER_PROFILE) : null;
  delete process.env.QX_WORKER_PROFILE;
  const model=profile?.model ?? "qx-demo";
  await writeFile(join(root,"config","config.json"),JSON.stringify({
    log:{level:"error"},web:{host:"127.0.0.1",port:0,open_browser_on_start:false, lan_enabled:false,password:randomBytes(32).toString("hex")},
    providers:[{id:"qx",api_key:profile?.apiKey??"synthetic",base_url:profile?.baseUrl??"http://127.0.0.1:1/v1"}],
    models:[{id:"model",provider:"qx",model,type:"chat",enabled:true,context_window:16000}],
    model_bindings:{chat:"model"},personas:{qx:{name:"千星",file:"persona.md",model:"model",permission:"ask"}},
    channels:{web:{persona:"qx",permission:"off"}},
    memory:{root:"memory",diary_enabled:false,history_scope:"session"},
  }),{mode:0o600});
  const {boot}=await import(pathToFileURL(resolve(hostRoot,"core/index.ts")));
  app=await boot(root);
  if (!profile) app.llm.chat=async (req)=>{
    if (kind==="engineering") {
      const tool=req.messages.findLast(m=>m.role==="tool");
      if (tool) {
        const r=JSON.parse(tool.content);
        if (!r.ok) throw Error("演示工具未执行");
        return {text:`已整理本次材料：共 ${r.result.characters} 字符，${r.result.paragraphs} 段（离线演示）。`,toolCalls:[]};
      }
      const prompt=req.messages.map(m=>typeof m.content==="string"?m.content:"").join("\n");
      const match=prompt.match(/"material"\s*:\s*("(?:\\.|[^"\\])*")/);
      if(!match) throw Error("missing task material");
      return {text:"",toolCalls:[{id:"qx-stats",name:"qx_text_stats",arguments:JSON.stringify({text:JSON.parse(match[1])})}]};
    }
    const last=req.messages.findLast(m=>m.role==="user");
    return {text:"千星（离线演示）收到了：" + (typeof last?.content==="string"?last.content:"").slice(0,250),toolCalls:[]};
  };
  const get=()=>app.runtime.services.get("qx-trial")?.value;
  if(!get()) throw Error("QX plugin did not load");
  process.on("message",async (m)=>{
    if (m?.op==="stop") { await close(); return; }
    if (m?.op==="abort") { active.get(m.req)?.abort(); return; }
    const ctl=new AbortController();
    active.set(m.req,ctl);
    try {
      if (closed) throw Error("closing");
      let value;
      if (m.op==="chat" && kind!=="engineering") {
        const v=await get().chat(m.data.message,m.data.reference,ctl.signal);
        // 'sent' here means only local adapter completed; no QQ acknowledgement.
        value={status:v.status==="sent"?"generated":v.status,text:v.text,duplicate:!!v.duplicate,sessionId:v.sessionId};
      } else if(m.op==="execute" && kind==="engineering") value=await get().execute(m.data.text,ctl.signal);
      else throw Error("unsupported operation");
      send({req:m.req,ok:true,value});
    } catch { send({req:m.req,ok:false}); }
    finally { active.delete(m.req); }
  });
  send({ready:true,identity:"qx"});
} catch (error) {
  console.error(error instanceof Error?error.message:"WhaleLife boot failed");
  send({ready:false});
  await close();
}
async function close(){
  if(closed) return;
  closed=true;
  for(const ctl of active.values()) ctl.abort();
  try {await app?.close();} finally {if(process.connected) process.disconnect();}
}
process.on("disconnect",()=>void close());
