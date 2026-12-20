// Serve only an existing production build. Faults apply to this ephemeral
// loopback server, never to live requests. No interception of browser caching.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import { existsSync,readFileSync } from "node:fs";
import { chromium,firefox,webkit } from "playwright-core";
import { preview } from "vite";
import { newRoute } from "../src/engine/flow.ts";

const read=path=>readFileSync("dist/"+path);
const manifest="data/manifest.json";
const catalog=JSON.parse(read(manifest));
const releasePath=build=>"data/manifest-"+build+".json";
const release=releasePath(catalog.build);
const html=read("index.html").toString();
const entry=ext=>html.match(new RegExp('(?:src|href)="/?(assets/[^"]+\\.'+ext+')"'))[1];
const js=entry("js"),css=entry("css");
const sri=bytes=>"sha256-"+createHash("sha256").update(bytes).digest("base64");
for (const path of [js,css]) assert(html.includes('integrity="'+sri(read(path))+'"'),"Missing entry hash "+path);
const preloadAt=html.indexOf("data-wa2-catalog=");
assert(html.indexOf('charset="UTF-8"')>=0 && preloadAt>html.indexOf('charset="UTF-8"') &&
  preloadAt<html.indexOf(css),"Catalog is blocked by the stylesheet");
assert.equal(html.match(/name="wa2-build" content="(\d+)"/)?.[1],catalog.build);
// Model a previous deployment at the same origin, including the version
// compiled into the old JS. The current catalog must be wrong for that JS.
const previous=String(Number(catalog.build)-1);
const oldJs="assets/index-oldBuild.js";
const oldScript=read(js).toString().replaceAll(catalog.build,previous);
const oldShell=html.replaceAll(catalog.build,previous).replaceAll(js,oldJs)
  .replace(sri(read(js)),sri(oldScript));
assert(oldScript.includes(previous));
const types={[js]:"text/javascript",[css]:"text/css",[manifest]:"application/json",
  [release]:"application/json","favicon.png":"image/png"};
let fault,calls;
const server=await preview({
  configFile:false,build:{outDir:"dist"},preview:{host:"127.0.0.1",port:0,open:false},
  plugins:[{name:"boot-failures",configurePreviewServer(server){
    server.middlewares.use((req,res,next)=>{
      const path=req.url.split("?")[0].slice(1);
      const via=req.headers.referer?.includes("/sw.js?") ? "sw" : "page";
      const query=new URL(req.url,"http://localhost").searchParams;
      const attempt=calls.push({path,via,query});
      const send=(status,body,type="text/plain",policy="no-store")=>{
        calls[attempt-1].status=status;
        res.writeHead(status,{"Content-Type":type,"Cache-Control":policy}).end(body);
      };
      const result=fault(path,via,query);
      calls[attempt-1].injected=result;
      if (path==="sw.js" && query.get("v")===previous)
        return send(200,"self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()))","text/javascript");
      if (path==="sw.js" && process.argv.includes("--source-worker") && !result)
        return send(200,readFileSync("public/sw.js"),"application/javascript");
      if (path==="legacy.html") return send(200,"<!doctype html><title>Controller setup</title>","text/html");
      // Emulate an older, still-active controller that knows only the
      // canonical catalog URL. Keep the real new worker's installation intact.
      if (path==="legacy.js") return send(200,`
        self.addEventListener("fetch",event=>{
          if(new URL(event.request.url).pathname==="/data/manifest.json")
            event.respondWith(new Response(null,{status:502,headers:{"X-WA2-Release-Mismatch":"1"}}));
        });`,"text/javascript");
      if (result==="mismatch") {
        res.setHeader("X-WA2-Release-Mismatch","1");
        return send(502,"");
      }
      if (result==="stall") {
        const call=calls[attempt-1];
        res.writeHead(200,{"Content-Type":path==="index.html"?"text/html":types[path],"Cache-Control":"no-store"});
        res.write(read(path).subarray(0,128));
        const timeout=setTimeout(()=>res.destroy(),30000);
        res.once("close",()=>{clearTimeout(timeout);call.closed=true;});
        return;
      }
      if (result==="slow") return setTimeout(()=>{
        calls[attempt-1].catalogStarted=count(manifest,"page")>0;
        send(200,read(path),types[path]);
      },1600);
      if (result==="immutable") return send(200,read(path),types[path],"public,max-age=86400,immutable");
      if (result==="empty") return send(200,"",types[path]);
      if (result==="truncated") return send(200,read(path).subarray(0,1800),types[path]);
      if (result==="repair") return send(200,read(path),types[path],"no-cache");
      if (result==="offline") return send(503,"unavailable");
      if (result==="html") return send(200,html,"text/html");
      if (result==="previous") return send(200,oldShell,"text/html");
      if (result==="older") return send(200,oldShell.replaceAll(previous,String(Number(previous)-1)),"text/html");
      if (result==="old-script") return send(200,oldScript,"text/javascript");
      if (result==="bad") return send(200,"{","application/json");
      if (result==="wrong") return send(200,JSON.stringify({...catalog,build:previous}),"application/json");
      // A successful page fetch must not mask an install fault in this test.
      if (Object.hasOwn(types,path)) return send(200,read(path),types[path]);
      next();
    });
  }}],
});
const home="http://127.0.0.1:"+server.httpServer.address().port+"/";
let browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync)});
const count=(path,via)=>calls.filter(r=>r.path===path && (!via || r.via===via)).length;
const fallbackPaths=()=>calls.filter(r=>r.via==="page" && /^data\/manifest-.*\.json$/.test(r.path))
  .map(r=>r.path);
