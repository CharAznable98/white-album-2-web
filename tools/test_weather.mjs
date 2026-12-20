import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { bgUrl } from "../src/engine/manifest.ts";
import { drawRain } from "../src/engine/overlays.ts";
import { shakeOffset } from "../src/engine/stage.ts";
import { Runner } from "../src/engine/runner.ts";
import { newRoute } from "../src/engine/flow.ts";

const read = name => JSON.parse(readFileSync("public/data/"+name+".json","utf8"));
const m = read("manifest");
const counts = {set:0,change:0,reset:0,extended:0,shake:0};
for (const id of m.scripts.root.filter(s=>/^[1235]/.test(s))) {
  const p = read("scenario/"+id);
  for (const rec of [...p.ops.map(op=>op.rec),...Object.values(p.visuals??{}).flat()]) {
    if (rec?.ev==="weather") {
      counts[rec.set ? rec.kind===6 ? "extended" : "set" : "change"]++;
      if (id==="5003" && rec.set) assert.equal(rec.kind,0);
      if (id==="1010_030" && rec.count===256) assert.equal(rec.sx,-2);
    }
    if (rec?.ev==="weatherStop") counts.reset++;
    if (rec?.ev==="shake") {
      assert([0,1,9].includes(rec.type));
      assert(Number.isFinite(rec.direction));
      counts.shake++;
    }
  }
}
assert.deepEqual(counts,{set:108,change:136,reset:3,extended:35,shake:85});

// ChangeWeather(mode=0) binds snow to the current plate until a full
// replacement. Verify both extended snow scenes and the BC exception.
for (const id of ["2025","2516"]) {
  const p = read("scenario/"+id);
  const pc = Number(Object.keys(p.visuals).find(i=>p.visuals[i].some(r=>r.ev==="weather")));
  const r = new Runner();
  r.load(id,readFileSync("public/data/scripts/root/"+id+".txt","utf8"),p,newRoute(),pc);
  assert.equal(r.step().kind,"line");
  assert.equal(r.weather.kind,6);
  assert.equal(r.weather.depth,5);
  assert.equal(r.weather.enabled,true);
  assert.equal(r.weather.persistent,false);
  for (let i=0;i<3;i++) {
    assert.equal(r.weather.enabled,true);
    r.afterLine();
    assert.equal(r.step().kind,"line");
  }
  assert.equal(r.weather.enabled,false);
}
{
  const p=read("scenario/2019"), r=new Runner();
  r.load("2019","",p,newRoute(),111);
  r.weather={kind:3,sx:5,sy:10,count:128,enabled:true,persistent:false};
  assert(r.step(true).plate);
  assert(r.weather.enabled);
}
{
  const p=read("scenario/2411"), r=new Runner();
  const txt=readFileSync("public/data/scripts/root/2411.txt","utf8");
  for(const [pc,sx] of [[3713,-10],[3751,-30],[3758,-10]]) {
    r.load("2411",txt,p,newRoute(),pc);
    r.step(true);
    assert.equal(r.weather.sx,sx);
    assert.equal(r.weather.layer,2);
  }
}
const frame = 1000/60;
assert.deepEqual(shakeOffset(9,2,32,30,frame),shakeOffset(9,2,32,30,frame*1.5));
assert.deepEqual(shakeOffset(1,6,32,30,frame*30),[0,0]);
assert.notDeepEqual(shakeOffset(1,6,32,30,frame),shakeOffset(9,2,32,30,frame));

for (const name of ["weather","sakura3","雨640x360"]) {
  const url = bgUrl(m,"root",name);
  assert(url && existsSync("public/"+decodeURIComponent(url)));
}
const rain=m.animations["雨640x360"];
assert.deepEqual([rain.ticks,rain.fps,rain.frames.length],[120,60,30]);
globalThis.Image=class { complete=true; naturalWidth=3328; };
const sample=ms=>{
  let rect;
  assert(drawRain({drawImage:(_, ...args)=>{rect=args;}},m,"root",ms));
  return rect;
};
assert.deepEqual(sample(0),[1,1,606,360,60,-2,1212,720]);
assert.notDeepEqual(sample(0),sample(70));
assert.deepEqual(sample(0),sample(2000));
console.log("Weather, rain loop and shake checks passed",counts);
