import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
const base=process.env.BASE??"http://localhost:4174/";
const browser=await chromium.launch({executablePath:process.env.CHROME??[
 "C:/Program Files/Google/Chrome/Application/chrome.exe",
 "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium"].find(existsSync)});

import {readFileSync} from "node:fs";
import {newRoute} from "../src/engine/flow.ts";
import {cursorAt} from "../src/engine/store.ts";
const read=scene=>JSON.parse(readFileSync("public/data/scenario/"+scene+".json"));

try {
  const p=await browser.newPage({viewport:{width:1280,height:720},deviceScaleFactor:1,
    reducedMotion:"no-preference",serviceWorkers:"block"});
  p.setDefaultTimeout(8000);
  const errors=[],requests=[];
  p.on("pageerror",e=>errors.push(e.message));
  const svg=(color,w)=>({contentType:"image/svg+xml",body:
    '<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="720"><rect width="100%" height="100%" fill="'+color+'"/></svg>'});
  let release;
  const delay=new Promise(resolve=>release=resolve);
  await p.route("**/assets/sprites/**",async route=>{
    const file=route.request().url().split("/").at(-1);
    requests.push(file);
    if(file==="tan002103.png") await delay;
    await route.fulfill(svg(file.startsWith("set")?"#f00":"#0f0",32));
  });
  await p.route(/\/t?v\d{6}\.png$/,route=>{
    requests.push(route.request().url().split("/").at(-1));
    return route.fulfill(svg("#00f",1280));
  });
  await p.goto(base);
  let id=0;
  const seed=async(scene,idx,fields)=>{
    const blob={version:1,scope:"root",scene,idx,route:newRoute(),sprites:{},positions:{},
      bg:null,filter:null,at:"",label:"frame",cursor:cursorAt(read(scene).ops[idx]),...fields};
    await p.evaluate(blob=>localStorage.setItem("wa2.save.auto",JSON.stringify(blob)),blob);
    await p.goto(base+"?cast="+(++id));
    await p.getByRole("button",{name:/自动档/}).click();
    await p.waitForFunction(i=>window.__wa2?.idx===i,idx);
  };
  const rgb=x=>p.evaluate(x=>{
    const cv=document.querySelector(".stage > canvas");
    return Array.from(cv.getContext("2d").getImageData(x,400,1,1).data).slice(0,3);
  },x);
  const at=async(x,c,level)=>p.waitForFunction(([x,c,v])=>{
    const cv=document.querySelector(".stage > canvas");
    return Math.abs(cv.getContext("2d").getImageData(x,400,1,1).data[c]-v)<=1;
  },[x,c,level]);
  await seed("1002",618,{sprites:{set:"set001115.tga"},positions:{set:0}});
  await at(352,0,255);
  assert.deepEqual(await rgb(400),[0,0,0]);
  await p.locator(".dialogue.revealed").waitFor();
  const start=Date.now();
  await p.keyboard.press("Space");
  await at(352,0,0);
  assert(Date.now()-start>170);
  // The two independent 15-frame cues still take half a second. The
  // second texture remains gated until the next line is already visible.
  const departed=Date.now();
  await p.waitForFunction(()=>window.__wa2.idx===622 && !!window.__wa2.line);
  const elapsed=Date.now()-start;
  assert(elapsed>=460 && elapsed<850,"unexpected two-cue duration: "+elapsed);
  assert(Date.now()-departed>=170,"arrival did not get its own 15 frames");
  assert(requests.includes("tan002103.png"));
  assert.deepEqual(await rgb(928),[0,0,0]);
  // Wall time from the Playwright route release includes the socket,
  // image decode and host scheduling. Check the actual first painted
  // sprite instead. A restarted fade produces a partial green frame.
  await p.evaluate(()=>{
    const ctx=document.querySelector(".stage > canvas").getContext("2d");
    window.arrival=[];
    const inspect=()=>{
      const green=ctx.getImageData(928,400,1,1).data[1];
      if(green) window.arrival.push([performance.now(),green]);
      if(green<254)requestAnimationFrame(inspect);
    };
    inspect();
  });
  const loaded=Date.now();
  release();
  await p.waitForFunction(()=>window.arrival.at(-1)?.[1]>=254);
  const {samples,received}=await p.evaluate(()=>({
    samples:window.arrival,
    received:performance.getEntriesByType("resource").find(r=>r.name.endsWith("/tan002103.png"))?.responseEnd,
  }));
  const paintMs=samples[0][0]-received;
  console.log("Late sprite: release to paint",Date.now()-loaded,"ms, response to paint",paintMs,"ms, green levels",samples);
  assert.equal(samples[0][1],255,"late sprite first appeared only partially opaque");
  assert(received>0 && paintMs>=0 && paintMs<210,"sprite was not painted promptly after delivery: "+paintMs);
  assert.equal(await p.evaluate(()=>window.__wa2.idx),622);
  await seed("1005",392,{sprites:{set:"set001115.tga"},positions:{set:1}});
  await at(640,0,255);
  assert(requests.includes("set101115.png"));
  await seed("1002",618,{sprites:{set:"set001115.tga"},positions:{set:0},spriteStyle:{set:{alpha:128}}});
  await at(352,0,128);
  await seed("3904",799,{bgStems:["v210300","210300"],route:{...newRoute(),pick:1}});
  await at(640,2,255);
  assert(requests.includes("v210301.png"));
  assert(!requests.includes("v210300.png"));
  assert.deepEqual(errors,[]);
  console.log("Sprite centers and opacity, independent departure/arrival on slow network, old close-up and choice variant passed");
}finally{await browser.close()}
