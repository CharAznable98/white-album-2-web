/** Real scene transitions, neutral stand-ins. Measure the stage pixel, not the
 * runner index: a new line can already be on screen while artwork is loading. */
import assert from "node:assert/strict";
import { existsSync,readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { cursorAt,isSave } from "../src/engine/store.ts";
import { newRoute } from "../src/engine/flow.ts";
import { previewFast } from "./preview_fast.mjs";
import { platePaths } from "./story_fixture.mjs";

const cases=[
  {scene:"1002",idx:944,next:947,bg:"b100401",target:"/assets/bgs/bak/b100501.png",width:1280},
  {scene:"1008_050",idx:342,next:345,bg:"b100502",target:"/assets/sprites/ic/set103212.png",width:768},
];
const wait=400;
const server=process.env.BASE ? null : await previewFast(0);
const home=process.env.BASE ?? "http://127.0.0.1:"+server.httpServer.address().port+"/";
const physical=await platePaths(home);
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});

function save({scene,idx,next,bg,width}) {
  const {ops}=JSON.parse(readFileSync("public/data/scenario/"+scene+".json"));
  assert.equal(ops[idx].t,"line");
  assert.equal(ops[next].t,"line");
  assert(ops.slice(idx+1,next).every(op=>["effect","speaker"].includes(op.t)));
  const sprite=width===768;
  const blob={scene,idx,scope:"root",version:1,cursor:cursorAt(ops[idx]),route:newRoute(),
    label:"image",at:new Date().toISOString(),bg:null,bgStems:[bg],filter:null,
    sprites:sprite?{set:"set010307.tga"}:{},positions:sprite?{set:1}:{}};
  assert(isSave(blob));
  return blob;
}

