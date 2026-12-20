import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Runner } from "../src/engine/runner.ts";
import { Stage } from "../src/engine/stage.ts";
import { WeatherParticles } from "../src/engine/weatherParticles.ts";
import { newRoute } from "../src/engine/flow.ts";

// Record the composited order, including writes to offscreen backing plates.
// Use mock art for the scene and actor, actual atlas metadata for rain.
const manifest=JSON.parse(readFileSync("public/data/manifest.json"));
manifest.bgs.root.push("old","new");
manifest.sprites.root.push("actor");
let now=1000,seed=30;
globalThis.performance={now:()=>now};
Math.random=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/2**32);
globalThis.Image=class {
  set src(url) {
    this.name=decodeURIComponent(url.split("/").pop().slice(0,-4));
    this.complete=true;
    this.naturalWidth=1280;
    this.naturalHeight=720;
  }
};
function canvas() {
  const stack=[];
  const surface={records:[],getContext:()=>ctx};
  const ctx={
    canvas:surface,globalAlpha:1,
    globalCompositeOperation:"source-over",
    save(){ stack.push([this.globalAlpha,this.globalCompositeOperation]); },
    restore(){ [this.globalAlpha,this.globalCompositeOperation]=stack.pop(); },
    translate(){},scale(){}, // the steam atlas is scaled around its anchor
    // F/FB light changes preserve the underlying layer identities.
    fillRect(){ if(this.globalCompositeOperation==="source-over") surface.records=[]; },
    clearRect(){ surface.records=[]; },
    drawImage(image,...args) {
      if (image.records) {
        for (const item of image.records)
          surface.records.push({...item,alpha:this.globalAlpha*item.alpha});
      } else surface.records.push({name:image.name,args,alpha:this.globalAlpha});
    }
  };
  return surface;
}
globalThis.document={hidden:false,createElement:canvas};
// Completed story plates update gallery progress. Isolate those records
// in memory, even when Node has a persistent Web Storage file configured.
const shelf=new Map();
Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{
  getItem:key=>shelf.get(key)??null,
  setItem:(key,value)=>shelf.set(key,value)
}});

const img=(name,sprClear=true,fade=12)=>({ev:"img",stems:[name],sprClear,fade});
const actor={ev:"spr",prefix:"a",file:"actor.tga",slot:1,show:true};
const snow={ev:"weather",set:true,kind:3,sx:5,sy:10,count:128,mode:0,layer:2,filled:true};
const stop={ev:"weatherStop"};
const rain={...snow,kind:0};
const named=(rows,name)=>rows.filter(row=>row.name===name);
const flakes=rows=>named(rows,"weather");

function setup(...commands) {
  const stage=new Stage(), runner=new Runner();
  const ops=commands.flatMap(items=>[
    ...items.map(rec=>({t:"effect",rec})),{t:"line",token:1}
  ]);
  runner.load("test",",test",{entry:{0:0},ops},newRoute());
  // One program stop per test checkpoint. Runner.step(false) fast-forwards
  // blocking waits. Stage still reads each image's native fade duration.
  function next() {
    assert.equal(runner.step().kind,"line");
    runner.idx++;
  }
  let first=true;
  function draw(ticks=1,animated=true) {
    now+=ticks*1000/60;
    if (first) {
      // Begin from a fully presented plate, as after skipping its intro.
      stage.draw(canvas().getContext("2d"),runner,manifest,"root",animated);
      stage.finishTransition();
      first=false;
    }
    const surface=canvas();
    stage.draw(surface.getContext("2d"),runner,manifest,"root",animated);
    return surface.records;
  }
  next();
  return {next,draw,stage,runner};
}

