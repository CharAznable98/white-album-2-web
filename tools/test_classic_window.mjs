import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, firefox } from "playwright-core";
import { previewFast } from "./preview_fast.mjs";

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const errors=[];
const desktop=[[1280,720],[1280,800],[1920,1080],[2560,1080],[900,550]];
const sizes=[[196,422],[240,320],[320,160],[320,568],[390,844],[568,320],[844,390],[768,1024],[1280,720]];
const approx=(actual,expected,tolerance=.08)=>assert(Math.abs(actual-expected)<=tolerance,actual+" vs "+expected);
const button=(p,name)=>p.getByRole("button",{name,exact:true}).last();
const resize=async (p,[width,height])=>{
  await p.setViewportSize({width,height});
  await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
};
const page=async browser=>{
  const p=await browser.newPage({viewport:{width:1280,height:720},reducedMotion:"reduce",
    isMobile:browser.browserType()===chromium,hasTouch:true,locale:"zh-CN",serviceWorkers:"block"});
  p.setDefaultTimeout(8000);
  p.on("pageerror",e=>errors.push(e.message));
  return p;
};

async function plateStyle(el,level) {
  const style=await el.evaluate(el=>{
    const fill=getComputedStyle(el,"::before"), trim=getComputedStyle(el,"::after");
    return [fill.backgroundImage,Number(fill.opacity),trim.backgroundImage,Number(trim.opacity)];
  });
  assert(style[0].includes(new URL("assets/bgs/root/sys_00001.png",base).href));
  assert(style[2].includes(new URL("assets/bgs/root/sys_00000.png",base).href));
  approx(style[1],Math.min(1,207/255*level/90),.00001);
  assert.equal(style[3],1);
}

async function geometry(p) {
  for(const size of desktop) {
    await resize(p,size);
    const [w,h]=size;
    const k=Math.min(w/1280,h/720);
    const rect=await p.locator(".dialogue .window-plate").boundingBox();
    const text=await p.locator(".dialogue-body").boundingBox();
    approx(rect.x,(w-1280*k)/2+16*k);
    approx(rect.y,(h-720*k)/2+496*k);
    approx(rect.width,1248*k);
    approx(rect.height,208*k);
    approx(text.x,rect.x+258*k);
    approx(text.y,rect.y+40*k);
  }
}

async function preferences(browser) {
  const p=await page(browser);
  const loaded=new Set();
  p.on("response",r=>{if (r.ok() && /sys_0000[01]\.png$/.test(r.url())) loaded.add(r.url());});
  await p.goto(base+"#scene=2003");
  await p.waitForSelector(".dialogue.revealed");
  const original=await p.evaluate(()=>window.__wa2.idx);
  const open=async()=>{
    if (await p.locator(".toolbar-toggle").isVisible()) await p.locator(".toolbar-toggle").tap();
    await button(p,"菜单").tap();
    await button(p,"设定").tap();
  };
  const close=async()=>{
    await button(p,"关闭").tap();
    await p.keyboard.press("Escape");
    // Closing the last overlay retires a same-document history entry.
    // Wait for the browser to finish that traversal before forcing reload.
    await p.waitForFunction(()=>!history.state?.__wa2Back && !document.querySelector(".overlay"));
  };
  const plate=p.locator(".dialogue .window-plate");
  const preview=p.locator(".reading-preview .window-plate");
  await open();
  assert.equal(await button(p,"现代").getAttribute("aria-pressed"),"true");
  await button(p,"原版").tap();
  const alpha=p.getByRole("slider",{name:"不透明度"});
  for (const [key,level] of [[null,90],["Home",40],["End",100],["ArrowLeft",95],["ArrowLeft",90]]) {
    if (key) await alpha.press(key);
    await plateStyle(plate,level);
    await plateStyle(preview,level);
  }
  await close();
  assert.equal(await p.evaluate(()=>window.__wa2.idx),original);
  assert.equal(loaded.size,2);
  await p.reload();
  await p.waitForSelector(".classic-window .dialogue.revealed");
  await geometry(p);
  await open();
  await button(p,"恢复默认").tap();
  assert.equal(await p.locator(".classic-window").count(),0);
  await close();
  await p.evaluate(()=>localStorage.setItem("wa2.settings",JSON.stringify({windowStyle:"invalid"})));
  await p.reload();
  await p.waitForSelector(".dialogue.revealed");
  assert.equal(await p.locator(".classic-window").count(),0);
  console.log("Classic artwork, opacity, preview, reset and geometry passed",desktop.length,"viewports");
}

async function enlarged(browser) {
  const p=await page(browser);
  await p.goto(base);
  await p.evaluate(()=>localStorage.setItem("wa2.settings",JSON.stringify({
    windowStyle:"classic",textSize:150,lineSpacing:150,fontFamily:"serif",
  })));
  for(const scene of ["2003","5000"]) {
    await p.goto(base+"?classic="+scene+"#scene="+scene);
    await p.waitForSelector(".classic-window .dialogue.revealed");
    for(const size of sizes) {
      await resize(p,size);
      const actual=await p.locator(".dialogue").evaluate(article=>{
        const rect=article.querySelector(".window-plate").getBoundingClientRect();
        const color=getComputedStyle(article.querySelector(".window-plate")).backgroundColor;
        const text=article.querySelector(".dialogue-body");
        const issues=[];
        for(const el of article.querySelectorAll(".dialogue-body,.dialogue-replay")) {
          const r=el.getBoundingClientRect();
          if (r.left<-.5 || r.right>innerWidth+.5 || r.bottom>innerHeight+.5 ||
              !el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))) issues.push(el.className);
        }
        if(text.clientHeight<parseFloat(getComputedStyle(text).fontSize)-1 || text.scrollWidth>text.clientWidth+1)
          issues.push("text clipped");
        return {issues,box:[rect.left,rect.top,rect.width,rect.height],color};
      });
      assert.deepEqual(actual.issues,[],scene+" "+size.join("x"));
      if (scene==="5000") {
        assert.deepEqual(actual.box,[0,0,...size]);
        assert.match(actual.color,/^rgba\(0, 0, 0, 0\.52/);
      } else await plateStyle(p.locator(".dialogue .window-plate"),90);
    }
  }
  console.log(browser.browserType().name(),"large text, touch targets and full novel plate passed",sizes.length,"sizes");
}
try {
  const chrome=await chromium.launch({executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/google-chrome","/usr/bin/chromium",
  ].find(existsSync)});
  try {await preferences(chrome);await enlarged(chrome);} finally {await chrome.close();}
  const ff=await firefox.launch({firefoxUserPrefs:{"font.minimum-size.zh-CN":26,"font.minimum-size.x-western":26}});
  try {await enlarged(ff);} finally {await ff.close();}
  assert.deepEqual(errors,[]);
} finally {await server?.close();}
