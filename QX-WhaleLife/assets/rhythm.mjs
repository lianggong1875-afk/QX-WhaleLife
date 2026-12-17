/**
 * Cheap private planning on the existing host tick. No timer, API, model, chat,
 * or task dispatcher. The life6 scheduler remains the owner of appointments.
 */
import {randomUUID} from 'node:crypto';
import {clean,fields,fail,revision,privateStore,timestamp} from './private-store.mjs';

const HOUR=3600000, DAY=24*HOUR;
const hhmm=/^(?:[01]\d|2[0-3]):[0-5]\d$/u;
const toLocal=ms=>new Date(ms+8*HOUR).toISOString();
const statusPending=new Set(['planned','due','active','paused']);
const unansweredOffer=a=>a?.source==='local-policy'&&a.startedAt==null&&['planned','due'].includes(a.status);
const schema=`
  CREATE TABLE IF NOT EXISTS qx_rhythm_state(
    owner TEXT PRIMARY KEY,rev INTEGER NOT NULL,enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),
    daily_at TEXT NOT NULL,last_day TEXT NOT NULL,updated_at INTEGER NOT NULL,rest_until INTEGER NOT NULL,
    last_chat TEXT NOT NULL,last_activity TEXT NOT NULL,activity TEXT CHECK(activity IS NULL OR json_valid(activity))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS qx_rhythm_interest(
    owner TEXT NOT NULL,id TEXT NOT NULL,title TEXT NOT NULL,updated INTEGER NOT NULL,suggested INTEGER,
    finished INTEGER NOT NULL DEFAULT 0,unanswered INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(owner,id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS qx_rhythm_receipt(
    owner TEXT NOT NULL,rev INTEGER NOT NULL,event TEXT NOT NULL,at INTEGER NOT NULL,title TEXT NOT NULL,
    note TEXT NOT NULL,evidence TEXT NOT NULL,activity_id TEXT,
    PRIMARY KEY(owner,rev)
  ) STRICT;
`;
// Bound the JSON transport cost as well as characters. Do not scan huge stale recaps.
function contextString(value){
  let result='',bytes=0,count=0;
  for(const ch of value??''){
    if(++count>120||(bytes+=Buffer.byteLength(JSON.stringify(ch))-2)>256)break;
    result+=ch;
  }
  return result;
}
const interestKey=title=>title.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ');
const human=(op,name)=>clean(op[name],100);
const scheduleTime=(at,now)=>{
  if(timestamp(at)<now-60_000||at>now+366*DAY)fail('invalid-time');
  return Math.max(at,now);
};