for(const weather of [snow,rain]) {
  const before=now,initialSeed=seed;
  function rate(hz) {
    seed=42;
    now=before;
    const {draw}=setup([img("old"),weather]);
    draw(0);
    let frame;
    for(let i=0;i<hz;i++) frame=draw(60/hz);
    return frame;
  }
  const expected=rate(60);
  for(const hz of [10,12,15,30,90,120,144]) assert.deepEqual(rate(hz),expected,"stage at "+hz+"Hz");
  now=before;
  seed=initialSeed;
}
for (const [kind,prefix] of [[3,"weather"],[1,"sakura"]]) {
  const {draw,next,runner,stage}=setup(
    [img("old"),actor,{...snow,kind}],
    [{ev:"weather",set:false,sx:-1000,sy:-1000,count:-1000,mode:1}],
    [{...snow,kind,filled:false}],
    [{...snow,kind}], [stop]
  );
  const first=draw();
  const split=rows=>{
    const i=rows.findIndex(r=>r.name==="actor");
    assert(i>0 && rows[0].name==="old");
    const isParticle=r=>r.name.startsWith(prefix);
    const rear=rows.slice(1,i), front=rows.slice(i+1);
    assert(rear.length && rear.every(isParticle));
    assert(front.length && front.every(isParticle));
    return [rear,front];
  };
  const [a,b]=split(first),[c,d]=split(draw(4));
  assert.notDeepEqual(c,a,"rear particles froze on cached background");
  assert.notDeepEqual(d,b,"front particles froze on cached background");
  const initial=runner.weather;
  next();
  assert.equal(runner.weather,initial);
  const promoted=draw(0);
  assert.deepEqual(promoted.slice(0,2).map(r=>r.name),["old","actor"]);
  assert.equal(promoted.length,c.length+d.length+2,"ChangeWeather must retain the field");
  next();
  assert.notEqual(runner.weather,initial);
  assert.deepEqual(draw().map(r=>r.name),["old","actor"],"same-kind restart left old particles");
  next();
  split(draw());
  next();
  assert.deepEqual(draw().map(r=>r.name),["old","actor"]);
  assert.equal(stage.needsRedraw,false);
}

// A local field sticks to the outgoing plate. The destination is opaque
// after the crossfade with neither old particles nor the old actor.
{
  const {draw,next,stage,runner}=setup([img("old"),actor,snow],[img("new")]);
  const a=draw();
  assert(flakes(a).length>0);
  next();
  assert.equal(runner.weather.enabled,false);
  draw();
  const half=draw(6);
  assert.equal(stage.fading,true);
  assert.equal(named(half,"new")[0].alpha,127/255);
  assert(flakes(half).length,"snow disappeared at the start of the wipe");
  assert.notDeepEqual(flakes(half),flakes(a),"outgoing snow froze during the wipe");
  assert.deepEqual(draw(7).map(r=>r.name),["new"]);
  assert.equal(stage.needsRedraw,false);
}

for (const persistent of [false,true]) {
  const {draw,next,runner}=setup(
    [img("old"),actor,{...snow,mode:Number(persistent)}],
    [img("new",persistent)]
  );
  const a=flakes(draw());
  next();
  assert(runner.weather.enabled);
  draw();
  const target=draw(13);
  assert.equal(named(target,"actor").length,persistent?0:1);
  assert(flakes(target).length);
  assert.notDeepEqual(flakes(target),a);
}

// The native snow renderer writes a single simulation tick into both
// retained targets (0x408b65..0x408c30 and 0x408f15..0x408f26). When
// actor C replaces an expression, the old and new actors must occlude
// exactly the same far flakes. Include an empty side for entry and exit.
for (const [scene,weather,before,after] of [
  ["2019",210,208,226],["2411",3038,null,3041],["2411",3097,3106,3110],
  ["2322",117,null,122],["2322",117,122,133]
]) {
  const {ops,visuals}=JSON.parse(readFileSync("public/data/scenario/"+scene+".json"));
  const castAt=i=>[...(visuals?.[i]??[]),ops[i].rec].find(rec=>rec?.ev==="spr");
  const cue=castAt(after), initial=before===null?[]:[castAt(before)];
  const label=scene+" PC"+after;
  let controlSeed=seed=42;
  const control=new WeatherParticles(()=>((controlSeed=(Math.imul(1664525,controlSeed)+1013904223)>>>0)/2**32));
  const {draw,next,runner,stage}=setup([img("old"),...initial,ops[weather].rec],[cue]);
  const reference=ticks=>{
    const back=canvas(),front=canvas();
    control.draw(back.getContext("2d"),runner.weather,ticks,manifest,"root","back");
    control.draw(front.getContext("2d"),runner.weather,ticks,manifest,"root","front");
    return [back.records,front.records];
  };
  draw(0);
  reference(0);
  next();
  for (let tick=0;tick<cue.fade;tick+=.5) {
    const dt=tick===0?0:.5;
    const rows=draw(dt);
    const [back,front]=reference(dt);
    assert(stage.fading && back.length && front.length,label);
    const boundary=rows.findIndex((r,i)=>i>0 && r.name==="old");
    assert(boundary>0,label+" needs two targets");
    assert.equal(rows[boundary].alpha,Math.floor(tick*255/cue.fade)/255);
    const layer=(actor,opacity)=>[
      {name:"old",args:rows[0].args,alpha:1},...back,
      ...(actor?[{name:actor.file.slice(0,-4),args:[0,0],alpha:1}]:[])
    ].map(r=>({...r,alpha:r.alpha*opacity}));
    assert.deepEqual(rows.slice(0,boundary),layer(initial[0],1),label+" old plate at "+tick);
    assert.deepEqual(rows.slice(boundary),[...layer(cue.show?cue:null,rows[boundary].alpha),...front],
      label+" new plate at "+tick);
  }
  const final=draw(.5),[rear,near]=reference(.5);
  assert.equal(stage.fading,false);
  assert.deepEqual(final.filter(r=>/^(weather|sakura)/.test(r.name)),[...rear,...near],label+" end");
  // Skip the fade on the following tick. The old closure must not paint
  // its actor again after the two buffers have exchanged roles.
  const skip=setup([img("old"),...initial,ops[weather].rec],[cue],[img("new",true,0)]);
  skip.draw();
  skip.next();
  skip.draw();
  assert(skip.stage.fading);
  skip.stage.finishTransition(skip.runner);
  assert.equal(named(skip.draw(),"old").length,1);
  skip.next();
  assert.equal(skip.draw().at(-1).name,"new"); // image commit takes one tick
  assert.deepEqual(skip.draw(2).map(r=>r.name),["new"]);
}

