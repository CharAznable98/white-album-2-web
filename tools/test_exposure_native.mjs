import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { exposureFrames, exposureRGB, exposureTint, overlayRGB } from "../src/engine/exposure.ts";

const gray = n => [n,n,n];
const ms = i => i*1000/60;
const load = key => JSON.parse(readFileSync("public/data/"+key+".json","utf8"));
const counts = {flash:0,exposure:0,overlayWait:0};
const dynamic = {};
let updates = 0;

// Compare the sampler with a sequential simulation of the two native phases.
// Each phase emits its endpoint once more on the test that exits the loop.
function* phase(from,to,frames) {
  for (let i=1;i<=frames;i++) {
    yield to.map((dest,c)=>Math.floor(from[c]*(frames-i)/frames)+Math.floor(dest*i/frames));
  }
  yield to;
}
for (const scene of load("manifest").scripts.root.filter(s=>/^[1235]/.test(s))) {
  const p = load("scenario/"+scene);
  let from = 128;
  for (const [pc,op] of p.ops.entries()) {
    for (const cue of [...p.visuals?.[pc]??[],op.rec]) {
      if (cue?.ev==="overlayWait" && cue.release) {
        assert.equal(cue.frames,360);
        assert.equal(cue.release,({"1002":360,"1013":180})[scene]);
        for (let i=0;i<=360;i++) {
          const v = scene==="1002" ? 256-128*i/360 : Math.max(128,255-127*i/180);
          assert.deepEqual(overlayRGB(cue.release,ms(i)),gray(Math.trunc(v)));
        }
        counts.overlayWait++;
        from=128;
        continue;
      }
      if (cue?.ev!=="flash" && cue?.ev!=="exposure") continue;
      counts[cue.ev]++;
      if (cue.ev==="exposure" && cue.frames===30 && cue.value<128 && ["2402","2516"].includes(scene)) {
        (dynamic[scene]??=[]).push(cue.value);
      }
      const e = cue.ev==="flash"
        ? {from,attack:cue.attack,target:cue.rgb,release:cue.frames}
        : {from,attack:cue.frames,target:gray(cue.value),release:null};
      for (const skip of [false,true]) {
        const frames = [...phase(gray(from),e.target,skip?0:e.attack)];
        if (e.release!==null) frames.push(...phase(e.target,gray(128),skip?0:e.release));
        assert.equal(exposureFrames(e,skip),frames.length);
        frames.forEach((expected,i)=>{
          assert.deepEqual(exposureRGB(e,ms(i),skip),expected,[scene,pc,i,skip].join("/"));
          updates++;
        });
        assert.deepEqual(exposureRGB(e,Infinity,skip),frames.at(-1));
      }
      from = cue.ev==="flash" ? 128 : cue.value;
    }
  }
}
assert.deepEqual(counts,{flash:178,exposure:352,overlayWait:2});
assert.deepEqual(dynamic,{"2402":[106,85,64,42,21],"2516":[109,91,73,54,36,18]});
const flash = {from:128,attack:0,target:gray(255),release:15};
assert.equal(exposureFrames(flash),17);
assert.deepEqual(exposureRGB(flash,ms(1)),gray(246)); // 238 + 8
assert.deepEqual(exposureRGB(flash,ms(0.99)),gray(255));
assert.equal(exposureFrames({...flash,attack:-1,release:-2}),47);
assert.deepEqual(exposureRGB({...flash,attack:3,target:gray(128)},0),gray(127));
assert.deepEqual(exposureRGB({...flash,attack:0,release:0},ms(1)),gray(128));
assert.equal(exposureTint(gray(128)),null);
assert.equal(exposureTint(gray(255)).alpha,1);
console.log("Native F/FB timing and colors",counts,updates,"updates plus two 360-frame loops");

if (process.argv.includes("--browser")) {
  const { chromium } = await import("playwright-core");
  const { stripTypeScriptTypes } = await import("node:module");
  const js = stripTypeScriptTypes(readFileSync("src/engine/exposure.ts","utf8"));
  const browser = await chromium.launch({executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe","C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});
  try {
    const page = await browser.newPage();
    const samples = await page.evaluate(async source=>{
      const {paintExposure} = await import("data:text/javascript,"+encodeURIComponent(source));
      const canvas = document.createElement("canvas");
      canvas.width=2560;
      canvas.height=1440;
      const ctx=canvas.getContext("2d",{willReadFrequently:true});
      ctx.scale(2,2);
      const results=[];
      for (const rgb of [[128,128,128],[150,64,64],[0,0,0],[48,48,48],[255,255,255],[256,256,256]]) {
        ctx.fillStyle="black";
        ctx.fillRect(0,0,1280,720);
        ctx.fillStyle="rgb(55,255,128)";
        ctx.fillRect(640,0,640,720);
        ctx.globalAlpha=.25;
        paintExposure(ctx,rgb);
        if(ctx.globalAlpha!==.25 || ctx.globalCompositeOperation!=="source-over" || ctx.getTransform().a!==2) {
          throw Error("Exposure leaked Canvas state");
        }
        ctx.globalAlpha=1;
        const sample=x=>[...ctx.getImageData(x,1439,1,1).data];
        results.push([sample(0),sample(2559)]);
      }
      return results;
    },js);
    assert.deepEqual(samples,[
      [[0,0,0,255],[55,255,128,255]],
      [[44,0,0,255],[99,128,64,255]],
      [[0,0,0,255],[0,0,0,255]],
      [[0,0,0,255],[21,96,48,255]],
      [[254,254,254,255],[255,255,255,255]],
      [[255,255,255,255],[255,255,255,255]]
    ]);
    console.log("Chromium diffuse/specular pixels and DPR 2 canvas state passed");
  } finally {
    await browser.close();
  }
}
