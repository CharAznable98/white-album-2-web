import {CloudFailure,cloudAccount,credentials} from "./cloudSave";
import {differentOwner,readDevice,sameRevision,saveDevice,type Device} from "./cloudDevice";
import {hasProgress,mergeProfiles,equivalentProfiles as same} from "./cloudMerge";
import {localProfile,previewProfile,ProfileChecks,type Preview} from "./profile";
import {scheduleBackups} from "./autoBackup";

type Snapshot={tag:string;raw:string};
type Preference="local"|"remote";
type Version=Snapshot & Pick<Preview,"at"|"counts">;
type State={
  session?:string; name?:string; busy:boolean; status:string; date?:string;
  conflict?:{owner?:boolean;local:string;remote:string;keys:string[]};
  versions?:Version[];
  progress?:{done:number;total:number};
};
let state:State={busy:false,status:""};
let active:Device|undefined;
let scenes:string[]=[];
let stop:(()=>void)|undefined;
let deferred=false;
const listeners=new Set<()=>void>();
export function watchCloud(fn:()=>void) {listeners.add(fn);return ()=>{listeners.delete(fn);};}
export function cloudState(){return state;}
function publish(patch:Partial<State>){
  state={...state,...patch};
  for(const fn of listeners) fn();
}
let checks=new ProfileChecks();
async function validate(raw:string){
  try {
    return await previewProfile(raw,scenes,checks,(done,total)=>publish({progress:{done,total}}));
  } finally {
    if(state.progress)publish({progress:undefined});
  }
}
const lifetime=30*86400000;
const time=(raw:string)=>JSON.parse(raw).at as string;
const stale=()=>new CloudFailure("本机进度已变化，请重新同步");
function select(device?:Device){
  if(active?.id!==device?.id) {
    if(active) checks=new ProfileChecks();
    stop?.();
    stop=device?scheduleBackups(()=>syncCloud()):undefined;
    deferred=false;
    state={busy:state.busy,status:""};
  }
  if(!sameRevision(device,active)) publish({versions:undefined,conflict:undefined});
  active=device;
  publish({session:device?device.id+device.tag:undefined,name:device?.identity.name,date:device?.base?time(device.base):undefined});
}
async function save(next?:Device,restore?:()=>void){
  if(!await saveDevice(active,next,restore)){
    select(await readDevice());
    throw stale();
  }
  select(next);
}
async function ensureCurrent(expected:Device){
  const latest=await readDevice();
  if(!sameRevision(latest,expected) || active!==expected) {
    select(latest);
    throw stale();
  }
}
async function run(task:()=>Promise<void>,message:string) {
  if(state.busy) return false;
  publish({busy:true,status:message});
  try {
    if(navigator.locks) await navigator.locks.request("wa2-cloud",task);
    else await task();
    return true;
  } catch(e) {
    publish({status:e instanceof CloudFailure?e.message:"同步未完成，请检查设备存储、网络和存档版本"});
    return false;
  } finally {publish({busy:false,progress:undefined});}
}
// Replacing all local keys invalidates the progress revision in every
// reader. Protect other tabs, including guest tabs, from a silent restore.
const readerLock="wa2-active-reader";
export function trackReader(){
  if(!navigator.locks) return;
  let release:(()=>void)|undefined;
  const start=()=>{
    if(release) return;
    const held=new Promise<void>(done=>{release=done;});
    void navigator.locks.request(readerLock,{mode:"shared"},()=>held).catch(()=>{});
  };
  const finish=()=>{release?.();release=undefined;};
  start();
  window.addEventListener("pagehide",finish);
  window.addEventListener("pageshow",start);
  return ()=>{
    finish();
    window.removeEventListener("pagehide",finish);
    window.removeEventListener("pageshow",start);
  };
}
// A request started from a dialog may finish after the player has closed it.
function manualRestore(){
  const panel=document.querySelector(".cloud-save");
  const reader=document.querySelector(".stage");
  return ()=>!!panel?.isConnected && reader===document.querySelector(".stage");
}
async function canRestore(confirmed?:()=>boolean) {
  const reading=!!document.querySelector(".stage");
  const readers=navigator.locks?.query ? (await navigator.locks.query()).held?.filter(l=>l.name===readerLock).length??0 : 0;
  if(readers>Number(reading)){
    deferred=true;
    throw new CloudFailure("其他标签页正在游玩，请返回标题后再同步");
  }
  if(reading && !confirmed?.()) {
    deferred=true;
    publish({status:"云端有更新，返回标题时同步"});
    return false;
  }
  return true;
}
function applied() {
  // Remount the profile without navigating or discarding a device login.
  window.dispatchEvent(new Event("wa2-cloud-restored"));
}
async function reconcile(device:Device,initial?:Snapshot,prefer?:Preference,confirmed?:()=>boolean){
  const api=await cloudAccount(device.identity);
  const cloud=initial??await api.read(device.base?device.tag:undefined);
  const remote=cloud??{tag:device.tag,raw:device.base!};
  if(cloud && !initial) await validate(cloud.raw);
  await ensureCurrent(device);
  const local=localProfile(scenes);
  const prior=state.conflict;
  if(prefer && (!prior || !same(local,prior.local) || !same(remote.raw,prior.remote))) prefer=undefined;
  const owner=!device.base && hasProgress(JSON.parse(local).entries) && await differentOwner(device.identity);
  const {raw,conflicts}=owner
    ? {raw:prefer==="local"?local:remote.raw,conflicts:[]}
    : mergeProfiles(device.base,local,remote.raw,prefer);
  if(owner && !prefer) {
    publish({status:"请选择此账户的进度",conflict:{owner:true,keys:[],local,remote:remote.raw},versions:undefined});
    return;
  }
  if(conflicts.length) {
    publish({status:"两端进度不同",conflict:{keys:conflicts,local,remote:remote.raw},versions:undefined});
    return;
  }
  const pull=!same(raw,local);
  const push=!same(raw,remote.raw);
  // Do not restart the scene, dismiss a choice or interrupt a movie just
  // because a second device edited a different slot. Settle on title exit.
  if(pull && !await canRestore(confirmed)) return;
  const target=push?raw:remote.raw;
  const preview=(pull||push)?await validate(target):undefined;
  if(pull && !same(localProfile(scenes),local)) throw stale();
  await ensureCurrent(device);
  const tag=push?await api.upload(target,remote.tag):remote.tag;
  if(pull) {
    if(!await canRestore(confirmed)) return;
    if(!same(localProfile(scenes),local)) throw stale();
  }
  if(pull || device.tag!==tag || !device.base || device.expires-Date.now()<lifetime-86400000)
    await save({...device,base:target,tag,expires:Date.now()+lifetime},pull?preview!.restore:undefined);
  deferred=false;
  publish({conflict:undefined,versions:undefined,status:"已同步"});
  if(pull) applied();
}

