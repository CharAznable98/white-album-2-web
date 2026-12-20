import { beforeStop } from "./story_fixture.mjs";
/** Headless acceptance run: click through title → game, save/load, menus. */
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";

const SHOTS = decodeURIComponent(new URL("./shots/", import.meta.url).pathname).replace(/^\/([A-Z]:)/, "$1");
mkdirSync(SHOTS, { recursive: true });

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const BASE = process.env.BASE ?? "http://127.0.0.1:4173/";

const browser = await chromium.launch({ executablePath: CHROME, headless: true });

async function session(name, viewport) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.on("console", (m) => {
    if (m.type() === "error") console.log(`[${name}] console.error:`, m.text());
  });
  page.on("response", (r) => {
    if (r.status() === 404) console.log(`[${name}] 404 ${r.url()}`);
  });
  page.on("pageerror", (e) => console.log(`[${name}] pageerror:`, e.message));
  const shot = async (tag) => {
    await page.screenshot({ path: `${SHOTS}${name}_${tag}.png` });
    console.log(`shot ${name}_${tag}`);
  };
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  return { page, shot, ctx };
}

// ---- session 0: deep link drops into the named scene
{
  const { page } = await session("deep", { width: 1280, height: 800 });
  await page.goto(BASE + "#scene=2019", { waitUntil: "networkidle" });
  // hash-only navigation does not remount App; reload so the boot effect sees it
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(900);
  const ds = await page.evaluate(() => window.__wa2?.scene ?? null);
  console.log("deep link scene:", ds);
  await page.evaluate(() => { window.location.hash = "#scene=2501"; });
  await page.waitForTimeout(700);
  const hj = await page.evaluate(() => window.__wa2?.scene ?? null);
  console.log("hashchange jump:", hj);
  // service worker: a controlled visit + offline reload must still boot
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  await page.context().setOffline(true);
  await page.reload({ waitUntil: "load" }).catch(() => undefined);
  await page.waitForTimeout(900);
  const offline = await page.evaluate(
    () => !!document.querySelector(".title-wrap") || !!document.querySelector(".topbar"),
  );
  console.log("offline boot:", offline);
  await page.context().setOffline(false);
  await page.close();
}

