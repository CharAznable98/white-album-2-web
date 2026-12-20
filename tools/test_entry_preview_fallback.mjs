// Exercise the real canvas and fallback on a decoder failure. A good
// preview, an invalid payload and a missing optional index must all yield
// the same lossless image without a second demand for the original.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";
import {beforeStop} from "./story_fixture.mjs";

const base=process.env.BASE??"http://localhost:4174/";
const original="assets/bgs/ic_bak/b102010.png";
const art=["entry-previews/ic_bak/b102010.avif","save-previews/ic_bak/b102010.webp","bgs/ic_bak/b102010.webp"];
const manifest=await (await fetch(base+"data/manifest.json")).json();
assert(manifest.entryPreviews?.includes(original),"Requires a Pages build with AVIF previews");
const chrome=process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync);
for (const engine of [chromium,webkit,firefox]) {
  const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
  try {
    for (const mode of ["native","broken","legacy"]) {
      const p=await browser.newPage({serviceWorkers:"block",locale:"zh-CN",viewport:{width:960,height:540}});
      const requests=[],errors=[],gate=Promise.withResolvers();
      p.setDefaultTimeout(10000);
      p.on("pageerror",e=>errors.push(e.message));
      p.on("request",req=>{
        const idx=art.findIndex(path=>new URL(req.url()).pathname.endsWith("/"+path));
        if(idx>=0) requests.push(idx);
      });
      try {
        if(mode==="legacy") await p.route(/\/data\/manifest.*\.json/,route=>{
          const {entryPreviews,...old}=manifest;
          return route.fulfill({json:old});
        });
        if(mode==="broken") await p.route("**/"+art[0],r=>r.fulfill({contentType:"image/avif",body:"invalid"}));
        await p.route("**/"+art[2],async r=>{await gate.promise;await r.continue();});
        await p.addInitScript(paths=>{
          Object.defineProperty(navigator,"connection",{value:Object.assign(new EventTarget(),{effectiveType:"3g"})});
          const draw=CanvasRenderingContext2D.prototype.drawImage;
          window.plates=[];
          CanvasRenderingContext2D.prototype.drawImage=function(img,...args) {
            const index=paths.findIndex(path=>img.src?.endsWith("/"+path));
            if(index>=0 && !window.plates.includes(index)) window.plates.push(index);
            return draw.call(this,img,...args);
          };
        },art);
        await p.goto(base);
        await beforeStop(p,"1007",-1);
        await p.locator(".dialogue.revealed").waitFor();
        await p.keyboard.press("Space");
        await p.waitForTimeout(350);
        await p.keyboard.press("Space");
        await p.waitForFunction(()=>window.__wa2?.scene==="1008" && window.__wa2.idx===8 && window.plates.length);
        const [first]=await p.evaluate(()=>window.plates);
        assert(mode==="native"?first===0 || first===1:first===1,engine.name()+" "+mode);
        gate.resolve();
        await p.waitForFunction(()=>window.plates.includes(2));
        assert.deepEqual(await p.evaluate(()=>window.plates),[first,2]);
        assert.deepEqual(requests.sort(),mode==="legacy"?[1,2]:first===0?[0,2]:[0,1,2]);
        assert.deepEqual(errors,[]);
        console.log(engine.name(),mode,art[first],"to lossless passed");
      } finally {
        gate.resolve();
        await p.close();
      }
    }
  } finally {await browser.close();}
}
