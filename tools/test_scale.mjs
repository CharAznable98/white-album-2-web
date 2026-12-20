// Run with current Node 24 LTS or newer and Playwright Firefox installed.
// No game files or existing browser profiles are modified.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, firefox } from "playwright-core";
import { beforeStop } from "./story_fixture.mjs";
import { previewFast } from "./preview_fast.mjs";

const chrome = process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome", "/usr/bin/chromium",
].find(existsSync);
const sizes = [[196,422],[210,360],[240,320],[280,653],[320,160],[390,176],[480,180],[512,384],
  [640,360],[320,568],[390,844],[768,1024],[1024,240],[3440,1440],[1280,768]];
const server = process.env.BASE ? null : await previewFast(0);
const base = process.env.BASE ?? "http://127.0.0.1:" + server.httpServer.address().port + "/";
const options = {reducedMotion:"reduce", hasTouch:true, serviceWorkers:"block", locale:"zh-CN"};

async function exercise(page, viewports) {
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  page.setDefaultTimeout(6500);
  await page.route(/\/t?v\d{6}/i, r=>r.abort());
  const button = name => page.getByRole("button",{name,exact:true}).last();
  const area = selector => page.locator(selector).last();
  async function inspect(selector) {
    await area(selector).waitFor();
    for (const [width,height] of viewports) {
      if (page.viewportSize()) await page.setViewportSize({width,height});
      const result = await area(selector).evaluate(async el => {
        await new Promise(done=>requestAnimationFrame(done));
        const problems=[];
        const targets=el.querySelectorAll("button:enabled,select:enabled,input:enabled:not([hidden]),.slider output,.dialogue-body");
        for (const target of targets) {
          if (!target.getClientRects().length || target.closest("details:not([open]) > :not(summary)")) continue;
          target.scrollIntoView({block:"center",inline:"nearest"});
          const r=target.getBoundingClientRect();
          const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
          if (!target.contains(hit) || r.left<-.5 || r.right>innerWidth+.5 || target.scrollWidth>target.clientWidth+1 ||
            (target.type==="range" && r.width<60) ||
            (target.matches("button,select") && (r.height<43.5 || r.width<43.5)) ||
            (target.matches(".dialogue-body") && r.height<parseFloat(getComputedStyle(target).fontSize))) {
            problems.push([target.tagName,target.innerText.slice(0,8),r.x,r.y,r.width,r.height,hit?.className]);
          }
        }
        for (const pane of el.querySelectorAll(".settings-scroll,.input-scroll,.story-choices")) {
          if (pane.clientHeight<44 || pane.scrollWidth>pane.clientWidth+1) problems.push([pane.className,pane.clientHeight,pane.scrollWidth-pane.clientWidth]);
        }
        const replay=el.querySelector(".dialogue-replay");
        if (replay) {
          const a=replay.getBoundingClientRect(), b=el.querySelector(".topbar").getBoundingClientRect();
          if (a.top<b.bottom && a.bottom>b.top && a.left<b.right && a.right>b.left) problems.push("toolbar covers replay");
        }
        return problems;
      });
      assert.deepEqual(result,[],selector+" "+width+"x"+height);
    }
  }

  await page.goto(base);
  await page.evaluate(()=>localStorage.setItem("wa2.settings",JSON.stringify({textSize:150,lineSpacing:150})));
  await page.reload();
  await inspect(".title-wrap");
  await button("设定").tap();
  await inspect(".settings-panel");
  await button("手势与按键").tap();
  await inspect(".settings-panel");
  await button("关闭").tap();
  await page.goto(base+"#scene=2003");
  await area(".dialogue.revealed").waitFor();
  await inspect(".stage");
  if (await page.locator(".toolbar-toggle").isVisible()) await page.locator(".toolbar-toggle").tap();
  await button("菜单").tap();
  await inspect(".menu-overlay");
  await button("继续").tap();
  await beforeStop(page);
  for (let i=0;i<12 && !await area(".story-choices").count();i++) await page.keyboard.press("Space");
  await area(".story-choices").waitFor();
  assert.equal(await page.locator(".story-choices button").count(),3);
  await inspect(".stage");
  if (page.viewportSize()) await page.setViewportSize({width:320,height:160});
  await button("去编辑部露面").tap();
  await page.waitForFunction(()=>window.__wa2?.scene==="2501");
  assert.deepEqual(errors,[]);
}

async function enlargedFonts() {
  const browser = await firefox.launch({firefoxUserPrefs:{
    "font.minimum-size.zh-CN":26, "font.minimum-size.x-western":26,
    "font.size.variable.zh-CN":28, "font.size.variable.x-western":28,
  }});
  try {
    const page=await browser.newPage(options);
    await page.goto(base);
    await page.locator(".title-wrap .menu").waitFor();
    assert.equal(await page.evaluate(()=>getComputedStyle(document.body).fontSize),"28px");
    // Firefox exposes the specified CSS size even when the rendered glyph
    // respects the minimum. Measure one full-width character at a small size.
    const glyph=await page.evaluate(()=>{
      const span=document.createElement("span");
      span.style.font="12px/1 sans-serif";
      span.textContent="测";
      document.body.append(span);
      const width=span.getBoundingClientRect().width;
      span.remove();
      return width;
    });
    assert(glyph>=26);
    await exercise(page,sizes);
    console.log("Firefox minimum font 26px, default 28px and in-game size/spacing 150% passed",sizes.length,"viewports");
  } finally { await browser.close(); }
}

async function pageZoom() {
  // Chrome stores page zoom in powers of 1.2. Use a disposable local
  // profile and a 1x display to distinguish page zoom from DPR or pinch.
  const profile=mkdtempDisposableSync(join(tmpdir(),"wa2-zoom-"));
  try {
    mkdirSync(join(profile.path,"Default"));
    writeFileSync(join(profile.path,"Default","Preferences"),JSON.stringify({
      partition:{default_zoom_level:{x:Math.log(2)/Math.log(1.2)}}
    }));
    const context=await chromium.launchPersistentContext(profile.path,{
      executablePath:chrome, viewport:null, ...options,
      args:["--window-size=1280,800","--force-device-scale-factor=1"],
    });
    try {
      const page=context.pages()[0];
      await page.goto(base);
      const [w,h,outer,dpr,pinch]=await page.evaluate(()=>[
        innerWidth,innerHeight,outerWidth,devicePixelRatio,visualViewport.scale
      ]);
      assert.equal(dpr,2);
      assert.equal(pinch,1);
      assert(w*2<=outer+2 && w*2>outer-80);
      await exercise(page,[[w,h]]);
      console.log("Chromium 200% page zoom, actual CSS viewport",w,h,"passed");
    } finally { await context.close(); }
  } finally { profile.remove(); }
}

try { await pageZoom(); await enlargedFonts(); }
finally { await server?.close(); }
