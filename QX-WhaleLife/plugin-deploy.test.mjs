import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {deployManagedLife} from './native-runtime/plugin-deploy.mjs';

const project=fileURLToPath(new URL('.',import.meta.url));
const {version}=JSON.parse(await readFile(join(project,'desktop-release.json'),'utf8'));
const installedVersion=async plugin=>/^version:[ \t]*(\S+)/mu.exec(await readFile(join(plugin,'plugin.yaml'),'utf8'))?.[1];

test('managed plugin installs separate program files, rolls back before commit, and refuses unknown edits',async t=>{
  const host=await mkdtemp(join(tmpdir(),'qx-life-managed-test-'));
  t.after(()=>rm(host,{recursive:true,force:true}));
  await writeFile(join(host,'independent-state'),'preserve');
  const plugin=join(host,'plugins','qx-life');
  const a=await deployManagedLife(host,project,'stage1');
  assert.equal(await installedVersion(plugin),version);
  await a.rollback();
  assert.deepEqual(await readdir(join(host,'plugins')),[]);
  const b=await deployManagedLife(host,project,'stage2');
  await b.commit();
  assert.equal(await deployManagedLife(host,project,'stage3'),null);
  await writeFile(join(plugin,'owner-extension.mjs'),'// custom files must not be removed');
  await assert.rejects(deployManagedLife(host,project,'stage4'),/保留不覆盖/);
  assert.equal(await readFile(join(host,'independent-state'),'utf8'),'preserve');
});
test('v0.5 exact candidate can refresh program files and restore them without touching data',{skip:!process.env.QX05_CHECKOUT},async t=>{
  const host=await mkdtemp(join(tmpdir(),'qx-life-v05-upgrade-'));
  t.after(()=>rm(host,{recursive:true,force:true}));
  const plugin=join(host,'plugins','qx-life');
  await mkdir(join(host,'plugins'),{recursive:true});
  await cp(join(process.env.QX05_CHECKOUT,'native-life'),plugin,{recursive:true});
  await mkdir(join(plugin,'memory-v05'));
  for(const name of ['select.mjs','store.mjs'])await cp(join(process.env.QX05_CHECKOUT,'memory-v05',name),join(plugin,'memory-v05',name));
  await writeFile(join(host,'independent-state'),'preserve');
  const a=await deployManagedLife(host,project,'legacy1');
  await a.rollback();
  assert.match(await readFile(join(plugin,'plugin.yaml'),'utf8'),/0\.5\.0/);
  const b=await deployManagedLife(host,project,'legacy2');
  await b.commit();
  assert.equal(await installedVersion(plugin),version);
  assert.equal(await readFile(join(host,'independent-state'),'utf8'),'preserve');
});
test('exact v0.6 managed plugin upgrade rolls back its files while leaving lifecycle DB untouched',{skip:!process.env.QX06_CHECKOUT},async t=>{
  const host=await mkdtemp(join(tmpdir(),'qx-life-v06-upgrade-'));
  t.after(()=>rm(host,{recursive:true,force:true}));
  const old=process.env.QX06_CHECKOUT;
  const plugin=join(host,'plugins','qx-life');
  await mkdir(plugin,{recursive:true});
  const manifest=JSON.parse(await readFile(join(project,'native-runtime','qx-life-v06-files.json'),'utf8'));
  for(const rel of Object.keys(manifest)){
    const parts=rel.split('/');
    if(parts.length===1)await cp(join(old,'native-life',rel),join(plugin,rel));
    else{await mkdir(join(plugin,parts[0]),{recursive:true});await cp(join(old,rel),join(plugin,rel));}
  }
  await writeFile(join(host,'qx-world-v06.sqlite'),'non-database synthetic sentinel');
  const upgraded=await deployManagedLife(host,project,'oldv06');
  assert.equal(await installedVersion(plugin),version);
  await upgraded.rollback();
  assert.match(await readFile(join(plugin,'plugin.yaml'),'utf8'),/0\.6\.0/);
  assert.equal(await readFile(join(host,'qx-world-v06.sqlite'),'utf8'),'non-database synthetic sentinel');
});

test('0.7 exact upgrade protects independent state, including interrupted transactional recovery',{skip:!process.env.QX07_CHECKOUT},async t=>{
  const host=await mkdtemp(join(tmpdir(),'qx-life-v07-upgrade-'));
  t.after(()=>rm(host,{recursive:true,force:true}));
  const old=process.env.QX07_CHECKOUT;
  const plugin=join(host,'plugins','qx-life');
  const state=join(host,'qx-world-v06.sqlite');
  await writeFile(state,'leave this independently owned lifetime data untouched');
  const legacy=await import(pathToFileURL(join(old,'native-runtime','plugin-deploy.mjs')).href);
  await (await legacy.deployManagedLife(host,old,'seedBaseline')).commit();
  const first=await deployManagedLife(host,project,'installedCandidate');
  assert.ok(first);
  assert.equal(await installedVersion(plugin),version);
  // Model a restart after swapping the program tree but before committing it.
  const resumed=await deployManagedLife(host,project,'recoverCandidate');
  assert.ok(resumed);
  await resumed.rollback();
  assert.match(await readFile(join(plugin,'plugin.yaml'),'utf8'),/0\.7\.0/);
  const last=await deployManagedLife(host,project,'installCandidate');
  await last.commit();
  assert.equal(await deployManagedLife(host,project,'steadyCandidate'),null);
  assert.equal(await readFile(state,'utf8'),'leave this independently owned lifetime data untouched');
});

