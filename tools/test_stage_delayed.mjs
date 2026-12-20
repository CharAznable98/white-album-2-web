/** Synthetic art replacing three real LSCR cuts. Exercise the production
 * drawing and input path, including the explicit WAIT after an async B2. */
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {chromium} from "playwright-core";
import {previewFast} from "./preview_fast.mjs";
import {cursorAt,isSave} from "../src/engine/store.ts";
import {newRoute} from "../src/engine/flow.ts";

const asyncPlate=["2312",401,405,"b106011","b100401",60];
const portrait=["1008_050",342,345,"set103212","b100502",60];
const cut=["1002",944,947,"b100501","b100401",30];
const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});
const manifest=await (await fetch(new URL("data/manifest.json",base))).json();
const old=32,goal=208;

async function exercise(shot,mode) {
  const [scene,idx,next,target,bg,ticks]=shot;
  const {ops,visuals}=JSON.parse(readFileSync("public/data/scenario/"+scene+".json"));
  if(shot===asyncPlate) {
    const [image,pan]=visuals[402];
    assert.deepEqual([image.ev,image.wait,image.fade,image.stems[0],pan.ev,ops[402].rec],
      ["img",false,60,target,"pan",{ev:"wait",frames:60}]);
  }
  const actor=shot===portrait;
  const manual=mode==="manual",retrying=mode==="retry" || manual;
  const failed=mode==="offline" || mode==="auto";
  const duration=ticks*1000/60;
  const blob={scene,idx,scope:"root",version:1,cursor:cursorAt(ops[idx]),route:newRoute(),
    at:new Date().toISOString(),label:mode,bg:null,bgStems:[bg],filter:null,
    sprites:actor?{set:"set010307.tga"}:{},positions:actor?{set:1}:{}};
  assert(isSave(blob));
  const p=await browser.newPage({serviceWorkers:"block",reducedMotion:"no-preference",
    hasTouch:true,isMobile:actor,viewport:actor?{width:390,height:844}:{width:1280,height:720},
    deviceScaleFactor:actor?2:1});
  p.setDefaultTimeout(6500);
  const gate=Promise.withResolvers(),requested=Promise.withResolvers(),errors=[],calls=[];
  p.on("pageerror",e=>errors.push(e.message));
  // previewFast has no compressed variants. Exercise the same fallback
  // branch there via a synthetic manifest entry. A supplied BASE keeps
  // its own production index (including the actual release version).
  if (!server) await p.route("https://static.cloudflareinsights.com/**",route=>route.abort());
  const mockCompact=shot===cut && !!server;
  if(mockCompact) await p.route(/\/data\/manifest\.json(?:\?|$)/,r=>r.fulfill({
    json:{...manifest,losslessPlates:["assets/bgs/bak/"+target+".png"]}
  }));
  await p.route(/\/assets\/(bgs|sprites|save-previews)\//,async route=>{
    const {pathname,search}=new URL(route.request().url());
    const match=pathname.match(/\/([^/]+)\.(webp|png)$/i);
    const wanted=match?.[1].toLowerCase()===target;
    if(wanted) {
      calls.push([match[2],search]);
      // Test both a broken compact transfer and the original's retry.
      if(shot===cut && match[2]==="webp") return route.abort();
      if(failed) {
        requested.resolve();
        return route.abort();
      }
      if(retrying && !search.includes("wa2-retry=")) return manual ?
        route.fulfill({status:404,contentType:"text/plain",body:"missing"}) : route.abort();
      requested.resolve();
      await gate.promise;
    }
    const w=pathname.includes("/sprites/")?640:1280,c=wanted?goal:old;
    if(!p.isClosed()) await route.fulfill({contentType:"image/svg+xml",
      body:'<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="720">'+
        '<rect width="100%" height="100%" fill="rgb('+[c,c,c]+')"/></svg>'});
  });
  await p.addInitScript(blob=>{
    // Long reading sessions can fill the default Resource Timing buffer.
    if (blob.label==="manual") performance.setResourceTimingBufferSize(0);
    Object.defineProperty(navigator,"connection",{value:{effectiveType:"3g",saveData:true}});
    localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
    localStorage.setItem("wa2.settings",JSON.stringify({lang:"cn",textSpeed:48,autoDelay:600}));
    const proto=CanvasRenderingContext2D.prototype,clear=proto.clearRect;
    window.clears=0;
    proto.clearRect=function(...args) {
      if(this.canvas.matches(".stage > canvas")) window.clears++;
      return clear.apply(this,args);
    };
    const sample=window.sample=()=>{
      const canvas=document.querySelector(".stage > canvas");
      const red=canvas.getContext("2d").getImageData(canvas.width/2,canvas.height/2,1,1).data[0];
      return {red,t:performance.now(),idx:window.__wa2?.idx,line:!!window.__wa2?.line,clears:window.clears};
    };
    window.watch=()=>{
      window.track=[];
      function frame(){window.track.push(sample());requestAnimationFrame(frame);}
      frame();
    };
  },blob);
  try {
    await p.goto(base);
    await p.getByRole("button",{name:/自动档/}).click();
    await p.waitForFunction(({idx,old})=>window.__wa2?.idx===idx && window.sample().red===old &&
      window.__wa2.reveal>=window.__wa2.textLen && !window.__wa2.truncated,{idx,old});
    assert.equal(calls.length,0);
    if(failed) await p.evaluate(()=>Object.defineProperty(navigator,"onLine",{value:false}));
    await p.evaluate(()=>window.watch());
    if(mode==="auto") await p.locator('[data-tool="auto"]').click();
    else await p.keyboard.press("Space");
    const indicator=p.locator('.load-row[data-kind="image"]');
    if(manual) {
      await indicator.locator('[role="status"]').waitFor();
      assert.equal(await indicator.getAttribute("data-failure"),"missing");
      await indicator.getByRole("button",{name:"重试画面"}).tap();
    }
    await Promise.race([requested.promise,p.waitForTimeout(4200).then(()=>{
      throw Error("delayed request missing "+scene+" "+JSON.stringify(calls));
    })]);
    assert(calls.length,"expected delayed request "+scene);
    const line=()=>p.waitForFunction(next=>window.__wa2.idx===next && !!window.__wa2.line,next);
    if (failed) {
      // No retry or network recovery. The authored fade ends as usual.
      await line();
      await indicator.locator('[role="status"]').waitFor();
      assert.equal(await indicator.getAttribute("data-failure"),"offline");
      await p.waitForFunction(()=>window.__wa2.reveal===window.__wa2.textLen);
      if (mode!=="auto") await p.keyboard.press("Space");
      await p.waitForFunction(next=>window.__wa2.idx===next+1 && !!window.__wa2.line,next);
      const track=await p.evaluate(()=>window.track);
      assert(track.every(x=>x.red===old),"previous frame lost without connectivity");
      assert.equal(calls.filter(([ext])=>ext==="png").length,1);
      assert.deepEqual(errors,[]);
      console.log(scene,mode,"continued to",next+1,"while offline");
      return;
    }
    if(retrying) {
      const retry=await p.evaluate(()=>window.sample());
      assert.equal(retry.red,old,scene+" previous frame was erased by a failed transfer");
      assert(calls.at(-1)[1].includes("wa2-retry="));
    }
    if(mode==="partial") {
      // Release near the middle. The blend must begin at its current
      // elapsed fraction, not zero, and finish on the original clock.
      await p.waitForTimeout(duration*.4);
    } else {
      if(mode==="skip") {
        await p.waitForTimeout(170);
        await p.touchscreen.tap(actor?200:640,actor?400:360);
      }
      await line();
      if(mode==="normal") await indicator.getByRole("progressbar").waitFor();
      await p.waitForTimeout(130);
      const held=await p.evaluate(()=>window.sample());
      assert.equal(held.red,old);
      assert.equal(held.idx,next,"retry or skip advanced an extra line");
    }
    const release=await p.evaluate(()=>performance.now());
    gate.resolve();
    await p.waitForFunction(({next,goal})=>window.track.some(x=>x.red===goal && x.idx===next && x.line),{next,goal});
    const track=await p.evaluate(()=>window.track);
    const visible=track.filter(x=>x.t>=release);
    const ms=visible.find(x=>x.red===goal).t-release;
    const lineMs=track.find(x=>x.idx===next && x.line).t-track[0].t;
    if(mode==="skip") assert(lineMs<duration-120,scene+" tap did not skip the fade");
    else assert(lineMs>=duration-100 && lineMs<duration+360,scene+" dialogue delay "+lineMs);
    if(mode==="partial") {
      const first=visible.find(x=>x.red>old);
      assert(first.red>old+(goal-old)*.27 && first.red<goal,"fade did not resume partway");
      assert(ms<duration*.86,scene+" restarted transition");
    } else {
      assert(ms<350,scene+" replayed a transition");
      assert(visible.every(x=>[old,goal].includes(x.red)),"unexpected late intermediate frame");
    }
    assert(track.every(x=>x.red>=old),"blank screen");
    assert(!await indicator.count(),"stale loading status");
    const compact=mockCompact || manifest.losslessPlates?.some(p=>p.endsWith("/"+target+".png"));
    const expected=actor?["png"]:shot===cut ? [...(compact?["webp"]:[]),"png",...(retrying?["png"]:[])]
      :[compact?"webp":"png"];
    assert.deepEqual(calls.map(c=>c[0]),expected);
    assert.deepEqual(errors,[]);
    console.log(scene,mode,"line ms",Math.round(lineMs),"ms after release",Math.round(ms),expected);
  } finally {gate.resolve();await p.close();}
}
try {
  if (!process.argv.includes("--offline-only")) {
    await exercise(cut,"manual");
    for(const shot of [asyncPlate,portrait]) for(const mode of ["normal","skip","partial"]) await exercise(shot,mode);
    await exercise(cut,"normal");
    await exercise(cut,"retry");
  }
  await exercise(cut,"offline");
  await exercise(cut,"auto");
} finally {await browser.close();await server?.close();}
