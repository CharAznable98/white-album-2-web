// Exercise real touch release/click behavior while the script or layout
// changes beneath the finger. No script hooks replace the input handlers.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { beforeStop } from "./story_fixture.mjs";
import { previewFast } from "./preview_fast.mjs";

const server=process.env.BASE ? null : await previewFast(0);
const base=process.env.BASE ?? server.resolvedUrls.local[0];
const browser=await chromium.launch({executablePath:process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync)});
const errors=[];
try {
  const portrait={width:390,height:844};
  const p=await browser.newPage({viewport:portrait,isMobile:true,hasTouch:true,
    reducedMotion:"reduce",locale:"zh-CN",serviceWorkers:"block"});
  p.setDefaultTimeout(6500);
  p.on("pageerror",e=>errors.push(e.message));
  await p.route(/\.(png|gif|webp|jpe?g)(\?|$)/i,r=>r.fulfill({contentType:"image/svg+xml",
    body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="100%" height="100%" fill="#213756"/></svg>'}));
  await p.route("**/assets/audio/**",r=>r.abort());
  const delay=530;
  await p.addInitScript(autoDelay=>{
    localStorage.setItem("wa2.settings",JSON.stringify({autoDelay,skipUnread:true,textSpeed:48}));
    window.contacts=[];
    document.addEventListener("pointerdown",e=>{
      if (e.pointerType==="touch") window.contacts.push({
        at:e.timeStamp,option:[...document.querySelectorAll(".story-choices button")].indexOf(e.target.closest("button"))
      });
    },true);
  },delay);
  const cdp=await p.context().newCDPSession(p);
  const contact=(type,...touchPoints)=>cdp.send("Input.dispatchTouchEvent",{type:"touch"+type,touchPoints});
  const settle=()=>p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  const stop=()=>p.evaluate(()=>[window.__wa2.scene,window.__wa2.idx,window.__wa2.choices,
    !!document.querySelector(".topbar [aria-pressed=true]"),!!history.state?.__wa2Choice]);
  const blank={x:190,y:160,id:1};
  await p.goto(base+"#scene=2003");
  await p.locator(".dialogue.revealed").waitFor();
  const initial=await stop();
  for (const [tool,interval] of [["auto",delay],["skip",160]]) {
    const btn=p.locator(".topbar [data-tool="+tool+"]");
    await btn.tap();
    assert.equal(await btn.getAttribute("aria-pressed"),"true");
    await contact("Start",blank);
    await settle();
    assert.deepEqual(await stop(),initial,tool+" should stop on contact");
    await p.waitForTimeout(interval+40);
    await contact("End");
    await settle();
    assert.deepEqual(await stop(),initial,tool+" advanced while held or on release");
  }

  // An upward gesture still opens history when the contact also stops skip.
  await p.locator(".topbar [data-tool=skip]").tap();
  await contact("Start",blank);
  for (const dy of [16,40,80]) await contact("Move",{...blank,y:blank.y-dy});
  await contact("End");
  await p.locator(".backlog-overlay").waitFor();
  await p.keyboard.press("Escape");
  await p.waitForFunction(()=>!history.state?.__wa2Back);
  assert.deepEqual(await stop(),initial);
  await p.touchscreen.tap(blank.x,blank.y);
  await p.waitForFunction(i=>window.__wa2.idx!==i,initial[1]);

  // This is regular text before advancing, then the middle route button.
  const tap=({x,y})=>p.touchscreen.tap(x,y);
  const prompt=async()=>{
    await beforeStop(p);
    await p.locator(".dialogue.revealed").waitFor();
    assert.deepEqual(await stop(),["2019",2759,0,false,false],"Expected the clean pre-choice line");
  };
  const options=()=>p.waitForFunction(()=>window.__wa2.choices===3);
  const middle=p.locator(".story-choices button").nth(1);
  // Measure the route before the timed burst, then restart at the prompt.
  // The reading area moves with the available space below the stage.
  await prompt();
  await p.keyboard.press("Space");
  await options();
  const row=await middle.boundingBox();
  const point={x:190,y:Math.round(row.y+row.height/2),id:1};
  for (const reducedMotion of ["no-preference","reduce"]) {
    await p.emulateMedia({reducedMotion});
    await prompt();
    await tap(point);
    await options();
    const decision=await stop();
    assert.deepEqual(decision,["2019",2762,3,false,false]);
    await tap({...point,x:195});
    await tap({...point,x:187});
    const burst=await p.evaluate(()=>window.contacts.slice(-3));
    assert.deepEqual(burst.map(t=>t.option),[-1,1,1],"burst did not land on the new route");
    assert(burst[2].at-burst[0].at<260,"touch burst too slow to test the repeated contact");
    assert.deepEqual(await stop(),decision,"a repeated page tap selected a route");
    // A different point on that same option is immediately actionable.
    await tap({...point,x:100});
    await settle();
    assert(!await middle.isVisible(),"a fresh tap was held behind a global cooldown");
    await p.waitForFunction(()=>window.__wa2.scene==="2501");

    await prompt();
    await contact("Start",point);
    await p.keyboard.press("Space");
    await options();
    await contact("End");
    await settle();
    assert.deepEqual(await stop(),decision,"a pre-existing press landed on the new route");
    await contact("Start",point);
    await p.waitForTimeout(710);
    await contact("End");
    await settle();
    assert.deepEqual(await stop(),decision,"hold committed the branch");
    await contact("Start",point);
    await p.setViewportSize({width:844,height:390});
    await settle();
    await contact("End");
    await settle();
    assert.deepEqual(await stop(),decision,"rotation committed the branch");
    await p.setViewportSize(portrait);
    await settle();
    await tap(point);
    await p.waitForFunction(()=>window.__wa2.scene==="2501");
    console.log(reducedMotion,"choice handoff passed, burst span",Math.round(burst[2].at-burst[0].at),"ms");
  }
  // Revisit the exact seeded title after a real branch autosave. The
  // fixture must not replay its seed or displace the player's new line.
  await p.waitForFunction(()=>window.__wa2.scene==="2501" && !!window.__wa2.line);
  const saved=await stop();
  assert.deepEqual(saved,["2501",13,0,false,false]);
  const title=new URL(p.url());
  title.hash="";
  await p.goto(base);
  await p.goto(title.href);
  await p.getByRole("button",{name:"自动档",exact:true}).tap();
  await p.waitForFunction(()=>!!window.__wa2?.line);
  assert.deepEqual(await stop(),saved,"Returning to the title replayed the test fixture");
  assert.deepEqual(errors,[]);
  console.log("Auto and skip interruption, swipe and touch-to-choice protection passed");
} finally {
  await browser.close();
  await server?.close();
}