export function openRhythm(options={}){
  const {db,owner,atomic,stamp,close}=privateStore(options,schema);
  const state=db.prepare(`SELECT rev,enabled,daily_at AS dailyAt,last_day AS lastDay,updated_at AS updatedAt,
    rest_until AS restUntil,last_chat AS lastChat,last_activity AS lastActivity,activity
    FROM qx_rhythm_state WHERE owner=?`);
  const put=db.prepare(`INSERT INTO qx_rhythm_state VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(owner) DO UPDATE SET rev=excluded.rev,enabled=excluded.enabled,daily_at=excluded.daily_at,
    last_day=excluded.last_day,updated_at=excluded.updated_at,rest_until=excluded.rest_until,
    last_chat=excluded.last_chat,last_activity=excluded.last_activity,activity=excluded.activity`);
  const list=db.prepare(`SELECT title,updated AS updatedAt,suggested AS lastSuggestedAt,finished,unanswered
    FROM qx_rhythm_interest WHERE owner=? ORDER BY updated DESC,id`);
  const candidate=db.prepare(`SELECT id,title FROM qx_rhythm_interest WHERE owner=? AND unanswered<2
    AND updated>=? AND updated<=? AND (suggested IS NULL OR suggested<=?)
    ORDER BY suggested IS NOT NULL, suggested, updated DESC, id LIMIT 1`);
  const note=db.prepare('INSERT INTO qx_rhythm_receipt VALUES(?,?,?,?,?,?,?,?)');
  const history=db.prepare(`SELECT rev,event,at,title,note,evidence,activity_id AS activityId
    FROM qx_rhythm_receipt WHERE owner=? AND rev<? ORDER BY rev DESC LIMIT ?`);
  function read(){
    const row=state.get(owner);
    if(!row)return {rev:0,enabled:false,dailyAt:'09:00',lastDay:'',updatedAt:0,restUntil:0,lastChat:'',lastActivity:'',activity:null};
    return {...row,enabled:row.enabled===1,activity:row.activity?JSON.parse(row.activity):null};
  }
  function record(s,at,event,{title='',note:body='',evidence='owner-request',activityId=null}={}){
    s.rev++;
    s.updatedAt=at;
    put.run(owner,s.rev,Number(s.enabled),s.dailyAt,s.lastDay,at,s.restUntil,s.lastChat,s.lastActivity,
      s.activity?JSON.stringify(s.activity):null);
    note.run(owner,s.rev,event,at,title,body,evidence,activityId);
    return {rev:s.rev,event,at,title,note:body,evidence,activityId};
  }
  function receipts(opts={}){
    fields(opts,'before','limit');
    const {before=Number.MAX_SAFE_INTEGER,limit=12}=opts;
    if(!Number.isSafeInteger(before)||before<1||!Number.isSafeInteger(limit)||limit<1||limit>100)fail();
    stamp();
    return history.all(owner,before,limit).map(r=>({...r}));
  }
  function snapshot(){
    const s=read(),items=receipts();
    return {...s,resting:s.restUntil>stamp(),interests:list.all(owner).map(r=>({...r})),
      latest:items[0]??null,receipts:items,timeZone:'Asia/Shanghai'};
  }
  function write(op){
    if(!op||typeof op.action!=='string')fail();
    return atomic(()=>{
      const {action}=op,s=read(),at=stamp(),a=s.activity;
      revision(op.rev,s.rev);
      if(at<s.updatedAt)fail('clock-regressed');
      const keys=(...names)=>fields(op,'action','rev',...names);
      const requireState=(...valid)=>{if(!a||!valid.includes(a.status))fail('invalid-state');};
      const associate=title=>{
        const id=interestKey(title);
        if(!db.prepare('SELECT 1 FROM qx_rhythm_interest WHERE owner=? AND id=?').get(owner,id)&&list.all(owner).length>=64)
          fail('interest-full');
        db.prepare(`INSERT INTO qx_rhythm_interest(owner,id,title,updated) VALUES(?,?,?,?)
          ON CONFLICT(owner,id) DO UPDATE SET title=excluded.title,updated=excluded.updated,unanswered=0`)
          .run(owner,id,title,at);
        return id;
      };
      let receipt={};
      switch(action){
        case 'configure':
          keys('enabled','dailyAt');
          if(typeof op.enabled!=='boolean'||typeof op.dailyAt!=='string'||!hhmm.test(op.dailyAt))fail();
          s.enabled=op.enabled;s.dailyAt=op.dailyAt;
          receipt.note=s.enabled?'每日 '+s.dailyAt+'（北京时间）':'自主安排已关闭';
          break;
        case 'cue':
          // This is an owner-written bookmark. It is never appended to the receipt history.
          keys('note');s.lastChat=clean(op.note,120,false,true);
          break;
        case 'interest':case 'retire':{
          keys('title');
          const title=human(op,'title');
          if(action==='interest')associate(title);
          else{
            const key=interestKey(title);
            if(!db.prepare('DELETE FROM qx_rhythm_interest WHERE owner=? AND id=?').run(owner,key).changes)fail('not-found');
            if(unansweredOffer(a)&&a.interestId===key){
              a.status='cancelled';a.endedAt=at;receipt.activityId=a.id;
            }
          }
          receipt.title=title;
          break;
        }
        case 'plan':{
          keys('title','at','interest');
          if(a&&statusPending.has(a.status))fail('activity-unfinished');
          const title=human(op,'title'),due=scheduleTime(op.at,at);
          const interestId=op.interest?associate(human(op,'interest')):null;
          if(op.interest!==undefined&&typeof op.interest!=='string')fail();
          s.activity={id:randomUUID(),title,at:due,interestId,status:'planned',source:'owner',createdAt:at};
          receipt={title,activityId:s.activity.id};
          break;
        }
        case 'resume':
          keys();
          if(s.restUntil<=at)fail('invalid-state');
          s.restUntil=0;break;
        case 'start':case 'continue':{
          keys();
          if(action==='start')requireState('planned','due','paused');
          else requireState('paused','due');
          s.restUntil=0;a.status='active';a.startedAt??=at;a.resumedAt=at;
          s.lastActivity=a.title;
          if(a.interestId)db.prepare('UPDATE qx_rhythm_interest SET unanswered=0,updated=? WHERE owner=? AND id=?')
            .run(at,owner,a.interestId);
          receipt={title:a.title,activityId:a.id,evidence:'owner-reported'};
          break;
        }
        case 'pause':case 'finish':{
          keys('note',...(action==='pause'?['at']:[]));
          requireState('active');
          const body=clean(op.note,240,true);
          if(action==='pause'){
            a.status='paused';a.pausedAt=at;a.at=op.at===undefined?null:scheduleTime(op.at,at);a.bookmark=body;
          }else{
            a.status='completed';a.endedAt=at;delete a.bookmark;
            if(a.interestId)db.prepare('UPDATE qx_rhythm_interest SET finished=finished+1,unanswered=0,updated=?,suggested=? WHERE owner=? AND id=?')
              .run(at,at,owner,a.interestId);
          }
          s.lastActivity=a.title;
          receipt={title:a.title,note:body,activityId:a.id,evidence:'owner-reported'};
          break;
        }
        case 'cancel':
          keys();requireState('planned','paused','due','active');
          a.status='cancelled';a.endedAt=at;
          receipt={title:a.title,activityId:a.id};
          break;
        case 'rest':
          keys('until');s.restUntil=scheduleTime(op.until??at+6*HOUR,at);
          if(s.restUntil<=at)fail('invalid-time');
          if(a?.status==='active'){
            a.status='paused';a.pausedAt=at;a.at=null;
            receipt={title:a.title,activityId:a.id};
          }
          break;
        default:fail();
      }
      if(action==='cue'){
        // A bookmark updates the state revision but is deliberately not a receipt.
        s.rev++;s.updatedAt=at;
        put.run(owner,s.rev,Number(s.enabled),s.dailyAt,s.lastDay,at,s.restUntil,s.lastChat,s.lastActivity,
          s.activity?JSON.stringify(s.activity):null);
        return snapshot();
      }
      record(s,at,action,receipt);
      return snapshot();
    });
  }

  // Only an eligible change starts a transaction. Re-evaluate under the lock: two
  // concurrent console processes must not issue two main wakes or two reminders.
  function decision(s,now){
    if(!s.enabled)return {skip:'disabled'};
    if(now<s.updatedAt)return {skip:'clock-regressed'};
    if(now<s.restUntil)return {skip:'resting'};
    const local=toLocal(now),day=local.slice(0,10);
    const primary=day>s.lastDay&&local.slice(11,16)>=s.dailyAt;
    const a=s.activity;
    if(a?.status==='active')return {skip:'in-progress'};
    if(unansweredOffer(a)&&now-a.at>=DAY)
      return {event:'expired',day};
    if(a?.status==='due')return {skip:'awaiting-choice'};
    if(['planned','paused'].includes(a?.status)){
      if(a.at!==null&&a.at<=now)return {event:'due',primary,day};
      if(a.status==='paused'&&a.at===null&&primary)return {event:'continue-offer',primary,day};
      return {skip:'not-due'};
    }
    if(!primary)return {skip:'not-due'};
    // A suggestion ages out. Two unanswered offers silence an interest until it is renewed.
    const choice=candidate.get(owner,now-30*DAY,now,now-3*DAY);
    return choice?{event:'suggested',choice,primary,day}:{skip:'idle'};
  }
  function tick(info={}){
    fields(info,'available','pending','lastChat','unfinished');
    if(info.available!==true)return {changed:false,status:'quiet'};
    const pending=info.pending??0;
    if(!Number.isSafeInteger(pending)||pending<0)fail();
    const first=decision(read(),stamp());
    if(first.skip)return {changed:false,status:first.skip};
    return atomic(()=>{
      const s=read(),now=stamp(),d=decision(s,now);
      if(d.skip)return {changed:false,status:d.skip};
      const old=s.activity;
      const context={
        lastActivity:contextString(s.lastActivity),
        lastChat:contextString(s.lastChat||(typeof info.lastChat==='string'?info.lastChat:'')),
        unfinished:contextString(old&&statusPending.has(old.status)?[old.title,old.bookmark].filter(Boolean).join(' · '):
          typeof info.unfinished==='string'?info.unfinished:''),
        pending,
      };
      if(d.primary)s.lastDay=d.day;
      if(d.event==='expired'){
        old.status='expired';old.endedAt=now;
      }else if(d.event==='suggested'){
        const {title,id}=d.choice;
        s.activity={id:randomUUID(),title,interestId:id,status:'planned',source:'local-policy',createdAt:now,at:now+90*60000};
        db.prepare('UPDATE qx_rhythm_interest SET suggested=?,unanswered=unanswered+1 WHERE owner=? AND id=?')
          .run(now,owner,id);
      }else old.status='due';
      const receipt=record(s,now,d.event,{activityId:s.activity.id,title:s.activity.title,evidence:'local-policy'});
      if(d.event==='expired')return {changed:true,status:'expired',receipt};
      return {changed:true,status:d.primary?'primary':'follow-up',receipt,context};
    });
  }
  return Object.freeze({view:()=>atomic(snapshot,false),write,receipts,tick,close});
}
