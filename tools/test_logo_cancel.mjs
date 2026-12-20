/** Real 1007 PC4598 -> Wait(120) -> CATCH(1) -> 1008 PC8. Hold neutral
 * logo stand-ins at the network boundary. Never load game artwork. */
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium} from "playwright-core";
import {previewFast} from "./preview_fast.mjs";
import {beforeStop} from "./story_fixture.mjs";

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});
const expected=["catch_H.png","catch_IC.png","catch_V.png","catch_WA2.png"];
async function exercise(mode) {
  const p=await browser.newPage({serviceWorkers:"block",reducedMotion:"no-preference",
    viewport:{width:1280,height:720},hasTouch:true});
  p.setDefaultTimeout(6000);
  const gate=Promise.withResolvers(),requests=[],errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await p.route(/\.(png|webp|jpe?g|gif)(\?|$)/i,async route=>{
    const name=new URL(route.request().url()).pathname.split("/").pop();
    if(name.startsWith("catch_")) {
      requests.push(name);
      await gate.promise;
    }
    if (!p.isClosed()) await route.fulfill({contentType:"image/svg+xml",
      body:'<svg xmlns="http://www.w3.org/2000/svg" width="512" height="256"><rect width="100%" height="100%" fill="#777"/></svg>'});
  });
  await p.addInitScript(()=>{
    Object.defineProperty(navigator,"connection",{value:Object.assign(new EventTarget(),{
      saveData:false,effectiveType:"4g",type:"wifi"
    })});
    const pending=window.pendingLogos=[];
    const proto=HTMLImageElement.prototype;
    const src=Object.getOwnPropertyDescriptor(proto,"src");
    Object.defineProperty(proto,"src",{...src,set(value){
      if (value.includes("/catch_")) pending.push({image:this,priority:this.fetchPriority});
      src.set.call(this,value);
    }});
    const draw=CanvasRenderingContext2D.prototype.drawImage;
    window.paintedLogos=new Set();
    CanvasRenderingContext2D.prototype.drawImage=function(image,...args) {
      if (image.src?.includes("/catch_")) window.paintedLogos.add(image.src.split("/").pop());
      return draw.call(this,image,...args);
    };
    window.enableSaver=()=>{
      navigator.connection.saveData=true;
      navigator.connection.dispatchEvent(new Event("change"));
    };
  });
  try {
    await p.goto(base);
    await beforeStop(p,"1007",-1);
    await p.waitForFunction(()=>window.__wa2.reveal>=window.__wa2.textLen);
    await p.keyboard.press("Space");
    await p.waitForFunction(()=>window.__wa2.idx===4600 && window.pendingLogos.length>=4);
    assert.deepEqual(await p.evaluate(()=>window.pendingLogos.map(x=>x.priority)),Array(4).fill("low"));
    if (mode==="saver") {
      await p.evaluate(()=>window.enableSaver());
      await p.waitForFunction(()=>window.pendingLogos.every(x=>!x.image.hasAttribute("src")),null,{timeout:900});
    } else if (mode!=="early") {
      // An image now claimed by an active CATCH must survive cancellation
      // of its old hint, including an actual connection-policy change.
      await p.waitForFunction(()=>window.pendingLogos.every(x=>x.image.fetchPriority==="high"));
      await p.evaluate(()=>window.enableSaver());
      await p.waitForTimeout(100);
      assert(await p.evaluate(()=>window.pendingLogos.every(x=>x.image.hasAttribute("src"))));
      if (mode==="play") {
        gate.resolve();
        await p.waitForFunction(()=>window.paintedLogos.size===4);
      }
    }
    await p.touchscreen.tap(600,350);
    await p.waitForFunction(()=>window.__wa2.scene==="1008" && window.__wa2.idx===8 && !!window.__wa2.line);
    const after=await p.evaluate(()=>({
      retained:window.pendingLogos.filter(x=>x.image.hasAttribute("src")).length,
      total:window.pendingLogos.length,painted:[...window.paintedLogos].sort(),
    }));
    assert.deepEqual(requests.sort(),expected,mode+" network handoff");
    assert.equal(after.total,4,mode+" restarted a transfer");
    assert.equal(after.retained,mode==="play"?4:0,mode+" abandoned download");
    assert.deepEqual(after.painted,mode==="play"?expected:[]);
    assert.deepEqual(errors,[]);
    console.log(mode,"1007 -> 1008 handoff",after);
  } finally {
    gate.resolve();
    await p.close();
  }
}
try {
  for(const mode of ["early","saver","card","play"]) await exercise(mode);
} finally {await browser.close();await server?.close();}
