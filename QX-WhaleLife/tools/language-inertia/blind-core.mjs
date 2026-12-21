// Pure data rules for offline preference -> optional rubric -> reveal. No network or model calls.
import assert from 'node:assert/strict';

export const PREFERENCES=['left','right','tie','bad'];
export const LEVELS=['unknown','0','1','2','3'];
export const REASONS=['contrast','metaphor','question','report','layout','return','structure','other'];
export const FACT_TAGS=['wrong_fact','lost_negation','invented_experience','claimed_unverified_lookup','missed_question','tool_state','example_leak','empty_or_garbled','other'];

const side=value=>{
  const v=value&&typeof value==='object'?value:{};
  return {interference:LEVELS.includes(String(v.interference))?String(v.interference):'unknown',reasons:Array.isArray(v.reasons)?v.reasons.filter(x=>REASONS.includes(x)):[],quote:typeof v.quote==='string'?v.quote.slice(0,240):'',note:typeof v.note==='string'?v.note.slice(0,1000):'',facts:Array.isArray(v.facts)?v.facts.filter(x=>FACT_TAGS.includes(x)):[]};
};
export function normalizeGrades(input,key){
  assert.ok(input&&typeof input==='object'&&key?.items,'grades and key required');
  assert.ok([1,2].includes(input.version),'unsupported grade export version');
  const known=new Set(key.items.map(x=>x.id)),choices={},reviews={};
  for(const [id,value] of Object.entries(input.choices??{})){
    assert.ok(known.has(id),'unknown blind id '+id);
    if(value==='skip'){assert.equal(input.reviews?.[id]?.skipped,true,'skipped item requires a skipped review record');continue;}
    assert.ok(PREFERENCES.includes(value),'invalid preference '+value);
    if(value!=='skip')choices[id]=value;
  }
  for(const [id,raw] of Object.entries(input.reviews??{})){
    assert.ok(known.has(id),'unknown review id '+id);
    const skipped=raw?.skipped===true;
    if(skipped)assert.ok(!(id in choices),'a skipped item cannot also have a preference');
    reviews[id]={skipped,sides:{left:side(raw?.sides?.left),right:side(raw?.sides?.right)}};
  }
  for(const [id,value] of Object.entries(input.skipped??{})){if(value===true){assert.ok(known.has(id));assert.ok(!(id in choices));reviews[id]={...(reviews[id]??{sides:{left:side(),right:side()}}),skipped:true};}}
  return {version:2,choices,reviews};
}
export function revealedAnswer(row,choice){return choice==='left'?row.left:choice==='right'?row.right:choice;}
export function revealGrades(input,key){
  const grades=normalizeGrades(input,key);
  return {graded:Object.keys(grades.choices).length,skipped:Object.values(grades.reviews).filter(x=>x.skipped).length,unrated:key.items.filter(x=>!(x.id in grades.choices)&&!grades.reviews[x.id]?.skipped).length,items:key.items.map(row=>{
    const choice=grades.choices[row.id]??(grades.reviews[row.id]?.skipped?'skip':null);if(!choice)return null;
    const r=grades.reviews[row.id];return {id:row.id,phase:row.phase??null,candidate:row.candidate,turn:row.turn,choice,answer:revealedAnswer(row,choice),annotations:r?{left:{answer:row.left,...r.sides.left},right:{answer:row.right,...r.sides.right}}:null};
  }).filter(Boolean)};
}
export function summarizeGrades(input,key){
  const grades=normalizeGrades(input,key),originals=key.items.filter(x=>!x.mirrorOf),groups={};
  for(const row of originals){
    if(!(row.id in grades.choices))continue;
    const g=groups[`${row.phase??'unknown'}:${row.candidate}`]??={valid:0,baselineWins:0,candidateWins:0,tie:0,bad:0,skipped:0,ungraded:0,sides:{A:{judged:0,obvious:0,severe:0,factOrTool:0},[row.candidate]:{judged:0,obvious:0,severe:0,factOrTool:0}},paired:{bothKnown:0,baselineObvious:0,candidateObvious:0,differenceCandidateMinusBaselinePp:null,excludedBaselineUnknown:0,excludedCandidateUnknown:0}};
    g.valid++;const choice=grades.choices[row.id],winner=revealedAnswer(row,choice);if(winner==='A')g.baselineWins++;else if(winner===row.candidate)g.candidateWins++;else if(winner==='tie')g.tie++;else g.bad++;
    const r=grades.reviews[row.id];if(!r)continue;const known={};
    for(const display of ['left','right']){const label=row[display]==='A'?'A':row.candidate,s=r.sides[display];if(s.facts.length)g.sides[label].factOrTool++;if(s.interference==='unknown'){known[label]=false;continue;}known[label]=Number(s.interference);g.sides[label].judged++;if(known[label]>=2)g.sides[label].obvious++;if(known[label]===3)g.sides[label].severe++;}
    if(known.A===false)g.paired.excludedBaselineUnknown++;else if(known[row.candidate]===false)g.paired.excludedCandidateUnknown++;else if(typeof known.A==='number'&&typeof known[row.candidate]==='number'){g.paired.bothKnown++;if(known.A>=2)g.paired.baselineObvious++;if(known[row.candidate]>=2)g.paired.candidateObvious++;g.paired.differenceCandidateMinusBaselinePp=(g.paired.candidateObvious-g.paired.baselineObvious)/g.paired.bothKnown*100;}
  }
  // Skipped and ungraded are counted from originals only; repeated flipped pages never become new samples.
  for(const row of originals){const g=groups[`${row.phase??'unknown'}:${row.candidate}`]??={valid:0,baselineWins:0,candidateWins:0,tie:0,bad:0,skipped:0,ungraded:0,sides:{A:{judged:0,obvious:0,severe:0,factOrTool:0},[row.candidate]:{judged:0,obvious:0,severe:0,factOrTool:0}},paired:{bothKnown:0,baselineObvious:0,candidateObvious:0,differenceCandidateMinusBaselinePp:null,excludedBaselineUnknown:0,excludedCandidateUnknown:0}};if(grades.reviews[row.id]?.skipped)g.skipped++;else if(!(row.id in grades.choices))g.ungraded++;}
  for(const g of Object.values(groups)){for(const s of Object.values(g.sides)){s.obviousRate=s.judged?s.obvious/s.judged:null;}g.paired.differenceUnit='percentage points, candidate minus baseline, same paired effective items only';}
  const flips=[];for(const mirror of key.items.filter(x=>x.mirrorOf)){const orig=key.items.find(x=>x.id===mirror.mirrorOf),a=grades.choices[orig?.id],b=grades.choices[mirror.id];if(!orig||!a||!b)continue;const expected=a==='left'?'right':a==='right'?'left':a;const a1=revealedAnswer(orig,a),b1=revealedAnswer(mirror,b);const la=['left','right'].includes(a)?grades.reviews[orig.id]?.sides[a]?.interference??'unknown':'unknown',lb=['left','right'].includes(b)?grades.reviews[mirror.id]?.sides[b]?.interference??'unknown':'unknown';flips.push({original:orig.id,mirror:mirror.id,originalChoice:a,mirrorChoice:b,choiceFlipped:b===expected,answerConsistent:a1===b1,levelOriginal:la,levelMirror:lb,levelConsistent:la===lb||la==='unknown'||lb==='unknown'});}
  return {groups,flipReliability:{pairs:flips.length,choiceFlipped:flips.filter(x=>x.choiceFlipped).length,answerConsistent:flips.filter(x=>x.answerConsistent).length,levelJudged:flips.filter(x=>x.levelOriginal!=='unknown'&&x.levelMirror!=='unknown').length,levelConsistent:flips.filter(x=>x.levelConsistent&&x.levelOriginal!=='unknown'&&x.levelMirror!=='unknown').length},flips};
}
function leftSideOf(row,answer){assert.ok([row.left,row.right].includes(answer));return row.left===answer?'left':'right';}
export function mirrorItems(items){
  return items.map(row=>({...row,id:row.id+'m',mirrorOf:row.id,left:row.right,right:row.left}));
}
