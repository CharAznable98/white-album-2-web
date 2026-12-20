// Exercise the actual worker with Chrome's HTTP cache intact. Playwright's
// route.fulfill disables that cache and hides persistent SRI failures.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { chromium } from "playwright-core";

const catalog=JSON.parse(readFileSync("public/film/index.json","utf8"));
const film=catalog["110"];
const path="film/"+film.name;
const intact=readFileSync("public/"+path+"/0.bin");
const damaged=Buffer.from(intact);
damaged[1]^=1;
const hit={index:0,block:0};
const fault={catalog:true,corrupt:false,cache:false};
const web=createServer((req,res)=>{
  const key=req.url.slice(1).split("?")[0] || "index.html";
  if (key==="film/index.json") {
    hit.index++;
    if (fault.catalog) {
      res.writeHead(503);
      res.end();
      return;
    }
  }
  if (key===path+"/0.bin") {
    hit.block++;
    const data=fault.corrupt ? damaged : intact;
    res.writeHead(200,{"Cache-Control":fault.cache ? "public,max-age=600" : "no-store",
      "Content-Type":"application/octet-stream"});
    setTimeout(()=>res.end(data),200);
    return;
  }
  if (key==="index.html") {
    res.writeHead(200,{"Content-Type":"text/html"});
    res.end("<!doctype html><title>Film test</title>");
    return;
  }
  if (["sw.js","film/index.json","data/manifest.json","app.webmanifest","favicon.png"].includes(key)) {
    res.setHeader("Content-Type",key==="sw.js" ? "text/javascript" : key==="favicon.png" ? "image/png" : "application/json");
    res.end(readFileSync("public/"+key));
    return;
  }
  res.writeHead(404);
  res.end();
});

let browser;
async function freshPage() {
  hit.index=hit.block=0;
  const page=await browser.newPage();
  await page.goto("http://127.0.0.1:"+web.address().port+"/");
  await page.evaluate(async src=>{
    await navigator.serviceWorker.register("sw.js?v=recovery");
    await navigator.serviceWorker.ready;
    window.part=async (offset=0,signal=AbortSignal.timeout(8000))=>{
      try {
        const headers={Range:"bytes="+offset+"-"+(offset+7)};
        const res=await fetch(src,{headers,signal});
        return [res.status,...new Uint8Array(await res.arrayBuffer())];
      } catch (error) { return error.name; }
    };
  },path+".mp4");
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  assert.deepEqual(hit,{index:0,block:0},"optional films must not delay SW installation");
  return page;
}
const expected=offset=>[206,...intact.subarray(offset,offset+8)];
try {
  await new Promise(done=>web.listen(0,"127.0.0.1",done));
  browser=await chromium.launch({executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome","/usr/bin/chromium",
  ].find(existsSync)});
  const page=await freshPage();
  assert.deepEqual(await page.evaluate(()=>window.part()),[404]);
  assert.deepEqual(hit,{index:1,block:0});
  fault.catalog=false;
  const overlap=()=>page.evaluate(()=>Promise.all([window.part(),window.part(8),window.part(24)]));
  assert.deepEqual(await overlap(),[expected(0),expected(8),expected(24)]);
  assert.deepEqual(hit,{index:2,block:1},"three ranges should share one no-store transfer");

  // Stop the leading reader after the transfer has started.
  const readers=page.evaluate(()=>{
    window.first=new AbortController();
    return Promise.all([window.part(0,window.first.signal),window.part(32)]);
  });
  for (let i=0;i<100 && hit.block<2;i++) await page.waitForTimeout(10);
  await page.evaluate(()=>window.first.abort());
  assert.deepEqual(await readers,["AbortError",expected(32)]);
  assert.deepEqual(hit,{index:2,block:2});
  await page.context().close();

  fault.cache=fault.corrupt=true;
  const retry=await freshPage();
  const read=()=>retry.evaluate(()=>window.part());
  assert.equal(await read(),"TypeError","permanently damaged data must not reach the player");
  assert.deepEqual(hit,{index:1,block:2},"retry should be bounded");
  fault.corrupt=false;
  assert.deepEqual(await read(),expected(0));
  assert.deepEqual(hit,{index:1,block:3},"bad HTTP cache should be bypassed once");
  await retry.context().setOffline(true);
  assert.deepEqual(await read(),expected(0));
  assert.deepEqual(hit,{index:1,block:3},"cached verified block should work offline");
  console.log("Chrome HD catalog recovery, coalesced ranges, reader cancellation, SRI repair and offline replay passed");
} finally {
  await browser?.close();
  web.close();
}
