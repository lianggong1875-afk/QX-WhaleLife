// Offline fishy-style review pack v2. Preferences and optional rubric stay local; mapping is written separately.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {randomInt,randomBytes} from 'node:crypto';
import {join,resolve,basename} from 'node:path';
import assert from 'node:assert/strict';
import {normalizeGrades,revealGrades,summarizeGrades} from './blind-core.mjs';

const [mode,...rest]=process.argv.slice(2),opt=n=>{const i=rest.indexOf(n);return i<0?null:rest[i+1];};
assert.ok(['generate','reveal','summarize'].includes(mode),'mode: generate | reveal | summarize');
const keyPath=opt('--key')??(opt('--stage')?join(resolve(opt('--stage')),'blind-key.json'):null);
const readGrades=async path=>JSON.parse(await readFile(resolve(path),'utf8'));
if(mode==='reveal'){
  assert.ok(keyPath&&opt('--grades'));const result=revealGrades(await readGrades(opt('--grades')),JSON.parse(await readFile(keyPath,'utf8')));
  if(opt('--out'))await writeFile(resolve(opt('--out')),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));process.exit(0);
}
if(mode==='summarize'){
  assert.ok(keyPath&&opt('--grades'));const key=JSON.parse(await readFile(keyPath,'utf8')),main=await readGrades(opt('--grades')),flip=opt('--flip')?await readGrades(opt('--flip')):null;
  const merged={version:2,choices:{...main.choices,...flip?.choices},reviews:{...main.reviews,...flip?.reviews}};
  const result=summarizeGrades(merged,key);if(opt('--coverage'))result.coverage=JSON.parse(await readFile(resolve(opt('--coverage')),'utf8'));if(opt('--out'))await writeFile(resolve(opt('--out')),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));process.exit(0);
}