test('installed f1185b9 baseline supports candidate restart and rollback without accepting edits',{skip:!process.env.QX01310_CHECKOUT},async t=>{
  const old=process.env.QX01310_CHECKOUT;
  assert.equal(execFileSync('git',['-C',old,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),'f1185b97c49a92789333bc72e0977942b2d551c4');
  const {deployManagedLife:seed}=await import(pathToFileURL(join(old,'native-runtime','plugin-deploy.mjs')).href);
  const host=await mkdtemp(join(tmpdir(),'qx-life-v01310-upgrade-'));
  t.after(()=>rm(host,{recursive:true,force:true}));
  const plugin=join(host,'plugins','qx-life'),state=join(host,'owner-data-sentinel');
  await writeFile(state,'preserve');
  await (await seed(host,old,'seed01310')).commit();
  const checked=join(plugin,'continuity','settings.mjs'), original=await readFile(checked);
  await writeFile(checked,Buffer.concat([original,Buffer.from('\n// locally edited\n')]));
  await assert.rejects(deployManagedLife(host,project,'refusedEdit'));
  assert.notDeepEqual(await readFile(checked),original);
  await writeFile(checked,original);
  assert.equal((await deployManagedLife(host,project,'inspect01310',{preview:true})).status,'recognized-baseline');
  assert.ok(await deployManagedLife(host,project,'candidate01310'));
  assert.equal((await deployManagedLife(host,project,'inspectCrash',{preview:true})).status,'managed-interruption');
  const resumed=await deployManagedLife(host,project,'resume01310');
  await resumed.rollback();
  assert.deepEqual(await readFile(checked),original);
  assert.equal((await deployManagedLife(host,project,'inspectRollback',{preview:true})).status,'recognized-baseline');
  await (await deployManagedLife(host,project,'retry01310')).commit();
  assert.equal((await deployManagedLife(host,project,'inspectFinal',{preview:true})).status,'already-current');
  assert.equal(await deployManagedLife(host,project,'restartFinal'),null);
  assert.equal(await readFile(state,'utf8'),'preserve');
});

test('installed 5a1a086: one changed byte is not upgraded; restart then rollback restores the exact published files',async t=>{
  // All 124 files in the installed program are also present in this public commit.
  const ref='ba37fbb074733923733699593b32e9cb2e926e97';
  if(spawnSync('git',['cat-file','-e',ref+'^{commit}'],{cwd:project}).status!==0)
    return t.skip('Public snapshot ba37fbb is needed; rerun in the full product clone.');
  const host=await mkdtemp(join(tmpdir(),'qx-upgrade-5a1a086-'));
  t.after(()=>rm(host,{recursive:true,force:true}));
  const target=join(host,'plugins','qx-life'), prior=new Map();
  const files=Object.keys(JSON.parse(await readFile(join(project,'native-runtime','qx-life-v7e1f9da-files.json'),'utf8')));
  const source=key=>key.includes('/')?key:'native-life/'+key;
  const archive=join(host,'fixture.tar');
  execFileSync('git',['archive','--output',archive,ref+':QX-WhaleLife',...files.map(source)],{cwd:join(project,'..')});
  const tarCmd=process.platform==='win32'&&existsSync(join(process.env.SystemRoot||'C:\\Windows','System32','tar.exe'))
    ?join(process.env.SystemRoot||'C:\\Windows','System32','tar.exe'):'tar';
  execFileSync(tarCmd,['-xf',archive,'-C',host]);
  for(const key of files){
    const bytes=await readFile(join(host,source(key)));
    prior.set(key,bytes);
    const file=join(target,key);
    await mkdir(dirname(file),{recursive:true});await writeFile(file,bytes);
  }
  const changed=join(target,'private-native.ts'), original=prior.get('private-native.ts');
  const edit=Buffer.from(original);edit[0]^=1;await writeFile(changed,edit);
  await assert.rejects(deployManagedLife(host,project,'edited'),/保留不覆盖/);
  assert.deepEqual(await readFile(changed),edit);
  await writeFile(changed,original);

  const preview=async()=>(await deployManagedLife(host,project,'check',{preview:true})).status;
  assert.equal(await preview(),'recognized-baseline');
  await deployManagedLife(host,project,'swap');
  assert.equal(await preview(),'managed-interruption');
  const note=join(host,'synthetic-note');await writeFile(note,'created after upgrade');
  await (await deployManagedLife(host,project,'resume')).rollback();
  for(const [key,bytes] of prior)assert.deepEqual(await readFile(join(target,key)),bytes,key);
  assert.equal(await readFile(note,'utf8'),'created after upgrade');
  assert.equal(await preview(),'recognized-baseline');
  await (await deployManagedLife(host,project,'retry')).commit();
  assert.equal(await preview(),'already-current');
  assert.equal(await deployManagedLife(host,project,'restart'),null);
});
