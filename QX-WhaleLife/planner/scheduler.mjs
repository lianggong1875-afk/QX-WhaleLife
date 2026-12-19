/** 空闲零开销的自主规划调度器，串联 alarm-timer.mjs 按窗口驱动 planner.run；资格判定与免打扰时间窗完全由可信宿主注入。 */
import {createAlarmTimer,realTimers} from './alarm-timer.mjs';

/** A separable zero-when-idle scheduler; eligibility/quiet/current owner comes from the trusted host. */
export function createPlannerScheduler(planner,{next,now=Date.now,timers=realTimers,onResult=()=>{},onError=(error)=>console.warn("[planner scheduler]",error)}={}){
  if(typeof next!=='function'||typeof planner?.run!=='function')throw Error('Missing trusted planner scheduler dependencies');
  let closed=false,running=null;
  const handled=new Set();
  function calculate(){
    if(closed||running)return null;
    const at=now(),item=next(at);
    if(!item||typeof item.scope!=='string'||typeof item.windowKey!=='string'||
      !['plan','diary'].includes(item.kind)||!Number.isSafeInteger(item.dueAt))return null;
    const key=JSON.stringify([item.scope,item.kind,item.windowKey]);
    if(handled.has(key)||!planner.settings(item.scope).enabled)return null;
    return {at,item,key};
  }
  function reportError(error){
    const failed=handlerError=>console.warn("[planner scheduler] error handler failed",handlerError);
    try{
      Promise.resolve(onError(error)).catch(failed);
    }catch(handlerError){
      failed(handlerError);
    }
  }
  function checked(){
    try{return calculate();}catch(error){
      reportError(error);
      return null;
    }
  }
  const alarm=createAlarmTimer({
    clock:()=>new Date(now()),timers,
    dueAlarm:()=>{const row=checked();return row?new Date(row.item.dueAt).toISOString():undefined;},
    fire:()=>void tick(),
  });
  async function tick(){
    const row=checked();
    if(!row||row.item.dueAt>row.at)return;
    running=new AbortController();
    try{
      const result=await planner.run({scope:row.item.scope,kind:row.item.kind,windowKey:row.item.windowKey,
        evidence:row.item.evidence??[],signal:running.signal});
      // Busy/no-evidence can change during this time window. Do not spin or bypass
      // the planner's durable budget/receipt checks upon retry.
      if(result.status==='busy'||result.status==='no-evidence'){
        running=null;alarm.failed();return;
      }
      handled.add(row.key);
      if(handled.size>96)handled.delete(handled.values().next().value);
      if(!closed){
        try{
          Promise.resolve(onResult(result)).catch(reportError);
        }catch(error){
          reportError(error);
        }
      }
      running=null;alarm.reset();
    }catch(cause){
      if(!closed)reportError(cause);
      running=null;alarm.failed();
    }
  }
  alarm.arm();
  return {arm:()=>alarm.arm(),close(){closed=true;alarm.stop();running?.abort();}};
}
