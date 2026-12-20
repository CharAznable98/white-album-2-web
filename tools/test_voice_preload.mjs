// Run with BASE pointing at a packed production build. Measure input to
// Web Audio scheduling and first non-silent samples, excluding speaker latency.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";

const base=(process.env.BASE??"http://localhost:4174/").replace(/\/?$/,"/");
const {voicePacks}=await (await fetch(base+"data/manifest.json")).json();
assert.equal(voicePacks?.version,2,"BASE must serve the production voice packs");
const prefix="assets/audio/voice/root/";
const digits=id=>String(id).padStart(5,"0");
const voice=id=>prefix+"v"+digits(id)+".ogg";
// Scene 2003 opens with consecutive voices. Derive the first group-to-group
// transition from this build rather than assuming a particular pack size.
let next=0;
const groups=voicePacks.root.map(count=>{const id=next; next+=count; return {count,id};});
const boundary=groups.find(({id,count},i)=>
  id>=729 && id<=743 && count>1 && groups[i-1].count>1);
assert(boundary,"No pack transition in 2003 opening");
const revision=voicePacks.revisions.root[Math.floor(boundary.id/256)];
assert.match(revision,/^[0-9a-f]{16}$/);
const pack=base+prefix+"p"+digits(boundary.id)+"-"+boundary.count+"-"+revision+".bin";
const before=voice(boundary.id-1),target=voice(boundary.id);
const latency=400;
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});