const installs=()=>count("sw.js");
const once=(key,source,kind="offline")=>(path,via)=>
  path===key && via===source && count(key,source)===1 ? kind : undefined;
async function run(label,inject,verify,workers="allow",target=home,storageState) {
  const page=await browser.newPage({serviceWorkers:["legacy","upgrade"].includes(workers)?"allow":workers,reducedMotion:"reduce",storageState});
  page.setDefaultTimeout(7000);
  const errors=[];
  page.on("pageerror",err=>{
    // WebKit reports the intentionally injected HTML module as pageerror.
    // Only that exact first response is expected. A genuine JS error fails.
    if (browser.browserType()===webkit && calls.some(r=>r.path===js && r.injected==="html") &&
        err.message==="'text/html' is not a valid JavaScript MIME type for module script '"+home+js+"'.") return;
    if (browser.browserType()===webkit && err.message==="Cannot load script due to integrity mismatch" &&
        calls.some(r=>r.path===js && ["empty","truncated","old-script","html"].includes(r.injected))) return;
    errors.push(err.message);
  });
  fault=inject;
  calls=[];
  try {
    if (workers==="upgrade") {
      await page.goto(home+"legacy.html");
      await page.evaluate(async id=>{
        await navigator.serviceWorker.register("sw.js?v="+id);
        await navigator.serviceWorker.ready;
      },previous);
      await page.waitForFunction(()=>navigator.serviceWorker.controller?.state==="activated");
    }
    if (workers==="legacy") {
      await page.goto(home+"legacy.html");
      await page.evaluate(async()=>{
        await navigator.serviceWorker.register("legacy.js");
        await navigator.serviceWorker.ready;
      });
    }
    await page.addInitScript(()=>{
      window.bootMounts=0;
      new MutationObserver(entries=>{
        for (const entry of entries) if (entry.target.id==="root")
          for (const node of entry.addedNodes) if (node.classList?.contains("app")) window.bootMounts++;
      }).observe(document,{childList:true,subtree:true});
    });
    const controlled=workers==="legacy" && page.waitForResponse(home+manifest+"?v="+catalog.build);
    await page.goto(target,{waitUntil:"domcontentloaded"});
    if (controlled) {
      const response=await controlled;
      assert(response.fromServiceWorker());
      assert.equal(response.status(),502);
      assert.equal(await response.headerValue("X-WA2-Release-Mismatch"),"1");
    }
    await verify(page);
    assert.deepEqual(errors,[]);
    console.log(label,{installs:installs(),pageManifest:count(manifest,"page")});
  } finally { await page.context().close(); }
}
const ready=async page=>{
  await page.waitForFunction(()=>navigator.serviceWorker.controller?.state==="activated" &&
    !!document.querySelector(".title-item"));
  assert(await page.evaluate(async paths=>{
    const name=(await caches.keys()).find(key=>key.endsWith(":shell"));
    if (!name) return false;
    const cache=await caches.open(name);
    return (await Promise.all(paths.map(path=>cache.match(path)))).every(item=>item?.ok);
  },[js,css,"index.html",manifest]));
};
const styled=async (page,key,total)=>{
  await page.waitForFunction(()=>{
    const item=document.querySelector(".title-wrap .title-item");
    return item && getComputedStyle(item).display==="grid" && item.getBoundingClientRect().height>=44;
  });
  assert.equal(count(key,"page"),total,key);
  assert.equal(count(key===js?css:js,"page"),1);
  assert.equal(count(manifest,"page"),1,"The application and initial request must share one catalog transfer");
  assert.deepEqual(fallbackPaths(),[],"A matching catalog must not trigger a fallback");
  assert(await page.evaluate(()=>!document.querySelector("script[data-wa2-catalog]")?.firstRead));
  assert.equal(documents().length,1,"Unexpected reload of the entry document");
  assert.equal(await page.evaluate(()=>window.bootMounts),1,"The game must mount exactly once");
  assert.equal(await page.locator("#root > .app").count(),1);
  assert(!await page.locator("button#retry-entry").isVisible());
};
const documents=()=>calls.filter(c=>c.via==="page" && !c.path && !c.query.has("wa2-probe"));
async function catalogCheck(mode) {
  const legacy=mode==="legacy";
  const target=home+"?source=resume#scene=5000";
  await run("Current HTML with "+mode+" catalog",(path,via)=>{
    if (via==="page" && path===manifest && !legacy) return mode;
  },async page=>{
    await page.waitForFunction(()=>window.__wa2?.scene==="5000" && !!window.__wa2.line);
    assert.equal(await page.evaluate(()=>window.bootMounts),1);
    assert.equal(page.url(),target.split("#")[0]);
    assert.equal(documents().length,1,"A usable build-specific catalog should avoid reloading");
    assert.equal(calls.filter(r=>r.query.has("wa2-probe")).length,0);
    assert.equal(count(manifest,"page"),legacy?0:1);
    assert.deepEqual(fallbackPaths(),[release]);
    assert.equal(calls.find(r=>r.path===release && r.via==="page").status,200);
  },legacy?"legacy":"block",target);
}
async function releaseCheck(mode) {
  const staleJS=mode!=="catalog";
  const renewed=["catalog","missing","lagging-probe","lagging-page"].includes(mode);
  const staleRefresh=mode==="stuck" || mode==="lagging-page";
  const target=home+"?source=%E8%BF%9B%E5%BA%A6&tab=a%2Bb#scene=5000";
  const save=JSON.stringify({scene:"2019",scope:"root",idx:17,route:newRoute(),
    sprites:{},bg:null,filter:null,at:"2026-12-17",label:"存档保留"});
  const slots=["wa2.save.3","wa2.save.quick"].map(name=>({name,value:save}));
  const storageState={cookies:[],origins:[{origin:new URL(home).origin,localStorage:slots}]};
  await run("Stale release "+mode,(path,via,query)=>{
    if (via!=="page") return;
    if (path===oldJs) return staleJS?"offline":"old-script";
    if (path===releasePath(previous)) return "offline";
    if (path) return;
    if (query.has("wa2-probe")) {
      if (mode==="lagging-probe" && !query.has("attempt")) return "previous";
      return mode==="unchanged"?"previous":mode==="older"?"older":"html";
    }
    if (staleRefresh && query.get("wa2-refresh")===catalog.build) return "previous";
    return renewed && query.has("wa2-refresh")?"html":"previous";
  },async page=>{
    if (renewed) {
      await page.locator('meta[name="wa2-build"][content="'+catalog.build+'"]').waitFor({state:"attached"});
      await page.waitForFunction(()=>window.__wa2?.scene==="5000" && !!window.__wa2.line);
      assert.equal(await page.evaluate(()=>window.bootMounts),1);
      assert.equal(count(js,"page"),1);
      assert.equal(count(manifest,"page"),staleRefresh?3:2);
      assert(!await page.locator("#retry-entry").isVisible());
    } else {
      await page.locator("#retry-entry").waitFor();
      // A CDN may advertise a new release but still serve the old entry
      // after replace(). Allow the second failure to reach its manual UI.
      if (mode==="stuck") {
        await page.waitForFunction(build=>performance.getEntriesByType("navigation")[0].name.includes("wa2-refresh="+build+".2"),catalog.build);
        await page.locator("#retry-entry").waitFor();
      }
      await page.waitForTimeout(mode==="unchanged" || mode==="stuck"?3100:1200);
      assert(await page.locator("#retry-entry").isVisible());
      assert.equal(count(js,"page"),0);
    }
    const docs=documents(),probes=calls.filter(c=>c.query.has("wa2-probe"));
    assert.deepEqual(fallbackPaths(),staleJS?[]:[releasePath(previous)]);
    if (!staleJS) assert(calls.findIndex(c=>c.path===releasePath(previous))<calls.indexOf(probes[0]));
    assert.equal(docs.length,staleRefresh?3:renewed?2:1,"Unexpected navigation count");
    assert.equal(probes.length,staleRefresh || mode==="lagging-probe" || mode==="unchanged"?2:1);
    if (probes.length>1) assert.equal(probes[1].query.get("attempt"),"2");
    assert.equal(probes[0].path,"");
    assert.equal(probes[0].query.get("wa2-probe"),previous);
    if (docs.length>=2) assert.equal(docs[1].query.get("wa2-refresh"),catalog.build);
    if (docs.length===3) assert.equal(docs[2].query.get("wa2-refresh"),catalog.build+".2");
    const oldAttempts=calls.filter(c=>c.path===oldJs && c.via==="page");
    assert.deepEqual(oldAttempts.map(c=>c.query.get("wa2-entry")),
      mode==="stuck"?[null,"1",null,"1",null,"1"]:staleRefresh?[null,"1",null,"1"]:staleJS?[null,"1"]:[null]);
    assert(oldAttempts.every(c=>c.status===(staleJS?503:200)));
    assert.equal(page.url(),renewed?target.split("#")[0]:target);
    assert.deepEqual(await page.evaluate(slots=>slots.map(s=>localStorage.getItem(s.name)),slots),[save,save]);
  },"block",target,storageState);
}
async function entryWorkerChecks() {
  // MIME alone cannot distinguish stale scripts or partial downloads.
  // A corrupt first response must not be the one used offline.
  for (const path of [js,css]) {
    await run("Reject corrupt install response "+path,once(path,"sw","truncated"),async page=>{
      await ready(page);
      assert.equal(count(path,"sw"),2);
      await page.context().setOffline(true);
      await page.reload();
      await ready(page);
      assert.equal(await page.evaluate(()=>window.bootMounts),1);
    });
    await run("Repair cached entry "+path,key=>key===path?"repair":undefined,async page=>{
      await ready(page);
      const name=await page.evaluate(async ({path,type})=>{
        const shell=(await caches.keys()).find(name=>name.endsWith(":shell"));
        const cache=await caches.open(shell);
        await cache.put(path,new Response("",{headers:{"Content-Type":type}}));
        return shell;
      },{path,type:types[path]});
      const before=count(path);
      await page.reload();
      await ready(page);
      const repaired=async()=>page.evaluate(async ({path,name,expected})=>{
        const hit=await caches.match(path,{cacheName:name});
        const digest=await crypto.subtle.digest("SHA-256",await hit.arrayBuffer());
        return "sha256-"+btoa(String.fromCharCode(...new Uint8Array(digest)))===expected;
      },{name,path,expected:sri(read(path))});
      const end=Date.now()+5000;
      while (!await repaired()) {
        assert(Date.now()<end,"The damaged shell was not repaired");
        await page.waitForTimeout(30);
      }
      assert.equal(count(path),before+1);
      assert(!calls.some(r=>r.query.has("wa2-entry")));
      await page.context().setOffline(true);
      await page.reload();
      await ready(page);
    });
  }
}
async function rollingInstall() {
  // Both catalog endpoints lag the new shell, and registration is disabled.
  // The second attempt must recover the deep link without a document reload.
  const target=home+"?from=upgrade#scene=5000";
  await run("Both catalog routes delayed",(path,via)=>{
    if(via==="page" && (path===manifest || path===release) && count(path,via)===1) return "wrong";
  },async page=>{
    await page.getByRole("button",{name:"刷新页面"}).waitFor();
    await page.waitForFunction(()=>window.__wa2?.scene==="5000" && !!window.__wa2.line);
    assert.equal(count(manifest,"page"),2);
    assert.deepEqual(fallbackPaths(),[release]);
    assert.equal(documents().length,1);
    assert.equal(page.url(),target.split("#")[0]);
    assert.equal(await page.evaluate(()=>window.bootMounts),1);
  },"block",target);
  const shellAttempts=()=>calls.filter(c=>c.path==="index.html" || c.query.has("wa2-shell"));
  await run("Stale unversioned shell, offline reopen",(path,via,q)=>{
    if (path==="index.html") return "previous";
    if (q.has("wa2-shell")) return "html";
  },async page=>{
    await ready(page);
    assert.equal(installs(),1);
    assert.deepEqual(shellAttempts().map(c=>c.query.get("wa2-shell")),[null,catalog.build]);
    assert.equal(await page.evaluate(()=>window.bootMounts),1);
    await page.context().setOffline(true);
    await page.reload();
    await ready(page);
    assert.equal(page.url(),home);
  });
  await run("Reuse signed application files on upgrade",path=>path===js || path===css?"immutable":undefined,
    async page=>{
      const deadline=Date.now()+7000;
      while(!await page.evaluate(async id=>{
        const reg=await navigator.serviceWorker.getRegistration();
        return reg?.waiting?.state==="installed" && reg.waiting.scriptURL.endsWith("?v="+id) &&
          !!await caches.match("index.html",{cacheName:"wa2-web:"+location.origin+"/:"+id+":shell"});
      },catalog.build)){
        assert(Date.now()<deadline,"The signed application was not staged");
        await page.waitForTimeout(50);
      }
      for(const path of [js,css]){
        const hash=await page.evaluate(async({id,path})=>{
          const hit=await caches.match(path,{cacheName:"wa2-web:"+location.origin+"/:"+id+":shell"});
          if (!hit) throw Error(JSON.stringify({id,path,keys:await caches.keys(),paths:(await (await caches.open("wa2-web:"+location.origin+"/:"+id+":shell")).keys()).map(r=>r.url)}));
          return "sha256-"+btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256",await hit.arrayBuffer()))));
        },{id:catalog.build,path});
        assert.equal(hash,sri(read(path)));
        // HTTP cache partitioning differs across engines. The shell must
        // always be signed, even on engines requiring a second transfer.
        if(browser.browserType()===chromium)assert.equal(count(path),1,"Duplicate transfer "+path);
      }
    },"upgrade");
  await run("Upgrade with an active old tab and two stale shell responses",(path,via,q)=>{
    if(path==="index.html" || q.has("wa2-shell")) return shellAttempts().length<=2?"previous":"html";
  },async page=>{
    await page.waitForSelector(".title-item");
    const deadline=Date.now()+6800;
    while(!await page.evaluate(async id=>{
      const reg=await navigator.serviceWorker.getRegistration();
      return !!reg?.waiting?.scriptURL.endsWith("?v="+id) && reg.waiting.state==="installed" &&
        !!await caches.match("index.html",{cacheName:"wa2-web:"+location.origin+"/:"+id+":shell"});
    },catalog.build)) {
      assert(Date.now()<deadline,"Previous worker prevented upgrade recovery");
      await page.waitForTimeout(80);
    }
    assert.equal(await page.evaluate(()=>window.bootMounts),1);
    assert.equal(await page.evaluate(()=>navigator.serviceWorker.controller.scriptURL),home+"sw.js?v="+previous);
    assert.equal(shellAttempts().length,3);
    assert(await page.evaluate(async id=>!!await caches.match("index.html",
      {cacheName:"wa2-web:"+location.origin+"/:"+id+":shell"}),catalog.build));
    assert.equal(documents().filter(c=>!c.query.has("wa2-shell")).length,1);
  },"upgrade");
}

