// Serial acceptance runs; all inputs/outputs are synthetic, written outside either checkout.
// Node 24+, Git and the dependencies installed from the paired host's lockfile.
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [productArg, hostArg, outArg, productPin, mode] = process.argv.slice(2);
if (![6,7].includes(process.argv.length) || (mode && mode!=='--existing') ||
    ![productArg,hostArg,outArg].every(path=>typeof path==='string'&&isAbsolute(path)) || !/^[0-9a-f]{40}$/.test(productPin ?? '')) {
  throw Error('Usage: node run.mjs <absolute QX-WhaleLife product dir> <absolute paired host> <new absolute evidence dir> <40-character product SHA> [--existing]');
}
const [product, host] = await Promise.all([realpath(productArg), realpath(hostArg)]);
const out = resolve(outArg);
const git = (root,...args) => execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
const repo = git(product,'rev-parse','--show-toplevel');
const within = (base,path) => {
  const rel = relative(base,path);
  return !rel || !(rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel));
};
// Resolve the existing parent as well, so a symlink alias cannot write into either repo.
const parent = await realpath(resolve(out,'..'));
const evidencePath = resolve(parent,relative(resolve(out,'..'),out));
if (within(repo,evidencePath) || within(host,evidencePath))
  throw Error('The new evidence directory must be outside both source trees');
const release = JSON.parse(await readFile(join(product,'desktop-release.json'),'utf8'));
const productSha = git(product,'rev-parse','HEAD');
const hostSha = git(host,'rev-parse','HEAD');
const hostTree = git(host,'rev-parse','HEAD^{tree}');
if (productSha !== productPin || hostSha !== release.whaleLifeCommit || hostTree !== release.whaleLifeTree)
  throw Error('Product SHA, paired host SHA or paired host tree does not match');
for (const root of [product,host]) {
  if (git(root,'status','--porcelain','--untracked-files=no')) throw Error('Tracked source changes: ' + root);
}
await mkdir(evidencePath);
const here = fileURLToPath(new URL('.',import.meta.url));
const queue = [
  ['existing-memory',join(product,'verify-v13','real-host-memory-flow.mjs'),[host]],
  ['existing-letters',join(product,'verify-v13','real-host-letter-flow.mjs'),[host]],
  ['existing-retry',join(product,'verify-v13','real-host-failed-retry.mjs'),[host]],
];
if (mode !== '--existing') queue.push(
  ['desktop',join(here,'desktop','desktop-regressions.mjs'),[product,host,join(evidencePath,'desktop')]],
  ['inheritance',join(here,'inheritance','inheritance.mjs'),[product,host,join(evidencePath,'inheritance')]],
  ['channels',join(here,'..','qq-semantic-wire.mjs'),[host,'--daily-pair',join(evidencePath,'channels'),product,productPin]],
  ['seven-day',join(here,'long','seven-day-host.mjs'),[product,host,join(evidencePath,'seven-day')]],
);
const verdict = {
  desktop: ['desktop-regressions.json', r => !r.harnessCompleted ? 'incomplete' : r.passed ? 'expectations-met' : 'observations-failed'],
  inheritance: ['inheritance-summary.json', r => r.status !== 'ran' ? 'incomplete' : r.defects.length ? 'observations-failed' : 'expectations-met'],
  channels: ['cross-channel.json', r => !r.completed ? 'incomplete' : r.allProductExpectationsMet ? 'expectations-met' : 'observations-failed'],
  'seven-day': ['summary.json', r => !r.complete ? 'incomplete' : r.cleanTransport ? 'expectations-met' : 'observations-failed'],
};
const report = { productSha, hostSha, hostTree, node:process.version, platform:process.platform, date:new Date().toISOString(), steps:[] };
for (const [id, script, args] of queue) {
  const started = performance.now();
  const output = await new Promise((done,reject) => {
    const child = spawn(process.execPath,[script,...args],{cwd:product,stdio:['ignore','pipe','pipe']});
    const stdout = [], stderr = [];
    child.stdout.on('data',x=>stdout.push(x));
    child.stderr.on('data',x=>stderr.push(x));
    child.on('error',reject);
    child.on('close',(code,signal)=>done({code,signal,stdout:Buffer.concat(stdout),stderr:Buffer.concat(stderr)}));
  });
  await writeFile(join(evidencePath,id+'.stdout.log'),output.stdout);
  await writeFile(join(evidencePath,id+'.stderr.log'),output.stderr);
  let result = output.code === 0 ? 'expectations-met' : 'incomplete';
  if (verdict[id]) {
    const [file, evaluate] = verdict[id];
    try { result = evaluate(JSON.parse(await readFile(join(evidencePath,id,file),'utf8'))); }
    catch (error) { result = 'missing-or-invalid-receipt'; }
  }
  if (output.code !== 0 && result === 'expectations-met') result = 'incomplete';
  report.steps.push({id,exit:output.code,signal:output.signal,result,ms:Math.round(performance.now() - started)});
  await writeFile(join(evidencePath,'run.json'),JSON.stringify(report,null,2)+'\n');
}
console.log(JSON.stringify(report,null,2));
process.exitCode = report.steps.some(x=>x.result!=='expectations-met') ? 1 : 0;
