import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {chromium} from "playwright-core";
import {newRoute} from "../src/engine/flow.ts";
import {cursorAt,isSave,exportSave,importSave} from "../src/engine/store.ts";
import {rainSheet,rainTicks,updateWeather} from "../src/engine/weather.ts";
import {WeatherField} from "../src/engine/weatherField.ts";
import {packHistory} from "../src/engine/rewind.ts";
import {previewFast} from "./preview_fast.mjs";

const read=path=>JSON.parse(readFileSync("public/data/"+path+".json"));
const m=read("manifest");
function stop(snow){
  const scene=snow?"2411":"5003",idx=snow?3747:253;
  const {ops,visuals}=read("scenario/"+scene);
  const weather=updateWeather(null,ops[snow?3713:247].rec);
  const bgStems=(snow?ops[3712].rec:visuals[247][0]).stems;
  return {scene,idx,scope:"root",version:1,cursor:cursorAt(ops[idx]),route:newRoute(),
    weather,bg:null,bgStems,sprites:{},positions:{},filter:null,label:"test",at:new Date().toISOString()};
}
const snow=stop(true),rain=stop(false);
const save=(blob,progress)=>({...blob,weather:{...blob.weather,...progress}});
const programs=new Map([snow,rain].map(b=>[b.scene,read("scenario/"+b.scene)]));
for (const sample of [snow,rain,save(snow,{live:0}),save(snow,{live:400}),save(rain,{rainTick:119})]) {
  assert(isSave(sample));
  const restored=await importSave(exportSave(sample),m.scripts.root,programs);
  assert.deepEqual(restored.weather,sample.weather);
}
for (const live of [-1,0.5,401,Infinity,"128",null]) assert(!isSave(save(snow,{live})));
for (const rainTick of [-1,0.5,120,Infinity,"60",null]) assert(!isSave(save(rain,{rainTick})));
assert(!isSave(save(snow,{rainTick:1})));
assert(!isSave(save(rain,{live:1})));

// A mocked draw records only the atlas crop. Cross-check every tick
// with the original rain atlas, including fractional RAF intervals.
globalThis.Image=class {complete=true;naturalWidth=3328;};
const field=(weather,moving=true)=>new WeatherField(weather,moving,m,"root");
const loop=m.animations[rainSheet];
assert.equal(loop.ticks,rainTicks);
assert(loop.frames.every(f=>f[6]===4));
const rainField=field(rain.weather);
for (let i=0;i<=rainTicks;i++) {
  const tick=i%rainTicks,expected=loop.frames[Math.floor(tick/4)].slice(0,4);
  let crop;
  const ctx={drawImage(_,...args){crop=args.slice(0,4);}};
  for (let j=0;j<3;j++) rainField.above(ctx,i?1/3:0,false);
  assert.deepEqual(crop,expected);
  const saved=rainField.snapshot();
  assert.equal(saved.rainTick,tick);
  crop=null;
  // The same Stage may have advanced its clock by up to four ticks
  // since the previous scene. The saved frame has not been shown yet.
  field(saved).above(ctx,4,false);
  assert.deepEqual(crop,expected);
}
const flakes=field(snow.weather);
let visible=0;
const ctx={globalAlpha:1,drawImage(){visible++;}};
flakes.above(ctx,0,false);
assert.equal(visible,0);
flakes.above(ctx,240,false);
assert(visible>0);
const state=flakes.snapshot();
assert.equal(state.live,30);
assert.equal(state.flight.length,588);
assert.equal(state.filled,false);
const restored=field(state);
visible=0;
restored.above(ctx,0,false);
assert.equal(restored.snapshot().live,30);
assert(visible>0);
const still=field(snow.weather,false);
still.above(ctx,0,false);
assert.deepEqual(still.snapshot(),snow.weather);
console.log("Weather save validation, rain 120 ticks, snow 0 to 30 particles and reduced motion passed");