async function interruptedUpgrade(stalled){
  const target=home+"#scene=2003";
  const shellCalls=()=>calls.filter(c=>c.path==="index.html" || c.query.has("wa2-shell"));
  const label=stalled?"Stalled worker response body "+stalled:"Four stale shells across two installers";
  await run(label,(path,via,q)=>{
    if(stalled) {
      if(path===stalled && (path==="index.html" || via==="sw") && !calls.some(c=>c.injected==="stall"))return "stall";
    } else if((path==="index.html" || q.has("wa2-shell")) && shellCalls().length<=4) return "previous";
  },async page=>{
    await page.waitForFunction(()=>window.__wa2?.scene==="2003" && !!window.__wa2.line);
    await page.locator(".dialogue.revealed").waitFor();
    await page.keyboard.press("q");
    await page.waitForFunction(()=>!!localStorage.getItem("wa2.save.quick"));
    const quick=await page.evaluate(()=>localStorage.getItem("wa2.save.quick"));
    const start=Date.now();
    while(!await page.evaluate(async id=>{
      const reg=await navigator.serviceWorker.getRegistration();
      return reg?.waiting?.state==="installed" && reg.waiting.scriptURL.endsWith("?v="+id);
    },catalog.build)){
      assert(Date.now()-start<(stalled?19500:11000),label+" failed, shell requests "+shellCalls().length);
      await page.waitForTimeout(100);
    }
    assert.equal(await page.evaluate(()=>navigator.serviceWorker.controller.scriptURL),home+"sw.js?v="+previous);
    assert.equal(await page.evaluate(()=>window.bootMounts),1);
    assert.equal(await page.evaluate(()=>localStorage.getItem("wa2.save.quick")),quick);
    assert.equal(shellCalls().length,stalled?2:5);
    if(stalled)assert(calls.find(c=>c.injected==="stall")?.closed);
    const pc=await page.evaluate(()=>window.__wa2.idx);
    await page.keyboard.press("Enter");
    await page.waitForFunction(pc=>window.__wa2.idx!==pc && !!window.__wa2.line,pc);
    console.log("Upgrade recovered after",Date.now()-start,"ms");
  },"upgrade",target);
}

