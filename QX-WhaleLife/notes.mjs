/** 按分区隔离的候选笔记 SQLite 存储与乐观锁审核流转；不负责自动提取或上下文拼装，依赖 policy.mjs 校验标识与正文。 */
import { DatabaseSync } from "node:sqlite";
import { id,snippet } from "./policy.mjs";
export function createNotes(path) {
  const db=new DatabaseSync(path);
  db.exec(`CREATE TABLE IF NOT EXISTS notes (
    partition TEXT NOT NULL,
    id TEXT NOT NULL,
    text TEXT NOT NULL,
    origin TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('candidate','approved','rejected','forgotten')),
    rev INTEGER NOT NULL,
    PRIMARY KEY(partition,id)
  );`);
  const get=db.prepare("SELECT id,text,origin,state,rev FROM notes WHERE partition=? AND id=?");
  const all=db.prepare("SELECT id,text,origin,state,rev FROM notes WHERE partition=? ORDER BY rowid DESC LIMIT 100");
  const approved=db.prepare("SELECT text FROM notes WHERE partition=? AND state='approved' ORDER BY rowid DESC LIMIT 8");
  const add=db.prepare("INSERT INTO notes VALUES (?, ?, ?, ?, 'candidate', 1)");
  const change=db.prepare("UPDATE notes SET state=?,rev=rev+1 WHERE partition=? AND id=? AND rev=? AND state=?");
  const total=db.prepare("SELECT COUNT(*) AS n FROM notes WHERE partition=?");
  function candidate(partition,v) {
    const key=id(v.id), text=snippet(v.text,400), origin=snippet(v.origin,160);
    const existing=get.get(partition,key);
    if(existing){if(existing.text===text&&existing.origin===origin)return {...existing};throw Error("候选 ID 冲突");}
    if(total.get(partition).n>=100)throw Error("验收空间已有 100 条记忆记录");
    add.run(partition,key,text,origin);
    return {...get.get(partition,key)};
  }
  function review(partition,v) {
    const key=id(v.id);
    const target={approve:["candidate","approved"],reject:["candidate","rejected"],forget:["approved","forgotten"]}[v.action];
    if(!target||!Number.isSafeInteger(v.rev)||v.rev<1)throw Error("无效审核");
    if(!change.run(target[1],partition,key,v.rev,target[0]).changes)throw Error("状态、范围或版本不匹配，已拒绝");
    return {...get.get(partition,key)};
  }
  return {candidate,review,list:p=>all.all(p).map(row=>({...row})),approved:p=>approved.all(p).map(x=>x.text),close:()=>db.close()};
}
