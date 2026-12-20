// Start before deploying a newer dist. Opens a fresh local-only player.
// No access to the logged-in browser, and no automatic deploy or cloud save.
import {chromium} from "playwright-core";
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";

const base=new URL(process.env.BASE??"https://white-album-2-web.pages.dev/");
const wanted=JSON.parse(readFileSync("dist/data/manifest.json")).build;
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync)});
const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,reducedMotion:"reduce"});
context.setDefaultTimeout(20000);
const version=p=>p.locator('meta[name="wa2-build"]').getAttribute("content");
const active=(p,id)=>p.waitForFunction(id=>navigator.serviceWorker.controller?.state==="activated" &&
  navigator.serviceWorker.controller.scriptURL.endsWith("?v="+id),id);
const quick=p=>p.evaluate(()=>localStorage.getItem("wa2.save.quick"));
const first=p=>p.waitForFunction(()=>window.__wa2?.scene==="2003" && window.__wa2.idx===15 && !!window.__wa2.line);
async function until(test,ms,delay) {
  const end=Date.now()+ms;
  while(!await test()) {
    assert(Date.now()<end,"Timeout waiting for "+test);
    await new Promise(resolve=>setTimeout(resolve,delay));
  }
}
try {
  const old=await context.newPage();
  await old.goto(new URL("#scene=2003",base).href,{waitUntil:"domcontentloaded"});
  const original=await version(old);
  assert(/^\d{13}$/.test(original) && original<wanted,"Run before the next production release");
  await active(old,original);
  await first(old);
  await old.locator(".dialogue.revealed").waitFor();
  await old.keyboard.press("q");
  await old.waitForFunction(()=>!!localStorage.getItem("wa2.save.quick"));
  const stop=await quick(old);
  assert.equal(JSON.parse(stop).idx,15);
  console.log("READY",original,"quick save retained, waiting for",wanted);
  const start=Date.now();
  let hits=0;
  await until(async()=>{
    const response=await context.request.get(base.href,{headers:{"Cache-Control":"no-cache"},timeout:8000}).catch(()=>null);
    if(!response){hits=0;return false;}
    const matches=response.ok() && (await response.text()).includes('name="wa2-build" content="'+wanted+'"');
    await response.dispose();
    hits=matches?hits+1:0;
    return hits===3;
  },240000,4000);
  console.log("Homepage updated",wanted,"after",Date.now()-start,"ms since test start");
  const next=await context.newPage();
  const installEvents=[];
  context.on("requestfailed",req=>{
    if(req.serviceWorker())installEvents.push([new URL(req.url()).pathname,req.failure()?.errorText]);
  });
  context.on("response",res=>{
    if(res.request().serviceWorker() && res.status()>=400)
      installEvents.push([new URL(res.url()).pathname,res.status()]);
  });
  await next.addInitScript(()=>{
    window.workerEvents=[];
    const track=worker=>{
      if(!worker)return;
      const log=()=>window.workerEvents.push([Math.round(performance.now()),worker.scriptURL,worker.state]);
      worker.addEventListener("statechange",log);
      log();
    };
    void navigator.serviceWorker.getRegistration().then(reg=>{
      if(!reg)return;
      track(reg.installing);
      reg.addEventListener("updatefound",()=>track(reg.installing));
    });
  });
  await until(async()=>{
    await next.goto(base.href,{waitUntil:"domcontentloaded"});
    return await version(next)===wanted;
  },25000,2500);
  await next.locator(".title-item").first().waitFor();
  assert.equal(await version(next),wanted);
  await active(next,original);
  await until(()=>next.evaluate(async id=>{
    const sw=(await navigator.serviceWorker.getRegistration())?.waiting;
    return sw?.state==="installed" && sw.scriptURL.endsWith("?v="+id);
  },wanted),35000,120).catch(async error=>{
    console.error("Worker requests",installEvents,"states",await next.evaluate(()=>window.workerEvents));
    throw error;
  });
  await first(old);
  assert.equal(await version(old),original);
  assert.equal(await quick(next),stop);
  await old.bringToFront();
  await old.keyboard.press("Enter");
  await old.waitForFunction(()=>window.__wa2.idx!==15 && !!window.__wa2.line);
  console.log("Old tab advanced during upgrade, new tab installed without replacing the active controller");
  const worker=context.serviceWorkers().find(w=>w.url().endsWith("?v="+wanted));
  await Promise.all([old.close(),next.close()]);
  await until(async()=>{
    try {
      return await worker.evaluate(id=>self.registration.active?.scriptURL.endsWith("?v="+id) &&
        self.registration.active?.state==="activated",wanted);
    }catch{return !context.serviceWorkers().some(w=>w.url().endsWith("?v="+original));}
  },15000,100);
  await context.setOffline(true);
  const reopened=await context.newPage();
  await reopened.goto(base.href,{waitUntil:"domcontentloaded"});
  await active(reopened,wanted);
  assert.equal(await version(reopened),wanted);
  await reopened.locator(".title-item").first().waitFor();
  assert.equal(await quick(reopened),stop);
  await reopened.goto(new URL("?from=verify#scene=2003",base).href,{waitUntil:"domcontentloaded"});
  await first(reopened);
  await reopened.locator(".dialogue.revealed").waitFor();
  await reopened.keyboard.press("Enter");
  await reopened.waitForFunction(()=>window.__wa2.idx!==15 && !!window.__wa2.line);
  await reopened.keyboard.press("l");
  await first(reopened);
  console.log("Activated new shell, reopened offline, quick save unchanged and scene 2003 resumed");
} finally {await browser.close();}

