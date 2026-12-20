import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";

const base=process.env.BASE??"http://localhost:4174/";
const executablePath=process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync);
const browser=await chromium.launch({executablePath});
try {
  const page=await browser.newPage({viewport:{width:1366,height:768}});
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("console",msg=>{if(msg.text().includes("Audio load failed"))errors.push(msg.text())});
  await page.addInitScript(()=>{
    window.scheduled=[];
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args){
      window.scheduled.push([args[0],this.buffer.duration,this.loop]);
      return start.apply(this,args);
    };
  });
  await page.goto(base+"#scene=2003");
  await page.waitForFunction(()=>window.__wa2?.idx===15 && !!window.__wa2.line);
  const first=await page.evaluate(()=>performance.now());
  // 2003: one-frame cut + 30-frame hold, two blocking image fades
  // (90 and 60 frames) and their independent 60- and 30-frame holds.
  assert(first>=4400,"opening fades or holds were collapsed");
  await page.keyboard.press("Shift");
  await page.waitForFunction(()=>window.__wa2.audioState.ctx==="running"&&
    window.__wa2.audioState.active.some(c=>c.key==="bgm" && c.scheduled===2));
  const queued=await page.evaluate(()=>window.scheduled);
  assert(queued.some(([when,duration,loop],i)=>!loop &&
    queued.slice(i+1).some(([time,,repeats])=>repeats && Math.abs(time-when-duration)<.001)),
    "intro and loop were not scheduled gaplessly");
  const indices=[15,18,21,24,28,31,34,37];
  const urls=[];
  for(const [i,idx] of indices.entries()){
    const url="assets/audio/voice/root/v00"+(727+i)+".ogg";
    await page.waitForFunction(({url,idx})=>window.__wa2.idx===idx &&
      window.__wa2.audioState.active.some(c=>c.key==="voice0" && c.url===url && c.scheduled===1),{url,idx});
    urls.push(url);
    const state=await page.evaluate(()=>window.__wa2.audioState);
    assert.equal(state.active.some(c=>c.key==="se0" && c.url.endsWith("se00307.ogg") && c.loop),i<4);
    if (i===0) {
      await page.keyboard.press("s");
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(()=>window.__wa2.idx),15,"unread line skipped");
    }
    if(i+1<indices.length){
      await page.waitForFunction(()=>window.__wa2.reveal>=window.__wa2.textLen);
      await page.keyboard.press("Space");
    }
  }
  await page.goto(base+"?replay=1#scene=2003");
  await page.waitForFunction(()=>window.__wa2?.idx===15);
  await page.keyboard.press("s");
  await page.waitForFunction(()=>window.__wa2?.idx===37);
  await page.waitForTimeout(450);
  assert.equal(await page.evaluate(()=>window.__wa2.idx),37,"skip did not stop at first unread line");
  assert.equal(await page.evaluate(()=>window.__wa2.voice),urls[7]);
  await page.evaluate(async()=>{
    const a=window.__wa2Audio;
    a.stopAll();
    const starting=a.playBgm("assets/audio/bgm/root/bgm00002.ogg",0,"assets/audio/bgm/root/bgm00003.ogg");
    a.stopBgmNow();
    await starting;
    const p1=a.playVoice("assets/audio/voice/root/v00740.ogg");
    const p2=a.playVoice("assets/audio/voice/root/v00741.ogg");
    await Promise.all([p1,p2]);
  });
  const active=await page.evaluate(()=>window.__wa2.audioState.active);
  assert.deepEqual(active.map(c=>c.url),["assets/audio/voice/root/v00741.ogg"]);
  assert.deepEqual(errors,[]);
  console.log("Browser audio",urls.length,"decoded dialogue clips, intro + loop, SE stop, decode cancellation, read-only skip OK");
} finally {
  await browser.close();
}
