// Real browser layout with an isolated long text log and two rewind points.
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";
import {newRoute} from "../src/engine/flow.ts";
import {previewFast} from "./preview_fast.mjs";

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const chrome=process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync);
const scene="5000",token=14;
const idx=JSON.parse(readFileSync("public/data/scenario/5000.json","utf8")).ops
  .findIndex(op=>op.t==="line" && op.token===token);
const history=Array.from({length:195},(_,i)=>({speaker:i%2?"旅人":"路人",
  text:"记录 "+i+" "+"从早到晚，缓缓穿行在长街两侧的屋檐下。".repeat(i===100?38:3+i%3)}));

async function exercise(browser) {
  const engine=browser.browserType();
  const p=await browser.newPage({hasTouch:true,isMobile:engine!==firefox,reducedMotion:"reduce",
    serviceWorkers:"block",locale:"zh-CN",viewport:{width:390,height:844}});
  p.setDefaultTimeout(7000);
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await p.goto(base);
  await p.evaluate(blob=>{
    localStorage.setItem("wa2.settings",JSON.stringify({textSize:150,lineSpacing:150}));
    localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
  },{scene,idx,scope:"root",cursor:{kind:"line",token},route:newRoute(),history,
    sprites:{},bg:null,filter:null,at:"",label:""});
  await p.reload();
  await p.getByRole("button",{name:/自动档/}).tap();
  const body=p.locator(".dialogue.revealed .dialogue-body");
  await body.waitFor();
  for(let i=0;i<10;i++){
    await body.tap();
    if(await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")).paragraph===1)) break;
  }
  await p.waitForFunction(()=>window.__wa2.paragraph===1);
  await p.getByRole("button",{name:"阅读历史"}).tap();
  const panel=p.locator(".history-panel");
  const rows=panel.locator(".history-line");
  const target=rows.locator("p").filter({hasText:"记录 100 "});
  await target.waitFor();
  assert.equal(await rows.count(),197);
  const settle=()=>p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(done)))));
  const resize=async(width,height)=>{
    await p.setViewportSize({width,height});
    await settle();
  };
  const visible=()=>target.evaluate(el=>{
    const list=el.closest(".backlog");
    const pane=getComputedStyle(list).overflowY==="visible"?list.parentElement:list;
    const r=pane.getBoundingClientRect();
    const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    if(!el.contains(hit)) return [];
    const text=el.lastChild,range=document.createRange(),shown=[];
    for(let i=0;i<text.length;i++){
      range.setStart(text,i);
      range.setEnd(text,i+1);
      const glyph=range.getBoundingClientRect();
      if(glyph.top>=r.top-1 && glyph.bottom<=r.bottom+1) shown.push(i);
    }
    return shown;
  });
  const center=async()=>{
    await target.evaluate(el=>el.scrollIntoView({block:"center"}));
    await settle();
    const shown=await visible();
    assert(shown.length>20);
    return shown[Math.floor(shown.length/2)];
  };
  for(const [w,h] of [[390,844],[320,568]]) {
    await resize(w,h);
    const mark=await center();
    await resize(h,w);
    assert((await visible()).includes(mark),"rotating lost the center glyph at "+w);
    await resize(w,h);
    assert((await visible()).includes(mark),"rotating back lost the center glyph at "+w);
  }
  const hit=el=>el.evaluate(node=>{
    const r=node.getBoundingClientRect();
    return document.activeElement===node && node.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
  });
  const search=panel.getByRole("searchbox");
  await resize(390,844);
  await p.keyboard.press("Control+f");
  await resize(390,196);
  assert(await hit(search),"the compact toolbar must retain keyboard focus");
  await search.fill("记录 100");
  assert.equal(await rows.count(),1);
  await p.keyboard.press("Enter");
  assert(await target.evaluate(el=>el===document.activeElement));
  await resize(320,568);
  await p.keyboard.press("/");
  await search.fill("");
  await p.keyboard.press("Enter");
  await p.keyboard.press("End");
  assert(await rows.last().locator("p").evaluate(el=>el===document.activeElement));
  await p.keyboard.press("Home");
  assert(await rows.first().locator("p").evaluate(el=>el===document.activeElement));
  if(engine===chromium){
    const session=await p.context().newCDPSession(p);
    const send=(type,x,y)=>session.send("Input.dispatchTouchEvent",{type,touchPoints:x?[{x,y}]:[]});
    const mark=await center();
    await send("touchStart",170,420);
    for(const y of [380,310,235,160]) await send("touchMove",170,y);
    await p.waitForTimeout(160);
    await send("touchEnd");
    await settle();
    const after=await visible();
    const moved=after[Math.floor(after.length/2)];
    assert(moved>mark+15,"native drag must move through the long entry");
    await resize(568,320);
    assert((await visible()).includes(moved),"lost the dragged text after rotation");
    await resize(320,568);
    const rewind=panel.locator(".rewind").nth(1);
    await rewind.scrollIntoViewIfNeeded();
    const rect=await rewind.boundingBox();
    await send("touchStart",rect.x+rect.width/2,rect.y+rect.height/2);
    await p.waitForTimeout(740);
    await send("touchEnd");
    await settle();
    assert(await panel.isVisible(),"holding the rewind control must not activate it");
    assert.equal(await p.evaluate(()=>window.__wa2.paragraph),1);
    await session.detach();
  }
  await panel.locator(".rewind").nth(1).tap();
  await panel.waitFor({state:"detached"});
  await p.waitForFunction(i=>window.__wa2.idx===i && window.__wa2.paragraph===0,idx);
  assert.deepEqual(errors,[]);
  console.log(engine.name(),"197 history entries, rotation, keyboard focus and touch rewind passed");
}
try {
  for(const engine of [chromium,firefox,webkit]) {
    const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
    try {await exercise(browser);} finally {await browser.close();}
  }
} finally { await server?.close(); }
