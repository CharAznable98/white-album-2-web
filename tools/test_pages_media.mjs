/** Production only. Verify the URLs, decoded buffers and SW-controlled page
 * that the browser actually used, independently of the build-time checks. */
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { existsSync,statSync } from "node:fs";
import { chromium } from "playwright-core";
import { newRoute } from "../src/engine/flow.ts";

const base=(process.env.BASE??"http://localhost:4174/").replace(/\/?$/,"/");
const response=await fetch(base+"data/manifest.json");
assert.equal(response.status,200);
const manifest=await response.json();
assert(manifest.audioAliases && manifest.build,"BASE must point to the Pages build");
const png="assets/bgs/root/T0000.png",webp="assets/bgs/root/T0000.webp";
const title=manifest.titleAssets?.root??png;
assert.equal(title,manifest.titleAssets?.root?webp:png);
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});
const errors=[];
const watch=page=>{
  page.setDefaultTimeout(12000);
  page.on("pageerror",e=>errors.push(e.message));
};
const plate=/\/assets\/bgs\/(?:ic|root)\/T0000\.(?:png|webp)(?:\?|$)/;

async function decoded(page,expected) {
  await page.waitForFunction(expected=>{
    const image=document.querySelector(".title-bg");
    return image?.getAttribute("src")===expected && image.complete && image.naturalWidth;
  },expected);
  const shape=await page.locator(".title-bg").evaluate(async image=>{
    await image.decode();
    return [image.naturalWidth,image.naturalHeight];
  });
  assert.deepEqual(shape,[1280,856]);
  await page.getByRole("button",{name:"新游戏",exact:true}).waitFor();
}

async function titleOffline() {
  const context=await browser.newContext();
  const p=await context.newPage();
  watch(p);
  const physical=[],served=[];
  // Routing disables Chromium's HTTP cache. The offline reload must use
  // the worker's stored asset, not a previous image retained by Chrome.
  await context.route(plate,r=>{
    physical.push(r.request().url());
    return r.continue();
  });
  p.on("response",r=>{
    if (plate.test(r.url())) served.push([r.url(),r.status(),r.fromServiceWorker()]);
  });
  await p.goto(base);
  await decoded(p,title);
  // Wait for the resolved cache lookups. A Promise object alone may satisfy
  // a browser predicate before the installation and its cache puts finish.
  const artwork=[title,
    manifest.titleAssets?.logo??"assets/bgs/root/T0010.png",
    ...["T0020","T0101","T0201","weather"].map(k=>"assets/bgs/root/"+k+".png")];
  const deadline=Date.now()+10000;
  while (!await p.evaluate(async keys=>!!navigator.serviceWorker.controller &&
    (await Promise.all(keys.map(k=>caches.match(k)))).every(Boolean),artwork)) {
    assert(Date.now()<deadline,"incomplete offline title");
    await p.waitForTimeout(40);
  }
  const cached=await p.evaluate(async title=>{
    const r=await caches.match(title);
    const head=new Uint8Array(await r.arrayBuffer(),0,16);
    return [r.headers.get("Content-Type").split(";")[0],Array.from(head)];
  },title);
  assert.equal(cached[0],title===webp?"image/webp":"image/png");
  if(title===webp) assert.equal(Buffer.from(cached[1]).toString("latin1",8,16),"WEBPVP8L");
  else assert.deepEqual(cached[1].slice(0,4),[137,80,78,71]);
  assert.deepEqual([...new Set(physical)],[base+title]);
  const before=physical.length;
  served.length=0;
  await context.setOffline(true);
  await p.reload();
  await decoded(p,title);
  await p.waitForFunction(()=>document.querySelectorAll(".title-item .title-type").length===6);
  assert.equal(physical.length,before,"offline title attempted another download");
  assert.deepEqual(served,[[base+title,200,true]]);
  await context.close();
  console.log("Title online and offline",title);
}

async function title404() {
  if(title!==webp) return;
  const p=await browser.newPage({serviceWorkers:"block"});
  watch(p);
  const paths=[];
  await p.route(plate,r=>{
    const url=r.request().url();
    paths.push(url);
    return url===base+webp ? r.fulfill({status:404,body:"missing"}) : r.continue();
  });
  await p.goto(base);
  await decoded(p,png);
  assert.deepEqual(paths,[base+webp,base+png]);
  await p.close();
  console.log("WebP 404 recovered using original PNG");
}

async function aliases() {
  const p=await browser.newPage({serviceWorkers:"block",reducedMotion:"reduce"});
  watch(p);
  // Resume directly on a line without its original audio state. This
  // isolates the chosen samples from scene sounds and their PCM footprint.
  const {ops}=await (await fetch(base+"data/scenario/2003.json")).json();
  assert.equal(ops[15].t,"line");
  await p.addInitScript(blob=>localStorage.setItem("wa2.save.auto",JSON.stringify(blob)),{
    scene:"2003",idx:15,scope:"root",route:newRoute(),sprites:{},bg:null,filter:null,at:"",label:"media",
    version:1,cursor:{kind:"line",token:ops[15].token},
  });
  const requests=[];
  p.on("request",r=>{
    if (/\/assets\/audio\/(?:se|bgm)\//.test(r.url())) requests.push(r.url());
  });
  await p.goto(base);
  await p.getByRole("button",{name:/自动档/}).click();
  await p.waitForFunction(()=>window.__wa2?.idx===15 && window.__wa2.audioState.ctx==="running");
  for (const kind of ["se","bgm"]) {
    const candidates=Object.entries(manifest.audioAliases).filter(([from,to])=>{
      if(!from.startsWith(kind+"/ic/") || !to.startsWith(kind+"/root/")) return false;
      const bytes=statSync("public/assets/audio/"+to).size;
      return bytes>8000 && bytes<(kind==="se"?32000:220000);
    });
    assert(candidates.length,"missing "+kind+" alias");
    const pair=candidates[randomInt(candidates.length)].map(path=>"assets/audio/"+path);
    requests.length=0;
    const result=await p.evaluate(async ({kind,pair})=>{
      const a=window.__wa2Audio;
      a.stopAll();
      const before=a.state().cacheBytes;
      const starts=[],states=[];
      const start=AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start=function(...args) {
        starts.push(this.buffer);
        return start.apply(this,args);
      };
      try {
        for (const url of [...pair,pair[0]]) {
          if(kind==="bgm") await a.playBgm(url,0,undefined,true);
          else await a.playSe(url,0,true);
          const state=a.state(),channel=state.active.find(c=>c.key===(kind==="bgm"?"bgm":"se0"));
          states.push([channel?.url,channel?.scheduled,kind==="bgm"?state.bgm:a.lastSe,state.cacheBytes-before]);
          a.stopAll();
        }
      } finally {AudioBufferSourceNode.prototype.start=start;}
      const first=starts[0];
      return {states,reused:starts.length===3 && starts.every(b=>b===first),
        pcm:first && first.length*first.numberOfChannels*4};
    },{kind,pair});
    const physical=manifest.pcmEffects?.includes(pair[1].slice("assets/audio/".length)) ?
      pair[1].slice(0,-4)+".bin" : pair[1];
    assert.deepEqual(requests,[base+physical]);
    assert(result.reused && result.pcm>0,pair[0]+" did not share a decoded buffer");
    assert.deepEqual(result.states,[...pair,pair[0]].map(url=>[url,1,url,result.pcm]));
    console.log(kind,pair[0],"→",pair[1],"one request, one PCM buffer");
  }
  await p.close();
}

try {
  await aliases();
  await titleOffline();
  await title404();
  assert.deepEqual(errors,[]);
} finally {await browser.close();}
