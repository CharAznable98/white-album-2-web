// Cold navigation, including the HTML and the application itself. Keep SW
// disabled to ensure a worker fetch cannot bypass the CDP throughput cap.
import {existsSync} from "node:fs";
import assert from "node:assert/strict";
import {chromium} from "playwright-core";

const base=process.env.BASE??"http://localhost:4174/";
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync)});
const rounds=Number(process.env.ROUNDS??1);
async function run(mobile) {
  const c=await browser.newContext({locale:"zh-CN",serviceWorkers:"block",isMobile:mobile,hasTouch:mobile,
    viewport:mobile?{width:390,height:844}:{width:1366,height:768}});
  const p=await c.newPage(),errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  try {
    const cdp=await c.newCDPSession(p);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions",{
      offline:false,latency:100,downloadThroughput:500000,uploadThroughput:125000,connectionType:"cellular3g",
    });
    await p.addInitScript(()=>{
      const marks=window.titleProbe={};
      const at=key=>marks[key]??=Math.round(performance.now());
      document.addEventListener("load",e=>{
        const el=e.target;
        if (el instanceof HTMLImageElement && el.matches(".title-logo")) at("logo");
        if (el instanceof HTMLImageElement && el.matches(".title-bg")) at("full");
      },true);
      const frame=()=>{
        const btn=document.querySelector(".title-item");
        if(btn && +getComputedStyle(btn).opacity>.5) at("menu");
        if(document.querySelectorAll(".title-type").length===6) at("labels");
        if (marks.full && marks.logo && marks.labels && marks.menu) at("ready");
        else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    await p.goto(base,{waitUntil:"domcontentloaded"});
    await p.waitForFunction(()=>window.titleProbe.ready);
    const result=await p.evaluate(()=>{
      const files=performance.getEntriesByType("resource").filter(r=>/\/T0(000(-preview)?|010|100)\.(png|webp)$/.test(r.name));
      const preview=files.find(r=>r.name.includes("preview"));
      return {build:document.querySelector('meta[name="wa2-build"]')?.content,
        ...window.titleProbe,previewEnd:preview?Math.round(preview.responseEnd):null,
        imageBytes:files.reduce((a,r)=>a+r.encodedBodySize,0),requests:files.length};
    });
    assert.deepEqual(errors,[]);
    assert.equal(result.requests,result.previewEnd?4:3);
    assert.equal(await p.locator("#retry-entry:visible").count(),0);
    console.log(mobile?"touch":"desktop",JSON.stringify(result));
    return result;
  } catch(error) {
    console.error(await p.evaluate(()=>({marks:window.titleProbe,text:document.body.innerText.slice(0,90),
      build:document.querySelector('meta[name="wa2-build"]')?.content})));
    throw error;
  } finally {await c.close();}
}
try {
  for (let i=0;i<rounds;i++) {
    if(!process.argv.includes("--mobile"))await run(false);
    if(!process.argv.includes("--desktop"))await run(true);
  }
} finally {await browser.close();}
