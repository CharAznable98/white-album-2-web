// Real Chrome, production service worker, temporary browser profiles only.
// No screenshots or decoded frame data are saved.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, readdirSync } from "node:fs";

const filesOnly=process.argv.includes("--files-only");
if (filesOnly && !existsSync("public/film/index.json")) {
  console.log("Standard package, no optional film catalog");
  process.exit(0);
}
const json = file => JSON.parse(readFileSync("public/"+file+".json","utf8"));
const films = json("film/index");
const ids = Object.keys(films).sort();
const initial = ["110","200","220"];
assert.deepEqual(ids,ids.length===3 ? initial : ["020","090",...initial,"230"]);
const url = film => "film/"+film.name+".mp4";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

async function verifyFiles(id, film) {
  assert.match(film.name,new RegExp("^mv"+id+"-[a-f0-9]{12}$"));
  assert.equal(film.chunk,4194304);
  assert(Number.isSafeInteger(film.size) && film.size>2*film.chunk);
  const folder = "public/film/"+film.name+"/";
  const count = Math.ceil(film.size/film.chunk);
  const names = Array.from({length:count},(_,i)=>i+".bin");
  assert.equal(film.integrity.length,count);
  assert.deepEqual(readdirSync(folder).sort(),[...names].sort());
  const assembled = createHash("sha256");
  for (const [i,name] of names.entries()) {
    const bytes = readFileSync(folder+name);
    assert.equal(bytes.length,Math.min(film.chunk,film.size-i*film.chunk),folder+name);
    assert.equal(film.integrity[i],"sha256-"+createHash("sha256").update(bytes).digest("base64"),folder+name);
    assembled.update(bytes);
  }
  const digest = assembled.digest("hex");
  assert.equal(film.name,"mv"+id+"-"+digest.slice(0,12));
  const original = "archive/film-work/mv"+id+".mp4";
  // A release build depends only on the published catalog and blocks.
  const compare=!filesOnly && existsSync(original);
  if (compare) {
    const source = createHash("sha256");
    for await (const data of createReadStream(original)) source.update(data);
    assert.equal(digest,source.digest("hex"),"Reassembled bytes differ from "+original);
  }
  console.log(id,count+" blocks",film.size+" bytes",compare?"matches original":"blocks only",digest);
}

// Compare actual responses to slices of the previously verified blocks. Read
// across every boundary, including the short final block.
async function verifyRanges(page, film) {
  const {size,chunk,name} = film;
  const block = i => readFileSync("public/film/"+name+"/"+i+".bin");
  const head=await page.evaluate(async src=>{
    const res=await fetch(src,{method:"HEAD"});
    return [res.status,res.headers.get("Content-Length"),res.headers.get("Content-Type"),
      res.headers.get("Accept-Ranges"),(await res.arrayBuffer()).byteLength];
  },url(film));
  assert.deepEqual(head,[200,String(size),"video/mp4","bytes",0]);
  const check = async (range,start,end,expected) => {
    const response = await page.evaluate(async ([src,range])=>{
      const res=await fetch(src,{headers:{Range:"bytes="+range},signal:AbortSignal.timeout(12000)});
      const bytes=await res.arrayBuffer();
      const digest=await crypto.subtle.digest("SHA-256",bytes);
      return {status:res.status,range:res.headers.get("Content-Range"),
        length:res.headers.get("Content-Length"),type:res.headers.get("Content-Type"),
        accept:res.headers.get("Accept-Ranges"),size:bytes.byteLength,
        hash:Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("")};
    },[url(film),range]);
    const label=name+" bytes="+range;
    if (!expected) {
      assert.equal(response.status,416,label);
      assert.equal(response.range,"bytes */"+size,label);
      return;
    }
    assert.equal(response.status,206,label);
    assert.equal(response.range,"bytes "+start+"-"+end+"/"+size,label);
    assert.equal(response.accept,"bytes",label);
    assert.equal(response.type,"video/mp4",label);
    assert.equal(response.length,String(end-start+1),label);
    assert.equal(response.size,end-start+1,label);
    assert.equal(response.hash,hash(expected),label);
  };
  let prev=block(0);
  await check("0-0",0,0,prev.subarray(0,1));
  await check((chunk-19)+"-"+(2*chunk+47),chunk-19,2*chunk+47,
    Buffer.concat([prev.subarray(-19),block(1),block(2).subarray(0,48)]));
  for(let offset=chunk;offset<size;offset+=chunk) {
    const next=block(offset/chunk);
    const end=Math.min(size-1,offset+53);
    await check((offset-37)+"-"+end,offset-37,end,
      Buffer.concat([prev.subarray(-37),next.subarray(0,54)]));
    prev=next;
  }
  const tail=prev.length>=1024?prev:Buffer.concat([block(Math.ceil(size/chunk)-2),prev]);
  await check((size-1)+"-"+(size-1),size-1,size-1,tail.subarray(-1));
  await check((size-997)+"-",size-997,size-1,tail.subarray(-997));
  await check("-1024",size-1024,size-1,tail.subarray(-1024));
  await check((size-67)+"-"+(size+225),size-67,size-1,tail.subarray(-67));
  for(const range of [size+"-","17-10","-0","-","0-3,10-19"]) await check(range);
}

