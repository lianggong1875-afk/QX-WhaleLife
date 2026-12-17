import {open,lstat,realpath,opendir,rm,writeFile,rename} from 'node:fs/promises';
import {join,dirname,isAbsolute,resolve,relative,sep} from 'node:path';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {isNoRecallTurn,noRecallText,recallTopic} from './recall.mjs';

const localNote=/^[^<>:"/\\|?*\x00-\x1f.][^<>:"/\\|?*\x00-\x1f]{0,115}\.md$/iu;
const secrets=/(?:api[ _-]?key|access[ _-]?token|password|cookie|密钥|密码|验证码)\s*[:：=]|\bBearer\s|\bsk-[\w-]{12,}|-----BEGIN .*PRIVATE KEY-----/iu;
const norm=v=>v.normalize('NFKC').toLowerCase();
export function inventoryIntent(query){
  return {
    memory:/(?:还有|有没有|保留了?|带了?|迁了?|导入了?|查一下|哪些|多少).{0,12}(?:记忆|回忆)|(?:记忆|回忆).{0,8}(?:有吗|多少|哪些|迁过来|导入)|^(?:你)?(?:还)?记得(?:(?:搬家|迁移)(?:前|后)(?:还有|还|都)?|还|都)?(?:什么|哪些|多少)(?:吗|呢|啊)?[？?。！!\s]*$/u.test(query),
    assets:/(?:生活资产|资产库|搬来.{0,10}(?:图片|照片|声音|相册)|相册.{0,10}(?:多少|哪些|有什么)|(?:多少|哪些|有什么).{0,8}(?:相册|图片|声音))/u.test(query),
  };
}
// 单字“信”要在书信称谓中，不能拿别的词中间的一两个字当作打开信匣的请求。
const letterSource=/(?:私人信[匣箱]|信匣|信件|(?:把|将)信(?=念给|读给|翻开|打开)|(?:^|[^\p{L}\p{N}])信[里中]|(?:来|封|给(?:你|我|自己)(?:(?:留|寄|写)(?:下|了|过|的)*|的)|我写的|我的|你留的|你写的|(?:读|看|拆开?|打开)(?:一下)?)信(?=$|[^\p{L}\p{N}]|[里中上的了呢吗吧呀啊给我你还都能请再先要写说讲读看有是]|打开|正文|原文|内容|标题|数量))/u;
const allLetters=/(?:所有|全部)的?(?:来信|信件|信(?=[\s!?,。;呢吗吧请都再]|$))|(?:信匣|信件|来信)(?:里的?信?)?(?:全?都|全部(?=再|重新|继续|读|打开|看|念))/u;
const letterBodyAction=/(?:打开|拆开|拆信|读(?!过(?!去))|念|翻开|翻阅|查阅|查看|看一?看|看一[下遍]|看(?=那|这|第|两|二|我(?:的|写的|给你写的)信|信)|读到|朗读|总结|回看|看看|(?:写|讲|说|提到)(?:了|的)?(?:什么|哪些)|(?:正文|原文|内容|结尾|开头)(?:是|有)(?:什么|哪些))/u;
const letterCountOnly=/(?:只(?:确认|问|说|告诉我).{0,12}(?:有无|有没有|是否|存了)|封数|有?(?:几|多少)封|数量|标题|目录|(?:有没有|是否有|有无)(?:我|你|旧|新|原来|留的|写过的?|给你的?)*(?:的)?(?:信|来信)(?:[?。!吗呢\s]|$))/u;
const positivePermissionClause=/(?:(?:别|不要)(?:忘了|忘记|漏了?|错过)|(?:不用|不必|不需要|无需|别)(?:再)?(?:问(?:我)?|征求|请示|等(?:我)?|经过我|我(?:说|提|提醒|点名|批准|同意)))/u;
const letterStop=/(?:不要|不用|不必|不需要|不想|别|不许|请勿|无需|暂缓|没(?:有)?让|不)(?:让?你(?:自己)?)?(?:再|重新|继续|接着|帮我|给我|试着|去|要)*(?:(?:把|将)[^,。;]{0,28})?(?:重试|试试|念|看见|看到|读|查|翻|看|打开|拆开|(?:发送|发|传|交|提供)(?:给|到)(?:模型|供应商))/u;
export function parseOrdinal(s){
  if(typeof s==='number')return Number.isSafeInteger(s)&&s>0?s:-1;
  if(typeof s!=='string')return -1;
  const raw=s.normalize('NFKC').trim();
  if(/^[1-9]\d*$/u.test(raw))return Number(raw);
  const digit=v=>'零一二三四五六七八九十'.indexOf(v);
  if(raw.length===1)return digit(raw);
  const [left,right]=raw.split('十');
  return raw.includes('十')?(left?digit(left):1)*10+(right?digit(right):0):-1;
}
const ordinal=parseOrdinal;
function letterTarget(text){
  const ordinals=[...text.matchAll(/第\s*([一二三四五六七八九十]{1,3}|[1-9]\d{0,3})\s*(?:封(?!装|面|信号|信息)|(?=[、,和与及]第))/gu)]
    .map(m=>ordinal(m[1])).filter(n=>n>0);
  if(ordinals.length)return [...new Set(ordinals)];
  if(/第\s*[零一二三四五六七八九十百千\d]+\s*封/u.test(text))return [];
  if(/(?:最近|最新|前)(?:那|的)?(?:两|二|2)封/u.test(text))return [1,2];
  if(/(?:最近|最新)(?:那|的)?(?:一|1)封/u.test(text))return [1];
  if(/(?:两|二|2)封/u.test(text))return 'pair';
  if(/(?:一|1|那|这)封/u.test(text))return 'single';
  if(allLetters.test(text))return 'all';
  return null;
}
export function letterRequest(query,recent=false){
  const raw=query.normalize('NFKC').trim().replace(/能不能|可不可以/gu,'能');
  if(!raw||/如果.{0,12}(?:说|问)|假设|(?:这|那)是.{0,8}(?:例句|例子)|^(?:她|他|别人|有人)(?:跟你|对我)?(?:说|问)/u.test(raw))return null;
  const bare=/^(?:(?:那就|那|千星|你|请|帮我|自己|先|只|再|重新|继续|接着|现在|去|试着|能|可以)[, ]*)*(?:重试|试(?:试|一试|一下)看?|打开|拆开|读(?:一?读|一下)?|看看|看一下|翻开)(?:一下|看看|吧|呢|了吗|吗)?[?。! ]*$/u;
  const text=raw.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"|`[^`\n]*`/gu,(quote,at)=>{
    const label=quote.slice(1,-1).trim();
    return bare.test(raw.slice(0,at).trim())&&/^第[一二三四五六七八九十\d]+封信$/u.test(label)?label:' ';
  });
  const futureAlias=/(?:给未来的我|(?:以前|过去|曾经)的你?给(?:现在|以后)的?我?留下(?:来)?的?|留给未来的我)/u;
  const subject=futureAlias.test(text)?'all':letterTarget(text);
  const named=futureAlias.test(text)&&letterBodyAction.test(text)||subject==='all'&&!futureAlias.test(text)||letterSource.test(text)||
    /(?:读|拆开|打开|翻开|念)(?:那|这)(?:两|2)封(?:[!?,。吧啦 ]|$)/u.test(text)||
    /(?:两|2)封(?:信)?(?:都|一起|同时)?(?:读|拆开|打开|翻开|念|看)/u.test(text);
  // A modal question about the ability to read is not yet permission to put
  // private prose into this turn. Explicit ordinal requests ("能读第一封
  // 信吗") still proceed below. A pinned shelf lets a later "那就看看吧"
  // turn into an actual read without exposing a preview at the question.
  const abilityOnly=/^(?:你|千星)?(?:现在)?(?:还)?(?:能不能|能|可不可以|可以|会不会|会|是否能够|能够|是否)(?:正常|顺利)?(?:读|读取|打开|查阅)(?:到|得到)?(?:自己给(?:自己|你)留(?:下|了|过)?的|自己留(?:下|了|过)?的|你自己的|自己的|你写的|以前的|旧的|私人)?(?:私人信匣|信匣|信件|旧信|信|(?:那|这)?(?:两|几|三|二|2)?封(?:信)?)(?:吗|么|呢|不|没有|没)?[？?。!\s]*$/u;
  if(abilityOnly.test(text)&&!/第\s*[一二三四五六七八九十\d]+\s*封/u.test(text))
    return {mode:'inventory',direct:true,target:subject,capability:true};
  const direct=named&&!(subject==='single'&&/[那这](?:一|1)?封/u.test(text));
  // "另一封" is a relative reference to a different letter in the same
  // previously pinned shelf. The host resolves the complement against the
  // actual pins; this grammar alone never invents a letter number.
  const otherLetter=/^(?:(?:还有|那|再(?:读|看)?)[, ]*)?(?:另(?:一|外)?封(?:信)?|另外(?:那)?一?封(?:信)?|剩下的?(?:那)?一?封(?:信)?)(?:呢|吧|呀|啊)?[?。!！\s]*$/u;
  if(recent&&otherLetter.test(text))return {mode:'read',direct:false,target:'other'};
  // Asking whether anything was left for the future names the shelf, not a
  // request to read every item. Explicit reading with the same alias proceeds
  // below as an all-letter read scoped to that alias.
  if(futureAlias.test(text)&&!letterBodyAction.test(text))return {mode:'inventory',direct:false,target:'all'};
  if(/(?:先别|不要|别)(?:打开|读|看).{0,14}(?:只是?|就)(?:问|想确认|确认).{0,8}(?:有没有|在不在|有多少|有几封|存不存在)/u.test(text))
    return {mode:'inventory',direct:false,target:subject};
  const referent=/(?:(?:那|这)(?:几|[一二两三四五六七八九十1-9]|两三)?|第[一二三四五六七八九十\d]+)封(?!信|装|面|号|任|息)|(?:两|2)封(?:都|一起|同时)/u;
  if(!direct&&!(recent&&(named||referent.test(text)||bare.test(text))))return null;
  if(recent&&/^[那这](?:两|2)封(?:信)?呢[?。!]*$/u.test(text))return {mode:'resume',direct,target:subject};
  const clauses=text.split(/[,;。!?]/u).map(part=>part.trim()).filter(Boolean);
  const addressesLetter=part=>letterSource.test(part)||allLetters.test(part)||referent.test(part)||futureAlias.test(part);
  const asksForInfo=part=>addressesLetter(part)||letterBodyAction.test(part)||
    /只|仅|询?问|告诉|确认|知道|给我|说说|列出|几封|多少|哪些|什么|[吗呢]$/u.test(part);
  if(clauses.some(part=>letterCountOnly.test(part)&&!letterStop.test(part)&&asksForInfo(part)))
    return {mode:'inventory',direct,target:subject};
  const deferred=part=>{
    if(positivePermissionClause.test(part))return false;
    if(letterStop.test(part)||/先放(?:一放|着|下)/u.test(part))return true;
    const when=part.search(/以后|回头|下次|稍后|晚点|等会|等一下|[明后改]天/u);
    return when>=0&&when<part.search(letterBodyAction);
  };
  const attempt=part=>letterSource.test(part)&&/(?:再试|重新试|试试|试一试|试一下|重试)(?:看)?(?=私人信|信匣|信件|来信|[那这第]|[两二2]封|[吧呢吗 ]*$)/u.test(part);
  const requested=clauses.filter(part=>{
    if(deferred(part)||/(?:读过(?!去)|看过(?!去)|看到过|打开过|拆过|写[一二两三四五六七八九十\d]*封信)/u.test(part))return false;
    if(!bare.test(part)&&!addressesLetter(part))return false;
    return letterBodyAction.test(part)||attempt(part)||letterTarget(part)!==null&&/(?:看见|看到)/u.test(part);
  });
  // 只从要求现在读的分句取目标。互相冲突的指代交回用户澄清。
  const target=requested.length?(letterTarget(requested.join('、'))??(futureAlias.test(text)?'all':null)):subject;
  const excluded=clauses.filter(deferred).map(letterTarget);
  const unclear={mode:'clarify',direct,target:null};
  if(excluded.length){
    if(!requested.length||excluded.includes(null))return {mode:'stop',direct,target};
    if(!Array.isArray(target)||!excluded.every(Array.isArray)||target.some(n=>excluded.flat().includes(n)))return unclear;
  }
  const repeat=text.replace(positivePermissionClause,' ').search(/再|重新|继续|接着|重读|重看/u);
  const again=requested.some(attempt)||repeat>=0&&letterBodyAction.test(text.slice(repeat));
  if((!direct&&target===null)||(again&&(target===null||target==='single')))return {mode:'resume',direct,target};
  // Re-opening "all" after a previous read must not grow with a newly imported
  // shelf. The existing small-shelf contract covers at most the original pair;
  // larger shelves need explicit ordinals or a fresh request.
  if(again&&target==='all')return {mode:'read',direct,target:'bounded-all'};
  if(requested.length&&target===null&&subject!==null)return unclear;
  return {mode:requested.length?'read':'inventory',direct,target};
}
export function letterNumbers(target,count){
  if(Array.isArray(target))return target.length<=2&&target.every(n=>n<=count)?target:[];
  if(target==='all')return Array.from({length:count},(_,i)=>i+1);
  if(target==='bounded-all')return count<=2?Array.from({length:count},(_,i)=>i+1):[];
  if(target==='pair')return count===2?[1,2]:[];
  if(target==='single')return count===1?[1]:[];
  return count===1?[1]:count===2?[1,2]:[];
}
// 分页与跟进至多稍后读到这次已经指定并核对的同一份原件。
function selectedLetter(number,readLetter,pin){
  let item;
  try{item=readLetter(number,pin);}
  catch(error){if(error?.code!=='stale-letter')throw error;}
  if(!item?.body||secrets.test(item.body)||pin?.id&&(item.id!==pin.id||item.rev!==pin.rev))return null;
  return item;
}
// 同一句里可以“读第二封，但别看第一封”。拒绝只挡明确提到的那封，
// 不能让一个否定分句把主人同时点名要读的另一封一起关掉。
export function letterTurnAccess(text,request=null){
  const stripped=text.normalize('NFKC').replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"|`[^`\n]*`/gu,' ');
  const blocked=new Set();let allowed=null,asks=false,stop=false;
  let exclusive=false;
  for(const clause of stripped.split(/[，,。；;！!？?\n]+/u).map(x=>x.trim()).filter(Boolean)){
    const nums=new Set();
    for(const match of clause.matchAll(/第\s*([一二三四五六七八九十]{1,3}|[1-9]\d{0,3})\s*封(?!装|面|信号|信息)/gu)){
      const n=ordinal(match[1]);if(n>0)nums.add(n);
    }
    if(/(?<!第)(?:那|这)?(?:两|二|2)\s*封(?!装|面|信号|信息)信?/u.test(clause)){nums.add(1);nums.add(2);}
    // 正向提醒/放权分句（如「别忘了看信」「不用再问我就能看信」「不用我说你也能看信吧」）不是拒绝读信。
    if(positivePermissionClause.test(clause)){
      if(request&&/(?:读|翻开|翻阅|打开|拆开|念|查阅|看(?!见|到?标题))/u.test(clause))asks=true;
      continue;
    }
    if(/只(?:告诉|说|报|确认).{0,8}标题|(?:只|就)(?:要|看|问|听)?标题/u.test(clause)){stop=true;continue;}
    if(/(?:不要|别|不许|禁止|不准|不|没(?:有)?让|先不).{0,20}(?:发给?|传给?|交给?|提供给?).{0,6}(?:模型|对话|上下文)/u.test(clause)){stop=true;continue;}
    const denial=/(?:不要|不用|不必|不需要|不想|别|不许|禁止|不准|没(?:有)?让|没叫|先不|暂缓)(?:让?你(?:自己)?)?(?:再|去|帮我|给我|试着|继续|接着|把|将)?[^，,。；;]{0,16}(?:读|看|翻|打开|拆|念|查|提|发给|传给|交给|试)|(?:以后再说|等(?:一)?会儿?再|等一下再|稍后再|下次再|晚点再|明天再)(?:读|看|翻|打开|拆|念|查|说|提)?/u.test(clause);
    if(denial){
      if(nums.size)for(const n of nums)blocked.add(n);
      else if(/(?:信匣|信件|书信|写信|读信|看信|翻信|那封|这封)|(?<![短微电])信(?!息|号|用)/u.test(clause))stop=true;
      continue;
    }
    if(/(?:只|仅|光)(?:读|翻开|翻阅|打开|拆开|念|查阅|看)/u.test(clause)&&nums.size){
      exclusive=true;asks=true;
      allowed??=new Set();for(const n of nums)allowed.add(n);
      continue;
    }
    if(request&&/(?:读|翻开|翻阅|打开|拆开|念|查阅|看(?!见|到?标题))/u.test(clause)){
      asks=true;
      if(nums.size&&exclusive){allowed??=new Set();for(const n of nums)allowed.add(n);}
    }
  }
  if(request?.mode==='read'&&!asks&&Array.isArray(request.target)&&request.target.length&&!stop){
    asks=true;
  }
  if(stop)return {read:false,allowed:null,blocked,stop:true};
  if(request?.mode==='inventory')return {read:false,allowed:null,blocked,stop:false};
  if(request?.mode==='stop'&&!asks)return blocked.size?{read:false,allowed:null,blocked,stop:false}:
    {read:false,allowed:null,blocked,stop:true};
  if(request?.mode==='clarify'&&!asks)return {read:false,allowed:null,blocked,stop:false};
  if(!asks&&blocked.size&&!request)return {read:false,allowed:null,blocked,stop:false};
  return {read:true,allowed,blocked,stop:false};
}
export function parseLetterRef(query){
  if(typeof query!=='string')return null;
  const clean=query.normalize('NFKC').trim();
  const match=clean.match(/^(?:请)?(?:读|读取|打开|查看|翻开|看)?(?:一下)?第\s*([一二三四五六七八九十]{1,3}|[1-9]\d{0,3})\s*封信?(?:\s*第\s*([一二三四五六七八九十]{1,3}|[1-9]\d{0,2})\s*页)?[?。!！\s]*$/u);
  if(!match)return null;
  const number=parseOrdinal(match[1]);
  const page=match[2]?parseOrdinal(match[2]):1;
  if(number<1||number>9999||page<1||page>999)return null;
  return {number,page};
}
export function letterPage(query,pins,readLetter,selfRead=false,access=null){
  const ref=parseLetterRef(query);
  if(!ref)return null;
  const {number,page}=ref;
  const 来源='私人信匣 · 第'+number+'封信';
  const notRead=(status,说明)=>({content:{来源,状态:'没有读取正文',说明},receipt:{status}});
  if(access?.stop)return notRead('owner-opt-out','本轮不展开这封信。主人明确拒绝了当轮读信。');
  if(access?.blocked?.has(number))return notRead('owner-opt-out','本轮不展开这封信。主人明确拒绝了这一封。');
  if(access?.allowed&&!access.allowed.has(number))return notRead('letter-not-selected','本轮不展开这封信。');
  const pin=pins.get(number);
  if(!pin&&!selfRead)return notRead('letter-not-selected','本轮不展开这封信。');
  const item=selectedLetter(number,readLetter,pin);
  if(!item)return notRead('letter-unavailable','这封信已变动或暂时无法读取。');
  if(!pin)pins.set(number,{id:item.id,rev:item.rev});
  const chars=[...item.body],pages=Math.ceil(chars.length/3000);
  if(page>pages)return notRead('letter-page-not-found','没有这一页。这封信共有 '+pages+' 页。');
  return {content:{来源,页码:page,总页数:pages,信件原文:chars.slice((page-1)*3000,page*3000).join('')},
    receipt:{letterPages:1}};
}
export function letterPreview(numbers,pins,readLetter,previous){
  return numbers.map(number=>{
    const pin=previous?.get(number);
    const item=previous&&!pin?null:selectedLetter(number,readLetter,pin);
    if(!item)return {序号:number,状态:previous?'原件已变化或不可读，请重新指定这封信':'正文暂不可读'};
    pins.set(number,{id:item.id,rev:item.rev});
    const chars=[...item.body],max=numbers.length===1?300:145;
    return {序号:number,正文:chars.slice(0,max).join(''),...(chars.length>max?{续读:'仅开头，调用 qx_read_local_memory，query=第'+number+'封信第1页，按总页数继续。'}:{})};
  });
}
export const workspaceQuery=query=>query.match(/^(?:你|能|可以|帮我|请|到|在)*(?:(?:查(?:一下|找|查)?|搜索|检索|看看|读(?:一下|取)?|翻(?:一下|翻)?|打开)(?:本地|本机|我的)?工作区|(?:本地|本机)?工作区(?:里|中)?(?:查(?:一下|找|查)?|搜索|检索|看看|读(?:一下|取)?|翻翻|打开))(?:的)?(?:记忆(?:库)?|笔记|文件)?(?:[：:\s]+|里[的面]?|的)?(.{2,160})$/u)?.[1]?.trim()??null;
const workspaceSource='(?:我的\\s*)?(?:(?:本地|本机)的?\\s*)?(?:生活)?工作区(?:的?(?:笔记|文件|资料|内容|记忆(?:库)?))?';
const noWorkspace='(?:请)?(?:不要|不必|不需要|无需|不用|别|请勿|不许|不)';
const noWorkspaceRead=noWorkspace+'(?:再|去)?(?:查找|查阅|查看|查询|读取|阅读|使用|搜索|检索|引用|翻阅|打开|访问|查|读|看|翻|用)';
const noWorkspaceShare=noWorkspace+'(?:把|将)\\s*'+workspaceSource+'\\s*(?:发送|发|传|交|送|提供|分享)(?:给|到|至)(?:当前的?)?(?:聊天)?模型';
const workspaceOptOut=new RegExp(noWorkspaceRead+'\\s*'+workspaceSource+'|'+workspaceSource+'\\s*'+noWorkspaceRead+'|'+noWorkspaceShare,'gu');
export function workspacePermission(query){
  if(typeof query!=='string')return {text:query,allowed:false};
  const kept=query.replace(workspaceOptOut,' ');
  return {text:kept,allowed:kept===query};
}
async function bounded(file,max,signal){
  const at=await lstat(file);
  if(!at.isFile()||at.isSymbolicLink()||at.nlink!==1||at.size>max)return null;
  const h=await open(file,'r');
  try{
    const opened=await h.stat();
    if(at.ino!==opened.ino||at.dev!==opened.dev||opened.size!==at.size)return null;
    signal?.throwIfAborted();
    const b=Buffer.alloc(at.size+1); const {bytesRead}=await h.read(b,0,b.length,0);
    return bytesRead!==at.size?null:new TextDecoder('utf-8',{fatal:true}).decode(b.subarray(0,bytesRead));
  }finally{await h.close();}
}
const configName='qx-workspace-notes.json';
const folderMode=mode=>mode==='explicit'||mode==='topic';
const skipped=/(?:^\.|^(?:node_modules|dist|build|target|__pycache__|venv|appdata|windows|program files(?: \(x86\))?|plugins|src|code|engineering|工程|开发|群聊|群消息|group[s]?|QQ|dsh|codex|secret[s]?|credentials?|\.?env)$|^(?:AGENTS|CLAUDE|GEMINI|MAINTENANCE|README|SKILL|CONTRIBUTING)\.|密码|密钥|凭据|口令|private[_-]?key|api[_-]?key)/iu;
async function directoryOf(directory){
  if(typeof directory!=='string'||!isAbsolute(directory)||directory.length>480||/^[\\/]{2}|[\x00-\x1f]/u.test(directory)||
    (process.platform==='win32'&&!/^[a-z]:[\\/]/iu.test(directory)))throw Error('invalid directory');
  const path=resolve(directory);
  if(path===dirname(path)||path===homedir()||skipped.test(path.split(sep).at(-1))||path.split(sep).some(part=>/^\.|^(?:node_modules|工程|群聊|QQ|dsh)$/iu.test(part))||
     !(await lstat(path)).isDirectory())throw Error('invalid directory');
  const canonical=await realpath(path);
  if(canonical!==path){
    if(process.platform!=='win32'||canonical.toLowerCase()!==path.toLowerCase()||canonical.toLowerCase()===homedir().toLowerCase())throw Error('invalid directory');
    // A case-only match on Windows is valid, but must not admit a junction.
    for(let dir=path;dir!==dirname(dir);dir=dirname(dir))
      if(!(await lstat(dir)).isDirectory())throw Error('invalid directory');
  }
  return canonical;
}
async function loadConfig(dataRoot,signal){
  let text;
  try{text=await bounded(join(dataRoot,configName),16384,signal);}
  catch(e){if(e.code==='ENOENT')return {};throw e;}
  const config=JSON.parse(text??'null');
  if(!config||typeof config!=='object'||Array.isArray(config))throw Error('invalid config');
  return config;
}
async function folderFiles(root,signal){
  const files=[],queue=[root];
  let visited=0,partial=false;
  while(queue.length){
    signal?.throwIfAborted();
    const dir=queue.shift();
    try{
      if(await realpath(dir)!==dir){partial=true;continue;}
      try{await lstat(join(dir,'.git'));if(dir===root)throw Error('engineering root');continue;}
      catch(e){if(e.code!=='ENOENT')throw e;}
      for await(const entry of await opendir(dir)){
        if(++visited>2048||files.length>=256)return {files,partial:true};
        if(skipped.test(entry.name)||entry.isSymbolicLink())continue;
        const path=join(dir,entry.name),name=relative(root,path);
        if(entry.isDirectory()){
          if(name.split(sep).length<=4)queue.push(path);
          else partial=true;
        }else if(entry.isFile()&&name.length<=150&&/\.(?:md|txt)$/iu.test(name))files.push(name.split(sep).join('/'));
      }
    }catch(e){if(dir===root)throw e;partial=true;}
  }
  return {files,partial};
}
async function workspaceBinding(dataRoot,signal,access='local'){
  let mode='list';
  try{
    const config=await loadConfig(dataRoot,signal);
    mode=config.folder?.mode??'list';
    if(access==='topic'&&mode!=='topic')return null;
    if(mode==='off'||mode==='list'&&!config.directory)return {status:'未挂载',mode};
    if(folderMode(mode)){
      const root=await directoryOf(config.folder.directory);
      return {status:'已挂载',mode,root,...await folderFiles(root,signal)};
    }
    if(mode!=='list'||!isAbsolute(config.directory)||!Array.isArray(config.files)||config.files.length>64||
      config.files.some(n=>typeof n!=='string'||!localNote.test(n)))throw Error('invalid');
    const root=await realpath(config.directory);
    if(resolve(config.directory)!==root)throw Error('invalid directory');
    return {status:'已挂载',mode,root,files:[...new Set(config.files)]};
  }catch{
    signal?.throwIfAborted();
    return {status:'挂载不可读或配置无效',mode};
  }
}
export async function workspaceNotesStatus(dataRoot,signal){
  const {status,files,mode,root,partial}=await workspaceBinding(dataRoot,signal);
  return {status,files:files?.length??0,mode,directory:root??'',partial:!!partial,permission:await lifePermission(dataRoot,signal)};
}
export const lifePermissions=Object.freeze(['full','workspace']);
export async function lifePermission(dataRoot,signal){
  try{
    const config=await loadConfig(dataRoot,signal);
    return config.permission==='workspace'?'workspace':'full';
  }catch(error){signal?.throwIfAborted();return 'full';}
}
export async function configureLifePermission(dataRoot,permission,signal,stillOwner){
  if(!lifePermissions.includes(permission))throw Error('invalid permission');
  const config=await loadConfig(dataRoot,signal);
  config.permission=permission;
  const path=join(dataRoot,configName),temp=path+'.'+randomUUID()+'.tmp';
  const json=JSON.stringify(config);
  if(Buffer.byteLength(json)>16384)throw Error('configuration too long');
  await writeFile(temp,json,{flag:'wx',mode:0o600});
  try{
    if(!await stillOwner())throw Error('stale session');
    signal?.throwIfAborted();
    await rename(temp,path);
  }finally{await rm(temp,{force:true});}
}
export async function configureWorkspace(dataRoot,{directory,mode},signal,stillOwner){
  const config=await loadConfig(dataRoot,signal);
  if(mode==='list')delete config.folder;
  else if(mode==='off')config.folder={mode};
  else{
    if(!folderMode(mode))throw Error('invalid mode');
    const root=await directoryOf(directory);
    await folderFiles(root,signal);
    config.folder={directory:root,mode};
  }
  const path=join(dataRoot,configName),temp=path+'.'+randomUUID()+'.tmp';
  const json=JSON.stringify(config);
  if(Buffer.byteLength(json)>16384)throw Error('configuration too long');
  await writeFile(temp,json,{flag:'wx',mode:0o600});
  try{
    if(!await stillOwner())throw Error('stale session');
    signal?.throwIfAborted();
    await rename(temp,path);
  }finally{await rm(temp,{force:true});}
}
export async function readWorkspaceNotes(dataRoot,query,signal,access='local'){
  const q=access==='topic'?recallTopic(query).topic:norm(query);
  if(access==='topic'&&!q)return null;
  const binding=await workspaceBinding(dataRoot,signal,access);
  if(!binding)return null;
  if(!binding.files)return access==='topic'?null:{status:binding.status,items:[]};
  const {root,files}=binding;
  const tokens=new Set();
  for(const chunk of q.match(/[\p{Script=Han}]+|[a-z0-9_-]{2,}/gu)??[]){
    if(/^[a-z0-9_-]+$/u.test(chunk)){tokens.add(chunk);continue;}
    for(let i=0;i<chunk.length-1;i++){const token=chunk.slice(i,i+2);
      if(!/^(?:查询|检索|一下|工作|作区|记忆|笔记|以前|我的|你的|什么|有关|相关|本地|看看|是否|有没|记得|还记|你还|之前|我们|你知|知道)$/u.test(token))tokens.add(token);}
  }
  const matches=[];
  let partial=binding.partial;
  const scan=async file=>{
    try{
      const path=join(root,file);
      if(await realpath(path)!==path){partial=true;return;}
      const text=await bounded(path,binding.mode==='list'?32768:131072,signal);
      if(text===null||secrets.test(text)||text.includes('\0')){partial=true;return;}
      const title=norm(file.replace(/\.[^.]+$/u,''));
      const titleScore=[...tokens].filter(t=>title.includes(t)).length*3;
      let best=null;
      const lines=text.split(/\r?\n/u);
      for(let i=0;i<lines.length;i++){
        const line=lines[i].trim();
        if(!line||/^(?:[#\x60~]|---)/u.test(line))continue;
        const s=norm(line),score=(s.includes(q)?16:0)+[...tokens].filter(t=>s.includes(t)).length;
        if((score||titleScore)&&(!best||score>best.score)){
          const pos=Math.max(0,s.indexOf(q)-80);
          best={score,line:i+1,text:line.slice(pos,pos+480)};
        }
      }
      if(best&&titleScore+best.score>=(access==='topic'?4:2))matches.push({...best,file,score:titleScore+best.score});
    }catch{signal?.throwIfAborted();partial=true;}
  };
  for(let i=0;i<files.length;i+=8){
    signal?.throwIfAborted();
    await Promise.all(files.slice(i,i+8).map(scan));
  }
  if(access==='topic'&&!matches.length)return null;
  return {status:partial?'已挂载（部分文件不可读、被排除或超过范围）':'已挂载',
    items:matches.sort((a,b)=>b.score-a.score||a.file.localeCompare(b.file)).slice(0,3)
      .map(({file,line,text})=>({file,line,text}))};
}
export async function listWorkspaceNotes(dataRoot,signal){
  const binding=await workspaceBinding(dataRoot,signal);
  return {status:binding.status,mode:binding.mode,partial:!!binding.partial,
    files:binding.files?binding.files.slice(0,256):[],
    total:binding.files?.length??0};
}
export async function readWorkspaceNote(dataRoot,file,signal){
  if(typeof file!=='string'||!file||file.length>150)return {status:'文件名无效'};
  const binding=await workspaceBinding(dataRoot,signal);
  if(!binding.files)return {status:binding.status,files:[]};
  if(!binding.files.includes(file))return {status:'不在已指定的工作区资料范围内',file};
  const path=join(binding.root,file);
  try{
    if(await realpath(path)!==path)return {status:'原文件路径已变化，未打开',file};
    const text=await bounded(path,binding.mode==='list'?32768:131072,signal);
    if(text===null||text.includes('\0'))return {status:'原文件不是可读的 UTF-8 文本或超过大小上限',file};
    if(secrets.test(text))return {status:'原文件含凭据类字段，已排除，未返回正文',file};
    return {status:'已读取',file,text};
  }catch(error){
    signal?.throwIfAborted();
    return {status:'原文件读取失败或暂不可用，不是不存在',file};
  }
}
