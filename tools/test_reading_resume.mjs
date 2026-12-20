// Real novel saves in a temporary browser context, using a passage that spans
// six screens at the largest settings. Verify glyphs as well as cursor data.
import assert from "node:assert/strict";
import {existsSync, readFileSync} from "node:fs";
import {chromium, firefox} from "playwright-core";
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
assert(idx>0);

async function exercise(browser) {
  const mobile=browser.browserType()===chromium;
  const p=await browser.newPage({viewport:{width:320,height:568},serviceWorkers:"block",
    locale:"zh-CN",hasTouch:true,isMobile:mobile,reducedMotion:"reduce"});
  p.setDefaultTimeout(6500);
  const errors=[];
  p.on("pageerror",error=>errors.push(error.message));
  const tap=(name,inPanel=p)=>inPanel.getByRole("button",{name,exact:true}).last().tap();
  const body=p.locator(".novel-page .dialogue.revealed .dialogue-body");
  const save=(slot="auto")=>p.evaluate(k=>JSON.parse(localStorage.getItem("wa2.save."+k)),slot);
  const settle=()=>p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  const inspect=async()=>{
    await body.waitFor();
    await settle();
    return body.evaluate(el=>{
      const range=document.createRange(), view=el.getBoundingClientRect();
      const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
      let total=0,first=-1,last=-1;
      for(let node=walk.nextNode();node;node=walk.nextNode()){
        for(let i=0;i<node.length;i++,total++){
          range.setStart(node,i);
          range.setEnd(node,i+1);
          const r=range.getBoundingClientRect();
          if(!r.width || r.top<view.top-1 || r.bottom>view.bottom+1) continue;
          if(first<0) first=total;
          last=total;
        }
      }
      return {first,last,total,paragraph:window.__wa2.paragraph,idx:window.__wa2.idx,
        more:el.parentElement.classList.contains("has-more")};
    });
  };
  const menu=async(slot,action)=>{
    await tap("菜单");
    await tap(action+"档");
    await tap(action,p.locator('[data-slot="'+slot+'"]'));
    if(action==="存") { await tap("关闭"); await tap("继续"); }
    await p.locator(".menu-overlay").waitFor({state:"detached"});
    await p.waitForFunction(()=>!history.state?.__wa2Back);
  };
  const checkEnd=async()=>{
    const end=await inspect();
    assert.equal(end.idx,idx);
    assert.equal(end.paragraph,0);
    assert.equal(end.last,end.total-1);
    assert(!end.more);
    assert.equal((await save()).readOffset,end.total);
    return end;
  };
  await p.goto(base);
  await p.evaluate(({blob,style})=>{
    localStorage.setItem("wa2.settings",JSON.stringify({textSize:150,lineSpacing:150,windowStyle:style}));
    localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
  },{style:mobile?"classic":"modern",blob:{scene,idx,scope:"root",cursor:{kind:"line",token},
    route:newRoute(),sprites:{},bg:null,filter:null,at:"",label:""}});
  await p.reload();
  await p.getByRole("button",{name:/自动档/}).tap();
  assert.equal((await inspect()).first,0);
  for(let i=0;i<3;i++) await body.tap();
  const mid=await inspect();
  assert(mid.first>40 && mid.more);
  assert.equal((await save()).readOffset,mid.first);
  await menu(0,"存");
  assert.equal((await save(0)).readOffset,mid.first);
  await tap("阅读历史");
  await tap("关闭",p.locator(".history-panel"));
  assert.deepEqual(await inspect(),mid);

  // Native scrolling should update the automatic save without changing slots.
  await body.evaluate(el=>el.scrollTop+=parseFloat(getComputedStyle(el).lineHeight));
  const scrolled=await inspect();
  assert(scrolled.first>mid.first);
  await p.waitForFunction(offset=>JSON.parse(localStorage.getItem("wa2.save.auto")).readOffset===offset,scrolled.first);
  assert.equal((await save(0)).readOffset,mid.first);
  await p.reload();
  assert.deepEqual(await inspect(),scrolled);

  // Load the old manual slot after reflow. Its first visible glyph may
  // move within a wider row but must stay in the viewport.
  await p.setViewportSize({width:568,height:320});
  await menu(0,"读");
  await p.waitForFunction(offset=>JSON.parse(localStorage.getItem("wa2.save.auto")).readOffset===offset,mid.first);
  const rotated=await inspect();
  assert(rotated.first<=mid.first && rotated.last>=mid.first);
  await p.setViewportSize({width:320,height:568});
  assert.deepEqual(await inspect(),mid);
  for(let i=0;i<8 && (await inspect()).more;i++) await body.tap();
  const end=await checkEnd();
  await tap("菜单");
  await tap("设定");
  const settings=p.getByRole("dialog",{name:"设定"});
  const size=settings.getByRole("slider",{name:"阅读字号"});
  await size.press("Home");
  await checkEnd();
  await size.press("End");
  await tap("关闭",settings);
  await tap("继续");
  assert.deepEqual(await checkEnd(),end);
  await menu(1,"存");
  assert.equal((await save(1)).readOffset,end.total);
  await p.reload();
  assert.deepEqual(await checkEnd(),end);
  await body.tap();
  await p.waitForFunction(()=>window.__wa2.paragraph===1);
  const next=await save();
  assert.equal(next.readOffset,undefined);
  assert.equal(next.history.at(-1).stop.readOffset,end.total);
  await p.reload();
  await body.waitFor();
  await tap("阅读历史");
  await p.locator(".history-panel .rewind").nth(1).tap();
  await p.waitForFunction(()=>window.__wa2.paragraph===0);
  assert.deepEqual(await checkEnd(),end);

  // Starting from the title exercises persistent auto storage independently
  // of the tab reload path. A resumed passage should not start typing again.
  await p.emulateMedia({reducedMotion:"no-preference"});
  await p.goto(base+"?resume="+browser.browserType().name());
  await p.getByRole("button",{name:/自动档/}).tap();
  await p.waitForFunction(i=>window.__wa2?.idx===i && !!window.__wa2?.line,idx);
  await settle();
  assert.equal(await p.evaluate(()=>window.__wa2.reveal===window.__wa2.textLen),true);
  await checkEnd();
  await body.tap();
  await p.waitForFunction(()=>window.__wa2.paragraph===1);
  await menu(1,"读");
  await p.waitForFunction(()=>window.__wa2.paragraph===0);
  await checkEnd();

  // This token has three Chinese stops but two Japanese stops. A switch
  // must not overwrite either language's current paragraph or text offset.
  await p.emulateMedia({reducedMotion:"reduce"});
  const language=async scope=>{
    await tap("菜单");
    await tap("设定");
    await tap(scope==="root"?"中文":"日本語",settings);
    await p.waitForFunction(s=>JSON.parse(localStorage.getItem("wa2.save.auto")).scope===s,scope);
    await tap("关闭",settings);
    await tap("继续");
    await p.waitForFunction(()=>!history.state?.__wa2Back);
    return inspect();
  };
  const finish=async()=>{
    for(let i=0;i<10 && (await inspect()).more;i++) await body.tap();
    const state=await inspect();
    assert.equal(state.more,false);
    return state;
  };
  assert.equal((await language("root_jp")).paragraph,0);
  assert.equal((await save()).readOffset,undefined);
  await body.tap();
  assert((await save()).readOffset>0);
  assert.deepEqual(await language("root"),end);
  await body.tap();
  await p.waitForFunction(()=>window.__wa2.paragraph===1);
  assert.equal((await language("root_jp")).paragraph,1,"advancing must forget the old Japanese stop");
  assert.equal((await save()).readOffset,undefined);
  assert.equal((await language("root")).paragraph,1);
  await finish();
  await body.tap();
  await p.waitForFunction(()=>window.__wa2.paragraph===2);
  const cn=await finish();
  assert.equal(cn.paragraph,2);
  assert.equal((await save()).readOffset,cn.total);
  await menu(2,"存");
  assert.equal((await language("root_jp")).paragraph,1);
  assert.equal((await save()).readOffset,undefined);
  await body.tap();
  const jp=await inspect(), mark=await save();
  assert(jp.more && mark.readOffset>0 && mark.readOffset!==cn.total);
  assert.deepEqual(await language("root"),cn);
  assert.equal((await save()).readOffset,cn.total);
  assert.deepEqual(await language("root_jp"),jp);
  await p.reload();
  assert.deepEqual(await inspect(),jp);
  const loaded=await save();
  assert.equal(loaded.scope,"root_jp");
  assert.equal(loaded.readOffset,mark.readOffset);
  assert.equal(loaded.history.length,mark.history.length);
  assert.equal((await save(1)).readOffset,end.total);
  // A Chinese slot opened in Japanese must replace the previous Japanese
  // offset while keeping the original Chinese stop available for return.
  await menu(2,"读");
  await p.waitForFunction(at=>JSON.parse(localStorage.getItem("wa2.save.auto")).at!==at,loaded.at);
  assert.equal((await save()).readOffset,undefined);
  assert.deepEqual(await language("root"),cn);
  assert.equal((await save()).readOffset,cn.total);
  assert.deepEqual(errors,[]);
  await p.close();
  console.log(browser.browserType().name(),"novel mid-page, bottom, slots, auto, reload, rewind, reflow and language switches passed");
}
try {
  for(const engine of [chromium,firefox]){
    const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
    try{await exercise(browser);} finally {await browser.close();}
  }
} finally {await server?.close();}
