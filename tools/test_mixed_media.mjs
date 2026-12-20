// Exercise an updated document while a previous service worker still controls
// both tabs. Optionally point WA2_OLD_SW at the last deployment's sw.js.
// Local, isolated browser contexts only. No existing build is required.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {existsSync,readFileSync} from "node:fs";
import {createServer} from "node:http";
import {build} from "esbuild";
import {chromium,firefox,webkit} from "playwright-core";

const read=path=>readFileSync("public/"+path);
const worker=read("sw.js");
const oldWorker=process.env.WA2_OLD_SW?readFileSync(process.env.WA2_OLD_SW):worker;
const hash=(body,encoding="base64")=>createHash("sha256").update(body).digest(encoding);
const sprite="assets/sprites/root/set003101.png";
const voice="assets/audio/voice/root/v00000.ogg";
const art="assets/bgs/root/sys_00011.png";
const unchanged=read(art);
const bgs=JSON.stringify({[art]:hash(unchanged)});
const shared=hash(bgs,"hex");
const script="data/scripts/root/2019.txt";
const program="data/scenario/2019.json";
const manifest="data/manifest.json";
const stamp=String(Date.now());
async function release(buildId,pixels,token) {
  const data={[script]:"text-"+buildId+",option-"+buildId,
    [program]:JSON.stringify({entry:{0:0},ops:[{t:"line",token},{t:"end"}]})};
  const integrity=Object.fromEntries(Object.entries(data).map(([path,bytes])=>[path.slice(5),"sha256-"+hash(bytes)]));
  const index=JSON.stringify({[sprite]:hash(pixels)});
  const rev=hash(index,"hex");
  const sound=read(token===0?voice:voice.replace("00000","00001"));
  const audioIndex=JSON.stringify({[voice]:hash(sound)});
  const audioRev=hash(audioIndex,"hex");
  const catalog=JSON.stringify({build:buildId,integrity,scripts:{root:["2019"],ic:[]},mediaIndexes:{sprites:rev,voice:audioRev,bgs:shared},
    sprites:{root:["set003101"],ic:[]},bgs:{},movies:{},sound:{}});
  const code=await build({write:false,bundle:true,platform:"browser",format:"iife",globalName:"probe",
    define:{__BUILD__:JSON.stringify(buildId),__PAGES__:"true"},
    stdin:{resolveDir:process.cwd(),contents:`
      export {loadManifest,spriteUrl,getImage} from "./src/engine/manifest.ts";
      export {SceneLibrary} from "./src/engine/scenes.ts";
      export {retryImage} from "./src/engine/imageCache.ts";
      export {fetchBytes} from "./src/engine/voicePacks.ts";
      export {mediaURL} from "./src/engine/mediaReader.ts";
    `}});
  return {build:buildId,token,data,pixels,sound,index,indexPath:"data/media-"+rev+".json",
    audioIndex,audioIndexPath:"data/media-"+audioRev+".json",catalog,
    js:code.outputFiles[0].contents,path:"assets/index-"+buildId+".js"};
}
const a=await release(String(Number(stamp)-1),read("assets/sprites/root/set001106.png"),0);
const b=await release(stamp,read(sprite),1);
const width=r=>r.pixels.readUInt32BE(16);
assert.notEqual(width(a),width(b));
assert.notEqual(hash(a.sound),hash(b.sound));