async function playback(page,film) {
  const result=await page.evaluate(src=>new Promise((resolve,reject)=>{
    const video=document.createElement("video");
    video.muted=true;
    video.playsInline=true;
    const timer=setTimeout(()=>reject(Error("Playback timeout "+src+" at "+video.currentTime)),20000);
    video.onerror=()=>reject(Error(src+" "+video.error?.message));
    const play=()=>video.play().catch(reject);
    video.ontimeupdate=()=>{
      if (video.currentTime<0.15) return;
      video.ontimeupdate=null;
      video.pause();
      const startFrames=video.getVideoPlaybackQuality().totalVideoFrames;
      video.onseeked=()=>{
        const seek=video.currentTime;
        video.onended=()=>{
          clearTimeout(timer);
          resolve({startFrames,seek,duration:video.duration,width:video.videoWidth,height:video.videoHeight,
            frames:video.getVideoPlaybackQuality().totalVideoFrames});
          video.removeAttribute("src");
          video.load();
        };
        play();
      };
      video.currentTime=video.duration-0.75;
    };
    video.src=src;
    play();
  }),url(film));
  assert.deepEqual([result.width,result.height],[1280,720]);
  assert(result.startFrames>0 && result.frames>result.startFrames,film.name+" decoded frames");
  assert(result.duration>1 && Math.abs(result.duration-result.seek-0.75)<0.1,film.name+" seek");
  console.log(film.name,"range checks OK, playback to end after seek",result);
}

async function story(page,scene,id,expected) {
  const idx=json("data/scenario/"+scene).ops.findIndex(o=>o.t==="movie" && o.id*10===id);
  assert(idx>=0,scene+" movie "+id);
  const blob={scene,scope:"root",idx,route:newRoute(),sprites:{},bg:null,filter:null,at:"",label:"",
    version:1,cursor:{kind:"movie",token:id/10}};
  await page.evaluate(b=>localStorage.setItem("wa2.save.auto",JSON.stringify(b)),blob);
  await page.goto(base+"?test-film="+id);
  await page.getByRole("button",{name:/自动档/}).click();
  await page.waitForFunction(src=>{
    const video=document.querySelector(".videohole video");
    return video && video.currentSrc===src && !video.paused && video.currentTime>0.1;
  },new URL(expected,base).href);
  assert.equal(await page.evaluate(()=>window.__wa2.scene),scene);
  console.log("Story",scene,"playing",expected);
}

async function switchQuality(page,button,expected) {
  const video=page.locator(".videohole video");
  const before=await video.evaluate(v=>v.currentTime);
  assert(before>10);
  await page.getByRole("button",{name:button,exact:true}).click();
  await page.waitForFunction(src=>{
    const v=document.querySelector(".videohole video");
    return v?.currentSrc===src && !v.paused && !v.seeking && v.readyState>=3;
  },new URL(expected,base).href);
  const after=await video.evaluate(v=>v.currentTime);
  assert(after>=before-0.25 && after<before+4,button+" from "+before+" to "+after);
  await page.waitForFunction(t=>document.querySelector(".videohole video")?.currentTime>t+0.1,after);
  console.log(button,"continued at",after,"after",before);
}

