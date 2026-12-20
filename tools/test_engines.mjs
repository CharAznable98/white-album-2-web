// Exercise the same local build on all three engines. Install the two
// bundled browsers with: npx playwright-core install firefox webkit
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, firefox, webkit } from "playwright-core";
import { beforeStop } from "./story_fixture.mjs";
import { previewFast } from "./preview_fast.mjs";

const chrome = process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome", "/usr/bin/chromium",
].find(existsSync);
const portrait = { width:390, height:844 };
const landscape = { width:844, height:390 };
const windows = [portrait, landscape];
const expected = ["给千晶打电话","去编辑部露面","那种事情，怎么能够去考虑"];
const server = process.env.BASE ? null : await previewFast(0);
const base = process.env.BASE ?? "http://127.0.0.1:" + server.httpServer.address().port + "/";

async function inspect(page, size, mode) {
  await page.setViewportSize(size);
  await page.waitForFunction(({ width, height }) => innerWidth === width && innerHeight === height, size);
  await page.evaluate(() => new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  const result = await page.evaluate(mode=>{
    const issues = [];
    const buttons = document.querySelectorAll(mode==="title" ? ".title-wrap .menu button" :
      ".topbar button, .story-choices button, .dialogue-replay");
    for (const button of buttons) {
      const r = button.getBoundingClientRect();
      const target = document.elementFromPoint(r.x + r.width/2, r.y + r.height/2);
      if (!button.contains(target) || r.width<43.5 || r.height<43.5 || r.left<-.5 || r.top<-.5 ||
          r.right>innerWidth+.5 || r.bottom>innerHeight+.5 || button.scrollWidth>button.clientWidth+1)
        issues.push([button.innerText||button.getAttribute("aria-label"), r.x,r.y,r.width,r.height]);
    }
    const body = document.querySelector(mode==="choice" ? ".story-choices button" : ".dialogue-body");
    if (mode!=="title" && (!body || parseFloat(getComputedStyle(body).fontSize)<18 ||
      body.scrollWidth>body.clientWidth+1 || !body.clientHeight)) issues.push("body");
    return {count:buttons.length, issues};
  }, mode);
  assert(result.count >= 5);
  assert.deepEqual(result.issues, [], mode+" at "+size.width+"x"+size.height);
}

async function exercise(engine) {
  const browser = await engine.launch(engine===chromium ? {executablePath:chrome} : {});
  const errors=[];
  try {
    // Firefox exposes touch independently and has no isMobile emulation.
    const p=await browser.newPage({
      viewport:portrait,hasTouch:true,...(engine===firefox ? {} : {isMobile:true}),
      reducedMotion:"reduce", serviceWorkers:"block", locale:"zh-CN",
    });
    p.setDefaultTimeout(10000);
    p.on("pageerror", err=>errors.push(err.message));
    p.on("response", r=>{
      if (r.status()>=400 && r.url().startsWith(base)) errors.push([r.status(),r.url()]);
    });
    await p.route(/\/t?v\d{6}/i, route=>route.abort());
    const button=name=>p.getByRole("button",{name,exact:true});
    const dialogue=p.locator(".dialogue.revealed .dialogue-body");
    const idx=()=>p.evaluate(()=>window.__wa2.idx);
    await p.goto(base);
    await button("新游戏").waitFor();
    for (const size of windows) await inspect(p,size,"title");
    await p.setViewportSize(portrait);
    await p.goto(base+"#scene=2003");
    await dialogue.waitFor();
    assert.equal(await p.locator("html").getAttribute("lang"),"zh-CN");
    assert.equal((await dialogue.innerText()).replace(/\s+/g,""),"「是吗…对方给你打电话了啊。太好了呢，美穗子」");
    const first=await idx();
    await inspect(p,portrait,"line");
    await p.evaluate(()=>{
      window.probeDown=[];
      document.addEventListener("pointerdown", event=>{
        if (event.isTrusted) window.probeDown.push(event.pointerType);
      }, true);
    });
    await p.touchscreen.tap(180,150);
    await p.waitForFunction(first=>window.__wa2.idx!==first,first);
    await dialogue.waitFor();
    assert.match(await dialogue.innerText(),/^「哎…啊，嗯，这样啊。/);
    const second=await idx();
    await inspect(p,landscape,"line");
    assert.equal(await idx(),second);
    await button("菜单").tap();
    await button("设定").tap();
    await button("手势与按键").tap();
    assert(await p.getByRole("checkbox",{name:"启用滑动手势"}).isChecked());
    await button("关闭").tap();
    await button("继续").tap();
    assert.equal(await idx(),second);
    await p.touchscreen.tap(350,115);
    await p.waitForFunction(second=>window.__wa2.idx!==second,second);
    await dialogue.waitFor();
    assert.match(await dialogue.innerText(),/^「不过啊，虽然我是这么想的。/);
    await button("阅读历史").tap();
    assert.equal(await p.locator(".history-line").count(),3);
    await button("关闭").tap();
    // Some desktop Playwright ports report maxTouchPoints=0 even when
    // trusted touch pointer events reach the page. Assert the events.
    const pointerTypes=await p.evaluate(()=>window.probeDown);
    assert.deepEqual(pointerTypes,Array(9).fill("touch"));
    await beforeStop(p);
    await dialogue.waitFor();
    await p.touchscreen.tap(330,110);
    const choices = p.locator(".story-choices button");
    await choices.first().waitFor();
    assert.deepEqual(await choices.allInnerTexts(),expected);
    for(const size of [landscape, portrait]) await inspect(p,size,"choice");
    await button(expected[1]).tap();
    await p.waitForFunction(()=>window.__wa2?.scene==="2501" && !!window.__wa2.line);
    await dialogue.waitFor();
    assert.equal(await dialogue.innerText(),"「啊…」");
    const saved=await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
    assert.equal(saved.scene,"2501");
    assert.equal(saved.route.trail.value,2);
    await p.reload();
    await dialogue.waitFor();
    assert.equal(await idx(),saved.idx);
    assert.equal(await dialogue.innerText(),"「啊…」");
    assert.deepEqual(errors,[]);
    const caps = await p.evaluate(()=>({
      webAudio:!!(window.AudioContext||window.webkitAudioContext),
      ogg:document.createElement("audio").canPlayType('audio/ogg; codecs="vorbis"') || "unsupported",
    }));
    console.log(engine.name(),browser.version(),"390×844 / 844×390, Chinese, trusted touch, menus, route 2019 → 2501, reload passed",caps);
  } catch (error) {
    if (errors.length) console.error(engine.name(),"runtime errors",errors.slice(0,5));
    throw error;
  } finally { await browser.close(); }
}

const failures=[];
try {
  for (const engine of [chromium,firefox,webkit]) {
    try { await exercise(engine); }
    catch(error) {
      failures.push(engine.name());
      console.error(engine.name(),error);
    }
  }
  assert.deepEqual(failures,[]);
} finally { await server?.close(); }
