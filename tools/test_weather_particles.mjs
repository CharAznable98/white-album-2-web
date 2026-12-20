import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WeatherParticles } from "../src/engine/weatherParticles.ts";
import { titleSnow } from "../src/engine/weather.ts";
import { bgUrl } from "../src/engine/manifest.ts";

const m=JSON.parse(readFileSync("public/data/manifest.json"));
globalThis.Image=class {
  set src(url) {
    const data=readFileSync("public/"+url);
    this.name=url.split("/").pop().slice(0,-4);
    this.naturalWidth=data.readUInt32BE(16);
    this.naturalHeight=data.readUInt32BE(20);
    this.complete=true;
  }
};
for (const [name,width,height] of [
  ["sakura1_2",1536,256],["sakura2",384,64],["sakura3",192,32],["weather",64,128]
]) for (const scope of ["root","ic"]) {
  const img=new Image();
  img.src=bgUrl(m,scope,name);
  assert.deepEqual([img.naturalWidth,img.naturalHeight],[width,height]);
}
function instance(seed=22) {
  return new WeatherParticles(()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/2**32));
}
function render(emitter,w,dt=1,pass="all") {
  const drawn=[];
  const ctx={
    globalAlpha:.75,
    drawImage(sheet,u,v,a,b,x,y,width,height) {
      assert(u>=0 && v>=0 && u+a<=sheet.naturalWidth && v+b<=sheet.naturalHeight);
      assert(width===height && width>0 && this.globalAlpha>0 && this.globalAlpha<=.75);
      if (w.kind!==1) assert.deepEqual([sheet.name,u,v,a,b],["weather",0,32,32,32]);
      drawn.push([sheet.name,u,v,x,y,width,this.globalAlpha]);
    }
  };
  emitter.draw(ctx,w,dt,m,"root",pass);
  assert.equal(ctx.globalAlpha,.75);
  return drawn;
}

const snow={kind:3,sx:5,sy:10,count:128,filled:true,persistent:false,enabled:true};
const blossom={...snow,kind:1,sx:15,count:32};
const outward={...snow,kind:4,sx:10};
const spiral={...snow,kind:6,sx:3,sy:7,count:90,depth:5,persistent:true,layer:2};
// Fixed midpoints give depth 252 and age 128 (cosine = -1). The first
// snow step is (+0.375,+1.5), with a 20px tile and alpha 64/255.
const midpoint=()=>new WeatherParticles(()=>.5);
// The direct title profiles (0x426322) prefill 4/5 of the field. The
// same rolls yield a 20px regular tile and a denser 10px brighter tile.
const lightTitle=render(midpoint(),titleSnow(false));
const denseTitle=render(midpoint(),titleSnow(true));
assert.deepEqual([lightTitle.length,denseTitle.length],[160,320]);
assert.deepEqual(lightTitle[0],["weather",0,32,639,360,20,.75*64/255]);
assert.deepEqual(denseTitle[0],["weather",0,32,639,361,10,.75*192/255]);
for (const dense of [false,true]) {
  const profile=titleSnow(dense);
  const flakes=render(instance(),profile,60);
  assert(flakes.every(row=>row[5]<=(dense?18:36)),"near snow would obscure the title");
  const slow=instance();
  for (let i=0;i<30;i++) render(slow,profile,2);
  assert.deepEqual(render(slow,profile,0),flakes);
}
// At an initial x of 316 the dense variant adds -324*5/5120
// to the horizontal velocity at every tick, independent of its new x.
let titleRoll=0;
const drifting=new WeatherParticles(()=>titleRoll++===5 ? .25 : .5);
assert.deepEqual(render(drifting,{...titleSnow(true),count:2},10)[0].slice(3,5),[311,375]);
const flakes=midpoint();
assert.deepEqual(render(flakes,snow)[0],["weather",0,32,640,361,20,.75*64/255]);
assert.deepEqual(render(flakes,snow,2)[0],["weather",0,32,641,364,20,.75*64/255]);
assert.deepEqual(render(midpoint(),blossom)[0],["sakura3",64,16,640,360,16,.75]);
// Outward drift reaches radius 750 + (750+100+10)/400. The spiral
// integrates acceleration for 180 pre-aged ticks then a live tick.
const ring=render(midpoint(),outward)[0];
assert(Math.abs(ring[5]-22.5645)<1e-6);
assert.equal(ring[6],.75*49/255);
const whorl=render(midpoint(),spiral)[0];
assert(Math.abs(whorl[5]-35.33801365)<1e-6);
assert.equal(whorl[6],.75*200/255);
// A single prefilled particle lets us select the native random rolls by
// index. Only kind 4 consumes the initial angle and radius for positioning.
function one(w,rolls) {
  let index=0;
  return render(new WeatherParticles(()=>rolls[index++]??.5),{...w,count:2})[0];
}
assert.equal(one(snow,[0])[6],.75*32/255);
assert.equal(one(snow,[1/32])[6],.75*128/255);
assert.deepEqual(one(spiral,[.5,0,0]),whorl);
assert.notDeepEqual(one(outward,[.5,0]).slice(3,5),ring.slice(3,5));
// A radius near the outer boundary follows the last fade segment.
assert.equal(one(outward,[.5,0,1250/1300,.5,.5,.46])[6],.75*14/255);
for (const w of [snow,blossom,outward,spiral]) {
  function run(rate) {
    const sim=instance();
    let last;
    for (let i=0;i<rate;i++) last=render(sim,w,60/rate);
    assert(last.length>0);
    assert.deepEqual(render(sim,w,0),last);
    assert.deepEqual(render(sim,w,0),last);
    return last;
  }
  const expected=run(60);
  for (const rate of [30,90,120,144]) assert.deepEqual(run(rate),expected);
  assert.deepEqual(render(instance(),w,60),expected);
  const both=instance(), back=render(both,w,60,"back"),front=render(both,w,60,"front");
  assert.deepEqual([...back,...front],expected);
  if ([1,3].includes(w.kind)) assert(back.length && front.length);
  assert.equal(both.active,true);
  render(both,{...w,count:0},2000);
  assert.equal(both.active,false);
  render(both,w,240);
  assert.equal(both.active,true);
  both.reset();
  assert.equal(both.active,false);
}

// The first fresh flake arrives at floor(100/sqrt(128)) and not at t=0.
const fresh=instance();
render(fresh,{...snow,filled:false},7);
assert(!fresh.active);
render(fresh,{...snow,filled:false});
assert(fresh.active);
assert.deepEqual(render(instance(),{...snow,kind:0},60),[]);

// Exercise every cell of the actual three 12x2 sheets. At zero horizontal
// drift the oscillation remains bounded and no petal leaves vertically.
const seen=new Map(),flowers=instance();
for (let i=0;i<100;i++) {
  for (const [name,u,v,,,s] of render(flowers,{...blossom,sx:0,sy:0,count:400})) {
    if (!seen.has(name)) seen.set(name,new Set());
    seen.get(name).add(v/s*12+u/s);
  }
}
for (const name of ["sakura1_2","sakura2","sakura3"]) assert.equal(seen.get(name)?.size,24);
assert.notDeepEqual(render(instance(),spiral,60),render(instance(),{...spiral,depth:0},60));
assert.deepEqual(render(instance(),{...spiral,layer:0},60,"back"),render(instance(),spiral,60));
console.log("Weather particles OK: 4 kinds, 72 petal cells, 2 passes, 30/60/90/120/144 Hz, drain and restart.");
