// Two simultaneously open versions, backed by the same production worker.
// No build, copy of dist, or permanent browser profile is needed.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { chromium } from "playwright-core";

const worker=readFileSync(new URL("../public/sw.js",import.meta.url));
const prefix="assets/audio/voice/root/p00000-";
const script="data/scripts/root/2019.txt";
const program="data/scenario/2019.json";
const bundle="assets/ui-test0000.js";
const clips=[0,1,2].map(id=>readFileSync(new URL("../public/assets/audio/voice/root/v0000"+id+".ogg",import.meta.url)));
const sha=data=>createHash("sha256").update(data).digest("base64");
function pack(count) {
  const header=Buffer.alloc(12+count*4);
  header.write("WA2V");
  let offset=header.length;
  header.writeUInt32LE(offset,8);
  for (let i=0;i<count;i++) {
    offset+=clips[i].length;
    header.writeUInt32LE(offset,12+4*i);
  }
  return Buffer.concat([header,...clips.slice(0,count)]);
}
function release(build,count) {
  const data={ [script]:"script-"+build, [program]:JSON.stringify({build,ops:[]}) };
  const integrity=Object.fromEntries(Object.entries(data).map(([path,body])=>[path.slice(5),"sha256-"+sha(body)]));
  const revision=createHash("sha256").update(pack(count)).digest("hex").slice(0,16);
  const manifest={build,integrity,scripts:{root:["2019"],ic:[]},voicePacks:{
    version:2,root:[count],ic:[1],revisions:{root:[revision],ic:[revision]}}};
  return {build,data,manifest,name:prefix+count+"-"+revision+".bin",pack:pack(count)};
}
const a=release("old",2), b=release("new",3);
const staged=release("1797452743677",3);
const snapshot="data/manifest-"+staged.build+".json";
let pinned=a;
// Replace a recording with a different valid Ogg under the same numeric ID.
clips.reverse();
const replacement=release("edited",3);
assert.notEqual(replacement.name,b.name);
let current=a, damage=false, wrongManifest=false, reusedETag=false;
const calls=[];
const web=createServer((req,res)=>{
  const path=new URL(req.url,"http://localhost").pathname.slice(1);
  calls.push(req.url.slice(1));
  const send=(type,data)=>{
    if (reusedETag && [script,program,bundle,"data/manifest.json"].includes(path)) {
      // Simulate a CDN returning a new release under an unchanged validator.
      const cached=req.headers["if-none-match"]==='"unchanged"';
      res.writeHead(cached?304:200,{"Cache-Control":"public,max-age=600","Content-Type":type,ETag:'"unchanged"'});
      res.end(cached ? undefined : data);
      return;
    }
    res.writeHead(200,{"Cache-Control":"no-cache","Content-Type":type});
    res.end(data);
  };
  if (path==="sw.js") return send("text/javascript",worker);
  if (path===bundle) return current===a ? send("text/html","<title>fallback</title>") : send("text/javascript","void 0;");
  if (!path || path==="index.html") return send("text/html",
    '<meta name="wa2-build" content="'+current.build+'"><title>'+current.build+'</title>'+
    (reusedETag && path==="index.html" ? '<script src="'+bundle+'"></script>' : ""));
  if (path==="data/manifest.json") return send("application/json",JSON.stringify((wrongManifest?a:current).manifest));
  if (path===snapshot) return send("application/json",JSON.stringify(pinned.manifest));
  if (path===script || path===program) return send(path===script?"text/plain":"application/json",current.data[path]);
  if (path===current.name) return send("application/octet-stream",damage || current.pack);
  if (path===replacement.name) return send("application/octet-stream",replacement.pack);
  if (path==="favicon.png") return send("image/png",readFileSync(new URL("../public/favicon.png",import.meta.url)));
  if (path==="app.webmanifest" || path==="film/index.json") return send("application/json","{}");
  res.writeHead(404).end();
});
await new Promise(resolve=>web.listen(0,"127.0.0.1",resolve));
const home="http://127.0.0.1:"+web.address().port+"/";
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync)});
const context=await browser.newContext();

