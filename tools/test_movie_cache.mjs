// Hold only the long sound on a real controlled page. An existing plate
// should draw immediately, a cold plate should wait for the stream.
import {chromium} from "playwright-core";
import {existsSync} from "node:fs";
import assert from "node:assert/strict";

const base=process.env.BASE??"http://localhost:4174/";
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome","/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync)});
const full="assets/bgs/bak/b106010.webp";

async function exercise(mode) {
  const p=await browser.newPage({hasTouch:true,isMobile:true,locale:"zh-CN",
    viewport:{width:390,height:844},reducedMotion:"no-preference"});
  const gate=Promise.withResolvers();
  let held=0;
  try {
    await p.addInitScript(()=>{
      Object.defineProperty(navigator,"connection",{value:Object.assign(new EventTarget(),
        {type:"cellular",effectiveType:"3g",saveData:false})});
      const draw=CanvasRenderingContext2D.prototype.drawImage;
      window.draws=[];
      CanvasRenderingContext2D.prototype.drawImage=function(image,...args) {
        if(image.src?.includes("b106010") && !window.draws.includes(image.src)) window.draws.push(image.src);
        return draw.call(this,image,...args);
      };
    });
    await p.goto(base);
    await p.waitForFunction(()=>navigator.serviceWorker.controller?.state==="activated");
    const build=await p.locator("meta[name=wa2-build]").getAttribute("content");
    if (mode==="cached") {
      await p.evaluate(async url=>(await (await fetch(url)).arrayBuffer()).byteLength,full);
      await p.waitForFunction(async url=>!!await caches.match(url),full);
    }
    if (mode==="broken")
      await p.context().route(/\/b106010\.avif$/,route=>route.fulfill({contentType:"image/avif",body:"broken"}));
    await p.context().route(/\/se00568-.*\.bin/,async route=>{
      held++;
      await gate.promise;
      await route.continue().catch(()=>{});
    });
    await p.locator(".title-item").first().tap();
    await p.waitForFunction(()=>window.__wa2?.idx===4);
    await p.touchscreen.tap(180,140);
    await p.waitForFunction(()=>document.querySelector(".videohole video")?.currentTime>0.3);
    await p.locator(".videohole .mvhint:not(.film-quality)").tap();
    await p.waitForFunction(()=>window.__wa2?.idx===12);
    await p.waitForTimeout(270);
    const first=await p.evaluate(()=>window.draws.map(s=>new URL(s).pathname));
    assert.equal(held,1);
    assert.equal(first.some(d=>d.endsWith(full)),mode!=="cold");
    if (mode==="cold") assert(first.some(d=>d.endsWith(".avif")));
    if (mode==="broken") assert(!first.some(d=>d.endsWith(".avif")));
    gate.resolve();
    await p.waitForFunction(url=>window.draws.some(s=>s.includes(url)),full);
    console.log(build,mode,"first draws",first,"lossless committed");
  } finally {
    gate.resolve();
    await p.context().close();
  }
}
try {
  for (const mode of ["cold","cached","broken"]) await exercise(mode);
} finally {await browser.close()}
