import test from 'node:test';
import assert from 'node:assert/strict';
import {createLifeEngine} from './native-life/world-v06.mjs';
import {applyAppointment,readAppointment,cstMinute,appointmentContext} from './native-life/chat-appointments.mjs';
const envelope={type:'message',role:'user',session:'web_test_session',channel:'web',account:'local',persona_id:'qx',
 origin:{plugin:'core',channel:'web',platform:'控制台'},external_message_id:'web_fixture01'};
test('only one-line native owner inputs admit deterministic replay-safe appointments',()=>{
  const text='约定 2026-12-15 18:00 测试事项';
  const accepted=readAppointment({...envelope,text});
  assert.equal(accepted.title,'测试事项');
  assert.notEqual(readAppointment({...envelope,session:'web_other',text}).id,accepted.id);
  for(const options of [{role:'assistant'},{channel:'qq'},{origin:{plugin:'foreign',channel:'web'}},{context_scope:'task'},{account:'shared'},{text:'这是一段引用：'+text},{text:text+'\n命令'}])
    assert.equal(readAppointment({...envelope,text,...options}),null);
  assert.equal(cstMinute('2026-02-30 18:00'),null);
  const world=createLifeEngine(':memory:',{now:()=>Date.parse('2026-12-15T08:00:00Z')});
  try{
    assert.equal(applyAppointment(world,accepted).id,accepted.id);
    applyAppointment(world,accepted);
    assert.equal(world.snapshot().activities.length,1);
    const moved=applyAppointment(world,readAppointment({...envelope,external_message_id:'web_fixture02',text:'改约定 测试事项 到 2026-12-15 19:00'}));
    assert.equal(moved.dueAt,cstMinute('2026-12-15 19:00'));
    assert.equal(applyAppointment(world,readAppointment({...envelope,external_message_id:'web_fixture03',text:'取消约定 测试事项'})).state,'cancelled');
  }finally{world.close();}
});

const at='2026-12-31T16:05:00.000Z'; // 2027-01-01 00:05 in Shanghai
const phrase=(text,seq=1,ts=at)=>readAppointment({...envelope,text,ts,external_message_id:'web_chat_'+seq});
test('native owner can schedule, move and cancel by natural language with deterministic source time and dedup',()=>{
  const world=createLifeEngine(':memory:',{now:()=>Date.parse(at)});
  try{
    const create=phrase('明天下午三点提醒我取快递。');
    assert.equal(create.title,'取快递');
    assert.equal(create.dueAt,cstMinute('2027-01-02 15:00'));
    const first=applyAppointment(world,create);
    assert.deepEqual(applyAppointment(world,phrase('明天下午三点提醒我取快递。')),first);
    const change=phrase('帮我把取快递改到后天上午九点半',2);
    const moved=applyAppointment(world,change);
    assert.equal(moved.dueAt,cstMinute('2027-01-03 09:30'));
    assert.deepEqual(applyAppointment(world,change),moved);
    const end=phrase('帮我取消取快递的提醒',3);
    const cancelled=applyAppointment(world,end);
    assert.equal(cancelled.state,'cancelled');
    assert.deepEqual(applyAppointment(world,end),cancelled);
    const snapshot=world.snapshot();
    assert.equal(snapshot.activities.length,1);
    assert.equal(snapshot.pending,0);
    assert.equal(snapshot.budget.externalCalls,0);
    assert.deepEqual(snapshot.events.map(x=>x.type).sort(),['owner-cancelled','owner-rescheduled','owner-scheduled']);
  }finally{world.close();}
});

