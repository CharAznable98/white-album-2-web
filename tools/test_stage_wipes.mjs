/** Chrome integration of the real zoom and upwards clear from 1004.
 * All scene art is replaced at the request boundary with neutral geometry. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { previewFast } from "./preview_fast.mjs";
import { cursorAt,isSave } from "../src/engine/store.ts";
import { newRoute } from "../src/engine/flow.ts";

const program=JSON.parse(readFileSync("public/data/scenario/1004.json","utf8"));
const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
let browser;
const errors=[];
try {
  browser=await chromium.launch({executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome","/usr/bin/chromium",
  ].find(existsSync)});
  const p=await browser.newPage({viewport:{width:1280,height:720},hasTouch:true,
    reducedMotion:"no-preference",serviceWorkers:"block"});
  p.setDefaultTimeout(7000);
  p.on("pageerror",e=>errors.push(e.message));
  let gate;
  await p.route(/\/assets\/(bgs|sprites)\//,async r=>{
    const name=new URL(r.request().url()).pathname.split("/").pop().toLowerCase().replace(/\.webp$/,".png");
    if (!/^b\d+\.png$/.test(name)) return r.abort();
    if (name==="b100701.png" && gate) {
      gate.requested=true;
      await gate.promise;
    }
    const color=name==="b100701.png"?"blue":name==="b100201.png"?"cyan":"red";
    const split=color==="red"?'<rect x="500" width="780" height="720" fill="lime"/>':"";
    return r.fulfill({contentType:"image/svg+xml",body:
      '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="'+color+'"/>'+split+'</svg>'});
  });
  await p.addInitScript(()=>{
    window.zooms=[];
    const proto=CanvasRenderingContext2D.prototype;
    const draw=proto.drawImage;
    proto.drawImage=function(image,...args) {
      if (args.length===4 && args[2]>1280 && this.canvas.matches(".stage > canvas"))
        window.zooms.push(args);
      return draw.call(this,image,...args);
    };
    window.pixel=(x,y)=>Array.from(document.querySelector(".stage canvas").getContext("2d")
      .getImageData(x,y,1,1).data.slice(0,3));
    window.record=()=>{
      const frames=window.frames1004=[];
      const tick=()=>{
        if (window.frames1004!==frames) return;
        frames.push({idx:window.__wa2.idx,time:performance.now(),
          left:window.pixel(300,40),right:window.pixel(450,40),low:window.pixel(300,400)});
        requestAnimationFrame(tick);
      };
      tick();
    };
  });
  const pc=idx=>p.waitForFunction(i=>window.__wa2?.idx===i,idx);
  const seed=async idx=>{
    const blob={version:1,scope:"root",scene:"1004",idx,route:newRoute(),sprites:{},positions:{},
      bg:null,bgStems:["b106001"],filter:null,at:new Date().toISOString(),
      label:"wipe",history:[],cursor:cursorAt(program.ops[idx])};
    assert(isSave(blob));
    await p.evaluate(b=>{
      localStorage.setItem("wa2.save.auto",JSON.stringify(b));
      localStorage.setItem("wa2.settings",JSON.stringify({lang:"cn",textSpeed:48}));
    },blob);
    await p.goto(base+"?wipe="+idx);
    await p.getByRole("button",{name:/自动档/}).tap();
    await pc(idx);
    await p.locator(".dialogue.revealed").waitFor();
    await p.waitForFunction(()=>window.pixel(300,40)[0]===255 && window.pixel(570,40)[1]===255);
  };
  const play=async next=>{
    await p.evaluate(()=>window.record());
    await p.keyboard.press("Space");
    await p.waitForFunction(next=>window.frames1004.some(f=>f.idx===next),next);
    return p.evaluate(()=>{
      const frames=window.frames1004;
      window.frames1004=null;
      return frames;
    });
  };
  await p.goto(base);
  await seed(706);
  const zoom=await play(711);
  assert(zoom.some(({left,right})=>left[0]>85 && left[0]<165 && right[1]===left[0] &&
    right[2]>85 && Math.abs(left[0]+left[2]-255)<=1),"zoom centre or alpha wrong");
  await p.waitForFunction(()=>window.pixel(300,40)[2]===255);
  await seed(963);
  const slide=await play(968);
  assert(slide.some(({left,low})=>left[0]===255 && low[0]>10 && low[0]<230 && !low[1] && !low[2]),
    "1004 PC965 should darken progressively from below while the top stays lit");
  await p.waitForFunction(()=>window.pixel(300,40).every(v=>v===0));

  // A tap can complete PC709 before the incoming image is decoded. The
  // late image should commit once without replaying the skipped zoom.
  gate=Promise.withResolvers();
  try {
    await seed(706);
    await p.keyboard.press("Space");
    await pc(710);
    await p.waitForTimeout(150);
    assert(gate.requested);
    await p.touchscreen.tap(610,320);
    await pc(711);
    assert.deepEqual(await p.evaluate(()=>window.pixel(300,40)),[255,0,0]);
  } finally { gate.resolve(); }
  await p.waitForFunction(()=>window.pixel(300,40)[2]===255);
  assert.equal(await p.evaluate(()=>window.zooms.length),0,"skipped zoom replayed after decode");
  await p.locator(".dialogue.revealed").waitFor();
  await p.keyboard.press("Space");
  await pc(715);
  await p.waitForFunction(()=>window.__wa2?.line && window.pixel(300,40)[1]===255);
  assert(await p.evaluate(()=>window.zooms.length)>0,"skip leaked to the following zoom");
  // Dispatch both inputs in one task, before the stage has even requested
  // the next plate. The stage cannot infer this target from decoded art.
  await seed(706);
  await p.evaluate(()=>{
    for (const key of [" ","Enter"]) {
      window.dispatchEvent(new KeyboardEvent("keydown",{key,cancelable:true}));
    }
  });
  await pc(711);
  await p.waitForFunction(()=>window.pixel(300,40)[2]===255);
  assert.equal(await p.evaluate(()=>window.zooms.length),0,"same-frame skip replayed a zoom");
  assert.deepEqual(errors,[]);
  console.log("1004 zoom, upwards clear, delayed-image skip and subsequent transition passed");
} finally {
  await browser?.close();
  await server?.close();
}
