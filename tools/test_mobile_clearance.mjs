// Check live hit targets, including the browser's synthetic click after a hold.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { previewFast } from "./preview_fast.mjs";

const server = process.env.BASE ? null : await previewFast(0);
const base = process.env.BASE ?? server.resolvedUrls.local[0];
const browser = await chromium.launch({executablePath:process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/usr/bin/chromium",
].find(existsSync)});
const portrait = {width:390, height:844};
const errors = [];

async function reader(windowStyle, scale) {
  const p = await browser.newPage({viewport:portrait, isMobile:true, hasTouch:true,
    locale:"zh-CN", reducedMotion:"reduce", serviceWorkers:"block"});
  p.setDefaultTimeout(7000);
  p.on("pageerror", error=>errors.push(error.message));
  await p.route(/\.(png|webp|gif|jpe?g)(\?|$)/i, r=>r.fulfill({contentType:"image/svg+xml",
    body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="100%" height="100%" fill="#274664"/></svg>'}));
  await p.addInitScript(settings=>localStorage.setItem("wa2.settings",JSON.stringify(settings)),
    {windowStyle,textSize:scale,lineSpacing:scale});
  await p.goto(base+"#scene=2003");
  await p.locator(".dialogue.revealed .dialogue-replay").waitFor();
  await p.locator(".story-date[data-compact=true] .story-date-strip").waitFor({state:"attached"});
  return p;
}

async function layout(style, scale) {
  const p = await reader(style,scale);
  for (const [width,height] of [[568,320],[320,160],[540,280],[539,280],[667,300],
    [844,390],[320,340],[320,568],[640,505],[780,560],[1280,720]]) {
    await p.setViewportSize({width,height});
    const issues = await p.evaluate(async ()=>{
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      const find = selector=>document.querySelector(selector);
      const rect = selector=>find(selector).getBoundingClientRect();
      const issues = [];
      const overlaps = (a,b)=>a.left<b.right && b.left<a.right && a.top<b.bottom && b.top<a.bottom;
      const plate = rect(".story-date-plate");
      const print = rect(".story-date-print");
      if (print.height<11.9 || print.top<plate.top-.5 || print.bottom>plate.bottom+.5 ||
          print.left<plate.left-.5 || print.right>plate.right+.5) issues.push("date unreadable");
      for (const target of [".topbar",".dialogue-speaker",".dialogue-body",".dialogue-replay"]) {
        if (overlaps(plate,rect(target))) issues.push("date covers "+target);
      }
      for (const btn of document.querySelectorAll(".topbar button,.dialogue-replay")) {
        const b=btn.getBoundingClientRect();
        if (b.width<44 || b.height<44 || !btn.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)))
          issues.push("missed control "+(btn.dataset.tool ?? btn.className));
      }
      // Force full rows without logging the script. Restore the original nodes
      // before the reader observes the next orientation change.
      const body=find(".dialogue-body"), host=body.firstElementChild;
      const nodes=[...host.childNodes];
      host.textContent="阅读".repeat(84);
      const range=document.createRange();
      range.selectNodeContents(host);
      const first=range.getClientRects()[0], replay=rect(".dialogue-replay");
      if (overlaps(first,replay) || !body.contains(document.elementFromPoint(first.right-2,first.top+2)))
        issues.push("first line intercepted");
      body.scrollTop=body.scrollHeight;
      const last=[...range.getClientRects()].at(-1), box=body.getBoundingClientRect();
      if (last.bottom>box.bottom+1 || last.top<box.top-1 || body.scrollWidth>body.clientWidth+1)
        issues.push("last line clipped");
      host.replaceChildren(...nodes);
      body.scrollTop=0;
      return issues;
    });
    assert.deepEqual(issues,[],[style,scale,width,height].join(" / "));
  }
  await p.close();
}

async function menu() {
  const p=await reader("classic",100);
  const cdp=await p.context().newCDPSession(p);
  const open=()=>p.locator('.topbar [data-tool="menu"]').tap();
  const save=p.locator(".reading-menu [data-tool=qsave]");
  const load=p.locator(".reading-menu [data-tool=qload]");
  const hold=async button=>{
    const b=await button.boundingBox();
    const point={x:b.x+b.width/2,y:b.y+b.height/2};
    assert(await button.evaluate((el,q)=>el.contains(document.elementFromPoint(q.x,q.y)),point));
    await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[point]});
    await p.waitForTimeout(850);
    await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
    await p.waitForTimeout(100);
  };
  const quick=()=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.quick")));
  await open();
  await hold(save);
  assert.equal(await quick(),null,"holding quick save committed a slot");
  await save.tap();
  const index=(await quick()).idx;
  await p.keyboard.press("Escape");
  await save.waitFor({state:"hidden"});
  await p.keyboard.press("Space");
  await p.waitForFunction(i=>window.__wa2.idx!==i,index);
  await open();
  await hold(load);
  assert(await load.isVisible(),"holding quick load dismissed menu");
  assert.notEqual(await p.evaluate(()=>window.__wa2.idx),index);
  await load.tap();
  await p.waitForFunction(i=>window.__wa2.idx===i,index);
  await p.close();
}

try {
  for (const style of ["classic","modern"]) {
    for (const scale of [90,100,150]) await layout(style,scale);
  }
  await menu();
  assert.deepEqual(errors,[]);
  console.log("Mobile date and replay clearance, first/last lines, menu quick save/load holds and taps passed");
} finally {
  await browser.close();
  await server?.close();
}
