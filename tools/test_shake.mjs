/** Compare the presentation function with the native fixed-point update rules.
 * The companion verify_shake.py checks those rules against both local clients.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { shakeOffset } from "../src/engine/shake.ts";
import { Runner } from "../src/engine/runner.ts";
import { newRoute } from "../src/engine/flow.ts";

const frame=1000/60;
const read=name=>JSON.parse(readFileSync("public/data/"+name+".json","utf8"));
const cues=[];
for (const id of read("manifest").scripts.root.filter(s=>/^[1235]/.test(s))) {
  const p=read("scenario/"+id);
  const text=readFileSync("public/data/scripts/root/"+id+".txt","utf8");
  for(const [pc,op] of p.ops.entries()){
    const r=[...p.visuals?.[pc]??[],op.rec].find(rec=>rec?.ev==="shake");
    if(!r) continue;
    cues.push({id,...r});
    const runner=new Runner();
    runner.load(id,text,p,newRoute(),pc);
    let step=runner.step(true);
    if (step.close) step=runner.step(true); // WR precedes the cue in 3111.
    assert.equal(runner.shake?.flags,r.flags??0,id+" "+pc);
    assert.equal(runner.shake.amount,r.amount);
    if (r.wait===false) {
      assert.equal(step.kind,"line");
      runner.afterLine();
    } else {
      assert.deepEqual(step,{kind:"wait",ms:r.frames*1000/60,shake:true});
      const next=runner.step(true);
      if (id==="2002" && pc===236) assert.deepEqual(next,{kind:"wait",ms:500});
      // 3907 has three separate impacts with the very same parameters.
      if (id==="3907" && (pc===429 || pc===431)) {
        assert.equal(runner.idx,pc+3);
        assert.deepEqual(next,step);
        assert.equal(runner.sounds[0].id,9);
        if (pc===429) assert.deepEqual(runner.step(true),step);
        assert(runner.step(true).actor);
      }
    }
    assert(!runner.shake,id+" leftover shake at "+pc);
    runner.load(id,text,p,newRoute(),pc);
    const reduced=runner.step(false);
    assert(!reduced.shake && !runner.shake,id+" reduced motion at "+pc);
  }
}
assert.equal(cues.length,85);
assert.deepEqual(cues.filter(r=>r.wait===false).map(r=>r.id).sort(),["2013","2014","2031","2305","2501"]);
assert.deepEqual(cues.filter(r=>r.flags===256).map(r=>r.id),["2501"]);
assert.equal(cues.filter(r=>r.flags===512).length,5);
assert.equal(cues.filter(r=>r.wait!==false).reduce((sum,r)=>sum+r.frames,0),2210);

// Independent sequential random stream. Advance only on the alternating
// native tick, rather than recalculating the sample from elapsed time.
function randomStream(seed,previous) {
  let state=BigInt(seed);
  return function next(tick) {
    if(tick%2===0) return previous;
    let heading;
    do {
      state=(214013n*state+2531011n)&0xffffffffn;
      heading=Number(state>>16n)%8;
    } while(heading===previous);
    previous=heading;
    return heading;
  };
}

function sample(cue,tick,random) {
  if(tick>=cue.frames) return [0,0];
  let heading=cue.direction;
  let distance=cue.strength;
  if(cue.type===0){
    const phase=Math.floor(cue.amount*tick/8)%256;
    const table=Math.trunc(4096*Math.sin(phase*Math.PI/128));
    // The original performs two consecutive signed integer divisions.
    const partial=Math.trunc(table*distance/512);
    const pixels=Math.trunc(partial/8);
    distance=Math.trunc(pixels*(cue.frames-tick)/cue.frames);
  }else if(cue.type===1){
    distance*=Math.floor((tick%8)/4)*2-1;
  }else{
    assert.equal(cue.type,9);
    heading=random(tick);
  }
  const x=heading===0||heading===4?0:heading<4?-distance:distance;
  const y=heading===2||heading===6?0:heading<2||heading===7?distance:-distance;
  return [x||0,y||0];
}

let ticks=0;
for (const cue of cues) {
  const {id,type,direction,strength,frames,amount,flags=0}=cue;
  const seed=0x8abcdef0+ticks;
  const random=randomStream(seed,direction);
  const offset=(elapsed,layer)=>shakeOffset(type,direction,strength,frames,elapsed,amount,flags,seed,layer);
  for(let tick=1;tick<=frames;tick++){
    const want=sample(cue,tick,random);
    const time=(tick-1)*frame;
    assert.deepEqual(offset(time),want,id+" tick "+tick);
    for (const hz of [90,120,144]) {
      const request=Math.ceil((tick-1)*hz/60);
      assert.deepEqual(offset(request*1000/hz),want,id+" at "+hz+" Hz");
    }
    assert.deepEqual(offset(time,"stage"),flags===256?[0,0]:want);
    assert.deepEqual(offset(time,"message"),flags===0?[0,0]:want);
    ticks++;
  }
  assert.deepEqual(offset(frames*frame),[0,0]);
  assert.deepEqual(offset(-frame),[0,0]);
}
assert.equal(ticks,2390);
assert.deepEqual(shakeOffset(0,2,30,60,0,180),[-14,0]);
assert.deepEqual(shakeOffset(0,2,30,60,frame*5,180),[4,0]);
assert.deepEqual(shakeOffset(1,0,16,30,0),[0,-16]);
assert.deepEqual(shakeOffset(1,6,16,30,frame*3),[16,0]);
assert.deepEqual(shakeOffset(9,2,32,30,0,32,0,1),[-32,32]);
assert.deepEqual(shakeOffset(9,2,32,30,frame*2,32,0,1),[-32,-32]);
console.log("Shake: 85 cues and 2390 ticks at 60/90/120/144 Hz, stage/message layers and seeded direction changes passed");
