// Fresh, cache-disabled Chromium contexts. Observe wire transfers with CDP,
// and the actual detached image drawn by Canvas. No story media is recorded.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { newRoute } from "../src/engine/flow.ts";
import { previewFast } from "./preview_fast.mjs";
import { platePaths } from "./story_fixture.mjs";

const server=process.env.BASE?null:await previewFast(0);
const base=(process.env.BASE??server.resolvedUrls.local[0]).replace(/\/?$/,"/");
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});
const physical=await platePaths(base);
const manifest=await (await fetch(base+"data/manifest.json")).json();
const staged=!!manifest.pcmStreams && manifest.entryPreviews?.includes("assets/bgs/bak/b106010.png");
const opening=physical("assets/bgs/bak/b106010.png"),crossing=physical("assets/bgs/ic_bak/b102010.png");
const movie="assets/movies/mv010.mp4";
const pair=id=>["data/scenario/"+id+".json","data/scripts/root/"+id+".txt"];
const latency=310;

async function run(cross,mode) {
  const warm=mode==="wifi" || mode==="inflight" || mode==="touch";
  const mobile=mode!=="wifi";
  const plate=cross?crossing:opening;
  const expected=pair(cross?"1008":"1001");
  const context=await browser.newContext({locale:"zh-CN",serviceWorkers:"block",
    reducedMotion:cross?"reduce":"no-preference",hasTouch:mobile,isMobile:mobile,
    viewport:mobile?{width:390,height:844}:{width:1366,height:768}});
  const p=await context.newPage();
  p.setDefaultTimeout(8000);
  const errors=[],traffic=[];
  p.on("pageerror",e=>errors.push(e.message));
  const cdp=await context.newCDPSession(p);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled",{cacheDisabled:true});
  cdp.on("Network.requestWillBeSent",({request})=>{
    const key=new URL(request.url).pathname.slice(new URL(base).pathname.length);
    traffic.push({key,priority:request.initialPriority});
  });
  const count=key=>traffic.filter(t=>t.key===key).length;
  const scripts=()=>traffic.filter(t=>/^data\/(scenario|scripts)\//.test(t.key));
  const plates=()=>traffic.filter(t=>/^assets\/bgs\/(ic_)?bak\//.test(t.key));
  const films=()=>traffic.filter(t=>/\.mp4$/i.test(t.key));
  // Hold the transfer open. Escape during actual playback must not replace a
  // detached video with a second request or load any real movie in this test.
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  await p.route(/\.mp4(\?|$)/i,async r=>{await gate;await r.abort()});
  // An indexed chapter plate must start even if neither script is ready.
  if(cross) await p.route(/\/1008\.(txt|json)$/,async route=>{
    await delay(latency);
    await route.continue();
  });
  await p.route(/\.(png|webp|jpe?g|gif)(\?|$)/i,async route=>{
    if(route.request().url().includes(plate)) await delay(latency);
    await route.fulfill({contentType:"image/svg+xml",headers:{"Cache-Control":"no-store"},
      body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#a7c6de"/></svg>'});
  });
  const auto=cross?{scene:"1007",scope:"root",idx:4598,route:newRoute(),sprites:{},bg:null,filter:null,at:"",label:""}:null;
  await p.addInitScript(({mode,auto,plate})=>{
    if(auto) localStorage.setItem("wa2.save.auto",JSON.stringify(auto));
    Object.defineProperty(navigator,"connection",{value:{
      type:"wifi",effectiveType:mode==="3g"?"3g":"4g",saveData:mode==="saver",
    }});
    const q=window.probe={scripts:[],plates:[]};
    const now=()=>performance.now();
    document.addEventListener("load",e=>{
      if(e.target instanceof HTMLImageElement && e.target.classList.contains("title-bg"))
        q.background=now();
    },true);
    addEventListener("click",e=>{if(e.target.closest(".title-wrap button")) q.click=now()},true);
    const fetch=window.fetch;
    window.fetch=function(input,init) {
      const path=new URL(input.url??input,location).pathname;
      if(/\/data\/(scenario|scripts)\//.test(path)) q.scripts.push({at:now(),priority:init?.priority,path});
      return fetch.apply(this,arguments);
    };
    const src=Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,"src");
    const seen=new WeakMap();
    Object.defineProperty(HTMLImageElement.prototype,"src",{...src,set(value){
      if (/\/f0000\.(png|webp)$/.test(value))
        this.addEventListener("load",()=>q.maskReady=now(),{once:true});
      if(new URL(value,location).pathname.endsWith("/"+plate)) {
        const event={at:now(),priority:this.fetchPriority};
        q.plates.push(event);
        seen.set(this,event);
        this.addEventListener("load",()=>event.loaded=now(),{once:true});
      }
      src.set.call(this,value);
    }});
    const draw=CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage=function(image,...args){
      const result=draw.call(this,image,...args);
      if (image.src?.endsWith("/b106010.avif") && image.naturalWidth===1280) q.preview??=now();
      const event=seen.get(image);
      if(event && !event.draw) event.draw=now();
      return result;
    };
  },{mode,auto,plate});

  try {
    await p.goto(base);
    await p.waitForFunction(()=>window.probe.background && document.querySelector(".title-bg")?.complete);
    await p.waitForTimeout(750);
    const pre=await p.evaluate(()=>window.probe);
    const titleWarm=warm && !cross;
    assert.deepEqual(scripts().map(t=>t.key).sort(),titleWarm?expected:[]);
    assert.deepEqual(plates(),[]);
    assert.deepEqual(films(),[]);
    assert.deepEqual(traffic.filter(t=>/^assets\/(sprites|audio\/voice|movies)\//.test(t.key)),[]);
    assert.deepEqual(pre.plates,[]);
    if(titleWarm) {
      assert.equal(pre.scripts.length,2);
      assert(scripts().every(t=>t.priority==="Low"));
      for(const s of pre.scripts) assert(s.at-pre.background>=398 && s.priority==="low");
    }
    const action=p.getByRole("button",{name:cross?"自动档":"新游戏",exact:true});
    if(mobile) await action.tap();
    else await action.click();
    let advance;
    if(cross) {
      await p.waitForFunction(()=>window.__wa2?.scene==="1007" && window.__wa2.idx===4598 && window.__wa2.line);
      if(mode==="inflight") await p.waitForFunction(()=>window.probe.plates.length);
      else await p.waitForTimeout(500+latency+240);
      assert.equal(count(plate),warm?1:0);
      for(const key of expected) assert.equal(count(key),warm?1:0);
      advance=await p.evaluate(()=>performance.now());
      if(mobile) await p.touchscreen.tap(180,150);
      else await p.keyboard.press("Space");
      await p.waitForFunction(()=>window.__wa2.scene==="1008" && window.__wa2.idx===8 && window.__wa2.line);
    } else {
      await p.waitForFunction(()=>window.__wa2?.scene==="1001" && window.__wa2.idx===4 && !window.__wa2.movie);
      await p.waitForTimeout(500);
      assert.equal(count(plate),warm?1:0);
      assert.equal(count(movie),warm?1:0);
      assert(!await p.locator("video").isVisible());
      advance=await p.evaluate(()=>performance.now());
      if(mobile) await p.touchscreen.tap(180,150);
      else await p.keyboard.press("Space");
      await p.locator(".videohole video").waitFor();
      await p.waitForFunction(()=>window.__wa2?.movie);
      await p.keyboard.press("Escape");
      await p.waitForFunction(()=>window.__wa2.scene==="1001" && window.__wa2.idx===12 && window.__wa2.line);
      assert.equal(count(movie),1);
    }
    await p.waitForFunction(()=>window.probe.plates.some(e=>e.draw));
    const q=await p.evaluate(()=>window.probe);
    assert.equal(count(plate),1,"duplicate transfer "+plate);
    assert.equal(q.plates.length,1,"new Image allocated at handoff");
    const [image]=q.plates;
    if(cross && warm) {
      const next=q.scripts.filter(s=>/\/1008\.(txt|json)$/.test(s.path));
      assert.equal(next.length,2);
      assert(Math.abs(image.at-next[0].at)<latency/2,"plate serialized behind scripts");
    }
    assert(image.at>=q.click && image.loaded<=image.draw);
    if(warm) {
      assert.equal(image.priority,"low");
      assert(image.at<advance);
      if(mode==="inflight") assert(image.loaded>advance);
      else assert(image.loaded<=advance);
    } else {
      assert(image.at>=advance);
      const readyAtMovie=!cross && mode==="3g" && q.maskReady<advance;
      if (!cross && mode==="3g" && staged) {
        assert.equal(count("assets/entry-previews/bak/b106010.avif"),1);
        assert(q.preview>=advance && q.preview<=image.at,"the decoded opening preview should precede the full transfer");
        assert.equal(image.priority,"auto","the stage should own the lossless upgrade");
      } else {
        assert.equal(image.priority==="low",!!readyAtMovie,"only a confirmed opening mask can start the next frame early");
      }
    }
    for(const key of expected) {
      assert.equal(count(key),1,key);
      assert.equal(traffic.find(t=>t.key===key).priority,warm?"Low":"High");
    }
    console.log(cross?"1007→1008":"title→1001",mode,{
      titleScripts:pre.scripts.map(s=>Math.round(s.at-pre.background)),
      plateMsFromClick:Math.round(image.at-q.click),loadedBeforeAdvanceMs:Math.round(advance-image.loaded),
      transfers:{plate:count(plate),video:count(movie),scripts:expected.map(count)},
    });
  } finally {
    release();
    await context.close();
    assert.deepEqual(errors,[]);
  }
}

try {
  for(const mode of ["wifi","saver","3g"]) {
    await run(false,mode);
    await run(true,mode);
  }
  await run(false,"touch");
  await run(true,"inflight");
} finally {
  await browser.close();
  await server?.close();
}
