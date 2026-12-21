import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeGrades,revealGrades,summarizeGrades,mirrorItems} from './blind-core.mjs';

const key={version:2,phase:'desktop-main',items:[
  {id:'o1',turn:30,candidate:'B',phase:'desktop-main',left:'A',right:'B'},
  {id:'o1m',mirrorOf:'o1',turn:30,candidate:'B',phase:'desktop-main',left:'B',right:'A'},
  {id:'o2',turn:35,candidate:'C',phase:'desktop-main',left:'C',right:'A'},
  {id:'o2m',mirrorOf:'o2',turn:35,candidate:'C',phase:'desktop-main',left:'A',right:'C'},
  {id:'o3',turn:48,candidate:'D',phase:'desktop-main',left:'A',right:'D'},
  {id:'o4',turn:2,candidate:'C',phase:'desktop-main',left:'A',right:'C'},
]};
const side=(interference='unknown')=>({interference,reasons:[],quote:'',note:'',facts:[]});
test('preference export reveals identity, optional rubric follows answer across left-right flip, and duplicates are not new samples',()=>{
  const main={version:2,choices:{o1:'right',o2:'tie'},reviews:{o1:{sides:{left:side('0'),right:{...side('2'),reasons:['return'],quote:'又提拼图',facts:['lost_negation']}}},o2:{sides:{left:side(),right:side('unknown')}},o3:{skipped:true,sides:{left:side('3'),right:side()}}}};
  const flip={version:2,choices:{o1m:'left'},reviews:{o1m:{sides:{left:{...side('2'),reasons:['return']},right:side('0')}}}};
  const merged={version:2,choices:{...main.choices,...flip.choices},reviews:{...main.reviews,...flip.reviews}};
  const shown=revealGrades(main,key);assert.equal(shown.graded,2);assert.equal(shown.skipped,1);assert.equal(shown.unrated,3);
  assert.equal(shown.items.find(x=>x.id==='o1').answer,'B');assert.equal(shown.items.find(x=>x.id==='o1').annotations.right.answer,'B');assert.deepEqual(shown.items.find(x=>x.id==='o1').annotations.right.facts,['lost_negation']);
  const summary=summarizeGrades(merged,key),g=summary.groups['desktop-main:B'];assert.equal(g.valid,1);assert.equal(g.candidateWins,1);assert.equal(g.baselineWins,0);assert.equal(g.sides.B.judged,1);assert.equal(g.sides.B.obvious,1);assert.equal(g.sides.B.severe,0);assert.equal(g.sides.B.factOrTool,1);assert.equal(g.sides.A.judged,1);assert.equal(g.sides.A.obvious,0);
  assert.equal(g.paired.bothKnown,1);assert.equal(g.paired.candidateObvious,1);assert.equal(g.paired.differenceCandidateMinusBaselinePp,100);
  const c=summary.groups['desktop-main:C'];assert.equal(c.valid,1);assert.equal(c.tie,1);assert.equal(c.skipped,0);assert.equal(c.ungraded,1);assert.equal(c.sides.A.judged,0,'unknown is excluded, not treated as zero');assert.equal(c.sides.A.obviousRate,null);
  assert.equal(c.paired.bothKnown,0);assert.equal(c.paired.differenceCandidateMinusBaselinePp,null);assert.equal(c.paired.excludedBaselineUnknown,1);
  const d=summary.groups['desktop-main:D'];assert.equal(d.valid,0);assert.equal(d.skipped,1);assert.equal(d.sides.A.factOrTool,0,'skipped cards do not enter valid reliability denominators');
  assert.equal(summary.flipReliability.pairs,1);assert.equal(summary.flipReliability.choiceFlipped,1);assert.equal(summary.flipReliability.answerConsistent,1);assert.equal(summary.flipReliability.levelJudged,1);assert.equal(summary.flipReliability.levelConsistent,1);
});
test('legacy v1 four-choice export remains readable and invalid labels fail',()=>{
  const shown=revealGrades({version:1,choices:{o1:'left',o2:'bad'}},key);assert.equal(shown.graded,2);assert.equal(shown.items.find(x=>x.id==='o1').answer,'A');assert.equal(shown.items.find(x=>x.id==='o2').answer,'bad');
  assert.throws(()=>normalizeGrades({version:2,choices:{o1:'skip'},reviews:{}},key),/skipped review/);
  assert.throws(()=>normalizeGrades({version:2,choices:{nope:'left'},reviews:{}},key),/unknown blind id/);
});
test('mirror helper swaps both visible answers without touching context or id',()=>{
  const cards=[{id:'x',context:[{role:'千夏',text:'原话'}],left:'甲',right:'乙'}],m=mirrorItems(cards)[0];assert.equal(m.left,'乙');assert.equal(m.right,'甲');assert.deepEqual(m.context,cards[0].context);assert.equal(m.mirrorOf,'x');
});
