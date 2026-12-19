#!/usr/bin/env node
// Post-refactor inventory: the owned host carries the migrated features in its
// own sources. There is no source overlay; this tool only proves that the
// retired overlay modules and startup rewrite hooks are gone.
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const selectedHost = args.includes('--host') ? option('--host') || '<missing>' : process.env.WHALELIFE_ROOT;
const hostCandidates = [resolve(root, '..', 'whalelife-owned'), resolve(root, '..', '..', 'whalelife-owned')];
const hostRoot = selectedHost ? resolve(selectedHost)
  : hostCandidates.find(candidate => existsSync(join(candidate, '.git'))) ?? hostCandidates[0];
let pin = null;
let pinError = null;
try {
  pin = JSON.parse(readFileSync(join(root, 'desktop-release.json'), 'utf8')).whaleLifeCommit ?? null;
} catch (error) {
  pinError = error.message;
}
let hostHead = null;
let hostHeadError = null;
try {
  hostHead = execFileSync('git', ['-C', hostRoot, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
} catch (error) {
  hostHeadError = error.message;
}

const retiredModules = ['memory-authority','tool-activity','shell-console','prompt-console',
  'archive-console','chat-rewind','model-host','prompt-host'].map(name=>'qx-'+name+'.mjs');
const runtime = join(root,'native-runtime');
const legacyOverlayModules = retiredModules.filter(name => existsSync(join(runtime,name)));
const tokens = ['registerHooks','prepareMemoryAuthority','hostEditGroups','qxMemoryConsoleScript','qxMemoryContextScript'];
const startupRewriteTokens = [];
const missing = [];
function inspect(folder, file) {
  const path = join(folder,file);
  if (!existsSync(path)) { missing.push(file); return; }
  const source = readFileSync(path,'utf8');
  for (const token of tokens) if (source.includes(token)) startupRewriteTokens.push(file+' / '+token);
}
inspect(runtime,'start.mjs');
if (existsSync(runtime)) {
  for (const file of readdirSync(runtime)) {
    if (file !== 'start.mjs' && /\.[cm]?[jt]s$/.test(file)) inspect(runtime,file);
  }
}
for (const file of ['core/index.ts','core/qx-bridge.ts','core/session.ts','core/web.ts']) inspect(hostRoot,file);
const pinMatchesHost = /^[a-f0-9]{40}$/.test(pin) && pin === hostHead;
const summary = {legacyOverlayModules, startupRewriteTokens, missing};
const ok = pinMatchesHost && !legacyOverlayModules.length && !startupRewriteTokens.length && !missing.length;
const report = {ok,pin,hostRoot,hostHead,pinMatchesHost,pinError,hostHeadError,summary};
if (args.includes('--json')) console.log(JSON.stringify(report,null,2));
else {
  console.log('Host',hostRoot,'@',hostHead,'pin',pin,'match',pinMatchesHost);
  if (pinError) console.log('pinError',pinError);
  if (hostHeadError) console.log('hostHeadError',hostHeadError);
  for (const [key,values] of Object.entries(summary)) console.log(key,values.join(', ') || 'none');
}
if (!ok) process.exitCode = 1;
