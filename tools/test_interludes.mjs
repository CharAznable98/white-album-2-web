import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {Runner} from "../src/engine/runner.ts";
import {interludeAssets,interludePlan,logoPose} from "../src/engine/interludeScript.ts";
import {newRoute} from "../src/engine/flow.ts";
import {assetScope,bgUrl,soundUrl} from "../src/engine/manifest.ts";
const read = path=>readFileSync("public/data/"+path,"utf8");
const manifest=JSON.parse(read("manifest.json"));
let pauses=0, cards=0, prefixes=0;
for(const scene of manifest.scripts.root){
  const program=JSON.parse(read("scenario/"+scene+".json"));
  for(const [idx,call] of Object.entries(program.interludes??{})){
    const r=new Runner(), scope=assetScope(manifest,scene);
    r.load(scene,read("scripts/root/"+scene+".txt"),program,newRoute(),Number(idx));
    const plain=new Runner();
    plain.load(scene,r.tokens.join(","),{...program,interludes:{}},newRoute(),Number(idx));
    // Five prefixes share a PC with the CATCH2/3 call. Their immediate
    // predecessors are verified from LSCR in verify_interludes.py.
    const key=scene+"/"+idx;
    const fade={"2312/1972":120,"2513/2364":150,"3905/1560":120}[key];
    if (key==="2001/1209") r.layers[0]={name:"lid"};
    if (key==="2010/659") r.exposure=0;
    let step=r.step(true);
    if (key==="2010/659") {
      prefixes++;
      assert.deepEqual(step,plain.step(true),"FB(0,128) must precede CATCH2");
      assert.equal(r.exposure,128);
      assert.equal(step.ms,1000/60);
      assert.deepEqual(r.pendingInterlude,call);
      step=r.step(true);
    } else if (key==="2001/1209") {
      prefixes++;
      assert.equal(r.layers[0],undefined,"stale blink during CATCH2");
    } else if (fade) {
      prefixes++;
      assert.deepEqual(r.sounds,[{ev:"voiceStop",fade,ch:0}],key+" delayed fade");
    }
    assert.equal(step.kind,"wait");
    assert.equal(r.pendingInterlude,undefined);
    if(call.script==="catch"){
      assert.equal(step.card,call.label);
      const plan=interludePlan(step.card);
      assert.equal(plan.sound,call.label<100 ? 9800 : 9801);
      assert(soundUrl(manifest,scope,plan.sound));
      assert(!r.sounds.some(s=>s.ev==="seCh" && s.id===plan.sound),"sound before image decode");
      assert.equal(step.ms,plan.frames*1000/60);
      for(const name of interludeAssets(step.card)){
        const url=bgUrl(manifest,scope,name);
        assert(url);
        const png=readFileSync("public/"+url);
        if(name.startsWith("catch_") && name.length>7) assert.equal(png.readUInt32BE(16),512);
      }
      cards++;
    } else {
      assert.equal(step.ms,61*1000/60);
      pauses++;
    }
    assert.deepEqual(r.step(true),plain.step(true),"call failed to resume "+scene+"/"+idx);
    assert.equal(r.idx,plain.idx);
    if (fade) assert(!r.sounds.some(r=>r.ev==="voiceStop"),key+" replayed audio");
  }
}
assert.equal(pauses,175);
assert.equal(cards,44);
assert.equal(prefixes,5);
// Exercise an actual saved stop just before a blink ends. The saved
// picture has the lid, but the CATCH2 wait and following date must not.
{
  const r=new Runner(),p=JSON.parse(read("scenario/2001.json"));
  r.load("2001",read("scripts/root/2001.txt"),p,newRoute(),1207);
  r.restoreStop();
  assert.equal(r.step(true).kind,"line");
  assert(r.layers[0]);
  r.afterLine();
  for (const frames of [0,120,61]) {
    const s=r.step(true);
    assert.equal(s.kind,"wait");
    assert.equal(s.ms,frames*1000/60);
    assert.equal(!!r.layers[0],frames!==61);
  }
  assert.equal(r.pendingCal,null);
  const date=r.step(true);
  assert(date.calendar?.d===25 && date.ms===181*1000/60);
  const next=r.step(true);
  assert(next.plate && next.ms===1500);
}
// Simulate entering skip during or before CATCH, then returning to
// normal speed and restoring the stop at the same PC.
for (const [id,pc] of [["2001",1209],["2010",659],["2312",1972],["2513",2364],["3905",1560]]) {
  const program=JSON.parse(read("scenario/"+id+".json"));
  const p={entry:{0:0},ops:[{t:"line",token:1},{t:"line",token:2}],
    interludes:{0:program.interludes[pc]},visuals:{0:program.visuals?.[pc]??[]},
    audioBefore:{0:program.audioBefore?.[pc]??[]}};
  for(const skip of ["initial","child","none"]) {
    const r=new Runner();
    r.load(id,",stop,next",p,newRoute());
    let voices=0;
    const step=present=>{
      const s=r.step(present);
      voices+=r.sounds.filter(r=>r.ev==="voiceStop").length;
      return s;
    };
    if (skip!=="initial") {
      if(id==="2010") assert.equal(step(true).ms,1000/60);
      assert.equal(step(true).ms,61*1000/60);
    }
    assert.equal(step(skip==="none").text,"stop");
    assert.equal(voices,p.audioBefore[0].length);
    r.load(id,",stop,next",p,newRoute());
    r.restoreStop(undefined,undefined,95);
    assert.equal(step(true).text,"stop");
    assert.equal(voices,p.audioBefore[0].length,"no voice fade on restore");
    assert.equal(r.exposure,95,"no FB reset on restore");
    r.afterLine();
    assert.equal(step(true).text,"next");
  }
}
// The silence before a chapter card and the first two fades of the next
// chapter are separate scripted waits. Count each once, including WR.
for(const [from,pc,to,line,expected] of [
  ["1007",4598,"1008",8,[0,120,766,1,30]],
  ["1001",null,"1002",16,[766,1,60,480,60]]
]) {
  const r=new Runner(),frames=[];
  const load=(id,index)=>r.load(id,read("scripts/root/"+id+".txt"),
    JSON.parse(read("scenario/"+id+".json")),newRoute(),index);
  load(from,pc??137);
  if(pc!==null) {
    assert.equal(r.step(true).kind,"line");
    r.afterLine();
  }
  for(let guard=0;guard<15;guard++) {
    const s=r.step(true);
    if(s.kind==="line") break;
    if(s.kind==="goto") {
      assert.equal(s.target,to);
      load(to);
    } else {
      assert.equal(s.kind,"wait");
      frames.push(Math.round(s.ms*.06));
    }
  }
  assert.equal(r.scene,to);
  assert.equal(r.idx,line);
  assert.deepEqual(frames,expected);
}
for(const [label,frames] of [[0,766],[1,766],[100,630],[101,780],[102,635]]) {
  const p=interludePlan(label);
  assert.equal(p.frames,frames);
  assert.equal(p.soundAt,label<100 ? 4 : 11);
  if (p.kind==="logo") {
    assert.deepEqual([p.timerAt,p.fadeAt,p.clearAt],[67,397,639]);
    assert.deepEqual(interludeAssets(label),["catch_H","catch_V","catch_WA2","catch_IC","weather"]);
  } else {
    const extra=label===102 ? 5 : 0;
    assert.deepEqual([p.wipeAt,p.wipeFrames,p.fadeAt],[162+extra,135,358+extra]);
    assert.deepEqual(interludeAssets(label),["b106002","B980100","f0078",...(extra?["weather"]:[])]);
  }
}
for(const ms of [0,17,500,999,1000,1249,2500,4500,4501,5000,5499,5500]){
  const {alpha,x,y,a,b}=logoPose(ms);
  assert.equal(x,Math.max(0,800-Math.trunc(800*ms/2500)));
  assert.equal(y,Math.max(0,720-Math.trunc(720*ms/2500)));
  assert.equal(alpha*255,ms<1000 ? Math.trunc(ms*255/1000) : ms<=4500 ? 255 : 255-Math.trunc((ms-4500)*255/1000));
  assert(Math.abs(a+b-2)<1e-6);
}
for(const present of [true,false]){
  const r=new Runner(), scene="1001";
  r.load(scene,read("scripts/root/1001.txt"),JSON.parse(read("scenario/1001.json")),newRoute(),137);
  r.bgStems=["b990000"];
  const step=r.step(present);
  assert.equal(step.kind,present ? "wait" : "goto");
  assert.equal(r.bgStems,null);
}
console.log("Interludes", {cards,pauses});
