// Chrome preserves touch pointer capture through reflow but may dispatch the
// resulting click on a different element. Exercise its real input pipeline.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { previewFast } from "./preview_fast.mjs";
import { beforeStop } from "./story_fixture.mjs";

const server=process.env.BASE ? null : await previewFast(0);
const base=process.env.BASE ?? server.resolvedUrls.local[0];
const browser=await chromium.launch({executablePath:process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync)});

try {
  const portrait={width:390,height:844},landscape={width:844,height:390};
  const p=await browser.newPage({viewport:portrait,isMobile:true,hasTouch:true,
    reducedMotion:"reduce",serviceWorkers:"block"});
  p.setDefaultTimeout(6000);
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await p.route(/\.(png|webp|jpe?g)(\?|$)/i,r=>r.fulfill({contentType:"image/svg+xml",body:
    '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#153456"/></svg>'}));
  const cdp=await p.context().newCDPSession(p);
  const touch=(type,...touchPoints)=>cdp.send("Input.dispatchTouchEvent",{type:"touch"+type,touchPoints});
  const center=async el=>{
    const r=await el.boundingBox();
    return {x:r.x+r.width/2,y:r.y+r.height/2,id:1};
  };
  const settle=()=>p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  const resize=async size=>{await p.setViewportSize(size);await settle();};
  const state=async()=>{
    await settle();
    return p.evaluate(()=>{
      const {scene,idx,choices,voicePlays}=window.__wa2;
      return {scene,idx,choices,voicePlays,
        overlay:!!document.querySelector(".overlay,.hidden-dialogue"),
        automatic:!!document.querySelector('.topbar [aria-pressed="true"]')};
    });
  };
  const during=async(point,change)=>{
    const before=await state();
    await touch("Start",point);
    await change();
    await touch("End");
    assert.deepEqual(await state(),before,"interrupted contact activated the reader or a control");
  };
  const over=async(point,el)=>assert(await el.evaluate((node,q)=>
    node.contains(document.elementFromPoint(q.x,q.y)),point),"fixture missed intended click target");
  const buttons=p.locator(".story-choices button");
  const choices=async()=>{
    await beforeStop(p);
    for(let i=0;i<6 && !await buttons.count();i++) await p.keyboard.press("Space");
    await p.waitForFunction(()=>window.__wa2.choices===3);
    await settle();
  };

  await p.goto(base+"#scene=2003");
  await p.locator(".dialogue.revealed").waitFor();
  const blank={x:160,y:180,id:1};
  await during(blank,()=>resize(landscape));
  await during(blank,async()=>{
    await resize(portrait);
    await touch("Move",{...blank,y:90});
  });
  // Rotate with a contact on an expanded tool, then onto the folded handle.
  const compact={width:568,height:320};
  const auto=p.getByRole("button",{name:"自动",exact:true});
  const menu=p.locator('.topbar [data-tool="menu"]');
  await resize(compact);
  const toggle=p.locator(".toolbar-toggle");
  // Chrome can suppress the next synthetic click after the interrupted swipe.
  await toggle.press("Enter");
  const point=await center(menu);
  await during(point,async()=>{
    await resize(portrait);
    await over(point,p.locator(".reading-gesture"));
  });
  const small={width:320,height:180};
  await resize(small);
  const handle=await center(toggle);
  await resize(portrait);
  await during(handle,async()=>{
    await resize(small);
    await over(handle,toggle);
  });
  assert.equal(await toggle.getAttribute("aria-expanded"),"false");
  await resize(compact);
  await toggle.tap();
  await during(await center(auto),()=>p.waitForTimeout(720));
  await auto.tap();
  await toggle.tap();
  assert.equal(await auto.getAttribute("aria-pressed"),"true");
  await auto.tap();
  await toggle.tap();
  const save=p.locator('.topbar [data-tool="qsave"]');
  const load=p.locator('.topbar [data-tool="qload"]');
  const saved=()=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.quick")));
  const dragBack=async(from,to)=>{
    const a=await center(from),b=await center(to);
    await during(a,async()=>{
      await touch("Move",b);
      await touch("Move",a);
    });
  };
  await during(await center(save),()=>p.waitForTimeout(720));
  await dragBack(save,load);
  assert.equal(await saved(),null);
  await save.tap();
  const stop=(await saved()).idx;
  await p.keyboard.press("Space");
  await p.waitForFunction(idx=>window.__wa2.idx!==idx,stop);
  await toggle.tap();
  await during(await center(load),()=>p.waitForTimeout(720));
  await dragBack(load,save);
  assert.equal((await saved()).idx,stop);
  await load.focus();
  await p.keyboard.press("Enter");
  await p.waitForFunction(idx=>window.__wa2.idx===idx,stop);
  await resize(portrait);
  const first=await state();
  await p.touchscreen.tap(blank.x,blank.y);
  await p.waitForFunction(idx=>window.__wa2.idx!==idx,first.idx);
  assert.equal((await state()).voicePlays,first.voicePlays+1);

  // At full phone height the first portrait choice sits below the
  // landscape viewport. Rotate a shorter viewport so rows 1 and 3 cross.
  await resize({width:390,height:632});
  await choices();
  const firstChoice=await center(buttons.first());
  await during(firstChoice,async()=>{
    await resize({width:632,height:390});
    await over(firstChoice,buttons.nth(2));
  });
  await during(await center(buttons.nth(1)),()=>p.waitForTimeout(710));
  await buttons.nth(1).tap();
  await p.waitForFunction(()=>window.__wa2.scene==="2501");

  // A long choice list can move under the same coordinate without a resize.
  // Move it by one actual row while the first button holds pointer capture.
  await resize({width:320,height:180});
  await p.evaluate(()=>localStorage.setItem("wa2.settings",JSON.stringify({textSize:150,lineSpacing:150})));
  await choices();
  const row=await center(buttons.first());
  await during(row,async()=>{
    await p.locator(".story-choices").evaluate(el=>{
      el.scrollTop=el.children[1].offsetTop-el.children[0].offsetTop;
    });
    await settle();
    await over(row,buttons.nth(1));
  });
  await buttons.nth(1).focus();
  await p.keyboard.press("Enter");
  await p.waitForFunction(()=>window.__wa2.scene==="2501");
  assert.deepEqual(errors,[]);
  console.log("Reading gestures: rotation, toolbar crossing, hold, choice reflow and fresh touch/keyboard passed");
} finally {
  await browser.close();
  await server?.close();
}