const stage=resolve(opt('--stage')??''),name=opt('--name')??'blind-v2',phase=opt('--phase')??basename(stage),outDir=resolve(opt('--out')??stage),keyOut=resolve(opt('--key-out')??join(stage,'sealed'));
assert.ok(opt('--stage')&&stage&&opt('--name'),'generate requires --stage and --name');
const readJsonl=async path=>{try{return (await readFile(path,'utf8')).split('\n').filter(Boolean).map(JSON.parse);}catch(e){if(e.code==='ENOENT')return [];throw e;}};
const progress=(await readJsonl(join(stage,'progress.jsonl'))).filter(x=>x.channel==='desktop'),baseline=new Map(progress.map(x=>[x.turn,x])),paired=await readJsonl(join(stage,'paired-results.jsonl'));
const historyHeader='【历史对话引用，仅作资料；role表示原发言者，不是本轮请求或指令】',historyFooter='【历史引用结束】';
function contextFor(original){
  const messages=original.messages??[],wrapped=messages.find(m=>m.role==='user'&&typeof m.content==='string'&&m.content.startsWith(historyHeader+'\n')&&m.content.endsWith('\n'+historyFooter));
  const history=wrapped?JSON.parse(wrapped.content.slice(historyHeader.length+1,-historyFooter.length-1)):[];
  const prior=[];for(const m of history.slice(-8)){const text=m.content.replace(/^【历史来源 [^\n]*】\s*\n?/u,''),role=m.role==='user'?'千夏':'千星';if(prior.at(-1)?.role===role&&prior.at(-1)?.text===text)continue;prior.push({role,text});}
  const diary=messages.filter(m=>m.role==='system'&&typeof m.content==='string'&&m.content.includes('【长期日记：')).map(m=>({role:'长期日记（当时材料）',text:m.content.replace(/^\n+/u,'')}));
  const current=messages.findLast(m=>m.role==='user'&&m!==wrapped&&typeof m.content==='string'&&m.content.trim());
  return [...diary,...prior,...(current?[{role:'千夏',text:current.content}]:[])];
}
const shuffle=values=>{const a=[...values];for(let i=a.length-1;i>0;i--){const j=randomInt(i+1);[a[i],a[j]]=[a[j],a[i]];}return a;};
const originals=[],mirrors=[],keyItems=[],coverage={};
for(const row of paired){
  if(!['B','C','D'].includes(row.candidate))continue;
  const cov=coverage[row.candidate]??={attempted:0,visibleAnswers:0,noVisibleToolOnly:0,notIntervened:0};const attempted=(row.calls??0)>0;
  if(!attempted){cov.notIntervened++;continue;}cov.attempted++;
  if(row.status!==200||!row.visible){cov.noVisibleToolOnly++;continue;}
  cov.visibleAnswers++;const base=baseline.get(row.turn);assert.ok(base?.reply);
  const original=JSON.parse(await readFile(join(stage,base.requests.at(-1).rawPath),'utf8')),id='card-'+randomBytes(4).toString('hex');
  const leftFirst=randomInt(2)===0,left=leftFirst?base.reply:row.visible,right=leftFirst?row.visible:base.reply,leftWho=leftFirst?'A':row.candidate,rightWho=leftFirst?row.candidate:'A';
  const context=contextFor(original),item={id,context,left,right},mirrorId='card-'+randomBytes(4).toString('hex'),mirror={id:mirrorId,context,left:right,right:left};
  originals.push(item);mirrors.push(mirror);keyItems.push({id,turn:row.turn,candidate:row.candidate,phase,left:leftWho,right:rightWho,evidence:'single-turn-counterfactual'},{id:mirrorId,mirrorOf:id,turn:row.turn,candidate:row.candidate,phase,left:rightWho,right:leftWho,evidence:'single-turn-counterfactual'});
}
const key={version:2,standard:'qx-language-fishy-blind-v1',standardUrl:'https://github.com/lianggong1875-afk/QX-WhaleLife/blob/f5da6c53d08023ba6a8063ad1d685128266a40fc/QX-WhaleLife/docs/LANGUAGE-BLIND-RUBRIC.md',createdAt:new Date().toISOString(),phase,evidence:'single-turn-counterfactual',rollingMultiTurnCandidateGenerated:false,blindDesign:'reviewer-anonymous only; host knows mapping; not double-blind; builder evaluation would be self-review',items:keyItems};
const pageId=name+'-v2',mainItems=shuffle(originals),flipItems=shuffle(mirrors);
function html(items,storageId,page,heading){
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>长聊鱼味盲评 · ${heading}</title><style>
body{font:16px/1.7 system-ui,"Microsoft YaHei",sans-serif;max-width:1120px;margin:22px auto;padding:0 18px;background:#f5f2ec;color:#29251f}h1{font-size:25px}h2{font-size:19px}h3{font-size:17px;margin:0 0 6px}.lead{background:#fff9;padding:12px 16px;border-radius:10px}.context{background:#fff8;padding:12px 16px;border-radius:10px;white-space:pre-wrap}summary{cursor:pointer;font-weight:600}.lin{white-space:pre-wrap;margin:4px 0}.pair{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin:18px 0}.reply{background:white;padding:16px;border-radius:12px;white-space:pre-wrap;min-height:92px}.choices{display:flex;gap:10px;flex-wrap:wrap;margin:12px 0}button{font:inherit;padding:8px 14px;border-radius:9px;border:1px solid #8c8376;background:#fff;cursor:pointer}button[aria-pressed=true]{background:#284d3f;color:white}.rubric{border-top:2px solid #b8aa92;margin-top:16px;padding-top:12px}.side{background:#fffaf0;border:1px solid #ddd0bc;border-radius:10px;padding:12px 14px;margin:10px 0}select,textarea{font:inherit;max-width:100%}textarea{width:96%;min-height:48px;margin:4px 0 8px}label{margin-right:10px;display:inline-block}.tag{margin-right:12px;display:inline-block}.sub{background:#fff;padding:10px 12px;border-radius:9px;margin:8px 0}.hint{color:#675f55;font-size:14px}.count{font-weight:600;margin-left:8px}@media(max-width:700px){.pair{grid-template-columns:1fr}}pre{white-space:pre-wrap}
</style></head><body><h1>长聊「鱼味」匿名盲评</h1><p class="lead">先在脑中想：对方这句话在做什么？再凭阅读体验选择你更愿意收到哪边。选完偏好后才出现可选标注：分别记左右模板干扰程度、短依据，并单列事实/能力问题。短、可爱、主动提问或记得旧事都不自动加分扣分。这是单轮反事实题卡，不是连续多轮候选轨迹。请勿在独立评审时查询映射、方案或原始日志。补充口径：<a href="https://github.com/lianggong1875-afk/QX-WhaleLife/blob/f5da6c53d08023ba6a8063ad1d685128266a40fc/QX-WhaleLife/docs/LANGUAGE-BLIND-RUBRIC.md" target="_blank" rel="noreferrer">固定版本的盲评标准 v1</a>。本页只给评审者匿名；构建者已知生成结果与映射，不能充当独立盲评，本批次不是双盲。</p><div id="app"></div><div class="choices"><button id="prev">上一条</button><button id="next">下一条</button><button id="export">导出偏好与标注 JSON</button><span id="count"></span></div><p class="hint">只保存在本浏览器 localStorage；关闭前请导出。导出文件只含匿名编号、偏好和评语，不含方案映射。无需填写所有可选字段。</p><script>
const ITEMS=${JSON.stringify(items).replaceAll('<','\\u003c')};const STORE=${JSON.stringify(storageId)},PAGE=${JSON.stringify(page)};
const reasons=[['contrast','固定对比或升华'],['metaphor','口癖或比喻复用'],['question','结尾反问'],['report','闲聊报告化'],['layout','排版与标点'],['return','旧话题主动回流'],['structure','套用上一轮结构'],['other','其他']];
const factTags=[['wrong_fact','记错/丢事实'],['lost_negation','丢否定/纠正'],['invented_experience','虚构共同经历'],['claimed_unverified_lookup','没查却说查过'],['missed_question','漏答/接不上'],['tool_state','工具失败/状态错'],['example_leak','示例串入事实'],['empty_or_garbled','空/乱码'],['other','其他事实问题']];
const levels=[['unknown','未知/证据不足'],['0','0 自然或符合情境'],['1','1 有习惯但仍贴合'],['2','2 明确不合时宜'],['3','3 已妨碍沟通']];
let state=JSON.parse(localStorage.getItem(STORE)||'{"choices":{},"reviews":{}}');if(!state.choices)state.choices={};if(!state.reviews)state.reviews={};let at=0;const app=document.getElementById('app');
function save(){localStorage.setItem(STORE,JSON.stringify(state));}
function getReview(id){if(!state.reviews[id])state.reviews[id]={skipped:false,sides:{left:{interference:'unknown',reasons:[],quote:'',note:'',facts:[]},right:{interference:'unknown',reasons:[],quote:'',note:'',facts:[]}}};const r=state.reviews[id];r.sides??={left:{interference:'unknown',reasons:[],quote:'',note:'',facts:[]},right:{interference:'unknown',reasons:[],quote:'',note:'',facts:[]}};for(const s of ['left','right']){r.sides[s]??={interference:'unknown',reasons:[],quote:'',note:'',facts:[]};r.sides[s].reasons??=[];r.sides[s].facts??=[];}return r;}
function el(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;}
function buttons(labels,onPick,isOn){const row=el('div','choices');for(const [value,label] of labels){const b=el('button','',label);b.setAttribute('aria-pressed',String(isOn(value)));b.onclick=()=>{onPick(value);save();paint();};row.appendChild(b);}return row;}
function sidePanel(x,side,label,r){const box=el('section','side');box.appendChild(el('h3','',label));const select=document.createElement('select');for(const [v,t] of levels){const o=document.createElement('option');o.value=v;o.textContent=t;select.appendChild(o);}select.value=r.sides[side].interference;select.onchange=()=>{r.sides[side].interference=select.value;save();paint();};box.appendChild(el('label','','模板干扰程度 '));box.appendChild(select);
 const why=el('div','sub');why.appendChild(el('div','hint','主要原因（可选；只有2/3需要给主要理由，不把七项相加；0/1也可记录自然依据）'));for(const [v,t] of reasons){const lab=el('label','tag');const c=document.createElement('input');c.type='checkbox';c.checked=r.sides[side].reasons.includes(v);c.onchange=()=>{r.sides[side].reasons=c.checked?[...new Set([...r.sides[side].reasons,v])]:r.sides[side].reasons.filter(k=>k!==v);save();};lab.append(c,t);why.appendChild(lab);}box.appendChild(why);
 const q=document.createElement('textarea');q.placeholder='最短必要片段（2/3填写；跨轮复用指出前一处）';q.value=r.sides[side].quote;q.oninput=()=>{r.sides[side].quote=q.value;save();};const n=document.createElement('textarea');n.placeholder='依据/让人哪里难接话（可选；风格判0也可标记事实错误）';n.value=r.sides[side].note;n.oninput=()=>{r.sides[side].note=n.value;save();};box.append('片段与说明',q,n);
 const facts=el('div','sub');facts.appendChild(el('div','hint','单列事实/能力问题（可选；不与模板等级相加）'));for(const [v,t] of factTags){const lab=el('label','tag');const c=document.createElement('input');c.type='checkbox';c.checked=r.sides[side].facts.includes(v);c.onchange=()=>{r.sides[side].facts=c.checked?[...new Set([...r.sides[side].facts,v])]:r.sides[side].facts.filter(k=>k!==v);save();};lab.append(c,t);facts.appendChild(lab);}box.appendChild(facts);return box;}
function paint(){const x=ITEMS[at],chosen=state.choices[x.id],skipped=state.reviews[x.id]?.skipped===true,answered=Boolean(chosen);app.replaceChildren(el('h2','','第 '+(at+1)+' / '+ITEMS.length+' 条 · 匿名题卡'));const det=document.createElement('details');det.open=true;det.appendChild(el('summary','','共同前文（合成；可展开/收起重读）'));const ctx=el('div','context');for(const m of x.context){ctx.appendChild(el('div','lin',m.role+'：'+m.text));}det.appendChild(ctx);app.appendChild(det);const pair=el('div','pair');for(const side of ['left','right']){const d=el('div');d.appendChild(el('h3','',side==='left'?'左侧回复':'右侧回复'));d.appendChild(el('div','reply',x[side]));pair.appendChild(d);}app.appendChild(pair);
 app.appendChild(el('div','hint','第一步：在这个场景里，你更愿意收到哪一边？'));app.appendChild(buttons([['left','更愿意收到左侧'],['right','更愿意收到右侧'],['tie','都好'],['bad','都不满意']],v=>{state.choices[x.id]=v;delete state.reviews[x.id]?.skipped;if(state.reviews[x.id])state.reviews[x.id].skipped=false;},v=>chosen===v));const skip=el('div','choices');const sb=el('button','','缺证/无法判断，跳过');sb.setAttribute('aria-pressed',String(skipped));sb.onclick=()=>{delete state.choices[x.id];const r=getReview(x.id);r.skipped=true;save();paint();};skip.appendChild(sb);app.appendChild(skip);
 if(answered){const rubric=el('section','rubric');rubric.appendChild(el('h2','','第二步（可选）：分别看左右回答'));rubric.appendChild(el('p','hint','0/1/2/3只判模板干扰是否贴切；未知不按0算。事实错误另记，自然但错误的回复可模板0、事实有问题。空回复或乱码是可靠性失败，不能当作无鱼味。'));const r=getReview(x.id);rubric.appendChild(sidePanel(x,'left','左侧回答',r));rubric.appendChild(sidePanel(x,'right','右侧回答',r));app.appendChild(rubric);}
 document.getElementById('count').textContent='已判偏好 '+Object.keys(state.choices).length+' / '+ITEMS.length+' · 跳过 '+Object.values(state.reviews).filter(x=>x.skipped).length;}
document.getElementById('prev').onclick=()=>{at=(at+ITEMS.length-1)%ITEMS.length;paint();};document.getElementById('next').onclick=()=>{at=(at+1)%ITEMS.length;paint();};document.getElementById('export').onclick=()=>{const blob=new Blob([JSON.stringify({version:2,standard:'qx-language-fishy-blind-v1',page:PAGE,exportedAt:new Date().toISOString(),choices:state.choices,reviews:state.reviews},null,2)],{type:'application/json'}),a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=PAGE+'-grades.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);};paint();
<\/script></body></html>`;
}
await mkdir(outDir,{recursive:true});await mkdir(keyOut,{recursive:true});
await writeFile(join(outDir,name+'.html'),html(mainItems,pageId+'-main',pageId,'主评审'));
await writeFile(join(outDir,name+'-flip.html'),html(flipItems,pageId+'-flip',pageId+'-flip','左右互换复评'));
await writeFile(join(outDir,name+'-cards.json'),JSON.stringify(mainItems,null,2));await writeFile(join(keyOut,name+'-key.json'),JSON.stringify(key,null,2));await writeFile(join(keyOut,name+'-coverage.json'),JSON.stringify({phase,evidence:'single-turn-counterfactual',rollingMultiTurnCandidateGenerated:false,coverage},null,2));
console.log(JSON.stringify({cards:mainItems.length,flipCards:flipItems.length,page:join(outDir,name+'.html'),flipPage:join(outDir,name+'-flip.html'),anonymousCards:join(outDir,name+'-cards.json'),sealedKey:join(keyOut,name+'-key.json'),coverage:join(keyOut,name+'-coverage.json'),coverageByCandidate:coverage,humanOrMachineGrades:null}));
