import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium, firefox, webkit} from "playwright-core";

const base=process.env.BASE ?? "http://localhost:4174/";
const chrome=process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync);
const engines=process.argv.includes("--all-engines") ? [chromium,firefox,webkit] : [chromium];

for (const engine of engines) {
  const browser=await engine.launch({executablePath:engine===chromium ? chrome : undefined});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:engine!==firefox,
      reducedMotion:"reduce",hasTouch:true,serviceWorkers:"block"});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.addInitScript(()=>{
      window.samples=[];
      const proto=CanvasRenderingContext2D.prototype,draw=proto.drawImage;
      proto.drawImage=function(image,...args) {
        if (this.canvas.classList.contains("portrait-field"))
          window.samples.push(image===document.querySelector("canvas[role=img]"));
        return draw.call(this,image,...args);
      };
    });
    const field=page.locator(".portrait-field");
    const line=()=>page.locator(".dialogue.revealed").waitFor();
    await page.goto(base+"#scene=2003");
    await line();
    await page.locator(".story-date").waitFor({state:"detached"});
    await page.addStyleTag({content:".stage {--safe-top: 47px; --safe-bottom: 34px;}"});
    const idx=await page.evaluate(()=>window.__wa2.idx);
    async function check() {
      await field.waitFor();
      const layout=await page.evaluate(()=>{
        const rect=s=>document.querySelector(s).getBoundingClientRect();
        const canvas=document.querySelector(".portrait-field");
        const art=rect("canvas[role=img]"), body=rect(".dialogue-body"), bar=rect(".topbar");
        const rgba=canvas.getContext("2d").getImageData(0,0,10,6).data;
        if (art.top<46.9 || art.bottom>body.top || body.bottom>bar.top+1 || body.height<29 ||
            Math.abs(art.width*9/16-art.height)>1 || bar.bottom>innerHeight-33 ||
            canvas.width!==10 || canvas.height!==6 || canvas.getAttribute("aria-hidden")!=="true" ||
            !rgba.some((val,i)=>i%4!==3 && val>25)) throw new Error(JSON.stringify({art,body,bar}));
        const before=window.samples.length;
        canvas.dispatchEvent(new Event("contextrestored"));
        return {top:art.top,idx:window.__wa2.idx,source:window.samples.every(Boolean),
          restored:before>0 && window.samples.length===before+1};
      });
      assert.equal(layout.source,true);
      assert.equal(layout.restored,true);
      assert.equal(layout.idx,idx);
      return layout.top;
    }
    assert(await check()>70);
    await page.setViewportSize({width:844,height:390});
    await field.waitFor({state:"detached"});
    await page.setViewportSize({width:390,height:844});
    await check();
    await page.keyboard.press("h");
    await field.waitFor({state:"detached"});
    await page.touchscreen.tap(180,310);
    await check();
    await page.evaluate(()=>localStorage.setItem("wa2.settings",JSON.stringify({textSize:150,lineSpacing:150})));
    await page.reload();
    await line();
    await page.addStyleTag({content:".stage {--safe-top: 47px; --safe-bottom: 34px;}"});
    assert.equal(await check(),47);
    await page.evaluate(()=>localStorage.setItem("wa2.settings",JSON.stringify({windowStyle:"classic"})));
    await page.reload();
    await page.locator(".classic-window .dialogue.revealed").waitFor();
    assert.equal(await field.count(),0);
    await page.evaluate(()=>localStorage.removeItem("wa2.settings"));
    await page.goto(base+"?novel#scene=5000");
    await page.locator(".novel-page .dialogue").waitFor();
    assert.equal(await field.count(),0);
    assert.deepEqual(errors,[]);
    console.log(engine.name(),"portrait stage, rotation, restore, hidden UI, large text, classic, novel passed");
  } finally { await browser.close(); }
}
