// Hold the body after the verified opening pages. The installed worker
// must deliver those bytes but may only cache a complete Ogg.
import {preview} from "vite";
import {chromium} from "playwright-core";
import {existsSync,readFileSync} from "node:fs";
import assert from "node:assert/strict";

const path="assets/audio/bgm/root/bgm00003.ogg";
const m=JSON.parse(readFileSync("dist/data/manifest.json"));
const cut=m.musicStarts[path].bytes,bytes=readFileSync("dist/"+path);
const gate=Promise.withResolvers();
let requests=0;
const server=await preview({configFile:false,logLevel:"error",build:{outDir:"dist"},
  preview:{host:"127.0.0.1",port:0,open:false},plugins:[{
    name:"hold-loop",
    configurePreviewServer(s){
      s.middlewares.use(async(req,res,next)=>{
        if(req.url!=="/"+path) return next();
        requests++;
        res.writeHead(200,{"Content-Type":"audio/ogg","Content-Length":bytes.length});
        res.write(bytes.subarray(0,cut));
        await gate.promise;
        if(!res.destroyed) res.end(bytes.subarray(cut));
      });
    },
  }]});
const base=server.resolvedUrls.local[0];
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync)});
try {
  const p=await browser.newPage({reducedMotion:"reduce"});
  p.setDefaultTimeout(17000);
  await p.addInitScript(()=>{
    window.scheduled=[];
    const original=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(when=0,offset=0,length){
      if(this.buffer.duration>10 && this.buffer.numberOfChannels===2)
        window.scheduled.push({when,offset,length:length??this.buffer.duration,loop:this.loop,at:this.context.currentTime});
      return original.apply(this,arguments);
    };
  });
  await p.goto(base);
  await p.waitForFunction(()=>!!navigator.serviceWorker.controller);
  await p.goto(base+"?play=1#scene=1004");
  await p.waitForFunction(()=>window.__wa2?.idx===11 && !!window.__wa2.line);
  await p.keyboard.press("Shift");
  const music=await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")).sound.bgm);
  const started=()=>p.waitForFunction(c=>{
    const pos=window.__wa2Audio?.bgmPosition(c.url,c.tail);
    return pos?.part===1 && pos.seconds>.2;
  },music);
  await started();
  assert.equal(requests,1);
  assert(!await p.evaluate(async path=>!!await caches.match(path),path));
  await p.keyboard.press("q");
  await p.waitForFunction(()=>JSON.parse(localStorage.getItem("wa2.save.quick"))?.sound?.bgm?.position?.part===1);
  const offset=await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.quick")).sound.bgm.position.seconds);
  assert(offset>.1 && offset<12);
  gate.resolve();
  await p.waitForFunction(()=>window.scheduled.length===3);
  const [intro,prefix,loop]=await p.evaluate(()=>window.scheduled);
  assert.equal(prefix.length,12);
  assert.equal(loop.offset,12);
  assert(loop.loop && loop.when>loop.at);
  assert(Math.abs(prefix.when-intro.when-intro.length)<1e-6);
  assert(Math.abs(loop.when-prefix.when-prefix.length)<1e-6);
  const until=Date.now()+5000;
  while(!await p.evaluate(async path=>!!await caches.match(path),path)) {
    assert(Date.now()<until);
    await p.waitForTimeout(50);
  }
  await p.context().setOffline(true);
  await p.reload();
  await p.waitForFunction(()=>window.__wa2?.idx===11 && !!window.__wa2.line);
  await p.keyboard.press("l");
  await p.waitForFunction(t=>window.scheduled.some(n=>n.loop && Math.abs(n.offset-t)<.001),offset);
  assert.equal(requests,1);
  console.log(m.build,"controlled playback, no partial cache, one request, both joins and offline quick load passed",offset);
} finally {
  gate.resolve();
  await browser.close();
  await server.close();
}
