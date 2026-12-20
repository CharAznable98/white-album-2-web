/** Compare real canvas pixels, CSS movement and script stops on the same
 * animation frame. The two color boundaries intersect at (640,360). */
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {chromium} from "playwright-core";
import {newRoute} from "../src/engine/flow.ts";
import {cursorAt,isSave} from "../src/engine/store.ts";
import {previewFast} from "./preview_fast.mjs";

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync)});
const errors=[];
const near=(actual,expected,tolerance,label)=>assert(Math.abs(actual-expected)<=tolerance,
  label+" expected "+expected+" ± "+tolerance+", got "+actual);

try {
  const p=await browser.newPage({hasTouch:true,isMobile:true,serviceWorkers:"block",locale:"zh-CN"});
  p.setDefaultTimeout(8000);
  p.on("pageerror",e=>errors.push(e.message));
  await p.route(/\/t?v\d{6}/i,r=>r.abort());
  await p.route(/\/assets\/bgs\/[^/]+\/b\d+\./i,r=>r.fulfill({contentType:"image/svg+xml",body:
    '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720">'+
    '<rect width="1280" height="720" fill="black"/><path d="M640 0h640v360H640Z" fill="red"/>'+
    '<path d="M0 360h640v360H0Z" fill="lime"/><path d="M640 360h640v360H640Z" fill="yellow"/></svg>'}));
  await p.route(/mar002013/i,r=>r.fulfill({contentType:"image/svg+xml",body:
    '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'}));
  await p.goto(base);
  const seed=async(scene,idx,width,height,reduced=false)=>{
    const op=JSON.parse(readFileSync("public/data/scenario/"+scene+".json","utf8")).ops[idx];
    assert.equal(op.t,"line");
    const blob={version:1,scope:"root",scene,idx,route:newRoute(),sprites:{},positions:{},
      bg:null,bgStems:["b103200"],filter:null,at:new Date().toISOString(),label:"shake",history:[],
      cursor:cursorAt(op)};
    assert(isSave(blob));
    await p.setViewportSize({width,height});
    await p.emulateMedia({reducedMotion:reduced?"reduce":"no-preference"});
    await p.evaluate(blob=>{
      localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
      localStorage.setItem("wa2.flags",JSON.stringify(blob.route.flags));
      localStorage.setItem("wa2.settings",JSON.stringify({lang:"cn",windowStyle:"classic",textSpeed:48}));
    },blob);
    await p.goto(base+"?shake="+scene+"-"+idx+"-"+reduced);
    await p.getByRole("button",{name:/自动档/}).tap();
    await p.locator(".dialogue.revealed .dialogue-body").waitFor();
    await p.waitForFunction(i=>window.__wa2?.idx===i && !window.__wa2.truncated &&
      document.querySelector(".stage canvas").getContext("2d").getImageData(640,360,1,1).data[0]===255,idx);
    await p.evaluate(()=>{
      const frames=window.shakeFrames=[];
      const stage=document.querySelector(".stage"), ctx=stage.querySelector("canvas").getContext("2d");
      const origin=performance.now();
      function capture(){
        const pixels=ctx.getImageData(600,320,81,81).data;
        const edge=(start,stride)=>{
          for(let k=0;k<81;k++) if(pixels[start+k*stride]>128) return k-40;
          return null;
        };
        const panel=stage.querySelector(".dialogue");
        const box=panel?.getBoundingClientRect(), style=getComputedStyle(stage);
        const [dx,dy]=style.getPropertyValue("--shake-offset").trim().split(/\s+/).map(parseFloat);
        const t=performance.now()-origin;
        frames.push({t,idx:window.__wa2.idx,line:!!window.__wa2.line,
          text:!!panel?.querySelector(".dialogue-body"),left:box?.left,top:box?.top,
          x:edge(0,4),y:edge(1,81*4),
          dx:dx||0,dy:dy||0});
        if(t<6000) requestAnimationFrame(capture);
      }
      capture();
    });
    await p.keyboard.press("Space");
  };
  const trace=()=>p.evaluate(()=>window.shakeFrames);
  const shown=idx=>p.waitForFunction(i=>window.shakeFrames.some(f=>f.idx===i && f.line && f.text),idx);
  const quiet=f=>f.dx===0 && f.dy===0 && f.x===0 && f.y===0;
  const aligned=(moving,rest,scale)=>{
    assert(moving.length>=5,"expected moving frames");
    for(const f of moving){
      near(f.left-rest.left,f.dx,.1,"horizontal DOM motion");
      near(f.top-rest.top,f.dy,.1,"vertical DOM motion");
      near(f.dx,f.x*scale,.1,"canvas and window X");
      near(f.dy,f.y*scale,.1,"canvas and window Y");
    }
  };

  // The shake and the following Wait(30) are two separate 500 ms stops.
  await seed("2002",234,1280,720);
  await shown(237);
  const blocked=await trace();
  const motion=blocked.filter(f=>f.idx===236 && f.dx);
  assert(motion.some(f=>f.x===16) && motion.some(f=>f.x===-16));
  assert(motion.every(f=>f.y===0 && Math.abs(f.x)===16));
  aligned(motion,blocked[0],1);
  const start=blocked.find(f=>f.idx===236), wait=blocked.find(f=>f.idx===237 && !f.line);
  const next=blocked.find(f=>f.idx===237 && f.line);
  assert(start && wait && next);
  near(wait.t-start.t,500,140,"blocking shake");
  near(next.t-wait.t,500,140,"following Wait");
  assert(blocked.filter(f=>f.t>wait.t+60 && f.t<next.t).every(f=>quiet(f) && !f.text));

  await seed("2002",234,1280,720);
  await p.waitForFunction(()=>window.shakeFrames.some(f=>f.idx===236 && f.dx));
  await p.touchscreen.tap(620,360);
  await shown(237);
  const tapped=await trace();
  const stopped=tapped.find(f=>f.idx===237 && !f.line);
  assert(stopped && stopped.t-tapped.find(f=>f.idx===236).t<400,"tap must finish the active shake");
  near(tapped.find(f=>f.idx===237 && f.line).t-stopped.t,500,140,"tap must not skip both stops");
  assert(tapped.filter(f=>f.t>stopped.t+60).every(quiet),"shake survived touch skip");

  // A nonblocking random shake affects both layers in a portrait viewport.
  await seed("2013",260,390,844);
  await shown(263);
  await p.waitForTimeout(680);
  const both=(await trace()).filter(f=>f.idx===263 && f.text);
  const moving=both.filter(f=>f.dx || f.dy);
  assert(quiet(both.at(-1)));
  assert(moving.every(f=>Math.max(Math.abs(f.x),Math.abs(f.y))===5));
  aligned(moving,both.at(-1),390/1280);
  near(moving.at(-1).t-both[0].t,500,150,"concurrent shake");

  // The message-only sine starts during line 707, after a separate dissolve.
  await seed("2501",697,844,390);
  await shown(707);
  await p.waitForTimeout(1150);
  const message=(await trace()).filter(f=>f.idx===707 && f.text);
  const rest=message.at(-1);
  assert(quiet(rest));
  assert(message.some(f=>f.dx>6) && message.some(f=>f.dx< -6),"visible sine in both directions");
  for(const f of message){
    assert(f.x===0 && f.y===0 && f.dy===0,"message-only shake moved the scene");
    near(f.left-rest.left,f.dx,.1,"message offset");
    near(f.top,rest.top,.1,"horizontal axis");
    const offset=f.dx/(390/720);
    near(offset,Math.round(offset),.01,"landscape letterbox scale");
    assert(Math.abs(offset)<=30,"exceeded script amplitude");
    if (f.t-message[0].t>700) assert(Math.abs(offset)<=9,"sine did not decay");
  }
  near(message.findLast(f=>f.dx).t-message[0].t,1000,190,"message shake decay");

  for(const [scene,idx,to] of [["2002",234,237],["2013",260,263],["2501",697,707]]) {
    await seed(scene,idx,1280,720,true);
    await shown(to);
    await p.waitForTimeout(100);
    const frames=await trace();
    assert(frames.find(f=>f.idx===to && f.line).t<420,"reduced motion blocked "+scene);
    assert(frames.every(quiet),"reduced motion moved "+scene);
  }
  assert.deepEqual(errors,[]);
  console.log("Shake UI passed: blocking + Wait, touch skip, portrait dual motion, landscape window and reduced motion");
} finally {
  await browser.close();
  await server?.close();
}
