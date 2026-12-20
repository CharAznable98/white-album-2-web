// Exercise a real multi-screen novel passage without changing the user's saves.
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {chromium,firefox} from "playwright-core";
import {newRoute} from "../src/engine/flow.ts";
import {previewFast} from "./preview_fast.mjs";

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const token=14, scene="5000";
const idx=JSON.parse(readFileSync("public/data/scenario/5000.json","utf8")).ops
  .findIndex(op=>op.t==="line" && op.token===token);
assert(idx>=0);
const chrome=process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync);

async function exercise(browser,windowStyle) {
  const mobile=browser.browserType()===chromium;
  const p=await browser.newPage({hasTouch:true,isMobile:mobile,reducedMotion:"reduce",
    viewport:{width:320,height:568},locale:"zh-CN",serviceWorkers:"block"});
  p.setDefaultTimeout(8000);
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await p.goto(base);
  await p.evaluate(({blob,windowStyle})=>{
    localStorage.setItem("wa2.settings",JSON.stringify({windowStyle,textSize:150,lineSpacing:150,autoDelay:700}));
    localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
  },{windowStyle,blob:{scene,idx,paragraph:0,scope:"root",cursor:{kind:"line",token},
    route:newRoute(),sprites:{},bg:null,filter:null,at:"",label:""}});
  await p.reload();
  await p.getByRole("button",{name:/自动档/}).tap();
  const body=p.locator(".novel-page .dialogue.revealed .dialogue-body");
  await body.waitFor();
  const settle=()=>p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  const inspect=()=>body.evaluate(el=>{
    const text=el.querySelector(".current-fragment").firstChild;
    const view=el.getBoundingClientRect(), range=document.createRange(), visible=[];
    for(let i=0;i<text.length;i++) {
      range.setStart(text,i);
      range.setEnd(text,i+1);
      const r=range.getBoundingClientRect();
      if(r.width && r.top>=view.top-1 && r.bottom<=view.bottom+1) visible.push(i);
    }
    return {idx:window.__wa2.idx,paragraph:window.__wa2.paragraph,top:el.scrollTop,visible,
      more:el.parentElement.classList.contains("has-more"),length:text.length};
  });
  async function rotate(w,h,state) {
    await p.setViewportSize({width:w,height:h});
    await settle();
    const after=await inspect();
    assert.equal(after.idx,idx);
    assert.equal(after.paragraph,state.paragraph);
    assert(after.visible.includes(state.visible[0]),JSON.stringify({w,h,state,after}));
  }

  for(let i=0;i<3;i++) await body.tap();
  await settle();
  const mid=await inspect();
  assert(mid.more && mid.visible[0]>40);
  for(const [w,h] of [[568,320],[390,844],[844,390],[320,568]]) await rotate(w,h,mid);
  assert(Math.abs((await inspect()).top-mid.top)<=2);

  if(mobile) {
    const session=await p.context().newCDPSession(p);
    const r=await body.boundingBox();
    const send=(type,dy)=>session.send("Input.dispatchTouchEvent",{type,touchPoints:
      dy===undefined?[]:[{x:r.x+r.width/2,y:r.y+r.height-20-dy}]});
    await send("touchStart",0);
    for(const dy of [30,75,120,165]) await send("touchMove",dy);
    await p.waitForTimeout(150); // Hold still before release to avoid a fling.
    await send("touchEnd");
    await session.detach();
    await settle();
    const drag=await inspect();
    assert(drag.top>mid.top+70 && drag.more && drag.paragraph===0);
    await rotate(568,320,drag);
    await rotate(320,568,drag);
  }
  const initial=await inspect();
  const auto=p.locator(".topbar").getByRole("button",{name:"自动",exact:true});
  await auto.tap();
  await p.waitForFunction(top=>document.querySelector(".dialogue-body").scrollTop>top,initial.top);
  await auto.tap();
  const last=await inspect();
  assert(last.idx===idx && last.paragraph===0);
  for(let i=0;i<8 && (await inspect()).more;i++) await body.tap();
  const end=await inspect();
  assert(!end.more && end.visible.at(-1)===end.length-1 && end.paragraph===0);
  await body.tap();
  await p.waitForFunction(()=>window.__wa2.paragraph===1);
  assert.equal((await inspect()).visible[0],0,"new paragraph must start at its own first character");
  assert.deepEqual(errors,[]);
  await p.close();
  console.log(browser.browserType().name(),windowStyle,"rotation, paging and paragraph entry passed");
}

try {
  for(const engine of [chromium,firefox]) {
    const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
    try {
      for(const style of ["modern","classic"]) await exercise(browser,style);
    } finally { await browser.close(); }
  }
} finally { await server?.close(); }