// Fresh profiles keep cache hits and previous user choices out of the initial
// request check. Simulate only network hints; Chrome handles touch and playback.
async function qualityCase(connection,{touch=false,quality="auto",hd=false}={}) {
  const page=await controlledPage(touch);
  const button=name=>page.getByRole("button",{name,exact:true});
  await button("设定").click();
  const group=page.getByRole("group",{name:"剧情影片画质"});
  assert.equal(await group.locator("[aria-pressed=true]").textContent(),"自动");
  const label={auto:"自动",high:"高清",standard:"省流"}[quality];
  if (quality!=="auto") {
    await group.getByRole("button",{name:label,exact:true}).click();
    await page.waitForFunction(q=>JSON.parse(localStorage.getItem("wa2.settings"))?.movieQuality===q,quality);
    assert.equal(await group.locator("[aria-pressed=true]").textContent(),label);
  }
  await button("关闭").click();
  await page.addInitScript(value=>Object.defineProperty(navigator,"connection",{value}),connection);
  const requests=[];
  page.context().on("request",r=>{
    if (/\/(?:film|assets\/movies)\/mv.*\.(?:mp4|bin)$/.test(r.url())) requests.push(r.url());
  });
  const [scene,key]=films["020"] ? ["1002","020"] : ["2032","110"];
  const expected=hd ? url(films[key]) : movieUrl(manifest,Number(key));
  await story(page,scene,Number(key),expected);
  assert.deepEqual(await page.evaluate(()=>[navigator.connection,matchMedia("(pointer: coarse)").matches]),
    [connection,touch]);
  assert(await button(hd?"切换省流":"切换高清").isVisible());
  // In particular, auto on a metered network must never try the HD file first.
  const sources=hd ? requests.filter(s=>s.endsWith(".mp4")) : requests;
  assert.deepEqual([...new Set(sources)],[new URL(expected,base).href]);
  console.log("Initial movie quality",quality,{connection,touch,hd});
  await page.context().close();
}

for (const id of ids) await verifyFiles(id,films[id]);
if (filesOnly) process.exit(0);
const {chromium}=await import("playwright-core");
const {newRoute}=await import("../src/engine/flow.ts");
const {movieUrl}=await import("../src/engine/manifest.ts");
const {previewFast}=await import("./preview_fast.mjs");
const manifest=json("data/manifest");
const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??"http://127.0.0.1:"+server.httpServer.address().port+"/";
const errors=[];
let browser;
async function controlledPage(touch=false) {
  const page=await browser.newPage({reducedMotion:"reduce",serviceWorkers:"allow",hasTouch:touch,
    viewport:touch?{width:320,height:568}:{width:1280,height:720}});
  page.setDefaultTimeout(15000);
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto(base);
  await page.waitForFunction(()=>!!navigator.serviceWorker?.controller);
  assert(await page.evaluate(async()=>{
    const ready=await navigator.serviceWorker.ready;
    return ready.active===navigator.serviceWorker.controller;
  }));
  return page;
}
try {
  browser=await chromium.launch({executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome","/usr/bin/chromium",
  ].find(existsSync)});
  const page=await controlledPage();
  assert.deepEqual(await page.evaluate(async()=> (await fetch("film/index.json")).json()),films);
  const streamed=new Set();
  page.on("response",r=>{
    if (r.request().resourceType()==="media" && r.status()===206 && r.fromServiceWorker()) streamed.add(r.url());
  });
  for (const id of ids) {
    const film=films[id];
    await verifyRanges(page,film);
    await playback(page,film);
    assert(streamed.has(new URL(url(film),base).href),film.name+" must stream through the worker");
  }
  await story(page,"1001",10,movieUrl(manifest,10));
  assert.equal(await page.locator(".film-quality").count(),0);
  await story(page,"2032",110,url(films[110]));
  await page.locator(".videohole video").evaluate(v=>{v.currentTime=13.5;});
  await page.waitForFunction(()=>{
    const v=document.querySelector(".videohole video");
    return !v.seeking && v.currentTime>13.6;
  });
  await switchQuality(page,"切换省流",movieUrl(manifest,110));
  await switchQuality(page,"切换高清",url(films[110]));
  await page.context().close();

  await qualityCase({saveData:true,type:"wifi"});
  await qualityCase({effectiveType:"2g"});
  await qualityCase({effectiveType:"3g"});
  await qualityCase({type:"cellular",effectiveType:"4g"});
  await qualityCase(null,{touch:true});
  await qualityCase({type:"wifi"},{touch:true,hd:true});
  await qualityCase({type:"cellular",saveData:true},{touch:true,quality:"high",hd:true});
  await qualityCase({type:"wifi"},{quality:"standard"});

  // Separate storage and cache. A deliberately short first block must not be
  // accepted as valid data or prevent the game from playing the normal copy.
  const broken=await controlledPage();
  let attempts=0;
  await broken.context().route(new URL("film/"+films[110].name+"/0.bin",base).href,route=>{
    attempts++;
    return route.fulfill({status:200,contentType:"application/octet-stream",body:Buffer.alloc(32)});
  });
  await story(broken,"2032",110,movieUrl(manifest,110));
  assert(attempts>0,"No request reached the truncated block");
  assert.deepEqual(errors,[]);
  console.log("Film service worker and in-game fallback passed");
} finally {
  await browser?.close();
  await server?.close();
}
