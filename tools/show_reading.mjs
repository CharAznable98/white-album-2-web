// Capture the documented examples in an isolated context using normal UI interactions.
import {beforeStop} from "./story_fixture.mjs";
import {mkdirSync} from "node:fs";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
const base=process.env.BASE??"http://localhost:4174/";
const browser=await chromium.launch({executablePath:process.env.CHROME??[
 "C:/Program Files/Google/Chrome/Application/chrome.exe",
 "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium"].find(existsSync)});

const dir=process.env.SHOTS??"tools/shots";
mkdirSync(dir,{recursive:true});
try{
  const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,
    reducedMotion:"reduce",serviceWorkers:"block",locale:"zh-CN"});
  p.setDefaultTimeout(8000);
  const key=s=>p.keyboard.press(s);
  const tap=name=>p.getByRole("button",{name,exact:true}).last().tap();
  const capture=async name=>{
    // Let transient tap feedback and save notifications clear.
    await p.locator(".toast").waitFor({state:"detached"});
    await p.waitForTimeout(300);
    await p.evaluate(()=>document.fonts.ready.then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))));
    await p.screenshot({path:dir+"/"+name+"-"+p.viewportSize().width+".png",animations:"disabled"});
  };
  await p.goto(base+"#scene=2003");
  await p.waitForSelector(".dialogue.revealed");
  for(let i=0;i<6;i++) await key("Space");
  await tap("菜单");
  await capture("menu");
  await tap("存档");
  const row=p.locator('[data-slot="0"]');
  await row.getByRole("button",{name:"存",exact:true}).tap();
  await row.getByRole("button",{name:"备注",exact:true}).tap();
  await p.getByLabel("存档备注").fill("冬日的街道");
  await key("Enter");
  await row.locator(".save-note").waitFor();
  await capture("saves");
  await tap("关闭");
  await tap("历史");
  await p.locator(".history-panel").waitFor();
  await capture("history");
  await p.goto(base);
  await beforeStop(p);
  await key("Space");
  await p.waitForFunction(()=>window.__wa2?.choices===3);
  await p.locator(".story-choices button").nth(2).tap();
  await p.waitForFunction(()=>!!window.__wa2?.line);
  for(let i=0;i<40;i++) {
    if(await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")).cursor.kind==="choice")) break;
    await key("Space");
  }
  await p.waitForFunction(()=>window.__wa2?.choices===2);
  await tap("菜单");
  await tap("路线图");
  await tap("查看全图");
  await p.locator(".chart-node[aria-current]").waitFor();
  await capture("flowchart");
  await p.goto(base+"?window#scene=2003");
  await p.waitForSelector(".dialogue.revealed");
  await tap("菜单");
  await tap("设定");
  await tap("原版");
  await tap("关闭");
  await tap("继续");
  await p.locator(".classic-window .dialogue.revealed").waitFor();
  assert.equal(await p.locator(".dialogue-body").count(),1);
  await p.locator(".story-date").waitFor({state:"detached"});
  for(const [width,height] of [[390,844],[568,320],[844,390],[1280,720]]){
    await p.setViewportSize({width,height});
    await capture("classic");
  }
  await p.evaluate(()=>localStorage.setItem("wa2.settings",JSON.stringify({
    windowStyle:"classic",textSize:150,lineSpacing:150,
  })));
  await p.setViewportSize({width:844,height:390});
  await p.goto(base+"?enlarged#scene=2003");
  await p.waitForSelector(".classic-window .dialogue.revealed");
  for(let i=0;i<6;i++) await key("Space");
  await p.locator(".story-date").waitFor({state:"detached"});
  await capture("classic-large");
  await p.setViewportSize({width:768,height:1024});
  await p.goto(base+"?novel#scene=5000");
  await p.waitForSelector(".novel-page.classic-window .dialogue.revealed");
  await capture("classic-novel");
}finally{await browser.close()}
