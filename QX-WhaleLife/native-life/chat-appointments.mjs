import {createHash} from 'node:crypto';

export function cstMinute(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}$/u.test(value))return null;
  const at=Date.parse(value.replace('T',' ') .replace(' ','T')+':00+08:00');
  if(!Number.isFinite(at))return null;
  return new Date(at+8*3600000).toISOString().slice(0,16)===value.replace(' ','T')?at:null;
}
export const isOwnerChat=(r)=>r?.type==='message'&&r.role==='user'&&r.channel==='web'&&
  r.origin?.channel==='web'&&r.origin?.plugin==='core'&&r.origin?.platform==='控制台'&&r.account==='local'&&r.persona_id==='qx'&&
  !r.context_scope&&typeof r.session==='string'&&/^web_[A-Za-z0-9_-]{1,92}$/u.test(r.session)&&
  typeof r.external_message_id==='string'&&/^web_[a-zA-Z0-9_-]{4,40}$/u.test(r.external_message_id);

const DAY=86_400_000, CST=8*3_600_000;
const digits='零一二三四五六七八九';
const pad=n=>String(n).padStart(2,'0');
function number(token){
  if(/^\d{1,2}$/u.test(token))return Number(token);
  const word=token.replaceAll('〇','零').replaceAll('两','二');
  if(word.length===1&&digits.includes(word))return digits.indexOf(word);
  const tens=/^([一二三四五]?)十([一二三四五六七八九]?)$/u.exec(word);
  if(tens)return 10*(tens[1]?digits.indexOf(tens[1]):1)+digits.indexOf(tens[2]);
  if(/^零[一二三四五六七八九]$/u.test(word))return digits.indexOf(word[1]);
  return NaN;
}
// Resolve relative dates against the attested *receipt*, never the process
// clock. A replay tomorrow must still describe the very same appointment.
function stamp(value){
  if(typeof value==='number')return Number.isSafeInteger(value)&&value>=0&&value<253402000000000?value:null;
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/u.test(value)||
     cstMinute(value.slice(0,16))===null)return null;
  return stamp(Date.parse(value));
}
function readWhen(input,reference){
  const now=stamp(reference);
  const date=/^(今天|明天|后天|(?:本|下)周[一二三四五六日天]|\d{4}-\d{2}-\d{2}|(?:\d{4}年)?\d{1,2}月\d{1,2}[日号])\s*/u.exec(input);
  if(!date)return null;
  let day=date[1];
  const full=/^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号]$/u.exec(day);
  if(full){
    if(!full[1]&&now===null)return null;
    day=(full[1]??new Date(now+CST).getUTCFullYear())+'-'+pad(full[2])+'-'+pad(full[3]);
  }else if(!day.includes('-')){
    if(now===null)return null;
    const shifted=new Date(now+CST);
    let delta=['今天','明天','后天'].indexOf(day);
    if(delta===-1){
      const weekDay=(shifted.getUTCDay()+6)%7;
      delta='一二三四五六日'.indexOf(day[2].replace('天','日'))-weekDay+(day.startsWith('下')?7:0);
    }
    day=new Date(shifted.getTime()+delta*DAY).toISOString().slice(0,10);
  }
  const clock=/^(凌晨|早上|上午|中午|下午|傍晚|晚上)?\s*(?:(\d{1,2})[:：](\d{2})(?![\d:：])|([\d零〇一二两三四五六七八九十]{1,3})[点时](半|一刻|三刻|钟|[\d零〇一二三四五六七八九十]{1,3}分)?(?![\d:：零〇一二两三四五六七八九十分半刻钟]))/u.exec(input.slice(date[0].length));
  if(!clock)return null;
  const [,period,digital,minutes,spoken,part]=clock;
  let h=number(digital??spoken);
  const m=minutes?Number(minutes):!part||part==='钟'?0:part==='半'?30:part==='一刻'?15:part==='三刻'?45:number(part.slice(0,-1));
  if(!Number.isInteger(h)||h>23||!Number.isInteger(m)||m>59)return null;
  if(!period&&spoken&&h>=1&&h<=12)return null; // “三点” without a period is ambiguous.
  if(period==='凌晨'&&h>5)return null;
  if(['早上','上午'].includes(period)&&(h<1||h>11))return null;
  if(period==='中午'&&h!==11&&h!==12)return null;
  if(['下午','傍晚','晚上'].includes(period)){
    if(h===0||h===12)return null;
    if(h<12)h+=12;
    if(period==='下午'&&h>18||period==='傍晚'&&(h<16||h>19)||period==='晚上'&&h<18)return null;
  }
  let dueAt=cstMinute(day+' '+pad(h)+':'+pad(m));
  if(full&&!full[1]&&now!==null&&(dueAt===null||dueAt<=now)){
    const nextYear=(new Date(now+CST).getUTCFullYear()+1)+'-'+pad(full[2])+'-'+pad(full[3]);
    dueAt=cstMinute(nextYear+' '+pad(h)+':'+pad(m));
  }
  if(dueAt===null||now!==null&&dueAt<=now)return null;
  return {dueAt,rest:input.slice(date[0].length+clock[0].length).trim()};
}
const naturalTitle=(raw,maxLen=120)=>{
  const title=raw.trim();
  if(!title||[...title].length>maxLen||/[?？；;，,。！!]/u.test(title)||
     /^(?:或者|或|[~～—-]|左右|以后|之前|之后|前\d|后\d|能否|是否)/u.test(title)||
     /(?:大概|可能|也许|如果|假如|取消提醒|取消约定|改到|提醒我|不确定|待定|行不行|好不好|[吗呢]$)/u.test(title)||
     /(?:明天|今天|后天|\d月\d|周[一二三四五六日天]|[\d零〇一二两三四五六七八九十][点时]|\d[:：]\d|北京时间|美东|纽约时间|当地时间|时区|\b(?:UTC|GMT|CST)\b)/iu.test(title))return null;
  return title;
};
const declarativeOrQuoted=/(?:只是|不是|并非|不用|不必|不要|别[真设记]|不算|[这那]是|["“”「」『』])/u;
function conversational(text,receiptId,reference){
  const body=text.replace(/^(?:千星[，,：:\s]+)?(?:请)?(?:帮我)?\s*/u,'').replace(/[。!！]$/u,'').trim();
  const edit=/^(?:把|将)(.{1,130}?)(?:的(?:提醒|约定|安排))?\s*(?:改到|移到|调整到|挪到|推迟到|提前到)\s*(.+)$/u.exec(body);
  if(edit){
    const parsed=readWhen(edit[2],reference), title=naturalTitle(edit[1]);
    return !title||!parsed||parsed.rest?null:{action:'reschedule',title,dueAt:parsed.dueAt,receiptId};
  }
  const cancel=/^(?:取消|撤销)(?:[：: ]*(.+?)的(?:提醒|约定|安排)|(?:提醒|约定|安排)[：: ]+(.+))$/u.exec(body);
  if(cancel){
    const title=naturalTitle(cancel[1]??cancel[2]);
    return title?{action:'cancel',title,receiptId}:null;
  }
  const head=/^(?:提醒我|设个提醒|设置提醒|安排一下|安排|添加约定|约定)[，,：: ]*/u.exec(body);
  const parsed=readWhen(body.slice(head?.[0].length??0),reference);
  if(!parsed)return null;
  let rest=parsed.rest.replace(/^[，,：: ]+/u,'');
  const marker=/^(?:记得)?(?:请)?(?:帮我)?提醒我[，,：: ]*/u.exec(rest);
  if(!head&&!marker)return null;
  rest=rest.slice(marker?.[0].length??0);
  // Implicit conversational reminders only directly schedule short single-action phrases;
  // declarative/negated/quoted prose falls through to the LLM's structured qx_life_plan tool.
  if(declarativeOrQuoted.test(rest))return null;
  const title=naturalTitle(rest,16);
  const review=title==='自动整理本机活动回顾'&&body.startsWith('安排')&&!marker;
  return title?{action:'schedule',title,dueAt:parsed.dueAt,id:receiptId,...(review&&{nextAction:'world-review'})}:null;
}
export function parseOwnerAppointment(rawText,receiptId,referenceTime){
  if(typeof rawText!=='string'||rawText.length>225||/[\u0000-\u001f\u007f\u2028\u2029]/u.test(rawText))return null;
  const text=rawText.trim(), datetime="(\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2})";
  const added=new RegExp("^(?:帮我)?约定 "+datetime+" (.{1,120})$","u").exec(text);
  if(added){
    const dueAt=cstMinute(added[1]);
    if(dueAt!==null)return {action:'schedule',title:added[2],dueAt,id:receiptId};
  }
  const moved=new RegExp("^改约定 (.{1,120}) 到 "+datetime+"$","u").exec(text);
  if(moved){
    const dueAt=cstMinute(moved[2]);
    if(dueAt!==null)return {action:'reschedule',title:moved[1],dueAt,receiptId};
  }
  const canceled=/^取消约定 (.{1,120})$/u.exec(text);
  return canceled?{action:'cancel',title:canceled[1],receiptId}:conversational(text,receiptId,referenceTime);
}
export function readAppointment(row,referenceTime=row?.ts){
  if(!isOwnerChat(row))return null;
  const receiptId='web-'+createHash('sha256').update(JSON.stringify([row.session,row.external_message_id])).digest('hex').slice(0,48);
  return parseOwnerAppointment(row.text,receiptId,referenceTime);
}
export function readQQAppointment(msg,scopeKey,referenceTime=msg?.at){
  if(!msg||msg.kind!=='private'||typeof msg.text!=='string'||typeof msg.message!=='string'||!msg.message)return null;
  const receiptId='qq-'+createHash('sha256').update(JSON.stringify([scopeKey,msg.message])).digest('hex').slice(0,48);
  return parseOwnerAppointment(msg.text,receiptId,referenceTime);
}
export function applyAppointment(world,command,allowReview=true){
  if(!command)return null;
  const {action,title,dueAt,id}=command;
  if(action==='schedule')return world.schedule({id,title,dueAt,nextAction:command.nextAction});
  if(action==="cancel"||action==="reschedule"){
    const result=world.changeByTitle(command,allowReview);
    return result;
  }
  return null;
}

// The caller enforces the host's private web/owner scope. This is a projection
// of existing World rows, not another memory store or an appointment receipt.
export function appointmentContext(query,snapshot){
  if(typeof query!=='string'||query.length>80||/[\x00-\x1f\x7f\u2028\u2029]/u.test(query))return null;
  const body=query.trim().replace(/(?:呀|吗|呢|啊)?[?？。!！]?$/u,'');
  const [,when,wording]=/^(?:千星[，,：: ]+)?(?:请)?(?:帮我)?(?:看一下|看看|查一下|查查|列出|回顾一下)?(?:我们?的?)?(昨天|今天|明天|接下来|近期)?(?:我们?的?)?(.*)$/u.exec(body);
  const named=/^(?:还有哪些|有哪些|还有什么|有什么|有没有|还剩哪些|剩下哪些|未完成的)(?:新的|未完成的|待处理的|没完成的)?(?:安排|约定|日程|提醒|待办(?:事项)?)$/u.test(wording)||
    (when&&/^的(?:安排|约定|日程|提醒|待办(?:事项)?)(?:是什么|有哪些)?$/u.test(wording));
  const missed=/^(?:还)?错过了?(?:哪些|什么)(?:安排|约定|日程|提醒|待办(?:事项)?|事)?$/u.test(wording);
  const unfinished=/^(?:还)?(?:没做完(?:什么|哪些)(?:事|待办(?:事项)?)?|有(?:什么|哪些)(?:事|待办(?:事项)?)?没做完)$/u.test(wording)||
    (named&&/(?:未完成|没完成|待处理)/u.test(wording));
  if(!named&&!missed&&!unfinished)return null;
  const view=typeof snapshot==='function'?snapshot():snapshot;
  const now=stamp(view?.now);
  if(!Array.isArray(view?.activities)||now===null)return null;
  const offset={昨天:-1,今天:0,明天:1}[when];
  const day=offset===undefined?null:Math.floor((now+CST)/DAY)+offset;
  const eligible=view.activities.filter(r=>{
    if(r?.kind!=='appointment'||r.source!=='owner'||(!['scheduled','due'].includes(r.state)&&(r.state!=='missed'||r.nextAction))||
       typeof r.title!=='string'||!r.title.trim()||!Number.isSafeInteger(r.dueAt)||stamp(r.dueAt)===null||
       /(?:[\x00-\x1f\x7f\u2028\u2029]|(?:api[_ -]?key|password|cookie|token|密钥|密码|验证码)\s*[:：=]|\bBearer\s|\bsk-[\w-]{12,}|-----BEGIN .*PRIVATE KEY-----)/iu.test(r.title))return false;
    if(missed&&r.state!=='missed')return false;
    if(day!==null)return Math.floor((r.dueAt+CST)/DAY)===day;
    if(when==='接下来'||when==='近期')return r.dueAt>=now;
    return true;
  }).sort((a,b)=>{
    const priority=row=>unfinished?(row.state==='missed'?0:row.dueAt<=now?1:2):Number(row.state==='missed');
    return priority(a)-priority(b)||(a.state==='missed'&&b.state==='missed'?b.dueAt-a.dueAt:a.dueAt-b.dueAt);
  });
  const rows=eligible.slice(0,3).map(row=>{
    const chars=[...row.title];
    return {时间:new Date(row.dueAt+CST).toISOString().slice(0,16).replace('T',' '),
      事项:chars.length>52?chars.slice(0,51).join('')+'…':row.title,
      状态:row.state==='missed'?'已错过，未确认完成':row.dueAt<=now?'已到时间，未确认完成':'已安排'};
  });
  return rows.length?'北京时间 UTC+8；个人约定摘录（最多三项，不代表完成或总数）：'+JSON.stringify(rows):null;
}
