// Point BASE at a production build. Preserve the browser HTTP cache; routing
// with Playwright would disable the first-visit cache handoff under test.
import {chromium} from "playwright-core";
import {existsSync,readFileSync} from "node:fs";
import assert from "node:assert/strict";

const base=process.env.BASE??"http://localhost:4174/";
const voice=readFileSync("public/assets/audio/voice/root/v00727.ogg").toString("base64");
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync),args:["--mute-audio"]});

async function test(mode) {
  const context=await browser.newContext({reducedMotion:"reduce"});
  context.setDefaultTimeout(12000);
  try {
    await context.addInitScript(mode=>{
      const sw=navigator.serviceWorker;
      const register=sw.register.bind(sw);
      const gate=new Promise(resolve=>window.claim=resolve);
      sw.register=async(...args)=>{await gate;return register(...args);};
      const decode=AudioContext.prototype.decodeAudioData;
      window.probe={warm:[],urls:[],starts:0};
      AudioContext.prototype.decodeAudioData=function(raw,...rest){
        if(mode!=="native" && new DataView(raw).getUint32(0)===0x4f676753)
          return Promise.reject(new DOMException("No Ogg","EncodingError"));
        return decode.call(this,raw,...rest);
      };
      const start=AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start=function(...args){
        if(this.buffer?.duration>0) window.probe.starts++;
        return start.apply(this,args);
      };
      const fetch=window.fetch;
      window.fetch=(url,init)=>{
        if(String(url).includes("vorbis.worker")) window.probe.warm.push([init?.cache,!!sw.controller]);
        return fetch(url,init);
      };
      window.Worker=new Proxy(Worker,{construct(target,args){
        if(String(args[0]).includes("vorbis.worker"))
          window.probe.urls.push(new URL(args[0],location.href).href);
        return Reflect.construct(target,args);
      }});
    },mode);
    const page=await context.newPage();
    const claim=async()=>{
      await page.evaluate(()=>window.claim());
      await page.waitForFunction(()=>navigator.serviceWorker.controller?.state==="activated");
    };
    if(mode==="controlled") {
      await page.goto(base);
      await claim();
    }
    await page.goto(base+"?play=1#scene=5000");
    await page.waitForFunction(()=>window.__wa2?.line);
    await page.keyboard.press("Shift");
    const played=await page.evaluate(async()=>{
      const audio=window.__wa2Audio;
      audio.stopAll();
      const before=window.probe.starts;
      for(const id of ["00727","00728"]) await audio.playVoice("assets/audio/voice/root/v"+id+".ogg");
      audio.stopAll();
      return {starts:window.probe.starts-before,controlled:!!navigator.serviceWorker.controller};
    });
    assert.deepEqual(played,{starts:2,controlled:mode==="controlled"});
    if(mode!=="controlled") await claim();
    const {warm,urls}=await page.evaluate(()=>window.probe);
    assert.deepEqual(warm,mode==="early"?[["force-cache",true]]:[]);
    if(mode==="native") {
      assert.deepEqual(urls,[]);
      return;
    }
    // The scene may also launch a background-music worker before stopAll().
    assert(urls.length>=2);
    assert.equal(new Set(urls).size,1);
    // waitForFunction can accept the promise itself as a truthy result.
    // Poll the resolved boolean before cutting off a pending cache write.
    const until=Date.now()+12000;
    while (!await page.evaluate(async url=>!!(await caches.match(url)),urls[0])) {
      assert(Date.now()<until,"Vorbis worker did not reach CacheStorage");
      await page.waitForTimeout(40);
    }
    await context.setOffline(true);
    // A fresh worker must load the bundled decoder and actually produce PCM.
    // Supply a local fixture independently of voice-pack retention.
    const samples=await page.evaluate(({url,voice})=>new Promise((resolve,reject)=>{
      const worker=new Worker(url,{type:"module"});
      const timer=setTimeout(()=>{worker.terminate();reject(Error("Decoder stalled"));},8000);
      worker.onerror=()=>{clearTimeout(timer);reject(Error("Offline worker unavailable"));};
      worker.onmessage=({data})=>{
        clearTimeout(timer);
        worker.terminate();
        resolve(data.samplesDecoded);
      };
      worker.postMessage(Uint8Array.from(atob(voice),c=>c.charCodeAt(0)).buffer);
    }),{url:urls[0],voice});
    assert(samples>0);
    console.log(mode,"offline Vorbis decoded",samples,"samples, handoffs",warm.length);
  } finally { await context.close(); }
}

try {
  for(const mode of ["early","controlled","native"]) await test(mode);
  console.log("First-visit fallback, controlled fallback and native decoder passed");
} finally { await browser.close(); }
