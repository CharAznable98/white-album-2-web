import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Runner} from "../src/engine/runner.ts";
import {newRoute} from "../src/engine/flow.ts";

const read=path=>JSON.parse(readFileSync("public/data/"+path,"utf8"));
const black={}, counts={flash:0,exposure:0,waitSe:0};
for (const scene of read("manifest.json").scripts.root) {
  const program=read("scenario/"+scene+".json");
  let value=128;
  for (const [pc,op] of program.ops.entries()) {
    for(const cue of program.audioBefore?.[pc]??[]) if(cue.ev==="waitSe") counts.waitSe++;
    for(const cue of program.visuals?.[pc]??[]) {
      if(cue.ev==="exposure"){counts.exposure++;value=cue.value;}
      if(cue.ev==="flash"){counts.flash++;value=128;}
    }
    if(op.t==="line"){
      assert.notEqual(value,255,"Persistent white before "+scene+"/"+pc);
      if(value===0) black[scene]=(black[scene]??0)+1;
    }
  }
}
assert.deepEqual(black,{2019:2});
assert.deepEqual(counts,{flash:178,exposure:352,waitSe:1769});
for (const [id,stops] of Object.entries({
  2402:[[4722,106],[4725,85],[4728,64],[4731,42],[4734,21]],
  2516:[[2346,109],[2348,91],[2350,73],[2352,54],[2354,36],[2356,18]],
  2019:[[174,0],[1523,0]]
})) {
  const program=read("scenario/"+id+".json");
  const text=readFileSync("public/data/scripts/root/"+id+".txt","utf8");
  for (const [pc,level] of stops) for(const saved of id==="2019"?[0]:[0,undefined,level]) {
    const r=new Runner();
    r.load(id,text,program,newRoute(),pc);
    r.restoreStop(undefined,undefined,saved);
    assert.equal(r.step(true).kind,"line");
    assert.deepEqual(r.light(true),[level,level,level],id+" PC "+pc);
  }
}
const flash={ev:"flash",rgb:[255,255,255],attack:0,frames:15};
// Compare interrupted play with the uninterrupted runner. Old saves lack
// exposure entirely, including within long holds and after a plate clear.
const countsByScene={};
for (const id of ["2010","2019","2402","2516","3109"]) {
  const program=read("scenario/"+id+".json");
  const text=readFileSync("public/data/scripts/root/"+id+".txt","utf8");
  const normal=new Runner();
  normal.load(id,text,program,newRoute());
  for (;;) {
    const step=normal.step();
    if (step.kind==="movie") { normal.afterMovie(); continue; }
    if (step.kind!=="line") break;
    if (normal.exposure!==128) countsByScene[id]=(countsByScene[id]??0)+1;
    const resumed=new Runner();
    resumed.load(id,text,program,newRoute(),normal.idx);
    resumed.restoreStop();
    assert.equal(resumed.step(true).kind,"line");
    assert.equal(resumed.exposure,normal.exposure,id+" PC "+normal.idx+" legacy");
    normal.afterLine();
  }
}
assert.deepEqual(countsByScene,{2010:27,2019:2,2402:5,2516:6,3109:2});
const line={t:"line",token:1};
const dim={ev:"exposure",frames:30,value:64};
function resume({ops=[line,line,line],entry={0:0},visuals={1:[dim]},interludes},saved) {
  const r=new Runner();
  r.load("test",",test",{ops,entry,visuals,interludes},newRoute(),2);
  r.restoreStop(undefined,undefined,saved);
  return r.exposure;
}
assert.equal(resume({}),64);
for(const value of [0,90,128,255]) assert.equal(resume({},value),value);
assert.equal(resume({ops:[{t:"branch",to:2,test:1},line,line]}),128);
assert.equal(resume({ops:[line,{t:"call",scene:"test2",label:0},line]}),128);
assert.equal(resume({entry:{0:0,10:2}}),128);
assert.equal(resume({interludes:{2:{script:"catch",label:0}}}),128);
assert.equal(resume({visuals:{1:[dim,flash]}}),128);
assert.equal(resume({visuals:{1:[flash,dim]}}),64);
console.log("Legacy holds, neutral stops, branches and explicit overrides passed",countsByScene);
for(const present of [true,false]){
  const runner=new Runner();
  runner.load("test",",test",{
    ops:[{t:"line",token:1}],entry:{0:0},
    audioBefore:{0:[{ev:"waitSe",ch:3},{ev:"seVol",ch:3,vol:80}]},
    visuals:{0:[flash,flash,{ev:"exposure",value:255,frames:0},{...flash,frames:120}]}
  },newRoute());
  if(present) {
    assert.equal(runner.step(true).se,3);
    for(const [i,frames] of [17,17,1,122].entries()){
      const ms=frames*1000/60;
      assert.deepEqual(runner.step(true),{kind:"wait",ms});
      assert.equal(runner.sounds.length,i===0?1:0);
      assert.equal(runner.tint(true).alpha,1);
      runner.elapsed=ms/2;
      const half=[187,187,255,190][i];
      assert.deepEqual(runner.light(true),[half,half,half]);
      assert.deepEqual(runner.light(false),i===2 ? [255,255,255] : [128,128,128]);
    }
  }
  assert.equal(runner.step(present).kind,"line");
  assert.equal(runner.tint(true),null);
  assert.equal(runner.sounds.length,present?0:1);
}
console.log("Exposure and SE barriers",counts,black);
