// Compare cold 2019 branch entry with a mobile quick load of a later voiced
// line in the same branch. Use --baseline on the original serial loader.
// --slow-art adds 500ms to both image transfers on the quick load.
// --stalled-art gives them 3s total. Neither may postpone the dialogue.
// --stalled-preview also holds the tiny network preview for 1.5s.
// --save-data disables all speculation for the restore.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { previewFast } from "./preview_fast.mjs";
import { beforeStop,platePaths } from "./story_fixture.mjs";

const baseline=process.argv.includes("--baseline");
const slowArt=process.argv.includes("--slow-art");
const slowPreview=process.argv.includes("--stalled-preview");
const saveData=process.argv.includes("--save-data");
const stalled=slowPreview || process.argv.includes("--stalled-art");
const server=process.env.BASE?null:await previewFast(0);
const base=(process.env.BASE??server.resolvedUrls.local[0]).replace(/\/?$/,"/");
const latency=400;
const physical=await platePaths(base);
const {savePreviews}=await (await fetch(base+"data/manifest.json")).json();
const extraMs=stalled?3000-latency:slowArt?500:0;
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});

async function check(id,pick,start,stop,first,bg,sprite) {
  const context=await browser.newContext({locale:"zh-CN",reducedMotion:"reduce",serviceWorkers:"block",
    viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const p=await context.newPage();
  p.setDefaultTimeout(8000);
  const cdp=await context.newCDPSession(p);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled",{cacheDisabled:true});
  const errors=[],traffic=[];
  p.on("pageerror",e=>errors.push(e.message));
  const pair=["data/scripts/root/"+id+".txt","data/scenario/"+id+".json"];
  const plate=name=>physical("assets/bgs/bak/"+name+".png");
  const actor="assets/sprites/root/"+sprite+".png";
  const thumb="assets/save-previews/bak/"+bg+".webp";
  const entry="assets/entry-previews/bak/"+bg+".avif";
  let restoring=false;
  const targets=new Set([...pair,plate(bg),plate(first),actor]);
  const key=url=>new URL(url).pathname.slice(new URL(base).pathname.length);
  cdp.on("Network.requestWillBeSent",({request,requestId,wallTime,timestamp})=>{
    const k=key(request.url);
    if(targets.has(k) || (restoring && (k===thumb || k===entry)))
      traffic.push({key:k,at:wallTime*1000,requestId,timestamp});
  });
  cdp.on("Network.loadingFinished",({requestId,timestamp})=>{
    const row=traffic.find(t=>t.requestId===requestId);
    if(row) row.end=row.at+1000*(timestamp-row.timestamp);
  });
  await p.route(/\.(txt|json|png|webp|jpe?g|gif)(\?|$)/i,async r=>{
    const k=key(r.request().url());
    if(targets.has(k)) await delay(latency+(restoring && k.startsWith("assets/")?extraMs:0));
    if(restoring && slowPreview && k===thumb) await delay(1500);
    if(/\.(txt|json)$/.test(k)) return r.continue();
    const width=k===actor?240:1280;
    const color=k===thumb ? "#315984" :
      k===actor?"#f6e0ae":k===plate(bg)?"#2263a9":k===plate(first)?"#1c8b62":"#87224d";
    await r.fulfill({contentType:"image/svg+xml",headers:{"Cache-Control":"no-store"},body:
      '<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="720"><rect width="100%" height="100%" fill="'+color+'"/></svg>'});
  });
  // Read only two synthetic pixels on the actual visible canvas. The left
  // sample is background, the center includes a narrow opaque stand-in.
  await p.addInitScript(()=>{
    window.pixels=()=>{
      const c=document.querySelector(".stage canvas"),ctx=c.getContext("2d");
      const sample=x=>{
        const [r,g,b]=ctx.getImageData(c.width*x,c.height*.45,1,1).data;
        return (r<<16)|(g<<8)|b;
      };
      return [sample(.15),sample(.5)];
    };
    window.arm=()=>{
      const q=window.probe={frames:[],old:window.pixels()};
      const oldText=document.querySelector(".dialogue-body")?.innerText;
      document.addEventListener("click",()=>{
        q.input=performance.timeOrigin+performance.now();
        const frame=()=>{
          if(q.done) return;
          const line=document.querySelector(".dialogue-body");
          const ready=!!line?.innerText.trim() && line.innerText!==oldText &&
            line.checkVisibility({opacityProperty:true,visibilityProperty:true});
          const [left,center]=window.pixels();
          q.frames.push({at:performance.timeOrigin+performance.now()-q.input,left,center,ready});
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      },{once:true,capture:true});
    };
  });
  const tap=name=>p.getByRole("button",{name,exact:true}).tap();
  async function measure(quick,signature) {
    const idx=quick?stop:start;
    assert.deepEqual(traffic,[],"speculated before intent");
    await p.evaluate(()=>window.arm());
    if(quick) await tap("快速读档");
    else await p.locator(".story-choices button").nth(pick).tap();
    await p.waitForFunction(([id,idx,sig])=>window.__wa2?.scene===id && window.__wa2.idx===idx &&
      window.probe.frames.some(f=>f.ready &&
        (sig?f.left===sig[0] && f.center===sig[1]:f.left!==0 && f.left===f.center)),[id,idx,signature]);
    const {frames,input,old}=await p.evaluate(()=>{window.probe.done=true;return window.probe;});
    const expected=quick?[...pair,plate(bg),actor]:[...pair,plate(first)];
    if(quick && savePreviews && !baseline && !saveData) expected.push(thumb);
    if(baseline) for(const variant of [thumb,entry]) if(traffic.some(t=>t.key===variant)) expected.push(variant);
    assert.deepEqual(traffic.map(t=>t.key).sort(),expected.slice().sort(),"duplicate/missing HTTP transfer");
    const offsets=expected.map(k=>Math.round(traffic.find(t=>t.key===k).at-input));
    const firstText=frames.find(f=>f.ready);
    const scriptsDone=Math.max(...traffic.filter(t=>pair.includes(t.key)).map(t=>t.end))-input;
    const correct=frames.find(f=>quick?f.left===signature[0] && f.center===signature[1]:f.left!==0 && f.left===f.center);
    const wrong=frames.filter(f=>f.at<correct.at && f.ready);
    const stale=wrong.filter(f=>f.left===old[0] && f.center===old[1] && f.left!==0);
    const black=wrong.filter(f=>!f.left && !f.center);
    console.log(id,quick?"quick":"branch",{idx,offsets,transfers:traffic.length,
      textMs:Math.round(firstText.at),artMs:Math.round(correct.at),afterScriptsMs:Math.round(firstText.at-scriptsDone),
      mismatchMs:Math.round(Math.max(0,correct.at-firstText.at)),staleFrames:stale.length,blackFrames:black.length});
    const extra=quick?extraMs:0;
    assert(correct.at>=Math.max(...offsets.slice(0,quick?4:3))+latency+extra-15);
    if(quick) assert(old[0] && old[0]!==signature[0]);
    else assert.deepEqual(old,[0,0],"2019 choice should be on its scripted black plate");
    if(baseline) assert(offsets.slice(2).every(ms=>ms>=latency-10));
    else {
      if(saveData && quick)
        assert(offsets.slice(2).every(ms=>ms>=scriptsDone-5),"images were prefetched despite data saver");
      else {
        assert(Math.max(...offsets)-Math.min(...offsets)<latency/2,"art and script were not dispatched together");
        assert(correct.at<latency*2+extra,"did not hide the serial network delay");
      }
      assert(firstText.at-scriptsDone<300,"artwork blocked the first line after scripts arrived");
      assert.equal(stale.length,0,"the previous route remained visible after restore");
      if(quick) assert.equal(black.length,0,"blank canvas behind the restored line");
      if((extra || saveData) && quick) {
        assert(firstText.at+extra/2<correct.at,"slow image transfers blocked the story");
        if(slowPreview || !savePreviews || saveData)
          assert.deepEqual([firstText.left,firstText.center],[0x2263a9,0x2263a9],"expected local background without actors");
        if(savePreviews && !saveData)
          assert(wrong.some(f=>f.left===0x315984 && f.center===0x315984),"no matching scenery preview during stall");
      } else assert(correct.at-firstText.at<150,"ready artwork did not reach the new line promptly");
    }
  }
  try {
    await p.goto(base);
    await beforeStop(p);
    await p.touchscreen.tap(180,150);
    await p.waitForFunction(()=>window.__wa2.scene==="2019" && window.__wa2.choices===3);
    await p.waitForTimeout(720);
    await measure(false,null);
    for(let n=0;n<8 && await p.evaluate(()=>window.__wa2.idx)!==stop;n++) {
      const idx=await p.evaluate(()=>window.__wa2.idx);
      await p.touchscreen.tap(180,150);
      await p.waitForFunction(idx=>window.__wa2.idx!==idx,idx);
    }
    await p.waitForFunction(stop=>window.__wa2.idx===stop && window.__wa2.sprCount===1 &&
      window.pixels()[0] && window.pixels()[0]!==window.pixels()[1],stop);
    const signature=await p.evaluate(()=>window.pixels());
    await tap("菜单");
    await tap("快速存档");
    const point=await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.quick")));
    assert.equal(point.scene,id);
    assert.equal(point.idx,stop);
    assert(Object.values(point.sprites).includes(sprite+".tga"));
    // An older save or another tab has no same-tab fallback. Verify the
    // selected thumbnail alone can bridge the gap in this case.
    if(savePreviews && !slowPreview && !saveData) await p.evaluate(()=>sessionStorage.removeItem("wa2.quick-scenery.v1"));
    // New document discards compressed, decoded, and SceneLibrary caches.
    // The different old canvas distinguishes stale art from an empty frame.
    traffic.length=0;
    restoring=true;
    await p.goto(base+"?cold="+id+"#scene=2003");
    await p.waitForFunction(()=>window.__wa2?.scene==="2003" && window.__wa2.idx===15 && window.pixels()[0]);
    if(saveData) await p.evaluate(()=>Object.defineProperty(navigator.connection,"saveData",{value:true}));
    await tap("菜单");
    await p.waitForTimeout(650);
    await measure(true,signature);
    const restored=await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
    assert.equal(restored.idx,stop);
    assert.deepEqual(restored.route,point.route);
  } finally {
    await context.close();
    assert.deepEqual(errors,[]);
  }
}
try {
  console.log(baseline?"baseline":"parallel","request offsets: text, scenario, background, sprite, preview (ms)");
  if(extraMs) console.log("Quick-load images +"+extraMs+"ms relative to scripts");
  await check("2401",0,17,32,"b207403","b205903","izu004022");
  await check("2501",1,13,21,"b202713","b202713","mar002004");
} finally {
  await browser.close();
  await server?.close();
}
