// Start CDP shaping before navigation: both the app and catalog must cross
// the same link as the first mask. --watch also waits for the natural end
// of the complete 51 s opening and the first line, without ever seeking.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium} from "playwright-core";
import {previewFast} from "./preview_fast.mjs";

const server=process.env.BASE?null:await previewFast(0,{productionMedia:true});
const base=process.env.BASE??server.resolvedUrls.local[0];
const watch=process.argv.includes("--watch");
const browser=await chromium.launch({args:["--mute-audio"],executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome","/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync)});
async function run(rate) {
  const p=await browser.newPage({viewport:{width:390,height:844},locale:"zh-CN",
    isMobile:true,hasTouch:true,reducedMotion:"no-preference",serviceWorkers:"block"});
  const requests=[],errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  p.setDefaultTimeout(35000);
  const cdp=await p.context().newCDPSession(p);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled",{cacheDisabled:true});
  await cdp.send("Network.emulateNetworkConditions",{offline:false,latency:140,
    downloadThroughput:rate*1000,uploadThroughput:125000,connectionType:"cellular3g"});
  const mask=/\/f0000\.(webp|png)(?:[?#]|$)/;
  p.on("request",r=>{if(mask.test(r.url())) requests.push(r)});
  await p.addInitScript(()=>{
    Object.defineProperty(navigator,"connection",{value:Object.assign(new EventTarget(),
      {type:"cellular",effectiveType:"3g",saveData:false})});
    const marks=window.marks={};
    addEventListener("ended",e=>{
      if(e.target instanceof HTMLVideoElement) marks.ended=performance.now();
    },true);
    function tick() {
      const v=document.querySelector(".videohole video");
      if(window.__wa2?.idx===4) marks.wait??=performance.now();
      if(v) {
        marks.video??=performance.now();
        if(v.currentTime>0 && !v.paused) marks.playing??=performance.now();
        if(v.buffered.length && v.buffered.end(v.buffered.length-1)>=v.duration-.05)
          marks.buffered??=performance.now();
      }
      if(!marks.buffered || !marks.playing) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  });
  try {
    await p.goto(base,{waitUntil:"domcontentloaded"});
    await p.getByRole("button",{name:"新游戏",exact:true}).tap();
    await p.waitForFunction(()=>window.marks.buffered && performance.getEntriesByType("resource").some(e=>
      /\/f0000\.(webp|png)/.test(e.name) && e.encodedBodySize>180000));
    if(watch) await p.waitForFunction(()=>window.marks.ended && window.__wa2?.scene==="1001" &&
      window.__wa2.idx===12 && document.querySelector(".dialogue-body")?.innerText.trim(),null,{timeout:65000});
    const result=await p.evaluate(()=>{
      const {wait,video,playing,buffered,ended}=window.marks;
      const entry=performance.getEntriesByType("resource").find(e=>/\/f0000\.(webp|png)/.test(e.name));
      return {video:video-wait,playing:playing-wait,buffered:buffered-wait,
        ...(ended?{playback:ended-playing,after:performance.now()-ended}:{}),
        start:entry.startTime-wait,end:entry.responseEnd-wait};
    });
    console.log(rate+" kB/s, ms since PC4",result,requests.map(r=>r.failure()?.errorText??"complete"));
    assert.equal(requests.length,1,"first mask was cancelled and downloaded again");
    assert.equal(requests[0].failure(),null);
    assert(result.video>=1900 && result.video<2350,"mask delayed the authored two-second wait");
    assert(result.playing-result.video<1600,"mask competed with video startup");
    if(watch) {
      assert(result.playback>=51000 && result.playback<52500,"opening stalled or ended early");
      assert(result.after>=2950 && result.after<3600,"first line missed its authored wait and wipe");
    }
    if(rate===100) assert(result.start>=result.buffered-50,"mask competed with an unbuffered film");
    else assert(result.start>=400 && result.end<=result.video,"mask missed the usable opening wait");
    assert.deepEqual(errors,[]);
  } finally {await p.context().close()}
}
try {await Promise.all([run(100),run(180)])}
finally {await browser.close();await server?.close()}