async function measure(mobile,mode) {
  // Fresh HTTP, worker, compressed data and PCM caches for every sample.
  const context=await browser.newContext({serviceWorkers:"block",reducedMotion:"reduce",
    viewport:mobile?{width:390,height:844}:{width:1366,height:768},hasTouch:mobile,isMobile:mobile});
  const p=await context.newPage();
  p.setDefaultTimeout(10000);
  const errors=[],priorities=[];
  p.on("pageerror",e=>errors.push(e.message));
  const cdp=await context.newCDPSession(p);
  await cdp.send("Network.enable");
  cdp.on("Network.requestWillBeSent",({request})=>{
    if(request.url.split("?")[0]===pack) priorities.push(request.initialPriority);
  });
  await p.route(pack,async route=>{
    await delay(latency);
    await route.continue();
  });
  await p.addInitScript(({mode,pack,target})=>{
    localStorage.setItem("wa2.settings",JSON.stringify({skipUnread:true}));
    Object.defineProperty(navigator,"connection",{value:{
      effectiveType:mode==="3g"?"3g":"4g",saveData:mode==="saver"}});
    const probe=window.probe={actions:[],requests:[],starts:[]};
    for(const type of ["keydown","pointerup"]) addEventListener(type,e=>{
      if(type==="pointerup" || e.code==="Space") probe.actions.push(performance.now());
    },true);
    const fetch=window.fetch;
    window.fetch=function(input,init) {
      if(new URL(input.url??input,location).href.split("?")[0]===pack) {
        const request={at:performance.now(),voice:window.__wa2?.voice,priority:init?.priority};
        probe.requests.push(request);
        init.signal.addEventListener("abort",()=>{request.aborted=true;},{once:true});
      }
      return fetch.apply(this,arguments);
    };
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args) {
      const row=window.__wa2Audio?.state().active.find(c=>c.key==="voice0" && c.scheduled===1);
      if(row?.url!==target) return start.apply(this,args);
      // Tap the source directly so BGM cannot trigger the first-sample mark.
      const meter=this.context.createAnalyser();
      this.connect(meter);
      const data=new Float32Array(meter.fftSize);
      const result=start.apply(this,args);
      const event={at:performance.now(),state:this.context.state,
        duration:this.buffer.duration,offset:args[0]-this.context.currentTime};
      probe.starts.push(event);
      const read=()=>{
        meter.getFloatTimeDomainData(data);
        if(data.some(v=>Math.abs(v)>0.001)) {
          event.signal=performance.now();
          this.disconnect(meter);
        } else if(performance.now()-event.at<5000) requestAnimationFrame(read);
      };
      requestAnimationFrame(read);
      return result;
    };
  },{mode,pack,target});
  const advance=()=>mobile?p.touchscreen.tap(180,150):p.keyboard.press("Space");
  try {
    await p.goto(base+"#scene=2003");
    await p.waitForFunction(()=>window.__wa2?.idx===15 && !!window.__wa2.line);
    await p.keyboard.press("Shift");
    for(let id=727;id<boundary.id;id++) {
      if(id!==727) await advance();
      await p.waitForFunction(url=>window.__wa2.audioState.ctx==="running" &&
        window.__wa2.audioState.active.some(c=>c.url===url && c.key==="voice0" && c.scheduled===1),voice(id));
      if(id===boundary.id-2) {
        await p.waitForTimeout(550);
        assert.deepEqual(priorities,[],"prefetched before reaching the last line of the pack");
      }
    }
    if(mode==="skip" || mode==="handoff") {
      await p.waitForFunction(()=>window.probe.requests.length===1);
    } else {
      // Both network profiles get identical dwell time and injected network delay.
      await p.waitForTimeout(450+latency+300);
    }
    const warm=mode!=="3g" && mode!=="saver";
    const snapshot=await p.evaluate(()=>({...window.probe,voice:window.__wa2.voice,idx:window.__wa2.idx}));
    assert.equal(snapshot.voice,before);
    assert.deepEqual(snapshot.starts,[],"speculation started playback");
    assert.equal(snapshot.requests.length,warm?1:0,mode);
    if(warm) {
      const [r]=snapshot.requests;
      assert.equal(r.voice,before);
      assert.equal(r.priority,"low");
      assert(r.at-snapshot.actions.at(-1)>=440,"lookahead did not wait for settled reading");
      assert.deepEqual(priorities,["Low"]);
    }
    if(mode==="skip") {
      const skip=p.getByRole("button",{name:"跳过",exact:true});
      await skip.click();
      await p.waitForFunction(idx=>window.probe.requests[0].aborted && window.__wa2.idx>idx,snapshot.idx);
      await p.waitForTimeout(latency);
      assert.equal(await skip.getAttribute("aria-pressed"),"true");
      assert.deepEqual(await p.evaluate(()=>window.probe.starts),[]);
      assert.deepEqual(priorities,["Low"],"skip retried the discarded voice");
      return;
    }
    await advance();
    await p.waitForFunction(url=>window.probe.starts[0]?.signal && window.__wa2.audioState.active.some(
      c=>c.url===url && c.key==="voice0" && c.scheduled===1 && c.level>0),target);
    const after=await p.evaluate(()=>({...window.probe,voice:window.__wa2.voice}));
    assert.equal(after.voice,target);
    assert.equal(after.requests.length,1,"duplicate transfer during demand handoff");
    assert(!after.requests[0].aborted);
    assert.equal(after.starts.length,1);
    const [start]=after.starts;
    assert.equal(start.state,"running");
    assert(start.duration>0 && start.offset<=0.01,JSON.stringify(start));
    const input=after.actions.at(-1);
    const ms=Math.round(start.at-input);
    assert(ms>=0);
    if(!warm) {
      assert(after.requests[0].at>=input);
      assert.deepEqual(priorities,["High"]);
      assert(ms>=latency-5);
    } else if(mode==="handoff") {
      assert(input-after.requests[0].at<latency,"advance missed the in-flight pack");
    }
    return {startMs:ms,signalMs:Math.round(start.signal-input)};
  } finally {
    await context.close();
    assert.deepEqual(errors,[]);
  }
}

try {
  console.log("2003",before,"→",target,"added pack delay",latency,"ms");
  for(const mobile of [false,true]) {
    const cold=await measure(mobile,"3g");
    const warm=await measure(mobile,"4g");
    console.log(mobile?"touch":"desktop",{cold,warm,savedMs:cold.signalMs-warm.signalMs});
    assert(cold.startMs-warm.startMs>latency/2,"preloading failed to hide network latency");
    assert(cold.signalMs-warm.signalMs>latency/2,"no improvement in first non-silent samples");
  }
  console.log("Save-Data demand (ms)",await measure(true,"saver"));
  console.log("In-flight handoff (ms)",await measure(true,"handoff"));
  await measure(false,"skip");
  console.log("Skip cancelled the in-flight pack");
} finally {
  await browser.close();
}
