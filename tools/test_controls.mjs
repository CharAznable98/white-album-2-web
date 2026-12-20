import { chromium } from "playwright-core";
import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { beforeStop } from "./story_fixture.mjs";

const base = process.env.BASE ?? "http://localhost:4174/";
const executablePath = process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium", "/usr/bin/google-chrome",
].find(existsSync);

const browser = await chromium.launch({executablePath});
const errors = [];

try {
  const page = await browser.newPage({viewport:{width:1280,height:768}, reducedMotion:"reduce", serviceWorkers:"block"});
  page.setDefaultTimeout(6000);
  page.on("pageerror", e => errors.push(e.message));
  // A deterministic browser Gamepad API shim exercises the actual polling,
  // DOM focus, scene runner and menu code without a physical controller.
  await page.addInitScript(() => {
    const pad = window.testPad = {connected:true,index:0,mapping:"standard",axes:[0,0],
      buttons:Array.from({length:17}, () => ({pressed:false}))};
    Object.defineProperty(navigator, "getGamepads", {value: () => [pad]});
  });
  const input = async (buttons = [], axes = [0,0]) => page.evaluate(async ([buttons,axes]) => {
    window.testPad.buttons.forEach((b,i)=> b.pressed=buttons.includes(i));
    window.testPad.axes = axes;
    for (let i = 0; i < 4; i++) await new Promise(resolve => requestAnimationFrame(resolve));
  }, [buttons,axes]);
  const pad = async id => { await input([id]); await input(); };
  const focus = () => page.evaluate(() => document.activeElement.getAttribute("aria-label") || document.activeElement.innerText);
  const state = () => page.evaluate(() => [window.__wa2.scene, window.__wa2.idx]);
  const help = page.locator("dialog[open]");
  const history = page.locator(".backlog-overlay");
  const menu = page.locator(".menu-overlay");
  const guideButton = () => page.getByRole("button",{name:"操作说明"});
  const shot = name => process.env.SHOTS && page.screenshot({path:process.env.SHOTS + "/" + name + ".png"});

  await page.goto(base);
  await guideButton().click();
  await help.waitFor();
  assert(await help.getByText("手柄",{exact:true}).isVisible());
  await shot("guide-desktop");
  await page.setViewportSize({width:320,height:568});
  await shot("guide-mobile");
  assert(await help.locator(".panel").evaluate(el => el.clientWidth >= el.scrollWidth-1));
  await page.keyboard.press("Escape");
  await help.waitFor({state:"detached"});
  await page.setViewportSize({width:1280,height:768});
  await page.keyboard.press("ArrowDown");
  assert.equal(await focus(),"云存档");
  await page.keyboard.press("ArrowDown");
  assert.equal(await focus(),"新游戏");
  await input([13]);
  await page.waitForTimeout(250);
  assert.equal(await focus(),"读档");
  await input([13,0]);
  await input([0]);
  assert.equal(await page.locator(".overlay").count(),0);
  await input();
  await input([], [0,.82]);
  assert.equal(await focus(),"设定");
  await input([], [0,.45]);
  await input([], [0,.8]);
  assert.equal(await focus(),"设定");
  await input();
  await pad(13);
  assert.equal(await focus(),"回想");
  await input();
  await pad(13);
  assert.equal(await focus(),"追加");
  await pad(13);
  assert.equal(await focus(),"移植说明");
  await pad(13);
  assert.equal(await focus(),"章节选择");
  await input([0]);
  await page.getByRole("dialog",{name:"章节选择"}).waitFor();
  await page.waitForTimeout(100);
  assert.match(await focus(), /^IC/);
  // Capture focus at DOM removal time, before the next gamepad poll.
  await page.evaluate(() => {
    window.titleReturns = [];
    new MutationObserver(records => {
      for (const record of records) {
        if ([...record.removedNodes].some(n => n.classList?.contains("overlay"))) {
          window.titleReturns.push(document.activeElement.getAttribute("aria-label") || document.activeElement.innerText);
        }
      }
    }).observe(document.querySelector(".title-wrap"), { childList:true });
  });
  await input();
  await pad(1);
  assert.equal(await page.locator(".overlay").count(),0);
  assert.equal(await focus(), "章节选择");
  await pad(0);
  await pad(13);
  assert.match(await focus(), /^CC/);
  await pad(1);
  assert.equal(await focus(), "章节选择");
  assert.deepEqual(await page.evaluate(() => window.titleReturns), ["章节选择", "章节选择"]);
  await page.goto(base+"#scene=2003");
  await page.waitForSelector(".dialogue.revealed");
  const first=await state();
  await page.keyboard.press("F1");
  await help.waitFor();
  await page.keyboard.press("b");
  await page.keyboard.press("ArrowDown");
  assert.equal(await history.count(),0);
  await page.keyboard.press("F1");
  await help.waitFor({state:"detached"});
  await pad(8);
  await help.waitFor();
  await pad(13);
  await pad(1);
  await help.waitFor({state:"detached"});
  assert.deepEqual(await state(),first);
  await page.mouse.click(610,300,{button:"right"});
  await history.waitFor();
  await page.mouse.click(610,300,{button:"right"});
  await history.waitFor({state:"detached"});
  await page.mouse.wheel(0,-100);
  await history.waitFor();
  await pad(1);
  await history.waitFor({state:"detached"});
  await pad(2);
  await history.waitFor();
  await pad(2);
  await history.waitFor({state:"detached"});
  await pad(3);
  await page.locator(".hidden-dialogue").waitFor();
  await pad(0);
  assert.deepEqual(await state(),first);
  await pad(9);
  await menu.waitFor();
  assert.equal(await focus(),"继续");
  await page.keyboard.down("ArrowDown");
  const down=await focus();
  await page.keyboard.down("ArrowDown");
  assert.equal(await focus(),down);
  await page.keyboard.up("ArrowDown");
  await page.getByRole("button",{name:"设定"}).focus();
  await pad(0);
  const settings=page.getByRole("dialog",{name:"设定"});
  await settings.waitFor();
  await pad(13);
  assert.equal(await focus(),"现代");
  await pad(13);
  assert.equal(await focus(),"原版");
  await pad(0);
  assert.equal(await settings.getByRole("button",{name:"原版",exact:true}).getAttribute("aria-pressed"),"true");
  await pad(13);
  const slider=settings.locator('input[type="range"]').first();
  assert(await slider.evaluate(el=>el===document.activeElement));
  const original = Number(await slider.inputValue());
  await pad(14);
  assert(Number(await slider.inputValue()) < original);
  await pad(1);
  await settings.waitFor({state:"detached"});
  assert(await menu.isVisible());
  await guideButton().last().click();
  await help.waitFor();
  await page.keyboard.press("Escape");
  assert(await menu.isVisible());
  await pad(1);
  await menu.waitFor({state:"detached"});
  assert.deepEqual(await state(),first);
  await input([0]);
  const second = await state();
  assert.notDeepEqual(second, first);
  await page.waitForTimeout(300);
  assert.deepEqual(await state(),second);
  await input();

  await beforeStop(page);
  for(let i=0;i<4 && !await page.locator(".story-choices").count();i++) await pad(0);
  await page.locator(".story-choices").waitFor();
  await input([13]);
  const selected = await focus();
  assert.equal(selected,"去编辑部露面");
  await page.waitForTimeout(200);
  assert.equal(await focus(),selected);
  await input();
  await pad(0);
  await page.waitForFunction(()=>window.__wa2?.scene==="2501");
  assert.deepEqual(errors, []);
  console.log("Controller, keyboard, pointer and modal checks passed");
} finally { await browser.close(); }
