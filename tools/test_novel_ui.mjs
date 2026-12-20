import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { cleanText } from "../src/engine/text.ts";
import { newRoute } from "../src/engine/flow.ts";

const base=process.env.BASE??"http://localhost:4174/";
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium"].find(existsSync)});
try{
 const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,reducedMotion:"reduce"});
 p.setDefaultTimeout(6500);
 const errors=[];
 p.on("pageerror",e=>errors.push(e.message));
 const save=()=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
 const rendered=()=>p.locator(".dialogue-body").textContent();
 const wait=n=>p.waitForFunction(n=>window.__wa2?.paragraph===n && !!window.__wa2.line,n);
 const parts=readFileSync("public/data/scripts/root/5000.txt","utf8").split(",")[4].split("\\k");
 const advance=async n=>{
   await p.keyboard.press("Space");
   await wait(n);
   assert.equal((await rendered()).trim(),cleanText(parts.slice(0,n+1).join("")));
   const s=await save();
   assert.equal(s.paragraph,n);
   assert.equal(s.label,cleanText(parts[n]).slice(0,48));
 };
 await p.goto(base+"#scene=5000");
 await p.locator(".novel-page .dialogue.revealed").waitFor();
 assert.equal((await rendered()).trim(),cleanText(parts[0]));
 assert(!(await p.locator("body").textContent()).includes(cleanText(parts[1])));
 await p.touchscreen.tap(140,440);
 await wait(1);
 await advance(2);
 const point=await save();
 assert.equal(point.history.length,2);
 assert.equal(point.history[1].text,cleanText(parts[1]));
 await p.reload();
 await wait(2);
 assert.equal((await rendered()).trim(),cleanText(parts.slice(0,3).join("")));
 await advance(3);
 await p.keyboard.press("b");
 await p.locator(".rewind").nth(1).click();
 await wait(2);
 assert.equal((await save()).history.length,2);
 await p.keyboard.press("s");
 await wait(3);
 await p.waitForTimeout(350);
 assert.equal((await save()).paragraph,3);
 assert.equal(await p.locator(".topbar button[aria-pressed=true]").count(),0);
 await p.locator(".toast").waitFor({state:"detached"});
 for(const [width,height] of [[1366,768],[568,320],[320,568],[390,844]]){
   await p.setViewportSize({width,height});
   await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
   const dims=await p.locator(".dialogue-body").evaluate(el=>{
     const box=el.getBoundingClientRect();
     const anchor=el.querySelector(".current-fragment").getClientRects()[0];
     return {ok:anchor.top>=box.top-2 && anchor.top<box.bottom && el.scrollWidth<=el.clientWidth+1,
        top:box.top,bottom:box.bottom,anchor:anchor.top};
   });
   assert(dims.ok,JSON.stringify({width,height,...dims}));
   if(process.env.SHOTS) await p.screenshot({path:process.env.SHOTS+"/novel-"+width+".png"});
 }
 const ops=JSON.parse(readFileSync("public/data/scenario/1002.json")).ops;
 const idx=ops.findIndex(o=>o.t==="line" && o.token===396);
 await p.goto(base+"?new-test");
 const blob={scene:"1002",idx,cursor:{kind:"line",token:396},route:newRoute(),sprites:{},bg:null,filter:null,at:"",label:"",scope:"root"};
 await p.evaluate(b=>localStorage.setItem("wa2.save.auto",JSON.stringify(b)),blob);
 await p.goto(base+"?continue");
 await p.getByRole("button",{name:/自动档/}).click();
 await p.locator(".dialogue.revealed").waitFor();
 await p.keyboard.press("Space");
 await p.waitForFunction(()=>JSON.parse(localStorage.getItem("wa2.save.auto")).cursor.token===397);
 const s=readFileSync("public/data/scripts/root/1002.txt","utf8").split(",");
 assert.equal(await rendered(),cleanText(s[396]+s[397]));
 // 5000/14 is split into 3 stops in the patch, but only 2 in the original.
 const novel=JSON.parse(readFileSync("public/data/scenario/5000.json")).ops;
 const pc=novel.findIndex(o=>o.t==="line" && o.token===14);
 async function openPaper(lang,paragraph) {
   await p.goto(base+"?title=1");
   const snap={...blob,scene:"5000",scope:lang==="cn"?"root":"root_jp",
     idx:pc,cursor:{kind:"line",token:14},paragraph};
   await p.evaluate(({lang,snap})=>{
     localStorage.setItem("wa2.save.auto",JSON.stringify(snap));
     localStorage.setItem("wa2.settings",JSON.stringify({lang,textSpeed:48}));
   },{lang,snap});
   await p.goto(base+"?paper="+lang+paragraph);
   await p.getByRole("button",{name:/自动档/}).tap();
   await wait(paragraph);
   await p.locator(".novel-page .dialogue.revealed").waitFor();
   assert.equal((await save()).idx,pc);
 }
 await openPaper("cn",1);
 await p.keyboard.press("Space");
 await wait(2);
 await openPaper("jp",1);
 await p.keyboard.press("s");
 await p.locator(".toast").filter({hasText:"未读剧情已保护"}).waitFor();
 assert.equal((await save()).idx,pc);
 await p.keyboard.press("Space");
 await p.waitForFunction(pc=>window.__wa2?.idx!==pc && !!window.__wa2.line,pc);
 await openPaper("cn",2);
 await p.keyboard.press("s");
 await p.waitForFunction(pc=>window.__wa2?.idx!==pc && !!window.__wa2.line,pc);
 console.log("5000 bilingual restore protects the unread half and skips only after both halves");
 assert.deepEqual(errors,[]);
 console.log("Novel click stops, refresh, history, skip, rotation and split dialogue verified");
}finally{await browser.close()}
