import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, firefox, webkit } from "playwright-core";
const base=process.env.BASE??"http://localhost:4174/";
for(const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]){
const browser=await engine.launch(engine===chromium?{executablePath:process.env.CHROME??[
 "C:/Program Files/Google/Chrome/Application/chrome.exe",
 "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium"].find(existsSync)}:{});
try {
 const page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:2,reducedMotion:"reduce"});
 page.setDefaultTimeout(8000);
 const errors=[];
 page.on("pageerror",e=>errors.push(e.message));
 await page.addInitScript(()=>{
   window.clears=0;
   const sources=new Set(),draw=CanvasRenderingContext2D.prototype.drawImage;
   CanvasRenderingContext2D.prototype.drawImage=function(src,...rest){
     if(src instanceof HTMLCanvasElement && this.canvas.matches(".stage > canvas")) sources.add(src);
     return draw.call(this,src,...rest);
   };
   window.loss=visible=>{
     const surface=document.querySelector(".stage > canvas");
     if(!sources.size) throw Error("Missing internal stage buffers");
     const targets=visible?[surface,...sources]:[...sources];
     for(const cv of targets){
       cv.dispatchEvent(new Event("contextlost"));
       cv.width=cv.width;
     }
     for(const cv of targets) cv.dispatchEvent(new Event("contextrestored"));
   };
   window.frame=async()=>{
     const surface=document.querySelector(".stage > canvas");
     const data=surface.getContext("2d").getImageData(0,0,surface.width,surface.height).data;
     if(!data.some((v,i)=>i%4===0 && v>12)) return "empty";
     return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data))).join("-");
   };
   const clear=CanvasRenderingContext2D.prototype.clearRect;
   CanvasRenderingContext2D.prototype.clearRect=function(...args){
     if (this.canvas.matches(".stage > canvas")) window.clears++;
     return clear.apply(this,args);
   };
 });
 const frames=(amount)=>page.evaluate(n=>new Promise(resolve=>{
    const before=window.clears;
    const tick=()=>{if (--n>0) requestAnimationFrame(tick); else resolve(window.clears-before)};
    requestAnimationFrame(tick);
 }),amount);
 await page.goto(base+"#scene=2003");
 await page.waitForFunction(()=>!!window.__wa2?.line && localStorage.getItem("wa2.gallery.v1")?.includes("b100700"));
 await frames(5);
 assert.equal(await frames(24),0,"idle scene still being redrawn");
 const before=await page.evaluate(()=>({idx:window.__wa2.idx,clears:window.clears}));
 await page.keyboard.press("Space");
 await page.waitForFunction(b=>window.__wa2.idx!==b.idx && window.clears>b.clears,before);
 await page.waitForFunction(()=>!!window.__wa2.line);
 await frames(8);
 assert.equal(await frames(18),0);
 const stable=await page.evaluate(()=>window.__wa2.idx);
 const expected=await page.evaluate(()=>window.frame());
 assert.notEqual(expected,"empty");
 for(const visible of [true,false]){
   await page.evaluate(v=>window.loss(v),visible);
   await frames(6);
   assert.equal(await page.evaluate(()=>window.frame()),expected,"restored stage content");
   if(!visible){
     await page.evaluate(()=>document.querySelector(".stage > canvas").dispatchEvent(new Event("contextrestored")));
     await frames(6);
     assert.equal(await page.evaluate(()=>window.frame()),expected,"offscreen restore survived next redraw");
   }
   assert.equal(await frames(12),0,"continued redrawing after restore");
   assert.equal(await page.evaluate(()=>window.__wa2.idx),stable);
 }
 assert.deepEqual(errors,[]);
 console.log(engine.name(),"scene 2003, static and detached canvas recovery matched the original full frame");
 if(engine!==chromium || process.argv.includes("--recovery-only")) continue;
 await page.emulateMedia({reducedMotion:"no-preference"});
 await page.goto(base+"?motion#scene=2003");
 await page.waitForFunction(()=>!!window.__wa2?.line);
 await page.evaluate(()=>window.__wa2Load("1001"));
 await page.locator(".videohole").waitFor();
 await page.locator(".videohole").click();
 await page.waitForFunction(()=>window.__wa2?.bgFading);
 assert((await frames(8))>=6,"transition stopped early");
 assert.deepEqual(errors,[]);
 console.log("Static canvas held across 42 frames, advance, context restoration and animated transition passed");
} finally {await browser.close();}
}
