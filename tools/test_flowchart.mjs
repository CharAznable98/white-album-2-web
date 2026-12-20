import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, firefox } from "playwright-core";
import { newRoute } from "../src/engine/flow.ts";
import { beforeStop } from "./story_fixture.mjs";
import { previewFast } from "./preview_fast.mjs";

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const errors=[];
const button=(p,name)=>p.getByRole("button",{name,exact:true}).last();
const press=(p,key)=>p.keyboard.press(key);
const open=async p=>{
  await button(p,"路线图").tap();
  await button(p,"查看全图").tap();
  await p.locator(".journey-chart[open]").waitFor();
  assert(await p.locator(".chart-node[aria-current]").evaluate(e=>e===document.activeElement));
};
const page=async browser=>{
  const p=await browser.newPage({hasTouch:true,isMobile:browser.browserType()===chromium,
    viewport:{width:390,height:844},reducedMotion:"reduce",serviceWorkers:"block",locale:"zh-CN"});
  p.setDefaultTimeout(8000);
  p.on("pageerror",e=>errors.push(e.message));
  await p.goto(base);
  return p;
};

async function actualRoute(browser) {
  const p=await page(browser);
  await beforeStop(p);
  await press(p,"Space");
  await p.waitForFunction(()=>window.__wa2?.choices===3);
  const options=await p.evaluate(()=>window.__wa2.options);
  const chart=p.locator(".journey-chart");
  await button(p,"菜单").tap();
  await open(p);
  assert.equal(await chart.locator(".chart-node").count(),1);
  for(const option of options) assert(!(await chart.innerHTML()).includes(option));
  await press(p,"Escape");
  await chart.waitFor({state:"detached"});
  await p.waitForFunction(()=>document.activeElement?.innerText==="查看全图");
  await press(p,"Escape");
  await press(p,"Escape");
  await p.locator(".story-choices button").nth(2).tap();
  await p.waitForFunction(()=>!!window.__wa2?.line);
  // The renderer updates window.__wa2 on the next frame. Stop sending keys
  // as soon as the runner commits the choice, before another key can pick it.
  for(let i=0;i<40;i++) {
    if (await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")).cursor.kind==="choice")) break;
    await press(p,"Space");
  }
  await p.waitForFunction(()=>window.__wa2?.choices===2);
  const unseen=await p.evaluate(()=>window.__wa2.options);
  await button(p,"菜单").tap();
  await open(p);
  const html=await chart.innerHTML();
  assert(html.includes(options[2]));
  for (const option of [options[0],options[1],...unseen]) assert(!html.includes(option));
  assert.equal(await chart.locator("path").count(),1);
  await press(p,"PageUp");
  assert(await chart.locator(".chart-node").first().evaluate(e=>e===document.activeElement));
  await press(p,"Enter");
  await p.waitForFunction(()=>document.activeElement?.classList.contains("journey-focus"));
  assert.equal(await p.evaluate(()=>window.__wa2.choices),2);
  await button(p,"回到此分支").tap();
  await p.waitForFunction(()=>window.__wa2?.choices===3);
  assert.deepEqual(await p.evaluate(()=>window.__wa2.options),options);
  console.log("Real 2019 trail, no hidden choices, modal focus, explicit rewind passed");
}

// Construct a long forest with two real picks per visited node, a missing
// parent, an unchosen predecessor value and a cyclic imported pair.
function forest() {
  const id=n=>n.toString(16).padStart(24,"0");
  const make=(n,parent,value=1)=>{
    const route=newRoute();
    if(parent) route.trail={id:id(parent),value};
    return {id:id(n),picked:[{value:1,text:"甲 "+n},{value:2,text:"乙 "+n}],
      save:{scene:"2019",idx:n,version:1,scope:"root",sprites:{},bg:null,filter:null,route,
        cursor:{kind:"choice",token:n},at:new Date().toISOString(),label:"分支",
        history:[{speaker:null,text:"已到达 "+n}]}};
  };
  const list=[make(1),make(2,1),make(3,1,2),make(4,9999),make(5,1,8),make(6,7),make(7,6)];
  for(let i=8;i<=210;i++) list.push(make(i,i===8?3:i-1));
  return list;
}

async function manyRoutes(browser) {
  const p=await page(browser);
  const nodes=forest();
  await p.evaluate(rows=>localStorage.setItem("wa2.journey.v1",JSON.stringify(rows)),nodes);
  await button(p,"读档").tap();
  await open(p);
  const chart=p.locator(".journey-chart");
  const cards=chart.locator(".chart-node");
  assert.equal(await cards.count(),210);
  assert.equal(await chart.locator("path").count(),206);
  assert.equal(await chart.locator("path.on-path").count(),204);
  const card=n=>cards.filter({has:p.locator("small",{hasText:new RegExp("已到达 "+n+"$")})});
  const x=el=>el.evaluate(e=>e.offsetLeft);
  assert(await x(card(2))<await x(card(1)));
  assert(await x(card(1))<await x(card(3)));
  assert.equal(await card(3).locator("span").innerText(),"乙 1");
  for (const n of [4,5]) assert.equal(await card(n).locator("span").innerText(),"前序未记录");
  await press(p,"0");
  await p.waitForFunction(()=>document.querySelector(".chart-viewport").scrollHeight<1000);
  for(const [width,height] of [[196,422],[240,320],[320,160],[390,196],[320,568],[390,844],[844,390],[1280,720]]) {
    await p.setViewportSize({width,height});
    await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    const issues=await chart.evaluate(dialog=>{
      const errors=[];
      const pane=dialog.querySelector(".chart-viewport");
      if(pane.clientHeight<44 || pane.scrollHeight>pane.clientHeight+1 || pane.scrollWidth>pane.clientWidth+1 ||
          dialog.scrollWidth>dialog.clientWidth+1 || dialog.scrollHeight>dialog.clientHeight+1) {
        errors.push([pane.clientHeight,pane.scrollHeight,pane.clientWidth,pane.scrollWidth,dialog.scrollWidth,dialog.scrollHeight]);
      }
      for(const button of dialog.querySelectorAll("header button:enabled,footer button")) {
        if (!button.getClientRects().length) continue;
        button.scrollIntoView({block:"center",inline:"nearest"});
        const r=button.getBoundingClientRect();
        if (r.width<43.5 || r.height<43.5 || !button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))
          errors.push(button.innerText);
      }
      return errors;
    });
    assert.deepEqual(issues,[],width+"x"+height);
  }
  await p.setViewportSize({width:390,height:844});
  await chart.locator(".chart-viewport").tap({position:{x:70,y:180}});
  assert.equal(await button(p,"还原缩放").innerText(),"100%");
  assert(await p.evaluate(()=>document.activeElement.classList.contains("chart-node")));
  assert(await chart.locator(".chart-viewport").evaluate(el=>el.scrollTop>0 && el.scrollTop<30000));
  if (browser.browserType()===chromium) {
    const bounds=await chart.locator(".chart-viewport").boundingBox();
    const top=await chart.locator(".chart-viewport").evaluate(el=>el.scrollTop);
    const cdp=await p.context().newCDPSession(p);
    const gesture=(type,y)=>cdp.send("Input.dispatchTouchEvent",{type,touchPoints:y?[{x:190,y:bounds.y+y}]:[]});
    await gesture("touchStart",320);
    for (const y of [305,286,273,240,216,192,170,153,147,145,145]) await gesture("touchMove",y);
    await gesture("touchEnd");
    await p.waitForFunction(top=>document.querySelector(".chart-viewport")?.scrollTop>top+60,top);
    await chart.locator(".chart-viewport").evaluate(async el=>{
      let last=el.scrollTop;
      for (let i=0;i<4;i++) {
        await new Promise(done=>requestAnimationFrame(done));
        if (el.scrollTop!==last) i=0;
        last=el.scrollTop;
      }
    });
    await cdp.detach();
  }
  await p.setViewportSize({width:1280,height:720});
  await button(p,"定位").tap();
  await p.waitForFunction(()=>document.querySelector(".chart-viewport").scrollTop>30000);
  await press(p,"Home");
  assert(await card(1).evaluate(e=>e===document.activeElement));
  await press(p,"ArrowDown");
  assert(await card(2).evaluate(e=>e===document.activeElement));
  await button(p,"放大").tap();
  assert.equal(await button(p,"还原缩放").innerText(),"125%");
  await button(p,"缩小").tap();
  assert.equal(await button(p,"还原缩放").innerText(),"100%");
  await card(2).tap();
  await chart.waitFor({state:"detached"});
  assert.equal(await p.locator(".journey-focus p").innerText(),"已到达 2");
  await button(p,"查看全图").tap();
  await chart.waitFor();
  await press(p,"Escape");
  await chart.waitFor({state:"detached"});
  assert(await p.locator(".save-panel").isVisible());
  console.log(browser.browserType().name(),"210 nodes, fork, disconnected records, fit, navigation and zoom passed");
}

try {
  const chrome=await chromium.launch({executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/google-chrome","/usr/bin/chromium",
  ].find(existsSync)});
  try {await actualRoute(chrome);await manyRoutes(chrome);} finally {await chrome.close();}
  const ff=await firefox.launch({firefoxUserPrefs:{"font.minimum-size.zh-CN":26,"font.minimum-size.x-western":26}});
  try {await manyRoutes(ff);} finally {await ff.close();}
  assert.deepEqual(errors,[]);
} finally {await server?.close();}
