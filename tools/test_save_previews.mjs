// Run against a production build. Exercise the old PNG fallback by changing
// only the manifest capability in a fresh browser, keeping the slots identical.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { newRoute } from "../src/engine/flow.ts";
import { cursorAt, isSave, MANUAL_KEYS, PAGE_SIZE } from "../src/engine/store.ts";

const live=process.argv.includes("--live");
const base=(process.env.BASE??(live?"https://white-album-2-web.pages.dev/":"http://localhost:4174/")).replace(/\/?$/,"/");
const key=url=>new URL(url).pathname.slice(new URL(base).pathname.length);
const get=async path=>{
  const response=await fetch(base+path);
  assert.equal(response.status,200,path);
  return response.json();
};
const manifest=await get("data/manifest.json");
assert.equal(manifest.savePreviews,true,"BASE needs production save previews");
// Two consecutive lines share a real IC plate. All six stops precede the
// first sprite in their scenes, and only explicitly listed scenery may load.
const fixtures=[
  ["1008",8,"ic_bak/b102010"],["1008",9,"ic_bak/b102010"],
  ["1010",7,"ic_bak/b103800"],["2003",15,"bak/b100700"],
  ["2401",17,"bak/b207403"],["2501",13,"bak/b202713"],
];
assert.equal(fixtures.length,PAGE_SIZE);
const saves=await Promise.all(fixtures.map(async([scene,idx,asset],slot)=>{
  const {ops}=await get("data/scenario/"+scene+".json");
  const prefix=ops.slice(0,idx);
  const bgStems=prefix.findLast(o=>o.rec?.ev==="img")?.rec.stems;
  assert.match(asset,/^(ic_)?bak\/b\d+$/);
  assert.equal(bgStems?.[0],asset.split("/")[1]);
  assert(!prefix.some(o=>o.rec?.ev==="spr" && o.rec.show));
  assert.equal(ops[idx]?.t,"line");
  const save={version:1,scene,scope:"root",idx,cursor:cursorAt(ops[idx]),route:newRoute(),
    bg:null,bgStems,sprites:{},spriteStyle:{},filter:null,label:"",at:new Date(1700000000000+slot*60000).toISOString()};
  assert(isSave(save));
  return [MANUAL_KEYS[slot],save];
}));
const full=fixtures.map(([, ,asset])=>"assets/bgs/"+asset+".png");
const previews=fixtures.map(([, ,asset])=>"assets/save-previews/"+asset+".webp");
const unique=keys=>[...new Set(keys)].sort();
assert.equal(unique(full).length,5);
const plates=full.map(path=>manifest.losslessPlates?.includes(path) ? path.slice(0,-4)+".webp" : path);
const allowed=new Set([...full,...previews,...plates]);
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});

