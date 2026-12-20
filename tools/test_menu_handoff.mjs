// node tools/test_menu_handoff.mjs [--all]
// Use real quick-save/load and touch delivery where a menu button covers a choice.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";
import {previewFast} from "./preview_fast.mjs";
import {beforeStop} from "./story_fixture.mjs";
import {expectBuild} from "./expect_build.mjs";
import {defaultInputs,INPUT_KEY} from "../src/engine/inputPrefs.ts";

const server=process.env.BASE ? null : await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync);

async function exercise(engine) {
  const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
  try {
    const p=await browser.newPage({hasTouch:true,isMobile:engine!==firefox,viewport:{width:320,height:568},
      reducedMotion:"reduce",serviceWorkers:"block",locale:"zh-CN"});
    p.setDefaultTimeout(8000);
    const errors=[];
    p.on("pageerror",e=>errors.push(e.message));
    await p.goto(base);
    const key=k=>p.keyboard.press(k);
    const button=name=>p.getByRole("button",{name,exact:true});
    const tap=name=>button(name).tap();
    const menu=p.locator(".reading-menu");
    const choices=p.locator(".story-choices button");
    const save=()=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.quick")));
    const closed=()=>p.waitForFunction(()=>!history.state?.__wa2Back && !document.querySelector(".overlay"));
    const branch=()=>p.waitForFunction(()=>window.__wa2?.scene==="2019" && window.__wa2?.choices===3);
    const settle=()=>p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await beforeStop(p);
    await expectBuild(p);
    await key("Space");
    await branch();
    await key("Escape");
    await menu.waitFor();
    await key("q");
    const snapshot=await save();
    assert.equal(snapshot.scene,"2019");
    await key("Escape");
    await closed();
    for (const [width,height,action] of [[320,568,"继续"],[568,320,"快速读档"],[390,844,"快速读档"]]) {
      await p.setViewportSize({width,height});
      await settle();
      if (await p.locator(".toolbar-toggle").isVisible()) await p.locator(".toolbar-toggle").tap();
      await tap("菜单");
      await menu.waitFor();
      const front=await button(action).boundingBox(),behind=await choices.first().boundingBox();
      const x=Math.floor((Math.max(front.x,behind.x)+Math.min(front.x+front.width,behind.x+behind.width))/2);
      const y=Math.floor((Math.max(front.y,behind.y)+Math.min(front.y+front.height,behind.y+behind.height))/2);
      const hit=el=>el.evaluate((node,{x,y})=>node.contains(document.elementFromPoint(x,y)),{x,y});
      assert(await hit(button(action)),"tap misses menu button");
      await p.touchscreen.tap(x,y);
      await branch();
      await closed();
      assert(await hit(choices.first()),"tap misses exposed choice");
      await p.touchscreen.tap(x,y);
      await settle();
      assert.equal(await choices.count(),3,action+" double tap picked a route at "+width+"x"+height);
      await p.waitForTimeout(270);
    }
    await choices.nth(1).tap();
    await p.waitForFunction(()=>window.__wa2?.scene==="2501" && !!window.__wa2.line);
    await key("Escape");
    await menu.waitFor();
    await key("F1");
    await p.locator("dialog.controls-guide[open]").waitFor();
    await key("q");
    await key("l");
    await key("Escape");
    await tap("设定");
    await p.locator(".settings-panel").waitFor();
    await key("q");
    await key("l");
    await key("Escape");
    await p.locator(".settings-panel").waitFor({state:"hidden"});
    assert.deepEqual(await save(),snapshot,"background menu used a shortcut through another dialog");
    assert(await menu.isVisible());
    await key("l");
    await closed();
    await branch();

    const prefs={...defaultInputs,keys:{...defaultInputs.keys,quickSave:"m",quickLoad:"n"}};
    await p.evaluate(([key,prefs])=>localStorage.setItem(key,JSON.stringify(prefs)),[INPUT_KEY,prefs]);
    await p.reload();
    await expectBuild(p);
    await branch();
    await key("Escape");
    await menu.waitFor();
    assert.equal(await button("快速存档").getAttribute("aria-keyshortcuts"),"m");
    await key("q");
    await key("l");
    await key("Control+m");
    await key("Control+n");
    assert.deepEqual(await save(),snapshot);
    assert(await menu.isVisible());
    await key("m");
    assert.notEqual((await save()).at,snapshot.at);
    await key("n");
    await closed();
    await branch();
    assert.deepEqual(errors,[]);
    console.log(engine.name(),"touch menu handoff and keyboard shortcuts passed");
  } finally {await browser.close();}
}
try {
  for(const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:process.argv.includes("--webkit")?[webkit]:[chromium]) await exercise(engine);
} finally {await server?.close();}
