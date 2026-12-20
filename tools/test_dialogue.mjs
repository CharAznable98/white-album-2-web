import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {dialogue,RevealClock} from "../src/engine/text.ts";
import {finishReading,hasRead} from "../src/engine/reading.ts";

const data=new Map();
Object.defineProperty(globalThis,"localStorage",{value:{
  getItem:key=>data.get(key)??null,
  setItem:(key,value)=>data.set(key,value)
}});
const runner={scene:"1002",events:[3,4,5,900].map(token=>({t:"line",token})),idx:0,afterLine(){this.idx++}};
assert(!hasRead(runner));
finishReading(runner);
assert(!hasRead(runner));
runner.idx=3;
finishReading(runner);
runner.idx=0;
assert(hasRead(runner));
runner.scene="1003";
assert(!hasRead(runner));

const example=dialogue("<F16甲<R乙|丙>><W60>\n丁");
assert.equal(example.text,"甲乙（丙）\n丁");
assert.equal(example.runs[1].ruby,"丙");
assert.equal(example.runs[1].size,16);
const timer=new RevealClock(example.beats);
let pos=timer.tick(0,.75,10);
assert.equal(pos,5);
assert.equal(timer.tick(pos,.5,10),5);
assert.equal(timer.tick(pos,.5,10),7.5);
const read=path=>readFileSync("public/data/"+path,"utf8");
const counts={line:0,breaks:0,ruby:0,beats:0};
for(const scene of JSON.parse(read("manifest.json")).scripts.root.filter(s=>/^[1235]/.test(s))){
  const {ops}=JSON.parse(read("scenario/"+scene+".json"));
  for(const scope of ["root","root_jp"]){
    const tokens=read("scripts/"+scope+"/"+scene+".txt").split(",");
    for(const op of ops) if(op.t==="line"){
      const d=dialogue(tokens[op.token]);
      counts.line++;
      if (d.text.includes("\n")) counts.breaks++;
      let last=0;
      for(const run of d.runs){
        assert(run.start>=last && run.end<=d.text.length && run.end>run.start);
        if(run.ruby){
          counts.ruby++;
          assert(d.text.slice(run.start,run.end).endsWith("（"+run.ruby+"）"));
        }
        last=run.end;
      }
      counts.beats+=d.beats.length;
      for(const beat of d.beats) assert(beat.at<=d.text.length && beat.frames>=0);
    }
  }
}
assert.equal(counts.line,142270);
assert(counts.ruby>=163 && counts.beats>=915 && counts.breaks>30000);
console.log("Dialogue layout, pauses and read protection",counts);
