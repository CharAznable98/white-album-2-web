// Exercise the real date sheets, canvas and clock in 2003. Only inject a
// failed transfer on the second pass. No persistent profile is used.
import {chromium,firefox,webkit} from "playwright-core";
import {existsSync} from "node:fs";
import assert from "node:assert/strict";
import {previewFast} from "./preview_fast.mjs";
import {expectBuild} from "./expect_build.mjs";

const server=process.env.BASE ? null : await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync);
async function run(engine) {
  const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
  try {
    const errors=[];
    for (const fail of [false,true]) {
      const p=await browser.newPage({viewport:fail?{width:390,height:844}:{width:1280,height:720},
        hasTouch:true,reducedMotion:"no-preference",serviceWorkers:"block"});
      p.setDefaultTimeout(14000);
      p.on("pageerror",err=>errors.push(err.message));
      if (fail) await p.route("**/calender_*.png*",r=>r.abort());
      await p.addInitScript(()=>{
        const proto=CanvasRenderingContext2D.prototype;
        const draw=proto.drawImage,fill=proto.fillText,rect=proto.fillRect;
        const log=window.dateTest={origins:[],dates:[],strokes:[],plates:[],fallback:0};
        proto.drawImage=function(img,...a){
          const url=img.src??"";
          if (this.canvas.isConnected) {
            if(url.endsWith("calender_00.png")) log.plates.push([performance.now(),this.globalAlpha]);
            if(url.endsWith("calender_10.png")) {
              if(a[4]!==undefined && a[0]===440) log.origins.push([performance.now(),a[4]-80,this.globalAlpha]);
              if(log.dates.length<4) log.dates.push(a[0]);
            }
            if(url.endsWith("calender_11.png")) log.weekday=a[0];
          }
          return draw.call(this,img,...a);
        };
        proto.fillRect=function(x,y,w,h){
          if (this.canvas.isConnected && y===235 && h===1) log.strokes.push([x,w]);
          return rect.call(this,x,y,w,h);
        };
        proto.fillText=function(t,...a){
          if(t.includes("12月1日")) log.fallback++;
          return fill.call(this,t,...a);
        };
      });
      await p.goto(new URL("#scene=2003",base).href,{waitUntil:"domcontentloaded"});
      await expectBuild(p);
      if (fail) {
        await p.waitForFunction(()=>window.dateTest.fallback>0 && window.__wa2.idx===5);
        await p.touchscreen.tap(200,160);
        await p.waitForFunction(()=>window.__wa2.idx===6 || window.__wa2.idx===7);
        const n=await p.evaluate(()=>window.dateTest.fallback);
        await p.waitForTimeout(180);
        assert.equal(await p.evaluate(()=>window.dateTest.fallback),n,"date lingered after dismissal");
      } else {
        await p.waitForFunction(()=>window.dateTest.strokes.length>2);
        await p.keyboard.press("Escape");
        await p.waitForFunction(()=>!!document.querySelector(".overlay"));
        await p.waitForTimeout(110);
        const position=()=>p.evaluate(()=>window.dateTest.origins.at(-1).slice(1));
        const paused=await position();
        await p.waitForTimeout(370);
        assert.deepEqual(await position(),paused,"date moved behind menu");
        await p.keyboard.press("Escape");
        await p.waitForFunction(()=>window.__wa2.idx>=6);
        const log=await p.evaluate(()=>window.dateTest);
        assert.deepEqual(log.dates,[40,80,440,40]);
        assert.equal(log.weekday,3*104);
        assert(log.strokes.some(([x,w])=>x===0 && w>0 && w<1280));
        assert(log.strokes.some(([x,w])=>x===0 && w===1280));
        assert(log.strokes.some(([x])=>x>0));
        assert(log.origins.some(([,x,a])=>x>=217 && x<246 && a===1));
        assert(log.origins.some(([,x,a])=>x<=216 && a>0 && a<1));
        assert(log.plates.some(([,a])=>a===1) && log.plates.at(-1)[1]<.2);
        await p.waitForFunction(()=>window.__wa2.idx===15 && !!window.__wa2.line);
        await p.locator(".story-date").waitFor({state:"detached"});
      }
      console.log(engine.name(),fail?"missing sheets: local label, one tap, cleanup":"2003 date, rules, pause, exit and first line passed");
      await p.close();
    }
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
}
try {
  for(const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]) await run(engine);
} finally {await server?.close();}