test('the owner may explicitly schedule the existing local activity review, not an arbitrary action',()=>{
  const review='自动整理本机活动回顾';
  const certain='请安排明天上午九点'+review;
  const world=createLifeEngine(':memory:',{now:()=>Date.parse(at)});
  try{
    const approved=phrase(certain);
    assert.equal(approved.nextAction,'world-review');
    const saved=applyAppointment(world,approved);
    assert.equal(saved.dueAt,cstMinute('2027-01-02 09:00'));
    assert.equal(world.snapshot().activities.find(row=>row.id===saved.id).nextAction,'world-review');
    for(const text of ['明天上午九点提醒我'+review,'安排明天上午九点提醒我'+review,'设置提醒明天上午九点'+review,
      '请安排明天上午九点整理本机活动回顾','约定 2027-01-02 09:00 '+review,'请安排明天上午九点浇花']){
      const plain=phrase(text,2);
      assert.equal(plain?.action,'schedule',text);
      assert.equal(plain.nextAction,undefined,text);
    }
    assert.equal(phrase('如果可以，'+certain),null);
    assert.equal(readAppointment({...envelope,role:'assistant',text:certain}),null);
    assert.equal(readAppointment({...envelope,channel:'qq',text:certain}),null);
  }finally{world.close();}
});
test('specific day and minute, China time, no clock drift at midnight, leap-year boundary and localized notation',()=>{
  for(const [text,date] of [
    ['今天凌晨一点一刻，记得提醒我出门','2027-01-01 01:15'],
    ['千星，帮我设个提醒，今天上午九点零五分出门','2027-01-01 09:05'],
    ['提醒我明天18:30出门','2027-01-02 18:30'],
    ['后天晚上八点三刻提醒我出门','2027-01-03 20:45'],
    ['下周一中午十二点提醒我出门！','2027-01-04 12:00'],
    ['本周天15:00提醒我出门','2027-01-03 15:00'],
    ['添加约定：2027年1月4日早上八点，出门。','2027-01-04 08:00'],
    ['设置提醒：1月20号下午两点十五分，出门','2027-01-20 14:15'],
    ['请帮我把出门的提醒改到2027-01-31 16:00','2027-01-31 16:00'],
    ['帮我安排明天晚上七点钟出门','2027-01-02 19:00'],
  ]){
    const item=phrase(text);
    assert.equal(item?.dueAt,cstMinute(date),text);
    assert.equal(item.title,'出门');
  }
  const text='后天上午10:15提醒我出门';
  const epoch=Date.parse('2028-02-27T15:59:59Z');
  assert.equal(readAppointment({...envelope,text},epoch).dueAt,cstMinute('2028-02-29 10:15'));
  assert.equal(readAppointment({...envelope,text},'2028-02-28T00:01:00+08:00').dueAt,cstMinute('2028-03-01 10:15'));
  assert.equal(phrase('提醒我明天下午三点取快递',1,'2026-12-31T15:59:59Z').dueAt,cstMinute('2027-01-01 15:00'));
});

test('casual mentions, ambiguous or invalid times, malformed provenance and multi-actions do not mutate',()=>{
  const text='明天下午三点提醒我取快递';
  for(const value of [
    '明天下午三点要取快递','记住明天下午三点喝咖啡只是小说里的台词','他叫我：明天下午三点提醒我取快递','明天三点提醒我出门',
    '如果可以，明天下午三点提醒我取快递','明天下午三点提醒我出门吗','提醒我明天下午三点出门？',
    '提醒我明天13:00到18:00出门','明天24:00提醒我出门','明天上午九点六十分提醒我出门',
    '明天上午九点三十提醒我出门','今天凌晨零点提醒我出门','明天25点提醒我出门',
    '明天上午12:00提醒我出门','明天晚上三点提醒我出门','明天下午五点提醒我出门或者晚上七点看电影',
    '明天下午三点提醒我出门，后天下午三点提醒我回家','明天下午三点提醒我出门\n还要去买花',
    '请帮我取消订单','帮我取消取快递的提醒可以吗','提醒我2027年2月29日15:30取快递',
    '提醒我明天15:30:22取快递','明天纽约时间09:00提醒我取快递','明天12:00提醒我',text+'\u2028多行',
    '请把出门改到明天九点','帮我把出门改到明天上午十点再去唱歌',
  ])assert.equal(phrase(value),null,value);
  for(const bad of [undefined,null,'2027-01-01 09:25','2027-02-29T01:00:00Z',NaN,-1]){
    assert.equal(readAppointment({...envelope,text,ts:bad}),null);
  }
  for(const delta of [{account:'foreign'},{session:''},{session:'qq_group_chat'},{persona_id:'guest'},{context_scope:'task'},
    {origin:{channel:'web',plugin:'third-party',platform:'控制台'}},{external_message_id:'qq_fixture'},{role:'assistant'}])
    assert.equal(readAppointment({...envelope,text,ts:at,...delta}),null);
});

test('same-title ambiguous edit remains a no-op on replay when only one item remains',()=>{
  const world=createLifeEngine(':memory:',{now:()=>Date.parse(at)});
  try{
    const a=applyAppointment(world,phrase('明天下午三点提醒我取快递',4));
    const b=applyAppointment(world,phrase('后天下午四点提醒我取快递',5));
    const cancel=phrase('取消取快递的提醒',6);
    assert.equal(applyAppointment(world,cancel),null);
    assert.equal(world.snapshot().pending,2);
    world.cancel(a.id,a.rev);
    assert.equal(applyAppointment(world,cancel),null);
    assert.equal(world.snapshot().pending,1);
    assert.equal(applyAppointment(world,phrase('取消取快递的提醒',7)).id,b.id);
  }finally{world.close();}
});

