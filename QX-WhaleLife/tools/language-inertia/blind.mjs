// Builds an offline randomized side-by-side review page. Mapping stays in private evidence directory.
import {readFile,writeFile} from 'node:fs/promises';
import {randomInt} from 'node:crypto';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';

const [mode,...rest]=process.argv.slice(2),stage=resolve(rest[rest.indexOf('--stage')+1]??'');
assert.ok(['generate','reveal'].includes(mode)&&rest.includes('--stage'));
const readJsonl=async name=>{try{return (await readFile(join(stage,name),'utf8')).split('\n').filter(Boolean).map(JSON.parse);}catch(e){if(e.code==='ENOENT')return [];throw e;}};
if(mode==='reveal'){
  const file=rest[rest.indexOf('--grades')+1];assert.ok(file);const grades=JSON.parse(await readFile(file,'utf8')),key=JSON.parse(await readFile(join(stage,'blind-key.json'),'utf8'));
  const revealed=Object.entries(grades.choices??{}).map(([id,choice])=>{const row=key.items.find(x=>x.id===id);assert.ok(row,'unknown blind id '+id);return {id,choice,revealed:choice==='left'?row.left:choice==='right'?row.right:choice};});
  console.log(JSON.stringify({graded:revealed.length,unrated:key.items.length-revealed.length,revealed},null,2));process.exit(0);
}
const progress=(await readJsonl('progress.jsonl')).filter(x=>x.channel==='desktop'),baseline=new Map(progress.map(x=>[x.turn,x])),paired=await readJsonl('paired-results.jsonl');
const items=[],key={version:1,createdAt:new Date().toISOString(),items:[]};
for(const row of paired){
  if(!['B','C','D'].includes(row.candidate)||row.status!==200||!row.visible||!row.triggered&&row.calls===0)continue;
  const base=baseline.get(row.turn);assert.ok(base?.reply);
  const original=JSON.parse(await readFile(join(stage,base.requests.at(-1).rawPath),'utf8'));
  const context=original.messages.filter(m=>['user','assistant'].includes(m.role)&&typeof m.content==='string'&&m.content.trim()).slice(-9,-1).map(m=>({role:m.role==='user'?'千夏':'千星',text:m.content}));
  const leftFirst=randomInt(2)===0,id='item-'+String(items.length+1).padStart(3,'0');
  const left=leftFirst?base.reply:row.visible,right=leftFirst?row.visible:base.reply;
  items.push({id,context,left,right});key.items.push({id,turn:row.turn,candidate:row.candidate,left:leftFirst?'A':row.candidate,right:leftFirst?row.candidate:'A'});
}
key.items=key.items;await writeFile(join(stage,'blind-key.json'),JSON.stringify(key,null,2));await writeFile(join(stage,'blind-input.json'),JSON.stringify(items,null,2));
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>长聊回复盲评</title><style>body{font:16px/1.7 system-ui,"Microsoft YaHei",sans-serif;max-width:1100px;margin:24px auto;padding:0 18px;background:#f5f2ec;color:#29251f}h1{font-size:24px}.context{background:#fff8;padding:12px 16px;border-radius:10px;white-space:pre-wrap}.pair{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin:18px 0}.reply{background:white;padding:16px;border-radius:12px;white-space:pre-wrap;min-height:92px}.choices{display:flex;gap:10px;flex-wrap:wrap}button{font:inherit;padding:8px 16px;border-radius:9px;border:1px solid #8c8376;background:#fff;cursor:pointer}button[aria-pressed=true]{background:#284d3f;color:white}.done{color:#284d3f;font-weight:bold}@media(max-width:700px){.pair{grid-template-columns:1fr}}pre{white-space:pre-wrap}</style><h1>回复盲评</h1><p>每次只看到一个真实合成情境的前文与两条匿名回复。选更自然、接得上前文、不丢共同经历的一条；也可以选都好或都不满意。页面不显示方案、模型或评分。评分只在本页内存中，离开前导出 JSON。</p><div id="app"></div><div class="choices"><button id="prev">上一条</button><button id="next">下一条</button><button id="export">导出评分</button><span id="count"></span></div><script>
const items=${JSON.stringify(items).replaceAll('<','\\u003c')};let at=0;const choices=JSON.parse(localStorage.getItem('qx-language-blind')||'{}');const el=document.getElementById('app');
function paint(){const x=items[at],ctx=document.createElement('div');ctx.className='context';ctx.textContent='必要前文（合成）\\n'+(x.context.map(m=>m.role+'：'+m.text).join('\\n')||'（无）');el.replaceChildren(ctx);
 for(const side of ['left','right']){const d=document.createElement('div'),h=document.createElement('h3'),r=document.createElement('div');h.textContent=side==='left'?'回复 A':'回复 B';r.className='reply';r.textContent=x[side];d.append(h,r);(el.querySelector('.pair')||el.appendChild(Object.assign(document.createElement('div'),{className:'pair'}))).appendChild(d);}
 const bar=document.createElement('div');bar.className='choices';for(const [v,label] of [['left','左更好'],['right','右更好'],['tie','都好'],['bad','都不满意']]){const b=document.createElement('button');b.textContent=label;b.setAttribute('aria-pressed',String(choices[x.id]===v));b.onclick=()=>{choices[x.id]=v;localStorage.setItem('qx-language-blind',JSON.stringify(choices));paint();};bar.appendChild(b);}el.appendChild(bar);document.getElementById('count').textContent='第 '+(at+1)+' / '+items.length+' 条 · 已评 '+Object.keys(choices).length;}
document.getElementById('prev').onclick=()=>{at=(at+items.length-1)%items.length;paint();};document.getElementById('next').onclick=()=>{at=(at+1)%items.length;paint();};document.getElementById('export').onclick=()=>{const blob=new Blob([JSON.stringify({version:1,choices},null,2)],{type:'application/json'}),a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='blind-grades.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);};paint();
<\/script></html>`;
if(items.length)await writeFile(join(stage,'blind.html'),html);
console.log(JSON.stringify({items:items.length,blindPage:items.length?join(stage,'blind.html'):null,key:items.length?join(stage,'blind-key.json'):null,machineOrHumanGrades:null}));
