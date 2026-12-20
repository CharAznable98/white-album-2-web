// Only the exact legacy text of the corrected Chinese stop is migratable.
// Exercise single-slot imports and the same profile validator used by sync.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {cursorAt,exportSave,importSave,isSave} from "../src/engine/store.ts";
import {newRoute} from "../src/engine/flow.ts";
import {cleanText} from "../src/engine/text.ts";
import {Runner} from "../src/engine/runner.ts";
import {packHistory,unpackHistory} from "../src/engine/rewind.ts";
import {previewProfile} from "../src/engine/profile.ts";

const read=path=>readFileSync(new URL("../public/"+path,import.meta.url),"utf8");
const scene="3103",scenes=[scene];
const program=JSON.parse(read("data/scenario/3103.json"));
const source=read("data/scripts/root/3103.txt");
const tokens=source.split(",");
const original=cleanText(tokens[473]);
assert(original.includes("之间的罅隙"));
const old=original.replace("之间的罅隙","之间的隙隙");
const memory=new Map();
Object.defineProperty(globalThis,"localStorage",{value:{
  getItem:key=>memory.get(key)??null,setItem:(key,value)=>memory.set(key,value),removeItem:key=>memory.delete(key),
}});
globalThis.fetch=async path=>({ok:true,text:async()=>read(path),json:async()=>JSON.parse(read(path))});

function point(token,text,speaker=0) {
  const idx=program.ops.findIndex(op=>op.t==="line" && op.token===token);
  assert(idx>=0);
  return {scene,idx,label:text.slice(0,48),at:"",scope:"root",version:1,cursor:cursorAt(program.ops[idx]),
    route:newRoute([21]),speaker,sprites:{},bg:null,filter:null};
}
const save=(text,changes={})=>({...point(475,tokens[475],474),history:[
  {text,speaker:null,stop:point(473,text),...changes}
]});
const load=blob=>importSave(exportSave(blob),scenes);
const profile=blob=>previewProfile(JSON.stringify({format:"wa2-web-profile",version:1,
  at:new Date().toISOString(),entries:{"wa2.save.auto":blob,"wa2.checkpoints":[blob]}}),scenes);

const current=save(original),legacy=save(old);
assert(isSave(current) && isSave(legacy));
assert.deepEqual(await load(current),current);
const migrated=await load(legacy);
assert.deepEqual(migrated,current);
assert.deepEqual(await load(migrated),current);
assert.equal(legacy.history[0].text,old);
const custom=save(old);
custom.history[0].stop.label="自定义标签";
assert.equal((await load(custom)).history[0].stop.label,"自定义标签");
const japanese=save(cleanText(read("data/scripts/root_jp/3103.txt").split(",")[473]));
japanese.history[0].stop.scope="root_jp";
assert.deepEqual(await load(japanese),japanese);
const points=new WeakMap();
const rows=unpackHistory(migrated.history,points);
const stop=points.get(rows[0]);
const runner=new Runner();
runner.load(stop.scene,source,program,stop.route,stop.idx);
const step=runner.step();
assert.equal(step.kind,"line");
assert.equal(cleanText(step.text),original);
assert.equal(step.speaker,null);
assert.deepEqual(packHistory(rows,points,false),current.history);
const preview=await profile(legacy);
preview.restore();
assert.deepEqual(JSON.parse(memory.get("wa2.save.auto")),current);
assert.deepEqual(JSON.parse(memory.get("wa2.checkpoints")),[current]);

for(const blob of [
  save(old+"。"),save(old.replace("雪菜","其他")),save(original.replace("罅隙","间隙")),
  save(old,{speaker:"雪菜"}),save(old,{stop:{...point(473,old),paragraph:1}}),
  save(old,{stop:point(472,old)}),save(old,{stop:{...point(473,old),scope:"root_jp"}}),
  save(old,{voice:"assets/audio/voice/root/v30347.ogg"}),
]){
  await assert.rejects(load(blob));
  await assert.rejects(profile(blob));
}
console.log("3103/473: exact old Chinese line migrated, current import, profile restore, rewind and rejection checks passed");
