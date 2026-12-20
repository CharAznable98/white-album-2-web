/** Execute all five WSZ sites. The mock canvas has no image sources. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Runner } from "../src/engine/runner.ts";
import { Stage } from "../src/engine/stage.ts";
import { newRoute } from "../src/engine/flow.ts";
import { cursorAt, exportSave, importSave, isSave } from "../src/engine/store.ts";

const read=key=>JSON.parse(readFileSync("public/data/"+key+".json","utf8"));
const cases={"2001":1200,"2024":400,"2033":1750,"2503":400,"3003":900};
const found={};
const ms=frames=>frames*1000/60;
let now=100;
const ctx={fillRect(){},clearRect(){},drawImage(){},save(){},restore(){},canvas:{}};
const blank={bgs:{},sprites:{}};
globalThis.document={hidden:false,createElement(){return {getContext(){return ctx;}};}};
Object.defineProperty(globalThis,"performance",{value:{now:()=>now}});
for(const id of read("manifest").scripts.root) {
  const program=read("scenario/"+id);
  for(const [pc,records] of Object.entries(program.visuals??{})){
    if(!records.some(r=>r.ev==="waitCamera")) continue;
    assert(!found[id],"multiple barriers in "+id);
    const at=Number(pc),frames=cases[id];
    assert(frames);
    const source=Object.entries(program.visuals).reverse().find(([index,events])=>
      Number(index)<=at && events.some(r=>r.ev==="pan"));
    const start=Number(source[0]);
    assert.equal(source[1].find(r=>r.ev==="pan").frames,frames);
    found[id]=frames;
    const script=readFileSync("public/data/scripts/root/"+id+".txt","utf8");
    const runner=new Runner();
    const stage=new Stage();
    runner.load(id,script,program,newRoute(),start);
    const draw=()=>stage.draw(ctx,runner,blank,"root",true);
    const advance=duration=>{
      draw();
      while(duration>0) {
        const step=Math.min(100,duration);
        now+=step; duration-=step; draw();
      }
    };
    let elapsed=0;
    for(let i=0;i<40;i++){
      const step=runner.step(true);
      if(runner.idx===at && step.kind==="wait" && runner.waitingForCamera) {
        assert(Math.abs(step.ms-(ms(frames)-elapsed))<.01,id+" remaining time");
        break;
      }
      if(step.kind==="line"){
        advance(500);
        elapsed+=500;
        runner.afterLine();
      } else {
        assert.equal(step.kind,"wait");
        const moving=!!runner.camera.pan;
        advance(step.ms);
        // 2033 blocks on the picture before starting its 1750-frame pan.
        if(moving) elapsed+=step.ms;
      }
    }
    assert.equal(runner.waitingForCamera,true,id+" must wait");
    // A tap or natural completion commits the last camera frame, then the
    // separate fixed hold from the original 194 instruction still follows.
    const next=runner.step(true);
    assert.equal(next.kind,"wait");
    assert.equal(next.ms,ms(program.ops[at].rec.frames));
    const final=stage.snapshot(runner);
    assert.deepEqual([final.x,final.y],[runner.camera.pan.x,runner.camera.pan.y]);
    assert.equal(final.pan,undefined);
    assert.equal(runner.waitingForCamera,false);
    runner.load(id,script,program,newRoute(),start);
    for(let i=0;i<25 && runner.idx<=at;i++){
      const step=runner.step(false);
      assert.notEqual(step.kind,"wait");
      if(step.kind!=="line") break;
      runner.afterLine();
    }
    assert(runner.idx>at);
  }
}
assert.deepEqual(found,cases);

// A saved camera already contains the remaining duration. Its elapsed time
// starts at zero when restored. An already completed camera adds no wait.
for (const elapsed of [600,2500]) {
  const r=new Runner(), stage=new Stage();
  const p={entry:{0:0},ops:[{t:"line",token:1},{t:"line",token:2}],
           visuals:{1:[{ev:"waitCamera"}]}};
  r.load("test",",before,after",p,newRoute());
  r.camera={x:0,y:0,zoom:1,pan:{x:100,y:10,frames:120}};
  r.cameraMs=elapsed;
  const saved=stage.snapshot(r);
  r.load("test",",before,after",p,newRoute());
  r.camera=saved;
  r.restoreStop();
  assert.equal(r.step(true).text,"before");
  r.afterLine();
  if(elapsed<2000) assert.equal(r.step(true).ms,2000-elapsed);
  assert.equal(r.step(true).text,"after");
}
console.log("WSZ camera waits, intermediate dialogue, skip and restored motion passed",found);

const scriptFor=id=>readFileSync("public/data/scripts/root/"+id+".txt","utf8");
// StopSZR pauses seven in-flight pans. Two have explicit release calls and
// five end at a new plate. Run real ops with an identical mid-pan test pose.
for(const [id,at,release] of [
  ["2303",391,396],["3013",3344,3354],["2305",109,110],["2411",943,950],
  ["2513",1160,1180],["3210",223,227],["3210",1801,1815],
]) {
  const p=read("scenario/"+id), script=scriptFor(id);
  const r=new Runner(), stage=new Stage();
  r.load(id,script,p,newRoute(),at);
  r.camera={x:0,y:0,zoom:1.5,pan:{x:100,y:60,frames:2000}};
  r.cameraMs=5000;
  let step=r.step(true);
  const saved=stage.snapshot(r);
  const holdFrames=p.visuals[at].find(rec=>rec.ev==="pauseCamera").param;
  assert.deepEqual(saved,{x:15,y:9,zoom:1.5,paused:true,holdFrames,pan:{x:100,y:60,frames:1700}});
  if(id==="3013"){
    assert.equal(step.kind,"line");
    const blob={version:1,idx:r.idx,scene:id,scope:"root",label:"test",at:new Date().toISOString(),
      route:newRoute(),cursor:cursorAt(p.ops[r.idx]),speaker:r.speaker,bg:null,filter:null,
      sprites:{},positions:{},zoom:saved.zoom,offsetY:-saved.y,history:[],camera:saved};
    assert(isSave(blob));
    assert(!isSave({...blob,camera:{...saved,paused:1}}));
    for(const n of [-1,0,10001,NaN,Infinity,"20"])
      assert(!isSave({...blob,camera:{...saved,holdFrames:n}}));
    assert(!isSave({...blob,camera:{...saved,paused:false}}));
    // Old slots with no known release timer retain an indefinite hold.
    const legacy=structuredClone(blob);
    delete legacy.camera.holdFrames;
    const old=await importSave(exportSave(legacy),[id],new Map([[id,p]]));
    assert.deepEqual(old.camera,legacy.camera);
    assert.equal(r.tickCameraHold(1000/24),false);
    const mid=stage.snapshot(r);
    assert.equal(mid.holdFrames,holdFrames-2.5);
    const reloaded=await importSave(exportSave({...blob,camera:mid}),[id],new Map([[id,p]]));
    assert.deepEqual(reloaded.camera,mid);
    const loaded=new Runner();
    loaded.camera=reloaded.camera;
    assert(!loaded.tickCameraHold(ms(holdFrames-3)));
    assert(loaded.tickCameraHold(ms(.5)));
    assert(Math.abs(loaded.cameraMs-ms(1))<1e-5);
    const restored=await importSave(exportSave(blob),[id],new Map([[id,p]]));
    r.load(id,script,p,restored.route,restored.idx);
    r.camera=restored.camera;
    r.restoreStop();
    assert.deepEqual(r.step(true),step);
  }
  const timer=new Runner(),timerStage=new Stage();
  timer.camera=structuredClone(saved);
  timerStage.draw(ctx,timer,blank,"root",true,1000);
  assert(!timerStage.needsRedraw,"sleep until hold ends");
  assert(!timer.tickCameraHold(ms(holdFrames-1)));
  assert.equal(timer.camera.paused,true);
  assert.equal(timerStage.snapshot(timer).x,saved.x);
  assert(timer.tickCameraHold(ms(1)));
  assert(!timer.camera.paused && !timer.camera.holdFrames);
  timerStage.draw(ctx,timer,blank,"root",true,1000+ms(holdFrames));
  const moved=timerStage.snapshot(timer);
  assert(Math.abs(moved.pan.frames-1699)<1e-8,"resume pan on release tick");
  assert(timerStage.needsRedraw);
  for(let i=0;i<30 && r.camera.paused;i++){
    assert(r.idx<=release);
    stage.draw(ctx,r,blank,"root",true);
    now+=20000;
    stage.draw(ctx,r,blank,"root",true);
    assert.deepEqual(stage.snapshot(r),saved);
    if(step.kind==="line") r.afterLine();
    else assert.equal(step.kind,"wait");
    step=r.step(true);
  }
  assert(r.idx>=release && !r.camera.paused,id+" release");
  if(id==="2303" || id==="3013"){
    assert.equal(r.camera.x,saved.x);
    assert.deepEqual(r.camera.pan,saved.pan);
    if(id==="3013") assert.deepEqual(r.camera.scale,{zoom:2,frames:3000});
    stage.draw(ctx,r,blank,"root",true);
    now+=100;
    stage.draw(ctx,r,blank,"root",true);
    assert(stage.snapshot(r).x>saved.x);
  } else assert.notDeepEqual(r.camera.pan,saved.pan);
}
{
  const r=new Runner();
  r.load("test",",after",{entry:{0:0},ops:[{t:"line",token:1}],
    visuals:{0:[{ev:"pauseCamera",paused:true},{ev:"waitCamera"}]}},newRoute());
  r.camera={x:0,y:0,zoom:1,pan:{x:100,y:0,frames:120}};
  assert.equal(r.step(true).text,"after");
  assert.deepEqual(r.camera.pan,{x:100,y:0,frames:120});
}
// A timed hold and a WSZ are not paired in these scripts. Check that a
// synthetic caller waits once, including the hold before motion resumes.
for (const skip of [true,false]) {
  const r=new Runner();
  r.load("test",",after",{entry:{0:0},ops:[{t:"line",token:1}],
    visuals:{0:[{ev:"pauseCamera",paused:true,param:61},{ev:"waitCamera"}]}},newRoute());
  r.camera={x:0,y:0,zoom:1,pan:{x:100,y:0,frames:120}};
  assert.equal(r.step(true).ms,3000);
  if(!skip) assert(r.tickCameraHold(ms(61)));
  assert.equal(r.step(true).text,"after");
  assert(!r.camera.paused && !r.camera.holdFrames);
  assert.equal(new Stage().snapshot(r).x,100);
}
console.log("StopSZR countdown, save import, timed/explicit release and held WSZ passed");

// Feed every actual plate through both presentations. A standard operation
// consumes one PC. Prefixes suspend at the same PC and must not be repeated.
let held=0,parallel=0;
for(const id of read("manifest").scripts.root) {
  const p=read("scenario/"+id);
  for(const [at,op] of p.ops.entries()){
    for(const rec of [...(p.visuals?.[at]??[]),op.rec]){
      if(rec?.ev!=="img") continue;
      const r=new Runner(),line={t:"line",token:0};
      const program=rec===op.rec ? {ops:[op,line]} : {ops:[line],visuals:{0:[rec]}};
      r.load(id,"next",program,newRoute(),0);
      const step=r.step(true);
      if(rec.wait===false){
        assert.equal(step.kind,"line");
        parallel++;
      } else {
        assert.equal(step.plate,true,id+"/"+at);
        assert(Math.abs(step.ms-ms(rec.transition===-1 ? 1 : Math.max(1,rec.fade)))<.01,id+"/"+at);
        assert.equal(r.idx,Number(rec===op.rec),id+"/"+at);
        assert.equal(r.step(true).text,"next");
        held++;
      }
      assert.equal(r.transition.code,rec.transition);
      r.load(id,"next",program,newRoute(),0);
      assert.equal(r.step(false).text,"next");
    }
  }
}
assert.deepEqual([held,parallel],[6693,543]);
{
  const id="1008_030",r=new Runner();
  r.load(id,scriptFor(id),read("scenario/"+id),newRoute(),298);
  let step=r.step(true);
  const frames=[];
  while(step.plate){
    frames.push(Math.round(step.ms*.06));
    r.tick(step.ms);
    step=r.step(true);
  }
  assert.deepEqual(frames,[30,30]);
  assert.equal(step.kind,"line");
  r.tick(1000);
  r.afterLine();
  assert.deepEqual(r.step(true),{kind:"wait",sync:true,ms:5000});
}
for(const skip of [false,true]) {
  const r=new Runner(),id="3012";
  r.load(id,scriptFor(id),read("scenario/"+id),newRoute(),1373);
  const step=r.step(!skip,skip);
  const frames=skip ? 60 : 360;
  assert.equal(r.sounds.find(s=>s.ev==="seChEnd").fade,frames);
  assert.equal(r.transition.frames,frames);
  if(!skip) assert.equal(step.plate,true);
  else assert.equal(step.kind,"line");
}
console.log("Chained transition waits and absolute music deadlines passed",held);
