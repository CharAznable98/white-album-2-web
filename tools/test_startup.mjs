import {chromium} from "playwright-core";
import {existsSync} from "node:fs";
import assert from "node:assert/strict";
const exe=process.env.CHROME||["C:/Program Files/Google/Chrome/Application/chrome.exe","C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const browser=await chromium.launch({executablePath:exe});
try {
 const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,reducedMotion:"reduce"});
 const errors=[],requests=[];
 p.on("pageerror",e=>errors.push(e.message));
 p.on("request",r=>{if(r.url().includes(".mp4"))requests.push(r.url())});
 const button=name=>p.getByRole("button",{name,exact:true});
 const film=p.locator(".startup video");
 const logo=button("播放启动影片");
 p.setDefaultTimeout(6000);
 await p.goto(process.env.BASE??"http://localhost:4174/");
 await logo.waitFor();
 assert.deepEqual(requests,[]);
 for(const [width,height] of [[320,568],[390,844],[844,390],[768,1024],[1366,768]]){
  await p.setViewportSize({width,height});
  assert(await p.evaluate(()=>[...document.querySelectorAll(".title-logo,.startup-link,.title-wrap .menu button")].every(el=>{
   const r=el.getBoundingClientRect();
   return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight;
  })),width+"x"+height);
 }
 await logo.focus();
 await p.keyboard.press("Enter");
 await film.waitFor();
 assert.match(await film.getAttribute("src"),/mv000\.mp4$/);
 await p.waitForFunction(()=>document.querySelector(".startup video").currentTime>.1);
 await p.locator(".startup button[aria-pressed]").click();
 await film.evaluate(v=>v.currentTime=11.55);
 await p.locator(".startup-credits").waitFor();
 await p.keyboard.press("Escape");
 await film.waitFor({state:"detached"});
 assert(await logo.evaluate(el=>el===document.activeElement));
 await p.waitForFunction(()=>!history.state?.__wa2Back);
 await p.reload();
 await film.waitFor();
 await p.locator(".startup button[aria-pressed]").click();
 await button("返回标题").click();
 await p.waitForFunction(()=>!history.state?.__wa2Back);
 await p.reload();
 await logo.waitFor();
 assert.equal(await film.count(),0);
 await button("新游戏").click();
 await p.waitForSelector(".videohole video",{state:"attached"});
 assert.match(await p.locator(".videohole video").getAttribute("src"),/mv010\.mp4$/);
 assert.deepEqual(errors,[]);
 console.log("Optional startup movie, credits, focus and original new game opening verified");
} finally { await browser.close(); }
