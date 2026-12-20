// BASE=http://localhost:4174/ node tools/test_scene_preload.mjs --baseline
// Without --baseline check low-priority reuse against an isolated preview or BASE.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { beforeStop } from "./story_fixture.mjs";
import { previewFast } from "./preview_fast.mjs";

const baseline=process.argv.includes("--baseline");
const server=process.env.BASE || baseline ? null : await previewFast(0);
const base=(process.env.BASE??server?.resolvedUrls.local[0]??"http://localhost:4174/").replace(/\/?$/,"/");
const latency=400;
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});
const data=/\/data\/(?:scenario\/[^/]+\.json|scripts\/[^/]+\/[^/]+\.txt)(?:\?|$)/;
async function run(touch,mode) {
  const handoff=mode==="handoff",jp=mode==="jp",retry=mode==="retry";
  const expected=["scenario/1008.json","scripts/"+(jp?"root_jp":"root")+"/1008.txt"];
  const context=await browser.newContext({locale:"zh-CN",serviceWorkers:"block",reducedMotion:"reduce",
    viewport:touch?{width:390,height:844}:{width:1366,height:768},hasTouch:touch,isMobile:touch});
  const page=await context.newPage();
  const name=(touch?"touch ":"desktop ")+mode;
  page.setDefaultTimeout(8000);
  const errors=[],traffic=[];
  page.on("pageerror",e=>errors.push(e.message));
  const cdp=await context.newCDPSession(page);
  await cdp.send("Network.enable");
  cdp.on("Network.requestWillBeSent",({request})=>{
    if(data.test(request.url)) traffic.push({
      key:new URL(request.url).pathname.split("/data/")[1],priority:request.initialPriority,
    });
  });
  await page.route(/\.(png|webp|jpe?g|gif)(\?|$)/i,route=>route.fulfill({
    contentType:"image/svg+xml",
    body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#a7c6de"/></svg>',
  }));
  let failOnce=retry;
  await page.route(data,async route=>{
    if(/\/1008\.(txt|json)(?:\?|$)/.test(route.request().url())) await delay(latency);
    if(failOnce && /\/1008\.json(?:\?|$)/.test(route.request().url())) {
      failOnce=false;
      return route.fulfill({status:503,contentType:"text/html",body:"Unavailable"});
    }
    await route.continue();
  });
  await page.addInitScript(({mode,touch})=>{
    if(mode==="jp") localStorage.setItem("wa2.settings",JSON.stringify({lang:"jp"}));
    Object.defineProperty(navigator,"connection",{value:{
      saveData:mode==="saver",effectiveType:mode==="3g"?"3g":"4g",type:"wifi",
    }});
    const probe=window.probe={requests:[]};
    const original=window.fetch;
    window.fetch=function(input,init) {
      const url=new URL(input.url??input,location);
      if(!/\/data\/(scripts|scenario)\//.test(url.pathname)) return original.apply(this,arguments);
      const row={key:url.pathname.split("/data/")[1],at:performance.now(),priority:init?.priority};
      probe.requests.push(row);
      return original.apply(this,arguments).then(response=>{
        row.response=performance.now();
        row.status=response.status;
        return response;
      });
    };
    addEventListener(touch?"pointerup":"keydown",e=>{
      if((touch || e.code==="Space") && probe.oldText) probe.input=performance.now();
    },true);
    // First frame with an actual visible, nonempty, replaced text node. Do not
    // count the async route change or the disappearance of the previous line.
    const frame=()=>{
      const el=document.querySelector(".dialogue.revealed .dialogue-body");
      const shown=el?.innerText.trim() && el.checkVisibility({opacityProperty:true,visibilityProperty:true});
      if(shown && !probe.first) probe.first=performance.now();
      if(shown && probe.input && el.innerText!==probe.oldText && !probe.next) probe.next=performance.now();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  },{mode,touch});
  try {
    await page.goto(base);
    const choice=mode==="choice";
    const id=choice?"2019":"1007";
    await beforeStop(page,id,choice?0:-1);
    await page.waitForFunction(()=>window.probe.first);
    const advance=()=>touch?page.touchscreen.tap(180,150):page.keyboard.press("Space");
    if(handoff) {
      await page.waitForFunction(()=>window.probe.requests.some(r=>r.key==="scenario/1008.json"));
    } else {
      await page.waitForTimeout(500+latency+230);
    }
    const current=key=>key.endsWith("/"+id+".txt") || key==="scenario/"+id+".json";
    const other=traffic=>traffic.filter(t=>!current(t.key));
    const before=await page.evaluate(()=>{
      const p=window.probe;
      p.oldText=document.querySelector(".dialogue-body").innerText;
      return {first:p.first,idx:window.__wa2.idx,requests:p.requests};
    });
    const early=other(before.requests);
    if(choice) {
      assert.deepEqual(early,[]);
      await advance();
      await page.locator(".story-choices").waitFor();
      assert.equal(await page.locator(".story-choices button").count(),3);
      await page.waitForTimeout(850);
      assert.deepEqual(other(traffic),[],name);
      assert.deepEqual(other(await page.evaluate(()=>window.probe.requests)),[],name);
      console.log(name,"2019 PC",before.idx,"no early branch requests");
      return;
    }
    assert.equal(before.idx,4598);
    const warm=!baseline && (mode==="wifi" || handoff || jp);
    assert.deepEqual(early.map(e=>e.key).sort(),warm || retry ? expected:[],name);
    for(const e of early) {
      assert.equal(e.priority,"low");
      assert(e.at-before.first>=470,name+" speculative request before render settled");
      if(handoff) assert.equal(e.response,undefined);
      else if(!retry) assert.equal(e.status,200);
    }
    if(retry) assert(!failOnce,"did not exercise speculative failure");
    await advance();
    await page.waitForFunction(()=>window.__wa2?.scene==="1008" && window.__wa2.idx===8 && window.probe.next);
    const after=await page.evaluate(()=>{
      const {input,next,requests}=window.probe;
      return {input,next,requests};
    });
    const requests=other(after.requests),transfers=other(traffic);
    const all=retry?[...expected,...expected].sort():expected;
    assert.deepEqual(requests.map(e=>e.key).sort(),all,name+" duplicate/missing fetch");
    assert.deepEqual(transfers.map(e=>e.key).sort(),all,name+" duplicate/missing transfer");
    transfers.forEach((e,i)=>assert.equal(e.priority,i<early.length?"Low":"High",name));
    for(const e of requests.slice(retry?2:0)) {
      assert.equal(e.status,200,name);
      if(!warm) assert(e.at>=after.input,name);
      else if(handoff) assert(e.at<after.input && e.response>after.input,name);
      else assert(e.response<after.input,name);
    }
    const ms=Math.round(after.next-after.input);
    assert(ms>=0 && (warm || ms>=latency-5),name+" "+ms+"ms");
    console.log(name,{beforeInput:early.length,afterInput:requests.length-early.length,
      requestOffsetsMs:requests.map(e=>Math.round(e.at-after.input)),visibleMs:ms});
    return ms;
  } finally {
    await context.close();
    assert.deepEqual(errors,[]);
  }
}
try {
  console.log(baseline?"baseline":"preload","1007 PC4598 → 1008 PC8",latency,"ms per script response");
  for(const touch of [false,true]) {
    const cold=await run(touch,"saver");
    const wifi=await run(touch,"wifi");
    if(!baseline) assert(cold-wifi>latency/2,"No measurable delay reduction");
  }
  if(!baseline) {
    await run(false,"3g");
    await run(true,"handoff");
    await run(false,"retry");
  }
  await run(false,"jp");
  await run(true,"choice");
} finally {
  await browser.close();
  await server?.close();
}