function record(sim,frames) {
  const rows=[];
  const context={globalAlpha:1,drawImage(_,...args){rows.push([this.globalAlpha,...args]);}};
  sim.above(context,frames,false);
  return rows;
}
const nativeRandom=Math.random;
try {
  for(const [kind,sx,sy,count] of [[3,-10,10,128],[1,15,10,32],[4,10,10,128],[6,3,7,180]]) {
    Math.random=()=>.31839;
    const sim=field({...snow.weather,kind,sx,sy,count,filled:true});
    record(sim,kind===1?2345:900);
    if(kind===3) updateWeather(sim.state,{set:false,sx:-30,sy:30,count:128,mode:0});
    const initial=record(sim,6.5);
    assert(initial.length>0);
    const point=sim.snapshot(),blob={...snow,weather:point};
    assert(isSave(blob));
    assert(point.flight);
    const copy=await importSave(exportSave(blob),m.scripts.root,programs);
    Math.random=()=>.91;
    const next=field(copy.weather);
    assert.deepEqual(record(next,6),initial,"first restored frame "+kind);
    assert.deepEqual(next.snapshot(),point);
    for(const rate of [10,12,30,60,90,120,144])
      for(let i=0;i<rate;i++) assert.deepEqual(record(next,60/rate),record(sim,60/rate));
    assert.deepEqual(next.snapshot(),sim.snapshot());
    const row={speaker:null,text:"abc"},history=packHistory([row],new WeakMap([[row,blob]]),false);
    assert.equal(history[0].stop.weather.flight,undefined);
    assert.equal(history[0].stop.weather.live,point.live);
    assert(point.flight);
    assert(!isSave({...blob,weather:{...point,flight:point.flight.slice(4)}}));
    const bad=Buffer.from(point.flight,"base64");
    bad.writeDoubleLE(NaN,12);
    assert(!isSave({...blob,weather:{...point,flight:bad.toString("base64")}}));
    console.log("Weather restore",kind,"exact pose and seven seconds of continuation",point.live,point.flight.length);
  }
} finally { Math.random=nativeRandom; }

if(process.argv.includes("--browser")) {
  const server=process.env.BASE?null:await previewFast(0);
  const base=process.env.BASE??server.resolvedUrls.local[0];
  const browser=await chromium.launch({executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync)});
  try {
    for(const stop of [snow,rain]) {
      const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,
        serviceWorkers:"block",reducedMotion:"no-preference"});
      p.setDefaultTimeout(8000);
      const isSnow=stop===snow,idx=stop.idx;
      await p.addInitScript(({stop,sheet})=>{
        localStorage.setItem("wa2.save.auto",JSON.stringify(stop));
        localStorage.setItem("wa2.settings",JSON.stringify({lang:"cn",textSpeed:48}));
        window.draws=0;
        const proto=CanvasRenderingContext2D.prototype,draw=proto.drawImage;
        const clear=proto.clearRect,store=Storage.prototype.setItem;
        window.captures=[];
        proto.clearRect=function(...args) {
          if(this.canvas.matches(".stage > canvas")) {
            if(window.captures.length>=120) window.captures.shift();
            window.captures.push([]);
          }
          return clear.call(this,...args);
        };
        Storage.prototype.setItem=function(key,value) {
          if(key==="wa2.save.quick") window.pose=JSON.stringify(window.captures.at(-1));
          return store.call(this,key,value);
        };
        proto.drawImage=function(image,...args){
          const result=draw.call(this,image,...args);
          if (image instanceof HTMLImageElement && this.canvas.matches(".stage > canvas") &&
              decodeURIComponent(new URL(image.src).pathname).endsWith("/"+sheet+".png")) {
            window.draws++;
            window.captures.at(-1)?.push([this.globalAlpha,...args]);
          }
          return result;
        };
      },{stop:isSnow?stop:{...stop,paragraph:10},sheet:isSnow?"weather":rainSheet});
      await p.goto(base);
      await p.getByRole("button",{name:/自动档/}).tap();
      await p.waitForFunction(idx=>window.__wa2?.idx===idx && window.draws>=72 &&
        window.__wa2.reveal>=window.__wa2.textLen,idx);
      await p.keyboard.press("q");
      await p.waitForFunction(()=>!!localStorage.getItem("wa2.save.quick"));
      const s=await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.quick")));
      assert(isSave(s));
      assert(isSnow?s.weather.live>0 && !!s.weather.flight:s.weather.rainTick!==undefined,"weather missing");
      const pose=await p.evaluate(()=>window.pose);
      assert(JSON.parse(pose).length>0,"no weather on quick-save frame");
      await p.touchscreen.tap(195,425);
      await p.waitForFunction(idx=>window.__wa2.idx!==idx && !!window.__wa2.line,idx);
      await p.evaluate(()=>{window.captures=[];});
      await p.keyboard.press("l");
      await p.waitForFunction(idx=>window.__wa2.idx===idx && !!window.__wa2.line,idx);
      await p.evaluate(()=>{window.draws=0;});
      await p.waitForFunction(()=>window.draws>0,null,{timeout:500});
      assert(await p.evaluate(pose=>window.captures.some(c=>JSON.stringify(c)===pose),pose),
        "the saved weather draw calls were not presented on reload");
      console.log("Quick save and load",stop.scene,idx,"progress",s.weather.live??s.weather.rainTick);
      await p.close();
    }
  } finally {await browser.close();await server?.close();}
}
