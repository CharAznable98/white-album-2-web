// node tools/test_history_handoff.mjs [--all]
// Exercise history gestures on the original script with real browser taps.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";
import {previewFast} from "./preview_fast.mjs";
import {beforeStop} from "./story_fixture.mjs";
import {expectBuild} from "./expect_build.mjs";

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync);

async function exercise(engine){
  const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
  try{
    const p=await browser.newPage({viewport:{width:390,height:632},hasTouch:true,isMobile:engine!==firefox,
      serviceWorkers:"block",reducedMotion:"reduce",locale:"zh-CN"});
    p.setDefaultTimeout(8500);
    const errors=[];
    p.on("pageerror",e=>errors.push(e.message));
    const tap=name=>p.getByRole("button",{name,exact:true}).tap();
    const key=k=>p.keyboard.press(k);
    const choices=p.locator(".story-choices button");
    const panel=p.locator(".history-panel");
    const rewind=panel.locator(".rewind");
    const auto=()=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
    const settle=()=>p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    const center=async el=>{
      const box=await el.boundingBox();
      return {x:Math.round(box.x+box.width/2),y:Math.round(box.y+box.height/2)};
    };
    const hit=(el,point)=>el.evaluate((node,{x,y})=>node.contains(document.elementFromPoint(x,y)),point);
    const line=()=>p.waitForFunction(()=>!!window.__wa2?.line && !window.__wa2.choices);
    const closed=()=>p.waitForFunction(()=>!history.state?.__wa2Back && !document.querySelector(".overlay"));
    await p.goto(base);
    await beforeStop(p);
    await expectBuild(p);
    await key("Space");
    await choices.nth(2).waitFor();
    await choices.nth(2).tap();
    await line();
    const pick=(await auto()).route.trail;
    assert.equal(pick.value,3);
    await tap("阅读历史");
    const again=panel.getByRole("button",{name:"重选",exact:true});
    await again.waitFor();
    const point=await center(again);
    assert(await hit(again,point));
    await p.touchscreen.tap(point.x,point.y);
    await choices.first().waitFor();
    await closed();
    assert(await hit(choices.first(),point),"history button must overlap the new first choice");
    await p.touchscreen.tap(point.x,point.y);
    await settle();
    assert.equal(await choices.count(),3,"repeated history tap selected another route");
    assert.equal((await auto()).cursor.kind,"choice");
    await choices.nth(1).tap();
    await p.waitForFunction(()=>window.__wa2?.scene==="2501" && !!window.__wa2.line);
    assert.equal((await auto()).route.trail.value,2);
    console.log(engine.name(),"2019 repeated reselect stayed on the prompt; a different tap picked route 2501");

    await p.goto(new URL("?history-test#scene=2003",base).href);
    await line();
    for(let i=0;i<12;i++) await key("Space");
    await line();
    const latest=await auto();
    await tap("阅读历史");
    await rewind.nth(2).waitFor();
    if(engine===chromium){
      const cdp=await p.context().newCDPSession(p);
      const touch=(type,...touchPoints)=>cdp.send("Input.dispatchTouchEvent",{type:"touch"+type,touchPoints});
      const point=await center(rewind.nth(1));
      await touch("Start",point);
      // A native scroll or continuous replay can move another row under
      // a stationary contact between pointerdown and pointerup.
      await panel.locator(".backlog").evaluate(list=>{
        const rows=list.querySelectorAll(".rewind");
        list.scrollTop+=rows[2].getBoundingClientRect().top-rows[1].getBoundingClientRect().top;
      });
      await settle();
      assert(await hit(rewind.nth(2),point));
      await touch("End");
      await settle();
      assert(await panel.isVisible(),"history scroll rewound to an unintended row");
      assert.equal((await auto()).idx,latest.idx);
      // Keep Chromium's touch sequence intact while simulating an app
      // switch which did not deliver pointercancel to the page.
      await touch("Start",point);
      await p.evaluate(()=>{
        for(const hidden of [true,false]) {
          Object.defineProperty(document,"hidden",{configurable:true,value:hidden});
          document.dispatchEvent(new Event("visibilitychange"));
        }
        delete document.hidden;
      });
      await touch("End");
      await settle();
      assert(await panel.isVisible(),"a release from a previous foreground session rewound the reader");
      assert.equal((await auto()).idx,latest.idx);
    }
    const previous=latest.history.at(-2).stop;
    const back=await center(rewind.nth(2));
    await p.touchscreen.tap(back.x,back.y);
    await closed();
    assert.equal((await auto()).idx,previous.idx);
    await p.touchscreen.tap(back.x,back.y);
    await settle();
    assert.equal((await auto()).idx,previous.idx,"repeat skipped the restored dialogue");
    await p.waitForTimeout(275);
    await p.touchscreen.tap(back.x,back.y);
    await p.waitForFunction(i=>window.__wa2?.idx!==i,previous.idx);
    await tap("阅读历史");
    await rewind.nth(1).focus();
    await key("Enter");
    await closed();
    assert.equal((await auto()).idx,previous.idx,"keyboard rewind stopped working");
    assert.deepEqual(errors,[]);
    console.log(engine.name(),"2003 history handoff preserved the restored line");
  } finally{await browser.close();}
}

try {
  for(const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]) await exercise(engine);
} finally {await server?.close();}
