// Real HTTP responses, including stalled, encoded and truncated transfers.
// Use temporary browser contexts and the original SW with a test-only port
// to inspect in-flight memory and reduce the budget without giant fixtures.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {existsSync,readFileSync} from "node:fs";
import {createServer} from "node:http";
import {stripTypeScriptTypes} from "node:module";
import {gzipSync} from "node:zlib";
import {chromium,firefox,webkit} from "playwright-core";

const read=path=>readFileSync(path);
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const image=read("public/assets/bgs/bak/b100400.png");
const bgm=read("public/assets/audio/bgm/root/bgm00001.ogg");
const clips=[726,727].map(n=>read("public/assets/audio/voice/root/v00"+n+".ogg"));
const header=Buffer.alloc(20);
header.write("WA2V");
[20,20+clips[0].length,20+clips[0].length+clips[1].length].forEach((n,i)=>header.writeUInt32LE(n,8+4*i));
const pack=Buffer.concat([header,...clips]);
const corrupt=Buffer.from(pack);
corrupt[corrupt.length-1]^=1;
const indexed="assets/audio/voice/root/p00000-2-0000000000000000.bin";
const broken=indexed.replace("0000000000000000","1111111111111111");
const malformed=indexed.replace("0000000000000000","2222222222222222");
const picture="assets/bgs/bak/b100400.png",drawing="assets/sprites/ic/c0001.png";
const sound=name=>"assets/audio/bgm/root/"+name+".ogg";
const paths=[picture,drawing,sound("paused"),indexed];
const worker=read("public/sw.js").toString()+`
self.addEventListener("message",event=>{
  if(event.data?.type!=="inspect-test") return;
  if (event.data.limit) staging.limit=event.data.limit;
  event.waitUntil(Promise.all([...buckets.values()].map(b=>b.writes)).then(()=>{
    event.ports[0].postMessage({budget:staging.used,readers:mediaReaders.size,early:earlyAborts.size});
  }));
});`;
const script=path=>stripTypeScriptTypes(read("src/engine/"+path+".ts").toString());
const module=`
let __PAGES__=true,__BUILD__="1797446716590";
${script("mediaReader")}
${script("voiceDelivery")}
${script("voicePacks").replace(/^import .*(?:mediaReader|voiceDelivery).*$/gm,"")}
window.media={fetchBytes,VoicePacks,imageReader,setBuild:(production,id)=>{__PAGES__=production;__BUILD__=id;}};
window.sha=async bytes=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(x=>x.toString(16).padStart(2,"0")).join("");
window.state=limit=>new Promise(resolve=>{
  const channel=new MessageChannel();
  channel.port1.onmessage=e=>resolve(e.data);
  navigator.serviceWorker.controller.postMessage({type:"inspect-test",limit},[channel.port2]);
});
`;
const pageHTML='<!doctype html><meta charset="utf-8"><meta name="wa2-build" content="1797446716590"><script type="module">'+module+'</script>';
let rows=[],blocked=true;
const server=createServer((req,res)=>{
  const path=req.url.slice(1).split("?")[0];
  const send=(type,body)=>res.writeHead(200,{"Content-Type":type,"Cache-Control":"no-cache"}).end(body);
  if (!path || path==="index.html") return send("text/html",pageHTML);
  if (path==="sw.js") return send("text/javascript",worker);
  if (path==="favicon.png") return send("image/png",read("public/favicon.png"));
  if (path==="app.webmanifest") return send("application/manifest+json","{}");
  if (path==="data/manifest.json") return send("application/json",'{"build":"1797446716590","scripts":{"root":[],"ic":[]}}');
  if (!path.startsWith("assets/")) return res.writeHead(404).end();
  const row={path,bytes:0,closed:false,leak:!!req.headers["x-wa2-reader"]};
  rows.push(row);
  let timer;
  res.once("close",()=>{row.closed=true;clearTimeout(timer);});
  if (path===sound("early")) return; // no headers: only an explicit abort can cancel this fetch
  let data=path.endsWith(".png") ? image : path===indexed ? pack : path===broken ? corrupt : bgm;
  if(path===malformed) {
    data=Buffer.from(pack);
    data[0]=0;
  }
  const headers={"Cache-Control":"no-cache","Content-Type":path.endsWith(".png")?"image/png":
    path.endsWith(".ogg")?"audio/ogg":"application/octet-stream"};
  if (path===sound("gzip")) {
    headers["Content-Encoding"]="gzip";
    data=gzipSync(data);
  }
  if (req.headers.range) {
    const size=data.length;
    if (req.headers.range==="bytes=0-15") data=data.subarray(0,16);
    headers["Content-Range"]="bytes 0-"+(data.length-1)+"/"+size;
  }
  if (path!==sound("chunked")) headers["Content-Length"]=data.length;
  res.writeHead(req.headers.range?206:200,headers);
  if (path===sound("cut")) {
    res.write(data.subarray(0,8192));
    timer=setTimeout(()=>res.destroy(),80);
    return;
  }
  if (blocked && paths.includes(path) || path===sound("shared") || path===indexed || path===malformed) {
    const tick=()=>{
      const part=data.subarray(row.bytes,row.bytes+4096);
      row.bytes+=part.length;
      res.write(part);
      if (row.bytes===data.length) return res.end();
      // Keep detached images from tying up the next test in engines which
      // continue native Image transfers even after removal of src.
      if (row.bytes>=65536 && blocked) timer=setTimeout(()=>res.destroy(),100);
      else timer=setTimeout(tick,blocked || path===malformed ? 35 : 1);
    };
    return tick();
  }
  row.bytes=data.length;
  res.end(data);
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const home="http://127.0.0.1:"+server.address().port+"/";
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync);
const wait=async predicate=>{
  const end=Date.now()+5500;
  while(!await predicate()) {
    if(Date.now()>end) throw Error("Timed out "+predicate);
    await new Promise(resolve=>setTimeout(resolve,30));
  }
};
async function run(engine) {
  const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
  rows=[];blocked=true;
  try {
    const context=await browser.newContext();
    const page=await context.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(home);
    // Intercept only the in-page helper call, before any network. Never send
    // test requests to a foreign host or mistake the SW's stripped headers
    // for evidence that the page skipped dispatch in the first place.
    const guard=async()=>page.evaluate(async()=>{
      const original=window.fetch,seen=[];
      window.fetch=async (_,init)=>{
        seen.push(new Headers(init.headers).has("X-WA2-Reader"));
        return new Response(new Uint8Array([1]));
      };
      const probe=path=>window.media.fetchBytes(path,new AbortController().signal);
      const local="assets/audio/bgm/root/demo.ogg";
      try {
        window.media.setBuild(false,"1797446716590");
        await probe(local);
        window.media.setBuild(true,"old");
        await probe(local);
        window.media.setBuild(true,"1797446716590");
        await probe("https://example.invalid/"+local);
        await probe(local);
        return seen;
      } finally { window.fetch=original; }
    });
    assert.deepEqual(await guard(),[false,false,false,false]);
    await page.evaluate(async()=>{await navigator.serviceWorker.register("sw.js?v=1797446716590");});
    await page.waitForFunction(()=>navigator.serviceWorker.controller && window.media);
    assert.deepEqual(await guard(),[false,false,false,true]);
    const cached=path=>page.evaluate(async path=>!!await caches.match(path),path);
    const free=()=>wait(async()=>{
      const state=await page.evaluate(()=>window.state());
      return !state.budget && !state.readers;
    });
    const fetchHash=path=>page.evaluate(async path=>window.sha(await (await fetch(path)).arrayBuffer()),path);
    await page.evaluate(paths=>{
      const image=window.speculation=new Image();
      const reader=window.reader=window.media.imageReader(paths[0]);
      image.src=reader.src;
      const cancel=window.canceller=new AbortController();
      window.jobs=Promise.allSettled(paths.slice(1).map(path=>
        window.media.fetchBytes(path,cancel.signal,true)));
    },paths);
    await wait(()=>paths.every(path=>rows.some(r=>r.path===path && r.bytes>=8192)));
    await page.evaluate(()=>{
      window.canceller.abort();
      window.speculation.removeAttribute("src");
      window.reader.cancel();
    });
    await wait(()=>rows.every(r=>r.closed));
    const sent=paths.map(path=>rows.find(r=>r.path===path).bytes);
    console.log(engine.name(),"bytes before close [Image, fetch image, music, voice]",sent);
    for(const [i,bytes] of sent.entries()) {
      assert(bytes<65536,paths[i]+" kept downloading");
      assert(!await cached(paths[i]));
    }
    await free();
    blocked=false;

    // A wrong magic number in the first network chunk must release the
    // worker reader without downloading the rest of a rejected pack.
    const error=await page.evaluate(async()=>{
      const packs=new window.media.VoicePacks({version:2,root:[2],ic:[],revisions:{root:["2222222222222222"],ic:[]}});
      try { await packs.load("assets/audio/voice/root/v00000.ogg",new AbortController().signal); }
      catch(e){return e.message;}
    });
    assert.match(error,/配音资源包损坏/);
    await wait(()=>rows.some(r=>r.path===malformed && r.closed));
    const wire=rows.find(r=>r.path===malformed).bytes;
    console.log(engine.name(),"malformed voice pack sent",wire,"of",pack.length);
    assert(wire<pack.length,"downloaded rejected pack to EOF");
    await free();

    // An immediate retry has a new reader, but just one permanent URL.
    await page.evaluate(async path=>{
      const img=new Image();
      img.src=window.media.imageReader(path).src;
      await img.decode();
    },picture);
    await free();
    assert(await cached(picture));
    assert.equal(await fetchHash(picture),hash(image));
    assert.equal(rows.filter(r=>r.path===picture).length,2);

    // Abort before the upstream sends any response headers.
    await page.evaluate(path=>{
      const cancel=window.canceller=new AbortController();
      window.job=window.media.fetchBytes(path,cancel.signal).catch(()=>null);
    },sound("early"));
    await wait(()=>rows.some(r=>r.path===sound("early")));
    await page.evaluate(()=>window.canceller.abort());
    await wait(()=>rows.find(r=>r.path===sound("early")).closed);
    await free();
    // A cancellation message can also arrive before the fetch event.
    await page.evaluate(async path=>{
      const token=crypto.randomUUID();
      navigator.serviceWorker.controller.postMessage({type:"cancel-media",token});
      await window.state();
      await fetch(path,{headers:{"X-WA2-Reader":token}}).catch(()=>null);
    },sound("race"));
    assert(!rows.some(r=>r.path===sound("race")));
    await free();

    // Another tab cannot cancel this transfer, even given the same token.
    const other=await page.context().newPage();
    await other.goto(home);
    const token=await page.evaluate(path=>{
      const id=crypto.randomUUID();
      window.job=fetch(path,{headers:{"X-WA2-Reader":id}}).then(r=>r.arrayBuffer()).then(window.sha);
      return id;
    },sound("shared"));
    await wait(()=>rows.some(r=>r.path===sound("shared")));
    await other.evaluate(token=>navigator.serviceWorker.controller.postMessage({type:"cancel-media",token}),token);
    assert.equal(await page.evaluate(()=>window.job),hash(bgm));
    await other.close();
    const before=rows.filter(r=>r.path===indexed).length;
    const voice=await page.evaluate(async()=>{
      const packs=new window.media.VoicePacks({version:2,root:[2],ic:[],revisions:{root:["0000000000000000"],ic:[]}});
      const a=new AbortController(),b=new AbortController();
      const hint=packs.preload("assets/audio/voice/root/v00000.ogg",a.signal).catch(()=>{});
      const second=packs.load("assets/audio/voice/root/v00001.ogg",b.signal);
      a.abort();
      await hint;
      return window.sha(await second);
    });
    assert.equal(voice,hash(clips[1]));
    assert.equal(rows.filter(r=>r.path===indexed).length,before+1);
    await wait(()=>cached(indexed));
    assert.equal(await fetchHash(broken),hash(corrupt));
    await free();
    assert(!await cached(broken));
    await page.evaluate(path=>fetch(path).then(r=>r.arrayBuffer()).catch(()=>null),sound("cut"));
    await free();
    assert(!await cached(sound("cut")));

    await page.evaluate(()=>window.state(8192));
    assert.equal(await fetchHash(sound("chunked")),hash(bgm));
    await free();
    assert(!await cached(sound("chunked")));
    await page.evaluate(()=>window.state(48*1024*1024));
    for(const key of ["chunked","gzip"]) {
      const path=sound(key);
      assert.equal(await fetchHash(path),hash(bgm));
      await wait(()=>cached(path));
      assert.deepEqual(await page.evaluate(async key=>{
        const r=await caches.match(key);
        return [r.headers.get("Content-Encoding"),Number(r.headers.get("Content-Length")),await window.sha(await r.arrayBuffer())];
      },path),[null,bgm.length,hash(bgm)]);
    }
    const range=header=>page.evaluate(async ([path,header])=>{
      const r=await fetch(path,{headers:{Range:header}});
      return [r.status,await window.sha(await r.arrayBuffer())];
    },[sound("range"),header]);
    assert.deepEqual(await range("bytes=0-15"),[206,hash(bgm.subarray(0,16))]);
    assert(!await cached(sound("range")));
    assert.deepEqual(await range("bytes=0-"),[206,hash(bgm)]);
    await wait(()=>cached(sound("range")));
    await free();
    const sentCount=rows.length;
    await page.context().setOffline(true);
    assert.deepEqual(await range("bytes=0-15"),[206,hash(bgm.subarray(0,16))]);
    assert.equal(await fetchHash(indexed),hash(pack));
    assert.equal(await fetchHash(sound("gzip")),hash(bgm));
    assert.equal(rows.length,sentCount);
    assert(!rows.some(r=>r.leak),"reader header reached the origin");
    console.log(engine.name(),"cancel races, tabs, pack CRC, shared readers, budget, compressed headers and offline Range passed");
  } finally {await browser.close();}
}
try {
  for(const engine of [chromium,firefox,webkit]) await run(engine);
} finally {
  server.closeAllConnections();
  server.close();
}
