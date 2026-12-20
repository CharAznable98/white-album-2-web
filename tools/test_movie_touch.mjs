// Real touch events across the opening movie, post-film WAIT and reading
// toolbar. The second tap used to open the menu where Skip had just been.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium} from "playwright-core";
import {newRoute} from "../src/engine/flow.ts";
import {previewFast} from "./preview_fast.mjs";

const server=process.env.BASE ? null : await previewFast(0,{productionMedia:true});
const base=process.env.BASE??server.resolvedUrls.local[0];
const browser=await chromium.launch({args:["--mute-audio"],executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome","/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync)});

async function run(width,height,mode) {
  // Only reduced motion removes the authored four-second wait between
  // 1013's two films. Exercise the ordinary opening waits in all other cases.
  const consecutive=mode==="consecutive";
  const p=await browser.newPage({viewport:{width,height},isMobile:true,hasTouch:true,
    locale:"zh-CN",serviceWorkers:"block",reducedMotion:consecutive?"reduce":"no-preference"});
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  p.setDefaultTimeout(12000);
  const at=idx=>p.waitForFunction(pc=>window.__wa2?.idx===pc,idx);
  const state=()=>p.evaluate(()=>({pc:window.__wa2?.idx,menu:!!document.querySelector(".menu-overlay"),
    video:document.querySelector(".videohole video")?.getAttribute("src")?.split("/").at(-1),
    taps:window.taps.slice(-2)}));
  try {
    await p.route(/\.(png|webp|jpe?g|avif|gif)(\?|$)/i,r=>r.fulfill({contentType:"image/svg+xml",
      body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"/>'}));
    await p.addInitScript(slot=>{
      if(slot) localStorage.setItem("wa2.save.auto",JSON.stringify(slot));
      window.taps=[];
      addEventListener("pointerdown",e=>{
        window.taps.push({at:e.timeStamp,target:e.target.closest("button")?.dataset.tool??e.target.className});
      },true);
    },consecutive?{scene:"1013",scope:"root",idx:913,version:1,cursor:{kind:"movie",token:8},
      route:newRoute(),sprites:{},bg:null,filter:null,at:"",label:""}:null);
    await p.goto(base);
    const build=await p.locator('meta[name="wa2-build"]').first().evaluateAll(m=>m[0]?.content);
    if (process.env.WA2_EXPECT_BUILD) assert.equal(build,process.env.WA2_EXPECT_BUILD);
    await p.getByRole("button",{name:consecutive?"自动档":"新游戏",exact:true}).tap();
    if(!consecutive) {
      await at(4);
      await p.touchscreen.tap(width/2,height/2);
    }
    await p.waitForFunction(()=>document.querySelector(".videohole video")?.currentTime>.12);
    const button=await p.locator(".mvhint:not(.film-quality)").boundingBox();
    const x=Math.round(button.x+button.width/2),y=Math.round(button.y+button.height/2);
    const skip=()=>p.touchscreen.tap(x,y);
    await skip();
    await p.waitForTimeout(mode==="later"?350:85);
    const first=await state();
    if(consecutive) assert.equal(first.video,"MV090.mp4","First tap must advance to the next movie");
    else assert(first.pc===6 && !first.menu && !first.video,"First tap must immediately skip to WAIT");
    if(mode==="mouse") await p.mouse.click(x,y);
    else if(mode==="keyboard") await p.keyboard.press("Escape");
    else await skip();
    const second=await state();
    if(["mouse","keyboard","later"].includes(mode)) {
      assert(second.menu,mode+" must still open the menu");
    } else {
      const [a,b]=second.taps;
      assert(b.at-a.at<260,"test failed to send a rapid second touch");
      if(width<height) assert.equal(b.target,"menu","test missed the overlapping toolbar control");
      assert(!second.menu && first.pc===second.pc && first.video===second.video,
        "Touch escaped the movie: "+JSON.stringify({build,...second}));
      await p.touchscreen.tap(width/2,height/2);
      if(consecutive) await p.locator(".videohole").waitFor({state:"detached"});
      else {
        await at(9);
        await p.touchscreen.tap(width/2,height/2);
        await at(12);
        await p.locator(".dialogue-body").waitFor();
      }
    }
    assert.deepEqual(errors,[]);
    console.log(build??"development",width+"x"+height,mode,"ok");
  } finally {await p.context().close()}
}

try {
  for(const [w,h] of [[390,844],[320,568],[844,390]]) await run(w,h,"repeat");
  for(const mode of ["mouse","keyboard","later"]) await run(390,844,mode);
  await run(844,390,"consecutive");
} finally {await browser.close();await server?.close()}
