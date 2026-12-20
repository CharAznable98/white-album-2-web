/** Browser checks using the shipped PNG atlases and a neutral backing plate.
 * No screenshots or character art are needed. Observe native drawImage calls
 * and verify that the decoded weather actually changes the canvas pixels. */
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {chromium} from "playwright-core";
import {newRoute} from "../src/engine/flow.ts";
import {cursorAt,isSave} from "../src/engine/store.ts";
import {previewFast} from "./preview_fast.mjs";

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync)});
const read=name=>JSON.parse(readFileSync("public/data/"+name+".json","utf8"));
const rain="雨640x360", petals=["sakura1_2","sakura2","sakura3"];
const atlas=read("manifest").animations[rain].frames;
const dimensions={[rain]:[3328,2304],sakura1_2:[1536,256],sakura2:[384,64],sakura3:[192,32],weather:[64,128]};
const errors=[];

function probe(names) {
  // Seed the particle generator so the sparse 32-petal cue exercises all
  // three depth bands. Do not replace the clock or the image decoder.
  let seed=2;
  window.resetWeatherSeed=()=>{seed=2;};
  Math.random=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/2**32);
  const proto=CanvasRenderingContext2D.prototype;
  const clear=proto.clearRect,draw=proto.drawImage;
  const stats=window.atlasProbe={clears:0,frames:[],sheets:{}};
  proto.clearRect=function(...args){
    if(this.canvas.matches(".stage > canvas")) stats.clears++;
    return clear.apply(this,args);
  };
  proto.drawImage=function(image,...args){
    const result=draw.call(this,image,...args);
    if(image instanceof HTMLImageElement && this.canvas.matches(".stage > canvas")){
      const name=decodeURIComponent(new URL(image.src).pathname.split("/").pop()).split(".")[0];
      if(names.includes(name)){
        stats.sheets[name]=[image.naturalWidth,image.naturalHeight];
        let frame=stats.frames.at(-1);
        if(frame?.id!==stats.clears && stats.frames.length<40){
          const matrix=this.getTransform();
          frame={id:stats.clears,scale:[matrix.a,matrix.d],calls:[]};
          stats.frames.push(frame);
        }
        if(frame?.id===stats.clears) frame.calls.push([name,...args]);
      }
    }
    return result;
  };
}

function checkCells(kind,frames,dpr,still=true) {
  const sizes=new Set();
  for(const frame of frames){
    assert.deepEqual(frame.scale,[dpr,dpr]);
    for(const [name,x,y,w,h,left,top,width,height] of frame.calls){
      if(kind===0){
        assert.equal(name,rain);
        const entry=atlas.find(t=>t[0]===x && t[1]===y);
        assert(entry);
        assert.deepEqual([w,h,left,top,width,height],
          [entry[2],entry[3],640+entry[4]*2,360+entry[5]*2,w*2,h*2]);
      } else if(kind===1){
        const cell=[128,32,16][petals.indexOf(name)];
        assert.deepEqual([w,h,width,height],[cell,cell,cell,cell]);
        assert(x%cell===0 && y%cell===0 && x>=0 && x<12*cell && (y===0 || y===cell));
      } else {
        assert.equal(name,"weather");
        assert.deepEqual([x,y,w,h],[0,32,32,32]);
        assert(width===height && width>0);
        if(kind===3) assert((width>=8 && width<=36 && width%4===0) ||
          (width>=36 && width<=130 && width%2===0) || (width>=484 && width<=514 && width%2===0));
      }
      sizes.add(width);
    }
  }
  if(kind===1) assert.deepEqual([...sizes].sort((a,b)=>a-b),[16,32,128]);
  if(kind===3) assert(Math.max(...sizes)>=484 && Math.min(...sizes)<=36,"snow depth bands");
  if(kind===0 && still) assert.deepEqual(frames[0].calls[0],[rain,1,1,606,360,60,-2,1212,720]);
}

