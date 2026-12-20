/** Script audit plus optional browser compositing test using synthetic colours only. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { bgUrl } from "../src/engine/manifest.ts";
import { maskAlpha, maskName } from "../src/engine/transitions.ts";
import { Runner } from "../src/engine/runner.ts";
import { newRoute } from "../src/engine/flow.ts";

const read = key => JSON.parse(readFileSync("public/data/"+key+".json","utf8"));
const m = read("manifest");
const names=new Set(), waits=[], timed=[], short=[];
let images=0, patterns=0, reverse=0, staged=0;
for(const id of m.scripts.root.filter(s=>/^[1235]/.test(s))){
  const p=read("scenario/"+id);
  for(const r of [...p.ops.map(o=>o.rec),...Object.values(p.visuals??{}).flat()]){
    if(r?.ev==="wait") {
      waits.push(r.frames);
      if(id==="3111") short.push(r.frames);
    }
    if(r?.ev==="timedWait") timed.push(r.frames);
    if(r?.ev!=="img") continue;
    images++;
    assert(Number.isInteger(r.transition),id+" transition missing");
    if(!r.stems&&!r.clear) staged++;
    const name=maskName(r.transition);
    if(!name) continue;
    names.add(name);
    patterns++;
    if(r.transition&256) reverse++;
    const url=bgUrl(m,"root",name);
    assert(url && existsSync("public/"+url),id+" missing "+name);
  }
}
const summary = list => [list.length,list.reduce((a,b)=>a+b,0),Math.max(...list)];
const counts={images,patterns,reverse,staged,files:names.size};
console.log("Pattern wipes",counts,"waits",summary(waits),"timed",summary(timed));
assert.deepEqual(counts,{images:7236,patterns:104,reverse:13,staged:438,files:11});
assert.deepEqual(summary(waits),[6975,582442,720]);
assert.deepEqual(summary(timed),[98,56350,2520]);
assert(short.every(n=>n<=720));
assert.equal(maskName(404),"f0020");
assert.equal(maskName(168),"f0040_mask");
assert.equal(maskName(206),"f0078");
assert.equal(maskName(1),null);
for(let i=0;i<256;i++){
  assert.equal(maskAlpha(i,0,false),0);
  assert.equal(maskAlpha(i,1,true),255);
  assert.equal(maskAlpha(i,.5,true),maskAlpha(255-i,.5,false));
  for(const reverse of [false,true])for(let frame=0;frame<120;frame++) {
    const alpha=maskAlpha(i,frame/120,reverse);
    const constant=2*Math.trunc(frame*255/120)/256-1;
    const sample=reverse?1-i/255:i/255;
    const shader=Math.max(0,Math.min(1,sample+constant));
    assert(Math.abs(alpha/255-shader)<=.50001/255);
  }
}

// Begin at the actual 3001 voice cue and take a complete sequence of waits.
const p=read("scenario/3001");
const first=p.ops.findIndex(op=>op.rec?.clip==="root/v23514");
assert(first>=0);
const runner=new Runner();
runner.load("3001",readFileSync("public/data/scripts/root/3001.txt","utf8"),p,newRoute(),first);
const delays=[];
for(let i=0;i<50;i++){
  const step=runner.step(true);
  if(step.kind!=="wait") break;
  delays.push(Math.round(step.ms*.06));
}
assert.deepEqual(delays.slice(0,14),[800,120,800,120,760,120,1640,150,1150,150,2000,90,60,300]);
const intro=read("scenario/1001");
runner.load("1001",readFileSync("public/data/scripts/root/1001.txt","utf8"),intro,newRoute(),
            intro.ops.findIndex(op=>op.rec?.transition===128));
assert.equal(runner.step().kind,"line");
assert.deepEqual(runner.transition,{code:128,frames:120});

if(process.argv.includes("--browser")){
  const { chromium }=await import("playwright-core");
  const { stripTypeScriptTypes }=await import("node:module");
  const js=stripTypeScriptTypes(readFileSync("src/engine/transitions.ts","utf8"));
  const executablePath=process.env.CHROME || [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
  ].find(existsSync);
  const browser=await chromium.launch({executablePath});
  try{
    const page=await browser.newPage();
    const samples=await page.evaluate(async source=>{
      const {Wipe}=await import("data:text/javascript,"+encodeURIComponent(source));
      const make=(color)=>{
        const canvas=document.createElement("canvas");
        canvas.width=1280;
        canvas.height=720;
        const ctx=canvas.getContext("2d",{willReadFrequently:true});
        ctx.fillStyle=color; ctx.fillRect(0,0,1280,720);
        return ctx;
      };
      const front=make("red"), mask=make("black");
      mask.fillStyle="white"; mask.fillRect(640,0,640,720);
      const values=[];
      for(const small of [false,true]){
        for(const code of [128,384]){
          const wipe=new Wipe(mask.canvas,code,small);
          for(const t of [0,.25,.5,.75,1]){
            const back=make("blue");
            wipe.paint(back,front.canvas,t);
            values.push([200,1000].map(x=>back.getImageData(x,360,1,1).data[0]));
          }
        }
      }
      return values;
    },js);
    const expected=[[0,0],[0,126],[0,253],[126,255],[255,255],
      [0,0],[126,0],[253,0],[255,126],[255,255]];
    assert.deepEqual(samples,[...expected,...expected]);
    console.log("Full-resolution mask compositing and legacy constructor passed");
  }finally{await browser.close();}
}
