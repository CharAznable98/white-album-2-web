// Compare the message backing with the actual stage and the input cursor,
// even when an expensive frame stalls the browser's main thread.
import assert from "node:assert/strict";
import { readFileSync,existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { previewFast } from "./preview_fast.mjs";
import { cursorAt } from "../src/engine/store.ts";
import { newRoute } from "../src/engine/flow.ts";

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe","C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync)});
try {
  const page=await browser.newPage({viewport:{width:1280,height:720},hasTouch:true,
    serviceWorkers:"block",reducedMotion:"no-preference"});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(7000);
  await page.route(/\/assets\/(bgs|sprites)\/[^/]+\/[a-z]+\d{6}\./i,r=>r.fulfill({contentType:"image/svg+xml",
    body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="100%" height="100%" fill="#f0f0f0"/></svg>'}));
  await page.goto(base);
  const press=key=>page.keyboard.press(key);
  const pc=idx=>page.waitForFunction(i=>window.__wa2?.idx===i,idx);
  const plate=page.locator(".reading-layer .window-plate");
  const alpha=()=>plate.evaluate(el=>Number(getComputedStyle(el).opacity));
  const duration=()=>plate.evaluate(el=>el.getAnimations()[0]?.effect.getTiming().duration);
  const ready=async()=>{
    await page.locator(".dialogue.revealed .dialogue-body").waitFor();
    await page.waitForFunction(()=>Number(getComputedStyle(document.querySelector(".window-plate")).opacity)===1);
  };
  const seed=async(scene,idx)=>{
    const {ops}=JSON.parse(readFileSync("public/data/scenario/"+scene+".json"));
    const blob={version:1,scope:"root",scene,idx,route:newRoute(),sprites:{},positions:{},
      bg:null,bgStems:["b103200"],filter:null,at:new Date().toISOString(),label:"window",
      cursor:cursorAt(ops[idx]),history:[],...(scene==="5000"?{paragraph:3}:{})};
    await page.evaluate(blob=>{
      localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
      localStorage.setItem("wa2.settings",JSON.stringify({lang:"cn",textSpeed:48,skipUnread:true}));
    },blob);
    await page.goto(base+"?resume="+scene+"-"+idx);
    await page.getByRole("button",{name:"自动档"}).tap();
    await pc(idx);
    await ready();
    await press("q");
    await page.waitForFunction(i=>JSON.parse(localStorage.getItem("wa2.save.quick"))?.idx===i,idx);
  };
  async function stall() {
    return page.evaluate(async()=>{
      const plate=document.querySelector(".window-plate");
      const alpha=()=>Number(getComputedStyle(plate).opacity);
      const before=alpha();
      // A synchronous task keeps the compositor moving while the scenario
      // and stage have no opportunity to advance. Do not fake performance.now.
      const until=performance.now()+650;
      while (performance.now()<until) {}
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const cv=document.querySelector(".stage canvas");
      const light=cv.getContext("2d").getImageData(16,16,1,1).data[0]/240;
      return {before,after:alpha(),light,idx:window.__wa2.idx};
    });
  }
  for (const [scene,idx,wait] of [["1002",1524,1527],["1005",519,522]]) {
    await seed(scene,idx);
    await press("Space");
    await pc(wait);
    await page.waitForFunction(()=>Number(getComputedStyle(document.querySelector(".window-plate")).opacity)<.92);
    assert.equal(await duration(),scene==="1002"?3000:2000);
    const sample=await stall();
    console.log(scene,"WR",sample);
    assert.equal(sample.idx,wait);
    assert(Math.abs(sample.light-sample.after)<.07,"WR ran ahead of the background during the stalled frame");
    await press("q");
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.quick")).idx),idx);
    await press("Escape");
    await page.locator(".menu-overlay").waitFor();
    const frozen=await alpha();
    await page.waitForTimeout(280);
    assert(Math.abs(frozen-await alpha())<.03,"WR changed while the menu was open");
    await page.getByRole("button",{name:"读档",exact:true}).tap();
    await page.getByRole("button",{name:"自动与备份"}).tap();
    await page.getByRole("group",{name:"自动档",exact:true}).getByRole("button",{name:"读",exact:true}).tap();
    await pc(idx);
    await ready();
    assert.equal(await alpha(),1);
  }
  await seed("5000",16);
  await press("Space");
  await pc(17);
  await page.locator(".window-only").waitFor();
  assert.equal(await duration(),500);
  const nb=await stall();
  console.log("5000 NB",nb);
  assert.equal(nb.idx,17);
  assert(nb.light>.98 && nb.after>.35,"NB disappeared while its script timer was still running");
  for(const next of [18,19,21]) {
    await page.touchscreen.tap(640,350);
    await pc(next);
    assert.equal(await page.locator(".dialogue-body").count(),0);
  }
  await page.touchscreen.tap(640,350);
  await page.locator(".dialogue-body").waitFor();
  assert.equal(await page.evaluate(()=>window.__wa2.idx),21);
  await seed("1011",608);
  await press("Space");
  await pc(610);
  assert.equal(await duration(),1000);
  // Release skip in the gap between the interpreter writing the new line
  // and React painting it. A second Playwright keypress can miss that gap.
  await page.evaluate(()=>{
    const original=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      original.apply(this,arguments);
      if(key!=="wa2.save.auto" || JSON.parse(value).idx!==614)return;
      Storage.prototype.setItem=original;
      queueMicrotask(()=>{
        window.beforeCommit=!document.querySelector(".dialogue-body");
        window.dispatchEvent(new KeyboardEvent("keydown",{key:"s",code:"KeyS",bubbles:true}));
      });
    };
  });
  await press("s");
  await pc(614);
  assert(await page.evaluate(()=>window.beforeCommit),"test did not cover the uncommitted line");
  await page.waitForFunction(()=>document.querySelector("[data-tool=skip]")?.getAttribute("aria-pressed")==="false");
  await page.locator(".dialogue-body").waitFor();
  assert.equal(await alpha(),1,"leaving skip must not replay the opening fade");
  await ready();
  assert.equal(await page.locator(".window-only").count(),0);
  assert.deepEqual(errors,[]);
  console.log("WR 60/120/180 and NB 30: stall, pause, restore, repeated taps and skip passed");
} finally {await browser.close();await server?.close();}
