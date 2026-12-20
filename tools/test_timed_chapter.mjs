// BASE=http://localhost:5173/ node tools/test_timed_chapter.mjs
// Works with the Vite dev server or a release. Keep the sky in flight so
// a successful handoff cannot be mistaken for a second browser-cache hit.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium} from "playwright-core";
import {beforeStop} from "./story_fixture.mjs";

const base=process.env.BASE??"http://localhost:4174/";
const sky=/\/(b106002|B980100|f0078)(?:_mask|-[0-9a-f]{16})?\.(?:png|webp)/;
const files=["B980100","b106002","f0078"];
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"
].find(existsSync)});

async function exercise(mode) {
  const p=await browser.newPage({serviceWorkers:"block",locale:"zh-CN",
    viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const gate=Promise.withResolvers(),requests=[],errors=[];
  const ordinary=mode==="ordinary";
  try {
    p.setDefaultTimeout(10000);
    await p.addInitScript(({mode,pattern})=>{
      const link=Object.assign(new EventTarget(),{effectiveType:"3g",type:"cellular",rtt:180,saveData:mode==="saver"});
      Object.defineProperty(navigator,"connection",{value:link});
      if(mode==="off") localStorage.setItem("wa2.settings",JSON.stringify({timedDialogue:false}));
      const re=new RegExp(pattern),remove=HTMLImageElement.prototype.removeAttribute;
      window.skyDrops=[];
      HTMLImageElement.prototype.removeAttribute=function(name) {
        const match=name==="src" && re.exec(this.src);
        if(match) window.skyDrops.push(match[1]);
        return remove.call(this,name);
      };
    },{mode,pattern:sky.source});
    p.on("pageerror",e=>errors.push(e.message));
    p.on("request",r=>{
      const url=r.url(),match=sky.exec(url);
      if(match) requests.push(match[1]);
      if(/\/(?:1004|1008)\.(?:json|txt)(?:\?|$)/.test(url)) requests.push("script");
    });
    await p.route(/\.(png|webp)(\?|$)/i,async route=>{
      if(sky.test(route.request().url())) await gate.promise;
      if(!p.isClosed()) await route.fulfill({contentType:"image/svg+xml",
        body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#abc"/></svg>'});
    });
    await p.goto(base);
    await beforeStop(p,ordinary?"1007":"1003",-1);
    assert.equal(await p.evaluate(()=>window.__wa2.idx),ordinary?4598:1178);
    await p.waitForTimeout(550);
    assert.deepEqual(requests,[],mode+" started before the line settled");
    await p.waitForTimeout(1000);
    assert.deepEqual(errors,[]);
    if(["off","saver","ordinary"].includes(mode)) {
      assert.deepEqual(requests,[],mode+" requested next assets while reading");
      return;
    }
    assert.deepEqual(requests.sort(),files,mode+" should only warm the sky");
    if(mode==="rtt") {
      await p.evaluate(()=>{
        navigator.connection.rtt=300;
        navigator.connection.dispatchEvent(new Event("change"));
      });
      await p.waitForTimeout(250);
      await p.keyboard.press("Space");
      await p.waitForFunction(()=>!window.__wa2?.line);
      // Cross the plate fade and start the ordinary chapter WAIT, which
      // should adopt the sky and can now start preloading the next script.
      await p.waitForTimeout(2650);
      assert.deepEqual(requests.filter(name=>name!=="script").sort(),files);
      assert.deepEqual(await p.evaluate(()=>window.skyDrops),[]);
      return;
    }
    if(mode==="menu") await p.keyboard.press("Escape");
    if(mode==="reduce") await p.emulateMedia({reducedMotion:"reduce"});
    if(mode==="optout") await p.evaluate(()=>{
      navigator.connection.saveData=true;
      navigator.connection.dispatchEvent(new Event("change"));
    });
    await p.waitForFunction(()=>window.skyDrops.length>=3);
    assert.deepEqual(await p.evaluate(()=>window.skyDrops.sort()),files,mode+" left transfers running");
  } finally {
    gate.resolve();
    await p.close();
  }
}

try {
  for(const modes of [["rtt","menu","optout"],["reduce","off","saver","ordinary"]])
    await Promise.all(modes.map(exercise));
  console.log("Timed 1003 sky handoff, opt-outs, cancellation and 1007 ordinary reading passed");
} finally { await browser.close(); }
