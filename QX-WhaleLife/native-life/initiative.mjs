/** 管理主动联系的安静时段、冷却与每日限额状态机；不是任务队列且绝不重试未确认投递，依赖 World 时钟与 sqlite 表。 */
import {randomUUID} from 'node:crypto';

// Adapted from akisawadayo/dsh-drop-by 1.4.4, lib/host.js @ 59d7bc7c27cb871bb3ee6ad56c383ed8c55764e3.
// Copyright (c) 2026 akisawadayo. MIT: LICENSE-drop-by.txt. Use the World clock instead of the process zone.
function inQuiet({quietFrom:a,quietTo:b},hour){
  if(a===b)return false;
  return a<b?hour>=a&&hour<b:hour>=a||hour<b;
}
// Only the provider's structured toolCalls are executable. Never replay text tags.
const qqOutputTokens = new RegExp([
  /(?<code>```[\s\S]*?```|`[^`\r\n]*`)/.source,
  /<\s*(?<close>\/?)\s*[｜|\s]+DSML[｜|\s]+[^<>]*(?:>|$)/u.source,
  /<\|(?<legacy>tool_calls?_(?:begin|end)|tool_call|function_call|im_end|end_of_turn)(?:\|>|$)/.source,
].join('|'), 'giu');
export function qqVisibleText(text = '') {
  let start = 0, depth = 0, visible = '';
  for (const tag of text.matchAll(qqOutputTokens)) {
    const { code, close, legacy } = tag.groups;
    if (!depth) visible += text.slice(start, tag.index);
    if (code) {
      if (!depth) visible += code;
    } else if (close !== undefined) {
      depth = close ? Math.max(0, depth - 1) : depth + 1;
    } else {
      depth = /^(tool_calls?_end|im_end|end_of_turn)$/iu.test(legacy) ? 0 : depth + 1;
    }
    start = tag.index + tag[0].length;
  }
  if (!depth) visible += text.slice(start);
  return visible.trim();
}

export function tidyForQq(text){
  return qqVisibleText(text).replace(/```[\s\S]*?(?:```|$)/g,'')
    .replace(/`([^`]*)`/g,'$1').replace(/\*\*([^*]+)\*\*/g,'$1')
    .replace(/^\s{0,3}#{1,6}\s*/gm,'').replace(/\n{3,}/g,'\n\n').trim();
}

const MINUTE=60000;
const OPPORTUNITY_GRACE=15*MINUTE;
const defaults={enabled:false,quietFrom:23,quietTo:8,warmupMinutes:5,cooldownMinutes:30,dailyCap:2};
function validate(p){
  if(!p||typeof p.enabled!=='boolean'||Object.keys(p).some(k=>!Object.hasOwn(defaults,k)))return false;
  return Object.entries({quietFrom:23,quietTo:23,warmupMinutes:1440,cooldownMinutes:1440,dailyCap:100})
    .every(([k,max])=>Number.isSafeInteger(p[k])&&p[k]>=0&&p[k]<=max);
}

// This is a check at an existing World wake, not a task queue. Never retry an unconfirmed delivery.
export function openContact(db,now,local,ready){
  const started=now();
  db.exec('CREATE TABLE IF NOT EXISTS life6_contact(scope TEXT PRIMARY KEY, state TEXT NOT NULL) STRICT');
  const read=db.prepare('SELECT state FROM life6_contact WHERE scope=?');
  const write=db.prepare('INSERT INTO life6_contact VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET state=excluded.state');
  function get(scope){
    const row=read.get(scope);
    return row?JSON.parse(row.state):{settings:defaults,rev:0,human:0,seen:0,pausedUntil:0,reason:'off'};
  }
  function save(scope,s){write.run(scope,JSON.stringify(s));}
  function reason(scope,value){
    const s=get(scope);
    if(s.reason===value)return;
    s.reason=value;save(scope,s);
  }
  function view(scope){
    const {settings,rev,pausedUntil,reason}=get(scope);
    return {settings,rev,pausedUntil,reason};
  }
  function configure(scope,{settings,rev,pauseMinutes}){
    const s=get(scope);
    if(s.rev!==rev)return false;
    if(settings!==undefined){
      if(!validate(settings))return false;
      if(!s.settings.enabled&&settings.enabled)s.enabledAt=now();
      s.settings=settings;
      // Saving new contact preferences is an explicit new instruction; an old
      // one-minute no-op check must not swallow the first opportunity.
      s.checked=0;
    }else if(Number.isSafeInteger(pauseMinutes)&&pauseMinutes>=0&&pauseMinutes<=1440){
      s.pausedUntil=pauseMinutes?now()+pauseMinutes*MINUTE:0;
    }else return false;
    s.rev++;s.reason=!s.settings.enabled?'off':s.pausedUntil>now()?'paused':'waiting';
    save(scope,s);return true;
  }
  function human(scope){
    const s=get(scope);
    s.human=now();s.seen++;s.waiting=false;
    save(scope,s);
  }
  // Owner activity and delivery counts belong to the bound friend, not to a particular reply model.
  function blocked(s,usage,at,unavailable){
    const p=s.settings,{minute,date}=local(at);
    if(!p.enabled)return 'off';
    if(s.pausedUntil>at)return 'paused';
    if(unavailable)return unavailable;
    if(!p.dailyCap||usage.day===date&&usage.used>=p.dailyCap)return 'limit';
    if(usage.waiting)return usage.waiting;
    if(at-started<p.warmupMinutes*MINUTE)return 'warmup';
    if(inQuiet(p,Math.floor(minute/60)))return 'quiet';
    if(at-usage.human<p.cooldownMinutes*MINUTE)return 'cooldown';
    return null;
  }
  const mark=db.prepare("UPDATE life6_thought SET attempt=?,attemptAt=? WHERE scope=? AND id=? AND rev=? AND status='open' AND attempt IS NULL");
  const complete=db.prepare("UPDATE life6_thought SET status=?,progress=?,updated=?,rev=rev+1 WHERE scope=? AND id=? AND attempt=? AND status='open'");
  function begin(scope,unavailable,review,audience=scope){
    const s=get(scope),at=now();
    if(!s.settings.enabled)return;
    const usage=audience===scope?s:get(audience);
    const stop=blocked(s,usage,at,unavailable);
    if(stop){reason(scope,stop);return;}
    // A missed chance isn't a queued message. A real startup wait or chat cooldown is not a missed chance.
    const wait=(from,minutes)=>at-from<=minutes*MINUTE+OPPORTUNITY_GRACE?minutes*MINUTE:0;
    const grace=OPPORTUNITY_GRACE+Math.max(wait(started,s.settings.warmupMinutes),wait(usage.human,s.settings.cooldownMinutes));
    const [item]=ready(scope,{contact:true,since:Math.max(started,s.checked??0,at-grace),today:local(at).date});
    // Throttle repeated background checks, not a newly confirmed opportunity. A silent
    // fresh-review reflection must not make a linked owner event that arrives seconds
    // later miss its only chance (the first item's attempt is already reserved).
    if(s.checked&&at-s.checked<MINUTE&&!item)return;
    // A fresh World review can inspire a private note, never an unsolicited message on its own.
    const fresh=review&&review.at>=Math.max(started,s.enabledAt)&&review.at<=at&&at-review.at<OPPORTUNITY_GRACE&&review.id!==s.review;
    if(!item&&!fresh){reason(scope,'waiting');return;}
    const turn=randomUUID();
    if(item&&!mark.run(turn,at,scope,item.id,item.rev).changes)return;
    s.checked=at;s.turn=turn;s.reason='thinking';
    if(fresh)s.review=review.id;
    save(scope,s);
    return {scope,audience,turn,item,rev:s.rev,seen:usage.seen,event:item?item.event:review.id,day:local(at).date};
  }
  function current(offer,unavailable){
    const {scope,turn,item}=offer,s=get(scope);
    const usage=offer.audience===scope?s:get(offer.audience),at=now();
    if(s.turn!==turn||s.rev!==offer.rev||usage.seen!==offer.seen||local(at).date!==offer.day||blocked(s,usage,at,unavailable))return false;
    return !item||ready(scope,{contact:true,turn}).some(x=>x.id===item.id&&x.rev===item.rev&&x.event===item.event);
  }
  function submit(offer,unavailable){
    if(!offer.item||!current(offer,unavailable))return false;
    const usage=get(offer.audience);
    if(usage.day!==offer.day){usage.day=offer.day;usage.used=0;usage.sent=0;}
    // A frame may reach QQ without its receipt. Reserve it once; only an ack increments sent.
    usage.used++;usage.waiting='unknown';save(offer.audience,usage);
    return true;
  }
  function finish(offer,outcome){
    const {scope,turn,item}=offer,s=get(scope);
    if(turn!==s.turn)return;
    if(item&&['sent','saved','unknown'].includes(outcome)){
      const at=now();
      complete.run(outcome,outcome,at,scope,item.id,turn);
      if(outcome!=='unknown'){
        const usage=offer.audience===scope?s:get(offer.audience);
        usage.sent++;
        if(usage.seen===offer.seen)usage.waiting='unanswered';
        if(usage!==s)save(offer.audience,usage);
      }
    }
    delete s.turn;
    if(s.rev===offer.rev)s.reason=outcome;
    save(scope,s);
  }
  // Desktop and QQ owner now share one contact lane. The presence of an
  // enabled lane is what matters; its historical channel prefix does not.
  const enabled=db.prepare("SELECT 1 FROM life6_contact WHERE json_extract(state,'$.settings.enabled')=1 LIMIT 1");
  return {view,configure,human,begin,current,submit,finish,hasDesktop:()=>!!enabled.get()};
}
