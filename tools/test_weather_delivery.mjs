// Real dialogue stops and rain/snow atlases. Fail only the selected files
// in this browser and require a single retry to recover all visible layers.
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";
import {newRoute} from "../src/engine/flow.ts";
import {cursorAt,isSave} from "../src/engine/store.ts";
import {updateWeather,rainSheet} from "../src/engine/weather.ts";
import {previewFast} from "./preview_fast.mjs";

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const chrome=process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync);
async function exercise(browser,extra) {
  const snow=extra==="actor",scene=snow?"2411":"5003",idx=snow?3747:253,next=snow?3750:254;
  const {ops,visuals}=JSON.parse(readFileSync("public/data/scenario/"+scene+".json"));
  const weather=updateWeather(null,ops[snow?3713:247].rec);
  const bgStems=(snow?ops[3712].rec:visuals[247][0]).stems;
  const sprites=snow?{set:ops[3744].rec.file}:{};
  const blob={scene,idx,scope:"root",version:1,cursor:cursorAt(ops[idx]),route:newRoute(),
    weather,bg:null,bgStems,sprites,positions:snow?{set:1}:{},filter:null,paragraph:snow?undefined:10,
    label:"test",at:new Date().toISOString()};
  assert(isSave(blob));
  const sheet=snow?"weather":rainSheet,blocked=[sheet];
  if(extra) blocked.push(snow?sprites.set.slice(0,-4):bgStems[0]);
  const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,
    reducedMotion:"reduce",serviceWorkers:"block"});
  p.setDefaultTimeout(7000);
  const errors=[],attempts=[],gate=Promise.withResolvers();
  p.on("pageerror",e=>errors.push(e.message));
  await p.addInitScript(({blob,sheet})=>{
    localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
    localStorage.setItem("wa2.settings",JSON.stringify({lang:"cn",textSpeed:48}));
    window.weatherDraws=0;
    const proto=CanvasRenderingContext2D.prototype,draw=proto.drawImage;
    proto.drawImage=function(image,...args){
      const result=draw.call(this,image,...args);
      if (image instanceof HTMLImageElement && decodeURIComponent(new URL(image.src).pathname)
          .endsWith("/"+sheet+".png") && !this.canvas.matches(".title-snow")) window.weatherDraws++;
      return result;
    };
  },{blob,sheet});
  await p.route(/\/assets\/(?:bgs|sprites|save-previews)\//,async route=>{
    const url=new URL(route.request().url());
    const stem=decodeURIComponent(url.pathname.split("/").pop()).split(".")[0];
    if(!blocked.includes(stem)) return route.continue();
    if(url.pathname.includes("/save-previews/")) return route.abort();
    const retry=url.searchParams.has("wa2-retry");
    attempts.push({stem,retry});
    if(!retry) return route.fulfill({status:503,body:"unavailable"});
    await gate.promise;
    if(!p.isClosed()) await route.continue();
  });
  try {
    await p.goto(base);
    const resume=p.getByRole("button",{name:/自动档/});
    await resume.waitFor();
    // Keep the automatic backoff from racing the manual retry.
    await p.evaluate(()=>Object.defineProperty(navigator,"onLine",{value:false}));
    await resume.tap();
    await p.waitForFunction(idx=>window.__wa2?.idx===idx && !!window.__wa2.line,idx);
    await p.waitForFunction(()=>window.__wa2.reveal>=window.__wa2.textLen);
    const retry=p.getByRole("button",{name:"重试画面"});
    await retry.waitFor();
    assert.deepEqual([...new Set(attempts.map(a=>a.stem))].sort(),blocked.slice().sort());
    assert.equal(await p.evaluate(()=>window.weatherDraws),0);
    await p.touchscreen.tap(195,425);
    await p.waitForFunction(next=>window.__wa2.idx===next && !!window.__wa2.line,next);
    await retry.tap();
    await p.getByRole("progressbar",{name:"画面加载中"}).waitFor();
    assert.deepEqual(attempts.filter(a=>a.retry).map(a=>a.stem).sort(),blocked.slice().sort());
    gate.resolve();
    await p.waitForFunction(()=>window.weatherDraws>0);
    await p.locator('.load-row[data-kind="image"]').waitFor({state:"detached"});
    assert.equal(await p.evaluate(()=>window.__wa2.idx),next);
    assert.deepEqual(errors,[]);
    console.log(browser.browserType().name(),scene,idx,"to",next,blocked,"continued and recovered together");
  } finally {gate.resolve();await p.close();}
}
try {
  for(const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]) {
    const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
    try {for(const mode of [null,"background","actor"]) await exercise(browser,mode);}
    finally {await browser.close();}
  }
} finally {await server?.close();}
