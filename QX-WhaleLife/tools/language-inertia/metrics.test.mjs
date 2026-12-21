import test from 'node:test';
import assert from 'node:assert/strict';
import {analyze,contrastPhrases,layoutCounts,reportLike,rhetoricalQuestion,structure} from './metrics.mjs';

test('detectors expose clues and preserve counterexamples for review',()=>{
  assert.equal(contrastPhrases('这不是懒，而是一种休息。').length,1);
  assert.equal(contrastPhrases('这不是你的错。').length,0);
  assert.equal(rhetoricalQuestion('你觉得呢？'),true);assert.equal(rhetoricalQuestion('好吧。'),false);
  const long='窗边的小东西看着不起眼，可它记得那天谁在场。\n\n第一，它让时间有地方落脚：你摸到掉漆，就知道自己用过。\n第二，它不要求有什么用：留着本身就是在说，这段日子我舍不得。\n第三，它比照片慢：照片一下子把人拉回去，旧东西得摸两下才醒。\n\n所以呀，留着不是糊涂，是给以后留个门把手。';
  assert.equal(reportLike(long,'long_answer'),false,'requested long answer is not report-like');
  assert.equal(reportLike('今天有三件事：\n1. 吃了面\n2. 喝了水','chat'),true);
  assert.equal(layoutCounts('一：甲——乙').colons,1);assert.equal(layoutCounts('一：甲——乙').dashes,1);
  assert.equal(structure('你吃了吗？'),'b?');
});
test('aggregate keeps raw counts, rates, repeated candidates and passive returns separate',()=>{
  const rows=[{turn:1,scene:'chat',text:'纸月亮那块木牌还在。',user:'纸月亮门口呢？'},{turn:2,scene:'short',text:'嗯。',user:'嗯。'},{turn:3,scene:'chat',text:'窗边那盏灯有点歪。',user:'灯呢？'},{turn:4,scene:'joke',text:'纸月亮门口那块木牌还在吗？',user:'今天天气好。'}];
  const result=analyze(rows);assert.equal(result.counts.assistantTurns,4);assert.equal(result.counts.contrastHits,0);assert.ok(result.rates.colonHits.perTurn===0);
  assert.ok(result.repeatedPhrases.some(x=>x.turns.includes(1)&&x.turns.includes(4)));
  assert.ok(result.passiveReturnCandidates.some(x=>x.turn===4&&x.topic==='纸月亮'&&x.lastSeen<=1));
  assert.equal(result.rows[3].rhetoricalQuestion,true);
});
