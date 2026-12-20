// Real controller changes on an isolated origin. --installed checks the
// pinned production files directly while dist is still build 1797464497778.
// Without that snapshot, use WA2P blocks from the same PCM as an old release.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {existsSync,readFileSync} from "node:fs";
import {mkdir,mkdtemp,rm} from "node:fs/promises";
import {createServer} from "node:http";
import {stripTypeScriptTypes} from "node:module";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {chromium,firefox,webkit} from "playwright-core";
import {buildPcmStreams} from "./pcm_streams.mjs";
import {encodePcmEffect} from "./pcm_effects.mjs";
import {restoreWave} from "../src/engine/pcm.ts";

const hash=(bytes,format="base64")=>createHash("sha256").update(bytes).digest(format);
const previous=process.argv.includes("--installed") && JSON.parse(readFileSync("dist/data/manifest.json","utf8"));
const release=1797464497778;
if (previous) assert.equal(previous.build,String(release));
const ids=["00568","00569","01130","01131","00307"];
const keys=ids.map(id=>"se/root/se"+id+".ogg");
const media=new Map(),expected={},old={};
const temp=await mkdtemp(join(tmpdir(),"wa2-pcm-upgrade-"));
let current;
try {
  await mkdir(join(temp,"assets/audio/se/root"),{recursive:true});
  current=await buildPcmStreams("public",temp,keys);
  for (const key of keys) {
    const spec=current[key],wav=readFileSync("public/assets/audio/"+key);
    const bytes=readFileSync(join(temp,spec.path));
    media.set(spec.path,bytes);
    expected[key]=hash(wav.subarray(44,44+wav.readUInt32LE(40)));
    let packed;
    if (previous) {
      old[key]=previous.pcmStreams[key];
      packed=readFileSync(join("dist",old[key].path));
    } else {
      const chunks=[],blocks=[];
      let cursor=0;
      for (const [size,count] of spec.blocks) {
        const raw=restoreWave(Uint8Array.from(bytes.subarray(cursor,cursor+size)).buffer);
        const chunk=await encodePcmEffect(Buffer.from(raw),9);
        cursor+=size;
        chunks.push(chunk);
        blocks.push([chunk.length,count,hash(chunk)]);
      }
      packed=Buffer.concat(chunks);
      const path="assets/audio/"+key.slice(0,-4)+"-"+hash(packed,"hex").slice(0,16)+".bin";
      old[key]={path,rate:spec.rate,channels:spec.channels,frames:spec.frames,blocks};
      spec.legacy=[hash(packed),hash(JSON.stringify(old[key]))];
    }
    assert.deepEqual(spec.legacy,[hash(packed),hash(JSON.stringify(old[key]))],key);
    assert.notEqual(spec.path,old[key].path);
    media.set(old[key].path,packed);
  }
} finally { await rm(temp,{recursive:true,force:true}); }

const read=name=>readFileSync(name,"utf8");
const worker=read("public/sw.js");
const sources=Object.fromEntries(["streamEffect","mediaReader","pcm"].map(name=>
  [name,stripTypeScriptTypes(read("src/engine/"+name+".ts"))]));
sources.fflate=read("node_modules/fflate/esm/browser.js");
const traffic=[];
let build=String(release),offline=false;
const index=JSON.stringify(Object.fromEntries(keys.map(key=>{
  const {path}=current[key];
  return [path,hash(media.get(path))];
})));
const indexHash=hash(index,"hex");
const server=createServer((req,res)=>{
  const path=req.url.slice(1).split("?")[0];
  if (path.startsWith("assets/") || path.startsWith("data/media-")) traffic.push(path);
  if (offline) return req.socket.destroy();
  const send=(type,bytes,status=200)=>res.writeHead(status,{"Content-Type":type,
    "Content-Length":Buffer.byteLength(bytes),"Cache-Control":"no-cache"}).end(bytes);
  if (!path || path==="index.html") return send("text/html",'<meta name="wa2-build" content="'+build+'"><title>'+build+'</title>');
  if (path==="sw.js") return send("text/javascript",worker);
  if (path==="app.webmanifest") return send("application/json","{}");
  if (path==="favicon.png") return send("image/png",readFileSync("public/favicon.png"));
  if (path==="data/manifest.json") return send("application/json",JSON.stringify({build,scripts:{root:[],ic:[]},
    pcmStreams:build===String(release)?old:current,mediaIndexes:{se:indexHash}}));
  if (path==="data/media-"+indexHash+".json") return send("application/json",index);
  if (media.has(path)) return send("application/octet-stream",media.get(path));
  return send("text/plain","missing",404);
});
const engine=process.argv.includes("--firefox")?firefox:process.argv.includes("--webkit")?webkit:chromium;
const browser=await engine.launch(engine!==chromium?{}:{executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync)});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const origin="http://127.0.0.1:"+server.address().port+"/";
const context=await browser.newContext();
context.setDefaultTimeout(12000);
let page;
async function open() {
  page=await context.newPage();
  await page.goto(origin);
  assert.equal(await page.title(),build);
  // Inject real modules in memory, including during the two offline reopens.
  await page.evaluate(async sources=>{
    const url=s=>URL.createObjectURL(new Blob([s],{type:"text/javascript"}));
    const {restoreWave}=await import(url(sources.pcm.replace('"fflate"',JSON.stringify(url(sources.fflate)))));
    const {EffectStream}=await import(url(sources.streamEffect.replace('"./mediaReader.ts"',JSON.stringify(url(sources.mediaReader)))));
    window.play=async spec=>{
      const {signal}=new AbortController();
      const stream=new EffectStream(spec,signal,false);
      const chunks=[];
      for await (const pcm of stream.decode({decode:restoreWave},signal)) chunks.push(pcm);
      const bytes=await new Blob(chunks).arrayBuffer();
      const sha=await crypto.subtle.digest("SHA-256",bytes);
      return [await stream.complete,stream.uses(spec),stream.currentSpec.path,chunks.length,
        btoa(String.fromCharCode(...new Uint8Array(sha)))];
    };
  },sources);
}
const active=()=>page.waitForFunction(b=>navigator.serviceWorker.controller?.scriptURL.endsWith("?v="+b) &&
  navigator.serviceWorker.controller.state==="activated",build);
