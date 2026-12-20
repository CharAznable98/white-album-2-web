import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { newRoute } from "../src/engine/flow.ts";
import { checkpoints, cursorAt, exportSave, importSave, readAuto, readSave, resumeIndex, writeAuto, writeSave } from "../src/engine/store.ts";

const data = new Map();
let blocked;
Object.defineProperty(globalThis, "localStorage", { value: {
  getItem: key => data.get(key) ?? null,
  setItem: (key, value) => {
    if (blocked === key) throw new DOMException("quota", "QuotaExceededError");
    data.set(key, value);
  },
}});
const scenes = JSON.parse(readFileSync("public/data/manifest.json")).scripts.root;
const program = JSON.parse(readFileSync("public/data/scenario/2003.json"));
const lines = program.ops.flatMap((op,i)=>op.t==="line"?[i]:[]);
const checkpoint = program.ops.findIndex(op=>op.t==="choice");
const at = idx=>({
  version:1, idx, scene:"2003", scope:"root", label:"测试", at:new Date().toISOString(),
  route:newRoute(), cursor:cursorAt(program.ops[idx]), speaker:4, bg:null, filter:null,
  sprites:{}, positions:{}, weather:{kind:1,enabled:true,sx:0,sy:-2,count:100}, zoom:1.5, offsetY:-100,
  history:[{speaker:null,text:"之前的台词",voice:"assets/audio/voice/root/v00727.ogg"}],
  sound:{bgm:{url:"assets/audio/bgm/root/bgm00000.ogg",vol:1,loop:true}},
});
globalThis.fetch = async url=>{
  assert.equal(url,"data/scenario/2003.json");
  return {ok:true,json:async()=>program};
};
const sample = at(lines[0]);
assert(writeSave(0,sample));
assert.deepEqual(readSave(0),sample);
blocked="wa2.save.0";
assert(!writeSave(0,at(lines[1])));
assert.deepEqual(readSave(0),sample);
blocked=undefined;
assert(writeAuto(at(checkpoint)));
assert(writeAuto(sample));
assert.equal(checkpoints()[0].idx,checkpoint);
for(const idx of lines.slice(0,20)) assert(writeAuto(at(idx),true));
assert.equal(checkpoints().length,8);
assert.equal(checkpoints()[0].idx,lines[18]);
blocked="wa2.save.auto";
assert(!writeAuto(at(lines[23])));
assert.equal(readAuto().idx,lines[19]);
assert.deepEqual(await importSave(exportSave(sample),scenes),sample);
for (const chroma of [0,255,256]) {
  const stop={...sample,chroma};
  assert.deepEqual(await importSave(exportSave(stop),scenes),stop);
}
for (const chroma of [null,"0",-1,1,257]) {
  await assert.rejects(async()=>importSave(exportSave({...sample,chroma}),scenes));
}
const snow={...sample,weather:{...sample.weather,kind:6,sy:7,persistent:true,layer:2,filled:true,depth:5}};
assert.deepEqual(await importSave(exportSave(snow),scenes),snow);
const smoke=dataFor("3013",65);
smoke.layerTimes=[{slot:0,age:1751,from:0,fadeMs:251}];
const novel=dataFor("5000",49);
novel.readOffset=15;
function dataFor(scene,idx) {
  const p=JSON.parse(readFileSync("public/data/scenario/"+scene+".json","utf8"));
  return {version:1,scene,idx,scope:"root",route:newRoute(),cursor:cursorAt(p.ops[idx]),sprites:{},
    at:"",label:"",filter:null,bg:null,speaker:0};
}
const localScenes=new Map(["3013","5000"].map(id=>[id,JSON.parse(readFileSync("public/data/scenario/"+id+".json","utf8"))]));
const textPath="data/scripts/root/5000.txt";
const scripts=new Map([[textPath,readFileSync("public/"+textPath,"utf8").split(",")]]);
const restore=b=>importSave(exportSave(b),scenes,localScenes,scripts);
assert.deepEqual(await restore(smoke),smoke);
assert.deepEqual(await restore(novel),novel);
for(const readOffset of [-1,.1,65536]) await assert.rejects(restore({...novel,readOffset}));
for(const bad of [{age:-1},{slot:6},{from:1.1},{fadeMs:1e8},{url:"asset"}])
  await assert.rejects(restore({...smoke,layerTimes:[{...smoke.layerTimes[0],...bad}]}));
assert.equal(resumeIndex(sample,{ops:[{t:"effect"},...program.ops]}),lines[0]+1);
const legacy = {...sample,version:undefined,cursor:undefined};
assert.equal(resumeIndex(legacy,program),lines[0]);
assert.throws(()=>resumeIndex({...legacy,idx:100000},program));
for (const change of [
  {version:2},{scene:"../../bad"},{scene:"5999"},{cursor:{kind:"line",token:9999999}},
  {history:[{text:"text",speaker:"",voice:"https://example.invalid"}]},
  {route:{...sample.route,stack:[{scene:"../x",pick:1,idx:1}]}},
  {sound:{voice0:{url:"https://example.invalid",vol:1,loop:false}}},
  {weather:{...sample.weather,count:1e9}},
  {weather:{...sample.weather,layer:3}}, {weather:{...sample.weather,depth:-1}},
  {weather:{...sample.weather,filled:"false"}},
  {weather:{...sample.weather,persistent:3}}, {paragraph:2}, {paragraph:-1},
  {zoom:1e9},{zoom:-1},{offsetY:5000},{offsetY:"bad"},{speaker:99999999},
]) await assert.rejects(importSave(exportSave({...sample,...change}),scenes));
console.log("Storage, recovery, schema and invalid import checks passed");
