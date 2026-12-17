const template = `
<header class="ideas-heading"><div><p class="eyebrow">✦ 私人手记</p><h2>想做的事</h2><p class="ideas-intro">收好愿望与灵感。只在当前私聊里保存，不会自动提醒或执行。</p></div>
<div class="ideas-actions"><button type="button" id="ideas-refresh">刷新</button><button type="button" id="ideas-pause" disabled>暂停计划</button></div></header>
<div class="ideas-workspace"><section class="ideas-surface ideas-add" aria-label="加入清单"><h3>加入清单</h3><form id="ideas-form" class="ideas-form">
<label>类型<select id="ideas-kind"><option value="interest">兴趣</option><option value="wish">愿望</option><option value="todo">想做</option></select></label>
<label class="ideas-grow">事项<input id="ideas-title" maxlength="120" required></label>
<button type="submit" id="ideas-add" class="primary" disabled>加入</button></form></section>
<section class="ideas-surface ideas-list" aria-label="当前清单"><h3>当前清单</h3><p id="ideas-status" role="status" aria-live="polite"></p>
<p id="ideas-empty" class="ideas-intro" hidden><span class="ideas-compass" aria-hidden="true">✧</span><strong>这里等着你的第一个念头</strong><span>想去的地方、想试的事，都可以先记在这里。</span></p><ol id="ideas-items"></ol><button type="button" id="ideas-more" hidden>下一页</button></section></div>
`;
export function mountIdeas(root){
  root.innerHTML=template;
  const elements=new Map([...root.querySelectorAll("[id]")].map(node=>[node.id.slice(6),node]));
  const el=id=>elements.get(id);
  const style=new URL("./home.css",import.meta.url).href;
  if(![...document.querySelectorAll("link[rel=stylesheet]")].some(link=>link.href===style)){
    const link=document.createElement("link");link.rel="stylesheet";link.href=style;document.head.append(link);
  }
  let session=null,data=null,offset=0,busy=false,controls=true;
  const say=text=>{el("status").textContent=text;};
  const label={interest:"兴趣",wish:"愿望",todo:"想做",open:"未安排",planned:"仅计划",completed:"自己确认完成",archived:"已归档"};
  const notes={"session-changed":"当前私聊已切换，请刷新。",paused:"计划已暂停。","queue-full":"当前清单已满。","revision-conflict":"记录刚刚变化，请刷新后再操作。","bad-input":"请检查文字长度和时间。",forbidden:"需要当前千星私聊的本机所有者授权。"};
  const api=async obj=>{
    const r=await fetch(new URL("./state",import.meta.url),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(obj),cache:"no-store"});
    let json;
    try{json=await r.json();}catch{throw Error("操作未完成，请刷新重试。");}
    if(!r.ok){
      if(r.status===401||r.status===403||json.error==="session-changed"){
        session=null;data=null;el("items").replaceChildren();el("more").hidden=true;el("empty").hidden=true;
      }
      throw Error(notes[json.error]??"操作未完成，请刷新重试。");
    }
    return json;
  };
  const local=ms=>new Date(ms).toLocaleString();
  const button=(text,fn)=>{const e=document.createElement("button");e.textContent=text;e.addEventListener("click",()=>run(fn));return e;};
  function render(){
    el("pause").textContent=data.paused?"恢复计划":"暂停计划";
    el("items").replaceChildren();
    el("more").hidden=data.nextOffset===null;
    el("empty").hidden=data.items.length>0;
    for(const row of data.items){
      const li=document.createElement("li"), body=document.createElement("p"), actions=document.createElement("div");
      actions.className="ideas-actions";body.className="ideas-title";
      body.textContent=row.title;
      const tag=document.createElement("span");tag.className="ideas-tag";tag.textContent=label[row.kind]+" · "+label[row.status];
      const head=document.createElement("div");head.className="ideas-row-heading";head.append(body,tag);li.append(head);
      if(row.plannedAt!==null){
        const time=document.createElement("p");
        time.className="ideas-meta";time.textContent=`计划时间：${local(row.plannedAt)}。不等于已完成。`;
        li.append(time);
      }
      if(row.actual){
        const proof=document.createElement("p");
        proof.className="ideas-meta";proof.textContent=`自己确认：${row.actual.description}（填写时间 ${local(row.actual.reportedAt)}）`;
        li.append(proof);
      }
      if(["open","planned"].includes(row.status)){
        if(row.kind!=="interest"){
          if(!data.paused){
            const input=document.createElement("input");input.type="datetime-local";input.setAttribute("aria-label","计划时间");
            actions.append(input,button("记录计划",async()=>{
              const plannedAt=new Date(input.value).getTime();
              if(!Number.isFinite(plannedAt)){say("先选择计划日期与时间。");return;}
              await change(row,{action:"plan",plannedAt});
            }));
          }
          if(row.status==="planned")actions.append(button("撤下计划",()=>change(row,{action:"unplan"})));
          const proof=document.createElement("input");proof.maxLength=200;proof.setAttribute("aria-label","完成说明");
          actions.append(proof,button("我确认确实已做",async()=>{
            if(!proof.value.trim()){say("先填写简短完成说明。");return;}
            await change(row,{action:"complete",description:proof.value,confirmed:true});
          }));
        }
        actions.append(button("归档",()=>change(row,{action:"archive"})));
        li.append(actions);
      }
      el("items").append(li);
    }
  }
  async function read(){
    data=await api({action:"read",session,offset});render();
  }
  async function change(row,op){
    await api({...op,session,id:row.id,rev:row.rev});
    offset=0;await read();say("已保存。");
  }
  async function run(fn){
    if(busy)return;busy=true;
    try{await fn();}catch(e){say(e.message);controls=false;}
    finally{busy=false;el("pause").disabled=!session||!controls;el("add").disabled=!session||!controls;}
  }
  el("refresh").addEventListener("click",()=>run(async()=>{
    session=null;
    el("items").replaceChildren();
    const fresh=await api({action:"locate"});session=fresh.session;
    offset=0;await read();controls=true;say(data.paused?"当前私聊计划已暂停。":"已打开当前私聊清单。");
  }));
  el("pause").addEventListener("click",()=>run(async()=>{
    await api({action:"pause",session,paused:!data.paused,version:data.version});await read();
    say(data.paused?"已暂停新增计划。不改变原有记录。":"已恢复计划。");
  }));
  el("form").addEventListener("submit",event=>{event.preventDefault();return run(async()=>{
    const result=await api({action:"add",session,kind:el("kind").value,title:el("title").value});
    offset=0;el("title").value="";await read();say(result.duplicate?"清单已有同一事项，未重复新增。":"已加入。");
  });});
  el("more").addEventListener("click",()=>run(async()=>{if(data?.nextOffset!=null){offset=data.nextOffset;await read();}}));
  el("refresh").click();
}
const standalone=document.querySelector("main[data-ideas]");
if(standalone)mountIdeas(standalone);