async function run(example,mode) {
  const {scene,idx,next,width}=example;
  const target=physical(example.target);
  const phone=width===768;
  // Disable artwork fades so both scenarios isolate the network delay.
  const p=await browser.newPage({viewport:phone?{width:390,height:844}:{width:1280,height:720},
    isMobile:phone,hasTouch:phone,deviceScaleFactor:phone?2:1,
    serviceWorkers:"block",reducedMotion:"reduce"});
  p.setDefaultTimeout(5500);
  const errors=[],calls=[],priorities=[];
  p.on("pageerror",e=>errors.push(e.message));
  const cdp=await p.context().newCDPSession(p);
  await cdp.send("Network.enable");
  cdp.on("Network.requestWillBeSent",({request})=>{
    if(new URL(request.url).pathname===target) priorities.push(request.initialPriority);
  });
  await p.route(/\/assets\/(?:bgs|sprites)\//i,async route=>{
    const path=new URL(route.request().url()).pathname;
    const wanted=path===target;
    if (wanted) {
      calls.push(route.request());
      await delay(wait);
    } else if (mode==="warm" && (path.endsWith("/"+example.bg+".png") ||
                                path.endsWith("/"+example.bg+".webp"))) {
      // Hold the current background back long enough to distinguish a
      // timer started on line mount from a timer started after first paint.
      await delay(350);
    }
    const w=wanted?width:path.includes("/sprites/")?512:1280;
    const fill=wanted?"#d0d0d0":"#202020";
    if (!p.isClosed()) await route.fulfill({contentType:"image/svg+xml",
      body:'<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="720">'+
        '<rect width="100%" height="100%" fill="'+fill+'"/></svg>'});
  });
  await p.addInitScript(({blob,target,mode})=>{
    Object.defineProperty(navigator,"connection",{value:{
      effectiveType:mode==="3g"?"3g":"4g",saveData:mode==="saveData",downlink:10,rtt:50,
    }});
    localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
    localStorage.setItem("wa2.settings",JSON.stringify({lang:"cn",skipUnread:true,textSpeed:48}));
    const probe=window.imageProbe={sources:[],old:0,advance:0,paint:0};
    const proto=HTMLImageElement.prototype;
    const src=Object.getOwnPropertyDescriptor(proto,"src");
    Object.defineProperty(proto,"src",{...src,set(value){
      if (new URL(value,location.href).pathname===target) {
        const sample={at:performance.now(),priority:this.fetchPriority,loaded:0};
        probe.sources.push(sample);
        this.addEventListener("load",()=>{
          sample.loaded=performance.now();
          sample.finalPriority=this.fetchPriority;
        },{once:true});
        const observer=new MutationObserver(()=>{
          if(!this.hasAttribute("src")) {sample.removed=performance.now();observer.disconnect();}
        });
        observer.observe(this,{attributes:true,attributeFilter:["src"]});
      }
      src.set.call(this,value);
    }});
    addEventListener("keydown",e=>{
      if (e.code==="Space") probe.advance=performance.now();
    },true);
    const frame=()=>{
      const canvas=document.querySelector(".stage canvas");
      if(canvas && window.__wa2?.line) {
        const red=canvas.getContext("2d").getImageData(640,360,1,1).data[0];
        if(!probe.old && red===32) probe.old=performance.now();
        if(red===208) {probe.paint=performance.now();return;}
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  },{blob:save(example),target,mode});
  try {
    await p.goto(home);
    await p.getByRole("button",{name:/自动档/}).click();
    await p.waitForFunction(idx=>window.__wa2?.idx===idx && window.imageProbe.old &&
      window.__wa2.reveal>=window.__wa2.textLen && !window.__wa2.truncated,idx);
    const cold=mode==="3g" || mode==="saveData";
    if(cold) {
      await p.waitForTimeout(950);
      assert.equal(calls.length,0,mode+" unexpectedly prefetched "+target);
    } else {
      await p.waitForFunction(()=>window.imageProbe.sources.length);
      if(mode==="warm") await p.waitForFunction(()=>window.imageProbe.sources[0].loaded);
      else await p.waitForTimeout(60);
      const before=await p.evaluate(()=>window.imageProbe);
      assert.equal(before.paint,0,"preload changed the live stage");
      assert.equal(before.sources[0].priority,"low");
      const stable=before.sources[0].at-before.old;
      assert(stable>=400,"image load competed with the current line after "+Math.round(stable)+"ms");
      assert.equal(priorities[0],"Low");
      if(mode!=="warm") assert.equal(before.sources[0].loaded,0);
    }
    if (mode==="skip") {
      await p.keyboard.press("s");
      await p.waitForFunction(()=>document.querySelector('button[aria-pressed=true]'));
      await p.waitForFunction(next=>window.__wa2.idx>=next,next);
      await p.keyboard.press("s");
    } else await p.keyboard.press("Space");
    await p.waitForFunction(next=>window.__wa2.idx===next && window.imageProbe.paint,next);
    const {sources,advance,paint}=await p.evaluate(()=>window.imageProbe);
    assert.deepEqual(errors,[]);
    if(mode==="skip") {
      assert.equal(calls.length,2);
      assert.equal(calls[0].failure()?.errorText,"net::ERR_ABORTED");
      assert.equal(calls[1].failure(),null);
      assert(sources[0].removed && !sources[0].loaded && sources[1].loaded,
        "cancel should leave the demanded image intact");
      assert.notEqual(sources[1].priority,"low");
      return;
    }
    assert.equal(calls.length,1,mode+" duplicate transfer");
    assert.equal(sources.length,1,mode+" duplicate Image");
    assert(advance>0 && paint>=advance);
    const sample=sources[0],elapsed=paint-advance;
    if(cold) {
      assert(sample.at>=advance && elapsed>=wait-5);
      assert.notEqual(sample.priority,"low");
    } else if(mode==="reuse") {
      assert(sample.at<advance && sample.loaded>advance);
      assert.equal(sample.finalPriority,"high","stage did not promote the pending preload");
    } else {
      assert(sample.loaded<advance);
      assert(elapsed<wait/2,"warm stage still waited "+elapsed+"ms");
    }
    return Math.round(elapsed);
  } finally {await p.close();}
}

try {
  for (const example of cases) {
    const cold=await run(example,"3g");
    const saver=await run(example,"saveData");
    console.log(example.scene,"on-demand (3G / Save-Data)",cold,saver,"ms");
    if(process.argv.includes("--baseline")) continue;
    const warm=await run(example,"warm");
    const reuse=await run(example,"reuse");
    assert(cold-warm>wait*.65);
    await run(example,"skip");
    console.log(example.scene,"preloaded / in-flight reuse",warm,reuse,"ms, skip cancelled");
  }
} finally {await browser.close();await server?.close();}
