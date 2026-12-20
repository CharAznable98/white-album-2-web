// Exercise the real movie, script, image and WebAudio channels with a
// controllable TimeRanges report. No synthetic clock or playback events.
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {chromium} from "playwright-core";
import {previewFast} from "./preview_fast.mjs";
import {postMovieWipe} from "../src/engine/lookahead.ts";
import {assetScope,soundUrl} from "../src/engine/manifest.ts";

const server=process.env.BASE?null:await previewFast(0,{productionMedia:process.argv.includes("--production-media")});
const base=process.env.BASE??server.resolvedUrls.local[0];
const deployed=await (await fetch(base+"data/manifest.json")).json();
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/chromium","/usr/bin/google-chrome"
].find(existsSync)});
const manifest=JSON.parse(readFileSync("public/data/manifest.json"));
const runner=(scene,idx)=>({scene,idx,events:JSON.parse(readFileSync("public/data/scenario/"+scene+".json")).ops});
const r=runner("1001",4),plan=postMovieWipe(manifest,r,true);
assert.equal(plan.ambient,soundUrl(manifest,assetScope(manifest,r.scene),8160));
assert.equal(plan.after,soundUrl(manifest,assetScope(manifest,r.scene),8159));
assert.deepEqual(plan,postMovieWipe(manifest,{...r,idx:6}));
assert.equal(postMovieWipe(manifest,r),undefined);
assert.equal(postMovieWipe(manifest,runner("1013",698),true),undefined);
assert.equal(postMovieWipe(manifest,runner("1013",707)).ambient,plan.ambient);
assert.equal(postMovieWipe(manifest,{...r,events:r.events.with(5,{t:"choice"})},true),undefined);
assert.equal(postMovieWipe(manifest,{...r,events:r.events.with(9,{t:"branch"})},true).after,undefined);

