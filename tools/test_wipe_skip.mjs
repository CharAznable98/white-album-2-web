// Real 1001 PC15 -> 23, including PC19's chroma change and the single
// black exposure tick at PC20. A tap during loading must release f0070.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium} from "playwright-core";
import {previewFast} from "./preview_fast.mjs";

const server=process.env.BASE ? null : await previewFast(0,{productionMedia:true});
const base=process.env.BASE??server.resolvedUrls.local[0];
const browser=await chromium.launch({args:["--mute-audio"],executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome","/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync)});

async function run(mode) {
  const p=await browser.newPage({locale:"zh-CN",isMobile:true,hasTouch:true,viewport:{width:390,height:844},
    reducedMotion:"no-preference",serviceWorkers:"block"});
  const errors=[],requests=[];
  p.on("pageerror",e=>errors.push(e.message));
  p.setDefaultTimeout(15000);
  const mask=/\/f0070\.(png|webp)(?:\?|$)/;
  const gate=Promise.withResolvers();
  if (mode==="stalled") await p.route(mask,async route=>{
    await gate.promise;
    if (!p.isClosed()) await route.continue();
  });
  p.on("request",r=>{if(mask.test(r.url())) requests.push(r)});
  await p.addInitScript(()=>{
    Object.defineProperty(navigator,"connection",{value:Object.assign(new EventTarget(),
      {type:"cellular",effectiveType:"3g",saveData:false})});
    const m=window.marks={};
    const mark=key=>m[key]??=Math.round(performance.now());
    addEventListener("pointerup",()=>{
      const pc=window.__wa2?.idx;
      if(pc===15 || pc===17) mark("tap"+pc);
    },true);
    // Follow the next plate through the grayscale canvas to the visible
    // stage. A decoded texture by itself is not evidence of a display.
    const layers=new WeakSet(),draw=CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage=function(img,...args) {
      const result=draw.call(this,img,...args);
      if(/\/f0070\./.test(img.src??"")) mark("wipe");
      if(/\/b102210\./.test(img.src??"") || layers.has(img)) {
        layers.add(this.canvas);
        if(this.globalAlpha && this.canvas.isConnected && this.canvas.matches(".stage > canvas")) mark("plate");
      }
      return result;
    };
    function tick() {
      const pc=window.__wa2?.idx;
      if(pc>=17 && pc<=23) mark("pc"+pc);
      if(pc===23 && document.querySelector(".dialogue-body")?.innerText.trim()) mark("line");
      if(!m.line) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  });
  const tap=()=>p.touchscreen.tap(175,180);
  const wait=pc=>p.waitForFunction(i=>window.__wa2?.idx===i,pc);
  try {
    await p.goto(base,{waitUntil:"domcontentloaded"});
    const session=await p.context().newCDPSession(p);
    await session.send("Network.enable");
    await session.send("Network.setCacheDisabled",{cacheDisabled:true});
    await session.send("Network.emulateNetworkConditions",{offline:false,latency:140,
      downloadThroughput:180000,uploadThroughput:125000,connectionType:"cellular3g"});
    await p.getByRole("button",{name:"新游戏",exact:true}).tap();
    await wait(4);
    await p.waitForTimeout(350);
    await tap();
    await p.waitForFunction(()=>document.querySelector(".videohole video")?.currentTime>=.36);
    await p.locator(".mvhint:not(.film-quality)").tap();
    const fast=mode==="loading" || mode==="stalled";
    if(fast) for(const pc of [6,9]) {
      await wait(pc);
      await p.waitForTimeout(310);
      await tap();
    }
    for(const pc of [12,15]) {
      await wait(pc);
      await p.locator(".dialogue.revealed").waitFor();
      await p.waitForTimeout(fast?320:1800);
      await tap();
    }
    await wait(17);
    if(mode==="loading") {
      await p.waitForTimeout(260);
      assert.equal(requests.length,1,"mask was not in flight");
      assert(!await p.evaluate(()=>window.marks.wipe),"mask was already painted");
      await tap();
    } else if(mode==="playing") {
      await p.waitForFunction(()=>window.marks.wipe);
      await p.waitForTimeout(250);
      await tap();
    }
    await p.waitForFunction(()=>window.marks.line && window.marks.plate);
    const m=await p.evaluate(()=>window.marks);
    console.log(mode,m);
    assert.equal(requests.length,1,"repeated wipe transfer");
    assert(m.plate<=m.line,"line shown over the old frame");
    assert(m.line-m.pc22>=500,"the next fade did not run");
    if(mode==="loading") {
      assert(!m.wipe,"skipped mask was still awaited and drawn");
      assert.match(requests[0].failure()?.errorText??"",/ABORTED/,"mask did not release bandwidth");
    } else if(mode==="stalled") {
      assert(!m.wipe,"mask was still gated at the first glyph");
      assert(!m.tap17,"unexpected request to skip stalled wipe");
    } else assert(m.wipe>=m.tap15,"missing normal decoded wipe");
    if(mode==="normal" || mode==="stalled")
      assert(m.pc21-m.pc17>=1900 && m.pc21-m.pc17<2400,"wipe detached from its 120-frame script clock");
    else assert(m.pc21-m.tap17<350,"tap stayed blocked on f0070");
    assert.deepEqual(errors,[]);
  } finally {gate.resolve();await p.context().close()}
}
try {
  for(const mode of ["loading","playing","normal","stalled"]) await run(mode);
} finally {await browser.close();await server?.close()}
