/** Browser checks on the original non-CG textures only. The underlying plate
 * is a constant grey so that mask and blend errors can be sampled directly. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { newRoute } from "../src/engine/flow.ts";
import { cursorAt, isSave } from "../src/engine/store.ts";
import { previewFast } from "./preview_fast.mjs";

const read=file=>JSON.parse(readFileSync(new URL("../public/data/"+file+".json",import.meta.url)));
const smoke=read("manifest").animations["煙"];
function cell(ms) {
  let t=Math.floor(ms*smoke.fps/1000)%smoke.ticks;
  for (const frame of smoke.frames) {
    if (t<frame[6]) return frame.slice(0,2);
    t-=frame[6];
  }
  assert.fail("invalid smoke animation table");
}
const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??"http://127.0.0.1:"+server.httpServer.address().port+"/";
let browser;
const errors=[];
try {
  browser=await chromium.launch({executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome","/usr/bin/chromium"
  ].find(existsSync)});
  const p=await browser.newPage({viewport:{width:1280,height:720},serviceWorkers:"block",hasTouch:true});
  p.setDefaultTimeout(10000);
  p.on("pageerror",e=>errors.push(e.message));
  await p.addInitScript(()=>{
    window.probe={clears:0,mask:[],smoke:[]};
    const proto=CanvasRenderingContext2D.prototype;
    const {clearRect,drawImage}=proto;
    proto.clearRect=function(...args) {
      if (this.canvas.parentElement?.matches(".stage")) window.probe.clears++;
      return clearRect.call(this,...args);
    };
    proto.drawImage=function(image,...args) {
      const name=image.src && decodeURIComponent(new URL(image.src).pathname).split("/").pop();
      if (this.canvas.parentElement?.matches(".stage") && (name==="f0040.png" || name==="煙.png")) {
        const list=name==="煙.png"?window.probe.smoke:window.probe.mask;
        list.push({args,alpha:this.globalAlpha,mode:this.globalCompositeOperation,at:performance.now()});
      }
      return drawImage.call(this,image,...args);
    };
  });
  await p.route(/\/assets\/(?:bgs|sprites)\/[^/]+\/(?:[btv]\w*\d{6}|[a-z]+\d{6})/i,
    route=>route.fulfill({contentType:"image/svg+xml",
      body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="100%" height="100%" fill="#f0f0f0"/></svg>'}));
  await p.goto(base);
  const pc=i=>p.waitForFunction(i=>window.__wa2?.idx===i,i);
  const samples=()=>p.evaluate(()=>{
    const cv=document.querySelector(".stage canvas"),ctx=cv.getContext("2d");
    const pixel=y=>ctx.getImageData(cv.width/2,y,1,1).data[0];
    return {idx:window.__wa2.idx,ms:window.__wa2.layerMs,top:pixel(1),mid:pixel(cv.height/2),
      clears:window.probe.clears,smoke:window.probe.smoke.at(-1),mask:window.probe.mask.at(-1)};
  });
  const seed=async(scene,idx,{reduced=false,layerTimes}={})=>{
    const op=read("scenario/"+scene).ops[idx];
    assert.equal(op.t,"line");
    const blob={version:1,scope:"root",scene,idx,route:newRoute([21]),sprites:{},positions:{},
      bg:null,bgStems:["b103200"],filter:null,at:new Date().toISOString(),
      label:"overlay",cursor:cursorAt(op),history:[],layerTimes};
    assert(isSave(blob));
    await p.emulateMedia({reducedMotion:reduced?"reduce":"no-preference"});
    await p.evaluate(blob=>{
      localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
      localStorage.setItem("wa2.flags",JSON.stringify(blob.route.flags));
      localStorage.setItem("wa2.settings",JSON.stringify({lang:"cn",textSpeed:48}));
    },blob);
    await p.goto(base+"?overlay="+scene+"-"+idx+"-"+reduced);
    await p.getByRole("button",{name:/自动档/}).click();
    await pc(idx);
  };
  const idle=async()=>{
    await p.waitForTimeout(200);
    const start=await samples();
    assert(start.clears>0,"paint instrumentation missed the game canvas");
    await p.waitForTimeout(400);
    assert.equal((await samples()).clears,start.clears,"static layer kept redrawing");
  };
  const menu=p.locator(".menu-overlay");
  const open=async()=>{
    await p.keyboard.press("Escape");
    await menu.waitFor();
    await p.waitForTimeout(100);
  };
  const resume=async()=>{
    await menu.getByRole("button",{name:"继续",exact:true}).click();
    await menu.waitFor({state:"hidden"});
  };

  // 2001 op 1181 waits 60 ticks. Keep the incoming texture gated until
  // the script reaches the following line. A late decode must display
  // the final pose instead of replaying the movement over the new line.
  const delayed=Promise.withResolvers();
  const path="**/f0040.png";
  await p.route(path,async r=>{await delayed.promise;await r.continue();},{times:1});
  const openMask=async()=>{
    await seed("2001",1179);
    await p.locator(".dialogue.revealed").waitFor();
    await p.waitForFunction(()=>document.querySelector(".stage canvas").getContext("2d")
      .getImageData(640,1,1,1).data[0]===240);
    const request=p.waitForRequest(path);
    const start=performance.now();
    await p.keyboard.press("Space");
    await request;
    await pc(1181);
    return start;
  };
  try {
    const start=await openMask();
    const frozen=await samples();
    await pc(1182);
    const elapsed=performance.now()-start;
    assert(elapsed>=950 && elapsed<1400,"60-tick mask wait: "+elapsed);
    const held=await samples();
    assert.equal(held.idx,1182);
    assert.equal(held.clears,frozen.clears,"previous frame was erased during scene assembly");
    assert.equal(held.top,240);
    assert.equal(held.mask,undefined);
  } finally { delayed.resolve(); }
  await p.waitForFunction(()=>window.probe.mask.length>0);
  const late=await p.evaluate(()=>window.probe.mask[0]);
  assert(Math.abs(late.args[2]-3328)<1,"late mask replayed from the beginning");
  await idle();

  // The same cue still traverses the full movement on a warm load.
  await openMask();
  await p.waitForFunction(()=>window.probe.mask.length>1);
  await pc(1182);
  const masks=await p.evaluate(()=>window.probe.mask);
  const end=await samples();
  assert.equal(end.mask.mode,"multiply");
  assert(masks[0].args[2]>35000,"the mask jumped ahead while decoding");
  assert(Math.abs(end.mask.args[2]-3328)<1);
  assert(end.mask.at-masks[0].at>800);
  assert(end.top>130 && end.top<170 && end.mid>235,"eyelid mask failed to darken the edges");
  await idle();

  // Restore midway through the 30-tick smoke fade, in a different atlas
  // position from a fresh start. Test both the crop and actual blend state.
  const layer={slot:0,age:1300,fadeMs:115,from:0};
  await seed("3013",65,{layerTimes:[layer]});
  await p.waitForFunction(()=>window.probe.smoke.length>0);
  const initial=await p.evaluate(()=>window.probe.smoke[0]);
  assert.equal(initial.mode,"lighter");
  assert(initial.alpha>=.21 && initial.alpha<.45,"did not restore fade from the saved position");
  assert([0,25,55,90].some(t=>cell(layer.age+t).join()===initial.args.slice(0,2).join()));
  await p.waitForFunction(()=>window.probe.smoke.at(-1)?.mode==="screen");
  await open();
  const paused=await samples();
  assert(Number.isFinite(paused.ms));
  await p.waitForTimeout(440);
  const still=await samples();
  assert.equal(still.ms,paused.ms,"scene clock progressed behind the menu");
  assert.deepEqual(still.smoke.args,paused.smoke.args,"smoke advanced behind the menu");
  await menu.getByRole("button",{name:"存档",exact:true}).click();
  await menu.locator('[data-action="overwrite"]').first().click();
  const save=await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.0")));
  assert(isSave(save));
  assert.equal(save.idx,65);
  const stamp=save.layerTimes[0];
  assert.equal(stamp.slot,0);
  assert(Math.abs(stamp.age-(layer.age+paused.ms)%60000)<1);
  assert.deepEqual(cell(stamp.age),paused.smoke.args.slice(0,2));
  await menu.getByRole("button",{name:"关闭",exact:true}).click();
  await resume();
  await p.waitForFunction(t=>window.__wa2.layerMs>t+350,paused.ms);
  await open();
  assert.notDeepEqual((await samples()).smoke.args,paused.smoke.args);
  await menu.getByRole("button",{name:"读档",exact:true}).click();
  await menu.locator('[data-action="load"]').first().click();
  await menu.waitFor({state:"hidden"});
  await p.waitForFunction(t=>window.__wa2?.layerMs<t+250,paused.ms);
  const restored=await samples();
  assert.deepEqual(restored.smoke.args.slice(0,2),cell(stamp.age+restored.ms));
  await seed("3013",65,{reduced:true});
  await p.waitForFunction(()=>window.probe.smoke.length>0);
  assert.deepEqual((await samples()).smoke.args.slice(0,2),cell(0));
  await idle();

  // The smoke loops do not have the same duration as the plate dissolve.
  // Record the actual blend alpha and the PC changes on the browser clock.
  // The next blocking WAIT starts only after the timer has retired the sheet.
  const runFade=async(scene,line,fade,hold,next,duration,wait,skip=false)=>{
    await seed(scene,line);
    await p.locator(".dialogue.revealed").waitFor();
    await p.waitForFunction(()=>window.probe.smoke.at(-1)?.mode==="screen");
    await p.evaluate(end=>{
      window.probe.smoke=[];
      const changes=window.probe.changes=[];
      function poll() {
        const idx=window.__wa2.idx;
        if (idx!==changes.at(-1)?.idx) changes.push({idx,t:performance.now()});
        if (idx!==end) requestAnimationFrame(poll);
      }
      poll();
    },next);
    await p.keyboard.press("Space");
    await pc(fade);
    if (skip) {
      await p.waitForFunction(()=>window.probe.smoke.at(-1)?.alpha<.85);
      const before=await samples();
      assert(before.mid>110 && before.smoke.alpha>.5,"expected a still-visible dissolve");
      await p.touchscreen.tap(620,350);
    }
    await pc(hold);
    await p.waitForTimeout(125);
    const black=await samples();
    assert.equal(black.idx,hold,"tap consumed the independent hold");
    assert(black.mid<=2 && black.top<=2,"plate and smoke should both be gone");
    await p.waitForFunction(i=>window.probe.changes.at(-1)?.idx===i,next);
    const {changes,smoke}=await p.evaluate(()=>window.probe);
    const time=i=>changes.find(c=>c.idx===i).t;
    const start=time(fade),end=time(hold),elapsed=end-start,held=time(next)-end;
    const calls=smoke.filter(s=>s.at>=start && s.at<end && s.mode==="lighter");
    assert(calls.length>=4,"missing intermediate smoke draws");
    assert(calls.every((c,i)=>!i || c.alpha<=calls[i-1].alpha),"smoke alpha increased");
    assert(!smoke.some(s=>s.at>=end+45),"smoke still drawn after the hide command");
    if (skip) {
      assert(elapsed<duration*.65 && calls.at(-1).alpha>.35,"touch did not finish the fade early");
    } else {
      assert(Math.abs(elapsed-duration)<230,scene+" unexpected fade duration "+elapsed);
      assert(calls[0].alpha>.9 && calls.at(-1).alpha<.1,"missing fade endpoints");
      for (const fraction of [.25,.5,.75]) {
        const sample=calls.find(c=>c.at>=start+duration*fraction);
        assert(sample && Math.abs(sample.alpha-(1-fraction))<.09,
          scene+" wrong alpha at "+fraction+": "+sample?.alpha);
      }
    }
    assert(Math.abs(held-wait)<220,scene+" unexpected subsequent WAIT "+held);
    console.log(scene,skip?"tap":"full","fade / wait (ms)",Math.round(elapsed),Math.round(held));
  };
  await runFade("3013",82,87,90,92,2100,2000);
  await runFade("3905",1108,1113,1116,1119,1600,1500);
  await runFade("3013",82,87,90,92,2100,2000,true);
  assert.deepEqual(errors,[]);
  console.log("Overlay UI OK: delayed mask, retained fade and atlas phase, menu pause, manual load, idle paint.");
} finally {
  await browser?.close();
  await server?.close();
}
