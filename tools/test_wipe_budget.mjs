// Exercise resource timing under a real worker. CDP page throttling alone
// does not constrain fetches issued by Chrome's service worker.
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {preview} from "vite";
import {chromium} from "playwright-core";

const bytes=readFileSync("dist/assets/bgs/root/f0000.webp");
let delay;
const server=await preview({
  configFile:false,preview:{host:"127.0.0.1",port:0,open:false},build:{outDir:"dist"},
  plugins:[{name:"paced-mask",configurePreviewServer(s){
    s.middlewares.use((req,res,next)=>{
      if(req.url!=="/assets/bgs/root/f0000.webp") return next();
      res.writeHead(200,{"Content-Type":"image/webp","Content-Length":bytes.length});
      res.write(bytes.subarray(0,1024));
      setTimeout(()=>res.end(bytes.subarray(1024)),delay);
    });
  }}],
});
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome","/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync)});
try {
  for (delay of [1200,2100,3400]) {
    const p=await browser.newPage({isMobile:true,hasTouch:true,viewport:{width:390,height:844},
      locale:"zh-CN",reducedMotion:"no-preference"});
    const masks=[];
    p.on("request",r=>{if (r.url().includes("/f0070.")) masks.push(r.url())});
    await p.addInitScript(()=>Object.defineProperty(navigator,"connection",{value:Object.assign(
      new EventTarget(),{type:"cellular",effectiveType:"3g",saveData:false})}));
    await p.goto(server.resolvedUrls.local[0]);
    await p.waitForFunction(()=>navigator.serviceWorker.controller?.state==="activated");
    await p.locator(".title-item").first().tap();
    await p.waitForFunction(()=>window.__wa2?.idx===4);
    await p.keyboard.press("Space");
    await p.waitForFunction(()=>document.querySelector(".videohole video")?.currentTime>.4);
    await p.keyboard.press("Escape");
    await p.waitForFunction(()=>window.__wa2?.idx===12);
    const timing=await p.evaluate(()=>{
      const r=performance.getEntriesByType("resource").find(t=>t.name.includes("/f0000.webp"));
      return {worker:r.workerStart,ms:r.responseEnd-r.responseStart,size:r.encodedBodySize};
    });
    assert(timing.worker>0 && timing.ms>=delay-40 && timing.size===bytes.length);
    assert.equal(masks.length,delay===3400?0:1,"Wrong second wipe budget");
    console.log("Controlled mask",timing,"early requests",masks.length);
    await p.context().close();
  }
} finally {await browser.close();await server.close()}
