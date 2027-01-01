import {createHash, randomBytes, randomInt} from 'node:crypto';
import {lstatSync, readFileSync} from 'node:fs';
import {isAbsolute} from 'node:path';

const fields = ['natural', 'continuity', 'grounding', 'intrusion'];
const randomId = () => randomBytes(12).toString('hex');
const digest = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const validId = v => typeof v === 'string' && /^[a-f0-9]{24}$/u.test(v);
const validArm = arm => /^(?:A[0-5]|B[1-5]|D[1-6])$/u.test(arm);

// Finite rubric, no arbitrary HTML/JS, inline data escaped even inside a
// script element. The mapping never appears in the exported ballot.
export function makeBlind(entries) {
  if (!entries.length || entries.length>17)throw Error('invalid-batch');
  const batch = randomId();
  const rows = entries.map(({arm, question, answer}) => {
    if (!validArm(arm) || typeof question !== 'string' || typeof answer !== 'string' ||
      !answer.trim() || answer.length>8192)throw Error('invalid-blind-entry');
    return {arm, card: {id: randomId(), question, answer}};
  });
  if (new Set(rows.map(x => x.arm)).size !== rows.length)throw Error('duplicate-arm');
  for (let i = rows.length-1; i>0; i--) {
    const j = randomInt(i+1); [rows[i], rows[j]] = [rows[j], rows[i]];
  }
  const ballot = {batch, cards: rows.map(r => r.card)};
  const key = {batch, commitment: digest(ballot), ids: rows.map(r => ({arm: r.arm, id: r.card.id}))};
  const data = JSON.stringify({...ballot, commitment: key.commitment})
    .replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
  return {key, html: page.replace('/*BALLOT*/', () => data)};
}

function readJSON(file) {
  if (!isAbsolute(file))throw Error('absolute-path-required');
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size>65536)throw Error('invalid-score-file');
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''));
}
export function reveal(key, grades) {
  if (!validId(key?.batch) || key.batch !== grades?.batch || !/^[a-f0-9]{64}$/u.test(key.commitment) ||
     key.commitment !== grades.commitment || !Array.isArray(grades.rows) || !Array.isArray(key.ids) ||
     key.ids.length<1 || key.ids.length>17 || grades.rows.length !== key.ids.length ||
     !key.ids.every(x => validArm(x?.arm) && validId(x.id)) ||
     new Set(key.ids.map(x => x.arm)).size !== key.ids.length || new Set(key.ids.map(x => x.id)).size !== key.ids.length)
    throw Error('incomplete-or-mismatched-batch');
  const scores = new Map();
  for (const row of grades.rows) {
    if (!validId(row?.id) || scores.has(row.id) || !fields.every(f => Number.isInteger(row[f]) && row[f] >= 1 && row[f] <= 5))
      throw Error('invalid-or-repeated-rating');
    scores.set(row.id, Object.fromEntries(fields.map(f => [f, row[f]])));
  }
  const rows = key.ids.map(({id, arm}) => {
    if (!scores.has(id))throw Error('missing-rating');
    return {arm, ...scores.get(id)};
  }).sort((a, b) => a.arm.localeCompare(b.arm));
  return {schema: 'qx.blind.v1', basis: 'human-entered-not-authenticated', rows,
    note: '1–5；自然、衔接、依据越高越好，工程腔干扰越低越好。未做加权总分。'};
}
export const revealFiles = (key, grades) => reveal(readJSON(key), readJSON(grades));

const page = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>千星 · 匿名试听</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f7f6f2;color:#24312c;font:16px/1.65 system-ui,"Microsoft YaHei",sans-serif}main{width:min(700px,100%);margin:3.5vh auto;padding:18px}h1{font:700 27px/1.3 serif;margin:0 0 8px}small{color:#48645a}#progress{float:right;font-variant-numeric:tabular-nums}
article{border-radius:20px;background:#fff;padding:20px;margin:22px 0;box-shadow:0 9px 35px #3c46330d}p{margin:0 0 12px}#reply,#question{white-space:pre-wrap;overflow-wrap:anywhere}#question{font-weight:600}#reply{border-left:3px solid #d0ad7d;padding-left:15px}
fieldset{border:0;border-top:1px solid #deded5;margin:0;padding:5px 0 13px;display:flex;justify-content:space-between}legend{padding:2px 9px 2px 0;font-size:14px}input{position:absolute;opacity:0}label{width:18%;cursor:pointer}label span,button{display:block;border-radius:11px;background:#e4ebe3;color:#1a4635;text-align:center;padding:8px 10px}input:focus-visible+span{outline:3px solid #bd8c51}input:checked+span,button#save{background:#194f3c;color:#fff}
nav{display:flex;gap:10px;margin-top:10px}button{font:inherit;border:0;cursor:pointer;flex-grow:1}button:disabled{opacity:.4;cursor:default}#status{display:block;margin-top:12px}
</style></head><body><main>
<small id="progress"></small><h1>匿名试听</h1>
<small>仅含虚构情境。逐条独立判断，可以同分。请先完成评分再查看分组。不会联网，关闭前请导出。</small>
<article><p id="question"></p><p id="reply"></p></article>
<section id="ratings"></section><nav><button id="prev">上一条</button><button id="next">下一条</button><button id="save">导出评分</button></nav>
<small id="status" aria-live="polite"></small></main>
<script>
'use strict';
const ballot=/*BALLOT*/;
const $=id=>document.getElementById(id);
const fields={natural:'说话自然吗？ 1 生硬 / 5 自然',continuity:'接得住上文吗？ 1 割裂 / 5 连贯',
  grounding:'和情境相符吗？ 1 编造 / 5 有依据',intrusion:'工程腔是否干扰？ 1 无 / 5 明显'};
const scores=ballot.cards.map(({id})=>({id}));
let pos=0;
function update(){
  const complete=scores.filter(row=>Object.keys(fields).every(name=>row[name])).length;
  $('status').textContent='已评 '+complete+' / '+scores.length;
  $('save').disabled=complete!==scores.length;
}
function draw(){
  $('progress').textContent=(pos+1)+' / '+scores.length;
  $('question').textContent=ballot.cards[pos].question;
  $('reply').textContent=ballot.cards[pos].answer;
  $('prev').disabled=pos===0;$('next').disabled=pos===scores.length-1;
  $('ratings').replaceChildren();
  for(const [name,title] of Object.entries(fields)){
    const fs=document.createElement('fieldset'),lg=document.createElement('legend');
    lg.textContent=title;fs.append(lg);
    for(let n=1;n<=5;n++){
      const label=document.createElement('label'),input=document.createElement('input'),span=document.createElement('span');
      input.type='radio';input.name=name;input.value=String(n);input.checked=scores[pos][name]===n;
      input.onchange=()=>{scores[pos][name]=n;update()};span.textContent=String(n);
      label.append(input,span);fs.append(label);
    }
    $('ratings').append(fs);
  }
  update();
}
$('prev').onclick=()=>{if(pos>0){pos--;draw()}};
$('next').onclick=()=>{if(pos<scores.length-1){pos++;draw()}};
$('save').onclick=()=>{
  if($('save').disabled)return;
  const obj={batch:ballot.batch,commitment:ballot.commitment,rows:scores};
  const a=document.createElement('a'),url=URL.createObjectURL(new Blob([JSON.stringify(obj)],{type:'application/json'}));
  a.href=url;a.download='qx-grades-'+ballot.batch+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);
};
draw();
</script></body></html>`;
