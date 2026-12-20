/** Chrom(e|ium) endurance check. Builds to memory and uses a fresh profile.
 * Run with node tools/test_endurance.mjs. WA2_ROUNDS=10 doubles the default run.
 * CDP measures the renderer heap and DOM, not GPU memory or whole-browser RSS.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { previewFast } from "./preview_fast.mjs";
import { MAX_LINES, MAX_UNITS } from "../src/engine/rewind.ts";

const executablePath=process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync);
const scenes=["1002","1004","1006","2002","2004","2005","2301","2401","3002","3010","3201","2003"];
const rounds=Number(process.env.WA2_ROUNDS ?? 5);
assert(Number.isInteger(rounds) && rounds>=5);
const MiB=1024*1024;
const mb=n=>Math.round(100*n/MiB)/100;
const server=await previewFast(0);
let browser;
try {
  browser=await chromium.launch({executablePath});
  const context=await browser.newContext({reducedMotion:"reduce",viewport:{width:1366,height:768}});
  const p=await context.newPage();
  const cdp=await context.newCDPSession(p);
  const errors=[], samples=[];
  let switches=0, highAudio=0, highStorage=0, highVoices=0, maxChannels=0, maxHistory=0;
  const images=new Set(), voices=new Set();
  const fault=message=>{if(errors.length<10)errors.push(message)};
  p.setDefaultTimeout(15000);
  p.on("pageerror",e=>fault(e.message));
  p.on("crash",()=>fault("Renderer crash"));
  p.on("console",msg=>{
    if (msg.type()==="error" || msg.text().includes("Audio load failed")) fault(msg.text().slice(0,140));
  });
  p.on("requestfailed",r=>{
    // Advancing dialogue intentionally cancels pending voice and cue fetches.
    if (!(r.url().includes("/assets/audio/") && r.failure()?.errorText==="net::ERR_ABORTED"))
      fault(r.failure()?.errorText+" "+r.url());
  });
  p.on("response",response=>{
    const path=new URL(response.url()).pathname;
    if (response.status()>=400) fault(response.status()+" "+path);
    if (path.endsWith(".png")) images.add(path);
    if (path.includes("/voice/")) voices.add(path);
  });

  const inspect=async(scene,expectLong=false)=>{
    const state=await p.evaluate(()=>{
      const a=window.__wa2.audioState;
      const auto=JSON.parse(localStorage.getItem("wa2.save.auto"));
      const backups=JSON.parse(localStorage.getItem("wa2.checkpoints")??"[]");
      const stops=auto.history.filter(h=>h.stop);
      return {
        scene:auto.scene, kind:auto.cursor.kind, history:auto.history.length, backups:backups.length,
        points:stops.length, units:stops.reduce((n,h)=>n+JSON.stringify(h.stop).length,0),
        nested:stops.some(h=>"history" in h.stop), active:a.active.length, bytes:a.cacheBytes,ctx:a.ctx,
        voices:window.__wa2.voicePlays,
        storage:Object.keys(localStorage).filter(k=>k.startsWith("wa2."))
          .reduce((n,k)=>n+2*(k.length+localStorage.getItem(k).length),0),
      };
    });
    assert.equal(state.scene,scene);
    assert.equal(state.kind,"line");
    assert.equal(state.ctx,"running");
    assert(state.bytes<=48*MiB,"decoded audio cache exceeded 48 MiB");
    assert(state.backups<=8 && state.history<=199 && state.points<=MAX_LINES+1);
    assert(!state.nested && state.units<=MAX_UNITS);
    if(expectLong){
      assert.equal(state.history,199);
      assert.equal(state.points,MAX_LINES);
    }else{
      // A direct scene load clears the previous log, unlike an in-story goto.
      assert(state.history>=1 && state.history<=4,JSON.stringify(state));
    }
    highAudio=Math.max(highAudio,state.bytes);
    highStorage=Math.max(highStorage,state.storage);
    highVoices=Math.max(highVoices,state.voices);
    maxChannels=Math.max(maxChannels,state.active);
    maxHistory=Math.max(maxHistory,state.history+1);
    assert.deepEqual(errors,[]);
  };
  async function logCycle(expected) {
    await p.keyboard.press("b");
    await p.locator(".history-line").first().waitFor();
    const rows=await p.locator(".history-line").count();
    assert.equal(await p.locator(".rewind").count(),rows);
    if (expected) assert.equal(rows,expected);
    await p.keyboard.press("Escape");
    await p.locator(".backlog-overlay").waitFor({state:"detached"});
  }
  async function measure() {
    // Sample identical points with dialogue history closed and pending audio decoded.
    await p.waitForFunction(()=>window.__wa2.audioState.active.every(c=>c.scheduled>0));
    await p.waitForTimeout(200);
    await cdp.send("HeapProfiler.collectGarbage");
    await cdp.send("HeapProfiler.collectGarbage");
    const heap=await cdp.send("Runtime.getHeapUsage");
    const dom=await cdp.send("Memory.getDOMCounters");
    const attached=await p.evaluate(()=>document.querySelectorAll("*").length);
    const row={switches,jsMiB:mb(heap.usedSize),embedderMiB:mb(heap.embedderHeapUsedSize??0),
      buffersMiB:mb(heap.backingStorageSize??0),attached,documents:dom.documents,
      nodes:dom.nodes,listeners:dom.jsEventListeners};
    samples.push(row);
    console.log(JSON.stringify(row));
  }

  await p.goto(server.resolvedUrls.local[0]+"#scene=1003");
  await p.waitForFunction(()=>!!window.__wa2?.line && !!navigator.serviceWorker.controller);
  await p.keyboard.press("Shift");
  await p.waitForFunction(()=>window.__wa2.audioState.ctx==="running");
  for (let i=0;i<230;i++) await p.keyboard.press("Space");
  await inspect("1003",true);
  await logCycle(200);
  for(let round=0;round<rounds;round++) {
    for(const scene of scenes) {
      await p.evaluate(id=>window.__wa2Load(id),scene);
      await p.waitForFunction(id=>window.__wa2?.scene===id && !!window.__wa2.line,scene);
      for(let i=0;i<4;i++) await p.keyboard.press("Space");
      await p.waitForFunction(()=>window.__wa2.audioState.active.every(c=>c.scheduled>0));
      switches++;
      await inspect(scene);
    }
    await logCycle();
    await measure();
  }
  // Compare only complete, equally warmed passes. Noise margins include JS code
  // optimization, the 24-image LRU and the two most recent React commit trees.
  const warm=samples[1], last=samples[samples.length-1];
  assert(last.jsMiB<=warm.jsMiB+8,"retained JS heap growth");
  assert(last.embedderMiB<=warm.embedderMiB+8,"retained embedder growth");
  assert(last.attached<=warm.attached+12 && last.nodes<=warm.nodes+120,"retained DOM growth");
  assert(last.documents<=warm.documents && last.listeners<=warm.listeners+30,"retained document/listener growth");
  assert(highAudio>0 && highVoices>10 && maxChannels<20);
  assert(images.size>24 && voices.size>10);
  assert.deepEqual(errors,[]);
  console.log("Endurance passed",JSON.stringify({switches,uniqueScenes:scenes.length+1,images:images.size,
    voices:voices.size,voicePlays:highVoices,peakSampledAudioMiB:mb(highAudio),peakChannels:maxChannels,
    peakStorageKiB:Math.round(highStorage/1024),maxHistory,errors:errors.length}));
} finally {
  await browser?.close();
  server.httpServer.close();
}
