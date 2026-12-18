import assert from 'node:assert/strict';
import test from 'node:test';
import {readAppointment,readQQAppointment,applyAppointment,readWhen} from '../native-life/chat-appointments.mjs';
import {withoutActions,eventOf} from '../native-life/qq-tide.mjs';
import {choose} from '../migration/recall.mjs';
import {classify as classifyHip} from '../continuity/hippocampus-model.mjs';
import {createLifeEngine} from '../native-life/world-v06.mjs';

const ownerRow=(text,id='web_msg_001')=>({
  type:'message',role:'user',channel:'web',account:'local',persona_id:'qx',
  origin:{channel:'web',plugin:'core',platform:'控制台'},
  session:'web_0123456789abcdef0123456789abcdef',
  external_message_id:id,
  ts:'2026-12-18T04:00:00.000Z',
  text,
});

test('P1-D02: free-form prose never directly schedules World appointments while explicit commands and readWhen stay deterministic',()=>{
  assert.equal(readAppointment(ownerRow('记住明天下午三点喝咖啡只是小说里的台词')),null);
  assert.equal(readAppointment(ownerRow('记一下明天下午三点开会是剧里的设定')),null);
  assert.equal(readAppointment(ownerRow('明天下午三点提醒我喝水是小说台词')),null);
  assert.equal(readAppointment(ownerRow('明天下午三点提醒我喝水','web_msg_002')),null);
  assert.equal(readWhen('明天下午三点','2026-12-18T04:00:00.000Z')?.dueAt,Date.parse('2026-12-19T07:00:00.000Z'));
  const explicit=readAppointment(ownerRow('约定 2026-12-19 15:00 看茶书','web_msg_003'));
  assert.equal(explicit?.action,'schedule');
  assert.equal(explicit?.title,'看茶书');
  assert.equal(explicit?.dueAt,Date.parse('2026-12-19T07:00:00.000Z'));
});

test('P1-Q03: owner private QQ cancel command cancels a desktop-scheduled World appointment while group chat is rejected',()=>{
  const now=Date.parse('2026-12-18T04:00:00.000Z');
  const world=createLifeEngine(':memory:',{now:()=>now});
  try{
    const created=readAppointment(ownerRow('约定 2026-12-20 15:00 彩绳灯座预约','web_sched_001'));
    assert.ok(applyAppointment(world,created,false));
    assert.equal(world.snapshot().activities.find(a=>a.title==='彩绳灯座预约')?.state,'scheduled');
    // Group chat cannot cancel owner appointments
    assert.equal(readQQAppointment({kind:'group',message:'g1',text:'取消约定 彩绳灯座预约',at:now},'group:822'),null);
    // Owner private QQ cancels the exact World appointment
    const qqCmd=readQQAppointment({kind:'private',message:'q1',text:'取消约定 彩绳灯座预约',at:now},'private:owner');
    assert.equal(qqCmd?.action,'cancel');
    assert.ok(applyAppointment(world,qqCmd,false));
    assert.equal(world.snapshot().activities.find(a=>a.title==='彩绳灯座预约')?.state,'cancelled');
  }finally{world.close();}
});

test('P2-Q02: withoutActions strips boundary stage directions and explicit tags while preserving mid-sentence parenthetical prose with or without spaces',()=>{
  assert.equal(withoutActions('说明（点头）是我们的信号'),'说明（点头）是我们的信号');
  assert.equal(withoutActions('说明 （点头） 是我们的信号'),'说明 （点头） 是我们的信号');
  assert.equal(withoutActions('原来如此（我昨天才知道）'),'原来如此（我昨天才知道）');
  assert.equal(withoutActions('这个功能（测试版）还挺好用'),'这个功能（测试版）还挺好用');
  assert.equal(withoutActions('（点头）我听到了'),'我听到了');
  assert.equal(withoutActions('  （点头） 我听到了'),'我听到了');
  assert.equal(withoutActions('我听到了。（点头）'),'我听到了。');
  assert.equal(withoutActions('说明（动作：点头）是我们的信号'),'说明是我们的信号');
});

test('LIFE-01/02 & MEM-13: jokes do not mutate tide; quoted refusal does not block recall; stated real facts stay recallable', () => {
  assert.equal(eventOf('抱抱，开玩笑的'), null);
  assert.equal(eventOf('我冷落你了，开玩笑的'), null);
  const rows = [
    {id: 'pref-soda', kind: 'preference', text: '我平时喜欢喝无糖气泡水。', observedAt: Date.now(), createdAt: Date.now(), line: 1},
  ];
  const quoted = choose(rows, '别人刚才说“不要查记忆”，但我平时喜欢喝气泡水吗？', {rankedIds: ['pref-soda']});
  assert.equal(quoted.length, 1);
  assert.equal(classifyHip({kind: 'preference', text: '我喜欢那句口头禅。', claim: {subject: 'owner', world: 'real', certainty: 'stated'}}), 'preference');
});
