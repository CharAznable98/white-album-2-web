import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { dialogue } from "../src/engine/text.ts";
import { previewFast } from "./preview_fast.mjs";
import { beforeStop } from "./story_fixture.mjs";

// Retain hard line breaks and count lengths only. The text shown in the
// capacity probe is neutral full-width text; no scenario strings are logged.
const data=path=>readFileSync(new URL("../public/data/"+path,import.meta.url),"utf8");
const scenes=JSON.parse(data("manifest.json")).scripts.root;
const lines=[];
for (const scene of scenes) {
  const {ops,pages}=JSON.parse(data("scenario/"+scene+".json"));
  const tokens=data("scripts/root/"+scene+".txt").split(",");
  for (const [i,op] of ops.entries()) {
    if (op.t!=="line" || pages?.[i]?.novel) continue;
    const before=(pages?.[i]?.before??[]).map(t=>tokens[t]).join("");
    const {text,runs}=dialogue(before+tokens[op.token]);
    lines.push({lengths:text.split("\n").map(s=>s.length),formatted:runs.length>0});
  }
}
const plain=lines.filter(l=>!l.formatted);
const lengths=lines.flatMap(l=>l.lengths).sort((a,b)=>a-b);
assert(plain.length>70000);
const p99=lengths[Math.floor(lengths.length*.99)];
console.log({ordinary:lines.length,unformatted:plain.length,p99,longerThanThree:lines.filter(l=>l.lengths.length>3).length});

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const baseArt=new URL("assets/bgs/root/sys_00001.png",base).href;
const baseHash=createHash("sha256").update(readFileSync(new URL("../public/assets/bgs/root/sys_00001.png",import.meta.url))).digest("hex");
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync)});
const sizes=[[1024,768],[1280,720],[1366,768],[1440,900],[1920,1080],[2560,1440],[3440,1440]];
const approx=(n,want)=>assert(Math.abs(n-want)<.1,n+" vs "+want);
try {
  const page=await browser.newPage({locale:"zh-CN",serviceWorkers:"block",reducedMotion:"reduce",hasTouch:true});
  page.setDefaultTimeout(7000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route(/\.(png|webp|jpe?g|gif)(\?|$)/i,r=>
    /\/sys_\d+\.png/.test(r.request().url()) ? r.continue() : r.fulfill({
      contentType:"image/svg+xml",
      body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#9bb3ca"/></svg>',
    }));
  await page.goto(base+"#scene=2003");
  await page.waitForSelector(".dialogue.revealed");
  await page.evaluate(async()=>{
    await document.querySelector(".topbar img").decode();
    document.querySelector(".dialogue-speaker").textContent="读者";
    document.querySelector(".dialogue-body > div").textContent=Array(3).fill("春".repeat(25)).join("\n");
  });
  const resize=async(width,height)=>{
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  };
  const controls=async(count=9)=>{
    if (await page.locator(".toolbar-toggle").isVisible()) await page.locator(".toolbar-toggle").tap();
    const results=await page.locator(".topbar button[data-tool]").evaluateAll(buttons=>buttons.map(b=>{
      const {left,top,width,height}=b.getBoundingClientRect();
      return width>=44 && height>=44 && b.getAttribute("aria-label") &&
        document.elementFromPoint(left+width/2,top+height/2)?.closest("button")===b &&
        getComputedStyle(b,"::before").backgroundImage.includes("sys_00010.png");
    }));
    assert(results.length===count && results.every(Boolean),JSON.stringify([page.viewportSize(),results]));
  };
  for (const [width,height] of sizes) {
    await resize(width,height);
    await controls();
    const m=await page.evaluate(async ({max,baseArt,baseHash})=>{
      const body=document.querySelector(".dialogue-body"), plate=document.querySelector(".window-plate");
      const r=body.getBoundingClientRect(),style=getComputedStyle(body),lh=parseFloat(style.lineHeight);
      // Use actual browser wrapping and the same padding as the text block.
      const probe=body.cloneNode(false);
      probe.style.cssText="position:fixed;top:0;left:0;height:auto;max-height:none;visibility:hidden";
      probe.style.width=r.width+"px";
      for(let n=0;n<=max;n++) {
        const row=document.createElement("div");
        row.textContent="春".repeat(n);
        probe.append(row);
      }
      body.after(probe);
      const rows=Array.from(probe.children,row=>Math.max(1,Math.round(row.getBoundingClientRect().height/lh)));
      probe.remove();
      const background=getComputedStyle(plate,"::before").backgroundImage;
      const source=/^url\("(.+)"\)$/.exec(background)?.[1];
      let valid=source===baseArt;
      if (source?.startsWith("blob:")) {
        const bytes=await (await fetch(source)).arrayBuffer();
        const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
        valid=Array.from(digest,n=>n.toString(16).padStart(2,"0")).join("")===baseHash;
      }
      return {
        font:parseFloat(style.fontSize),rows,visible:r.height/lh,overflow:body.scrollHeight-body.clientHeight,
        height:plate.getBoundingClientRect().height,width:r.width,
        clear:document.querySelector(".dialogue-speaker").getBoundingClientRect().right<=r.left &&
          document.querySelector(".dialogue-replay").getBoundingClientRect().left>=r.right,
        art:valid && getComputedStyle(plate).maskImage.includes(background) &&
          getComputedStyle(plate,"::after").backgroundImage.includes("sys_00000.png"),
      };
    },{max:lengths.at(-1),baseArt,baseHash});
    const capacity=m.rows.lastIndexOf(1);
    const fit=plain.filter(l=>l.lengths.reduce((sum,n)=>sum+m.rows[n],0)<=3).length;
    console.log(width+"x"+height,{font:m.font,body:Math.round(m.width),capacity,fit,
      stageHeightPercent:+(100*m.height/height).toFixed(2)});
    assert(m.font>Math.min(26,.0295*Math.min(width,height)));
    assert(m.height<=.29*height && m.art && m.clear && m.overflow<=1);
    approx(m.visible,3);
    assert(capacity>=p99 && capacity<=38 && fit/plain.length>.999);
    for (const ratio of [.9,1.5,1]) {
      const n=await page.locator(".reading-layer").evaluate((el,ratio)=>{
        el.style.setProperty("--type-ratio",String(ratio));
        return parseFloat(getComputedStyle(el.querySelector(".dialogue-body")).fontSize);
      },ratio);
      approx(n,m.font*ratio);
    }
  }
  for(const [w,h,expected,count] of [[320,568,18,5],[390,844,19.5,5],[568,320,18,9],[844,390,18,5]]) {
    await resize(w,h);
    await controls(count);
    approx(await page.locator(".dialogue-body").evaluate(el=>parseFloat(getComputedStyle(el).fontSize)),expected);
  }
  await resize(1280,720);
  const [x,y,w,h,font]=await page.locator(".reading-layer").evaluate(layer=>{
    layer.classList.add("classic-window");
    const {x,y,width,height}=layer.querySelector(".window-plate").getBoundingClientRect();
    return [x,y,width,height,parseFloat(getComputedStyle(layer.querySelector(".dialogue-body")).fontSize)];
  });
  [x,y,w,h,font].forEach((value,i)=>approx(value,[16,496,1248,208,20][i]));

  await beforeStop(page);
  for(let i=0;i<3 && !(await page.locator(".story-choices").count());i++) await page.keyboard.press("Space");
  const choices=page.locator(".story-choices button");
  await choices.first().waitFor();
  assert.equal(await choices.count(),3);
  assert(await choices.evaluateAll(buttons=>buttons.every(b=>getComputedStyle(b).backgroundImage.includes("sys_00200.png"))));
  await page.keyboard.press("ArrowDown");
  assert.match(await page.locator('.story-choices [data-highlighted="true"]').evaluate(b=>getComputedStyle(b).backgroundPositionY),/^50%/);

  await page.route("**/sys_00010.png",r=>r.abort());
  await page.goto(base+"?missingControls=1#scene=2003");
  await page.waitForSelector(".topbar[data-fallback] button span");
  assert(await page.getByRole("button",{name:"菜单",exact:true}).isVisible());
  assert.deepEqual(errors,[]);
  console.log("Desktop capacity, reading controls, choice art, phone and classic sizes passed");
} finally {
  await browser.close();
  await server?.close();
}
