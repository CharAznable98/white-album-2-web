import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_SETTINGS, cursorAt } from "../src/engine/store.ts";
import { newRoute } from "../src/engine/flow.ts";
import { noteChoice } from "../src/engine/journey.ts";
import { backupProfile, previousProfile, previewProfile, ProfileChecks, PROFILE_LIMIT } from "../src/engine/profile.ts";

const scenes=JSON.parse(readFileSync("public/data/manifest.json")).scripts.root;
const data=new Map([["unrelated-key","safe"]]);
let fail;
Object.defineProperty(globalThis,"localStorage",{value:{
  getItem:k=>data.get(k)??null,
  removeItem:k=>data.delete(k),
  setItem:(k,v)=>{if(k===fail)throw new DOMException("quota","QuotaExceededError");data.set(k,v)},
}});
const program=JSON.parse(readFileSync("public/data/scenario/2019.json"));
globalThis.fetch=async path=>{assert.equal(path,"data/scenario/2019.json");return {ok:true,json:async()=>program}};
const empty=await backupProfile(scenes);
const idx=program.ops.findIndex(op=>op.t==="choice");
const blob={version:1,idx,scene:"2019",scope:"root",label:"分支",at:new Date().toISOString(),route:newRoute(),
  cursor:cursorAt(program.ops[idx]),sprites:{},filter:null,bg:null,history:[],clockMs:4000.5,
  camera:{x:10,y:-100,zoom:1.5,pan:{x:2,y:30,frames:300}},
  sound:{bgm:{url:"assets/audio/bgm/root/bgm00000.ogg",tail:"assets/audio/bgm/root/bgm00001.ogg",
    vol:.7,loop:true,position:{part:1,seconds:4.5}}}};
const write=(k,v)=>data.set(k,JSON.stringify(v));
write("wa2.settings",DEFAULT_SETTINGS);
write("wa2.startup",1);
write("wa2.flags",[0,1,5]);
write("wa2.gallery.v1",["root|assets/bgs/bak/b100700.png"]);
write("wa2.save.0",blob);
write("wa2.save.auto",blob);
write("wa2.checkpoints",[blob]);
data.set("wa2.read.2019","Cg==");
noteChoice(blob);
const complete=await backupProfile(scenes);
assert(!complete.includes("unrelated-key"));
const incoming=await previewProfile(complete,scenes);
const classic=JSON.parse(complete);
classic.entries["wa2.settings"].windowStyle="classic";
assert((await previewProfile(JSON.stringify(classic),scenes)).counts.settings);
delete classic.entries["wa2.settings"].windowStyle;
assert((await previewProfile(JSON.stringify(classic),scenes)).counts.settings);
assert.deepEqual(incoming.counts,{saves:2,read:1,flags:3,gallery:1,checkpoints:1,decisions:1,settings:true});
(await previewProfile(empty,scenes)).restore();
assert(!data.has("wa2.flags"));
assert.equal(data.get("unrelated-key"),"safe");
(await previewProfile(previousProfile(),scenes)).restore();
assert.deepEqual(JSON.parse(await backupProfile(scenes)).entries,JSON.parse(complete).entries);
write("wa2.flags",[10]);
write("wa2.settings",{lang:"jp"});
data.delete("wa2.save.0");
for(const key of ["wa2.save.0","wa2.restore.v1"]){
  const original=new Map(data);
  fail=key;
  const preview=await previewProfile(complete,scenes);
  assert.throws(()=>preview.restore());
  assert.deepEqual(data,original);
  fail=null;
}
const preview=await previewProfile(complete,scenes);
write("wa2.flags",[11]);
assert.throws(()=>preview.restore());
for(const [key,value] of [
  ["wa2.settings",{windowStyle:"not-a-window"}],
  ["wa2.settings",{fontFamily:"web",lang:"jp"}],["wa2.restore.v1",{}],["wa2.read.2019","!!"],
  ["wa2.read../invalid","Cg=="],["wa2.gallery.v1",["https://example.invalid/"]],
  ["wa2.save.0",{...blob,camera:{x:0,y:3001,zoom:2}}],["wa2.save.auto",{...blob,bg:"../invalid"}],
  ["wa2.save.0",{...blob,sound:{bgm:{...blob.sound.bgm,position:{part:1,seconds:-4}}}}],
  ["wa2.save.0",{...blob,clockMs:86400001}],["wa2.save.0",{...blob,clockMs:null}],
  ["wa2.flags",[-1]],["wa2.journey.v1",[{}]],["wa2.checkpoints",[null]],["unrelated-key",{}],["wa2.startup",4],
]){
  const file=JSON.parse(complete);
  file.entries[key]=value;
  const original=new Map(data);
  await assert.rejects(previewProfile(JSON.stringify(file),scenes));
  assert.deepEqual(data,original);
}
await assert.rejects(previewProfile(" ".repeat(PROFILE_LIMIT+1),scenes));
await assert.rejects(previewProfile("{broken",scenes));
console.log("Profile: complete + empty restore, undo, quota rollback, concurrent changes, hostile keys and invalid files passed");

{
  const before=new Map(data),realTimer=globalThis.setTimeout;
  const normalFetch=globalThis.fetch;
  const memo=new ProfileChecks();
  let requests=0,aborts=0;
  try {
    // One shared response stalls after its headers while four saves await it.
    globalThis.setTimeout=(fn,ms,...args)=>realTimer(fn,ms===12000?30:ms,...args);
    globalThis.fetch=async(path,{signal})=>{
      requests++;
      return {ok:true,json:()=>new Promise((_,reject)=>{
        signal.addEventListener("abort",()=>{aborts++;reject(signal.reason);},{once:true});
      })};
    };
    await assert.rejects(previewProfile(complete,scenes,memo),{name:"AbortError"});
    assert.equal(requests,1);
    assert.equal(aborts,1);
    assert.deepEqual(data,before);
    globalThis.fetch=async(...args)=>{requests++;return normalFetch(...args);};
    const ticks=[];
    await previewProfile(complete,scenes,memo,(done,total)=>ticks.push([done,total]));
    assert.deepEqual(ticks,[[0,4],[1,4],[2,4],[3,4],[4,4]]);
    assert.equal(requests,2);
    const warm=await previewProfile(complete,scenes,memo);
    assert.equal(requests,2);
    write("wa2.flags",[12]);
    assert.throws(()=>warm.restore());
    assert.equal(data.get("wa2.flags"),"[12]");
    const altered=JSON.parse(complete);
    altered.entries["wa2.journey.v1"][0].picked=[{text:"",value:999}];
    await assert.rejects(previewProfile(JSON.stringify(altered),scenes,memo));
    await previewProfile(complete,scenes);
    assert.equal(requests,3,"local file imports perform independent checks");
  } finally {
    globalThis.setTimeout=realTimer;
    globalThis.fetch=normalFetch;
  }
  console.log("Profile: shared stalled body aborted, fresh retry, warm checks and stale restore protection passed");
}
