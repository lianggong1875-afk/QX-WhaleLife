/** 试验仓库快进式安全更新器，校验固定远端、宿主提交与数据格式标记并在停机双锁下更新；拒绝非快进合并与钩子执行。 */
import {randomUUID} from "node:crypto";
import {execFileSync} from "node:child_process";
import {open,readFile,realpath,rename,rm,writeFile} from "node:fs/promises";
import {resolve,join,relative,isAbsolute,sep} from "node:path";
import {pathToFileURL} from "node:url";

const DEFAULT_REMOTE="https://github.com/lianggong1875-afk/QX-WhaleLife.git";
const DEFAULT_BRANCH="main";
const LEGACY_CHANNELS=Object.freeze(["fix/qx-013-stability"]);
const APP="QX-WhaleLife";
const SHA=/^[a-f0-9]{40}$/;
function inside(parent,value){const r=relative(parent,value);return r!==".."&&!r.startsWith(".."+sep)&&!isAbsolute(r);}

export function createUpdater({
  repoRoot, remote=DEFAULT_REMOTE, branch=DEFAULT_BRANCH, appDir=APP,
}) {
  const repo=resolve(repoRoot);
  if(!/^[a-z0-9./-]+$/i.test(branch)||branch.startsWith("-")||branch.includes("..")||
     !/^[a-z0-9-]+$/i.test(appDir))throw new Error("Invalid configured update channel");
  const env={...process.env,GIT_TERMINAL_PROMPT:"0",GCM_INTERACTIVE:"never"};
  for(const key of ["GIT_DIR","GIT_WORK_TREE","GIT_INDEX_FILE","GIT_OBJECT_DIRECTORY","GIT_ALTERNATE_OBJECT_DIRECTORIES"])delete env[key];
  function git(...args){
    return execFileSync("git",["--no-optional-locks","-c","credential.interactive=never","-c","core.hooksPath="+(process.platform==="win32"?"NUL":"/dev/null"),"-c","fetch.recurseSubmodules=false","-c","submodule.recurse=false","-C",repo,...args],
      {env,encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:90000,windowsHide:true}).trim();
  }
  function state(){
    if(git("remote","get-url","origin")!==remote)throw new Error("Origin is not the configured QX repository");
    if(git("branch","--show-current")!==branch)throw new Error("Not on the approved QX update branch");
    const head=git("rev-parse","HEAD");
    if(!SHA.test(head))throw new Error("Could not verify Git HEAD");
    return head;
  }
  function release(sha,allowLegacyChannel=false){
    const m=JSON.parse(git("show",sha+":"+appDir+"/desktop-release.json"));
    const channelOk=m.updateChannel===branch||(allowLegacyChannel&&branch===DEFAULT_BRANCH&&LEGACY_CHANNELS.includes(m.updateChannel));
    if(!/^\d+\.\d+\.\d+$/.test(m.version)||
       !/^QX_WHALELIFE_TRIAL_V[1-9]\d*$/.test(m.trialDataFormat)||
       !SHA.test(m.whaleLifeCommit)||!channelOk)
      throw new Error("Invalid release manifest");
    return m;
  }
  function remoteTip(){
    const ref="refs/heads/"+branch;
    const rows=git("ls-remote","--exit-code","--heads",remote,ref).split(/\r?\n/);
    const [candidate,actualRef]=rows[0].split(/\s+/);
    if(rows.length!==1||actualRef!==ref||!SHA.test(candidate))throw new Error("Could not verify remote branch tip");
    return candidate;
  }
  function check(){
    const current=state(),candidate=remoteTip();
    return {current,candidate,updateAvailable:current!==candidate};
  }
  function requireClean(){
    if(git("status","--porcelain","--untracked-files=normal"))throw new Error("Worktree not clean; update refused");
  }
  async function environment({dataRoot,hostRoot},m){
    const data=await realpath(resolve(dataRoot)), host=await realpath(resolve(hostRoot)), source=await realpath(repo);
    if(inside(data,source)||inside(source,data)||inside(data,host)||inside(host,data))
      throw new Error("Runtime data must be separate from source and WhaleLife");
    const actualMarker=(await readFile(join(data,"qx-trial.marker"),"utf8")).trim();
    const actualHost=execFileSync("git",["--no-optional-locks","-C",host,"rev-parse","HEAD"],{encoding:"utf8",windowsHide:true}).trim();
    if(m.trialDataFormat!==actualMarker||m.whaleLifeCommit!==actualHost)
      throw new Error("Needs a separate host/data-format rehearsal; no files changed");
    return data;
  }
  async function withStoppedGateway(data,operation){
    const lock=join(data,"gateway.lock");
    const sourceLock=join(repo,appDir,"gateway.source.lock");
    let hold,source;
    try{
      // 固定按先 sourceLock 后 gateway.lock 顺序加锁、逆序释放，与网关停机逻辑对齐防止死锁或误删活锁。
      source=await open(sourceLock,"wx",0o600);
      hold=await open(lock,"wx",0o600);
      return await operation();
    }catch(e){if(!hold&&e.code==="EEXIST")throw new Error("Stop the QX gateway first; do not remove a live lock");throw e;}
    finally{
      try{if(hold){await hold.close();await rm(lock);}}
      finally{if(source){await source.close();await rm(sourceLock);}}
    }
  }
  async function apply(options){
    const {expected}=options;
    if(!SHA.test(expected??""))throw new Error("An exact reviewed remote commit is required");
    const b=state();
    if(b===expected)return {state:"already-current",current:b};
    requireClean();
    if(remoteTip()!==expected)throw new Error("Update branch moved; check again");
    git("fetch","--no-tags",remote,"refs/heads/"+branch);
    if(git("rev-parse","FETCH_HEAD")!==expected)throw new Error("Fetched commit differs from reviewed commit");
    try{git("merge-base","--is-ancestor",b,expected);}catch{throw new Error("Non-fast-forward update refused");}
    const m=release(expected), old=release(b,true);
    if(old.trialDataFormat!==m.trialDataFormat||old.whaleLifeCommit!==m.whaleLifeCommit)
      throw new Error("Needs a separate host/data-format rehearsal; no files changed");
    const data=await environment(options,m);
    return withStoppedGateway(data,async ()=>{
      if(state()!==b)throw new Error("Working copy changed during preflight");
      requireClean();
      const receipt=join(data,"last-code-update.json");
      const stage=receipt+"."+randomUUID()+".tmp";
      // Reserve the receipt before changing HEAD; never unlink an unowned pre-existing file.
      await writeFile(stage,JSON.stringify({previous:b,current:expected}),{flag:"wx",mode:0o600});
      let rollbackRecorded=false;
      try{
        git("merge","--ff-only",expected);
        if(state()!==expected)throw new Error("Resulting Git HEAD does not match candidate");
        rollbackRecorded=await rename(stage,receipt).then(()=>true,()=>false);
      }finally{
        if(!rollbackRecorded)await rm(stage,{force:true});
      }
      return {state:"updated",previous:b,current:expected,version:m.version,rollbackRecorded};
    });
  }
  async function rollback(options){
    const {expected}=options;
    if(!SHA.test(expected??""))throw new Error("An exact previous local commit is required");
    const current=state();
    requireClean();
    const now=release(current), target=release(expected,true);
    if(target.trialDataFormat!==now.trialDataFormat||target.whaleLifeCommit!==now.whaleLifeCommit)
      throw new Error("Needs a separate host/data-format rehearsal; no files changed");
    const data=await environment(options,target);
    return withStoppedGateway(data,async ()=>{
      if(state()!==current)throw new Error("Working copy changed during preflight");
      requireClean();
      let prior;
      try{prior=JSON.parse(await readFile(join(data,"last-code-update.json"),"utf8"));}
      catch{throw new Error("Cannot read the last update receipt; no code was changed");}
      if(prior?.previous!==expected||prior?.current!==current)
        throw new Error("Rollback must match the immediately preceding recorded update");
      try{git("merge-base","--is-ancestor",expected,current);}catch{throw new Error("Rollback target is not an ancestor");}
      // --no-optional-locks leaves stale stat data even when a touched file is byte-identical.
      git("update-index","--refresh");
      git("reset","--keep",expected);
      if(state()!==expected)throw new Error("Rollback Git HEAD did not match target");
      return {state:"rolled-back",previous:current,current:expected,version:target.version};
    });
  }
  return {check,apply,rollback};
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [op,repoRoot,expected,dataRoot,hostRoot]=process.argv.slice(2);
  try{
    if(!repoRoot||!["check","apply","rollback"].includes(op))throw new Error("Usage: updater.mjs check <repo> | [apply|rollback] <repo> <commit> <trial-data> <whalelife>");
    const updater=createUpdater({repoRoot});
    const result=op==="check"?updater.check():await updater[op]({expected,dataRoot,hostRoot});
    console.log(JSON.stringify(result));
  }catch(e){console.error(e.status?"Git preflight failed; no forced update was performed":e.message);process.exitCode=1;}
}
