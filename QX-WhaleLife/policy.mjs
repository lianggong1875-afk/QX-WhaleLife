/** 试验网关的千星基础身份定义、标识符/正文长度校验与私聊/群聊路由放行策略纯函数；不含 I/O 与状态。 */
import {createHash} from "node:crypto";
export const identity = Object.freeze({id:"qx",name:"千星",revision:"qx-trial-1"});
export const persona = "我是千星。自然地用简洁中文交流。分清已经完成与只收到请求，不声称做了没有做的事。";
export function id(value) {
  if (typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value)) throw new Error("标识无效");
  return value;
}
export function snippet(value, max=4000) {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error("正文为空或超长");
  return value;
}
export function scope(kind,room) {
  if (!["private","group"].includes(kind)) throw new Error("渠道类型无效");
  id(room);
  return createHash("sha256").update(JSON.stringify(["qx-trial-v1",kind,room])).digest("hex");
}
export function route({kind,room,sender,messageId,text,addressed}) {
  const partition=scope(kind,room);
  [sender,messageId].forEach(id);
  snippet(text);
  return Object.freeze({kind,room,sender,messageId,text,allow:kind==="private"||addressed===true,
    partition});
}
