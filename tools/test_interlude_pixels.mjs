/** Deterministic CATCH pixel checks. Only the game mask and snow atlas
 * are decoded. Synthetic neutral plates never enter the DOM or a file. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const bundle=await build({entryPoints:["src/engine/interlude.ts"],bundle:true,
  platform:"browser",format:"iife",globalName:"CatchTest",write:false});
const manifest=JSON.parse(readFileSync("public/data/manifest.json"));
const plates={
  b106002:[1280,720,64], b980100:[1280,720,192],
  catch_h:[1280,1,240], catch_v:[1,720,220],
  catch_wa2:[512,256,200], catch_ic:[512,256,128]
};
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"
].find(existsSync)});
try {
  const page=await browser.newPage({viewport:{width:1280,height:720},serviceWorkers:"block"});
  const requests=new Set();
  await page.route("**/*",r=>{
    const url=new URL(r.request().url());
    if (url.origin!=="http://catch.test") return r.abort();
    if (url.pathname==="/") return r.fulfill({contentType:"text/html",body:"<!doctype html>"});
    const name=url.pathname.split("/").pop().replace(/\.png$/,"").toLowerCase();
    requests.add(name);
    if (Object.hasOwn(plates,name)) {
      const [w,h,c]=plates[name];
      const svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+
        '"><rect width="100%" height="100%" fill="rgb('+[c,c,c]+')"/></svg>';
      return r.fulfill({contentType:"image/svg+xml",body:svg});
    }
    if (name!=="f0078" && name!=="weather") return r.abort();
    return r.fulfill({contentType:"image/png",body:readFileSync("public"+url.pathname)});
  });
  await page.goto("http://catch.test/");
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const result=await page.evaluate(async manifest=>{
    const canvas=document.createElement("canvas");
    canvas.width=1280; canvas.height=720;
    const ctx=canvas.getContext("2d",{alpha:false,willReadFrequently:true});
    const draw=ctx.drawImage.bind(ctx);
    let calls=[];
    ctx.drawImage=function(source,...args) {
      const name=source instanceof HTMLImageElement
        ? source.src.split("/").pop().slice(0,-4).toLowerCase() : "wipe";
      calls.push({name,args,alpha:this.globalAlpha});
      return draw(source,...args);
    };
    const records={};
    for (const label of [0,1,100,101,102]) {
      let seed=517;
      Math.random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
      const card=new CatchTest.InterludeLayer(label,manifest,label<100?"ic":"root");
      let attempts=0;
      do {
        card.draw(ctx);
        if (card.loading) await new Promise(done=>requestAnimationFrame(done));
        if (++attempts>500) throw Error("CATCH textures never ready");
      } while (card.loading);
      const logo=label<100, snow=label===102;
      const start=snow?15:11, wipe=snow?167:162, fade=snow?363:358;
      const duration=label===101?180:90;
      const frames=logo?[0,3,4,34,66,67,97,97.59,127,217,337,367,367.59,397,456,516,639,764]:
        [0,10,11,start,start+(snow?59:60),start+120,wipe,wipe+45,wipe+67.5,
          wipe+90,wipe+135,fade,fade+duration/2,fade+duration,fade+duration+180];
      const samples={},sounds=[];
      let elapsed=0;
      for (const frame of new Set(frames)) {
        // A sub-microsecond offset keeps the test on the intended side
        // of each boundary when converting between frames and milliseconds.
        const target=frame*1000/60+1e-6;
        const sound=card.advance(target-elapsed);
        if (sound!==undefined) sounds.push([frame,sound]);
        elapsed=target;
        calls=[];
        card.draw(ctx);
        const data=ctx.getImageData(0,0,1280,720).data;
        const pixel=(x,y)=>data[(1280*y+x)*4];
        let min=255,max=0;
        for (let i=0;i<data.length;i+=4) {
          min=Math.min(min,data[i]);
          max=Math.max(max,data[i]);
        }
        const order=[...new Set(calls.map(c=>c.name))];
        const first=calls.findIndex(c=>c.name.startsWith("catch_"));
        samples[frame]={min,max,order,sky:[pixel(50,50),pixel(1071,533),pixel(724,546),pixel(1071,523)],
          panel:pixel(300,400),text:pixel(300,120),
          snow:calls.filter(c=>c.name==="weather").length,
          back:first>0 && calls[0]?.name==="weather",
          front:first>=0 && calls.at(-1)?.name==="weather",
          logo:calls.filter(c=>c.name.startsWith("catch_"))};
      }
      records[label]={samples,sounds};
    }
    return records;
  },{bgs:manifest.bgs});
  const near=(a,b,t=2)=>assert(Math.abs(a-b)<=t,"expected "+b+" ± "+t+", got "+a);
  assert.deepEqual([...requests].sort(),[...Object.keys(plates),"weather","f0078"].sort());
  for (const label of [0,1]) {
    const {samples:s,sounds}=result[label];
    assert.deepEqual(sounds,[[4,9800]]);
    assert.equal(s[0].min,label===0?254:0);
    assert.equal(s[3].snow,0);
    assert(s[4].snow>0 && s[66].max>0);
    // At tick 30 of 60, the separately truncated exposure terms
    // produce level 191 for white-in and 64 for black-in.
    near(s[34].min,label===0?126:0);
    assert(s[34].max>s[34].min);
    for (const frame of [97,97.59,127,217,337,367,367.59]) {
      const t=s[frame];
      assert(t.back && t.front,"logo must sit between both snow passes");
      assert.deepEqual(t.logo.map(c=>c.name),["catch_ic","catch_wa2","catch_v","catch_h"]);
      const [ic,wa,v,h]=t.logo;
      // CATCH label 99 assigns the timer and sizes to integer locals
      // before placing the images. Check subframe input on both ramps.
      const ms=Math.trunc((frame-67)*1000/60);
      const alpha=ms<1000?Math.trunc(255*ms/1000):
        ms>4500?255-Math.trunc(255*(ms-4500)/1000):255;
      for(const call of t.logo) near(call.alpha*255,alpha,1e-6);
      const a=.9+.2*ms/5500,b=1.1-.2*ms/5500;
      assert.deepEqual(ic.args,[129,243,Math.trunc(512*b),Math.trunc(256*b)]);
      assert.deepEqual(wa.args,[186,224-Math.trunc(256*a),Math.trunc(512*a),Math.trunc(256*a)]);
      assert.deepEqual(v.args.slice(0,2),[167,Math.max(0,720-Math.trunc(720*ms/2500))]);
      assert.deepEqual(h.args.slice(0,2),[Math.max(0,800-Math.trunc(800*ms/2500)),237]);
    }
    near(s[217].panel,128);
    near(s[217].text,200);
    assert.equal(s[397].logo.length,0);
    assert(s[456].max>0 && s[456].max<s[397].max);
    assert.equal(s[516].max,0);
    assert.equal(s[639].snow,0);
    assert.equal(s[764].max,0);
  }
  for(const label of [100,101,102]) {
    const {samples:s,sounds}=result[label];
    const snow=label===102,start=snow?15:11,wipe=snow?167:162,fade=snow?363:358;
    const duration=label===101?180:90;
    assert.deepEqual(sounds,[[11,9801]]);
    assert.equal(s[10].max,0);
    near(s[start+(snow?59:60)].min,32);
    near(s[start+120].min,64);
    assert.equal(s[wipe].snow>0,snow);
    if(snow) assert(s[wipe].max>s[wipe].min && s[wipe+90].order.at(-1)==="weather");
    // Original f0078.bmp BGRA samples at (50,50), (1071,533), (724,546)
    // have RGB=A. At (1071,523) the bytes are [8,8,8,17], so exporting
    // R instead of A would darken our 50% wipe sample by 4–5 levels.
    for(const offset of [45,67.5,90]) {
      const a=s[wipe+offset];
      assert(a.order.includes("wipe"));
      const level=Math.trunc(255*offset/135);
      for(const [i,mask] of [0,108,255,17].entries()) {
        const blend=Math.min(1,Math.max(0,mask/255+level/128-1));
        const wanted=64+128*blend;
        if (snow) assert(a.sky[i]>=wanted-2,"snow must not darken sky");
        else near(a.sky[i],wanted);
      }
    }
    near(s[wipe+135].min,192);
    near(s[fade+duration/2].min,96);
    assert.equal(s[fade+duration].max,0);
    assert.equal(s[fade+duration+180].max,0);
  }
  console.log("CATCH 0/1/100/101/102: logo motion and depth, f0078, snow, light curves and sound passed");
} finally {await browser.close();}
