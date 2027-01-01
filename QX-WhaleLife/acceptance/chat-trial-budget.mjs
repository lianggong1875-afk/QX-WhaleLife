// Six slots for the first chat pair: two supplied turns and at most one continuation per arm.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {closeSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';

export const perArm = 3;
const arms = ['A', 'B'];
export const casesPin = '2735aaceb4df76e6371e51c7cf7c4602391d1035997e46c548a9989fb6203e5b';
const sha = s => createHash('sha256').update(s).digest('hex');

export function firstChatTurns(file) {
 assert(isAbsolute(file ?? ''), 'pass the absolute path of the fixed synthetic CHAT-CASES.json');
 const data = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''));
 assert.equal(sha(JSON.stringify(data)), casesPin, 'wrong case fixture; no send is allowed');
 const chat = data.cases.find(c => c.id === 'chat');
 return chat.turns.slice(0, 2).map(({turn, text}) => ({turn, text}));
}

/** Use only in the process owning the last, non-retrying generation dispatch.
 * A proxy's frontend POST count cannot prove its upstream limit.
 * A slot is spent before sending; timeout, disconnect, crash or invalid SSE never refund it.
 */
export function openChatAttemptLedger(root) {
 assert(isAbsolute(root ?? '') && realpathSync(root) === root && lstatSync(root).isDirectory(), 'need a fixed isolated receipt folder');
 function unused(name, content) {
  let fd;
  try {fd = openSync(join(root, name), 'wx', 0o600);}
  catch (e) {if (e.code === 'EEXIST')return false; throw e;}
  try {writeFileSync(fd, JSON.stringify(content)+'\n'); fsyncSync(fd);}
  finally {closeSync(fd);}
  return true;
 }
 function reserve({arm, turn, requestId, continuation = false}) {
  assert(arms.includes(arm) && [1, 2].includes(turn) && typeof continuation === 'boolean' && typeof requestId === 'string' &&
   /^[a-z0-9_-]{1,96}$/iu.test(requestId), 'unknown arm, turn or native attempt id');
  const id = sha(arm+'\0'+requestId);
  if (!unused('request-'+id, {arm, turn}))throw Error('native-attempt-already-reserved');
  const n = continuation ? perArm : turn;
  const receipt = {arm, turn, n, continuation, id: id.slice(0, 16)};
  if (!unused(arm+'-'+n, receipt))throw Error('arm-generation-slot-already-spent');
  return receipt;
 }
 function status() {
  const names = new Set(readdirSync(root));
  const counts = Object.fromEntries(arms.map(a => [a, [1, 2, 3].filter(n => names.has(a+'-'+n)).length]));
  return {reserved: counts, total: counts.A+counts.B, max: perArm*arms.length};
 }
 return {reserve, status};
}