async function exercise(mode) {
  const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,
    serviceWorkers:"block",reducedMotion:"no-preference",locale:"zh-CN"});
  p.setDefaultTimeout(9500);
  const files=[],errors=[],gate=Promise.withResolvers(),mask=Promise.withResolvers();
  p.on("pageerror",e=>errors.push(e.message));
  p.on("request",r=>{
    if (r.url().includes("/save-previews/")) return;
    const key=/\/(se0056[89]|b106010|f0000)(?:-[a-f0-9]{16})?\.(bin|ogg|webp|png)$/.exec(new URL(r.url()).pathname)?.[1];
    if (key) files.push(key);
  });
  await p.route(/\/se00569(?:-[a-f0-9]{16})?\.(bin|ogg)$/,async route=>{await gate.promise;await route.continue();});
  if (mode==="priority" || mode==="interrupted") await p.route(/\/f0000\.(webp|png)$/,async route=>{
    await mask.promise;
    await route.continue();
  });
  await p.addInitScript(mode=>{
    const connection=Object.assign(new EventTarget(),{type:"cellular",effectiveType:"3g",saveData:mode==="saver"});
    Object.defineProperty(navigator,"connection",{value:connection});
    const src=Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,"src");
    Object.defineProperty(HTMLImageElement.prototype,"src",{...src,set(url){
      if (/\/f0000\.(png|webp)/.test(url)) window.maskImage=this;
      src.set.call(this,url);
    }});
    const proto=HTMLMediaElement.prototype,raw=Object.getOwnPropertyDescriptor(proto,"buffered");
    Object.defineProperty(proto,"buffered",{...raw,get(){
      if (!(this instanceof HTMLVideoElement))return raw.get.call(this);
      const duration=this.duration,full=window.full;
      // A gap between the current position and an already loaded tail.
      return {length:1,start:()=>full?0:duration-1,end:()=>duration};
    }});
    const play=AudioBufferSourceNode.prototype.start;
    window.played=[];
    AudioBufferSourceNode.prototype.start=function(...args){
      const active=window.__wa2Audio?.state()?.active??[];
      for (const [stem,channels] of [["se00569",1],["se00568",2]]) {
        if (this.buffer.numberOfChannels===channels && active.some(c=>c.url.endsWith("/"+stem+".ogg")&&c.scheduled)
            && !window.played.includes(stem)) window.played.push(stem);
      }
      return play.apply(this,args);
    };
  },mode);
  try {
    await p.goto(base);
    await p.getByRole("button",{name:"新游戏",exact:true}).tap();
    await p.waitForFunction(()=>window.__wa2?.idx===4);
    if (mode==="menu") {
      await p.keyboard.press("Escape");
      await p.locator(".menu-overlay").waitFor();
      await p.waitForTimeout(700);
      assert.deepEqual(files,[],"opening timer survived the menu");
      return;
    }
    if (mode==="opening" || mode==="interrupted") {
      await p.waitForTimeout(350);
      assert.deepEqual(files,[],"mask competed with immediate advance");
      await p.waitForFunction(()=>!!window.maskImage?.src);
      // The src setter runs before Playwright receives the network event.
      if (!files.includes("f0000")) await p.waitForRequest(/\/f0000\.(webp|png)$/);
      assert.deepEqual(files,["f0000"]);
      if (mode==="opening") await p.waitForFunction(()=>window.maskImage.naturalWidth===1280);
    } else {
      if (mode==="saver" || mode==="buffered") await p.waitForTimeout(mode==="saver"?650:350);
      await p.keyboard.press("Space");
    }
    const video=p.locator(".videohole video");
    await p.waitForFunction(()=>document.querySelector(".videohole video")?.currentTime>.1);
    if (mode==="interrupted") {
      assert.equal(await p.evaluate(()=>window.maskImage.hasAttribute("src")),false,
        "unfinished mask competed with the movie");
      mask.resolve();
      return;
    }
    if (mode==="opening") {
      assert.deepEqual(files,["f0000"],"unbuffered film must retain priority");
      await p.keyboard.press("Escape");
      await p.waitForTimeout(450);
      const staged=deployed.entryPreviews?.includes(plan.plate) && deployed.pcmStreams;
      assert.deepEqual([...files].sort(),staged?["f0000","se00569"]:["b106010","f0000","se00569"],
        "ready mask did not release the ambient transfer with the expected artwork budget");
      assert.deepEqual(await p.evaluate(()=>window.played),[],"preload played before its cue");
      gate.resolve();
      await p.waitForFunction(()=>window.__wa2?.idx===12 && window.played.length===2);
      assert.deepEqual(await p.evaluate(()=>window.played),["se00569","se00568"]);
      if (staged && !files.includes("b106010")) await p.waitForRequest(/\/b106010\.(?:webp|png)$/);
      assert.deepEqual(files.sort(),["b106010","f0000","se00568","se00569"]);
      return;
    }
    await video.evaluate(v=>v.currentTime=3);
    await p.waitForFunction(()=>document.querySelector(".videohole video")?.currentTime>3.5);
    assert.deepEqual(files,[],"an unbuffered gap was ignored");
    await p.evaluate(()=>window.full=true);
    if(mode==="priority") {
      await p.waitForTimeout(600);
      assert.deepEqual(files,["f0000"]);
      await p.evaluate(()=>navigator.connection.dispatchEvent(new Event("change")));
      await p.waitForTimeout(420);
      assert.deepEqual(files,["f0000"],"ordinary RTT updates restarted a transfer");
      mask.resolve();
    }
    await p.waitForTimeout(700);
    if(mode==="saver"){
      assert.deepEqual(files,[]);
      return;
    }
    assert.deepEqual([...files].sort(),["b106010","f0000","se00569"]);
    assert.deepEqual(await p.evaluate(()=>window.played),[]);
    if(mode==="cancel") {
      await p.evaluate(()=>{
        navigator.connection.saveData=true;
        navigator.connection.dispatchEvent(new Event("change"));
      });
      gate.resolve();
      await p.waitForTimeout(420);
      assert(!files.includes("se00568"));
      return;
    }
    const requested=p.waitForRequest(/\/se00568(?:-[a-f0-9]{16})?\.(bin|ogg)$/);
    gate.resolve();
    await requested;
    assert.deepEqual(await p.evaluate(()=>window.played),[]);
    await p.keyboard.press("Escape");
    await p.waitForFunction(()=>window.__wa2?.idx===12 && window.__wa2?.line && window.played.length===2);
    assert.deepEqual(await p.evaluate(()=>window.played),["se00569","se00568"]);
    assert.deepEqual(files.sort(),["b106010","f0000","se00568","se00569"]);
  } finally {
    mask.resolve();
    gate.resolve();
    await p.close();
    assert.deepEqual(errors,[]);
  }
}
try {
  for(const mode of ["opening","interrupted","menu","buffered","saver","cancel","priority"]){
    await exercise(mode);
    console.log("Opening handoff",mode,"passed");
  }
} finally {await browser.close();await server?.close();}