async function exercise(kind,width,height,dpr) {
  const p=await browser.newPage({viewport:{width,height},deviceScaleFactor:dpr,
    isMobile:width<1000,hasTouch:true,serviceWorkers:"block",reducedMotion:"reduce"});
  p.setDefaultTimeout(7000);
  p.on("pageerror",e=>errors.push(e.message));
  const names=kind===0?[rain]:kind===1?petals:["weather"];
  const gate=Promise.withResolvers(),requested=new Set();
  await p.addInitScript(probe,Object.keys(dimensions));
  await p.route(/\/t?v\d{6}|\/assets\/sprites\//i,r=>r.abort());
  await p.route(/\/assets\/bgs\//,async r=>{
    const file=decodeURIComponent(new URL(r.request().url()).pathname.split("/").pop());
    if(/^t?v\d{6}/i.test(file)) return r.abort();
    if(/^b\d+\./i.test(file)) return r.fulfill({contentType:"image/svg+xml",
      body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="100%" height="100%" fill="#101010"/></svg>'});
    if(names.includes(file.split(".")[0])) {
      requested.add(file);
      await gate.promise;
    }
    return r.continue();
  });
  const clears=n=>p.evaluate(n=>new Promise(done=>{
    const before=window.atlasProbe.clears;
    function tick(){if(--n>0) requestAnimationFrame(tick); else done(window.atlasProbe.clears-before);}
    requestAnimationFrame(tick);
  }),n);
  try {
    const scene="2002",idx=234;
    const [sx,sy,count]=({0:[10,10,128],1:[15,10,32],3:[-2,20,256],4:[10,10,128],6:[3,7,180]})[kind];
    const weather={kind,sx,sy,count,enabled:true,filled:kind!==0,persistent:kind===6,layer:2,depth:kind===6?5:0};
    const blob={scene,idx,scope:"root",version:1,cursor:cursorAt(read("scenario/"+scene).ops[idx]),
      route:newRoute(),weather,bg:null,bgStems:["b103200"],sprites:{},positions:{},filter:null,
      label:"weather",at:new Date().toISOString(),history:[]};
    assert(isSave(blob));
    await p.goto(base);
    await p.evaluate(blob=>localStorage.setItem("wa2.save.auto",JSON.stringify(blob)),blob);
    await p.reload();
    await p.getByRole("button",{name:/自动档/}).tap();
    await p.waitForFunction(i=>window.__wa2?.idx===i &&
      document.querySelector(".stage canvas").getContext("2d").getImageData(50,50,1,1).data[0]===16,idx);
    assert(await clears(12)>=9,"stage stopped polling delayed atlases");
    assert.deepEqual([...requested].sort(),names.map(n=>n+".png").sort());
    assert.equal(await p.evaluate(()=>window.atlasProbe.frames.length),0);
    gate.resolve();
    await p.waitForFunction(n=>Object.keys(window.atlasProbe.sheets).length===n,names.length);
    await clears(4);
    assert.equal(await clears(18),0,"reduced weather did not become idle");
    const stats=await p.evaluate(()=>{
      const cv=document.querySelector(".stage canvas"),ctx=cv.getContext("2d");
      const pixels=ctx.getImageData(0,0,cv.width,cv.height).data;
      let changed=0;
      for(let i=0;i<pixels.length;i+=4) if(pixels[i]!==16 || pixels[i+1]!==16 || pixels[i+2]!==16) changed++;
      return {...window.atlasProbe,changed,canvas:[cv.width,cv.height]};
    });
    assert.deepEqual(stats.canvas,[1280*dpr,720*dpr]);
    assert(stats.changed>100,"weather did not reach the visible canvas");
    for(const name of names) assert.deepEqual(stats.sheets[name],dimensions[name]);
    checkCells(kind,stats.frames,dpr);
    // Change the actual media query on the same page in both directions.
    await p.evaluate(()=>window.resetWeatherSeed());
    await p.emulateMedia({reducedMotion:"no-preference"});
    await p.waitForFunction(n=>window.atlasProbe.frames.length>=n+16,stats.frames.length);
    const live=await p.evaluate(n=>window.atlasProbe.frames.slice(n),stats.frames.length);
    assert.notDeepEqual(live[0].calls,live.at(-1).calls,"animation frozen");
    checkCells(kind,live,dpr,false);
    await p.emulateMedia({reducedMotion:"reduce"});
    await clears(6);
    assert.equal(await clears(18),0,"weather kept redrawing after switching back to reduced motion");
    assert.equal(await p.evaluate(()=>window.__wa2.idx),idx);
    console.log("Weather",kind,width+"x"+height,"DPR",dpr,"late atlas, idle frame and motion passed");
  } finally {gate.resolve();await p.close();}
}

// 1010_030 PC 920 has no normal sprite. The two original layer commands
// are played against synthetic plates. The left half is transparent and
// the right half opaque, so simultaneous near/far snow is measurable.
async function overlaySnow(width,height,dpr) {
  const scene="1010_030",idx=920;
  const program=read("scenario/"+scene);
  const {kind,sx,sy,count,layer,mode,filled}=program.ops[919].rec;
  const blob={scene,idx,scope:"root",version:1,cursor:cursorAt(program.ops[idx]),
    route:newRoute(),weather:{kind,sx,sy,count,layer,filled,persistent:mode===1,enabled:true},
    bg:null,sprites:{},positions:{},filter:null,label:"stack",at:new Date().toISOString(),history:[]};
  assert(isSave(blob));
  const p=await browser.newPage({viewport:{width,height},deviceScaleFactor:dpr,
    isMobile:width<1000,hasTouch:true,serviceWorkers:"block",reducedMotion:"reduce"});
  p.setDefaultTimeout(7000);
  p.on("pageerror",e=>errors.push(e.message));
  try {
    // Only weather.png may be fetched from the real scene assets.
    const seen=new Set();
    const panel=Promise.withResolvers();
    await p.route(/\/assets\/(sprites|bgs)\//,async r=>{
      const file=decodeURIComponent(new URL(r.request().url()).pathname.split("/").pop());
      if(file==="weather.png") {
        seen.add(file);
        return r.continue();
      }
      if(file!=="v101204_bg.png" && file!=="v101204_chr.png") return r.abort();
      seen.add(file);
      if (file==="v101204_chr.png") await panel.promise;
      const rect=file==="v101204_bg.png"
        ? '<rect width="1280" height="720" fill="#101010"/>'
        : '<rect x="640" width="640" height="720" fill="#505050"/>';
      return r.fulfill({contentType:"image/svg+xml",
        body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720">'+rect+'</svg>'});
    });
    await p.addInitScript(probe,["weather","v101204_bg","v101204_chr"]);
    await p.addInitScript(()=>{
      const ctx=CanvasRenderingContext2D.prototype;
      const draw=ctx.drawImage;
      ctx.drawImage=function(image,...args){
        if (this.canvas.matches(".stage > canvas") && image instanceof HTMLImageElement &&
            new URL(image.src).pathname.endsWith("/v101204_chr.png") && matchMedia("(prefers-reduced-motion: reduce)").matches) {
          window.behindPanel=this.getImageData(0,0,this.canvas.width,this.canvas.height).data;
        }
        return draw.call(this,image,...args);
      };
    });
    await p.goto(base);
    await p.evaluate(save=>localStorage.setItem("wa2.save.auto",JSON.stringify(save)),blob);
    await p.reload();
    try {
      const background=p.waitForResponse("**/v101204_bg.png");
      const foreground=p.waitForRequest("**/v101204_chr.png");
      await p.getByRole("button",{name:/自动档/}).tap();
      await Promise.all([background,foreground]);
      await p.waitForFunction(idx=>window.__wa2?.idx===idx,idx);
      // The background and both snow passes are usable before the actor
      // arrives. Verify them before releasing the foreground response.
      await p.waitForFunction(()=>window.atlasProbe.frames.at(-1)?.calls.some(c=>c[0]==="weather"));
      const before=await p.evaluate(()=>window.atlasProbe.frames.at(-1).calls);
      assert.equal(before[0][0],"v101204_bg");
      assert(before.slice(1).every(c=>c[0]==="weather"),"foreground appeared before its response");
      assert(before.some(c=>c[7]<36) && before.some(c=>c[7]>36),"missing near or far snow");
      await p.evaluate(()=>{window.atlasProbe.frames=[];});
    } finally { panel.resolve(); }
    await p.waitForFunction(idx=>window.__wa2?.idx===idx && window.behindPanel &&
      Object.keys(window.atlasProbe.sheets).length===3,idx);
    const data=await p.evaluate(()=>{
      const cv=document.querySelector(".stage canvas");
      const before=window.behindPanel;
      const after=cv.getContext("2d").getImageData(0,0,cv.width,cv.height).data;
      let left=0,right=0,far=0,hidden=0,near=0;
      for(let i=0;i<after.length;i+=4) {
        const rear=before[i],final=after[i];
        if ((i/4)%cv.width<cv.width/2) {
          if(rear===16 && final===16) left++;
          if(rear>20 && final===rear) far++;
        } else {
          if(rear===16 && final===80) right++;
          if(rear>20 && final===80) hidden++;
          if(rear===16 && final>84) near++;
        }
      }
      return {left,right,far,hidden,near,frame:window.atlasProbe.frames.at(-1),
        weather:window.atlasProbe.sheets.weather};
    });
    assert.deepEqual([...seen].sort(),["v101204_bg.png","v101204_chr.png","weather.png"]);
    assert.deepEqual(data.weather,dimensions.weather);
    const checkOrder=({calls,scale})=>{
      assert.deepEqual(scale,[dpr,dpr]);
      assert.equal(calls[0][0],"v101204_bg");
      const panel=calls.findIndex(c=>c[0]==="v101204_chr");
      assert(panel>1 && panel<calls.length-1,"missing snow pass around the foreground");
      assert(calls.slice(1,panel).every(c=>c[0]==="weather" && c[7]<=36));
      assert(calls.slice(panel+1).every(c=>c[0]==="weather" && c[7]>=36));
    };
    checkOrder(data.frame);
    assert(data.left>1000 && data.right>1000,"missing neutral plates");
    assert(data.far>100 && data.hidden>100 && data.near>100,
      "expected visible far snow, occluded snow and foreground snow");
    await p.evaluate(()=>{window.atlasProbe.frames=[];});
    await p.emulateMedia({reducedMotion:"no-preference"});
    await p.waitForFunction(()=>window.atlasProbe.frames.length>=6);
    const live=await p.evaluate(()=>window.atlasProbe.frames.slice(0,6));
    for(const frame of live) checkOrder(frame);
    assert.notDeepEqual(live[0].calls,live.at(-1).calls,"layered snow stayed still");
    console.log("Layered snow",width+"x"+height,"DPR",dpr,"far/hidden/near",data.far,data.hidden,data.near);
  } finally {await p.close();}
}

try {
  await overlaySnow(1280,720,1);
  await overlaySnow(390,844,2);
  for(const args of [[1,844,390,2],[3,390,844,2],[4,568,320,1],[6,320,568,1],[0,1280,720,1]]) await exercise(...args);
  assert.deepEqual(errors,[]);
} finally {await browser.close();await server?.close();}
