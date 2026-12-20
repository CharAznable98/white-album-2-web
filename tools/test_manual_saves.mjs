import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { newRoute } from "../src/engine/flow.ts";
import { DELETED_KEY, MANUAL_KEYS, NOTE_LENGTH, PAGE_COUNT, PAGE_SIZE, checkpoints, cursorAt, exportSave,
  hasAnySave, importSave, latestSave, readSave, writeSave } from "../src/engine/store.ts";
import { deleteSave, deletedSaves, matchesSlot, renameSave, restoreDeleted } from "../src/engine/manualSaves.ts";
import { backupProfile, previewProfile } from "../src/engine/profile.ts";

const data=new Map();
let blocked,denyDelete,full;
Object.defineProperty(globalThis,"localStorage",{value:{
  getItem:k=>data.get(k)??null,
  setItem:(k,v)=>{
    if(k===blocked || (full && v.includes('"stop":')))throw new DOMException("full","QuotaExceededError");
    data.set(k,v);
  },
  removeItem:k=>{if(k===denyDelete) throw new DOMException("blocked","SecurityError");data.delete(k)},
}});
const scene="2003",scenes=[scene];
const program=JSON.parse(readFileSync("public/data/scenario/2003.json"));
const indices=program.ops.flatMap((o,i)=>o.t==="line"?[i]:[]);
globalThis.fetch=async path=>{
  assert.equal(path,"data/scenario/2003.json");
  return {ok:true,json:async()=>program};
};
const stop=i=>({version:1,scene,idx:indices[i],scope:"root",at:new Date(i*1000+1000).toISOString(),label:"原文",
  route:newRoute(),cursor:cursorAt(program.ops[indices[i]]),speaker:4,sprites:{},bg:null,filter:null,
  camera:{x:0,y:-30,zoom:1,paused:true,pan:{x:10,y:30,frames:18}}});
const last=PAGE_COUNT*PAGE_SIZE-1;
assert(!hasAnySave());
assert.equal(MANUAL_KEYS[last],"wa2.save."+last);
for(const bad of [-1,.1,last+1,NaN,"auto"])assert(!writeSave(bad,stop(0)));
const legacy=stop(0);
delete legacy.version;
delete legacy.cursor;
delete legacy.camera;
data.set("wa2.save.0",JSON.stringify(legacy));
assert.deepEqual(readSave(0),legacy);
assert(hasAnySave());
const initial=await backupProfile(scenes);
assert(writeSave(last,stop(1)));
assert.deepEqual(latestSave(),stop(1));
const label="  第二周目 · 分支之前  ";
renameSave(last,stop(1),label);
const edited=readSave(last);
assert.equal(edited.at,stop(1).at);
assert.equal(edited.note,label.trim());
assert.equal(checkpoints().length,0);
assert.throws(()=>deleteSave(last,stop(1)));
assert.throws(()=>renameSave(last,edited,"z".repeat(NOTE_LENGTH+1)));
assert.deepEqual(await importSave(exportSave(edited),scenes),edited);
for (const bad of [{camera:{...edited.camera,paused:2}},{note:"line\nbreak"},{note:"z".repeat(NOTE_LENGTH+1)}])
  await assert.rejects(importSave(exportSave({...edited,...bad}),scenes));
assert(writeSave(last,stop(2)));
assert.deepEqual(checkpoints()[0],edited);
assert.equal(readSave(last).note,label.trim());
const saved=readSave(last);
blocked=MANUAL_KEYS[last];
assert(!writeSave(last,stop(3)));
assert.deepEqual(readSave(last),saved);
assert.deepEqual(checkpoints(),[edited]);
blocked=DELETED_KEY;
assert.throws(()=>deleteSave(last,saved));
assert.deepEqual(readSave(last),saved);
blocked=null;
denyDelete=MANUAL_KEYS[last];
assert.throws(()=>deleteSave(last,saved));
assert.deepEqual(deletedSaves(),[]);
assert.deepEqual(readSave(last),saved);
denyDelete=null;
deleteSave(last,saved);
const deleted=deletedSaves()[0];
assert.equal(readSave(last),null);
assert.deepEqual(deleted.save,saved);
blocked=MANUAL_KEYS[last];
assert.throws(()=>restoreDeleted(deleted));
assert.deepEqual(deletedSaves()[0],deleted);
blocked=null;
assert(writeSave(last,stop(3)));
const complete=await backupProfile(scenes);
const test=JSON.parse(complete);
for (const data of [{...deleted,slot:last+1},{...deleted,unknown:true},{...deleted,save:{...saved,bg:"../bad"}}]) {
  test.entries[DELETED_KEY]=[data];
  await assert.rejects(previewProfile(JSON.stringify(test),scenes));
}
const bad=JSON.parse(complete);
bad.entries["wa2.save."+(last+1)]=saved;
await assert.rejects(previewProfile(JSON.stringify(bad),scenes));
(await previewProfile(initial,scenes)).restore();
assert(matchesSlot(last,null));
assert.equal(deletedSaves().length,0);
const preview=await previewProfile(complete,scenes);
assert.equal(preview.deleted,1);
preview.restore();
assert.equal(restoreDeleted(deletedSaves()[0]),1);
assert.deepEqual(readSave(last),stop(3));
assert.deepEqual(readSave(1),saved);
assert.throws(()=>restoreDeleted(deleted));
renameSave(1,saved," ");
assert.equal(readSave(1).note,undefined);
for(let i=0;i<4;i++){
  const item={...stop(i),history:[{speaker:null,text:"句子",stop:stop(0)}]};
  assert(writeSave(7,item));
  full=true;
  deleteSave(7,item);
  full=false;
}
assert.equal(deletedSaves().length,3);
assert.equal(deletedSaves()[0].save.history[0].stop,undefined);
assert.equal(restoreDeleted(deletedSaves()[0]),7);
assert.equal(readSave(7).idx,indices[3]);
console.log("Manual saves: old slots, 60th slot, notes, paused camera, undo, bounded trash, stale edits, quota and profile passed");
