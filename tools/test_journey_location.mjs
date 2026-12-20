// node tools/test_journey_location.mjs [--all]
// Resume a real post-choice line after other branches have been recorded.
// The active route belongs to this reader, not the last writer of the journal.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";
import {previewFast} from "./preview_fast.mjs";
import {beforeStop} from "./story_fixture.mjs";
import {expectBuild} from "./expect_build.mjs";

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync);

async function exercise(engine) {
  const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
  try {
    const p=await browser.newPage({viewport:{width:390,height:844},locale:"zh-CN",hasTouch:true,
      isMobile:engine!==firefox,reducedMotion:"reduce",serviceWorkers:"block"});
    p.setDefaultTimeout(9000);
    const errors=[];
    p.on("pageerror",e=>errors.push(e.message));
    const key=k=>p.keyboard.press(k);
    const tap=name=>p.getByRole("button",{name,exact:true}).tap();
    const rows=p.locator(".story-choices button");
    const nodes=()=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.journey.v1")??"[]"));
    const auto=()=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
    const flags=()=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.flags")??"[]"));
    const open=async()=>{
      await tap("菜单");
      await tap("路线图");
      await p.locator(".journey").waitFor();
      return p.getByLabel("已到达的分支").inputValue();
    };
    const close=async()=>{
      await key("Escape");
      await key("Escape");
      await p.waitForFunction(()=>!history.state?.__wa2Back && !document.querySelector(".overlay"));
    };
    const seen=()=>rows.evaluateAll(bs=>bs.map(b=>!!b.dataset.seen));
    const chosen=p.locator(".journey-branches li[aria-current] > span");
    await p.goto(base);
    await beforeStop(p,"2019");
    await expectBuild(p);
    await key("Space");
    await rows.nth(2).waitFor();
    assert.deepEqual(await seen(),[false,false,false]);
    const third=await rows.nth(2).innerText();
    await rows.nth(2).tap();
    await p.waitForFunction(()=>!!window.__wa2?.line && !window.__wa2.choices);
    const first=(await auto()).route.trail;
    assert.equal(first.value,3);
    await key("q");
    await tap("菜单");
    await tap("存档");
    const slot=p.locator('.save-row[data-slot="0"]');
    await slot.getByRole("button",{name:"存",exact:true}).tap();
    await close();
    for(let i=0;i<40 && (await auto()).cursor.kind!=="choice";i++) await key("Space");
    await rows.nth(1).waitFor();
    const second=(await nodes()).at(-1);
    assert.notEqual(first.id,second.id);
    assert.equal(await open(),second.id,"an unanswered prompt takes precedence over its parent");
    assert.equal(await chosen.count(),0);
    await p.locator(".journey-path button").first().tap();
    assert.equal(await chosen.innerText(),third);
    await close();
    await key("l");
    await p.waitForFunction(()=>!!window.__wa2?.line && !window.__wa2.choices);
    assert.deepEqual((await auto()).route.trail,first);
    assert.equal(await open(),first.id,"a restored dialogue selected the most recently visited branch");
    assert.equal(await chosen.innerText(),third);
    await tap("查看全图");
    assert.equal(await p.locator(".chart-node[aria-current] strong").innerText(),"CC · 2019 / 1");
    assert.equal(await p.locator(".chart-node[data-path]").count(),1);
    await tap("返回");
    await tap("回到此分支");
    await rows.nth(2).waitFor();
    assert.deepEqual(await seen(),[false,false,true]);
    assert.equal(await open(),first.id);
    assert.equal(await chosen.count(),0,"a past answer must not look selected on a fresh decision");
    await close();
    await key("Enter");
    await p.waitForFunction(()=>window.__wa2?.scene==="2401" && !!window.__wa2.line);
    assert.equal(await open(),first.id);
    const picked=(await nodes()).find(n=>n.id===first.id).picked;
    assert.deepEqual(picked.map(a=>a.value),[3,1]);
    assert.equal(await chosen.innerText(),picked[1].text);
    await close();

    for(const scene of ["2024","2503"]) {
      await beforeStop(p,scene);
      await key("Space");
      await rows.nth(1).waitFor();
      assert.deepEqual(await rows.evaluateAll(bs=>bs.map(b=>b.disabled)),[true,false]);
      assert.deepEqual(await seen(),[false,false]);
      assert.equal(await rows.nth(1).getAttribute("data-highlighted"),"true");
      await key("Enter");
      await p.waitForFunction(()=>!!window.__wa2?.line && !window.__wa2.choices);
      const trail=(await auto()).route.trail;
      assert.equal(trail.value,2);
      assert.equal(await open(),trail.id);
      await tap("回到此分支");
      await rows.nth(1).waitFor();
      assert.deepEqual(await seen(),[false,true]);
      assert(await rows.first().isDisabled());
      assert.deepEqual(await flags(),[]);
    }
    // The scene guard bypasses these two fixed prompts on later clears.
    const count=(await nodes()).length;
    await p.evaluate(()=>localStorage.setItem("wa2.flags","[5]"));
    for(const scene of ["2024","2503"]) {
      await beforeStop(p,scene);
      const idx=(await auto()).idx;
      await key("Space");
      await p.waitForFunction(i=>window.__wa2?.idx!==i && !!window.__wa2.line,idx);
      assert.equal(await rows.count(),0);
      assert.equal((await nodes()).length,count);
      assert.deepEqual(await flags(),[5]);
    }
    const latest=(await nodes()).at(-1);
    assert.equal(await open(),latest.id,"no trail should default to the last visited node");
    assert.equal(await chosen.count(),0);
    await close();
    await tap("菜单");
    await tap("回到标题");
    await tap("读档");
    await slot.getByRole("button",{name:"读",exact:true}).tap();
    await p.waitForFunction(()=>window.__wa2?.scene==="2019" && !!window.__wa2.line);
    assert.deepEqual((await auto()).route.trail,first);
    assert.equal(await open(),first.id,"a manual load must not highlight the newer route");
    assert.equal(await chosen.innerText(),third);
    assert.deepEqual(await flags(),[5],"manual load must not undo subsequent unlocks");
    assert.deepEqual(errors,[]);
    console.log(engine.name(),"2019 current route, rewind marks, 2024/2503 locks and flag 5 passed");
  } finally {await browser.close();}
}
try {
  for(const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]) await exercise(engine);
} finally {await server?.close();}
