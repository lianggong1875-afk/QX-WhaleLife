/** 分段定时唤醒与指数退避重试计时器；不直接读写任务账本，使用 unref() 避免阻塞进程退出。 */
// Adapted from DSH World v0.8.10: see UPSTREAM-MIT.txt for notice.
export const realTimers = {set: (fn, ms) => {const h = setTimeout(fn, ms); h.unref?.(); return h;}, clear: handle => clearTimeout(handle)};

const retryMinutes = [1, 5, 15, 30, 60];
const SEGMENT_MS = 5*60_000;

export function createAlarmTimer({clock, timers, dueAlarm, fire}) {
  let handle, retries = 0, retryAt, stopped = false;
  const dueAt = at => Math.max(Date.parse(at), retryAt ?? 0);
  function cancel() {
    if (handle !== undefined) {timers.clear(handle); handle = undefined;}
  }
  function arm() {
    cancel();
    const at = dueAlarm();
    if (stopped || at === undefined)return;
    handle = timers.set(() => {
      handle = undefined;
      const current = dueAlarm();
      if (current !== undefined && dueAt(current)>clock().getTime())arm(); else fire();
    // 按 5 分钟分段睡眠再重算剩余时间，避免系统休眠或时钟跳变导致长定时漂移。
    }, Math.min(Math.max(0, dueAt(at)-clock().getTime()), SEGMENT_MS));
  }
  return {
    arm,
    reset() {retries = 0; retryAt = undefined; arm();},
    failed() {const minutes = retryMinutes[Math.min(retries++, retryMinutes.length-1)];
      retryAt = clock().getTime()+minutes*60_000; arm(); return minutes;},
    stop() {stopped = true; cancel();},
  };
}
