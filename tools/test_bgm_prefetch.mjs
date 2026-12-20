/** Hold only the real BGM loop response. Check the intro's signal while the
 * HTTP gate is closed, then compare the scheduled splice on the audio clock. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync,readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { previewFast } from "./preview_fast.mjs";

const scene="2003";
const json=name=>JSON.parse(readFileSync("public/data/"+name+".json"));
const cue=json("scenario/"+scene).ops.find(o=>o.rec?.ev==="bgm").rec;
const tracks=json("manifest").sound.bgm.root[cue.track].map(stem=>"assets/audio/bgm/root/"+stem+".ogg");
assert.equal(tracks.length,2);
assert(cue.loop);
const media=tracks.map(url=>{
  const bytes=readFileSync("public/"+url);
  return {size:bytes.length,sha:createHash("sha256").update(bytes).digest("hex")};
});
const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??"http://127.0.0.1:"+server.httpServer.address().port+"/";
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync)});
const gate=Promise.withResolvers();
try {
  const p=await browser.newPage({reducedMotion:"reduce",serviceWorkers:"block"});
  const errors=[],requested=[],completed=[];
  p.setDefaultTimeout(12000);
  p.on("pageerror",e=>errors.push(e.message));
  p.on("console",m=>{if(m.text().includes("Audio load failed")) errors.push(m.text());});
  await p.route(/\/assets\/(?:bgs|sprites)\//,r=>r.fulfill({contentType:"image/svg+xml",
    body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="100%" height="100%" fill="gray"/></svg>'}));
  const part=url=>tracks.findIndex(path=>new URL(url).pathname.endsWith("/"+path));
  await p.route(/\/assets\/audio\/bgm\//,async r=>{
    const index=part(r.request().url());
    requested.push(index);
    if(index===1) await gate.promise;
    await r.continue();
  });
  p.on("requestfinished",req=>{
    const index=part(req.url());
    if(index>=0) completed.push(index);
  });
  await p.addInitScript(({media,tracks})=>{
    // Match the real decoded buffers to the source files. Scene 2003 also
    // starts a looping effect, so loop=true alone cannot identify BGM.
    const ids=new WeakMap(),decode=AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData=async function(raw,...args) {
      if(!media.some(item=>item.size===raw.byteLength)) return decode.call(this,raw,...args);
      const hash=crypto.subtle.digest("SHA-256",raw.slice(0));
      const buffer=await decode.call(this,raw,...args);
      const sha=Array.from(new Uint8Array(await hash),n=>n.toString(16).padStart(2,"0")).join("");
      const index=media.findIndex(item=>item.sha===sha);
      if(index>=0) ids.set(buffer,index);
      return buffer;
    };
    const starts=[],meters=[],events=[];
    const fetch=window.fetch;
    window.fetch=function(input,...args) {
      const path=new URL(input instanceof Request?input.url:input,location.href).pathname;
      const index=tracks.findIndex(url=>path.endsWith("/"+url));
      if(index>=0) events.push("fetch"+index);
      return fetch.call(this,input,...args);
    };
    window.bgmProbe={starts,events,signal(part) {
      const meter=meters[part];
      if(!meter) return false;
      const data=new Float32Array(meter.fftSize);
      meter.getFloatTimeDomainData(data);
      return data.some(value=>Math.abs(value)>1e-5);
    }};
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(when=0,offset=0,...args) {
      const part=ids.get(this.buffer);
      if(part!==undefined) {
        const meter=meters[part]=this.context.createAnalyser();
        this.connect(meter);
        starts.push({part,when,offset,loop:this.loop,queuedAt:this.context.currentTime,
          duration:this.buffer.duration,rate:this.buffer.sampleRate});
      }
      const result=start.call(this,when,offset,...args);
      if(part!==undefined) events.push("start"+part);
      return result;
    };
  },{media,tracks});
  await p.goto(base+"#scene="+scene);
  await p.waitForFunction(()=>window.__wa2?.idx===15 && !!window.__wa2.line);
  await p.keyboard.press("Shift");
  const saved=await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")).sound.bgm);
  assert.deepEqual([saved.url,saved.tail],tracks);
  const cursor=()=>p.evaluate(([url,tail])=>window.__wa2Audio.bgmPosition(url,tail),tracks);
  await p.waitForFunction(([url,tail])=>{
    const a=window.__wa2.audioState;
    const pos=window.__wa2Audio.bgmPosition(url,tail);
    return a.ctx==="running" && a.active.some(c=>c.key==="bgm" && c.url===url && c.scheduled===1) &&
      pos?.part===0 && pos.seconds>.15 && window.bgmProbe.signal(0);
  },tracks,{timeout:4500}).catch(e=>{
    throw new Error("No audible intro while the loop response was held",{cause:e});
  });
  const before=await cursor();
  await p.waitForTimeout(140);
  const during=await cursor();
  assert.equal(during.part,0);
  assert(during.seconds>before.seconds,"intro clock froze while waiting for the loop");
  assert.deepEqual(requested,[0,1]);
  assert.deepEqual(await p.evaluate(()=>window.bgmProbe.events),["fetch0","start0","fetch1"]);
  assert.deepEqual(completed,[0]);
  assert.deepEqual(await p.evaluate(()=>window.bgmProbe.starts.map(s=>s.part)),[0]);

  gate.resolve();
  await p.waitForFunction(()=>window.__wa2.audioState.active.some(c=>c.key==="bgm" && c.scheduled===2));
  const after=await cursor();
  assert.equal(after.part,0);
  assert(after.seconds>=during.seconds,"tail arrival restarted the intro");
  const starts=await p.evaluate(()=>window.bgmProbe.starts);
  assert.deepEqual(starts.map(s=>[s.part,s.offset,s.loop]),[[0,0,false],[1,0,true]]);
  const [intro,loop]=starts;
  assert(loop.queuedAt<loop.when,"loop was not scheduled ahead");
  const gap=loop.when-(intro.when+intro.duration-intro.offset);
  assert(Math.abs(gap)*intro.rate<1,"splice gap exceeds one audio sample");
  assert.deepEqual(completed,[0,1]);
  await p.waitForFunction(([url,tail])=>{
    const pos=window.__wa2Audio.bgmPosition(url,tail);
    return pos?.part===1 && pos.seconds>0 && window.bgmProbe.signal(1);
  },tracks,{timeout:Math.ceil(intro.duration*1000)+2500});
  assert.equal(await p.evaluate(()=>window.bgmProbe.starts.length),2,"loop started twice");
  assert.deepEqual(errors,[]);
  console.log("BGM 2003 intro playing at",during.seconds.toFixed(3),"s before loop response, splice gap",
    (gap*intro.rate).toFixed(4),"samples, loop signal confirmed");
} finally {
  gate.resolve();
  await browser.close();
  await server?.close();
}
