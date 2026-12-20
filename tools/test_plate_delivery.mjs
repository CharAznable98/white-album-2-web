// Throttle the real production plate in a cold tab. Compare the two wire
// representations at the same stop, including their first Canvas draw.
import assert from "node:assert/strict";
import {existsSync,statSync} from "node:fs";
import {chromium} from "playwright-core";
import {beforeStop} from "./story_fixture.mjs";

const server=process.argv.includes("--fast") ? await (await import("./preview_fast.mjs")).previewFast(0,{productionMedia:true}) : null;
const base=(server?.resolvedUrls.local[0]??process.env.BASE??"http://localhost:4174/").replace(/\/?$/,"/");
const host=new URL(base).hostname;
assert(["localhost","127.0.0.1"].includes(host),"Use a local production preview");
const manifest=await (await fetch(base+"data/manifest.json")).json();
const music=process.argv.includes("--music");
const tracks=["24","25"].map(n=>"assets/audio/bgm/root/bgm000"+n+".ogg");
if(music) {
  if(server && !manifest.musicBytes)
    manifest.musicBytes=Object.fromEntries(tracks.map(path=>[path,statSync("dist/"+path).size]));
  for(const path of tracks) assert(manifest.musicBytes?.[path]>0,path);
}
const original="assets/bgs/ic_bak/b102010.png";
const compact=original.replace(".png",".webp");
const preview=manifest.entryPreviews?.includes(original)
  ? "assets/entry-previews/ic_bak/b102010.avif" : "assets/save-previews/ic_bak/b102010.webp";
assert(manifest.losslessPlates?.includes(original),"Build with FFmpeg/libwebp to compare both formats");
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync)});