export function syncCloud(prefer?:Preference,manual=false) {
  if(!active || state.conflict && !manual) return Promise.resolve(true);
  const confirmed=manual?manualRestore():undefined;
  return run(async()=>{
    const device=active;
    if(!device) return;
    await ensureCurrent(device);
    try {await reconcile(device,undefined,prefer,confirmed);}
    catch(e){
      if(e instanceof CloudFailure && e.status===412) await reconcile(device);
      else throw e;
    }
  },"正在同步…");
}

export function signIn(name:string,password:string,create:boolean){
  const confirmed=manualRestore();
  return run(async()=>{
    if(active) return;
    const identity=await credentials(name,password,create);
    const api=await cloudAccount(identity);
    let remote:Snapshot;
    let isolated=false;
    if(create) {
      const local=localProfile(scenes);
      isolated=hasProgress(JSON.parse(local).entries) && await differentOwner(identity);
      const raw=isolated?JSON.stringify({...JSON.parse(local),entries:{}}):local;
      await validate(raw);
      remote={tag:await api.upload(raw),raw};
    } else {
      const result=await api.read();
      if(!result) throw new CloudFailure("登录失败");
      await validate(result.raw);
      remote=result;
    }
    const device={identity,id:crypto.randomUUID(),tag:remote.tag,base:create&&!isolated?remote.raw:null,expires:Date.now()+lifetime};
    await save(device);
    if(create && !isolated) publish({status:"已同步"});
    else await reconcile(device,remote,undefined,confirmed);
  },create?"正在注册…":"正在登录…");
}

export function signOut(expected:string,remove=false){
  return run(async()=>{
    const device=active;
    if(!device || expected!==device.id+device.tag) throw stale();
    if(remove){
      await ensureCurrent(device);
      await (await cloudAccount(device.identity)).remove(device.tag);
    }
    await save();
    publish({status:remove?"账户和云端历史已删除，本机进度保留":"已退出，本机进度保留"});
  },remove?"正在删除…":"正在退出…");
}

export function listVersions(){
  return run(async()=>{
    const device=active;
    if(!device) return;
    const api=await cloudAccount(device.identity);
    const tags=await api.versions();
    const versions:Version[]=[];
    for(const tag of tags){
      const old=await api.read(undefined,tag);
      if(!old) throw stale();
      const {at,counts}=await validate(old.raw);
      versions.push({...old,at,counts});
    }
    await ensureCurrent(device);
    publish({versions,status:versions.length?"":"暂无历史版本"});
  },"正在读取历史…");
}
export function restoreVersion(version:Version){
  const confirmed=manualRestore();
  return run(async()=>{
    const device=active;
    if(!device || !state.versions?.includes(version)) throw stale();
    await ensureCurrent(device);
    const api=await cloudAccount(device.identity);
    const raw=JSON.stringify({...JSON.parse(version.raw),at:new Date().toISOString()});
    const preview=await validate(raw);
    if(!await canRestore(confirmed))return;
    // Restoring creates a new head. It never deletes the version it replaced.
    const tag=await api.upload(raw,device.tag);
    if(!await canRestore(confirmed))return;
    await save({...device,tag,base:raw,expires:Date.now()+lifetime},preview.restore);
    publish({versions:undefined,conflict:undefined,status:"已恢复并同步"});
    applied();
  },"正在恢复…");
}
export function titleSync(){if(deferred) void syncCloud();}

export function startCloud(ids:string[]) {
  if(scenes!==ids)checks=new ProfileChecks();
  scenes=ids;
  let closed=false;
  let last=0;
  const resume=async(force=false)=>{
    if(closed || state.busy || document.hidden) return;
    try {
      const device=await readDevice();
      if(closed || state.busy) return;
      if(!sameRevision(device,active)) select(device);
      if(active && navigator.onLine!==false && (force || Date.now()-last>15000)){
        last=Date.now();
        await syncCloud();
      }
    } catch { /* Guest mode works without IndexedDB. */ }
  };
  const show=()=>void resume();
  const online=()=>void resume(true);
  const changed=(e:StorageEvent)=>{if(e.key==="wa2.cloud-event" || e.key===null) void resume();};
  document.addEventListener("visibilitychange",show);
  window.addEventListener("pageshow",show);
  window.addEventListener("online",online);
  window.addEventListener("storage",changed);
  void resume();
  return ()=>{
    closed=true;
    stop?.();
    document.removeEventListener("visibilitychange",show);
    window.removeEventListener("pageshow",show);
    window.removeEventListener("online",online);
    window.removeEventListener("storage",changed);
  };
}
