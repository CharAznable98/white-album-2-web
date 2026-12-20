// Reject damaged voices before decoding, including history and prepared
// playback without a progress callback. Separately exercise decoder failure.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { chromium } from "playwright-core";
import { build } from "esbuild";

const folder="assets/audio/voice/root/";
const voice=id=>folder+"v00"+id+".ogg";
const audio=(await build({stdin:{resolveDir:process.cwd(),contents:
  'export {AudioManager} from "./src/engine/audio.ts";export {voiceFailure} from "./src/engine/voiceDelivery.ts";'},
  bundle:true,format:"esm",write:false})).outputFiles[0].contents;
const clips=[727,728].map(id=>readFileSync("public/"+voice(id)));
const pack=Buffer.concat([Buffer.alloc(20),...clips]);
pack.write("WA2V");
[727,20,20+clips[0].length,pack.length].forEach((x,i)=>pack.writeUInt32LE(x,4+4*i));
const broken=Buffer.from(pack);
broken.fill(0,24,20+clips[0].length);
const name=folder+"p00727-2.bin";
let corrupt=true;
const log=[];
const server=createServer((req,res)=>{
  const key=req.url.slice(1).split("?")[0] || "index.html";
  if (key===name || key===voice(725)) {
    log.push(req.url);
    res.setHeader("Cache-Control","public,max-age=600");
    if (key===name) res.end(corrupt ? broken : pack);
    else res.end(corrupt ? broken.subarray(20,20+clips[0].length) : readFileSync("public/"+key));
    return;
  }
  if (key==="index.html") {
    res.setHeader("Content-Type","text/html");
    res.end("<title>audio test</title>");
    return;
  }
  if (key==="audio.js") {
    res.setHeader("Content-Type","text/javascript");
    res.end(audio);
    return;
  }
  if (["sw.js","data/manifest.json","app.webmanifest","favicon.png",voice(726)].includes(key)) {
    res.setHeader("Content-Type",key==="sw.js" ? "text/javascript" : key==="favicon.png" ? "image/png" : "application/json");
    res.end(readFileSync("public/"+key));
    return;
  }
  res.writeHead(404);
  res.end();
});

let browser;
try {
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  browser=await chromium.launch({executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome","/usr/bin/chromium",
  ].find(existsSync)});
  const page=await browser.newPage();
  await page.goto("http://127.0.0.1:"+server.address().port+"/");
  await page.evaluate(async()=>{
    await navigator.serviceWorker.register("sw.js?v=recovery");
    await navigator.serviceWorker.ready;
    const {AudioManager,voiceFailure}=await import("/audio.js");
    window.classify=voiceFailure;
    const decode=AudioContext.prototype.decodeAudioData;
    window.attempts=0;
    AudioContext.prototype.decodeAudioData=function(raw,...args){
      window.attempts++;
      if(window.failDecode) return Promise.reject(new DOMException("unavailable","EncodingError"));
      return decode.call(this,raw,...args);
    };
    window.reset=()=>{
      window.audio=new AudioManager();
      audio.ensure();
      audio.configureVoicePacks({version:2,ic:[],root:[...Array(727).fill(1),2]});
    };
    window.reset();
  });
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  const decode=id=>page.evaluate(async url=>{
    try { return (await audio.buffer(url,new AbortController().signal)).length; }
    catch(error) { return classify(error); }
  },voice(id));
  assert(await decode(726)>0,"establish native Vorbis support");
  for (const id of [725,727]) assert.equal(await decode(id),"integrity");
  assert.equal(await page.evaluate(()=>window.attempts),1,"invalid bytes reached decodeAudioData");
  assert.deepEqual(log,["/"+voice(725),"/"+name]);
  corrupt=false;
  const result=[await decode(725),await decode(727)];
  assert(result.every(n=>n>0));
  assert.deepEqual(log.slice(2).map(s=>s.replace(/\?wa2-retry=\d+$/,"")),log.slice(0,2));
  assert(log.slice(2).every(s=>s.includes("?wa2-retry=")));
  assert.deepEqual([await decode(725),await decode(727)],result);
  // Wait for both canonical cache writes, then discard the manager's PCM
  // and compressed buffers. Replay offline from the repaired SW entries.
  await page.waitForFunction(async paths=>{
    for (const [url,length] of paths) {
      const hit=await caches.match(url);
      if (!hit || (await hit.arrayBuffer()).byteLength!==length) return false;
    }
    return true;
  },[[voice(725),readFileSync("public/"+voice(725)).length],[name,pack.length]],{timeout:5000});
  await page.context().setOffline(true);
  await page.evaluate(()=>window.reset());
  assert.deepEqual([await decode(725),await decode(727)],result);
  assert(await decode(728)>0,"second clip should come from the repaired pack");
  assert.equal(log.length,4);
  await page.evaluate(()=>{window.reset();window.failDecode=true;});
  for (const id of [725,727]) assert.equal(await decode(id),"decode");
  console.log("Chrome recovered standalone and packed Vorbis clips, offline reuse passed",result);
} finally {
  await browser?.close();
  server.close();
}
