// Keep the history header reachable and let a reader browse during replay.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";
import {previewFast} from "./preview_fast.mjs";

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const chrome=process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync);

async function check(engine,browser) {
  const p=await browser.newPage({hasTouch:true,isMobile:engine!==firefox,reducedMotion:"reduce",
    serviceWorkers:"block",locale:"zh-CN",viewport:{width:390,height:844}});
  p.setDefaultTimeout(9000);
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await p.goto(new URL("#scene=2003",base).href);
  await p.waitForSelector(".dialogue.revealed");
  for(let i=0;i<15;i++) {
    const previous=await p.evaluate(()=>window.__wa2.idx);
    await p.keyboard.press("Space");
    await p.waitForFunction(idx=>window.__wa2.idx!==idx,previous);
    await p.waitForSelector(".dialogue.revealed");
  }
  const [first,second]=await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")).history);
  await p.keyboard.press("b");
  const panel=p.locator(".history-panel"), body=panel.locator(".history-body");
  const rows=panel.locator(".history-line"), options=panel.locator(".history-options");
  const close=panel.getByRole("button",{name:"关闭",exact:true});
  const queue=panel.getByRole("button",{name:"连续重听",exact:true});
  const stop=panel.getByRole("button",{name:"停止重听",exact:true});
  const settle=()=>p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  const resize=async(width,height)=>{
    await p.setViewportSize({width,height});
    await settle();
  };
  const top=()=>body.evaluate(el=>el.scrollTop);
  const center=async row=>{
    await row.evaluate(el=>el.scrollIntoView({block:"center"}));
    await settle();
  };
  const reachable=el=>el.evaluate(node=>{
    const r=node.getBoundingClientRect();
    return r.width>=44 && r.height>=44 && r.top>=0 && r.bottom<=innerHeight &&
      node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  });
  await panel.waitFor();
  assert.equal(await rows.count(),16);
  // Close is a sibling of the scrolling area and has initial focus.
  for (const [w,h] of [[390,844],[844,390],[1366,768]]) {
    await resize(w,h);
    const position=()=>body.evaluate(el=>{
      const list=el.querySelector(".backlog");
      const pane=getComputedStyle(list).overflowY==="visible"?el:list;
      return [pane.scrollTop,pane.scrollHeight-pane.clientHeight];
    });
    await p.keyboard.press("PageDown");
    await settle();
    const [down,range]=await position();
    assert(range>0 && down>0,"PageDown inaccessible on entry at "+w);
    await p.keyboard.press("PageUp");
    await settle();
    assert((await position())[0]<=1,"PageUp did not return to top");
  }
  await resize(390,844);
  await center(rows.last());
  assert(await reachable(close),"centering the last voiced line scrolled the stage");
  assert.equal(await p.locator(".stage").evaluate(el=>el.scrollTop),0);
  for(const [w,h] of [[844,390],[320,568],[568,320]]) {
    await resize(w,h);
    await center(rows.nth(10));
    const mark=await top();
    assert(mark>100);
    assert(await reachable(options),"no direct search shortcut at "+w);
    assert.equal(await options.innerText(),"查找");
    await options.tap();
    const field=panel.getByRole("searchbox");
    await settle();
    assert(await reachable(field) && await field.evaluate(el=>el===document.activeElement));
    assert.equal(await options.innerText(),"收起");
    await options.tap();
    await settle();
    assert(Math.abs(await top()-mark)<=1,"touch search lost scroll position at "+w);
    await p.keyboard.press("Control+f");
    await settle();
    assert(await reachable(field) && await reachable(options));
    await options.tap();
    await settle();
    assert(Math.abs(await top()-mark)<=1,"keyboard search lost scroll position at "+w);
    assert(await reachable(close));
  }
  for(const [w,h] of [[390,196],[320,160],[196,422]]) {
    await resize(w,h);
    await center(rows.nth(7));
    const mark=await top();
    assert(mark>100);
    await options.tap();
    await settle();
    assert.equal(await top(),0);
    await options.tap();
    await settle();
    assert(Math.abs(await top()-mark)<=1,"lost reading position on search dismissal "+w);
    await options.tap();
    await center(rows.nth(11));
    await options.tap();
    await settle();
    assert(await top()>mark+100,"discarded intentional scrolling while search was open");
    assert(await reachable(close));
  }
  // Filtering invalidates the unfiltered bookmark. A partially scrolled
  // toolbar must not hide the beginning of the first matching line.
  await resize(320,160);
  await p.keyboard.press("Control+f");
  await panel.getByRole("searchbox").fill(first.speaker);
  await body.evaluate(el=>el.scrollTop=40);
  await options.tap();
  await settle();
  assert.equal(await top(),0);
  await options.tap();
  await panel.getByRole("searchbox").fill("");
  await options.tap();
  await resize(320,568);
  const audio=await queue.isEnabled();
  if(engine===chromium) assert(audio);
  if(audio) {
    await queue.tap();
    await p.waitForFunction(v=>window.__wa2.audioState.active.some(
      c=>c.key==="voice0" && c.url===v && c.scheduled>0),first.voice);
    if(engine===chromium) {
      const session=await p.context().newCDPSession(p);
      const send=(type,y)=>session.send("Input.dispatchTouchEvent",{type,touchPoints:y?[{x:160,y}]:[]});
      await send("touchStart",450);
      for(const y of [410,320,230,140]) await send("touchMove",y);
      await p.waitForTimeout(160);
      await send("touchEnd");
      await settle();
      await session.detach();
      const mark=await top();
      assert(mark>180);
      await p.waitForFunction(v=>window.__wa2.voice===v,second.voice,{timeout:20000});
      await settle();
      assert(Math.abs(await top()-mark)<=1,"the next voice overrode a touch scroll");
    }
    for(const [w,h] of [[320,568],[844,390],[390,196],[320,160],[196,422]]) {
      await resize(w,h);
      await center(rows.nth(9));
      assert(await reachable(stop),"stop is unreachable "+w);
      assert(await reachable(close),"close is unreachable "+w);
    }
    await stop.tap();
    await p.waitForFunction(()=>!window.__wa2.audioState.active.some(c=>c.key==="voice0"));
    assert.equal(await rows.locator("[aria-pressed=true]").count(),0);
  }
  await close.tap();
  await panel.waitFor({state:"detached"});
  assert.deepEqual(errors,[]);
  console.log(engine.name(),"history search and portrait header passed",
    audio?"with replay controls":"(no Web Audio)");
}

try {
  for(const engine of [chromium,firefox,webkit]) {
    const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
    try {await check(engine,browser);} finally {await browser.close();}
  }
} finally {await server?.close();}
