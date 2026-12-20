/** Browser acceptance for real WR / NB instructions. Uses synthetic plates
 * for unambiguous canvas measurements and never requests event CGs.
 * The browser clock, input events and Web Animations API run at normal speed.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { newRoute } from "../src/engine/flow.ts";
import { cursorAt, isSave } from "../src/engine/store.ts";
import { previewFast } from "./preview_fast.mjs";

const server=process.env.BASE ? null : await previewFast(0);
const base=process.env.BASE ?? "http://127.0.0.1:"+server.httpServer.address().port+"/";
const browser=await chromium.launch({executablePath:process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync)});
const errors=[];
const read=id=>JSON.parse(readFileSync(new URL("../public/data/scenario/"+id+".json",import.meta.url)));
const near=(actual,wanted,tolerance,label)=>assert(Math.abs(actual-wanted)<=tolerance,
  label+" expected "+wanted+" ± "+tolerance+", got "+actual);

try {
  const page=await browser.newPage({viewport:{width:1280,height:720},hasTouch:true,
    serviceWorkers:"block",reducedMotion:"no-preference"});
  page.setDefaultTimeout(8000);
  page.on("pageerror",e=>errors.push(e.message));
  await page.route(/\/t?v\d{6}/i,route=>route.abort());
  await page.route(/\/assets\/bgs\/[^/]+\/b\d+\./i,route=>route.fulfill({
    contentType:"image/svg+xml",
    body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="100%" height="100%" fill="#f0f0f0"/></svg>',
  }));
  await page.goto(base);
  const plate=page.locator(".reading-layer .window-plate");
  const advance=()=>page.keyboard.press("Space");
  const pc=idx=>page.waitForFunction(i=>window.__wa2?.idx===i,idx);
  const seed=async(scene,idx,{novel=false,reduced=false,style="classic"}={})=>{
    const program=read(scene);
    assert.equal(program.ops[idx].t,"line");
    const blob={version:1,scope:"root",scene,idx,route:newRoute(),sprites:{},positions:{},
      bg:null,bgStems:[scene==="1011" ? "b101000" : "b103200"],
      filter:null,at:new Date().toISOString(),label:"window",
      cursor:cursorAt(program.ops[idx]),history:[],...(novel ? {paragraph:3} : {})};
    assert(isSave(blob));
    await page.emulateMedia({reducedMotion:reduced?"reduce":"no-preference"});
    await page.evaluate(({blob,style})=>{
      localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
      localStorage.setItem("wa2.flags",JSON.stringify(blob.route.flags));
      localStorage.setItem("wa2.settings",JSON.stringify({lang:"cn",windowStyle:style,textSpeed:48}));
    },{blob,style});
    await page.goto(base+"?window="+scene+"-"+idx+"-"+style+"-"+reduced);
    await page.getByRole("button",{name:/自动档/}).tap();
    await pc(idx);
    await page.locator(".dialogue.revealed .dialogue-body").waitFor();
    await page.waitForFunction(()=>{
      const el=document.querySelector(".reading-layer .window-plate");
      const cv=document.querySelector(".stage canvas");
      return el && Number(getComputedStyle(el).opacity)>.99 &&
        cv?.getContext("2d").getImageData(16,16,1,1).data[0]===240;
    });
    const status=await page.evaluate(()=>{
      const {paragraph,paragraphs,truncated}=window.__wa2;
      const layer=document.querySelector(".reading-layer");
      return [paragraph+1===paragraphs,truncated,layer.classList.contains("novel-page"),
        layer.classList.contains("classic-window")];
    });
    assert.deepEqual(status,[true,false,novel,style==="classic"]);
  };

  // Observe the DOM and pixels independently from the Runner. No fake clock:
  // the scripted delay and the plate animation have separate timing sources.
  const record=async()=>{
    await page.evaluate(()=>{
      const frames=window.plateFrames=[];
      const cv=document.querySelector(".stage canvas");
      const ctx=cv.getContext("2d");
      const start=performance.now();
      let red=240,readAt=-100;
      const observe=()=>{
        const t=performance.now()-start;
        const panel=document.querySelector(".reading-layer .dialogue");
        const node=panel?.querySelector(".window-plate");
        const anim=node?.getAnimations()[0];
        if(t-readAt>=50){
          red=ctx.getImageData(16,16,1,1).data[0];
          readAt=t;
        }
        frames.push({t,idx:window.__wa2.idx,red,
          text:!!panel?.querySelector(".dialogue-body,.dialogue-speaker,.novel-heading"),
          hidden:panel?.getAttribute("aria-hidden")==="true",
          alpha:node?Number(getComputedStyle(node).opacity):null,
          duration:anim?.effect?.getTiming().duration,
          easing:anim?.effect?.getTiming().easing});
        if(t<7000) requestAnimationFrame(observe);
      };
      observe();
    });
    await advance();
  };
  const trace=()=>page.evaluate(()=>window.plateFrames);
  const verifyClose=(frames,ms)=>{
    const index=frames.findIndex(f=>!f.text);
    assert(index>0,"body must disappear before the plate");
    const first=frames[index];
    assert(first.hidden && first.alpha>.78,"remove text immediately while plate still visible");
    assert.equal(first.duration,ms);
    assert.equal(first.easing,"linear");
    const midway=frames.find(f=>f.t>=first.t+ms*.5);
    assert(midway,"measured half fade");
    near(midway.alpha,.5,.16,"linear midpoint");
    // The next line may begin reopening on the very frame opacity hits 0.
    const end=frames.find(f=>!f.text && f.alpha!==null && f.alpha<=.025);
    assert(end,"fully faded before next message");
    near(end.t-first.t,ms,110,"elapsed plate close");
    assert(!frames.slice(index).some(f=>f.t<end.t && (f.text || !f.hidden)),"text reappeared during fade");
    return first.t;
  };

  // WR(60,0) overlaps Wait(120). The following B(30) blocks the next line.
  await seed("1011",608);
  await record();
  await page.waitForFunction(()=>window.plateFrames.some(f=>f.idx===614 && f.text));
  const wr=await trace();
  const start=verifyClose(wr,1000);
  assert(wr.some(f=>f.idx===610 && f.alpha>.5 && !f.text),"WR must not block Wait(120)");
  near(wr.find(f=>f.idx===612).t-start,2000,260,"WR overlaps authored wait");
  near(wr.find(f=>f.idx===614 && f.text).t-start,2500,300,"B(30) before the next message");

  // WR(120,0) starts clearing the background at once. Sample actual canvas
  // brightness, not the intended effect or the metadata reported by JS.
  await seed("1005",519,{style:"modern"});
  await record();
  await page.waitForFunction(()=>window.plateFrames.some(f=>f.idx===523 && f.text));
  const scene=await trace();
  const begin=verifyClose(scene,2000);
  const mid=scene.find(f=>f.t>=begin+1000);
  near(mid.red,120,32,"parallel background fade");
  near(scene.find(f=>f.idx===523 && !f.text).t-begin,2000,280,"B(120) completes before Wait(120)");
  const black=scene.filter(f=>f.t>=begin+2250 && f.t<begin+3800);
  assert(black.length && black.every(f=>!f.text && f.red<5 && f.idx===523),"independent black hold");
  near(scene.find(f=>f.idx===523 && f.text).t-begin,4000,400,"B(120) plus Wait(120)");

  // Native 5000 at byte 3360: NB(30,1), B(90), Wait(30), B2(90,...,0),
  // S(2000), Wait(120). B2 and pan run during the final wait.
  await seed("5000",16,{novel:true});
  await record();
  await page.waitForFunction(()=>window.plateFrames.some(f=>f.idx===21 && f.text));
  const nb=await trace();
  const novel=verifyClose(nb,500);
  const blocked=nb.filter(f=>f.t>=novel && f.t<novel+350);
  assert(blocked.length && blocked.every(f=>f.idx===17 && f.red===240),"NB started the next scene early");
  near(nb.find(f=>f.idx===18).t-novel,500,110,"NB unlock");
  assert(nb.some(f=>f.idx===18 && f.red<210 && f.alpha===0),"background must animate after NB");
  near(nb.find(f=>f.idx===19).t-novel,2000,220,"B(90) completes before Wait(30)");
  const rise=nb.find(f=>f.idx===21 && !f.text);
  near(rise.t-novel,2500,270,"B2 begins with Wait(120)");
  assert(nb.some(f=>f.idx===19 && f.red<5),"a held black frame after the blocking clear");
  near(nb.find(f=>f.t>=rise.t+750).red,120,33,"B2 fade runs during the final wait");
  const opened=nb.find(f=>f.idx===21 && f.text);
  near(opened.t-novel,4500,420,"NB plus B and both waits");
  assert.equal(opened.duration,500,"novel reopening");

  // Skip a live NB with touch. Each tap should complete just the current
  // wait, without skipping the B clear, the two waits or the next line.
  await seed("5000",22,{novel:true});
  await record();
  await page.locator(".dialogue.window-only").waitFor();
  assert.equal(await plate.evaluate(n=>n.getAnimations()[0]?.effect.getTiming().duration),250);
  const tap=()=>page.touchscreen.tap(620,360);
  await tap();
  await pc(24);
  await page.waitForFunction(()=>window.plateFrames.filter(f=>f.idx===24).length>=2);
  const skipped=(await trace()).filter(f=>f.idx===24)[1];
  assert(!skipped.text && !skipped.alpha && !skipped.duration,
    "a tapped NB must clear its plate immediately instead of fading over the next scene");
  await tap();
  await pc(25);
  await tap();
  await pc(27);
  await tap();
  await page.locator(".dialogue-body").waitFor();
  assert.equal(await page.evaluate(()=>window.__wa2.idx),27);
  await page.waitForFunction(()=>window.plateFrames.some(f=>f.idx===27 && f.alpha===1));
  assert.equal(await page.locator(".window-only").count(),0);

  for(const [id,idx,next] of [["1011",608,614],["5000",16,21]]){
    await seed(id,idx,{novel:id==="5000",reduced:true});
    await record();
    await page.waitForFunction(i=>window.plateFrames.some(f=>f.idx===i && f.text),next);
    const samples=await trace();
    assert(samples.every(f=>f.text && f.alpha===1 && f.duration===undefined),"reduced motion must not animate");
    assert(samples.at(-1).t<450,"reduced motion left a blocking close");
  }
  // On a narrow portrait screen the WR default (-1) is a 15-frame fade.
  // The background's 120-frame dissolve must still be in progress.
  await page.setViewportSize({width:390,height:844});
  await seed("1001",15);
  await record();
  await page.waitForFunction(()=>window.plateFrames.some(f=>f.idx===17 && f.alpha===0));
  const phone=await trace();
  verifyClose(phone,250);
  // Unlike the plain fade in 1005, this is a spatial pattern wipe. At the
  // end of WR some areas are still unchanged and others are already darker.
  await page.waitForFunction(()=>{
    const cv=document.querySelector(".stage canvas"), sample=document.createElement("canvas");
    sample.width=48;
    sample.height=27;
    const ctx=sample.getContext("2d");
    ctx.drawImage(cv,0,0,48,27);
    const red=ctx.getImageData(0,0,48,27).data.filter((_,i)=>i%4===0);
    return Math.min(...red)<210 && Math.max(...red)>230;
  });
  assert.equal(await page.evaluate(()=>window.__wa2.idx),17);
  assert.deepEqual(errors,[]);
  console.log("Window plate UI passed: WR -1/60/120, NB 15/30, portrait, parallel fade, tap and reduced motion");
} finally {
  await browser.close();
  await server?.close();
}
