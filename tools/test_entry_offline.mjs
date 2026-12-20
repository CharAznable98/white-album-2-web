// Test an actual top-level navigation. A cached index.html can be readable
// via fetch() yet unusable after Pages redirects /index.html to /.
import {chromium} from "playwright-core";
import {existsSync} from "node:fs";
import assert from "node:assert/strict";

const base=process.env.BASE??"http://localhost:4174/";
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});
try {
  const context=await browser.newContext({locale:"zh-CN"});
  context.setDefaultTimeout(20000);
  await context.addInitScript(()=>{
    window.starts=[];
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args){
      const result=start.apply(this,args);
      window.starts.push({duration:this.buffer.duration,offset:args[1]??0,loop:this.loop});
      return result;
    };
  });
  const first=await context.newPage();
  await first.goto(base);
  await first.waitForFunction(()=>navigator.serviceWorker.controller?.state==="activated");
  const build=await first.locator('meta[name="wa2-build"]').getAttribute("content");
  await first.getByRole("button",{name:"新游戏",exact:true}).click();
  await first.waitForFunction(()=>window.__wa2?.idx===4);
  await first.waitForTimeout(350);
  await first.keyboard.press("Space");
  await first.waitForFunction(()=>[...document.querySelectorAll("video")].some(e=>!e.paused && e.currentTime>0.3));
  await first.keyboard.press("Escape");
  const ready=()=>window.__wa2?.scene==="1001" && window.__wa2.idx===12 && !!window.__wa2.line;
  await first.waitForFunction(ready);
  const deadline=Date.now()+15000;
  while (!await first.evaluate(async()=>{
    const paths=(await Promise.all((await caches.keys()).map(async k=>(await (await caches.open(k)).keys())
      .map(req=>req.url)))).flat();
    return ["se00568-","se00569-"].every(stem=>paths.some(path=>path.includes("/"+stem)&&path.endsWith(".bin")));
  })) {
    assert(Date.now()<deadline,"both streamed effects must reach CacheStorage");
    await first.waitForTimeout(100);
  }
  await first.waitForTimeout(750);
  await first.keyboard.press("q");
  const sound=await first.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.quick")).sound);
  assert(sound.se0?.position?.seconds>0 && sound.se1?.position?.seconds>0);
  await context.setOffline(true);
  await first.close();
  const next=await context.newPage();
  await next.goto(base);
  assert.equal(await next.locator('meta[name="wa2-build"]').getAttribute("content"),build);
  await next.getByRole("button",{name:"自动档",exact:true}).click();
  await next.waitForFunction(ready);
  await next.evaluate(()=>window.starts=[]);
  await next.keyboard.press("l");
  const expected=[sound.se0,sound.se1].map(cue=>({
    duration:cue.loop?7.774479166666667:14.222208333333333,loop:cue.loop,offset:cue.position.seconds
  }));
  await next.waitForFunction(cues=>cues.every(cue=>window.starts.some(s=>s.loop===cue.loop &&
    Math.abs(s.duration-cue.duration)<1/48000 && Math.abs(s.offset-cue.offset)<1/48000)),expected);
  console.log(new URL(base).host,build,"offline reopen, 1001 and quick load at saved offsets",expected.map(c=>c.offset));
} finally {
  await browser.close();
}