// A persistent radial effect may be explicitly assigned behind the actor.
for (const kind of [4,6]) {
  const {draw,next}=setup(
    [img("old"),actor,{...snow,kind,mode:1,layer:0}],
    [{ev:"weather",set:false,sx:-1000,sy:-1000,count:-1000,mode:1,layer:2}]
  );
  const rear=draw();
  assert.equal(rear.at(-1).name,"actor");
  assert(flakes(rear).length>0);
  next();
  const front=draw(0);
  assert.equal(front[1].name,"actor");
  assert.deepEqual(flakes(front),flakes(rear));
}

{
  const {draw,next}=setup([img("old"),actor,rain],[rain],[stop]);
  const drops=rows=>named(rows,"雨640x360");
  const first=draw();
  assert.deepEqual(first.map(r=>r.name),["old","actor","雨640x360"]);
  assert.deepEqual(drops(first)[0].args,[1,1,606,360,60,-2,1212,720]);
  draw(3);
  assert.deepEqual(drops(draw(2))[0].args,[609,1,640,360,-2,-2,1280,720]);
  next();
  assert.deepEqual(drops(draw()),drops(first));
  next();
  assert.equal(drops(draw()).length,0);
}

// The rain atlas is assigned to a separate stage layer above the fade.
{
  const {draw,next}=setup([img("old"),rain],[img("new",true,90)]);
  draw();
  next();
  draw();
  const half=draw(45);
  assert.equal(half.at(-1).name,"雨640x360");
  assert.equal(half.at(-1).alpha,1);
  assert.equal(named(half,"new")[0].alpha,127/255);
  assert.deepEqual(draw(46).map(r=>r.name),["new"]);
}

// A reduced-motion scene remains readable as snow/rain, even when normal
// playback would have built up the field over several seconds.
for (const kind of [0,1,3,4,6]) for (const filled of [true,false]) {
  const {draw,stage,runner}=setup([img("old"),actor,{...snow,kind,filled}]);
  const still=draw(1,false);
  assert(still.length>2,"invisible still field kind="+kind+" filled="+filled);
  assert.deepEqual(draw(30,false),still);
  assert.equal(stage.needsRedraw,false);
  assert.equal(runner.weather.filled,filled,"presentation preference leaked into a saved weather cue");
  draw(4,true);
  assert.equal(stage.needsRedraw,true);
}