async function workerChecks() {
  await rollingInstall();
  await entryWorkerChecks();
  await catalogCheck("legacy");
  await run("Stale catalog at install, then offline reopen",path=>path===manifest?"wrong":undefined,
    async page=>{
      await ready(page);
      assert.deepEqual(fallbackPaths(),[release]);
      assert.equal(count(release,"sw"),1);
      assert.equal(await page.evaluate(async path=>(await (await caches.match(path)).json()).build,manifest),
        catalog.build);
      await page.context().setOffline(true);
      await page.reload();
      await ready(page);
      assert.deepEqual(fallbackPaths(),[release]);
      assert.equal(count(release,"sw"),1);
    });
  await run("Optional metadata outage",(path,via)=>
    via==="sw" && ["app.webmanifest","favicon.png"].includes(path) ? "offline" : undefined,async page=>{
    await ready(page);
    assert.equal(installs(),1);
    assert.equal(count(release),0);
    assert(calls.some(r=>r.path==="app.webmanifest" && r.status===503));
    await page.context().setOffline(true);
    await page.reload();
    await ready(page);
  });
  for(const path of ["sw.js",manifest,js,css]) {
    await run("First install outage "+path,once(path,path==="sw.js"?"page":"sw"),async page=>{
      await ready(page);
      assert.equal(installs(),2);
      assert(calls.some(r=>r.path===path && r.status===503));
    });
  }
  for(const kind of ["bad","offline"])
    await run("Page catalog "+kind,once(manifest,"page",kind),ready);
  await run("Different release cannot auto-resume",(path,via)=>
    via==="page" && (path===manifest || path===release)?"wrong":undefined,async page=>{
    await page.waitForFunction(()=>navigator.serviceWorker.controller?.state==="activated");
    await page.waitForTimeout(1300);
    await page.getByRole("button",{name:"刷新页面"}).waitFor();
    assert.equal(count(manifest,"page"),1);
    assert.deepEqual(fallbackPaths(),[release]);
    assert.equal(calls.filter(r=>r.query.has("wa2-probe")).length,1);
    assert.equal(documents().length,1);
  });
  await run("Required script cannot be HTML",(path,via)=>path===js && via==="sw"?"html":undefined,async page=>{
    await page.waitForSelector(".title-item");
    await page.waitForTimeout(1800);
    assert.equal(installs(),2);
    for (let i=0;i<2;i++) {
      await page.context().setOffline(true);
      await page.context().setOffline(false);
      await page.waitForTimeout(500);
      assert.equal(installs(),3);
    }
    assert(await page.evaluate(async()=>!navigator.serviceWorker.controller &&
      !(await caches.keys()).some(key=>key.endsWith(":shell"))));
  });
  await run("Bounded retry and manual recovery",(path,via)=>
    path===manifest && via==="page" && count(path,via)<=2 ? "offline" : undefined,async page=>{
    await page.getByRole("button",{name:"重试"}).waitFor();
    await page.waitForTimeout(2200);
    assert.equal(count(manifest,"page"),2);
    await page.getByRole("button",{name:"重试"}).click();
    await page.waitForSelector(".title-item");
    assert.equal(count(manifest,"page"),3);
  },"block");
}
try {
  const releaseOnly=process.argv.includes("--release-only");
  const rollingOnly=process.argv.includes("--rolling-only");
  const recovery=process.argv.find(arg=>arg.startsWith("--upgrade-recovery="))?.split("=")[1];
  if (!releaseOnly && !rollingOnly && !recovery) await workerChecks();
  for (const engine of process.argv.includes("--all-engines") ? [chromium,firefox,webkit] : [chromium]) {
    if (engine!==chromium) {
      await browser.close();
      browser=await engine.launch();
      if (!releaseOnly && !rollingOnly && !recovery) await entryWorkerChecks();
    }
    if(recovery){
      await interruptedUpgrade(({html:"index.html",js,manifest})[recovery]);
      continue;
    }
    if(rollingOnly) {
      console.log("Rollout checks in",engine.name());
      await rollingInstall();
      continue;
    }
    console.log("Page entry checks in",engine.name());
    if (!releaseOnly) await entryChecks();
    for (const mode of ["wrong","mismatch"]) await catalogCheck(mode);
    for (const mode of ["missing","catalog","unchanged","older","lagging-probe","lagging-page","stuck"]) await releaseCheck(mode);
  }
} finally {
  await browser.close();
  await server.close();
}

async function entryChecks() {
  for (const key of [js,css]) for(const kind of ["offline","html","empty","truncated",...(key===js?["old-script"]:[])]) {
    await run("Page entry "+key+" "+kind,once(key,"page",kind),
      page=>styled(page,key,2),"block");
  }
  await run("Slow valid stylesheet",once(css,"page","slow"),async page=>{
    await styled(page,css,1);
    assert(calls.find(r=>r.injected==="slow").catalogStarted,"The stylesheet delayed the initial catalog");
    await page.waitForTimeout(700);
    assert.equal(count(css,"page"),1);
  },"block");
  await run("Manual entry retry without reload",(path,via)=>
    path===js && via==="page" && count(js,via)<=2 ? "offline" : undefined,async page=>{
    const button=page.locator("button#retry-entry");
    await button.waitFor();
    assert.equal(count(js,"page"),2);
    await button.click();
    await styled(page,js,3);
  },"block");
}
