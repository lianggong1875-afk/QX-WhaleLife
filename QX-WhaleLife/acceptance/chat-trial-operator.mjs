// Windows quick sample for the existing browser fixture. No paid transport is loaded.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {isAbsolute, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {casesPin, firstChatTurns, perArm} from './chat-trial-budget.mjs';

const [mode = '--plan', ...args] = process.argv.slice(2);
const packaged = fileURLToPath(new URL('../CHAT-CASES.json', import.meta.url));
if (mode === '--plan') {
 assert(args.length <= 1, '--plan [absolute CHAT-CASES.json]');
 console.log(JSON.stringify({ok: true, mode: 'plan', network: 'none', attempts: 0, syntheticCases: casesPin,
  turns: firstChatTurns(args[0] ?? packaged), arms: ['A', 'B'], maxUpstreamAttempts: perArm*2, perArm,
  liveReady: false, why: 'the active WB route must first have a verified upstream dispatch guard and no automatic retries'}, null, 2));
} else if (mode === '--dry') {
 const [upstream, edge, proof, file = packaged, ...extra] = args;
 assert(!extra.length && [upstream, edge, proof, file].every(x => isAbsolute(x ?? '')),
  '--dry <absolute pinned WL> <absolute Edge> <new absolute proof folder> [absolute CHAT-CASES.json]');
 firstChatTurns(file);
 const runner = fileURLToPath(new URL('./chat-trial-edge.mjs', import.meta.url));
 const env = {...process.env};
 delete env.QX_CHAT_TRIAL_CASES;
 if (resolve(file) !== resolve(packaged))env.QX_CHAT_TRIAL_CASES = file;
 const child = spawn(process.execPath, [runner, upstream, edge, 'pair', proof], {stdio: 'inherit', env, windowsHide: true});
 const [code] = await once(child, 'close');
 process.exitCode = code ?? 1;
} else if (mode === '--live') {
 // An address, an operator acknowledgement or a proxy log after the fact
 // is not evidence that every upstream generation/retry has been bounded.
 console.log(JSON.stringify({ok: false, mode: 'live', state: 'not-armed', attempts: 0,
   blocker: 'existing-wb-egress-not-verified', fallback: 'none', next: 'run the Windows dry pair; do not substitute a direct provider'}));
 process.exitCode = 2;
} else {
 throw Error('use --plan, --dry or --live');
}
