import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Runner} from "../src/engine/runner.ts";
import {newRoute} from "../src/engine/flow.ts";
import {cursorAt,resumeIndex} from "../src/engine/store.ts";

const read=name=>readFileSync("public/data/"+name,"utf8");
const program=id=>JSON.parse(read("scenario/"+id+".json"));
let migrated=0, recovered=0;
for (const id of ["1008","1008_030","2001"]) {
  const p=program(id);
  let old=0;
  for(const [i,op] of p.ops.entries()) {
    if(p.inserted.includes(i)){
      if(op.t==="line") recovered++;
      continue;
    }
    const cursor=cursorAt(op);
    if(cursor) {
      assert.equal(resumeIndex({idx:old},p),i,id+" legacy save");
      assert.equal(resumeIndex({idx:old,cursor},p),i,id+" token save");
      assert.equal(resumeIndex({idx:i,cursor},p),i,id+" current save");
      migrated++;
    }
    old++;
  }
  // Exercise actual jumps through the old animation loops, including 2001.
  const r=new Runner(), seen=[];
  r.load(id,read("scripts/root/"+id+".txt"),p,newRoute(),p.inserted[0]-1);
  for(let n=0;n<p.ops.length && r.idx<=p.inserted.at(-1);n++){
    const step=r.step();
    if(step.kind!=="line") break;
    if(p.inserted.includes(r.idx)) seen.push(r.idx);
    r.afterLine();
  }
  assert.deepEqual(seen,p.inserted.filter(i=>p.ops[i].t==="line"));
}
assert.equal(recovered,22);
const r=new Runner(), p=program("1008");
const index=p.ops.findIndex(op=>op.t==="line" && op.token===402);
const script=read("scripts/root/1008.txt");
r.load("1008",script,p,newRoute(),index-1);
assert.deepEqual(r.step(true),{kind:"wait",ms:3000,plate:true});
r.tick(3000);
assert.deepEqual(r.step(true),{kind:"wait",ms:7000,sync:true});
assert.equal(r.step(true).kind,"line");
r.tick(2000);
r.afterLine();
assert.deepEqual(r.step(true),{kind:"wait",ms:850,sync:true});
assert.equal(r.step(true).kind,"line");
r.tick(6000);
r.afterLine();
assert.equal(r.step(true).kind,"line");
r.load("1008",script,p,newRoute(),index);
r.restoreStop(12000);
assert.equal(r.step(true).kind,"line");
r.afterLine();
assert.equal(r.step(true).ms,850);
r.load("1008",script,p,newRoute(),index);
r.restoreStop();
assert.equal(r.step(true).kind,"line");
r.afterLine();
assert.equal(r.step(true).kind,"line");
console.log("Music clock, resume, restored lines and stable positions", {migrated,recovered});
