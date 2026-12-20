// Real opening movie, no-store on purpose. A separate speculative fetch or
// remount would pay for a second transfer even if the normal HTTP cache hides it.
import assert from "node:assert/strict";
import { existsSync,readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { previewFast } from "./preview_fast.mjs";

const path="/assets/movies/mv010.mp4";
const movie=readFileSync("public"+path);
const server=await previewFast(0);
const home="http://127.0.0.1:"+server.httpServer.address().port+"/";
const cancelModes=["skip","hidden","save-toggle"];
let sample;
server.middlewares.stack.unshift({route:"",handle:async(req,res,next)=>{
  if (req.url!==path) return next();
  const test=sample;
  test.requests.push(req.headers.range??"full");
  const first=test.requests.length===1;
  res.setHeader("Cache-Control",test.mode==="interrupt"?"public, max-age=60":"no-store");
  if (test.mode==="fail" && first) {
    res.writeHead(503).end();
    return;
  }
  if (test.mode==="warm") await delay(400);
  if (test.mode==="handoff" || cancelModes.includes(test.mode)) await test.gate;
  if (res.destroyed) return;
  const match=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range??"");
  const start=match ? +match[1] : 0;
  const end=match?.[2] ? +match[2] : movie.length-1;
  const data=movie.subarray(start,end+1);
  if (match) res.setHeader("Content-Range","bytes "+start+"-"+end+"/"+movie.length);
  res.writeHead(match?206:200,{"Content-Type":"video/mp4","Accept-Ranges":"bytes","Content-Length":data.length});
  if (test.mode==="interrupt") {
    res.once("close",()=>{test.closed=true;});
    test.bytes=160*1024;
    res.write(data.subarray(0,test.bytes));
    await test.gate;
    if (res.destroyed) return;
    res.end(data.subarray(test.bytes));
    return;
  }
  test.bytes+=data.length;
  res.end(data);
}});

const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync)});
async function run(mode,connection={type:"wifi",effectiveType:"4g"}) {
  const page=await browser.newPage({reducedMotion:mode==="reduce"?"reduce":"no-preference"});
  page.setDefaultTimeout(8000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  sample={mode,gate,requests:[],bytes:0};
  const inactive=["warm","handoff","fail","interrupt",...cancelModes].includes(mode);
  try {
    await page.addInitScript(({mode,connection,path})=>{
      Object.defineProperty(navigator,"connection",{value:Object.assign(new EventTarget(),connection)});
      if (mode==="offline") Object.defineProperty(navigator,"onLine",{value:false});
      localStorage.setItem("wa2.settings",JSON.stringify({skipUnread:true}));
      window.probe={calls:[],started:0};
      const play=HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play=function(...args) {
        if (this.src.endsWith(path)) window.probe.calls.push({
          ms:Math.round(performance.now()-window.probe.started),
          visible:!!this.closest(".videohole") && !!this.getClientRects().length,
          same:this===window.warmVideo,
        });
        return play.apply(this,args);
      };
    },{mode,connection,path});
    await page.goto(home);
    await page.waitForFunction(()=>navigator.serviceWorker.controller?.state==="activated");
    await page.getByRole("button",{name:"新游戏",exact:true}).evaluate(button=>{
      window.probe.started=performance.now();
      button.click();
    });
    if (mode!=="reduce") {
      await page.waitForFunction(()=>window.__wa2?.idx===4 && !window.__wa2.movie);
      if (inactive) {
        await page.waitForFunction(()=>!!document.querySelector(".stage video"));
        for (let i=0;!sample.requests.length && i<50;i++) await delay(10);
        assert.deepEqual(sample.requests,["bytes=0-"],mode);
        if (mode==="warm") await page.waitForFunction(()=>document.querySelector(".stage video")?.readyState>=2);
        if (mode==="fail") await page.waitForFunction(()=>!!document.querySelector(".stage video")?.error);
        assert(await page.evaluate(()=>{
          const v=window.warmVideo=document.querySelector(".stage video");
          return !window.__wa2.movie && !document.querySelector(".videohole,.movie-actions,.mvhint") &&
            !v.getClientRects().length && v.paused && v.currentTime===0 && !window.probe.calls.length;
        }),mode+" started playback or exposed movie controls early");
      } else {
        await delay(160);
        assert.equal(await page.locator(".stage video").count(),0,mode);
        assert.deepEqual(sample.requests,[],mode+" should be demand-only");
      }
      if (cancelModes.includes(mode)) {
        if (mode==="skip") {
          await page.getByRole("button",{name:"跳过",exact:true}).click();
          await page.waitForFunction(()=>window.__wa2.idx>4);
        } else if (mode==="hidden") {
          await page.evaluate(()=>{
            Object.defineProperty(document,"hidden",{value:true});
            document.dispatchEvent(new Event("visibilitychange"));
          });
        } else {
          await page.evaluate(()=>{
            navigator.connection.saveData=true;
            navigator.connection.dispatchEvent(new Event("change"));
          });
        }
        await page.waitForFunction(()=>!window.warmVideo.isConnected && !window.warmVideo.hasAttribute("src"));
        assert.equal(await page.evaluate(()=>window.probe.calls.length),0);
        assert.equal(sample.requests.length,1);
        console.log(mode,"discarded the inactive player without starting it");
        return;
      }
      if (mode!=="warm") await page.keyboard.press("Space");
    }
    if (mode==="handoff") {
      await page.waitForFunction(()=>window.probe.calls.length===1);
      assert.equal(sample.bytes,0,"first response was still gated at the handoff");
      assert.equal(sample.requests.length,1);
      release();
    }
    await page.waitForFunction(()=>document.querySelector(".videohole video")?.currentTime>0.1);
    const calls=await page.evaluate(()=>window.probe.calls);
    assert.equal(calls.length,1,mode);
    assert.equal(calls[0].visible,true,mode);
    assert.equal(calls[0].same,inactive,mode);
    if (mode==="warm") assert(calls[0].ms>=1800,"preload shortened the scripted wait");
    assert.deepEqual(sample.requests,mode==="fail"?["bytes=0-","bytes=0-"]:["bytes=0-"],mode);
    if (mode!=="interrupt") assert.equal(sample.bytes,movie.length,mode);
    await page.evaluate(()=>{window.playingVideo=document.querySelector(".videohole video");});
    await page.keyboard.press("Escape");
    await page.waitForFunction(()=>!window.playingVideo.isConnected && !window.playingVideo.hasAttribute("src"));
    if(mode==="interrupt") {
      for(let i=0;!sample.closed && i<100;i++) await delay(20);
      assert(sample.closed,"worker kept reading a skipped movie");
      assert(!await page.evaluate(async path=>!!await caches.match(path),path));
    }
    console.log(mode,calls[0].ms+"ms to play()",sample.bytes+" bytes",sample.requests);
  } finally {
    release();
    await page.context().close();
    assert.deepEqual(errors,[],mode);
  }
}

try {
  await run("interrupt");
  await run("warm");
  await run("handoff");
  await run("fail");
  for (const mode of cancelModes) await run(mode);
  await run("save-data",{type:"wifi",saveData:true});
  await run("3g",{type:"wifi",effectiveType:"3g"});
  await run("cellular",{type:"cellular",effectiveType:"4g"});
  await run("offline");
  await run("reduce");
} finally {
  await browser.close();
  await server.close();
}