// 1010_030: PCs 918-920 put a character on an overlay at z=5, with no
// ordinary actors. Real program records, mock images, no artwork is decoded.
{
  const program=JSON.parse(readFileSync("public/data/scenario/1010_030.json"));
  const runner=new Runner(),stage=new Stage();
  runner.load("1010_030",",".repeat(program.ops[920].token)+"test",program,newRoute(),918);
  assert.equal(runner.step().kind,"line");
  assert.equal(runner.idx,920);
  assert.deepEqual(runner.sprites,{});
  assert.deepEqual(Object.values(runner.layers).map(l=>[l.name,l.z]),[["v101204_bg",0],["v101204_chr",5]]);
  assert.equal(runner.weather.kind,3);
  assert.equal(runner.weather.filled,false);

  // Run an independent, single-pass field from the same seed. Check the
  // whole trajectory, including initially empty frames, against Stage.
  let controlSeed=seed=42;
  const control=new WeatherParticles(()=>((controlSeed=(Math.imul(1664525,controlSeed)+1013904223)>>>0)/2**32));
  let overlaps=0;
  for (let i=0;i<400;i++) {
    const ticks=i===0?0:[1,.5,.5,2,3,4][i%6];
    now+=ticks*1000/60;
    const actual=canvas(),expected=canvas();
    stage.draw(actual.getContext("2d"),runner,manifest,"ic",true);
    control.draw(expected.getContext("2d"),runner.weather,ticks,manifest,"ic");
    const rows=actual.records;
    assert.deepEqual(flakes(rows),expected.records,"snow advanced twice or was omitted at render "+i);
    // The native depth bands overlap at 36px, but have distinct alpha
    // values: far 40–96, middle 128, near 32.
    const rear=expected.records.filter(r=>r.alpha!==32/255 && r.alpha!==128/255);
    const front=expected.records.filter(r=>r.alpha===32/255 || r.alpha===128/255);
    if (rear.length && front.length) overlaps++;
    assert.equal(rows[0].name,"v101204_bg");
    const index=rows.findIndex(r=>r.name==="v101204_chr");
    assert.equal(index,1+rear.length,"z=5 character must be between the snow layers at render "+i);
    assert.deepEqual(rows.slice(1,index),rear);
    assert.deepEqual(rows.slice(index+1),front);
  }
  assert(overlaps>10,"test never exercised sustained near/far occlusion");
}
function sceneStart(id,from,line,scope) {
  const program=JSON.parse(readFileSync("public/data/scenario/"+id+".json"));
  const runner=new Runner(),stage=new Stage();
  runner.load(id,",".repeat(program.ops[line].token)+"test",program,newRoute(),from);
  const draw=ms=>{
    now+=1000/60;
    runner.layerMs=ms;
    const surface=canvas();
    stage.draw(surface.getContext("2d"),runner,manifest,scope,true);
    return surface.records;
  };
  return {runner,draw};
}

// Persistent snow from 744/745 remains above the three zooming layers,
// including the z=7 replacement fading in during the subsequent wait.
{
  const {runner,draw}=sceneStart("1013",744,815,"ic");
  const names=["v103200_bg","v103200_fence","v103200_chr"];
  const waitingAt=target=>{
    for (let i=0;i<12;i++) {
      const stop=runner.step(true);
      assert.equal(stop.kind,"wait");
      if (runner.idx===target) return;
    }
    assert.fail("1013 missing wait at "+target);
  };
  waitingAt(811);
  assert.equal(runner.weather.persistent,true);
  const belowSnow=(rows,plates)=>{
    assert(flakes(rows).length);
    assert.deepEqual(rows.map(r=>r.name),[...plates,...flakes(rows).map(()=>"weather")]);
  };
  assert.deepEqual(Object.values(runner.layers).map(r=>r.z),[3,4,5]);
  belowSnow(draw(3000),names);
  waitingAt(812);
  assert.deepEqual(Object.values(runner.layers).map(r=>r.z),[3,4,5,7]);
  const fading=draw(3500);
  belowSnow(fading,[...names,"v103201"]);
  assert(Math.abs(fading[3].alpha-.5)<.01);
}

// Steam is above both local (3907) and persistent (1010_030) snow. Let
// the atlas fade in fully before examining its position in the draw list.
for (const [id,from,line,scope,persistent] of [
  ["3907",1587,1597,"root",false],["1010_030",1724,1732,"ic",true]
]) {
  const {runner,draw}=sceneStart(id,from,line,scope);
  assert.equal(runner.step().kind,"line");
  assert.equal(runner.idx,line);
  assert.equal(runner.weather.persistent,persistent);
  assert.equal(runner.layers[0].z,14);
  draw(1600);
  const rows=draw(1700);
  assert(flakes(rows).length>0);
  assert.equal(rows[0].name,"b105903");
  assert.equal(rows.at(-1).name,"湯煙",id+" steam should cover every snow particle");
  assert.deepEqual(rows.slice(1,-1),flakes(rows));
}
console.log("Stage weather OK: actor and overlay depth, steam, single-step motion, restart, stop, fade, persistence, rain and stills.");
