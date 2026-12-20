/** Verify F/FB relative to LoadBmpAnime in the normal render-target path.
 * Use the story's actual steam envelope and sprite sheet geometry with
 * synthetic source colours. No original images are fetched. */
import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import {build} from "esbuild";
import {chromium} from "playwright-core";

const read=name=>JSON.parse(readFileSync("public/data/"+name+".json"));
const name="湯煙",animation=read("manifest").animations[name];
const scenes=[
  ["1010_030",1724,1725,1727,1729],
  ["1010_030",1724,1862,1862,1864],
  ["3907",1587,1590,1591,1593],
  ["3907",1587,1665,1667,1667],
  ["3907",1587,1681,1682,1684],
].map(([scene,setup,black,fade,exposure])=>{
  const {visuals:v}=read("scenario/"+scene);
  const start=v[setup].filter(r=>r.ev==="overlay");
  const dark=v[black].find(r=>r.ev==="exposure");
  const steam=v[fade].find(r=>r.ev==="overlay" && r.action==="fade");
  const light=v[exposure].find(r=>r.ev==="exposure");
  assert.deepEqual([start[0].name,start[0].z,start.at(-1).alpha,dark.value,steam.blend,steam.alpha,light.value],
    [name,14,0,0,4,255,128]);
  return {key:scene+"/"+exposure,cues:[...start,dark,steam,light],light:light.frames,fade:steam.frames};
});

const source=await build({stdin:{resolveDir:process.cwd(),contents:[
  'export {Stage} from "./src/engine/stage.ts";',
  'export {Runner} from "./src/engine/runner.ts";',
  'export {newRoute} from "./src/engine/flow.ts";',
].join("\n")},bundle:true,write:false,format:"iife",globalName:"Lighting"});
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync)});
try {
  const page=await browser.newPage({serviceWorkers:"block"});
  const levels={base:80,next:240,local:160,[name]:192};
  await page.route("**/*",r=>{
    const path=decodeURIComponent(new URL(r.request().url()).pathname);
    if(path==="/") return r.fulfill({contentType:"text/html",body:"<!doctype html>"});
    const key=path.match(/^\/assets\/bgs\/root\/(.+)\.png$/)?.[1];
    if(!Object.hasOwn(levels,key)) return r.abort();
    const width=key==="local"?640:2048,value=levels[key];
    return r.fulfill({contentType:"image/svg+xml",body:
      '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720">'+
      '<rect width="'+width+'" height="720" fill="rgb('+[value,value,value]+')"/></svg>'});
  });
  await page.goto("http://lighting.test/");
  await page.addScriptTag({content:source.outputFiles[0].text});
  const results=await page.evaluate(async ({scenes,name,animation,levels})=>{
    const {Stage,Runner,newRoute}=Lighting;
    const m={bgs:{root:Object.keys(levels)},animations:{[name]:animation}};
    const canvas=document.createElement("canvas");
    canvas.width=2560;canvas.height=1440;
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    ctx.scale(2,2);
    const marks=()=>[360,920].map(x=>ctx.getImageData(x*2,720,1,1).data[0]);
    const all=[];
    for (const {cues,light} of scenes) {
      const stage=new Stage(),vm=new Runner();
      const local={ev:"overlay",slot:1,action:"show",z:5,name:"local"};
      vm.load("test","a",{entry:{0:0},ops:[{t:"line",token:0}],visuals:{0:[local,...cues]}},newRoute());
      vm.bgStems=["base"];
      if(vm.step(true).kind!=="wait" || vm.step(true).kind!=="wait") throw Error("missing FB");
      async function draw(time,animated=true) {
        for(let i=0;i<60;i++) {
          stage.draw(ctx,vm,m,"root",animated,time);
          if(!stage.loadingPlate && !stage.loadingLayers) return marks();
          await new Promise(requestAnimationFrame);
        }
        throw Error("synthetic layer load");
      }
      const frames=[];
      for(const frame of [0,Math.floor(light/4),light/2,light-1,light]) {
        vm.elapsed=vm.layerMs=frame*1000/60;
        frames.push({frame,samples:await draw(vm.elapsed)});
      }
      vm.elapsed=vm.layerMs=light*500/60;
      const reduced=await draw(2000,false);
      // Removing the foreground must not leave an old tint or skip
      // exposure on the local layer. Fade into a second scene plate.
      delete vm.layers[0];
      vm.transition={code:1,frames:60};
      vm.bgStems=["next"];
      const before=await draw(3000),during=await draw(3500),after=await draw(4000);
      delete vm.layers[1];
      const plain=await draw(4500);
      if(ctx.globalAlpha!==1 || ctx.globalCompositeOperation!=="source-over" || ctx.getTransform().a!==2)
        throw Error("stage state leak");
      all.push({frames,reduced,before,during,after,plain});
    }
    return all;
  },{scenes,name,animation,levels});
  const near=(a,b,key)=>a.forEach((x,i)=>assert(Math.abs(x-b[i])<=2,
    key+" component "+i+" expected "+b[i]+" got "+x));
  for(const [i,{frames,reduced,before,during,after,plain}] of results.entries()) {
    const {key,light,fade}=scenes[i];
    const gain=t=>Math.min(255,Math.floor(128*(t+1)/light)*2)/255;
    for(const {frame,samples} of frames) {
      const alpha=Math.floor(255*Math.min(1,frame/fade))/255;
      const expected=[160,80].map(level=>level*gain(frame)*(1-192/255)+192*alpha);
      near(samples,expected,key+" frame "+frame);
    }
    near(reduced,[160,80].map(x=>x*(1-192/255)+192),key+" reduced motion");
    const factor=gain(light/2);
    for(const [samples,values] of [[before,[160,80]],[during,[160,160]],[after,[160,240]],[plain,[240,240]]])
      near(samples,values.map(x=>x*factor),key+" change plates");
  }
  console.log("Five foreground fades, scene-local exposure, plate changes, reduced motion and 2x DPR passed");
} finally {await browser.close();}
