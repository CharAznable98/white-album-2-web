/** Measure the canvas at actual dialogue stops. Use a known opaque color on
 * every plate and never load event art, sprites, or speech for these cases. */
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {chromium} from "playwright-core";
import {newRoute} from "../src/engine/flow.ts";
import {cursorAt,isSave} from "../src/engine/store.ts";
import {cleanText} from "../src/engine/text.ts";
import {previewFast} from "./preview_fast.mjs";

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync)});
const scenes=[
  {scene:"2010",viewport:{width:390,height:844},dpr:2,
    stops:[[620,64],[637,64],[638,32],[643,32]]},
  {scene:"2019",viewport:{width:1280,height:720},dpr:1,
    stops:[[174,0],[1523,0]]},
  {scene:"3109",viewport:{width:844,height:390},dpr:2,
    stops:[[2211,96],[2214,64]]},
  {scene:"2402",before:4720,reset:4738,viewport:{width:1280,height:720},dpr:1,
    stops:[[4722,106],[4725,85],[4728,64],[4731,42],[4734,21]]},
  {scene:"2516",before:2343,reset:2358,viewport:{width:844,height:390},dpr:2,
    stops:[[2346,109],[2348,91],[2350,73],[2352,54],[2354,36],[2356,18]]},
];
const plate=[255,170,85],errors=[];
async function exercise({scene,before,reset,viewport,dpr,stops}) {
  const ops=JSON.parse(readFileSync("public/data/scenario/"+scene+".json","utf8")).ops;
  const script=readFileSync("public/data/scripts/root/"+scene+".txt","utf8").split(",");
  const p=await browser.newPage({viewport,deviceScaleFactor:dpr,isMobile:dpr>1,hasTouch:true,
    serviceWorkers:"block",locale:"zh-CN",reducedMotion:"reduce"});
  p.on("pageerror",e=>errors.push(e.message));
  p.setDefaultTimeout(6500);
  await p.route(/\/assets\/(sprites|audio)\/|\/t?v\d{6}/i,r=>r.abort());
  await p.route(/\/assets\/bgs\//,r=>r.fulfill({contentType:"image/svg+xml",body:
    '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720">'+
    '<rect width="100%" height="100%" fill="rgb('+plate.join(",")+')"/></svg>'}));
  // Wait for decoding independently of the sampled brightness. An unexpected
  // black result must be reported as a measured value, not an image timeout.
  await p.addInitScript(()=>{
    const draw=CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage=function(image,...args){
      const result=draw.call(this,image,...args);
      if(image instanceof HTMLImageElement && image.src.includes("b103200.")) window.plateReady=true;
      return result;
    };
  });
  await p.goto(base);
  const load=async(idx,exposure,cast={})=>{
    const blob={version:1,scope:"root",scene,idx,cursor:cursorAt(ops[idx]),route:newRoute(),
      sprites:{},positions:{},bg:null,bgStems:["b103200"],exposure,filter:null,
      at:new Date().toISOString(),label:"exposure",history:[],...cast};
    assert(isSave(blob));
    await p.evaluate(b=>localStorage.setItem("wa2.save.auto",JSON.stringify(b)),blob);
    await p.goto(base+"?exposure="+scene+"-"+idx+"-"+exposure);
    await p.getByRole("button",{name:/自动档/}).tap();
  };
  const check=async(idx,value,label,cleared=false)=>{
    assert.equal(ops[idx].t,"line");
    const message=cleanText(script[ops[idx].token]);
    await p.waitForFunction(({idx,message})=>{
      const state=window.__wa2;
      const body=document.querySelector(".dialogue.revealed .dialogue-body");
      return window.plateReady && state?.idx===idx && state.line===message.slice(0,16) &&
        body?.textContent.trim()===message && !state.bgFading;
    },{idx,message});
    const result=await p.evaluate(async()=>{
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      const cv=document.querySelector(".stage canvas"), ctx=cv.getContext("2d");
      const at=(x,y)=>Array.from(ctx.getImageData(x,y,1,1).data);
      const b=JSON.parse(localStorage.getItem("wa2.save.auto"));
      return {scene:b.scene,idx:b.idx,token:b.cursor.token,value:b.exposure,
        samples:[at(0,0),at(cv.width/2,cv.height/2),at(cv.width-1,cv.height-1)]};
    });
    const where=scene+"/"+idx+" "+label;
    assert.deepEqual([result.scene,result.idx,result.token,result.value],[scene,idx,ops[idx].token,value],where);
    const expected=plate.map(channel=>cleared?0:Math.round(channel*Math.min(255,2*value)/255));
    for(const actual of result.samples){
      assert.equal(actual[3],255,where+" opacity");
      assert.equal(actual[0],expected[0],where+" full-scale red channel");
      assert(expected.every((v,i)=>Math.abs(v-actual[i])<=1),where+" expected "+expected+" got "+actual);
    }
    return result.samples[1][0];
  };

  if (before===undefined) {
    for(const [idx,value] of stops) {
      await load(idx,undefined);
      await check(idx,value,"missing exposure");
    }
    // An explicit value supplied by newer saves always wins here.
    await load(stops[0][0],128);
    await check(stops[0][0],128,"saved override");
    await p.close();
    console.log(scene,stops.length,"legacy holds and saved override passed");
    return;
  }
  await load(before,128);
  await check(before,128,"initial");
  const levels=[];
  for(const [idx,value] of stops){
    await p.keyboard.press("Space");
    levels.push(await check(idx,value,"live"));
  }
  // The following scene clear is deliberately black with neutral exposure.
  await p.keyboard.press("Space");
  await check(reset,128,"reset",true);
  for(const previous of [0,undefined]){
    for(const [idx,value] of stops){
      await load(idx,previous);
      await check(idx,value,"old save "+previous);
    }
  }
  if (scene==="2402") {
    // The restored scene may show its preview until the actor decodes.
    // Both paths need exactly one light pass, including the handoff frame.
    const gate=Promise.withResolvers();
    let requested=false;
    await p.route(/\/assets\/sprites\/root\/aco001001\.png/,async r=>{
      requested=true;
      await gate.promise;
      await r.fulfill({contentType:"image/svg+xml",body:
        '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="720"><rect width="320" height="720" fill="lime"/></svg>'});
    });
    const verify=async center=>p.waitForFunction(center=>{
      const canvas=document.querySelector(".stage canvas");
      if (window.__wa2?.idx!==4728 || !window.plateReady || !canvas) return false;
      const ctx=canvas.getContext("2d");
      const pixel=x=>[...ctx.getImageData(x,canvas.height/2,1,1).data];
      const match=(actual,expected)=>expected.every((v,i)=>Math.abs(v-actual[i])<=1);
      return match(pixel(10),[128,85,43,255]) && match(pixel(canvas.width/2),center);
    },center);
    try {
      await load(4728,64,{sprites:{aco:"aco001001.tga"},positions:{aco:1},spriteStyle:{aco:{slot:0}}});
      await verify([128,85,43,255]);
      assert(requested,"pending actor must force the preview path");
    } finally {gate.resolve();}
    await verify([0,128,0,255]);
    console.log("2402 exposure stays at 64 through preview and actor decode");

    // Freeze requestAnimationFrame across a simulated background suspension.
    // A resumed FB should have exactly the same 30 updates and exit tick.
    await p.emulateMedia({reducedMotion:"no-preference"});
    const trace=async suspend=>{
      await load(before,128);
      await check(before,128,"initial");
      return p.evaluate(async suspend=>{
        const ctx=document.querySelector(".stage canvas").getContext("2d");
        const queued=[];
        // Let the already scheduled render callback enqueue its successor
        // on a controlled clock before starting the next script instruction.
        const first=new Promise(resolve=>requestAnimationFrame(resolve));
        window.requestAnimationFrame=cb=>queued.push(cb);
        await first;
        let now=performance.now();
        performance.now=()=>now;
        window.dispatchEvent(new KeyboardEvent("keydown",{key:" ",code:"Space"}));
        const red=[];
        for(let i=0;i<31;i++){
          if(i===5 && suspend) {
            Object.defineProperty(document,"hidden",{value:true,configurable:true});
            document.dispatchEvent(new Event("visibilitychange"));
            now+=8000;
            delete document.hidden;
            document.dispatchEvent(new Event("visibilitychange"));
          }
          now+=1000/60;
          for(const cb of queued.splice(0)) cb(now);
          red.push(ctx.getImageData(640,360,1,1).data[0]);
        }
        return red;
      },suspend);
    };
    const normal=await trace(false), resumed=await trace(true);
    const expected=Array.from({length:31},(_,i)=>{
      const tick=Math.min(30,i+1);
      return 2*(Math.floor(128*(30-tick)/30)+Math.floor(106*tick/30));
    });
    assert.deepEqual(normal,expected,"frame colors must match native integer blending");
    assert.deepEqual(resumed,normal,"background time advanced a visible fade");
    console.log("2402 foreground and resumed fade",normal.join(","));
  }
  await p.close();
  console.log(scene,"measured red levels",levels.join(","),"and",stops.length*2,"legacy restores passed");
}

try {
  for(const test of scenes) await exercise(test);
  assert.deepEqual(errors,[]);
} finally {await browser.close();await server?.close();}
