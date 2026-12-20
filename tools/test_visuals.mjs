import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { spriteUrl, bgUrl, assetScope } from "../src/engine/manifest.ts";
import { Runner } from "../src/engine/runner.ts";
import { newRoute } from "../src/engine/flow.ts";
import { grade, characterCenter } from "../src/engine/stage.ts";
import { sampleCamera, cameraSnapshot, cameraRect } from "../src/engine/camera.ts";

const data = name => JSON.parse(readFileSync("public/data/"+name+".json"));
const manifest = data("manifest");
const references = new Set();
let backdrops=0, sprites=0,pan=0,scale=0;
for (const scene of manifest.scripts.root.filter(id=>/^[1235]/.test(id))) {
  const p = data("scenario/"+scene);
  const scope = assetScope(manifest, scene);
  for (const r of [...p.ops.map(o=>o.rec), ...Object.values(p.visuals??{}).flat()]) {
    let url;
    if (r?.ev==="pan") pan++;
    if (r?.ev==="scale") scale++;
    if (r?.stems) {
      url = r.stems.map(s=>bgUrl(manifest,scope,s)).find(Boolean);
      assert(url && !url.includes("/tv"), scene+" missing backdrop "+r.stems);
      backdrops++;
    } else if (r?.file && r.show) {
      url = spriteUrl(manifest,scope,r.file.replace(/\.tga$/i,""));
      assert(url,scene+" missing sprite "+r.file);
      assert(Number.isInteger(r.slot) && r.slot >= 0 && r.slot <= 10);
      sprites++;
    } else continue;
    references.add(url);
  }
}
for (const url of references) assert(existsSync("public/"+decodeURIComponent(url)),url);
assert(backdrops>3400 && sprites>14000);
assert.deepEqual([pan,scale],[479,87]);
const c={x:-80,y:10,zoom:1.2,pan:{x:80,y:10,frames:3000},scale:{zoom:1,frames:1800}};
assert.equal(sampleCamera(c,25000).x,0);
assert.equal(sampleCamera(c,30000).zoom,1);
const resumed=sampleCamera(cameraSnapshot(c,15000),10000);
assert.equal(resumed.x,0);
assert(Math.abs(sampleCamera(c,25000).zoom-resumed.zoom)<1e-9);
assert.equal(cameraRect({x:699,y:0,zoom:1},1979,720).x,-699);
assert.equal(cameraRect({x:0,y:2160,zoom:1},1280,3362).y,-2160);
assert.equal(data("scenario/2001").visuals[27].find(r=>r.ev==="pan").x,-100);
assert.equal(bgUrl(manifest,"root","tv100700"),null);
assert.match(bgUrl(manifest,"ic","b100101"),/ic_bak\/b100101/);
assert.match(spriteUrl(manifest,"root","sat018009"),/Sat018009/);
assert.equal(characterCenter(1,0,1),640);
assert.equal(characterCenter(0,0,2),characterCenter(0,0,1));
assert.equal(characterCenter(undefined,0,1),640);

const pixels = new Uint8ClampedArray([0,127,255,255]);
grade(pixels,manifest.curves.nega,256);
assert.deepEqual([...pixels],[255,128,0,255]);
grade(pixels,manifest.curves.sepia,0);
assert(pixels[0] > pixels[1] && pixels[1] > pixels[2]);

const r = new Runner();
const ops=[
  {ev:"weather", set:true, sx:10,sy:5,count:128},
  {ev:"weatherStop"}, {ev:"weather", set:true, sx:5,sy:10,count:64},
  {ev:"weather", set:false,sx:-1000,sy:-1000,count:-1000,mode:1},
  {ev:"img", stems:["b100700"], fade:60},
  {ev:"spr", show:true, prefix:"tak",file:"tak001111.tga",slot:1}
].map(rec=>({t:"effect",rec}));
ops.push({t:"line",token:1},{t:"effect",rec:{ev:"img",clear:true,fade:0}},{t:"line",token:2});
r.load("fixture",",first,second",{entry:{0:0},ops,visuals:{7:[
  {ev:"spr",show:false,prefix:"tak"},
  {ev:"weather",set:false,sx:-1000,sy:-1000,count:-1000,mode:0}
]}},newRoute());
assert.equal(r.step().text,"first");
assert.equal(r.weather.count,64);
assert.equal(r.weather.enabled,true);
assert.equal(r.positions.tak,1);
assert.deepEqual(r.bgStems,["b100700"]);
r.afterLine();
assert.equal(r.step().text,"second");
assert.equal(r.weather.enabled,false);
assert.equal(r.bgStems,null);
assert.equal(r.bgFadeMs,1000/60); // Zero-frame clears commit on the next refresh.
assert.deepEqual(r.sprites,{});
assert.deepEqual(r.positions,{});
console.log({backdrops,sprites,files:references.size});

// Use the same preview address as test_story_ui.mjs.
const base = process.env.BASE ?? "http://localhost:4174/";
let browser;
try {
  const exe = process.env.CHROME || ["C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
  browser=await chromium.launch({executablePath:exe});
  for (const [scene, expected] of [["2003",["b101300","b100700"]],["1002",["b100401","tak001111"]]]) {
    const page = await browser.newPage({viewport:{width:1280,height:720},reducedMotion:scene==="2003"?"no-preference":"reduce"});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("response",r=>{if (r.status()>=400) errors.push(r.status()+" "+r.url())});
    await page.addInitScript(()=>{
      window.drawn=[];
      window.sources=[];
      // A color-graded sprite is drawn to a private texture before the plate.
      // Follow that texture to the stage and check the actual compositing order.
      const textures=new WeakMap(), stages=new WeakSet();
      const fill=CanvasRenderingContext2D.prototype.fillRect;
      CanvasRenderingContext2D.prototype.fillRect=function(x,y,w,h) {
        if (x===0 && y===0 && w===1280 && h===720) stages.add(this);
        return fill.call(this,x,y,w,h);
      };
      const original = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function(img,...args) {
        const name=img.src ? new URL(img.src).pathname.split("/").pop() : textures.get(img);
        if (img.src) window.sources.push(name);
        if (name && stages.has(this)) window.drawn.push(name);
        else if (img.src) textures.set(this.canvas,name);
        return original.call(this,img,...args);
      };
    });
    await page.goto(base+"#scene="+scene,{waitUntil:"domcontentloaded",timeout:90000});
    await page.waitForFunction(()=>window.__wa2?.line,null,{timeout:15000});
    await page.waitForTimeout(450);
    const drawn=await page.evaluate(()=>window.drawn);
    console.log(scene,drawn);
    assert.deepEqual(errors,[]);
    assert(!await page.evaluate(()=>window.sources.some(n=>n.startsWith("tv"))));
    let last = -1;
    for (const name of expected) {
      const pos = drawn.findIndex(path=>path===name+".png" || path===name+".webp");
      assert(pos>last,scene+" expected "+name+" in "+drawn);
      last = pos;
    }
    await page.close();
  }
} finally {
  await browser?.close();
}
