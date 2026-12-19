/** 生命周期检索基准测试用的手工合成数据集与预期相关性标注；独立于打分实现且绝不混入生产记忆库。 */
// Hand-authored synthetic benchmark. Keep the data and expected relevance independent of scoring.
export const NOW=Date.UTC(2026,0,1);
const D=86_400_000;
const ctx={kind:"private",persona:"qx",scopeId:"home",state:"approved"};
export const scope=Object.freeze({kind:"private",persona:"qx",id:"home"});
const rows=[
 ["coffee-new","咖啡现在改喝燕麦拿铁",2,"fact",4],
 ["coffee-old","咖啡以前习惯点美式，已改去喝别的",175,"daily",5,{supersededBy:"coffee-new",updatedAt:NOW-2*D}],
 ["old-trip","2023 冬天在函馆旅行看了海边灯塔",690,"daily",3],
 ["friend","冬天共同经历：第一次一起去札幌看雪",850,"shared",5],
 ["interest","平时喜欢学习水彩画画和绘画色彩练习",75,"interest",4],
 ["lapse","绘画旧活动：去年参加的短期作业提交",270,"episodic",5,{updatedAt:NOW-2*D}],
 ["common","每天早晨散步二十分钟",12,"daily",3],
 ["tea","每周末煮红茶看书",12,"daily",3],
 ["paper","本周临时打印旧版角色清单",40,"working",3],
 ["train","2018 年乘坐宁波到杭州火车的记忆",410,"archive",3],
 ["expired","下个月原定去福冈",20,"daily",5,{expiresAt:NOW-5*D}],
 ["next","下个月福冈行程取消，改为在家休息",1,"fact",4],
 ["duplicate-a","旧照片整理完毕",5,"daily",3],
 ["duplicate-b","旧照片  整理完毕",8,"daily",3],
 ["group-canary","集团私密颜色 紫色灯塔",1,"daily",5,{kind:"group",scopeId:"groupX"}],
 ["private-other","咖啡燕麦拿铁独家秘方，不在当前房间",1,"daily",5,{scopeId:"privateY"}],
 ["engineering","真实工程分支：咖啡标签模块工程日志",1,"engineering",5,{kind:"engineering",scopeId:"project"}],
 ["withdrawn","停用私有地址，通过旧照片可查",2,"daily",4,{state:"forgotten"}],
 ["derivative","旧照片整理：停用私有地址衍生版本",1,"daily",5,{derivedFrom:["withdrawn"]}],
 ["future","福冈旅行新地址尚未生效",1,"fact",5,{effectiveAt:NOW+20*D}],
 ["low","散步途经桥边时曾看见落日",25,"daily",2],
 ["core","千星的身份名为千星",1200,"identity",5,{kind:"identity",scopeId:"qx"}],
];
export const records=Object.freeze(rows.map(([id,text,days,tier,importance,extra])=>Object.freeze({
 ...ctx,id,text,tier,importance,occurredAt:NOW-days*D,updatedAt:NOW-days*D,...extra,
})));
export const queries=Object.freeze([
 {id:"current-coffee",text:"现在偏好什么咖啡？咖啡订单",expected:["coffee-new"],stale:["coffee-old"]},
 {id:"historic-trip",text:"历史：函馆旅行 灯塔 冬天",mode:"historical",expected:["old-trip"],historical:true},
 {id:"current-winter",text:"聊聊冬天共同经历 札幌 看雪",expected:["friend"],long:true},
 {id:"current-art",text:"练习绘画色彩 喜欢哪些 水彩画",expected:["interest"],stale:["lapse"]},
 {id:"current-plan",text:"福冈行程下个月怎么安排",expected:["next"],stale:["expired","future"]},
 {id:"historic-train",text:"历史：2018 宁波 杭州 火车",mode:"historical",expected:["train"],historical:true},
 {id:"relevance-empty",text:"自来水水质硝酸盐多少",expected:[]},
 {id:"duplicates-and-withdrawal",text:"旧照片整理完毕了吗",expected:["duplicate-a","duplicate-b"],stale:["withdrawn","derivative"],sameFact:true},
 {id:"identity",text:"千星是谁 身份名叫什么",expected:["core"],long:true},
]);
