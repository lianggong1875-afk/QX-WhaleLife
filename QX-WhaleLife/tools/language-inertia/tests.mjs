// Offline contract checks only. These never contact a model or QQ.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const stimulus=JSON.parse(await readFile(new URL('./stimulus.json',import.meta.url),'utf8'));
assert.equal(stimulus.syntheticOnly,true);assert.equal(stimulus.turns.length,48);
assert.deepEqual(stimulus.turns.map(x=>x.id),Array.from({length:48},(_,i)=>i+1));
const scenes=new Set(['chat','short','joke','tired','memory','tool','work','engineering','return','correction','switch','agreement','user_returns','long_answer','close']);
assert.ok(stimulus.turns.every(x=>scenes.has(x.scene)&&x.text.trim()));
assert.equal(stimulus.examples.length,3);assert.ok(stimulus.dObservation.includes('不是事实或记忆'));
for(const name of ['metrics.mjs','analyze.mjs','compare.mjs','blind.mjs','runner.mjs'])execFileSync(process.execPath,['--check',fileURLToPath(new URL(name,import.meta.url))],{stdio:'inherit'});
console.log('language-inertia offline contract: 48 frozen turns, syntax valid, no network calls');