async function run(engine) {
  let current=a,stale=false,broken=false,down=false;
  const traffic=[];
  const server=createServer((req,res)=>{
    if (down) return req.socket.destroy();
    const url=new URL(req.url,"http://localhost");
    const path=url.pathname.slice(1);
    traffic.push(req.url.slice(1));
    const send=(type,data)=>res.writeHead(200,{"Content-Type":type,
      "Cache-Control":"public,max-age=0,must-revalidate","Content-Length":Buffer.byteLength(data)}).end(data);
    if (!path || path==="index.html") return send("text/html",
      '<meta name="wa2-build" content="'+current.build+'"><script src="'+current.path+'"></script>');
    if (path==="sw.js") return send("application/javascript",url.searchParams.get("v")===a.build?oldWorker:worker);
    if (path==="favicon.png") return send("image/png",read("favicon.png"));
    if (path==="app.webmanifest") return send("application/json","{}");
    if (path===current.path) return send("application/javascript",current.js);
    if (path===manifest || path==="data/manifest-"+current.build+".json")
      return send("application/json",current.catalog);
    if (path===current.indexPath) return send("application/json",current.index);
    if (path===current.audioIndexPath) return send("application/json",current.audioIndex);
    if (path==="data/media-"+shared+".json") return send("application/json",bgs);
    if (path===art) return send("image/png",unchanged);
    if (path===voice) return send("audio/ogg",current.sound);
    if (path===sprite) {
      if (broken) return res.writeHead(503,{"Cache-Control":"no-store"}).end();
      return send("image/png",current.pixels);
    }
    if (path===script) return send("text/plain",(stale?a:current).data[path]);
    if (path===program) return send("application/json",current.data[path]);
    res.writeHead(404).end();
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const home="http://127.0.0.1:"+server.address().port+"/";
  const browser=await engine.launch(engine===chromium?{executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/google-chrome","/usr/bin/chromium"
  ].find(existsSync)}:{});
  const context=await browser.newContext();
  context.setDefaultTimeout(12000);
  async function open(release) {
    const p=await context.newPage();
    await p.goto(home);
    const version=await p.evaluate(async()=>{
      window.catalog=await probe.loadManifest();
      window.library=new probe.SceneLibrary(catalog);
      return catalog.build;
    });
    assert.equal(version,release.build);
    return p;
  }
  // Resolve async predicates before testing them. A pending Promise itself
  // can be truthy while the worker is still writing the response.
  async function until(p,fn,arg) {
    const end=Date.now()+12000;
    while(!await p.evaluate(fn,arg)) {
      assert(Date.now()<end,"Timed out: "+fn);
      await p.waitForTimeout(30);
    }
  }
  const install=(p,r)=>p.evaluate(async version=>{await navigator.serviceWorker.register("sw.js?v="+version);},r.build);
  const load=p=>p.evaluate(async()=>{
    const data=await library.load("2019","root",new AbortController().signal);
    return [data.txt,data.program.ops[0].token];
  });
  const sound=async(p,release,suffix="")=>{
    const digest=await p.evaluate(async path=>{
      const body=await probe.fetchBytes(path,new AbortController().signal);
      const digest=await crypto.subtle.digest("SHA-256",body);
      return btoa(String.fromCharCode(...new Uint8Array(digest)));
    },voice+suffix);
    assert.equal(digest,hash(release.sound),"wrong release of standalone voice "+release.build);
  };
  const picture=(p,key)=>p.evaluate(async path=>{
    const url=path??probe.spriteUrl(catalog,"root","set003101");
    const end=performance.now()+5000;
    while(performance.now()<end) {
      const image=probe.getImage(url);
      if (image) return image.naturalWidth;
      if (image===undefined) throw Error("failed "+url);
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    throw Error("Timed out loading "+url);
  },key);
  try {
    const old=await open(a);
    await install(old,a);
    await old.waitForFunction(()=>navigator.serviceWorker.controller?.state==="activated");
    assert.deepEqual(await load(old),[a.data[script],a.token]);
    assert.equal(await picture(old),width(a));
    assert.equal(await picture(old,art),unchanged.readUInt32BE(16));
    await until(old,async key=>!!await caches.match(key),art);
    await sound(old,a);
    await until(old,async key=>!!await caches.match(key),voice);
    await until(old,async key=>!!await caches.match(key),sprite);
    const same=await open(a);
    assert.equal(await picture(same),width(a));
    await sound(same,a);
    await same.close();
    assert.deepEqual(traffic.filter(path=>path.startsWith(sprite)),[sprite],"same release must reuse cached image");
    assert.deepEqual(traffic.filter(path=>path.startsWith(voice)),[voice],"same release must reuse cached voice");
    current=b;
    const next=await open(b);
    assert.equal(await next.evaluate(()=>navigator.serviceWorker.controller.scriptURL),home+"sw.js?v="+a.build);
    // The manifest check runs in parallel with startup. Reuse is safe only
    // after its category hash has been compared against the prior shell.
    await next.waitForFunction(path=>probe.mediaURL(path)===path,art);
    assert.equal(await picture(next,art),unchanged.readUInt32BE(16));
    assert.deepEqual(traffic.filter(path=>path.startsWith(art)),[art],"unchanged category fetched twice");
    const pack="assets/audio/voice/root/p00000-3-1234567890abcdef.bin";
    assert.equal(await next.evaluate(path=>probe.mediaURL(path),pack),pack);
    stale=true;
    await assert.rejects(load(next),/fetch|integrity|Load failed|NetworkError/i);
    stale=false;
    assert.deepEqual(await load(next),[b.data[script],b.token]);
    const widths=[await picture(next)];
    await sound(next,b);
    await install(next,b);
    await until(next,async id=>{
      const reg=await navigator.serviceWorker.getRegistration();
      return reg?.waiting?.state==="installed" && reg.waiting.scriptURL.endsWith("?v="+id);
    },b.build);
    const staged=await open(b);
    widths.push(await picture(staged));
    await sound(staged,b,"?wa2-retry=2");
    const retry=new URL(traffic.filter(path=>path.startsWith(voice)).at(-1),home).searchParams;
    assert.equal(retry.get("wa2-retry"),"2");
    assert.equal(retry.get("wa2-media"),b.build);
    console.log(engine.name(),{old:width(a),expected:width(b),widths,requests:traffic.filter(s=>s.startsWith(sprite))});
    assert.deepEqual(widths,[width(b),width(b)],"new document consumed the old worker's cached pixels");
    await staged.close();
    const recovery=await open(b);
    broken=true;
    await assert.rejects(picture(recovery),/failed/);
    broken=false;
    await recovery.evaluate(path=>probe.retryImage(path),sprite);
    assert.equal(await picture(recovery),width(b));
    const mismatched=traffic.filter(path=>path.startsWith(sprite)).slice(1).map(s=>new URL(s,home).searchParams);
    assert(mismatched.length>=3);
    assert(mismatched.every(query=>query.get("wa2-media")===b.build));
    assert(mismatched.at(-1).has("wa2-retry"),"manual retry lost its cache bypass");
    await recovery.close();
    // Explicitly read the old script from its SRI bucket after the new scene
    // has been fetched. Resident SceneLibrary entries must not mask a miss.
    down=true;
    await old.evaluate(()=>{window.library=new probe.SceneLibrary(catalog);});
    assert.deepEqual(await load(old),[a.data[script],a.token]);
    await next.evaluate(()=>{window.library=new probe.SceneLibrary(catalog);});
    assert.deepEqual(await load(next),[b.data[script],b.token]);
    await sound(old,a);
    assert.equal(await old.evaluate(async path=>{
      const data=await (await fetch(path)).arrayBuffer();
      return new DataView(data).getUint32(16);
    },sprite),width(a),"new tab replaced old player's cached sprite");
    down=false;
    await Promise.all([old.close(),next.close()]);
    if (engine!==chromium) await new Promise(resolve=>setTimeout(resolve,800));
    const active=await open(b);
    await active.waitForFunction(build=>navigator.serviceWorker.controller?.scriptURL.endsWith("?v="+build) &&
      navigator.serviceWorker.controller?.state==="activated",b.build);
    assert.equal(await picture(active),width(b));
    await sound(active,b);
    await until(active,async key=>!!await caches.match(key),voice);
    await until(active,async key=>!!await caches.match(key),sprite);
    const count=traffic.filter(path=>path.startsWith(sprite)).length;
    const voices=traffic.filter(path=>path.startsWith(voice)).length;
    const revisit=await open(b);
    assert.equal(await picture(revisit),width(b));
    await sound(revisit,b);
    assert.equal(traffic.filter(path=>path.startsWith(sprite)).length,count,"ordinary reuse after upgrade");
    assert.equal(traffic.filter(path=>path.startsWith(voice)).length,voices);
    console.log(engine.name(),"mixed images and voices, retry, SRI mismatch, offline scripts, and post-upgrade reuse passed");
  } finally {
    await browser.close();
    server.close();
  }
}
for (const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]) await run(engine);

