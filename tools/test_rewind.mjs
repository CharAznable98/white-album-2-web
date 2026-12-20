import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cursorAt,exportSave,importSave,isSave } from "../src/engine/store.ts";
import { defaultInputs,INPUT_KEY } from "../src/engine/inputPrefs.ts";
import { backupProfile,previewProfile } from "../src/engine/profile.ts";
import { cleanText } from "../src/engine/text.ts";
import { newRoute } from "../src/engine/flow.ts";
import { MAX_LINES,MAX_UNITS,packHistory,unpackHistory } from "../src/engine/rewind.ts";

const read=path=>readFileSync("public/"+path,"utf8");
const scene="5000", scope="root";
const program=JSON.parse(read("data/scenario/5000.json"));
const tokens=read("data/scripts/root/5000.txt").split(",");
const idx=program.ops.findIndex(op=>op.t==="line");
const op=program.ops[idx];
const parts=tokens[op.token].split("\\k");
const point={version:1,scene,scope,idx,cursor:cursorAt(op),at:"",label:"",
  route:newRoute(),sprites:{},bg:null,filter:null,paragraph:2};
const row={speaker:cleanText(tokens[0])||null,text:cleanText(parts[2]),stop:point};
const save={...point,paragraph:3,history:[row]};
const requested=[];
globalThis.fetch=async path=>{
  requested.push(path);
  return {ok:true,text:async()=>read(path),json:async()=>JSON.parse(read(path))};
};
const scenes=[scene];
const load=blob=>importSave(exportSave(blob),scenes);
assert.deepEqual(await load(save),save);
assert.deepEqual(requested,["data/scenario/5000.json","data/scripts/root/5000.txt"]);
const data=new Map([[INPUT_KEY,JSON.stringify(defaultInputs)],["wa2.save.auto",JSON.stringify(save)]]);
Object.defineProperty(globalThis,"localStorage",{value:{
  getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k),
}});
const profile=JSON.parse(await backupProfile(scenes));
assert.deepEqual(profile.entries[INPUT_KEY],defaultInputs);
assert.deepEqual(profile.entries["wa2.save.auto"],save);
const preview=entries=>previewProfile(JSON.stringify({...profile,entries}),scenes);
await assert.rejects(preview({[INPUT_KEY]:{...defaultInputs,url:"https://example.invalid"}}));
for(const stop of [
  {...point,history:[]},{...point,paragraph:15},{...point,scene:"../bad"},
  {...point,route:{...point.route,stack:[{scene,idx:2,pick:1}]}},
  {...point,cursor:{kind:"line",token:1e6}},{...point,cursor:{kind:"movie",token:1}},
  {...point,sound:{bgm:{url:"https://example.invalid",vol:1,loop:true}}},
  {...point,extra:"untrusted"},{...point,bg:"../bad"},{...point,version:undefined},
  {...point,route:{...point.route,extra:1}},
]) {
  const corrupt={...save,history:[{...row,stop}]};
  await assert.rejects(load(corrupt));
  await assert.rejects(preview({"wa2.save.auto":corrupt}));
}
for(const change of [{text:"wrong"},{speaker:"forged"},{voice:"assets/audio/voice/root/v00999.ogg"}])
  await assert.rejects(load({...save,history:[{...row,...change}]}));
assert(!isSave({...save,history:Array(MAX_LINES+1).fill(row)}));
const points=new WeakMap();
const rows=unpackHistory(Array.from({length:210},()=>structuredClone(row)),points);
assert(!rows.some(r=>r.stop));
const decision={speaker:null,text:"▶ A"};
rows[12]=decision;
points.set(decision,{...point,paragraph:undefined,cursor:{kind:"choice",token:4}});
const packed=packHistory(rows,points,false);
assert.equal(packed.length,200);
assert.equal(packed.filter(h=>h.stop).length,MAX_LINES+1);
assert.equal(packed[2].stop.cursor.kind,"choice");
assert(!rows.some(r=>r.stop));
for(const line of rows.slice(-12))points.get(line).sprites=Object.fromEntries(
  Array.from({length:32},(_,i)=>["s"+i,"x".repeat(110)]));
const limited=packHistory(rows,points,false);
assert(limited.reduce((n,h)=>n+(h.stop?JSON.stringify(h.stop).length:0),0)<=MAX_UNITS);
assert(limited.filter(h=>h.stop).length<MAX_LINES);
assert.equal(limited[2].stop.cursor.kind,"choice");
console.log("Rewind: source paragraph, import rejection, profile / input preferences and bounded history passed");
