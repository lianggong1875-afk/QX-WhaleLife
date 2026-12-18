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
const limits={memory:24,diary:16,wiki:64,notes:24};
type StarmapKind=keyof typeof limits;
const kinds=Object.keys(limits) as StarmapKind[];
function reply(res:any,code:number,value:unknown){
  res.writeHead(code,{...headers,'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(value));
}

export function mountStarmap(ctx:any,{trusted,vault,notebook,review}:any){
  function project(session:string,which:string,ref?:string,opts:{offset?:number,limit?:number,kind?:StarmapKind,query?:string,readOffset?:number}={}){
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
    const rows:Record<StarmapKind,any[]>={memory:[],diary:[],wiki:[],notes:[]};
    const seen:Record<StarmapKind,number>={memory:0,diary:0,wiki:0,notes:0};
    const contents=new Map<string,string>();
    const offset=opts.offset??0;
    const filterKind=opts.kind;
    const needle=opts.query?opts.query.trim().toLowerCase():'';
    const capacity={...limits};
    if(opts.limit!==undefined){
      for(const k of kinds)capacity[k]=opts.limit;
    }
    let partial=false,truncated=false;
    const add=(kind:StarmapKind,id:string,title:string,day:string,body:string)=>{
      if(!body)return;
      if(filterKind&&filterKind!==kind)return;
      if(needle&&!title.toLowerCase().includes(needle)&&!body.toLowerCase().includes(needle))return;
      const itemRef=key(session,which,kind,id,title,day,body);
      if(contents.has(itemRef))return;
      contents.set(itemRef,body);
      if(ref)return;
      const index=seen[kind]++;
      if(index<offset)return;
      if(rows[kind].length>=capacity[kind]){truncated=true;return;}
      rows[kind].push({id:itemRef,ref:itemRef,title:trim(title,80),date:day,text:trim(body,320)});
    };
    let persona:{name:string,role:string,summary:string,traits:string[][]}={name:'千星',role:'本机私聊',summary:'',traits:[]};
    if(which==='local'){
      const {memories,journal}=review();
      // Keep the notebook's existing slots when the daily journal grows.
      if(opts.limit===undefined)capacity.diary+=journal.entries.length;
      if(journal.nextBefore)truncated=true;
      for(const {day,text} of journal.entries){
        add('diary','private-diary-'+day,'生活日记 · '+day,day,text);
      }
      persona.summary=memories.filter((r:any)=>r.kind==='identity').slice(0,2).map((r:any)=>trim(r.text,150)).join(' · ');
      for(const r of memories){
        add('memory',r.id,trim(r.text,40),date(r.observedAt??r.createdAt),r.text);
      }
      const localIds=new Set(list.map((item:any)=>item.id));
      for(const [kind,shelf] of [['diary','diary'],['notes','thought']] as const){
        const page=notebook.view({kind:shelf,limit:ref?256:offset+capacity[kind]+1});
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
      const kind=typeByPath(path,!!selected) as StarmapKind|'';
      const isPersona=selected&&path==='persona.md';
      if(!kind&&!isPersona)continue;
      if(item.size>128*1024){partial=true;continue;}
      let body;
      try{body=vault.read(item.id,128*1024).toString('utf8');}catch{partial=true;continue;}
      if(isPersona){
        const extract=(h:string)=>body.split(/^#{1,6}\s+/mu).find((x:string)=>x.split('\n')[0]?.trim()===h)?.split('\n').slice(1).join('\n')??'';
        persona={name:trim(extract('名字'),80)||'千星',role:'已继承世界人设',summary:trim(extract('她是谁')||extract('我是谁'),700),traits:['性格','说话方式','愿景','补充'].flatMap(label=>{const value=trim(extract(label),350);return value?[[label,value]]:[];})};
      }else if(kind==='notes'&&noteFile.test(path)){
        const lines=body.split(/\r?\n/u).filter((x:string)=>x.trim());
        for(const [n,line] of [...lines].reverse().entries()){
          add(kind,item.id+':'+n,trim(line,38),date(line.trim().replace(/^-\s+/u,'')),line);
        }
      }else if(kind){
        const leaf=path.split('/').at(-1)!.replace(/\.[^.]+$/u,'');
        add(kind,item.id,leaf,date(leaf),body);
      }
    }
    if(ref){
      const content=contents.get(ref);
      if(content===undefined)return null;
      const start=Math.min(opts.readOffset??0,content.length);
      return {content:content.slice(start,start+4000),nextOffset:start+4000<content.length?start+4000:null};
    }
    const nextOffsets=Object.fromEntries(kinds.map(k=>[k,offset+rows[k].length<seen[k]?offset+rows[k].length:null])) as Record<StarmapKind,number|null>;
    return {worlds,world:which,persona,...rows,tools:[],truncated,
      pagination:{offset,totals:{...seen},nextOffsets},
      coverage:partial?'partial':'ready'};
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
      const rawOffset=address.searchParams.get('offset');
      const rawLimit=address.searchParams.get('limit');
      const rawKind=address.searchParams.get('kind');
      const rawQuery=address.searchParams.get('q');
      if(req.headers['sec-fetch-site']==='cross-site')return reply(res,403,{error:'请在千星桌面打开。'});
      if(!worldKey.test(which)||action==='read.json'&&(!ref||!refKey.test(ref)))return reply(res,400,{error:'无效的世界或记忆。'});
      const parseNonNeg=(v:string|null)=>v===null?undefined:/^\d{1,7}$/u.test(v)?Number(v):NaN;
      const offset=parseNonNeg(rawOffset);
      const limit=parseNonNeg(rawLimit);
      if(Number.isNaN(offset)||Number.isNaN(limit)||(limit!==undefined&&(limit<1||limit>100)))
        return reply(res,400,{error:'无效的分页参数。'});
      if(rawKind!==null&&!kinds.includes(rawKind as StarmapKind))
        return reply(res,400,{error:'无效的资料分类。'});
      if(rawQuery!==null&&rawQuery.length>120)
        return reply(res,400,{error:'检索词过长。'});
      try{
        const session=await trusted();
        if(!session)return reply(res,403,{error:'请选择千星的本机私聊。'});
        const value=project(session,which,action==='read.json'?ref!:undefined,
          action==='read.json'?{readOffset:offset??0}:{offset:offset??0,limit,kind:(rawKind as StarmapKind|null)??undefined,query:rawQuery??undefined});
        if(!value)return reply(res,404,{error:'记录已撤回或世界已变更，请刷新。'});
        reply(res,200,value);
      }catch{
        if(!res.writableEnded)reply(res,409,{error:'当前资料未读到，请刷新或返回本机世界。'});
      }
    });
  }
}
