import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Runner} from "../src/engine/runner.ts";
import {newRoute} from "../src/engine/flow.ts";
import {finishReading} from "../src/engine/reading.ts";
import {audio} from "../src/engine/audio.ts";
import {playEvents,captureSound} from "../src/engine/sound.ts";
import {assetScope} from "../src/engine/manifest.ts";
import {upcomingScene} from "../src/engine/lookahead.ts";
const read=file=>JSON.parse(readFileSync("public/data/"+file+".json"));
const manifest=read("manifest"), runner=new Runner();
Object.defineProperty(globalThis,"localStorage",{value:{getItem:()=>null,setItem:()=>{}}});
const counts={clock:0,voice:0,hold:0};
const timedCards=[];
for(const scene of manifest.scripts.root){
  const p=read("scenario/"+scene);
  if(!p.demoLines) continue;
  runner.load(scene,"",p,newRoute());
  for(const i of p.demoLines){
    runner.idx=i;
    assert.equal(p.ops[i].t,"line");
    const target=p.deadlines?.[i];
    runner.clockMs=undefined;
    if(target!==undefined){
      assert.equal(runner.pacing,undefined);
      runner.clockMs=target-1;
      assert(!runner.demoReady(1000,false));
      runner.tick(1);
      assert(runner.demoReady(1000,true));
    } else if(runner.pacing==="voice"){
      assert(!runner.demoReady(1000,true));
      assert(runner.demoReady(1000,false));
    } else {
      assert.equal(runner.pacing,"hold");
      const duration=p.ops[i+1].rec.frames*1000/60;
      assert(!runner.demoReady(duration-1,false));
      assert(runner.demoReady(duration,false));
    }
    assert(!runner.demoReady(799,false));
    if (runner.chapterCard!==undefined && upcomingScene(runner))
      timedCards.push([scene,i,runner.chapterCard,upcomingScene(runner).scene]);
    counts[runner.pacing]++;
    const hold=runner.pacing==="hold";
    finishReading(runner,true);
    assert.equal(runner.idx,i+(hold?2:1));
    runner.idx=i;
    finishReading(runner);
    assert.equal(runner.idx,i+1);
  }
}
assert.deepEqual(counts,{clock:187,voice:13,hold:2});
assert.deepEqual(timedCards,[["1003",1178,100,"1004"]]);
runner.load("1007","",read("scenario/1007"),newRoute(),4598);
assert.equal(upcomingScene(runner).scene,"1008");
assert.equal(runner.chapterCard,undefined,"ordinary dialogue must not predict a card");
const calls=[],state={};
for(const method of ["playSe","prepareSe","playTogether","level"])
  audio[method]=(...args)=>calls.push([method,...args]);
const run=(scene,first,last)=>playEvents(manifest,assetScope(manifest,scene),state,
  read("scenario/"+scene).ops.slice(first,last+1).map(o=>o.rec),false);
run("1002",319,320);
assert.deepEqual(Object.keys(state),[]);
run("1002",321,322);
assert.deepEqual(calls.map(c=>c[0]),["prepareSe","prepareSe","playTogether"]);
assert.deepEqual(calls[2][1].map(c=>[c.url,c.ch]),calls.slice(0,2).map(c=>c.slice(1)));
assert.deepEqual(calls[2][1].map(c=>c.vol),[0,1]);
run("1008",749,749);
assert(!state.se2.loop && state.se2.url.endsWith("se00826.ogg"));
audio.position=k=>k==="se2"?{part:0,seconds:111.25}:undefined;
assert.equal(captureSound(state).se2.position.seconds,111.25);
audio.position=()=>undefined;
assert(!captureSound(state).se2);
playEvents(manifest,"root",state,[{ev:"voiceVol",vol:51,ch:2,fade:60}],false);
assert.deepEqual(calls.at(-1),["level","voice2",.2,1000]);
console.log("Timed dialogue, voice holds, grouped SE and concert resume passed",counts);
