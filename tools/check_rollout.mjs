// Direct traffic only. Report stale but playable pages separately from
// failed starts during propagation. verify_live covers the active worker.
import {chromium,firefox,webkit} from "playwright-core";
import {readFileSync,existsSync} from "node:fs";
import {setTimeout as sleep} from "node:timers/promises";
import assert from "node:assert/strict";

const base=new URL(process.env.BASE??"https://white-album-2-web.pages.dev/");
const build=JSON.parse(readFileSync("dist/data/manifest.json","utf8")).build;
assert(/^\d{13}$/.test(build));
const executablePath=process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome","/usr/bin/chromium","/usr/bin/google-chrome"
].find(existsSync);

async function visit(browser) {
  const start=Date.now(),engine=browser.browserType().name();
  const page=await browser.newPage({serviceWorkers:"block",locale:"zh-CN",
    viewport:{width:390,height:844},hasTouch:true,isMobile:engine!=="firefox"});
  const faults=[],shell=[];
  page.on("response",r=>{
    const url=new URL(r.url());
    if (r.status()>=400) faults.push([url.pathname,r.status()]);
    if (r.request().isNavigationRequest()) shell.push([r.status(),r.headers()["cf-ray"]]);
  });
  page.on("pageerror",e=>faults.push(e.message));
  try {
    await page.goto(base.href,{waitUntil:"commit",timeout:15000});
    await page.locator(".title-item").first().waitFor({timeout:18000});
    const actual=await page.locator('meta[name="wa2-build"]').getAttribute("content");
    console.log(engine,actual,actual===build?"current":"previous",Date.now()-start,"ms",shell,faults);
    return actual===build && !faults.length && shell.length===1 && shell[0][0]===200;
  } catch(error) {
    console.error(engine,"startup failed",error.message.split("\n")[0],shell,faults);
    return false;
  } finally { await page.context().close(); }
}

const results=await Promise.all([chromium,firefox,webkit].map(async engine=>{
  const browser=await engine.launch(engine===chromium?{executablePath}:{});
  try {
    let stable=0;
    for (let i=0;i<10;i++) {
      if (i) await sleep(5000);
      stable=await visit(browser)?stable+1:0;
      if (stable===2) return true;
    }
    return false;
  } finally { await browser.close(); }
}));
assert(results.every(Boolean),"The production build did not stabilize in every browser");
