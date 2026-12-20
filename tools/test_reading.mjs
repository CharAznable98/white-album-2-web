import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { beforeStop } from "./story_fixture.mjs";
import { newRoute } from "../src/engine/flow.ts";

const base = process.env.BASE ?? "http://localhost:4174/";
const executablePath = process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium", "/usr/bin/google-chrome",
].find(existsSync);
const browser = await chromium.launch({ executablePath });
const phones = [[320, 568], [360, 800], [390, 844], [430, 932], [768, 1024],
  [1024, 768], [568, 320], [844, 390]];
const desktops = [[1366, 768], [1920, 1080], [2560, 1080]];
const errors = [];
const viewport = ([width, height]) => ({ width, height });
const inspect = async (page, size, mode) => {
  await page.setViewportSize(viewport(size));
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const result = await page.evaluate(mode => {
    const targets = [...document.querySelectorAll(".topbar button, .story-choices button, .dialogue-replay")];
    const bad = [];
    const el = document.querySelector(mode === "line" ? ".dialogue-body" : ".story-choices button");
    for (const node of [...targets, el]) {
      const r = node.getBoundingClientRect();
      if (r.left < -1 || r.top < -1 || r.right > innerWidth+1 || r.bottom > innerHeight+1 ||
        r.width < 44 || r.height < 44 || node.scrollWidth > node.clientWidth + 1) bad.push(node.className || node.innerText);
      if (node.tagName === "BUTTON") {
        const at = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2);
        if (!node.contains(at)) bad.push("overlap " + node.innerText);
      }
    }
    return {
      size: innerWidth + "x" + innerHeight, mode, font: parseFloat(getComputedStyle(el).fontSize),
      minHeight: Math.min(...targets.map(b=>b.getBoundingClientRect().height)), bad,
    };
  }, mode);
  console.log(result);
  assert(result.font >= 18);
  assert.deepEqual(result.bad, []);
  if (process.env.SHOTS && [320, 390, 844, 1366, 768].includes(size[0])) {
    await page.screenshot({ path: process.env.SHOTS + "/" + mode + "-" + size[0] + ".png" });
  }
};

async function swipe(page, start, end) {
  const session = await page.context().newCDPSession(page);
  const send = (type, y) => session.send("Input.dispatchTouchEvent", { type, touchPoints: y ? [{ x: 172, y }] : [] });
  await send("touchStart", start);
  await send("touchMove", (start + end) / 2);
  await send("touchMove", end);
  await send("touchEnd");
  await session.detach();
}

