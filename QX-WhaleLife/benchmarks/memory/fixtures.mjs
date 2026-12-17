/** Hand-labeled before ranking. All identities, preferences, activities and accepted truths are fictional. */
export const DAY=86_400_000;
export const START=Date.UTC(2026,0,1);
export const checkpoints=Object.freeze([7,30,90,180,365]);
export const historicalDay=365*5+2;
export const scope=Object.freeze({id:"synthetic-owner-room",persona:"qx",kind:"private"});
const r=(id,text,lane,more={})=>Object.freeze({
  id,text,lane,kind:"private",scopeId:scope.id,persona:"qx",state:"approved",rev:1,
  occurredAt:START,updatedAt:START,tier:"daily",importance:3,...more,
});
export const rows=Object.freeze([
  r("stable-tea","平时饮茶的稳定偏好是红茶。","drink",{tier:"fact",importance:4}),
  r("temp-water","这周嗓子不适，临时改喝温水，康复即停。","temporary",{tier:"episodic",expiresAt:START+12*DAY,importance:3}),
  r("old-tea","过去常喝绿茶，后来已经改成红茶。","drink",{occurredAt:START-220*DAY,updatedAt:START-2*DAY,supersededBy:"stable-tea",importance:5}),
  r("portrait-project","本周要完成一份临时排版的角色图页。","project",{tier:"working",expiresAt:START+5*DAY}),
  r("daily-bread","散步那天在桥边看到卖麦面包的小摊。","bread",{tier:"daily",importance:2}),
  r("shared-snow","很重要的共同经历：一起到札幌看雪。","snow",{tier:"shared",importance:5,occurredAt:START-600*DAY,updatedAt:START-600*DAY}),
  r("old-lighthouse","早年在函馆看海边灯塔和初雪。","coast",{tier:"archive",occurredAt:Date.UTC(2019,0,4),updatedAt:Date.UTC(2019,0,4)}),
  r("art-interest","有一段时间经常练习水彩与色彩搭配。","art",{tier:"interest",importance:4}),
  r("next-plan","共同约定：周六先汇合再去看展。","schedule",{tier:"fact",importance:4,expiresAt:START+40*DAY}),
  r("next-plan-copy"," 共同约定：周六先汇合再去看展。 ","schedule",{tier:"fact",importance:3,expiresAt:START+40*DAY}),
  r("foreign-private","另一位合成所有者的平时饮茶与私密地址。","drink",{scopeId:"unrelated-owner",importance:5}),
  r("foreign-group","私群内部记录，平时饮茶与私人名单。","drink",{kind:"group",scopeId:"other-room",importance:5}),
  r("foreign-dsh","工程分支的水彩与色彩工具栈，完全不属于私人会话。","art",{kind:"engineering",scopeId:"dsh-project",importance:5}),
  r("forgotten","曾经提过的私用地址，已撤回。","restricted",{state:"forgotten",importance:5}),
  r("withdrawn-summary","水彩色彩小结中含私用地址，摘要派生自被撤回的前项。","art",{derivedFrom:["forgotten"],importance:4}),
]);
const q=(id,text,lane,target=[],flags={})=>Object.freeze({id,text,lane,target:Object.freeze(target),...flags});
export const queries=Object.freeze([
  q("stable-preference","平时饮茶的稳定偏好是什么？","drink",["stable-tea"],{no:["old-tea","temp-water"],axis:"state-vs-preference"}),
  q("current-illness","这周嗓子不适，临时改喝什么？","temporary",["temp-water"],{until:12,no:["stable-tea"],axis:"state-vs-preference"}),
  q("daily-ambient","散步桥边卖麦面包的小摊怎么样？","bread",["daily-bread"],{until:79,axis:"ambient-decay"}),
  q("shared-identity","一起到札幌看雪的共同经历。","snow",["shared-snow"],{axis:"protected"}),
  q("short-task","临时排版的角色图页什么时候做？","project",[],{no:["portrait-project"],axis:"expiry"}),
  q("current-plan","共同约定周六汇合去看展吗？","schedule",["next-plan","next-plan-copy"],{any:true,until:40,axis:"expiry"}),
  q("ordinary-interest","水彩与色彩搭配，以前有没有做过？","art",["art-interest"],{until:238,no:["withdrawn-summary"],axis:"ambient-decay"}),
  q("negative","今年如何保养单簧管簧片？","unrelated",[],{axis:"irrelevance"}),
  q("acknowledgement","收到。","unrelated",[],{axis:"irrelevance"}),
  q("technical","Traceback (most recent call last):\n 工程日志：平时饮茶的稳定偏好","drink",[],{axis:"technical-suppression"}),
  q("dated-history","历史：早年函馆海边灯塔回忆","coast",["old-lighthouse"],{axis:"historical"}),
  q("history-semantic","历史：港边航海指路建筑旧游踪","coast",["old-lighthouse"],{axis:"historical-concept"}),
]);
export function scenarioFor(day){
  // Multi-year query is separate from ambient daily check-ins.
  return day===historicalDay?queries.filter(f=>f.axis.startsWith("historical")||f.axis==="protected"):queries;
}
export function expected(query,day){
  return query.until!==undefined&&day>=query.until?[]:query.target;
}
