// node tools/test_media_upgrade.mjs [--firefox | --webkit]
// Real worker upgrades on an isolated origin. Evict Chromium's HTTP cache
// before each offline activation so a hit must come from CacheStorage.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {existsSync,readFileSync} from "node:fs";
import {createServer} from "node:http";
import {chromium,firefox,webkit} from "playwright-core";
import {encodePcmEffect} from "./pcm_effects.mjs";

const read=name=>readFileSync(new URL("../public/"+name,import.meta.url));
const worker=read("sw.js");
const hash=(bytes,format="base64")=>createHash("sha256").update(bytes).digest(format);
const changed="assets/bgs/root/sys_00000.png",same="assets/bgs/root/sys_00001.png";
const rain="assets/bgs/root/"+encodeURIComponent("雨640x360.png");
const sprite="assets/sprites/ic/set009102.png",title="assets/bgs/root/T0000.png";
// A valid PNG may be completely wrong. Use an archived release when
// available, or a different source portrait for the ordinary regression.
const repaired="assets/sprites/root/set003101.png";
const oldPixels=process.env.WA2_OLD_SPRITE?readFileSync(process.env.WA2_OLD_SPRITE):read(sprite);
assert.notEqual(hash(oldPixels),hash(read(repaired)));
const bgm="assets/audio/bgm/root/bgm00024.ogg",voice="assets/audio/voice/ic/v00354.ogg";
const effect="assets/audio/se/root/se00569.bin",movie="assets/movies/mv001.mp4";
const unused="assets/fonts/fnt.png";
const packed=await encodePcmEffect(read(effect.replace(".bin",".ogg")));
assert(packed);
const stream=effect.replace(".bin","-"+hash(packed,"hex").slice(0,16)+".bin");
const stable=[same,rain,sprite,title,bgm,voice,effect,stream,movie];
const invalid=["corrupt","html","private","obsolete","partial"].map(key=>"assets/bgs/root/"+key+".png");
const files=new Map([same,rain,sprite,title,bgm,voice,movie,changed,unused].map(key=>[key,read(decodeURI(key))]));
files.set(repaired,oldPixels);
files.set(effect,packed);
files.set(stream,packed);
for (const key of invalid) files.set(key,files.get(same));