async function time(mode) {
  const c=await browser.newContext({serviceWorkers:"block",reducedMotion:"reduce",
    isMobile:true,hasTouch:true,viewport:{width:390,height:844},locale:"zh-CN"});
  const p=await c.newPage();
  p.setDefaultTimeout(20000);
  const errors=[],requests=[],started=[];
  p.on("pageerror",e=>errors.push(e.message));
  p.on("request",r=>{
    if (r.url()===base+compact || r.url()===base+preview)
      started.push(performance.now());
    for (const path of [original,compact]) if(r.url()===base+path) requests.push(path);
    if (r.url()===base+preview) requests.push("preview");
  });
  try {
    const protocol=await c.newCDPSession(p);
    await protocol.send("Network.enable");
    await protocol.send("Network.setCacheDisabled",{cacheDisabled:true});
    await p.route(/\/data\/manifest\.json(\?|$)/,async r=>{
      const data={...manifest};
      if(mode==="legacy") delete data.losslessPlates;
      if(mode==="eager") delete data.musicBytes;
      await r.fulfill({json:data});
    });
    if(mode==="corrupt") await p.route(base+compact,r=>r.fulfill({contentType:"image/webp",body:"bad data"}));
    await p.addInitScript(({saveData,preview})=>{
      // A slow connection suppresses all speculative downloads. Start time
      // is the player's actual touch; the requested background is still real.
      Object.defineProperty(navigator,"connection",{value:{effectiveType:"3g",saveData}});
      const state=window.trace={audio:[]};
      const start=AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start=function(when,offset=0,...rest){
        const {duration,sampleRate}=this.buffer;
        state.audio.push({when,offset,duration,sampleRate,lead:when-this.context.currentTime,loop:this.loop});
        return start.call(this,when,offset,...rest);
      };
      addEventListener("pointerup",()=>{if(window.__wa2?.scene==="1007") state.start=performance.now();},true);
      const draw=CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage=function(img,...args){
        const value=draw.call(this,img,...args);
        if (!state.preview && img.src?.endsWith("/"+preview))
          state.preview={at:performance.now(),rect:args};
        if (!state.at && /\/bgs\/ic_bak\/b102010\.(png|webp)$/.test(img.src)) {
          state.at=performance.now();
          state.img=img;
          state.rect=args;
        }
        return value;
      };
    },{saveData:mode==="saver",preview});
    await p.goto(base);
    await beforeStop(p,"1007",-1);
    await p.waitForSelector(".dialogue.revealed");
    assert.deepEqual(requests,[]);
    if(mode!=="corrupt") await protocol.send("Network.emulateNetworkConditions",{
      offline:false,latency:100,downloadThroughput:500000,uploadThroughput:125000,
      connectionType:"cellular3g",
    });
    await p.touchscreen.tap(180,150);
    await p.waitForFunction(()=>window.__wa2?.scene==="1008" && window.__wa2.idx===8 &&
      !!window.__wa2.line && window.trace.at);
    const result=await p.evaluate(async()=>{
      const {img,at,start,preview,rect}=window.trace;
      const canvas=document.createElement("canvas");
      canvas.width=img.naturalWidth;
      canvas.height=img.naturalHeight;
      const ctx=canvas.getContext("2d");
      ctx.drawImage(img,0,0);
      const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",pixels));
      const timing=performance.getEntriesByName(img.src).at(-1);
      return {drawMs:Math.round(at-start),size:[canvas.width,canvas.height],
        previewMs:preview && Math.round(preview.at-start),rect,previewRect:preview?.rect,
        body:timing.encodedBodySize,hash:Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("")};
    });
    if(music) {
      await p.waitForFunction(()=>window.trace.audio.some(a=>a.loop && a.duration>109 && a.duration<111));
      const {audio,transfers}=await p.evaluate(paths=>({
        audio:window.trace.audio,transfers:paths.map(path=>performance.getEntriesByName(new URL(path,location.href).href)
          .map(r=>({start:r.startTime-window.trace.start,end:r.responseEnd-window.trace.start,bytes:r.encodedBodySize})))
      }),[...tracks,compact]);
      const intro=audio.filter(a=>Math.abs(a.duration-28.86)<.01 && !a.loop);
      const loop=audio.filter(a=>a.loop && a.duration>109 && a.duration<111);
      assert.equal(intro.length,1);
      assert.equal(loop.length,1);
      assert(transfers.every(rows=>rows.length===1),JSON.stringify(transfers));
      const [[a],[b],[art]]=transfers;
      tracks.forEach((path,i)=>assert.equal(transfers[i][0].bytes,manifest.musicBytes[path]));
      result.gapSamples=(loop[0].when-intro[0].when-intro[0].duration+intro[0].offset)*intro[0].sampleRate;
      result.loopLead=loop[0].lead;
      result.afterIntroMs=Math.round(b.start-a.end);
      result.afterArtMs=Math.round(b.start-art.end);
      assert(Math.abs(result.gapSamples)<1 && result.loopLead>1);
    }
    const expected={corrupt:[compact,"preview",original],legacy:[original],saver:[compact],webp:[compact,"preview"],eager:[compact,"preview"]};
    assert.deepEqual(requests,expected[mode]);
    // A confirmed 3G link should request the visible preview alongside
    // the chosen plate, even if decoding the full WebP later fails.
    if (started.length===2) assert(started[1]-started[0]<250,"3G preview delayed");
    if (mode==="webp" || mode==="eager") {
      assert(result.previewMs>0 && result.previewMs<result.drawMs/2);
      assert.deepEqual(result.previewRect,result.rect);
    } else if(mode!=="corrupt") assert.equal(result.previewMs,undefined);
    assert.deepEqual(errors,[]);
    assert(result.drawMs>0 && result.body>0);
    console.log(mode,result);
    if (process.argv.includes("--verbose")) console.table(await p.evaluate(()=>performance.getEntriesByType("resource")
      .filter(r=>r.responseEnd>=window.trace.start)
      .map(r=>[new URL(r.name).pathname, Math.round(r.startTime-window.trace.start),
        Math.round(r.responseEnd-window.trace.start),r.encodedBodySize])));
    return result;
  } finally {await c.close();}
}

try {
  if(music) {
    const eager=await time("eager"),adaptive=await time("webp");
    assert.equal(eager.hash,adaptive.hash);
    assert(eager.afterArtMs<0 && adaptive.afterIntroMs>500,"loop should yield bandwidth to the stage");
    assert(adaptive.drawMs<eager.drawMs,"no improvement at 4 Mbit/s");
  } else if(process.argv.includes("--current")) await time("webp");
  else {
    const fallback=await time("corrupt");
    const png=await time("legacy"),webp=await time("webp"),saver=await time("saver");
    for (const row of [fallback,webp,saver]) {
      assert.deepEqual(row.size,png.size);
      assert.equal(row.hash,png.hash);
    }
    assert.equal(fallback.body,png.body);
    assert.equal(saver.body,webp.body);
    assert(webp.body<png.body*.85);
    assert(webp.drawMs<png.drawMs,"no improvement at 4 Mbit/s");
  }
} finally {await browser.close();await server?.close();}
