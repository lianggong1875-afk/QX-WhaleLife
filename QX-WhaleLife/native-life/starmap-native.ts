import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {listWorldArchives} from './assets/world-import.mjs';
import {beijing} from './assets/world-schema.mjs';

const base='/plugins/qx-life/starmap/';
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const security="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; media-src blob:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";
const key=(...value:unknown[])=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const trim=(s:unknown,n:number)=>typeof s==='string'?s.trim().slice(0,n):'';
const date=(s:unknown)=>typeof s==='string'&&/^\d{4}-\d\d-\d\d/u.test(s)?s.slice(0,10):
  typeof s==='number'&&Number.isFinite(s)&&Math.abs(s)<=864e13?beijing(s).slice(0,10):'';
const worldKey=/^(?:local|[a-f0-9]{64})$/u;
const refKey=/^[a-f0-9]{64}$/u;
const textName=/\.(?:md|txt)$/iu;
const noteFile=/^(?:room\/)?note\.md$/iu;
const typeByPath=(path:string,archived:boolean)=>{
  const parent=path.split('/').at(-2);
  if(parent==='认识')return 'wiki';
  if(parent==='日记')return 'diary';
  if(parent==='纪要')return 'notes';
  if(!archived)return '';
  if(/^(?:room\/)?认识\//iu.test(path))return 'wiki';
  if(/^diary\//iu.test(path))return 'diary';
  if(/^conversations\//iu.test(path))return 'memory';
  return noteFile.test(path)?'notes':'';
};
const limits={memory:24,diary:16,wiki:16,notes:24};
function reply(res:any,code:number,value:unknown){
  res.writeHead(code,{...headers,'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(value));
}

export function mountStarmap(ctx:any,{trusted,vault,notebook,review}:any){
  function project(session:string,which:string,ref?:string){
    const entries=vault.list();
    const archived=listWorldArchives(vault,entries);
    const selected=archived.find((entry:any)=>entry.id===which);
    if(which!=='local'&&!selected)return null;
    const worlds=[{id:'local',name:'本机私聊与笔记'},...archived.map(({id,name}:any)=>({id,name}))];
    // 与 world-import 的归一化相同；嵌套世界只归最近的源目录。
    const roots=new Map(archived.map((w:any)=>[w.sourceId+'\0'+w.root.normalize('NFC').toLowerCase(),w.id]));
    const list=entries.filter((item:any)=>{
      const dirs=item.name.normalize('NFC').toLowerCase().split('/');
      while(dirs.length){
        dirs.pop();
        const id=roots.get(item.sourceId+'\0'+(dirs.length?dirs.join('/')+'/':''));
        if(id)return id===which;
      }
      return which==='local';
    });
    const rows:Record<string,any[]>={memory:[],diary:[],wiki:[],notes:[]};
    const contents=new Map<string,string>();
    const capacity={...limits};
    let partial=false,truncated=false;
    const add=(kind:keyof typeof limits,id:string,title:string,day:string,body:string)=>{
      if(!body)return;
      if(rows[kind].length>=capacity[kind]){truncated=true;return;}
      const ref=key(session,which,kind,id,title,day,body);
      if(contents.has(ref))return;
      rows[kind].push({id:ref,ref,title:trim(title,80),date:day,text:trim(body,320)});
      contents.set(ref,body);
    };
    let persona:{name:string,role:string,summary:string,traits:string[][]}={name:'千星',role:'本机私聊',summary:'',traits:[]};
    if(which==='local'){
      const {memories,journal}=review();
      // Keep the notebook's existing slots when the daily journal grows.
      capacity.diary+=journal.entries.length;
      if(journal.nextBefore)truncated=true;
      for(const {day,text} of journal.entries){
        add('diary','private-diary-'+day,'生活日记 · '+day,day,text);
      }
      if(memories.length>limits.memory)truncated=true;
      persona.summary=memories.filter((r:any)=>r.kind==='identity').slice(0,2).map((r:any)=>trim(r.text,150)).join(' · ');
      for(const r of memories.slice(0,limits.memory)){
        add('memory',r.id,trim(r.text,40),date(r.observedAt??r.createdAt),r.text);
      }
      const localIds=new Set(list.map((item:any)=>item.id));
      for(const [kind,shelf] of [['diary','diary'],['notes','thought']] as const){
        const page=notebook.view({kind:shelf,limit:limits[kind]});
        if(page.nextOffset!=null)truncated=true;
        for(const r of page.items){
          if(r.status==='unavailable'){partial=true;continue;}
          if(r.assetId&&(!localIds.has(r.assetId)||typeByPath(r.source,false)))continue;
          add(kind,r.id,r.title,r.assetId?date(r.title):date(r.createdAt),r.body||r.title);
        }
      }
    }else{
      persona={name:selected.name,role:'未导入人设',summary:'',traits:[]};
    }
    const depth=selected?selected.root.split('/').length-1:0;
    const files=list.sort((a:any,b:any)=>b.name.localeCompare(a.name));
    for(const item of files){
      const path=depth?item.name.split('/').slice(depth).join('/'):item.name;
      if(!textName.test(path)){
        // 通用导入无法证明会话归属，不读取不明归档。
        if(selected&&/^(?:archive\.sqlite(?:3)?|conversations\/[^/]+\.jsonl)$/iu.test(path))partial=true;
        continue;
      }
      const kind=typeByPath(path,!!selected);
      const isPersona=selected&&path==='persona.md';
      if(!kind&&!isPersona)continue;
      if(kind&&rows[kind].length>=capacity[kind]){truncated=true;continue;}
      if(item.size>128*1024){partial=true;continue;}
      let body;
      try{body=vault.read(item.id,128*1024).toString('utf8');}catch{partial=true;continue;}
      if(isPersona){
        const extract=(h:string)=>body.split(/^#{1,6}\s+/mu).find((x:string)=>x.split('\n')[0]?.trim()===h)?.split('\n').slice(1).join('\n')??'';
        persona={name:trim(extract('名字'),80)||'千星',role:'已继承世界人设',summary:trim(extract('她是谁')||extract('我是谁'),700),traits:['性格','说话方式','愿景','补充'].flatMap(label=>{const value=trim(extract(label),350);return value?[[label,value]]:[];})};
      }else if(kind==='notes'&&noteFile.test(path)){
        const lines=body.split(/\r?\n/u).filter((x:string)=>x.trim());
        if(lines.length>limits.notes)truncated=true;
        for(const [n,line] of lines.slice(-limits.notes).reverse().entries()){
          add(kind,item.id+':'+n,trim(line,38),date(line.trim().replace(/^-\s+/u,'')),line);
        }
      }else if(kind){
        const leaf=path.split('/').at(-1)!.replace(/\.[^.]+$/u,'');
        add(kind,item.id,leaf,date(leaf),body);
      }
    }
    if(ref){
      const content=contents.get(ref);
      return content===undefined?null:{content:content.slice(0,4000),nextOffset:content.length>4000?4000:null};
    }
    return {worlds,world:which,persona,...rows,tools:[],truncated,coverage:partial?'partial':'ready'};
  }

  for(const [name,mime] of [['starmap.html','text/html'],['starmap.css','text/css'],['starmap.js','text/javascript']]){
    const path=new URL('starmap/'+name,import.meta.url);
    ctx.web.page(base+name,async(_req:any,res:any)=>{
      if(!await trusted())return reply(res,403,{error:'请先选择千星的桌面私聊。'});
      const body=await readFile(path);
      res.writeHead(200,{...headers,'Content-Type':mime+'; charset=utf-8','Content-Security-Policy':security});
      res.end(body);
    },name==='starmap.html'?{navigation:true,title:'千星·记忆星图'}:undefined);
  }
  for(const action of ['data.json','read.json']){
    ctx.web.page(base+action,async(req:any,res:any)=>{
      const address=new URL(req.url??'','http://localhost');
      const ref=address.searchParams.get('ref');
      const which=address.searchParams.get('world')??'local';
      if(req.headers['sec-fetch-site']==='cross-site')return reply(res,403,{error:'请在千星桌面打开。'});
      if(!worldKey.test(which)||action==='read.json'&&(!ref||!refKey.test(ref)))return reply(res,400,{error:'无效的世界或记忆。'});
      try{
        const session=await trusted();
        if(!session)return reply(res,403,{error:'请选择千星的本机私聊。'});
        const value=project(session,which,action==='read.json'?ref!:undefined);
        if(!value)return reply(res,404,{error:'记录已撤回或世界已变更，请刷新。'});
        reply(res,200,value);
      }catch{
        if(!res.writableEnded)reply(res,409,{error:'当前资料未读到，请刷新或返回本机世界。'});
      }
    });
  }
}