async function until(page,fn,arg) {
  const end=Date.now()+8000;
  while (!await page.evaluate(fn,arg)) {
    if (Date.now()>end) throw new Error("Timed out waiting for "+fn);
    await page.waitForTimeout(25);
  }
}
async function install(page,build) {
  return page.evaluate(async id=>{
    const registration=await navigator.serviceWorker.register("sw.js?v="+id);
    const worker=registration.installing;
    if (!worker) return registration.waiting?.state ?? registration.active?.state;
    return new Promise(resolve=>{
      const done=()=>{
        if (["installed","activated","redundant"].includes(worker.state)) resolve(worker.state);
      };
      worker.addEventListener("statechange",done);
      done();
    });
  },build);
}
async function checkManifest(page,release) {
  const data=await page.evaluate(async id=>(await fetch("data/manifest.json?v="+id)).json(),release.build);
  assert.deepEqual(data,release.manifest);
}
async function checkScenes(page,release) {
  for (const [path,body] of Object.entries(release.data)) {
    const integrity=release.manifest.integrity[path.slice(5)];
    const text=await page.evaluate(async ([path,integrity])=>
      (await fetch(path,{integrity,cache:"no-cache"})).text(),[path,integrity]);
    assert.equal(text,body);
  }
}
async function getPack(page,path) {
  return page.evaluate(async key=>{
    const response=await fetch(key);
    if (!response.ok) return response.status;
    const digest=await crypto.subtle.digest("SHA-256",await response.arrayBuffer());
    return btoa(String.fromCharCode(...new Uint8Array(digest)));
  },path);
}
async function checkPage(page,release) {
  await checkManifest(page,release);
  await checkScenes(page,release);
  assert.equal(await getPack(page,release.name),sha(release.pack));
  await until(page,async path=>!!await caches.match(path),release.name);
}
try {
  const old=await context.newPage();
  await old.goto(home);
  await install(old,a.build);
  await until(old,()=>navigator.serviceWorker.controller?.state==="activated");
  await checkPage(old,a);
  assert.deepEqual(await old.evaluate(async()=>(await fetch("data/manifest.json")).json()),a.manifest);
  current=b;
  const next=await context.newPage();
  await next.goto(home);
  assert.equal(await next.title(),"new");
  assert.equal(await next.evaluate(()=>navigator.serviceWorker.controller.scriptURL),home+"sw.js?v=old");
  wrongManifest=true;
  assert.deepEqual(await next.evaluate(async()=>{
    const response=await fetch("data/manifest.json?v=new");
    return [response.status,response.headers.get("X-WA2-Release-Mismatch")];
  }),[502,"1"]);
  assert.equal(await install(next,b.build),"redundant");
  assert(!await next.evaluate(()=>caches.has("wa2-web:"+location.origin+"/:new:shell")));
  wrongManifest=false;
  await checkManifest(next,b);
  assert.equal(await install(next,b.build),"installed");
  await checkScenes(next,b);
  await checkPage(old,a);
  assert.equal(calls.filter(path=>path===a.name).length,1);
  assert.equal(calls.filter(path=>path===script).length,2);
  await next.evaluate(async ([path,integrity])=>{
    const cache=await caches.open((await caches.keys()).find(n=>n.endsWith(":sri-v1")));
    await cache.put(path+"?wa2-sri="+encodeURIComponent(integrity),new Response("corrupt",{headers:{"Content-Type":"text/plain"}}));
  },[script,b.manifest.integrity[script.slice(5)]]);
  await checkScenes(next,b);
  assert.equal(calls.filter(path=>path===script).length,2,
    "a damaged SW entry should recover from the other verified HTTP copy without network");
  console.log("Mismatched deployment rejected. Both script digests remain independently readable.");

  // A previous deployment can return a valid WA2V header for the same
  // first ID but a different count. The streaming decoder rejects it,
  // and the SW must never persist it under the new URL.
  const active=context.serviceWorkers().find(w=>w.url()===home+"sw.js?v=old");
  const corrupt=Buffer.from(b.pack);
  corrupt[corrupt.length-1]^=1;
  for (damage of [a.pack,corrupt]) {
    await getPack(next,b.name);
    await active.evaluate(async()=>{ await buckets.get(voices).writes; });
    assert(!await next.evaluate(async name=>!!await caches.match(name),b.name));
  }
  damage=false;
  assert.equal(await getPack(next,b.name+"?wa2-retry=1"),sha(b.pack));
  await until(next,async path=>!!await caches.match(path),b.name);
  // Force a bad cache hit as well, simulating a previously buggy worker.
  await next.evaluate(async ([bad,good])=>{
    const cache=await caches.open((await caches.keys()).find(n=>n.endsWith(":voice-v2")));
    await cache.put(good,await cache.match(bad));
  },[a.name,b.name]);
  await checkPage(next,b);
  await active.evaluate(async()=>{ await buckets.get(voices).writes; });
  assert.equal(await getPack(next,replacement.name),sha(replacement.pack));
  await until(next,async path=>!!await caches.match(path),replacement.name);
  await context.setOffline(true);
  assert.equal(await getPack(next,replacement.name),sha(replacement.pack));
  await checkPage(next,b);
  await checkPage(old,a);
  console.log("Same first ID, different counts, damaged cache, canonical retry and offline reads verified.");

  // A waiting worker cannot take ownership until both documents close.
  await old.close();
  assert.equal(await next.evaluate(()=>navigator.serviceWorker.controller.scriptURL),home+"sw.js?v=old");
  await next.close();
  const fresh=await context.newPage();
  await fresh.goto(home);
  await until(fresh,()=>navigator.serviceWorker.controller?.scriptURL.endsWith("v=new"));
  assert.equal(await fresh.title(),"new");
  await checkPage(fresh,b);
  console.log("The new worker recovers its own shell and verified scenes and packs offline.");

  // A new profile with stale ordinary HTTP entries and no installed worker.
  const stale=await browser.newPage();
  reusedETag=true;
  await stale.goto(home);
  const targets=["data/manifest.json?v=new",program,script,bundle];
  current=a;
  calls.length=0;
  await stale.evaluate(async paths=>{
    for (const path of paths) await (await fetch(path)).text();
  },targets);
  current=b;
  assert(["installed","activated"].includes(await install(stale,b.build)));
  await until(stale,()=>!!navigator.serviceWorker.controller);
  await checkManifest(stale,b);
  // No fragment in WindowClient.url. Duplicate activation messages may come
  // from both the page and the freshly delivered scene.
  await stale.evaluate(()=>{
    const message={type:"cache-current-scene",scene:"2019",build:"new",lang:"zh-CN"};
    navigator.serviceWorker.controller.postMessage(message);
    navigator.serviceWorker.controller.postMessage(message);
  });
  await until(stale,async paths=>{
    for(const path of paths) if(!await caches.match(path,{ignoreSearch:true})) return false;
    return true;
  },[program,script]);
  for(const target of targets)
    assert.equal(calls.filter(path=>path===target).length,2,target+" should be repaired exactly once");
  await stale.context().setOffline(true);
  await checkScenes(stale,b);
  await checkManifest(stale,b);
  assert.equal(await stale.evaluate(async path=>(await fetch(path)).text(),bundle),"void 0;");
  console.log("Stale HTTP entries with unchanged validators repaired and reused offline.");
  current=staged;
  wrongManifest=true;
  reusedETag=false;
  const rollout=await browser.newPage();
  await rollout.goto(home);
  assert.equal(await install(rollout,staged.build),"redundant");
  assert(!await rollout.evaluate(id=>caches.has("wa2-web:"+location.origin+"/:"+id+":shell"),staged.build));
  pinned=staged;
  assert(["installed","activated"].includes(await install(rollout,staged.build)));
  assert.equal(calls.filter(path=>path===snapshot).length,3);
  await until(rollout,()=>!!navigator.serviceWorker.controller);
  await rollout.context().setOffline(true);
  await rollout.reload();
  await checkManifest(rollout,staged);
  console.log("Only the matching versioned catalog can repair an offline shell during rollout.");
} finally {
  await browser.close();
  web.close();
}