async function inspect(mobile,mode) {
  const context=await browser.newContext({serviceWorkers:live?"allow":"block",reducedMotion:"reduce",locale:"zh-CN",
    isMobile:mobile,hasTouch:mobile,viewport:mobile?{width:390,height:844}:{width:1366,height:768}});
  const page=await context.newPage();
  page.setDefaultTimeout(live?30000:8000);
  const expected=mode==="legacy"?full:previews;
  const selected=mobile?4:0;
  const fail=mode==="404"?previews[selected]:null;
  const requests=[],responses=[],errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{
    const k=key(r.url());
    if(allowed.has(k)) requests.push(k);
  });
  page.on("response",r=>{if(allowed.has(key(r.url()))) responses.push(r)});
  if(!live) await page.route(/\/data\/manifest\.json(\?|$)/,async route=>{
    if(mode!=="legacy") return route.continue();
    const response=await route.fetch();
    const data=await response.json();
    assert.equal(data.build,manifest.build);
    delete data.savePreviews;
    await route.fulfill({response,json:data});
  });
  if(!live) await page.route(/\.(png|webp|gif|jpe?g)(\?|$)/i,async route=>{
    const k=key(route.request().url());
    if(k===fail) return route.fulfill({status:404,body:"Missing preview"});
    if(allowed.has(k)) return route.continue();
    if(/^assets\/(save-previews|sprites|bgs\/(?:ic_)?bak)\//.test(k)) errors.push("Unexpected asset "+k);
    return route.fulfill({contentType:"image/svg+xml",body:
      '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="100%" height="100%" fill="#213960"/></svg>'});
  });
  await page.addInitScript(items=>{
    for(const [k,v] of items) localStorage.setItem(k,JSON.stringify(v));
    const draw=CanvasRenderingContext2D.prototype.drawImage;
    window.drawn=new Set();
    CanvasRenderingContext2D.prototype.drawImage=function(source,...args) {
      const result=draw.call(this,source,...args);
      if(source instanceof HTMLImageElement) window.drawn.add(source.src.split("#")[0]);
      return result;
    };
  },saves);
  const activate=locator=>mobile?locator.tap():locator.click();
  try {
    await page.goto(base);
    if(live){
      await page.waitForFunction(()=>navigator.serviceWorker.controller?.state==="activated");
      assert.equal(await page.locator('meta[name="wa2-build"]').getAttribute("content"),manifest.build);
    }
    await activate(page.getByRole("button",{name:"读档",exact:true}));
    const rows=page.locator(".save-row[data-slot]");
    await rows.nth(5).waitFor();
    assert.equal(await rows.count(),6);
    for(let i=0;i<6;i++) {
      const row=rows.nth(i);
      await row.scrollIntoViewIfNeeded();
      const img=row.locator(".save-info img");
      await img.waitFor({state:"attached"});
      assert.equal(await img.getAttribute("src"),expected[i]);
      assert.match(await row.locator(".save-excerpt").innerText(),i<3?/^IC\b/:/^CC\b/);
      if(expected[i]===fail) {
        await img.waitFor({state:"hidden"});
        assert.equal(await img.getAttribute("src"),fail);
        continue;
      }
      const [w,h]=await img.evaluate(async el=>{
        await el.decode();
        return [el.naturalWidth,el.naturalHeight];
      });
      if(mode==="legacy") assert(w>=1280 && h>=720);
      else assert.deepEqual([w,h],[288,162]);
    }
    assert.deepEqual([...requests].sort(),unique(expected),"list requested duplicates or original images");
    assert.deepEqual(responses.map(r=>key(r.url())).sort(),unique(expected));
    let bytes=0;
    for(const response of responses) {
      if(key(response.url())===fail) {assert.equal(response.status(),404);continue;}
      assert.equal(response.status(),200);
      assert.match(response.headers()["content-type"],mode==="legacy"?/^image\/png/:/^image\/webp/);
      // Count HTTP response bodies once per actual transfer, not per DOM row.
      bytes+=(await response.body()).byteLength;
    }
    if(mode!=="legacy") {
      const [scene,idx]=fixtures[selected];
      const original=plates[selected];
      const start=performance.now();
      await activate(rows.nth(selected).locator('[data-action="load"]'));
      await page.waitForFunction(([scene,idx,url])=>window.__wa2?.scene===scene && window.__wa2.idx===idx &&
        !!window.__wa2.line && window.drawn.has(url),[scene,idx,base+original]);
      if(live) console.log(mobile?"touch":"desktop",{scene,idx,previewBytes:bytes,untilDrawMs:Math.round(performance.now()-start)});
      assert.deepEqual(requests.slice(unique(expected).length),[original],"load should fetch only the selected original");
      assert.equal(responses.at(-1).status(),200);
      assert.equal(key(responses.at(-1).url()),original);
    }
    assert.deepEqual(errors,[]);
    return bytes;
  } finally {
    await context.close();
  }
}
try {
  console.log("Build",manifest.build,"6 slots, 5 unique backgrounds");
  for(const mobile of [false,true]) {
    if(live){await inspect(mobile,"current"); continue;}
    const pngBytes=await inspect(mobile,"legacy");
    const webpBytes=await inspect(mobile,"current");
    assert(webpBytes>0 && webpBytes<pngBytes);
    console.log(mobile?"touch":"desktop",{pngBytes,webpBytes,savedBytes:pngBytes-webpBytes,
      savedPercent:+(100*(1-webpBytes/pngBytes)).toFixed(2)});
  }
  if(!live){
    await inspect(true,"404");
    console.log("Online 404 did not fetch the original until an explicit load");
  }
} finally {
  await browser.close();
}
