// Title auto-resume and IC → CC manual load with the same authentic 2003
// checkpoint. Delay the script independently of the audio; no dist required.
import assert from "node:assert/strict";
import { existsSync,readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { previewFast } from "./preview_fast.mjs";
import { prepareRestore } from "../src/engine/sound.ts";

const controller=new AbortController();
assert.equal(prepareRestore({voice0:{url:"https://invalid.example/v.ogg",vol:1,loop:false}},controller.signal),undefined);
const prefix="assets/audio/voice/root/";
const voice=id=>prefix+"v00"+id+".ogg";
const revision="1234567890abcdef";
const path=prefix+"p00727-2-"+revision+".bin";
const clips=[727,728].map(id=>readFileSync("public/"+voice(id)));
const pack=Buffer.concat([Buffer.alloc(20),...clips]);
pack.write("WA2V");
const middle=20+clips[0].length;
[727,20,middle,pack.length].forEach((n,i)=>pack.writeUInt32LE(n,4+4*i));
const manifest=JSON.parse(readFileSync("public/data/manifest.json"));
manifest.voicePacks={version:2,root:[...Array(727).fill(1),2],ic:[],
  revisions:{ic:[],root:Array(3).fill(revision)}};
const server=await previewFast(0);
const home="http://127.0.0.1:"+server.httpServer.address().port+"/";
const ms=400;
let sample;
server.middlewares.stack.unshift({route:"",handle:async(req,res,next)=>{
  const target=req.url.split("?")[0].slice(1);
  const current=sample;
  if (!current) return next();
  if (current.mode.startsWith("split") && target==="data/manifest.json") {
    res.writeHead(200,{"Content-Type":"application/json"});
    res.end(JSON.stringify(manifest));
    return;
  }
  if (target===path) {
    current.packs++;
    if (current.mode==="split-fail" && current.packs===1) {
      await current.gate;
      res.writeHead(503).end();
      return;
    }
    res.writeHead(200,{"Content-Type":"application/octet-stream","Content-Length":pack.length,
      "Cache-Control":"no-store"});
    res.write(pack.subarray(0,middle));
    await current.gate;
    res.end(pack.subarray(middle));
    return;
  }
  if (target===voice(727) && current.mode==="fail" && ++current.attempts===1) {
    res.writeHead(503).end();
    return;
  }
  if (/\/2003\.(txt|json)$/.test(target)) await delay(ms);
  else if (current.audio.has(target) && current.mode!=="split") await delay(ms);
  if (!res.destroyed) next();
}});
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync)});
async function checkpoint() {
  const page=await browser.newPage({reducedMotion:"reduce"});
  await page.goto(home+"#scene=2003");
  await page.waitForFunction(()=>window.__wa2?.idx===15 && !!window.__wa2.line);
  const save=await page.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
  assert.equal(save.sound.voice0.url,voice(727));
  await page.context().close();
  return save;
}
async function run(mode,original) {
  const save=structuredClone(original);
  const {url:intro,tail}=save.sound.bgm;
  const split=mode.startsWith("split");
  if (split) save.sound.bgm.position={part:1,seconds:3.25};
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  sample={mode,gate,packs:0,attempts:0,audio:new Set([intro,tail,voice(727)])};
  const page=await browser.newPage({reducedMotion:"reduce"});
  page.setDefaultTimeout(7000);
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  try {
    await page.addInitScript(({mode,save})=>{
      Object.defineProperty(navigator,"connection",{value:{type:"wifi",effectiveType:"4g",saveData:mode==="cold"}});
      localStorage.setItem("wa2.save.auto",JSON.stringify(save));
      localStorage.setItem("wa2.save.0",JSON.stringify(save));
      const fetch=window.fetch;
      window.fetch=function(url,init) {
        const probe=window.restoreProbe;
        const response=fetch.apply(this,arguments);
        if (!probe || typeof url!=="string") return response;
        const row={url,ms:Math.round(performance.now()-probe.start),priority:init?.priority};
        init?.signal?.addEventListener("abort",()=>{row.aborted=true;},{once:true});
        probe.requests.push(row);
        return response.then(res=>{
          row.resolved=Math.round(performance.now()-probe.start);
          return res;
        });
      };
      const start=AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start=function(when,offset=0,...rest) {
        const probe=window.restoreProbe;
        if (probe) probe.sources.push({ms:Math.round(performance.now()-probe.start),offset,
          duration:this.buffer.duration,loop:this.loop});
        return start.call(this,when,offset,...rest);
      };
    },{mode,save});
    await page.goto(home+(split?"#scene=1003":""));
    await page.waitForFunction(()=>navigator.serviceWorker.controller?.state==="activated");
    if (split) {
      await page.waitForFunction(()=>window.__wa2?.scene==="1003" && !!window.__wa2.line);
      await page.getByRole("button",{name:"读档",exact:true}).click();
      await page.waitForFunction(()=>window.__wa2.audioState.active.some(c=>c.key==="bgm" && c.scheduled===2)
        && window.__wa2.audioState.active.every(c=>c.scheduled));
    }
    const action=page.getByRole("button",{name:split?"读":"自动档",exact:true}).first();
    await action.evaluate(button=>{
      window.restoreProbe={start:performance.now(),requests:[],sources:[]};
      button.click();
    });
    await page.waitForFunction(()=>window.restoreProbe.requests.some(r=>r.url==="data/scenario/2003.json"));
    await delay(130);
    const pending=await page.evaluate(()=>window.restoreProbe);
    const low=pending.requests.filter(r=>r.url.startsWith("assets/audio/"));
    assert.deepEqual(low.map(r=>r.url),mode==="cold"?[]:split?[tail,path]:[intro,voice(727)]);
    assert(low.every(r=>r.priority==="low"));
    assert.deepEqual(pending.sources,[],"no sound should start before scene validation");
    if (mode==="cancel") {
      await page.evaluate(()=>window.__wa2Load("1003"));
      await page.waitForFunction(()=>window.__wa2?.scene==="1003" && !!window.__wa2.line);
      const early=await page.evaluate(()=>window.restoreProbe.requests.filter(
        r=>r.priority==="low" && r.url.startsWith("assets/audio/")));
      assert(early.slice(0,2).every(row=>row.aborted),"abandoned restore kept downloading");
      console.log("Navigating away cancelled both pending restore requests");
      return;
    }
    if (mode==="split-fail") {
      await page.waitForFunction(()=>window.__wa2?.scene==="2003" && window.__wa2.idx===15);
      release();
    }
    await page.waitForFunction(()=>window.__wa2?.scene==="2003" &&
      ["voice0","bgm"].every(key=>window.__wa2.audioState.active.some(c=>c.key===key && c.scheduled)));
    const result=await page.evaluate(()=>window.restoreProbe);
    const scripts=result.requests.filter(r=>r.url.endsWith("/2003.json") || r.url.endsWith("/2003.txt"));
    assert.equal(scripts.length,2);
    assert(result.sources.every(s=>scripts.every(r=>r.resolved<=s.ms)));
    const count=url=>result.requests.filter(r=>r.url.split("?")[0]===url).length;
    assert.equal(count(intro),split?0:1);
    assert.equal(count(split?path:voice(727)),mode.endsWith("fail")?2:1);
    if (split) {
      assert(result.sources.some(s=>s.loop && s.offset===3.25));
      assert.equal(count(tail),1);
      // The clip was delivered from a partial pack while the final clip
      // was still gated. Releasing the preload listener must not kill it.
      release();
      await page.evaluate(async url=>{await window.__wa2Audio.playVoice(url);},voice(728));
      assert.equal(sample.packs,mode==="split-fail"?2:1);
      assert(await page.evaluate(url=>window.__wa2.audioState.active.some(
        c=>c.url===url && c.scheduled===1),voice(728)));
    }
    const first=result.sources.find(s=>!s.loop);
    assert(first);
    console.log(mode,"script started",scripts[0].ms,"ms, voice/BGM first scheduled",first.ms,"ms");
    return first.ms;
  } finally {
    release();
    await page.context().close();
    assert.deepEqual(errors,[]);
  }
}
try {
  const save=await checkpoint();
  const cold=await run("cold",save);
  const warm=await run("warm",save);
  assert(cold-warm>ms/2,"parallel download did not hide the simulated audio delay");
  await run("fail",save);
  await run("cancel",save);
  await run("split",save);
  await run("split-fail",save);
} finally {
  await browser.close();
  await server.close();
}
