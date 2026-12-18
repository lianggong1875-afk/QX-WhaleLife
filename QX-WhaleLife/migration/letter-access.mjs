// Daily letter request parsing, turn-access gating, and paged reading.
const secrets=/(?:api[ _-]?key|access[ _-]?token|password|cookie|密钥|密码|验证码)\s*[:：=]|\bBearer\s|\bsk-[\w-]{12,}|-----BEGIN .*PRIVATE KEY-----/iu;

// 单字“信”要在书信称谓中，不能拿别的词中间的一两个字当作打开信匣的请求。
const letterSource=/(?:私人信[匣箱]|信匣|信件|(?:把|将)信(?=念给|读给|翻开|打开)|(?:^|[^\p{L}\p{N}])信[里中]|(?:来|封|给(?:你|我|自己)(?:(?:留|寄|写)(?:下|了|过|的)*|的)|我写的|我的|你留的|你写的|(?:读|看|拆开?|打开)(?:一下)?)信(?=$|[^\p{L}\p{N}]|[里中上的了呢吗吧呀啊给我你还都能请再先要写说讲读看有是]|打开|正文|原文|内容|标题|数量))/u;
const allLetters=/(?:所有|全部)的?(?:来信|信件|信(?=[\s!?,。;呢吗吧请都再]|$))|(?:信匣|信件|来信)(?:里的?信?)?(?:全?都|全部(?=再|重新|继续|读|打开|看|念))/u;
const letterBodyAction=/(?:打开|拆开|拆信|读(?!过(?!去))|念|翻开|翻阅|查阅|查看|看一?看|看一[下遍]|看(?=那|这|第|两|二|我(?:的|写的|给你写的)信|信)|读到|朗读|总结|回看|看看|(?:写|讲|说|提到)(?:了|的)?(?:什么|哪些)|(?:正文|原文|内容|结尾|开头)(?:是|有)(?:什么|哪些))/u;
const letterCountOnly=/(?:只(?:确认|问|说|告诉我).{0,12}(?:有无|有没有|是否|存了)|封数|有?(?:几|多少)封|数量|标题|目录|(?:有没有|是否有|有无)(?:我|你|旧|新|原来|留的|写过的?|给你的?)*(?:的)?(?:信|来信)(?:[?。!吗呢\s]|$))/u;
const quotePattern=/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"|`[^`\n]*`/gu;
// Strip leading meta-modifiers ("别忘了…", "不用再问我…") before testing whether the
// remainder actually negates a read/recall action. This cleanly separates reminders
// ("别忘了看信" -> "看信") from compound refusals ("别忘了今天别读第一封信" -> "今天别读第一封信",
// "不用问我也别读信" -> "也别读信") without maintaining separate clause whitelists.
const metaLead=/^(?:(?:请|你|千星|记得|注意)[，, ]*)*(?:(?:别|不要|切勿)(?:忘了|忘记|漏了?|错过)|(?:不用|不必|不需要|无需|别)(?:再)?(?:问(?:我)?|征求(?:我)?|请示(?:我)?|等(?:我)?|经过我|等我(?:说|同意|批准|点头)|我(?:说|提|提醒|点名|批准|同意)))(?:了|吗|呢|呀|啊|也|就|都|便|还|可以|能|会|应该|直接|自己)*/u;
export const reportedClause=/^(?:(?:他|她|别人|有人|朋友|对方|刚才有人)(?:跟我|对我|跟你)?(?:说|问|讲|提到)|(?:如果|假如|假设)(?:我|你|有人)?(?:说|问))/u;
// Explicit double-negation of a refusal ("不是不让你读", "并非不能看", "没有不让读") is not a refusal.
export const doubleNegClause=/(?:不是|并非|并没有|没有|并非不)(?:不让|不要|不许|不能|禁止|拦着)/u;
export function stripMetaPrefix(clause){
  let cur=clause.trim(),next;
  while((next=cur.replace(metaLead,'').trim())!==cur)cur=next;
  return cur;
}
// Negation must directly govern the reading/recall verb phrase (not an unrelated outer verb
// like "忘", "问", or "等"). Only temporal/object fillers may sit between negator and verb.
// Lookbehind (?<!要|需|能|可|会|该|用) prevents polar-question pairs ("要不要", "能不能",
// "会不会") from being misread as direct negations.
const directNeg=/(?:(?<!要|需)不要|(?<!用)不用|不必|(?<!需)不需要|(?<!想)不想|别再|别|不许|禁止|不准|请勿|无需|暂缓|没(?:有)?让|没叫|先不|(?<![要需能可会该用是])不)(?:让?你(?:自己)?)?(?:再|重新|继续|接着|去|来|帮我|给我|试着|要|现在|今天|这会儿|这轮|暂时|先)*(?:(?:把|将)[^，,。；;]{0,28})?(?:重试|试试|念|看见|看到|读|查|翻|看|打开|拆开|提|发给|传给|交给|(?:发送|发|传|交|提供)(?:给|到)(?:模型|供应商|对话|上下文))/u;
const deferredTime=/(?:以后再说|等(?:一)?会儿?再|等一下再|稍后再|下次再|晚点再|改天再|明天再)(?:读|看|翻|打开|拆|念|查|说|提)?/u;
const scopedLetterNeg=/第\s*(?:[一二三四五六七八九十]{1,3}|[1-9]\d{0,3})\s*封/u;
export function isScopedLetterNegation(body){
  return scopedLetterNeg.test(body)&&directNeg.test(body);
}
function clauseRefusesLetter(clause){
  if(reportedClause.test(clause))return false;
  const body=stripMetaPrefix(clause);
  if(!body||doubleNegClause.test(body))return false;
  if(directNeg.test(body)||deferredTime.test(body))return true;
  const when=body.search(/以后|回头|下次|稍后|晚点|等会|等一下|[明后改]天/u);
  return when>=0&&when<body.search(letterBodyAction);
}
const letterStop=directNeg;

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
    const body=stripMetaPrefix(part);
    if(!body)return false;
    return clauseRefusesLetter(part)||/先放(?:一放|着|下)/u.test(body);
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
  const repeat=clauses.map(stripMetaPrefix).join(' ').search(/再|重新|继续|接着|重读|重看/u);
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
  const stripped=text.normalize('NFKC').replace(quotePattern,' ');
  const blocked=new Set();let allowed=null,asks=false,stop=false;
  let exclusive=false;
  for(const clause of stripped.split(/[，,。；;！!？?\n]+/u).map(x=>x.trim()).filter(Boolean)){
    if(reportedClause.test(clause))continue;
    const body=stripMetaPrefix(clause);
    if(!body)continue;
    const nums=new Set();
    for(const match of body.matchAll(/第\s*([一二三四五六七八九十]{1,3}|[1-9]\d{0,3})\s*封(?!装|面|信号|信息)/gu)){
      const n=ordinal(match[1]);if(n>0)nums.add(n);
    }
    if(/(?<!第)(?:那|这)?(?:两|二|2)\s*封(?!装|面|信号|信息)信?/u.test(body)){nums.add(1);nums.add(2);}
    if(/只(?:告诉|说|报|确认).{0,8}标题|(?:只|就)(?:要|看|问|听)?标题/u.test(body)){stop=true;continue;}
    if(/(?:不要|别|不许|禁止|不准|不|没(?:有)?让|先不).{0,20}(?:发给?|传给?|交给?|提供给?).{0,6}(?:模型|对话|上下文)/u.test(body)){stop=true;continue;}
    if(clauseRefusesLetter(body)||/先放(?:一放|着|下)/u.test(body)){
      if(nums.size)for(const n of nums)blocked.add(n);
      else if(/(?:信匣|信件|书信|写信|读信|看信|翻信|那封|这封)|(?<![短微电])信(?!息|号|用)/u.test(body))stop=true;
      continue;
    }
    if(/(?:只|仅|光)(?:读|翻开|翻阅|打开|拆开|念|查阅|看)/u.test(body)&&nums.size){
      exclusive=true;asks=true;
      allowed??=new Set();for(const n of nums)allowed.add(n);
      continue;
    }
    if(request&&/(?:读|翻开|翻阅|打开|拆开|念|查阅|看(?!见|到?标题))/u.test(body)){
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
