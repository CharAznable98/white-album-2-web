import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import { previewFast } from "./preview_fast.mjs";

// Poll the resolved boolean. A Promise itself is truthy in versions of
// waitForFunction that check the predicate before awaiting it.
async function until(page, predicate, arg) {
  const end=Date.now()+8000;
  while (!await page.evaluate(predicate,arg)) {
    if (Date.now()>end) throw new Error("Timed out waiting for "+predicate);
    await page.waitForTimeout(30);
  }
}

const port = Number(process.env.WA2_TEST_PORT || 52388);
const server = await previewFast(port);
const imageRequests=[];
let brokenInstall=false;
let pendingTitle;
server.middlewares.stack.unshift({route:"",handle:(req,res,next)=>{
  if(pendingTitle && req.url==="/assets/bgs/root/T0000.png") {
    const state=pendingTitle;
    state.count++;
    res.on("close",()=>state.closed++);
    const bytes=readFileSync("public"+req.url);
    res.writeHead(200,{"Content-Type":"image/png","Content-Length":bytes.length,"Cache-Control":"public, max-age=60"});
    res.write(bytes.subarray(0,16384));
    state.first.resolve();
    state.finish.promise.then(()=>{if(!res.destroyed)res.end(bytes.subarray(16384));});
    return;
  }
  if (brokenInstall && req.url.startsWith("/assets/") && req.url.endsWith(".js")) {
    res.setHeader("Content-Type","text/html");
    res.end("<!doctype html>failed deploy");
    return;
  }
  if (req.url.includes("/bak/b100700.png")) {
    imageRequests.push(Date.now());
    if (imageRequests.length>1) return next();
    res.setHeader("Content-Type","image/png");
    res.end("corrupt");
    return;
  }
  if (!req.url.includes("bad-link") && !req.url.includes("retry-image")) return next();
  if (req.url.includes("?wa2-retry=")) {
    res.setHeader("Content-Type","image/png");
    res.end(readFileSync("public/favicon.png"));
    return;
  }
  res.setHeader("Content-Type","text/html");
  res.end("<!doctype html><title>SPA fallback</title>");
}});
const browser = await chromium.launch({ executablePath:process.env.CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe" });
try {
  const context = await browser.newContext({reducedMotion:"reduce"});
  const p = await context.newPage();
  p.setDefaultTimeout(12000);
  p.on("pageerror", error=>console.error(error.message));
  const home = "http://127.0.0.1:"+port+"/";
  await p.goto(home + "#scene=2003");
  await p.waitForFunction(()=>!!navigator.serviceWorker.controller && !!window.__wa2?.line);
  const shell = await p.evaluate(async()=>{
    await caches.open("different-app-cache");
    await caches.open("wa2-web:" + location.origin + "/other/:older:media");
    const cache = await caches.open((await caches.keys()).find(k=>k.endsWith(":shell")));
    return (await cache.keys()).map(r=>r.url);
  });
  assert(shell.some(s=>s.endsWith(".js")) && shell.some(s=>s.endsWith(".css")));
  assert(shell.some(s=>s.endsWith("/data/manifest.json")));
  assert(!shell.some(s=>/\/T00[01]0\.png$/.test(s)),"deep link preloaded title art");
  console.log("shell cached",shell.length);
  pendingTitle={count:0,closed:0,first:Promise.withResolvers(),finish:Promise.withResolvers()};
  const immediate=await context.newPage();
  try {
    await immediate.goto(home,{waitUntil:"domcontentloaded"});
    await immediate.getByRole("button",{name:"新游戏",exact:true}).waitFor();
    for(let i=0;i<100 && !pendingTitle.count;i++) await immediate.waitForTimeout(20);
    assert.equal(pendingTitle.count,1);
    await pendingTitle.first.promise;
    assert(await immediate.evaluate(()=>!!navigator.serviceWorker.controller));
    await immediate.getByRole("button",{name:"新游戏",exact:true}).click();
    for(let i=0;i<100 && !pendingTitle.closed;i++) await immediate.waitForTimeout(20);
    assert.equal(pendingTitle.closed,1,"worker still downloading title artwork after entry");
    assert.equal(pendingTitle.count,1);
    assert(!await immediate.evaluate(async()=>!!await caches.match("assets/bgs/root/T0000.png")));
    console.log("Leaving the menu cancelled the in-flight title and stored no partial image");
  } finally {
    pendingTitle.finish.resolve();
    pendingTitle=undefined;
    await immediate.close();
  }
  await p.waitForFunction(()=>localStorage.getItem("wa2.gallery.v1")?.includes("b100700"));
  assert.equal(imageRequests.length,2);
  assert(imageRequests[1]-imageRequests[0]>=950);
  console.log("corrupt image recovered on the same frame without request flooding");
  for (const path of ["assets/bad-link.js","assets/bad-link.png","data/bad-link.txt","data/bad-link.json"]) {
    assert.equal(await p.evaluate(async path=>(await fetch(path)).status,path),502);
    assert(!await p.evaluate(async path=>!!await caches.match(path),path));
  }
  const broken="assets/retry-image.png";
  assert.equal(await p.evaluate(async path=>(await fetch(path+"?wa2-retry=1")).status,broken),200);
  await until(p,async path=>!!await caches.match(path),broken);
  assert.equal(await p.evaluate(async path=>(await fetch(path)).status,broken),200);
  assert(!await p.evaluate(async path=>!!await caches.match(path+"?wa2-retry=1"),broken));
  console.log("HTML fallback rejection and canonical retry cache passed");
  const worker=context.serviceWorkers()[0];
  await worker.evaluate(async()=>{
    // Exercise real CacheStorage eviction at a small threshold without
    // allocating hundreds of MiB on every test run.
    const state=buckets.get(assets);
    await state.writes;
    const original=state.limit;
    state.limit=100;
    try {
      await remember(assets,url("assets/a.png"),new Response(new Uint8Array(80)));
      await remember(assets,url("assets/b.png"),new Response(new Uint8Array(30)));
      const cache=await caches.open(assets);
      if (await cache.match(url("assets/a.png")) || !await cache.match(url("assets/b.png")))
        throw new Error("media budget eviction failed");
      const put=Cache.prototype.put;
      let tries=0;
      Cache.prototype.put=function(...args) {
        if (++tries===1) throw new DOMException("full","QuotaExceededError");
        return put.apply(this,args);
      };
      try {
        await remember(assets,url("assets/c.png"),new Response(new Uint8Array(20)));
        if (tries!==2 || await cache.match(url("assets/b.png")) || !await cache.match(url("assets/c.png")))
          throw new Error("quota recovery failed");
      } finally {Cache.prototype.put=put}
    } finally {state.limit=original}
  });
  console.log("media byte ceiling, rolling eviction and quota recovery passed");
  const movie = "assets/movies/mv001.mp4";
  const source = readFileSync("public/"+movie);
  const request = header=>p.evaluate(async ([movie,header])=>{
    const res=await fetch(movie,{ headers:{Range:header} });
    const bytes=new Uint8Array(await res.arrayBuffer());
    return { status:res.status,range:res.headers.get("Content-Range"),size:bytes.length,head:Array.from(bytes.slice(0,10)) };
  },[movie,header]);
  assert.equal((await request("bytes=10-19")).size,10);
  assert(!await p.evaluate(async path=>!!await caches.match(path),movie));
  const full=await request("bytes=0-");
  assert.equal(full.status,206);
  assert.equal(full.size,source.length);
  await until(p,async path=>!!await caches.match(path),movie);
  await context.setOffline(true);
  const fragment = await request("bytes=10-19");
  assert.equal(fragment.status,206);
  assert.equal(fragment.range,"bytes 10-19/"+source.length);
  assert.deepEqual(fragment.head,[...source.subarray(10,20)]);
  assert.deepEqual((await request("bytes=-8")).head,[...source.subarray(-8)]);
  assert.equal((await request("bytes="+(source.length+100)+"-")).status,416);
  assert.equal((await request("bytes="+(source.length-50)+"-")).size,50);
  console.log("cached media range, suffix, open range and 416 verified");
  await until(p,async()=>!!await caches.match("data/scenario/2003.json",{ignoreSearch:true}) &&
    !!await caches.match("data/scripts/root/2003.txt",{ignoreSearch:true}));
  await p.reload();
  await p.waitForFunction(()=>!!window.__wa2?.line);
  assert.equal(await p.evaluate(()=>window.__wa2.scene),"2003");
  await context.setOffline(false);
  const other=await context.newPage();
  await other.goto(home+"favicon.png");
  const original=await p.evaluate(()=>navigator.serviceWorker.controller.scriptURL);
  brokenInstall=true;
  await p.evaluate(async()=>{
    const reg=await navigator.serviceWorker.register("sw.js?v=broken");
    const worker=reg.installing;
    if (!worker || worker.state==="redundant") return;
    await new Promise(resolve=>worker.addEventListener("statechange",()=>{
      if (worker.state==="redundant" || worker.state==="installed") resolve();
    }));
  });
  assert(!await p.evaluate(()=>caches.has("wa2-web:"+location.origin+"/:broken:shell")));
  assert.equal(await p.evaluate(()=>navigator.serviceWorker.controller.scriptURL),original);
  brokenInstall=false;
  console.log("invalid shell rejected, active deployment preserved");
  await p.evaluate(async()=>{ await navigator.serviceWorker.register("sw.js?v=next-build"); });
  await until(p,async()=>(await navigator.serviceWorker.getRegistration())?.waiting?.scriptURL.endsWith("next-build"));
  await p.close();
  assert.equal(await other.evaluate(()=>navigator.serviceWorker.controller.scriptURL),original);
  assert(await other.evaluate(async()=>!!await caches.match("data/scenario/2003.json",{ignoreSearch:true})));
  await other.close();
  const fresh=await context.newPage();
  await fresh.goto(home+"favicon.png");
  await until(fresh,async()=>navigator.serviceWorker.controller?.scriptURL.endsWith("next-build") &&
      !(await caches.keys()).some(k=>k.startsWith("wa2-web:"+location.origin+"/:") &&
        !k.includes("next-build") && !k.includes(":shared:")));
  const keys=await fresh.evaluate(()=>caches.keys());
  assert(keys.includes("different-app-cache"));
  assert(keys.includes("wa2-web:"+home+"other/:older:media"));
  assert(keys.includes("wa2-web:"+home+":next-build:shell"));
  console.log("offline resume, update and scope isolation passed");
  const start=await browser.newContext({reducedMotion:"reduce"});
  const title=await start.newPage();
  await title.goto(home);
  await until(title,async()=>navigator.serviceWorker.controller?.state==="activated" &&
    (await Promise.all(["root/T0010","root/T0000","root/T0101","root/T0020","root/T0201","root/weather"]
      .map(k=>caches.match("assets/bgs/"+k+".png")))).every(Boolean));
  assert(!await title.evaluate(async()=>!!await caches.match("assets/bgs/ic/T0000.png")));
  await start.setOffline(true);
  await title.reload();
  await title.waitForFunction(()=>[".title-bg",".title-logo"].every(s=>document.querySelector(s)?.naturalWidth));
  await title.waitForFunction(()=>document.querySelectorAll(".menu .title-type").length===6);
  await start.close();
  console.log("First-visit title cached offline without preloading the other chapter");

  // A first installation can finish mid-game with the title URL unchanged.
  let release;
  const delayed=new Promise(resolve=>{release=resolve;});
  const visits=[];
  server.middlewares.stack.unshift({route:"",handle:(req,res,next)=>{
    if (req.url.startsWith("/sw.js")) return delayed.then(next);
    if (req.url.includes("/1001.txt") || req.url.includes("/1001.json")) visits.push(req.url);
    next();
  }});
  const cold=await browser.newContext({reducedMotion:"reduce"});
  const reader=await cold.newPage();
  try {
    await reader.goto(home);
    await reader.getByRole("button",{name:"新游戏",exact:true}).click();
    await until(reader,()=>window.__wa2?.scene==="1001" && !!window.__wa2.movie);
    assert.equal(await reader.evaluate(()=>navigator.serviceWorker.controller),null);
    assert.deepEqual(await reader.evaluate(()=>[location.hash,history.state?.__wa2Scene]),["","1001"]);
    release();
    await until(reader,async()=>!!await caches.match("data/scenario/1001.json",{ignoreSearch:true}) &&
      !!await caches.match("data/scripts/root/1001.txt",{ignoreSearch:true}));
    assert.deepEqual(visits.sort(),["/data/scenario/1001.json","/data/scripts/root/1001.txt"]);
    await cold.setOffline(true);
    await reader.reload();
    await until(reader,()=>window.__wa2?.scene==="1001" && (window.__wa2.movie || window.__wa2.line));
    console.log("Cold title → new game recovered both scene files offline without a duplicate request");
  } finally {
    release();
    await cold.close();
  }
} finally {
  await browser.close();
  server.httpServer.close();
}
