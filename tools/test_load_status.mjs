// node tools/test_load_status.mjs [--browser]
import assert from "node:assert/strict";
import {mock} from "node:test";
import {beginLoad,clearLoads,currentLoads,observeLoads,recentFailures} from "../src/engine/loadStatus.ts";

mock.timers.enable({apis:["setTimeout"]});
const tick=ms=>mock.timers.tick(ms);
let changes=0,retries=0;
const unsubscribe=observeLoads(()=>changes++);
try {
  for (const kind of ["image","voice","script","movie"]) {
    const fast=beginLoad(kind,"warm");
    fast.progress(9,10);
    tick(549);
    fast.finish();
  }
  assert.equal(changes,0,"fast transfers must not flash");
  const part=beginLoad("voice","/assets/audio/foo.ogg?wa2-retry=3#token");
  part.progress(7,20);
  tick(549);
  assert.deepEqual(currentLoads(),[]);
  tick(1);
  assert.equal(currentLoads()[0].fraction,35);
  const count=changes;
  for(const args of [[35,100],[0,0],[NaN,1],[2,1],[-1,10],[1,Infinity]]) part.progress(...args);
  assert.equal(changes,count,"duplicate or invalid fraction");
  part.progress(2,3);
  assert.equal(currentLoads()[0].fraction,66);
  part.fail("integrity",()=>retries++);
  part.progress(3,3);
  part.fail("network",()=>assert.fail("duplicate"));
  const failed=currentLoads()[0];
  assert.equal(failed.failure,"integrity");
  assert.equal(failed.path,"foo.ogg");
  assert.equal(recentFailures().length,1);
  failed.retry();failed.retry();
  assert.equal(retries,1);
  assert.deepEqual(currentLoads(),[]);
  const old=beginLoad("image","before.png");
  old.fail("missing",()=>assert.fail("stale retry"));
  const oldRetry=currentLoads()[0].retry;
  const pending=beginLoad("movie","queued.mp4");
  clearLoads();
  const current=beginLoad("image","after.png");
  pending.fail("timeout");
  oldRetry();
  tick(550);
  assert.deepEqual(currentLoads().map(item=>item.path),["after.png"]);
  const sound=beginLoad("voice","after.ogg");
  sound.fail("decode");
  tick(12000);
  assert.deepEqual(currentLoads().map(item=>item.path),["after.png"]);
  current.finish();
  for (let i=0;i<35;i++) {
    const load=beginLoad("script","scene-"+i);
    load.fail("offline");
    load.finish();
  }
  assert.equal(recentFailures().length,32);
  assert.equal(recentFailures()[0].path,"scene-3");
  assert.deepEqual(currentLoads(),[]);
  console.log("Load timing, progress, stale handles, retry, teardown and bounded diagnostics passed");
} finally {unsubscribe();clearLoads();mock.timers.reset();}

if(process.argv.includes("--browser")) await verifyLayouts();

async function verifyLayouts() {
  const {chromium}=await import("playwright-core");
  const {existsSync,readFileSync}=await import("node:fs");
  const {previewFast}=await import("./preview_fast.mjs");
  const {cursorAt,isSave}=await import("../src/engine/store.ts");
  const {newRoute}=await import("../src/engine/flow.ts");
  const {ops}=JSON.parse(readFileSync("public/data/scenario/1002.json"));
  const save={scene:"1002",idx:944,scope:"root",version:1,cursor:cursorAt(ops[944]),route:newRoute(),
    at:new Date().toISOString(),label:"IC",bg:null,bgStems:["b100401"],filter:null,sprites:{},positions:{}};
  assert(isSave(save));
  const server=process.env.BASE?null:await previewFast(0);
  const browser=await chromium.launch({executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/chromium","/usr/bin/google-chrome"
  ].find(existsSync)});
  async function check(width,height,mobile) {
    const p=await browser.newPage({viewport:{width,height},isMobile:mobile,hasTouch:mobile,locale:"zh-CN",
      reducedMotion:"no-preference",serviceWorkers:"block"});
    p.setDefaultTimeout(7500);
    const gate=Promise.withResolvers(),errors=[];
    p.on("pageerror",e=>errors.push(e.message));
    await p.addInitScript(blob=>{
      Object.defineProperty(navigator,"connection",{value:{effectiveType:"3g",saveData:true}});
      localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
      localStorage.setItem("wa2.settings",JSON.stringify({lang:"cn",textSpeed:48}));
    },save);
    let attempts=0;
    await p.route(/\/assets\/bgs\/[^/]+\/b100501\.(png|webp)/,async route=>{
      const path=new URL(route.request().url());
      if(path.pathname.endsWith(".webp")) return route.abort();
      if(++attempts===1) return route.fulfill({status:503,body:"unavailable"});
      await gate.promise;
      if(!p.isClosed()) await route.continue();
    });
    try {
      await p.goto(process.env.BASE??server.resolvedUrls.local[0]);
      await p.getByRole("button",{name:/自动档/}).click();
      await p.waitForFunction(()=>window.__wa2?.idx===944 && window.__wa2.reveal>=window.__wa2.textLen);
      const start=await p.evaluate(()=>performance.now());
      await p.keyboard.press("Space");
      const retry=p.getByRole("button",{name:"重试画面"});
      await retry.waitFor();
      const layout=await retry.evaluate(btn=>{
        const rect=btn.closest(".load-row").getBoundingClientRect();
        const controls=[...document.querySelectorAll(".stage button")].filter(node=>
          !node.closest(".load-indicator") && node.getClientRects().length);
        const overlaps=controls.filter(node=>{
          const r=node.getBoundingClientRect();
          return r.left<rect.right && r.right>rect.left && r.top<rect.bottom && r.bottom>rect.top;
        });
        const box=btn.getBoundingClientRect();
        return {controls:controls.length,collision:overlaps.map(node=>node.outerHTML.slice(0,80)),
          rect:[rect.x,rect.y,rect.width,rect.height],safe:rect.x>=0 && rect.y>=0 &&
            rect.right<=innerWidth && rect.bottom<=innerHeight && box.width>=44 && box.height>=44 &&
            document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)===btn,idx:window.__wa2.idx};
      });
      assert(layout.controls>=5 && layout.safe);
      assert.deepEqual(layout.collision,[]);
      if(mobile) await retry.tap(); else await retry.click();
      await p.waitForFunction(()=>window.__wa2.idx===947 && !!window.__wa2.line);
      const elapsed=await p.evaluate(start=>performance.now()-start,start);
      assert(elapsed>=380 && elapsed<910,"retry altered the 30-frame wait "+elapsed);
      await p.getByRole("progressbar",{name:"画面加载中"}).waitFor();
      assert.equal(attempts,2);
      assert.equal(await p.evaluate(()=>window.__wa2.idx),layout.idx,"retry advanced the story");
      gate.resolve();
      await p.locator('.load-row[data-kind="image"]').waitFor({state:"detached"});
      assert(await p.evaluate(()=>window.__wa2.idx===947 && !window.__wa2.bgFading),
        "late image replayed the fade or advanced the story");
      assert.deepEqual(errors,[]);
      console.log(width+"x"+height,layout);
    } finally {gate.resolve();await p.context().close();}
  }
  try {
    await check(390,844,true);
    await check(844,390,true);
    await check(1366,768,false);
  } finally {await browser.close();await server?.close();}
}