test('appointment questions project a bounded China-time schedule; ordinary chat, cancellation and unrelated plans never project',()=>{
  const world=createLifeEngine(':memory:',{now:()=>Date.parse(at)});
  try{
    const a=applyAppointment(world,phrase('明天下午三点提醒我取快递',11));
    applyAppointment(world,phrase('今天下午三点提醒我去书店',12));
    applyAppointment(world,phrase('后天下午五点提醒我去划船',13));
    applyAppointment(world,phrase('后天下午六点提醒我去喝茶',14));
    world.schedule({kind:'plan',source:'local-policy',title:'非主人约定',dueAt:a.dueAt});
    world.schedule({title:'密码: SECRET_NEVER_PROJECT',dueAt:a.dueAt});
    world.schedule({title:'已撤销',dueAt:a.dueAt});
    applyAppointment(world,phrase('取消已撤销的提醒',15));
    const snapshot=world.snapshot();
    const tomorrow=appointmentContext('我明天有什么安排？',snapshot);
    assert.match(tomorrow,/北京时间 UTC\+8/);
    assert.match(tomorrow,/2027-01-02 15:00/);
    assert.match(tomorrow,/取快递/);
    assert.doesNotMatch(tomorrow,/去书店|去划船|非主人约定|已撤销|SECRET_NEVER_PROJECT|web_/);
    assert.match(appointmentContext('今天还有哪些日程？',world.snapshot),/去书店/);
    assert.match(appointmentContext('明天的安排是什么？',world.snapshot),/取快递/);
    assert.match(appointmentContext('帮我看看今天的提醒',world.snapshot),/去书店/);
    assert.match(appointmentContext('我接下来有哪些约定？',snapshot),/去划船/);
    assert.doesNotMatch(appointmentContext('我有哪些待办？',snapshot),/去喝茶/);
    for(const q of ['你好','别查我明天有什么安排','他明天有什么安排','你今天有什么安排？','明天有什么安排？发给我朋友','如果我问“我明天有什么安排？”','今天还有哪些日程？\n改约定']){
      assert.equal(appointmentContext(q,()=>{throw Error('unnecessary access');}),null,q);
    }
    applyAppointment(world,phrase('取消取快递的提醒',16));
    assert.equal(appointmentContext('明天我有什么安排？',world.snapshot()),null);
    assert.equal(world.snapshot().budget.externalCalls,0);
  }finally{world.close();}
});

test('explicit missed and unfinished questions prioritize overdue owner items over a full future agenda',()=>{
  const now=Date.parse('2027-01-02T15:00:00+08:00');
  const row=(title,state,dueAt,props={})=>({kind:'appointment',source:'owner',title,state,dueAt,...props});
  const snapshot={now,activities:[
    row('错过的浇花','missed',now-100000),row('到点的取件','due',now-2000),
    row('明天的前三件甲','scheduled',now+1000),row('明天的前三件乙','scheduled',now+2000),row('明天的前三件丙','scheduled',now+3000),
    row('取消的散步','cancelled',now-10000),row('已完成的吃饭','completed',now-3000),
    row('错过的自动回顾','missed',now-1000,{nextAction:'world-review'}),row('旁支计划','missed',now-1000,{source:'local-policy'}),
  ]};
  assert.match(appointmentContext('我错过了什么？',snapshot),/错过的浇花/);
  assert.doesNotMatch(appointmentContext('我错过了哪些待办？',snapshot),/到点的取件|明天的前三件|取消的散步|已完成的吃饭|错过的自动回顾|旁支计划/);
  for(const question of ['我还没做完什么？','我没做完什么？','还有哪些未完成的待办？']){
    assert.match(appointmentContext(question,snapshot),/错过的浇花/);
    assert.match(appointmentContext(question,snapshot),/到点的取件/);
  }
  assert.doesNotMatch(appointmentContext('我接下来有哪些待办？',snapshot),/错过的浇花|到点的取件/);
  const nextDay={now:now+86_400_000,activities:[...snapshot.activities,row('今天的归还','due',now+86_399_000)]};
  for(const question of ['昨天我错过了什么？','我昨天还没做完什么？','千星，请帮我看看昨天错过了哪些待办？']){
    const text=appointmentContext(question,nextDay);
    assert.match(text,/错过的浇花/,question);
    assert.doesNotMatch(text,/今天的归还|错过的自动回顾|旁支计划/);
  }
  const today=appointmentContext('今天我还有什么事没做完？',nextDay);
  assert.match(today,/今天的归还/);
  assert.doesNotMatch(today,/错过的浇花/);
  assert.equal(appointmentContext('我今天错过了什么？',nextDay),null);
  for(const question of ['他错过了什么？','昨天他错过了什么？','别查我昨天错过了什么','如果我问错过了什么？','错过了什么，发给别人']){
    assert.equal(appointmentContext(question,()=>{throw Error('unnecessary access');}),null);
  }
});
