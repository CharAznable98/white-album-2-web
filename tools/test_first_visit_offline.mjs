// Read an existing production build. Keep real HTTP caching enabled:
// Playwright routing would hide resources fetched before SW activation.
import assert from "node:assert/strict";
import { existsSync,readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { chromium } from "playwright-core";
import { preview } from "vite";

const read=path=>readFileSync("dist/"+path);
const manifest=read("data/manifest.json");
const {build}=JSON.parse(manifest);
assert.match(build,/^\d{13}$/);
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const sourceWorker=process.argv.includes("--source-worker");
const worker=readFileSync("public/sw.js");
if (!sourceWorker) assert.equal(hash(read("sw.js")),hash(worker),"dist worker is out of date");
const voice=readFileSync("public/assets/audio/voice/root/v00727.ogg");
const mask="assets/bgs/root/sys_00001.png";
const damaged=Buffer.from(voice);
damaged[damaged.length-1]^=1;
const header=Buffer.alloc(20);
header.write("WA2V");
[99997,20,20+voice.length,20+2*voice.length].forEach((v,i)=>header.writeUInt32LE(v,4+i*4));
const negatives=new Map([
  ["assets/audio/voice/root/v99990.ogg",["audio/ogg",voice,"old"]],
  ["assets/audio/voice/root/v99991.ogg",["audio/ogg",damaged]],
  ["assets/audio/voice/root/v99992.ogg",["audio/ogg",voice,"no-store"]],
  ["assets/audio/voice/root/p99997-2-1111111111111111.bin",["application/octet-stream",Buffer.concat([header,voice,damaged])]],
  ["assets/bgs/bak/b999999.png",["image/png","damaged image"]],
  ["data/scripts/root/9999.txt",["text/plain","unverified script"]],
]);

let sample;
const server=await preview({
  configFile:false,build:{outDir:"dist"},preview:{host:"127.0.0.1",port:0,open:false},
  plugins:[{name:"first-visit",configurePreviewServer(server){
    server.middlewares.use((req,res,next)=>{
      const {gate,log,shift}=sample;
      const path=req.url.slice(1).split("?")[0];
      const date=delta=>new Date(Number(build)+shift+delta).toUTCString();
      const record={path};
      log.push(record);
      res.on("finish",()=>{record.status=res.statusCode;});
      if (sample.pretty && path==="index.html")
        return res.writeHead(308,{Location:"/","Cache-Control":"no-cache"}).end();
      if (path==="sw.js") return gate.then(()=>{
        if (sourceWorker) res.writeHead(200,{"Content-Type":"text/javascript"}).end(worker);
        else next();
      });
      const faulty=negatives.get(path);
      if (faulty || path==="data/manifest.json") {
        const [type,data,policy]=faulty??["application/json",manifest];
        res.writeHead(200,{"Content-Type":type,"Content-Length":Buffer.byteLength(data),
          "Cache-Control":policy==="no-store" ? "no-store" : "no-cache",
          "Date":date(policy==="old" ? -60000 : 20000),"Last-Modified":date(0)});
        res.end(data);
        return;
      }
      if (path.startsWith("assets/")) res.setHeader("Date",date(10000));
      next();
    });
  }}],
});
const home="http://127.0.0.1:"+server.httpServer.address().port+"/";
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync)});
async function testPrettyURL(legacy) {
  // Pages redirects /index.html to /. An install-time redirected Response
  // cannot be used as-is for a browser navigation with redirect: manual.
  const log=[];
  sample={gate:Promise.resolve(),log,shift:0,pretty:true};
  const context=await browser.newContext({reducedMotion:"reduce"});
  context.setDefaultTimeout(8500);
  try {
    const online=await context.newPage();
    await online.goto(home+"index.html");
    assert.equal(online.url(),home);
    assert(log.some(r=>r.path==="index.html" && r.status===308));
    const menu=page=>page.getByRole("button",{name:"新游戏",exact:true});
    await menu(online).waitFor();
    await online.waitForFunction(()=>navigator.serviceWorker.controller?.state==="activated");
    await menu(online).click();
    const playing=page=>page.waitForFunction(()=>window.__wa2?.scene==="1001" &&
      !!(window.__wa2.movie || window.__wa2.line));
    await playing(online);
    await online.waitForFunction(async()=>!!await caches.match("data/scenario/1001.json",{ignoreSearch:true}) &&
      !!await caches.match("data/scripts/root/1001.txt",{ignoreSearch:true}));
    const shell=await online.evaluate(async legacy=>{
      const name=(await caches.keys()).find(n=>n.endsWith(":shell"));
      const cache=await caches.open(name);
      // A previous worker saved the redirected response verbatim. Recreate
      // that entry without replacing any other file in the release cache.
      if (legacy) await cache.put("index.html",await fetch("index.html",{cache:"reload"}));
      const r=await cache.match("index.html");
      return r && {url:r.url,status:r.status,redirected:r.redirected};
    },legacy);
    await context.setOffline(true);
    await online.close();
    const offline=await context.newPage();
    const result=await offline.goto(home).catch(error=>{
      throw new Error("Offline navigation failed after 308. Cached shell "+JSON.stringify(shell),{cause:error});
    });
    assert.equal(result.status(),200);
    assert(result.fromServiceWorker());
    assert.equal(shell.redirected,legacy,"Unexpected stored redirect state");
    assert.equal(offline.url(),home);
    await menu(offline).click();
    await playing(offline);
    console.log("Pages 308: fresh tab reopened / offline and entered 1001 ("+
      (legacy?"legacy redirected":"new")+" shell)");
  } finally {
    await context.close();
  }
}
async function test(shift) {
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const log=[];
  sample={gate,log,shift};
  const page=await browser.newPage({reducedMotion:"reduce"});
  const errors=[];
  page.on("requestfailed",request=>{
    if (request.url()===home+mask) errors.push("Failed CSS mask: "+request.failure()?.errorText);
  });
  page.setDefaultTimeout(8500);
  page.on("pageerror",error=>errors.push(error.message));
  const playing=async()=>{
    await page.waitForFunction(()=>window.__wa2?.scene==="2003" && !!window.__wa2.line);
    await page.keyboard.press("Shift");
    await page.waitForFunction(()=>["bgm","se0","voice0"].every(key=>
      window.__wa2.audioState.active.some(c=>c.key===key && c.scheduled===(key==="bgm"?2:1))));
  };
  const checkMask=async()=>{
    await page.waitForFunction(()=>{
      const plate=document.querySelector(".dialogue .window-plate");
      return plate && getComputedStyle(plate,"::before").backgroundImage.startsWith("url(");
    });
    const source=await page.locator(".dialogue .window-plate").evaluate(plate=>{
      const bg=getComputedStyle(plate,"::before").backgroundImage;
      return getComputedStyle(plate).maskImage.includes(bg) && /^url\("(.+)"\)$/.exec(bg)?.[1];
    });
    assert(source && (source===home+mask || source.startsWith("blob:"+new URL(home).origin)),source);
    if (source.startsWith("blob:")) {
      const digest=await page.evaluate(async url=>{
        const bytes=await (await fetch(url)).arrayBuffer();
        return [...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(v=>v.toString(16).padStart(2,"0")).join("");
      },source);
      assert.equal(digest,hash(read(mask)));
    }
  };
  try {
    await page.goto(home+"#scene=2003");
    await playing();
    await checkMask();
    await page.evaluate(async urls=>{
      for(const path of urls) await (await fetch(path)).arrayBuffer();
    },[...negatives.keys()]);
    await page.waitForTimeout(550);
    assert.equal(await page.evaluate(()=>!!navigator.serviceWorker.controller),false);
    const key=/^assets\/(?:bgs\/(?:ic_)?bak\/b100700\.(?:png|webp)|audio\/(?:voice|bgm|se)\/root\/.+)$/;
    const used=new Set(log.filter(r=>r.status===200 && key.test(r.path) &&
      !negatives.has(r.path)).map(r=>r.path));
    assert([...used].some(path=>path.includes("b100700")));
    assert([...used].some(path=>path.includes("/voice/")));
    used.add(mask);
    release();
    await page.waitForFunction(()=>navigator.serviceWorker.controller?.state==="activated");
    const end=Date.now()+5000;
    while (!await page.evaluate(async()=>!!await caches.match("data/scenario/2003.json",{ignoreSearch:true}) &&
      !!await caches.match("data/scripts/root/2003.txt",{ignoreSearch:true}))) {
      if (Date.now()>end) throw new Error("Initial scene did not reach CacheStorage");
      await page.waitForTimeout(30);
    }
    for (const path of [...used,"data/scenario/2003.json","data/scripts/root/2003.txt"])
      assert.equal(log.filter(r=>r.path===path && r.status===200).length,1,path+" duplicated");
    await page.context().setOffline(true);
    await page.reload();
    await playing();
    await checkMask();
    for(const path of used) {
      const digest=await page.evaluate(async path=>{
        const response=await fetch(path);
        const bytes=await response.arrayBuffer();
        const result=await crypto.subtle.digest("SHA-256",bytes);
        return [...new Uint8Array(result)].map(v=>v.toString(16).padStart(2,"0")).join("");
      },path);
      assert.equal(digest,hash(read(path)),path);
    }
    for (const path of negatives.keys())
      assert.equal(await page.evaluate(async path=>fetch(path).then(r=>r.ok,()=>false),path),false,path);
    assert.deepEqual(errors,[]);
    console.log("Offline 2003: first visit, three audio channels, "+used.size+
      " identical media, no duplicate body, stale/damaged entries rejected, server skew "+shift+" ms");
  } finally {
    release();
    await page.context().close();
  }
}
try {
  await testPrettyURL(false);
  await testPrettyURL(true);
  await test(0);
  await test(-5*60*1000);
  await test(5*60*1000);
} finally {
  await browser.close();
  await server.close();
}