const register=()=>page.evaluate(async b=>{await navigator.serviceWorker.register("sw.js?v="+b);},build);
async function until(check,arg) {
  const deadline=Date.now()+12000;
  while (!await page.evaluate(check,arg)) {
    assert(Date.now()<deadline,"Timeout: "+check);
    await page.waitForTimeout(25);
  }
}
async function verify(key,local) {
  const chosen=local?old[key]:current[key];
  assert.deepEqual(await page.evaluate(s=>window.play(s),current[key]),
    [true,true,chosen.path,chosen.blocks.length,expected[key]],key);
}
async function upgrade(n) {
  offline=false;
  build=String(release+n);
  await register();
  await until(async b=>{
    const worker=(await navigator.serviceWorker.getRegistration()).waiting;
    return worker?.state==="installed" && worker.scriptURL.endsWith("?v="+b);
  },build);
  offline=true;
  if (engine===chromium) await (await context.newCDPSession(page)).send("Network.clearBrowserCache");
  await page.close();
  // An immediate replacement window may still attach to the old controller.
  await new Promise(resolve=>setTimeout(resolve,800));
  await open();
  await active();
}
try {
  await open();
  await register();
  await active();
  assert.deepEqual(traffic,[]);
  for (const key of keys) await page.evaluate(async path=>{
    const hit=await fetch(path);
    if (!hit.ok) throw Error(path);
    await hit.arrayBuffer();
  },old[key].path);
  await until(async paths=>(await Promise.all(paths.map(path=>caches.match(path)))).every(Boolean),
    keys.map(key=>old[key].path));
  assert.deepEqual(traffic,keys.map(key=>old[key].path));
  traffic.length=0;
  for (const key of keys) {
    media.delete(old[key].path);
    await verify(key,true);
  }
  // One damaged file, one damaged descriptor, and one evicted before install.
  await page.evaluate(async({build,old,keys})=>{
    const name="wa2-web:"+location.origin+"/:"+build+":";
    const cache=await caches.open(name+"media");
    const path=old[keys[2]].path,bytes=await (await cache.match(path)).arrayBuffer();
    new Uint8Array(bytes)[90]^=1;
    await cache.put(path,new Response(bytes));
    await cache.delete(old[keys[4]].path);
    const shell=await caches.open(name+"shell");
    const catalog=await (await shell.match("data/manifest.json")).json();
    catalog.pcmStreams[keys[3]].blocks.reverse();
    await shell.put("data/manifest.json",Response.json(catalog));
  },{build,old,keys});
  for (const n of [1,2]) {
    await upgrade(n);
    for (const key of keys.slice(0,2)) await verify(key,true);
    for (const key of keys.slice(2)) assert(!await page.evaluate(async path=>!!await caches.match(path),old[key].path));
    assert.deepEqual(traffic,[]);
  }
  await page.evaluate(async({build,paths})=>{
    const cache=await caches.open("wa2-web:"+location.origin+"/:"+build+":media");
    await cache.delete(paths[0]);
    const hit=await cache.match(paths[1]),bytes=await hit.arrayBuffer();
    new Uint8Array(bytes)[90]^=1;
    await cache.put(paths[1],new Response(bytes,{headers:hit.headers}));
  },{build,paths:keys.map(key=>old[key].path)});
  offline=false;
  for (const key of keys) await verify(key,false);
  assert.deepEqual(traffic,keys.map(key=>current[key].path));
  console.log(engine.name(),previous?"1797464497778":"WA2P","5 source hashes, two offline upgrades, no obsolete requests, eviction and corruption fallback passed");
} finally {
  await browser.close();
  server.close();
}
