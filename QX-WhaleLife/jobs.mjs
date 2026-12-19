/** 单进程 SQLite 后台任务队列管理器，保证同 ID 幂等与串行消费；不提供跨进程分布式锁，由调用方注入 execute 回调。 */
import {DatabaseSync} from 'node:sqlite';

// One live manager per database. Persistence is not a distributed worker lock.
const ACTIVE = new Set(['queued','running']);
const LIMITS = {id:128,text:32768,room:512,result:262144,pending:128};
function checked(value, key) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') || Buffer.byteLength(value)>LIMITS[key]) {
    throw new TypeError(`Invalid job ${key}`);
  }
  return value;
}

export function createJobs(databasePath, execute) {
  if (typeof execute !== 'function') throw new TypeError('Executor required');
  const db = new DatabaseSync(databasePath);
  const waiters = new Map();
  let active = null, closed = false;
  try {
    db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, text TEXT NOT NULL, status TEXT NOT NULL
          CHECK(status IN ('queued','running','succeeded','failed','cancelled','uncertain')),
        result TEXT, error TEXT, room TEXT,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );`);
    db.prepare("UPDATE jobs SET status='uncertain', error='Interrupted before outcome was recorded', updated_at=? WHERE status='running'").run(Date.now());
  } catch (e) { db.close(); throw e; }

  const byId = db.prepare('SELECT * FROM jobs WHERE id=?');
  const queue = db.prepare("SELECT * FROM jobs WHERE status='queued' ORDER BY rowid LIMIT 1");
  const mutate = db.prepare('UPDATE jobs SET status=?, result=?, error=?, updated_at=? WHERE id=? AND status=?');
  const insert = db.prepare("INSERT INTO jobs(id,text,status,created_at,updated_at) VALUES (?,?,'queued',?,?)");
  const count = db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued','running')");
  const setRoom = db.prepare('UPDATE jobs SET room=?, updated_at=? WHERE id=?');
  const all = db.prepare('SELECT * FROM jobs ORDER BY rowid DESC LIMIT 200');
  const inbox = db.prepare("SELECT id,result,updated_at FROM jobs WHERE room=? AND status='succeeded' ORDER BY rowid DESC LIMIT 200");
  function ensureOpen() {if (closed) throw new Error('Job manager is closed');}
  function get(id) { ensureOpen(); const value=byId.get(checked(id,'id')); return value ? {...value} : null; }
  function required(id) {const value=get(id); if(!value) throw new Error('Job not found'); return value;}
  function settle(id,row) {
    const waiter=waiters.get(id);
    if (waiter) {waiters.delete(id); waiter.resolve(row);}
  }
  function finish(task,status,result,error) {
    if (closed) return;
    mutate.run(status,result,error,Date.now(),task.id,'running');
    settle(task.id,get(task.id));
    active=null;
    dispatch();
  }
  function dispatch() {
    if(closed || active) return;
    const row=queue.get();
    if(!row) return;
    if(!mutate.run('running',null,null,Date.now(),row.id,'queued').changes) return;
    const task={id:row.id,controller:new AbortController()};
    active=task;
    // Enter executor in this stack frame, after durable transition.
    let output;
    try { output=execute({id:row.id,text:row.text,signal:task.controller.signal}); }
    catch (error) { output=Promise.reject(error); }
    Promise.resolve(output).then(value=>{
      if(typeof value!=='string' || Buffer.byteLength(value)>LIMITS.result || value.includes('\0')) {
        finish(task,'failed',null,'Invalid or oversized executor result');
      } else {
        finish(task,'succeeded',value,null);
      }
    },error=>finish(task,error?.uncertain?'uncertain':'failed',null,error?.uncertain?'Outcome not confirmed':'Executor failed'));
  }
  function submit({id,text}) {
    const existing=get(id);
    checked(text,'text');
    if(existing) {
      if(existing.text!==text) throw new Error('Job ID conflict');
      return existing;
    }
    if(count.get().n>=LIMITS.pending) throw new Error('Job queue is full');
    const now=Date.now();
    insert.run(id,text,now,now);
    dispatch();
    return get(id);
  }
  function cancel(id) {
    const row=required(id);
    if(!ACTIVE.has(row.status)) return row;
    mutate.run('cancelled',null,null,Date.now(),id,row.status);
    const current=get(id);
    settle(id,current);
    // A running cancelled task still occupies its slot until it settles.
    if(active?.id===id) active.controller.abort();
    return current;
  }
  function handoff({id,room}) {
    const row=required(id);
    checked(room,'room');
    if(row.status!=='succeeded') throw new Error('Only succeeded jobs can be returned');
    if(row.room && row.room!==room) throw new Error('Return cannot be reassigned');
    if(!row.room) setRoom.run(room,Date.now(),id);
    return get(id);
  }
  function wait(id) {
    const row=required(id);
    if(!ACTIVE.has(row.status)) return Promise.resolve(row);
    if(!waiters.has(id)) {
      let resolve,reject;
      const promise=new Promise((res,rej)=>{resolve=res; reject=rej;});
      waiters.set(id,{resolve,reject,promise});
    }
    return waiters.get(id).promise;
  }
  function close() {
    if(closed) return;
    closed=true;
    if(active) mutate.run('uncertain',null,'Manager closed before outcome was recorded',Date.now(),active.id,'running');
    for(const [id,waiter] of waiters) {
      const row=byId.get(id);
      if(!ACTIVE.has(row.status)) waiter.resolve({...row});
      else waiter.reject(new Error('Manager closed; queued job remains persisted'));
    }
    waiters.clear();
    db.close();
    active?.controller.abort();
  }
  dispatch(); // Persisted queued work has not started and can be dispatched.
  return {submit,get,hasActive:()=>{ensureOpen();return count.get().n>0||!!active;},returns:room=>{ensureOpen();return inbox.all(checked(room,'room')).map(row=>({...row}));},list:()=>{ensureOpen(); return all.all().map(row=>({...row}));},cancel,handoff,wait,close};
}
