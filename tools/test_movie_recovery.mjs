// Chrome's decoder plays the local opening film. Only the network failure,
// autoplay rejection and OS-level visibility events are simulated.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { previewFast } from "./preview_fast.mjs";
import { newRoute } from "../src/engine/flow.ts";

const server=process.env.BASE?null:await previewFast(0);
const base=(process.env.BASE??server.resolvedUrls.local[0]).replace(/\/?$/,"/");
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});
const button=(p,name)=>p.getByRole("button",{name,exact:true});
const playing=(p,after=0)=>p.waitForFunction(t=>{
  const v=document.querySelector(".videohole video");
  return v && !v.paused && v.currentTime>t+.12 && !document.querySelector(".movie-actions");
},after);
const hidden=(p,value)=>p.evaluate(hidden=>{
  Object.defineProperty(document,"hidden",{configurable:true,value:hidden});
  document.dispatchEvent(new Event("visibilitychange"));
},value);

async function run(mode) {
  const page=await browser.newPage({viewport:{width:390,height:844},locale:"zh-CN",hasTouch:true,
    isMobile:true,serviceWorkers:"block",reducedMotion:"reduce"});
  page.setDefaultTimeout(7000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  let requests=0,release;
  const gate=new Promise(resolve=>{release=resolve;});
  await page.route("**/mv010.mp4",async r=>{
    requests++;
    if(requests===1) {
      if(mode==="failed" || mode==="failed-skip") return r.fulfill({status:503,body:"Unavailable"});
      if(mode==="slow" || mode==="background") await gate;
    }
    await r.continue();
  });
  await page.route(/\.(png|webp|jpe?g|gif)(\?|$)/i,r=>r.fulfill({contentType:"image/svg+xml",body:
    '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="100%" height="100%" fill="#223647"/></svg>'}));
  if(mode==="blocked") await page.addInitScript(()=>{
    const play=HTMLMediaElement.prototype.play;
    let first=true;
    HTMLMediaElement.prototype.play=function(...args) {
      if(first && this instanceof HTMLVideoElement) {
        first=false;
        return Promise.reject(new DOMException("Not allowed","NotAllowedError"));
      }
      return play.apply(this,args);
    };
  });
  try {
    await page.goto(base);
    await button(page,"新游戏").tap();
    const video=page.locator(".videohole video");
    const prompt=page.locator(".movie-actions");
    await video.waitFor();
    if(mode==="failed-skip") {
      await button(page,"跳过影片").tap();
      await page.waitForFunction(()=>window.__wa2.idx===12 && window.__wa2.line);
      assert.equal(requests,1);
      console.log("Recovery prompt skip reached 1001 PC12 without retry");
      return;
    }
    if(mode==="slow" || mode==="background") {
      if(mode==="background") await hidden(page,true);
      await page.waitForTimeout(10400);
      assert.equal(requests,1);
      if(mode==="background") {
        assert.equal(await prompt.count(),0,"timeout fired in background");
        await hidden(page,false);
        release();
      } else await button(page,"重试播放").tap();
    } else if(mode==="failed" || mode==="blocked") {
      await prompt.waitFor();
      for(const [width,height] of [[320,160],[196,280],[568,320],[390,844]]) {
        await page.setViewportSize({width,height});
        const controls=await prompt.locator("button").evaluateAll(buttons=>buttons.map(b=>{
          const r=b.getBoundingClientRect();
          return r.height>=44 && b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        }));
        assert.deepEqual(controls,[true,true],mode+" "+width);
      }
      await button(page,mode==="blocked"?"播放影片":"重试播放").tap();
    }
    await playing(page);
    assert.equal(requests,mode==="failed" || mode==="slow"?2:1,mode);
    if(mode==="pause") {
      const at=await video.evaluate(v=>{v.currentTime=3;return v.currentTime});
      await playing(page,at);
      await hidden(page,true);
      const stopped=await video.evaluate(v=>v.currentTime);
      await page.waitForTimeout(220);
      assert.equal(await video.evaluate(v=>v.currentTime),stopped);
      await hidden(page,false);
      await playing(page,stopped);
      // Media controls can pause independently, even before visibilitychange.
      const offset=await video.evaluate(v=>{v.pause();return v.currentTime;});
      await hidden(page,true);
      await hidden(page,false);
      await button(page,"播放影片").waitFor();
      await page.touchscreen.tap(30,70);
      await playing(page,offset);
      assert.equal(requests,1,"resuming a pause restarted the transfer");
      await video.evaluate(v=>v.pause());
      await button(page,"播放影片").waitFor();
      await page.keyboard.press("Enter");
      await playing(page,offset);
    }
    if(mode==="touch") {
      const session=await page.context().newCDPSession(page);
      const touch=(type,...touchPoints)=>session.send("Input.dispatchTouchEvent",{type:"touch"+type,touchPoints});
      const pos={x:172,y:153,id:1};
      for(const action of ["hold","drag","rotate","pinch"]) {
        await touch("Start",pos);
        if(action==="hold") await page.waitForTimeout(820);
        if(action==="drag") {
          await touch("Move",{...pos,x:290});
          await touch("Move",pos);
        }
        if(action==="rotate") await page.setViewportSize({width:844,height:390});
        if(action==="pinch") await touch("Start",pos,{x:295,y:210,id:2});
        await touch("End");
        await page.waitForTimeout(110);
        assert(await video.isVisible(),"unexpected skip on "+action);
      }
      await page.touchscreen.tap(180,145);
    } else if(mode==="skip") await button(page,"点击跳过影片").tap();
    else if(mode==="ended") await video.evaluate(v=>{v.currentTime=v.duration-.32});
    else await page.keyboard.press("Escape");
    await page.waitForFunction(()=>window.__wa2?.idx===12 && window.__wa2.line && !document.querySelector(".videohole"));
    await page.waitForFunction(()=>!window.__wa2Audio.duck &&
      window.__wa2.audioState.active.some(c=>c.key==="se1" && c.scheduled && c.loop));
    console.log(mode,"recovered, requests",requests);
  } finally {
    release();
    await page.context().close();
    assert.deepEqual(errors,[],mode);
  }
}

async function consecutive() {
  const page=await browser.newPage({viewport:{width:844,height:390},locale:"zh-CN",isMobile:true,hasTouch:true,
    reducedMotion:"reduce",serviceWorkers:"block"});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(12000);
  await page.route(/\.(png|webp|jpe?g|gif)(\?|$)/i,r=>r.fulfill({contentType:"image/svg+xml",body:
    '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"/>'}));
  await page.addInitScript(blob=>{
    localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
    window.ended=[];
    document.addEventListener("ended",e=>{
      if(e.target.tagName==="VIDEO") window.ended.push(e.target.src.split("/").pop());
    },true);
  },{scene:"1013",scope:"root",idx:913,version:1,cursor:{kind:"movie",token:8},
    route:newRoute(),sprites:{},bg:null,filter:null,at:"",label:""});
  try {
    await page.goto(base);
    await button(page,"自动档").tap();
    for(const file of ["MV080.mp4","MV090.mp4"]) {
      await page.waitForFunction(name=>{
        const v=document.querySelector(".videohole video");
        return v?.currentSrc.endsWith(name) && !v.paused && v.currentTime>.15 && window.__wa2Audio.duck;
      },file);
      assert.equal(await page.locator("video").count(),1);
      await page.locator("video").evaluate(v=>{v.currentTime=v.duration-.32});
    }
    await page.waitForFunction(()=>window.__wa2?.scene==="2001" && window.__wa2.idx===35 && window.__wa2.line &&
      !window.__wa2Audio.duck && !document.querySelector("video") &&
      ["se5","voice0"].every(k=>window.__wa2.audioState.active.some(c=>c.key===k && c.scheduled)));
    assert.deepEqual(await page.evaluate(()=>window.ended),["MV080.mp4","MV090.mp4"]);
    console.log("1013 both natural ended events, then 2001 PC35 with effect and voice");
  } finally {
    await page.context().close();
    assert.deepEqual(errors,[]);
  }
}
try {
  await consecutive();
  for(const mode of ["skip","ended","failed-skip","blocked","failed","pause","touch"]) await run(mode);
  await Promise.all([run("slow"),run("background")]);
} finally {
  await browser.close();
  await server?.close();
}