// Build the expected catalogs independently of the production build tools.
function release(number) {
  const build=String(1797459500000+number);
  const groups={title:[title],bgs:[same,rain,changed,...invalid],sprites:[sprite,repaired],bgm:[bgm],
    voice:[voice],se:[stream,effect],movies:[movie],fonts:[unused]};
  const indexes={},bodies=new Map();
  for (const [group,keys] of Object.entries(groups)) {
    const table={};
    for (const key of keys) {
      if (number>1 && key===invalid[3]) continue;
      table[key]=hash(files.get(number>1 && key===changed?same:key));
    }
    // A new catalog hash must not silently reuse the old catalog, even
    // when the files already on this device happen to be unchanged.
    if (number===4 && group==="bgs") table["assets/bgs/root/more.png"]=hash(files.get(same));
    if (number===4 && group==="sprites") table["assets/sprites/ic/more.png"]=hash(files.get(sprite));
    const json=JSON.stringify(table);
    indexes[group]=hash(json,"hex");
    bodies.set("data/media-"+indexes[group]+".json",json);
  }
  return {build,number,bodies,manifest:{scripts:{root:["1007"],ic:[]},build,mediaIndexes:indexes},
    path:group=>"data/media-"+indexes[group]+".json"};
}
let current=release(1);
let down=false;
const traffic=[];
const server=createServer((req,res)=>{
  const path=req.url.slice(1).split("?")[0];
  // BrowserContext offline emulation can leave a worker online. Cut
  // the connection here too, with the HTTP cache intact on other engines.
  if (down) return req.socket.destroy();
  traffic.push(path);
  const send=(type,body,status=200)=>res.writeHead(status,{"Content-Type":type,
    "Content-Length":Buffer.byteLength(body),"Cache-Control":"no-cache"}).end(body);
  if (!path || path==="index.html") return send("text/html",
    '<meta name="wa2-build" content="'+current.build+'"><title>'+current.build+'</title>');
  if (path==="sw.js") return send("text/javascript",worker);
  if (path==="app.webmanifest") return send("application/json","{}");
  if (path==="favicon.png") return send("image/png",files.get(same));
  if (path==="data/manifest.json") return send("application/json",JSON.stringify(current.manifest));
  if (current.bodies.has(path)) {
    const body=current.bodies.get(path);
    if (current.number===4 && path===current.path("sprites")) return send("text/plain","missing",404);
    if (current.number===4 && path===current.path("bgs")) return send("application/json",body+" ");
    return send("application/json",body);
  }
  if (files.has(path)) {
    const type={png:"image/png",bin:"application/octet-stream",ogg:"audio/ogg",mp4:"video/mp4"};
    return send(type[path.split(".").at(-1)],files.get(path===changed && current.number>1?same:path));
  }
  return send("text/plain","missing",404);
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const base="http://127.0.0.1:"+server.address().port+"/";
const engine=process.argv.includes("--firefox") ? firefox : process.argv.includes("--webkit") ? webkit : chromium;
const browser=await engine.launch(engine!==chromium ? {} : {executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync)});
const context=await browser.newContext();
context.setDefaultTimeout(12000);
const open=async()=>{
  const p=await context.newPage();
  await p.goto(base);
  return p;
};
const active=p=>p.waitForFunction(build=>navigator.serviceWorker.controller?.scriptURL.endsWith("?v="+build) &&
    navigator.serviceWorker.controller.state==="activated",current.build);
async function until(p,check,arg) {
  const end=Date.now()+12000;
  while (!await p.evaluate(check,arg)) {
    assert(Date.now()<end,"timed out waiting for "+check);
    await p.waitForTimeout(25);
  }
}
async function install(p) {
  traffic.length=0;
  await p.evaluate(async build=>{await navigator.serviceWorker.register("sw.js?v="+build);},current.build);
  if (current.number===1) await active(p);
  else await until(p,async build=>
    (await navigator.serviceWorker.getRegistration()).waiting?.scriptURL.endsWith("?v="+build),current.build);
  return traffic.filter(path=>path.startsWith("data/media-"));
}
async function verify(p,keys) {
  for (const key of keys) {
    const digest=await p.evaluate(async key=>{
      const r=await fetch(key);
      if (r.status!==200) return r.status;
      const sha=await crypto.subtle.digest("SHA-256",await r.arrayBuffer());
      return btoa(String.fromCharCode(...new Uint8Array(sha)));
    },key);
    assert.equal(digest,hash(files.get(key)),key);
  }
}
async function checkOffline(p,kept,discarded) {
  assert.equal(await p.title(),current.build);
  await verify(p,kept);
  const fragment=await p.evaluate(async movie=>{
    const r=await fetch(movie,{headers:{Range:"bytes=123-159"}});
    return [r.status,r.headers.get("Content-Range"),[...new Uint8Array(await r.arrayBuffer())]];
  },movie);
  const bytes=files.get(movie);
  assert.deepEqual(fragment,[206,"bytes 123-159/"+bytes.length,[...bytes.subarray(123,160)]]);
  for (const key of discarded) {
    assert.equal(await p.evaluate(async key=>!!await caches.match(key),key),false,"retained "+key);
    assert.equal(await p.evaluate(key=>fetch(key).then(r=>r.ok,()=>false),key),false,"served "+key);
  }
  assert(!traffic.some(path=>path.startsWith("assets/")),"upgrade refetched a media body");
}
try {
  let page=await open();
  assert.deepEqual(await install(page),[],"no media index needed on a fresh install");
  const ordinary=[...stable,changed,repaired];
  await verify(page,ordinary);
  await until(page,async keys=>(await Promise.all(keys.map(key=>caches.match(key)))).every(Boolean),ordinary);
  // First-visit title art lives in the shell. Seed damaged legacy responses
  // directly so the current worker's normal write filters cannot mask bugs.
  await page.evaluate(async({build,title,same,invalid})=>{
    const prefix="wa2-web:"+location.origin+"/:"+build+":";
    const shell=await caches.open(prefix+"shell"),media=await caches.open(prefix+"media");
    await shell.put(title,await media.match(title));
    await media.delete(title);
    const bytes=await (await media.match(same)).arrayBuffer();
    for (const [i,path] of invalid.entries()) {
      const body=bytes.slice(0);
      if (i===0) new Uint8Array(body)[123]^=1;
      await media.put(path,new Response(body,{headers:{
        "Content-Type":i===1?"text/html":"image/png","Cache-Control":i===2?"no-store":"no-cache",
        ...(i===4?{"Content-Range":"bytes 0-99/1234"}:{})}}));
    }
  },{build:current.build,title,same,invalid});
  console.log("First installation fetched no media indexes");

  for (const number of [2,3,4]) {
    files.set(repaired,read(repaired));
    current=release(number);
    down=false;
    if (engine===chromium) await context.setOffline(false);
    const requests=await install(page);
    const expected=(number===2?["title","bgs","sprites","se","voice","movies","bgm"]:
      number===3?[]:["bgs","sprites"]).map(current.path);
    assert.deepEqual([...new Set(requests)].sort(),expected.sort(),"unexpected upgrade index set "+number);
    if (number===2) assert.equal(requests.length,expected.length,"duplicate index transfer");
    if (number===4) {
      // A verified response might be overwritten while the new worker waits.
      // The same parseable JSON with a changed digest cannot authorize reuse.
      await page.evaluate(async([build,path])=>{
        const cache=await caches.open("wa2-web:"+location.origin+"/:"+build+":shell");
        const body=await (await cache.match(path)).text();
        await cache.put(path,new Response(body+" ",{headers:{"Content-Type":"application/json"}}));
      },[current.build,current.path("voice")]);
    }
    down=true;
    if (engine===chromium) {
      const cdp=await context.newCDPSession(page);
      await cdp.send("Network.clearBrowserCache");
      await context.setOffline(true);
    }
    await page.close();
    // WebKit can attach an immediate replacement window to the outgoing
    // controller, keeping the upgrade waiting until that window closes.
    if (engine!==chromium) await new Promise(resolve=>setTimeout(resolve,800));
    page=await open();
    await active(page);
    const bad=number===4?[same,rain,sprite,repaired,voice]:number===2?[repaired]:[];
    await checkOffline(page,[...stable,repaired].filter(key=>!bad.includes(key)),[changed,...invalid,...bad]);
    if (number===2) {
      down=false;
      if (engine===chromium) await context.setOffline(false);
      await verify(page,[repaired]);
      await until(page,async key=>!!await caches.match(key),repaired);
      assert.equal(traffic.filter(path=>path===repaired).length,1);
      console.log("Obsolete sprite discarded, repaired pixels fetched once",hash(oldPixels,"hex"),hash(files.get(repaired),"hex"));
    }
    console.log("Upgrade",number,"offline SHA-256 and Range passed, index requests",requests.length);
  }
} finally {
  await browser.close();
  server.close();
}
