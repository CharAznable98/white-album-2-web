// Read one production snapshot before launching a browser. No live site,
// rebuild, route interception or application writes are needed.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync,readFileSync } from "node:fs";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { chromium,firefox,webkit } from "playwright-core";

const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const {build,pcmStreams}=JSON.parse(readFileSync("dist/data/manifest.json","utf8"));
const files=new Map();
const effects=["00568","00569","00307","01130","01131"].map(id=>{
  const key="se/root/se"+id+".ogg";
  const spec=pcmStreams?.[key];
  assert(spec && spec.path.startsWith("assets/audio/"+key.slice(0,-4)+"-"),"Expected a segmented Pages build");
  const bytes=readFileSync("dist/"+spec.path);
  const original=readFileSync("public/assets/audio/"+key);
  const pcm=original.subarray(44,44+original.readUInt32LE(40));
  assert(spec.path.endsWith("-"+sha(bytes).slice(0,16)+".bin"));
  assert.equal(spec.rate,original.readUInt32LE(24));
  assert.equal(spec.blocks[0][1],spec.rate/2);
  assert.equal(bytes.length,spec.blocks.reduce((n,b)=>n+b[0],0));
  files.set(spec.path,{bytes,first:spec.blocks[0][0]});
  return {spec,expected:[true,spec.blocks.length,sha(pcm)],digest:sha(bytes)};
});
const script=name=>stripTypeScriptTypes(readFileSync("src/engine/"+name+".ts","utf8"));
const modules={
  "streamEffect.ts":script("streamEffect"),
  "mediaReader.ts":'const __PAGES__=true,__BUILD__="'+build+'";\n'+script("mediaReader"),
  "pcm.ts":script("pcm").replace('from "fflate"','from "./fflate.js"'),
  "fflate.js":readFileSync("node_modules/fflate/esm/browser.js"),
};
const worker=readFileSync("public/sw.js","utf8")+`
// Test-only observation. Negative cache checks must wait for async writes.
self.addEventListener("message",event=>{
  if (event.data==="pcm-status") event.waitUntil((async()=>{
    await buckets.get(assets).writes;
    event.ports[0].postMessage(staging.used===0 && mediaReaders.size===0);
  })());
});`;
const html=`<!doctype html><meta name="wa2-build" content="${build}"><script type="module">
import {EffectStream} from "./streamEffect.ts";
import {readMedia} from "./mediaReader.ts";
import {restoreWave} from "./pcm.ts";
window.idle=()=>new Promise(resolve=>{
  const channel=new MessageChannel();
  channel.port1.onmessage=e=>resolve(e.data);
  navigator.serviceWorker.controller.postMessage("pcm-status",[channel.port2]);
});
window.digest=async bytes=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))]
  .map(v=>v.toString(16).padStart(2,"0")).join("");
window.repair=async path=>readMedia(path,new AbortController().signal,false,
  async res=>window.digest(await res.arrayBuffer()));
window.begin=spec=>{
  const controller=window.reader=new AbortController();
  const stream=new EffectStream(spec,controller.signal,false);
  window.chunks=0;
  window.played=(async()=>{
    const pcm=new Int16Array(spec.frames*spec.channels);
    let offset=0;
    try {
      for await (const samples of stream.decode({decode:restoreWave},controller.signal)) {
        pcm.set(samples,offset);
        offset+=samples.length;
        window.chunks++;
      }
    } catch {return [false,window.chunks];}
    return [await stream.complete,window.chunks,await window.digest(pcm.buffer)];
  })();
};
</script>`;
const calls=[];
let mode="ok",release;
const server=createServer((req,res)=>{
  const path=req.url.split("?")[0].slice(1);
  const send=(type,data)=>res.writeHead(200,{"Content-Type":type,"Cache-Control":"no-cache"}).end(data);
  if (!path || path==="index.html") return send("text/html",html);
  if (path==="sw.js") return send("text/javascript",worker);
  if (Object.hasOwn(modules,path)) return send("text/javascript",modules[path]);
  if (path==="favicon.png") return send("image/png",readFileSync("public/favicon.png"));
  if (path==="app.webmanifest") return send("application/manifest+json","{}");
  if (path==="data/manifest.json") return send("application/json",JSON.stringify({build,pcmStreams,scripts:{ic:[],root:[]}}));
  if (!files.has(path)) return res.writeHead(404).end();
  const {bytes,first}=files.get(path);
  const row={url:req.url.slice(1),mode,closed:false,leak:!!req.headers["x-wa2-reader"]};
  calls.push(row);
  res.on("close",()=>{row.closed=true;});
  const length=mode==="partial" ? first : bytes.length;
  res.writeHead(200,{"Content-Type":"application/octet-stream","Content-Length":length,"Cache-Control":"no-cache"});
  if (mode==="hold") {
    res.write(bytes.subarray(0,first));
    release=()=>{if (!res.destroyed) res.end(bytes.subarray(first));};
  } else if (mode==="cut") {
    res.write(bytes.subarray(0,first));
    setTimeout(()=>res.destroy(),80);
  } else if (mode==="tamper") {
    const bad=Buffer.from(bytes);
    bad[bad.length-2]^=1;
    res.end(bad);
  } else res.end(bytes.subarray(0,length));
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const home="http://127.0.0.1:"+server.address().port+"/";
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync);
const wait=async predicate=>{
  const end=Date.now()+6000;
  while(!await predicate()) {
    if (Date.now()>end) throw Error("Timed out "+predicate);
    await new Promise(resolve=>setTimeout(resolve,20));
  }
};
async function check(engine) {
  const browser=await engine.launch(engine===chromium ? {executablePath:chrome} : {});
  calls.length=0;
  try {
    const page=await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(home);
    await page.evaluate(async build=>{await navigator.serviceWorker.register("sw.js?v="+build);},build);
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller && !!window.begin);
    const idle=()=>wait(()=>page.evaluate(()=>window.idle()));
    const begin=effect=>page.evaluate(spec=>window.begin(spec),effect.spec);
    const played=()=>page.evaluate(()=>Promise.race([window.played,
      new Promise((_,reject)=>setTimeout(()=>reject(Error("PCM reader stalled")),6000))]));
    const cached=path=>page.evaluate(async path=>{
      const hit=await caches.match(path);
      return hit ? window.digest(await hit.arrayBuffer()) : null;
    },path);
    const [long,short,...others]=effects;
    const path=short.spec.path;
    // Withhold everything after the first genuine PCM block. The reader
    // must be able to decode it without completing or caching the stream.
    mode="hold";
    await begin(short);
    await page.waitForFunction(()=>window.chunks===1);
    assert.equal(calls.length,1);
    assert.equal(await cached(path),null);
    await page.evaluate(()=>window.reader.abort());
    await wait(()=>calls[0].closed);
    assert.deepEqual(await played(),[false,1]);
    await idle();
    assert.equal(await cached(path),null);

    for (mode of ["cut","partial","tamper"]) {
      const before=calls.length;
      await begin(short);
      assert.equal((await played())[0],false,mode);
      await idle();
      assert.equal(await cached(path),null,mode+" cached a bad stream");
      assert.equal(calls.length,before+1,mode);
    }
    // A complete but corrupted body must not enter storage even if the
    // consumer reads through EOF without verifying individual blocks.
    const retry=path+"?wa2-retry=1";
    assert.notEqual(await page.evaluate(key=>window.repair(key),retry),short.digest);
    await idle();
    assert.equal(await cached(path),null);
    assert.equal(await cached(retry),null);
    mode="ok";
    const before=calls.length;
    assert.equal(await page.evaluate(key=>window.repair(key),retry),short.digest);
    await idle();
    assert.equal(await cached(retry),null);
    assert.equal(await cached(path),short.digest);
    await begin(short);
    assert.deepEqual(await played(),short.expected);
    assert.equal(calls.length,before+1);

    mode="hold";
    await begin(long);
    await page.waitForFunction(()=>window.chunks===1);
    assert.equal(await cached(long.spec.path),null);
    release();
    assert.deepEqual(await played(),long.expected);
    await idle();
    assert.equal(await cached(long.spec.path),long.digest);
    await begin(long);
    assert.deepEqual(await played(),long.expected);
    assert.equal(calls.filter(c=>c.url===long.spec.path).length,1);

    mode="ok";
    for (const effect of others) {
      await begin(effect);
      assert.deepEqual(await played(),effect.expected);
      await idle();
      assert.equal(await cached(effect.spec.path),effect.digest);
      assert.equal(calls.filter(c=>c.url===effect.spec.path).length,1);
    }
    const n=calls.length;
    await page.context().setOffline(true);
    for(const effect of effects) {
      await begin(effect);
      assert.deepEqual(await played(),effect.expected);
    }
    const [start,length]=long.spec.blocks.map(b=>b[0]);
    assert.deepEqual(await page.evaluate(async ([url,a,b])=>{
      const r=await fetch(url,{headers:{Range:"bytes="+a+"-"+(a+b-1)}});
      return [r.status,await window.digest(await r.arrayBuffer())];
    },[long.spec.path,start,length]),[206,sha(files.get(long.spec.path).bytes.subarray(start,start+length))]);
    // Simulate a corrupted pre-existing entry, including the same length.
    await page.evaluate(async key=>{
      const name=(await caches.keys()).find(n=>n.endsWith(":media"));
      const cache=await caches.open(name);
      const hit=await cache.match(key);
      const bytes=new Uint8Array(await hit.arrayBuffer());
      bytes[bytes.length-2]^=1;
      await cache.put(key,new Response(bytes,{headers:hit.headers}));
    },path);
    assert.equal(await page.evaluate(async key=>fetch(key,{cache:"reload"})
      .then(r=>r.ok,()=>false),path),false,"Damaged offline cache hit");
    assert.equal(calls.length,n);
    await page.context().setOffline(false);
    mode="ok";
    await begin(short);
    assert.deepEqual(await played(),short.expected);
    await idle();
    assert.equal(await cached(path),short.digest);
    assert.equal(calls.length,n+1);
    assert(!calls.some(c=>c.leak));
    console.log(engine.name(),build,"110 blocks, one transfer per stream, cancellation, corruption, truncation, retry, offline Range and cache repair passed");
  } finally {
    release?.();
    await browser.close();
  }
}
try {
  for (const engine of [chromium,firefox,webkit]) await check(engine);
} finally {
  server.closeAllConnections();
  server.close();
}