try {
  for (const [mobile,sizes] of [[true,phones],[false,desktops]]) {
    const page = await browser.newPage({
      viewport: viewport(sizes[0]), isMobile: mobile, hasTouch: mobile,
      reducedMotion: "reduce", serviceWorkers: "block",
    });
    page.setDefaultTimeout(12000);
    page.on("pageerror", e => { errors.push(e.message); console.error(e.message); });
    await page.goto(base);
    await page.waitForSelector(".title-logo");
    await page.waitForFunction(() => [...document.querySelectorAll(".title-wrap img")].every(el=>el.naturalWidth > 0));
    for (const size of sizes) {
      await page.setViewportSize(viewport(size));
      const valid = await page.evaluate(() => [...document.querySelectorAll(".title-logo, .title-wrap .menu button")].every(el => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.bottom <= innerHeight && r.right <= innerWidth && r.height >= 44;
      }));
      assert(valid, "title clipping at " + size.join("x"));
      if (process.env.SHOTS && [390,844,1366].includes(size[0])) {
        await page.screenshot({path:process.env.SHOTS+"/title-"+size[0]+".png"});
      }
    }
    await page.goto(base+"#scene=2003");
    await page.waitForSelector(".dialogue.revealed");
    if (process.env.SHOTS) await page.locator(".story-date").waitFor({state:"detached"});
    const first = await page.evaluate(() => window.__wa2.idx);
    const plays = await page.evaluate(() => window.__wa2.voicePlays);
    await page.getByRole("button", {name: "重听本句"}).click();
    await page.waitForFunction(n => window.__wa2.voicePlays > n, plays);
    for (const size of sizes) await inspect(page, size, "line");
    assert.equal(await page.evaluate(() => window.__wa2.idx), first);
    if (mobile) {
      await page.setViewportSize(viewport([390,844]));
      await swipe(page, 215, 110);
      await page.locator(".backlog-overlay").waitFor();
      await page.keyboard.press("Escape");
      await swipe(page, 120, 225);
      await page.locator(".hidden-dialogue").waitFor();
      await page.touchscreen.tap(157, 305);
      await page.locator(".hidden-dialogue").waitFor({state:"detached"});
      assert.equal(await page.evaluate(() => window.__wa2.idx), first);
      await page.touchscreen.tap(220, 360);
      await page.waitForFunction(idx => window.__wa2.idx !== idx, first);
    }
    await beforeStop(page);
    for (let i = 0; i < 3 && !(await page.locator(".story-choices").count()); i++) {
      await page.keyboard.press("Space");
      await page.waitForTimeout(100);
    }
    await page.locator(".story-choices").waitFor();
    assert.equal(await page.locator(".story-choices button").count(), 3);
    for (const size of sizes) await inspect(page, size, "choice");
    if (mobile) {
      await page.setViewportSize(viewport([390,844]));
      await page.getByRole("button",{name:"去编辑部露面"}).tap();
    } else {
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
    }
    await page.waitForFunction(() => window.__wa2?.scene==="2501");
    if (mobile) {
      const scene = "5000";
      const program = JSON.parse(readFileSync("public/data/scenario/5000.json", "utf8"));
      const tokens = readFileSync("public/data/scripts/root/5000.txt", "utf8").split(",");
      // Stress the largest individual paragraph. The rest of this page
      // should not become readable before its authored click stops.
      const {idx,paragraph}=program.ops.flatMap((o,idx)=>o.t==="line"?
        tokens[o.token].split("\\k").map((text,paragraph)=>({idx,paragraph,length:text.length})):[])
        .sort((a,b)=>b.length-a.length)[0];
      assert(idx > 0);
      await page.evaluate(blob => {
        localStorage.setItem("wa2.save.auto", JSON.stringify(blob));
        localStorage.setItem("wa2.settings", JSON.stringify({textSize:150}));
      }, {scene,scope:"root",idx,paragraph,cursor:{kind:"line",token:program.ops[idx].token},
        route:newRoute(),sprites:{},bg:null,filter:null,at:"",label:""});
      await page.goto(base+"?reader-fixture=long");
      await page.getByRole("button",{name:/自动档/}).click();
      await page.waitForSelector(".dialogue.has-more.revealed");
      assert((await page.locator(".dialogue-body").evaluate(el=>parseFloat(getComputedStyle(el).fontSize))) >= 27);
      for(let i=0; i<25 && await page.evaluate(()=>window.__wa2.truncated); i++){
        await page.keyboard.press("Space");
        assert.equal(await page.evaluate(()=>window.__wa2.idx), idx);
      }
      assert.equal(await page.evaluate(()=>window.__wa2.truncated), false);
      await page.keyboard.press("Space");
      await page.waitForFunction(({idx,paragraph}) => window.__wa2.idx !== idx ||
        window.__wa2.paragraph===paragraph+1, {idx,paragraph});
      for (const [scene, tag] of [["1001", "<R机场|这里>"], ["2516", "<F28"]]) {
        const script = readFileSync("public/data/scripts/root/" + scene + ".txt", "utf8").split(",");
        const commands = JSON.parse(readFileSync("public/data/scenario/" + scene + ".json", "utf8")).ops;
        const idx = commands.findIndex(o => o.t === "line" && script[o.token].includes(tag));
        assert(idx >= 0);
        await page.evaluate(blob => localStorage.setItem("wa2.save.auto", JSON.stringify(blob)),
          {scene,scope:"root",idx,route:newRoute(),sprites:{},bg:null,filter:null,at:"",label:""});
        await page.goto(base+"?reader-fixture="+scene);
        await page.getByRole("button",{name:/自动档/}).click();
        await page.waitForSelector(".dialogue.revealed");
        if (scene==="1001") {
          assert.equal(await page.locator("ruby rt").first().textContent(), "这里");
          assert.equal(await page.locator("ruby").first().textContent(), "机场这里");
        } else {
          const ratio = await page.locator(".dialogue-body").evaluate(el =>
            parseFloat(getComputedStyle(el.querySelector("span[style]")).fontSize) / parseFloat(getComputedStyle(el).fontSize));
          assert(Math.abs(ratio - 1.4) < .01);
        }
      }
    }
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log("Responsive reading checks passed");
} finally {
  await browser.close();
}
