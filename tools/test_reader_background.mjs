// Exercise the actual reading timers, touch contacts and session restore.
// Simulated visibility and wake-lock results let all engines cover the same
// lifecycle, even on platforms without the screen wake lock API.
import assert from "node:assert/strict";
import {expectBuild} from "./expect_build.mjs";
import {existsSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";
import {previewFast} from "./preview_fast.mjs";
import {isSave} from "../src/engine/store.ts";

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync);
async function check(engine,browser) {
  const delay=850;
  const p=await browser.newPage({hasTouch:true,isMobile:engine!==firefox,
    reducedMotion:"reduce",viewport:{width:390,height:844},serviceWorkers:"block"});
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  p.setDefaultTimeout(9000);
  await p.addInitScript(delay=>{
    localStorage.setItem("wa2.settings",JSON.stringify({voice:0,bgm:0,se:0,skipUnread:true,autoDelay:delay,textSpeed:48}));
    window.hide=v=>{
      Object.defineProperty(document,"hidden",{configurable:true,value:v});
      Object.defineProperty(document,"visibilityState",{configurable:true,value:v?"hidden":"visible"});
      document.dispatchEvent(new Event("visibilitychange"));
    };
    window.requests=0;
    window.held=0;
    window.policy="allow";
    Object.defineProperty(navigator,"wakeLock",{configurable:true,value:{
      async request(kind) {
        if(kind!=="screen") throw Error("unexpected screen request");
        window.requests++;
        if(window.policy==="deny") throw new DOMException("Denied","NotAllowedError");
        if(window.policy==="slow") await new Promise(resolve=>window.resolveLock=resolve);
        window.held++;
        return {released:false,async release(){this.released=true;window.held--;}};
      }
    }});
  },delay);
  const scene=()=>p.evaluate(()=>window.__wa2.idx);
  const auto=p.locator(".topbar [data-tool=auto]");
  const skip=p.locator(".topbar [data-tool=skip]");
  const hidden=v=>p.evaluate(v=>window.hide(v),v);
  const lock=(held,n)=>p.waitForFunction(([held,n])=>window.held===held&&window.requests===n,[held,n]);
  await p.goto(new URL("#scene=2003",base).href);
  await expectBuild(p);
  await p.locator(".dialogue.revealed").waitFor();
  const initial=await scene();
  assert.equal(initial,15);
  await skip.tap();
  await hidden(true);
  await p.waitForTimeout(640);
  assert.equal(await scene(),initial,"skip consumed dialogue while hidden");
  const save=await p.evaluate(()=>JSON.parse(sessionStorage.getItem("wa2.resume")));
  assert(isSave(save) && save.idx===initial && save.scene==="2003");
  await hidden(false);
  await p.waitForTimeout(240);
  assert.equal(await skip.getAttribute("aria-pressed"),"false");
  assert.equal(await scene(),initial);
  await lock(0,0);

  if(engine===chromium) {
    const cdp=await p.context().newCDPSession(p);
    const contact=(type,...touchPoints)=>cdp.send("Input.dispatchTouchEvent",{type:"touch"+type,touchPoints});
    await contact("Start",{x:190,y:160,id:1});
    await p.evaluate(()=>{window.hide(true);window.hide(false);});
    await contact("End");
    await p.waitForTimeout(120);
    assert.equal(await scene(),initial,"release from a previous foreground session turned a page");
  }

  await auto.tap();
  await lock(1,1);
  await p.waitForTimeout(165);
  await hidden(true);
  await lock(0,1);
  await p.setViewportSize({width:844,height:390});
  // Return just before the old timer would have fired.
  await p.waitForTimeout(delay*1.5);
  assert.equal(await scene(),initial,"auto consumed dialogue while hidden");
  await hidden(false);
  await lock(1,2);
  await p.waitForTimeout(delay*.55);
  assert.equal(await scene(),initial,"return skipped the visible auto interval");
  await p.keyboard.press("b");
  await p.locator(".history-panel").waitFor();
  await lock(0,2);
  await p.keyboard.press("Escape");
  await lock(1,3);
  await p.keyboard.press("Escape");
  await p.locator(".menu-overlay").waitFor();
  await lock(0,3);
  await p.keyboard.press("Escape");
  await lock(1,4);
  await p.evaluate(()=>document.querySelector(".controls-guide").showModal());
  await lock(0,4);
  await p.evaluate(()=>document.querySelector(".controls-guide").close());
  await lock(1,5);
  await auto.tap();
  await lock(0,5);
  // A request can finish after we background, resume or exit auto mode.
  await p.evaluate(()=>window.policy="slow");
  await auto.tap();
  await lock(0,6);
  await hidden(true);
  await p.evaluate(()=>window.policy="allow");
  await hidden(false);
  await lock(1,7);
  await p.evaluate(()=>window.resolveLock());
  await lock(1,7);
  await auto.tap();
  await lock(0,7);
  await p.evaluate(()=>window.policy="deny");
  await auto.tap();
  await lock(0,8);
  await p.waitForFunction(i=>window.__wa2.idx!==i,initial);
  await auto.tap();
  await lock(0,8);
  await p.evaluate(()=>window.policy="allow");
  await auto.tap();
  await lock(1,9);
  await p.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true})));
  await lock(0,9);
  await p.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})));
  await lock(1,10);
  await p.keyboard.press("Escape");
  await lock(0,10);
  await p.getByRole("button",{name:"回到标题",exact:true}).tap();
  await p.locator(".title-item").first().waitFor();
  await lock(0,10);
  assert.deepEqual(errors,[]);
  console.log(engine.name(),"hidden skip, resume interval, modal pauses, delayed and denied locks passed");
}

// Optional check against Chromium's actual OS-facing API. The deterministic
// checks above do not require a platform that grants screen wake locks.
async function nativeLock(browser) {
  const p=await browser.newPage({hasTouch:true,viewport:{width:390,height:844},serviceWorkers:"block",reducedMotion:"reduce"});
  await p.addInitScript(()=>{
    if (!navigator.wakeLock) return;
    window.events=[];
    const request=navigator.wakeLock.request.bind(navigator.wakeLock);
    navigator.wakeLock.request=async type=>{
      const lock=await request(type);
      window.events.push([type,lock.released]);
      lock.addEventListener("release",()=>window.events.push(["release",lock.released]));
      return lock;
    };
  });
  await p.goto(new URL("#scene=2003",base).href);
  await expectBuild(p);
  await p.locator(".dialogue.revealed").waitFor();
  const auto=p.locator(".topbar [data-tool=auto]");
  for (const [i,action] of ["auto","F1","Escape","auto"].entries()) {
    if (action==="auto") await auto.tap();
    else await p.keyboard.press(action);
    await p.waitForFunction(n=>window.events?.length===n,i+1,{timeout:4000});
  }
  assert.deepEqual(await p.evaluate(()=>window.events),
    [["screen",false],["release",true],["screen",false],["release",true]]);
  console.log("Chromium native screen lock acquired and released twice");
}
try {
  for(const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]){
    const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
    try {
      await check(engine,browser);
      if(engine===chromium && process.argv.includes("--native")) await nativeLock(browser);
    } finally {await browser.close();}
  }
} finally {await server?.close();}