// ---- session 1: 1280x800 full flow
{
  const { page, shot } = await session("desk", { width: 1280, height: 800 });
  await shot("01_title");
  await page.getByRole("button", { name: "新游戏" }).click();
  await page.waitForTimeout(2500); // movie mv01 plays
  const mv = await page.evaluate(() => {
    const v = document.querySelector("video");
    return v ? { t: +v.currentTime.toFixed(2), paused: v.paused, w: v.videoWidth } : null;
  });
  console.log("movie element:", JSON.stringify(mv));
  await shot("02_movie");
  // advance through the scene
  for (let i = 0; i < 14; i += 1) {
    await page.mouse.click(640, 400);
    await page.waitForTimeout(220);
  }
  await shot("03_lines");
  // menu → save → load
  const menuBtn = page.getByRole("button", { name: "菜单" });
  if ((await menuBtn.count()) === 0) {
    console.log("in-game UI gone (scene ended?) — re-enter");
    await page.getByRole("button", { name: "新游戏" }).click();
    await page.waitForTimeout(1200);
  }
  await menuBtn.click();
  await page.waitForTimeout(300);
  await shot("04_menu");
  // settings reachable from the in-game menu
  await page.getByRole("button", { name: "设定" }).first().click();
  await page.waitForTimeout(250);
  await shot("04b_settings_game");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);
  await page.locator(".slot").nth(0).getByRole("button", { name: "存", exact: true }).click();
  await page.waitForTimeout(200);
  await page.locator(".slot").nth(0).getByRole("button", { name: "读", exact: true }).click();
  await page.waitForTimeout(800);
  await shot("05_loaded");
  // backlog via the B key, then Esc priority (closes backlog, not menu)
  await page.keyboard.press("b");
  await page.waitForTimeout(250);
  await shot("05b_backlog_key");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  const backlogClosed = (await page.locator(".panel h2", { hasText: "历史" }).count()) === 0;
  const menuStayed = (await page.getByRole("button", { name: "回到标题" }).count()) === 0;
  console.log("esc closes backlog w/o menu:", backlogClosed && menuStayed);
  await page.keyboard.press("b");
  await page.waitForTimeout(200);
  await page.keyboard.press("b");
  await page.waitForTimeout(200);
  // settings
  await page.getByRole("button", { name: "菜单" }).click();
  await page.waitForTimeout(200);
  await page.getByRole("button", { name: "回到标题" }).click();
  await page.waitForTimeout(400);
  // chapter select overlay: open, shoot, then actually take all three chapters
  await page.getByRole("button", { name: "章节选择" }).click();
  await page.waitForTimeout(250);
  await shot("06b_chapters");
  for (const [name, want] of [
    ["IC 篇 · 雪菜线起点", "1001"],
    ["CC 篇 · 四人分歧起点", "2001"],
    ["Coda 篇 · 终章起点", "3001"],
  ]) {
    await page.getByRole("button", { name }).click();
    await page.waitForTimeout(700);
    const got = await page.evaluate(() => window.__wa2?.scene ?? null);
    console.log(`chapter ${name}:`, got, got === want ? "ok" : `EXPECTED ${want}`);
    await page.getByRole("button", { name: "菜单" }).click();
    await page.waitForTimeout(200);
    await page.getByRole("button", { name: "回到标题" }).click();
    await page.waitForTimeout(400);
    await page.getByRole("button", { name: "章节选择" }).click();
    await page.waitForTimeout(250);
  }
  await page.mouse.click(20, 20); // dismiss the still-open chapter overlay
  await page.waitForTimeout(200);
  await page.getByRole("button", { name: "设定" }).click();
  await page.waitForTimeout(300);
  await shot("06_settings");
  await page.getByRole("button", { name: "关闭" }).click();
  await page.waitForTimeout(200);
  // manual
  await page.getByRole("button", { name: "手册" }).click();
  await page.waitForTimeout(600);
  await shot("07_manual");
  // manual frameset navigates: menu link swaps the main frame
  const menuFrame = page.frames().find((f) => f.name() === "menu");
  const mainFrame = page.frames().find((f) => f.name() === "main");
  if (menuFrame && mainFrame) {
    const before = await mainFrame.evaluate(() => document.body.innerText.slice(0, 30));
    await menuFrame.locator("a").nth(1).click();
    await page.waitForTimeout(500);
    const after = await mainFrame.evaluate(() => document.body.innerText.slice(0, 30));
    console.log("manual nav swaps main frame:", before !== after);
  }
  await page.getByRole("button", { name: "关闭" }).click();
  await page.waitForTimeout(200);
  // gallery
  await page.getByRole("button", { name: "回想" }).first().click();
  await page.waitForTimeout(800);
  await shot("08_gallery");
  await page.getByRole("button", { name: "关闭" }).click();
  await page.waitForTimeout(200);
  // continue from save (title 读档 resumes the last in-game save)
  await page.getByRole("button", { name: "读档" }).click();
  await page.waitForTimeout(1200);
  await shot("09_continue");
  const resumedLine = await page.evaluate(
    () => document.querySelector(".sr-only")?.textContent?.trim() ?? "",
  );
  console.log("resume shows a line:", resumedLine.length > 0);
  // auto + choices: advance far to find a choice
  for (let i = 0; i < 40; i += 1) {
    await page.mouse.click(640, 400);
    await page.waitForTimeout(120);
  }
  await shot("10_deep");
  const voice = await page.evaluate(() =>
    [...document.querySelectorAll("audio")].filter((a) => !a.paused && a.currentTime > 0).length);
  console.log("audible voice elements:", voice);
  await shot("10b_choice");
  await beforeStop(page);
  // Advance from the last line before the branch using normal input.
  let st = await page.evaluate(() => window.__wa2 ?? null);
  for (let i = 0; i < 3000 && !(st && st.choices); i += 1) {
    await page.mouse.click(640, 400);
    await page.waitForTimeout(45);
    st = await page.evaluate(() => window.__wa2 ?? null);
  }
  console.log("choice state:", JSON.stringify(st && { n: st.choices, scene: st.scene }));
  if (st && st.choices) await shot("10b2_choices");
  const cvBox = await page.locator("canvas[role=img]").boundingBox();
  const sc = cvBox ? cvBox.width / 1280 : 1;
  const ox = cvBox ? cvBox.x : 0;
  const oy = cvBox ? cvBox.y : 0;
  if (st && st.choices && st.rects && st.rects[0]) {
    const [x, y, w, h] = st.rects[0];
    await page.mouse.click(ox + (x + w / 2) * sc, oy + (y + h / 2) * sc);
    await page.waitForTimeout(800);
    await shot("10c_after_choice");
  }
  // The third option leads to more dialogue before the work/stay choice.
  await beforeStop(page);
  await page.waitForTimeout(700);
  for (let i = 0; i < 3000; i += 1) {
    st = await page.evaluate(() => window.__wa2 ?? null);
    if (st && st.choices) break;
    await page.mouse.click(640, 400);
    await page.waitForTimeout(45);
  }
  if (st && st.choices && st.rects && st.rects.length >= 3) {
    // keyboard-pick the last option: deterministic against letterboxing
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(600);
    for (let i=0;i<100 && !await page.evaluate(()=>window.__wa2?.choices);i++) {
      await page.keyboard.press("Space");
      await page.waitForTimeout(35);
    }
    const sub = await page.evaluate(() => window.__wa2?.choices ?? 0);
    const subScene = await page.evaluate(() => window.__wa2?.scene ?? null);
    console.log("sub choice set:", sub, "scene:", subScene);
    if (sub) await shot("10d_subchoice");
  }
  // ending card: 2413 (chiaki end) holds a named card before the title
  await beforeStop(page, "2413", -1);
  await page.waitForTimeout(600);
  await page.keyboard.press("Space");
  await page.keyboard.press("Space");
  await page.locator(".endcard").waitFor({timeout:5000});
  const endCard = await page.locator(".endcard b").count();
  console.log("end card:", endCard ? await page.locator(".endcard b").innerText() : null);
  if (endCard) await shot("10e_endcard");
}

// ---- session 2: small window layout
{
  const { page, shot } = await session("small", { width: 900, height: 620 });
  await shot("11_title_small");
  await page.getByRole("button", { name: "新游戏" }).click();
  await page.waitForTimeout(1500);
  await page.mouse.click(450, 300);
  await page.waitForTimeout(400);
  await shot("12_game_small");
  await page.getByRole("button", { name: "菜单" }).click();
  await page.waitForTimeout(300);
  await shot("13_menu_small");
  // autosave entry on the title after a played session
  await page.getByRole("button", { name: "回到标题" }).click();
  await page.waitForTimeout(400);
  console.log("autosave offered on title:", (await page.getByRole("button", { name: /自动档/ }).count()) > 0);
}

await browser.close();
console.log("accept done");
