import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, firefox, webkit } from "playwright-core";
import { previewFast } from "./preview_fast.mjs";

const server=process.env.BASE ? null : await previewFast(0);
const base=process.env.BASE ?? server.resolvedUrls.local[0];
const executablePath=process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync);
const sizes=[
  [854,384,"rail"],[844,390,"rail"],[932,430,"rail"],[667,375,"fold"],[640,360,"fold"],
  [568,320,"fold"],[320,160,"fold"],[480,320,"fold"],[812,375,"rail"],[896,414,"rail"],
  [390,844,"portrait"],[320,568,"portrait"],[196,422,"portrait"],[768,1024,"portrait"],
  [1024,768,"desktop"],[960,600,"desktop"],[1280,720,"desktop"],[1366,768,"desktop"],
  [1920,1080,"desktop"],[2560,1080,"desktop"],[3440,1440,"desktop"]
];

async function check(engine) {
  const browser=await engine.launch(engine===chromium?{executablePath}:{});
  try {
    const page=await browser.newPage({viewport:{width:854,height:384},hasTouch:true,
      isMobile:engine!==firefox,reducedMotion:"reduce",serviceWorkers:"block"});
    page.setDefaultTimeout(7000);
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    const bar=page.locator(".topbar"), toggle=bar.locator("[aria-expanded]");
    const resize=async(width,height)=>{
      await page.setViewportSize({width,height});
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    };
    const shot=async name=>{
      if(process.env.SHOTS && engine===chromium)
        await page.screenshot({path:process.env.SHOTS+"/"+name+".png"});
    };
    await page.goto(base+"#scene=1002");
    await page.waitForSelector(".dialogue.revealed");
    for(let n=0;n<2;n++){
      const idx=await page.evaluate(()=>window.__wa2.idx);
      await page.keyboard.press("Space");
      await page.waitForFunction(idx=>window.__wa2.idx!==idx,idx);
      await page.waitForSelector(".dialogue.revealed");
    }
    const index=()=>page.evaluate(()=>window.__wa2.idx);
    assert.equal(await index(),23);
    if(engine===chromium){
      await page.keyboard.press("f");
      await page.waitForFunction(()=>!!document.fullscreenElement);
    }
    await page.waitForTimeout(500);
    const inspect=async(layout,expanded=false)=>{
      // A touch can keep :active for a short interval after touchend.
      await page.waitForFunction(()=>!document.querySelector(".topbar:active"));
      const actual=await bar.evaluate(el=>{
        const box=el.getBoundingClientRect(), w=innerWidth,h=innerHeight;
        const overlap=[...document.querySelectorAll(".dialogue-body,.dialogue-cue,.dialogue-replay,.dialogue-speaker")].some(node=>{
          const r=node.getBoundingClientRect();
          return r.left<box.right && r.right>box.left && r.top<box.bottom && r.bottom>box.top;
        });
        const buttons=[...el.querySelectorAll("button")];
        const hits=buttons.every(b=>{
          const r=b.getBoundingClientRect();
          return r.width>=43.99 && r.height>=43.99 && r.left>=0 && r.top>=0 &&
            r.right<=w+.01 && r.bottom<=h+.01 && b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        });
        return {layout:el.dataset.layout,hits,overlap,count:buttons.length,alpha:+getComputedStyle(el).opacity,
          left:box.left,top:box.top,face:el.contains(document.elementFromPoint(w*.55,h*.07))};
      });
      const {width,height}=page.viewportSize(),msg=JSON.stringify({width,height,actual});
      assert(!actual.face && actual.hits && !actual.overlap,msg);
      assert.equal(actual.layout,layout,msg);
      assert(actual.alpha>0 && actual.alpha<1,msg);
      if(layout==="rail") assert(actual.left>=(width+height*16/9)/2-.1 && actual.count===5,msg);
      if(layout==="desktop") assert(actual.top>=height*.72 && actual.count===9,msg);
      if(layout==="fold") assert.equal(actual.count,expanded?(width>=540?10:6):1,msg);
    };
    for(const [w,h,layout] of sizes) {
      await resize(w,h);
      await inspect(layout);
      if([854,640,390,768,1280,1920,2560].includes(w)) await shot(layout+"-"+w+"x"+h);
      if(w===1280 && engine===chromium) {
        // Move below the dialogue, away from any of the buttons.
        await page.mouse.move(120,680);
        await page.waitForFunction(()=>getComputedStyle(document.querySelector(".topbar")).opacity==="1");
        await shot("desktop-active-1280x720");
        await page.mouse.move(120,300);
        await inspect(layout);
      }
      if(layout==="fold"){
        await toggle.tap();
        await inspect(layout,true);
        if(w===640) await shot("expanded-640x360");
        await page.touchscreen.tap(20,Math.floor(h*.4));
        await inspect(layout);
        assert.equal(await index(),23);
      }
    }
    // A notch can consume the apparent gutter. Keep the handle and expanded
    // row clear of both edges and the home indicator in this case.
    await page.locator(".stage").evaluate(el=>{
      el.style.setProperty("--safe-left","44px");
      el.style.setProperty("--safe-right","44px");
      el.style.setProperty("--safe-bottom","21px");
    });
    await resize(844,390);
    await inspect("fold");
    await toggle.tap();
    await inspect("fold",true);
    const row=await bar.boundingBox();
    assert(row.x>=44 && row.x+row.width<=800);
    await resize(932,390);
    await inspect("rail");
    const rail=await bar.boundingBox();
    assert(rail.x+rail.width<=888 && rail.y+rail.height<=369);
    await page.locator(".stage").evaluate(el=>{
      for(const edge of ["left","right","bottom"]) el.style.removeProperty("--safe-"+edge);
    });
    await resize(640,360);
    await toggle.tap();
    await bar.locator('[data-tool="menu"]').tap();
    await page.locator(".reading-menu").waitFor();
    await page.locator(".reading-menu .resume").tap();
    await inspect("fold");
    await toggle.tap();
    await resize(390,844);
    await resize(640,360);
    await inspect("fold");
    assert.equal(await index(),23);
    if(engine===chromium){
      await page.keyboard.press("f");
      await page.waitForFunction(()=>!document.fullscreenElement);
      await inspect("fold");
    }
    await toggle.press("Enter");
    await page.keyboard.press("Tab");
    assert(await bar.evaluate(el=>el.contains(document.activeElement) && getComputedStyle(el).opacity==="1"));
    await page.keyboard.press("Escape");
    assert.equal(await toggle.getAttribute("aria-expanded"),"false");
    assert(await toggle.evaluate(el=>el===document.activeElement));
    assert.equal(await page.locator(".reading-menu").count(),0);
    assert.equal(await index(),23);
    assert.deepEqual(errors,[]);
    console.log(engine.name(),sizes.length,"toolbar layouts, menu, rotation and dismissal passed");
  } finally {await browser.close();}
}
try {
  for(const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]) await check(engine);
} finally {await server?.close();}
