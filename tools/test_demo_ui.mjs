import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
const base=process.env.BASE??"http://localhost:4174/";
const browser=await chromium.launch({executablePath:process.env.CHROME??[
 "C:/Program Files/Google/Chrome/Application/chrome.exe",
 "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium"].find(existsSync)});

import {readFileSync} from "node:fs";
import {newRoute} from "../src/engine/flow.ts";
import {physicalAudio} from "./story_fixture.mjs";
try{
  const p=await browser.newPage({serviceWorkers:"block",reducedMotion:"no-preference"});
  p.setDefaultTimeout(8500);
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await p.goto(base);
  let visit=0;
  const seed=async(scene,token,extra={},timedDialogue=true)=>{
    const ops=JSON.parse(readFileSync("public/data/scenario/"+scene+".json")).ops;
    const idx=ops.findIndex(o=>o.t==="line" && o.token===token);
    const blob={scene,idx,version:1,cursor:{kind:"line",token},scope:"root",route:newRoute(),
      sprites:{},bg:null,filter:null,label:"",at:"",...extra};
    await p.evaluate(({blob,timedDialogue})=>{
      localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
      localStorage.setItem("wa2.settings",JSON.stringify({timedDialogue,textSpeed:40}));
    },{blob,timedDialogue});
    await p.goto(base+"?demo="+(++visit));
    await p.getByRole("button",{name:/自动档/}).click();
    await p.waitForFunction(i=>window.__wa2?.idx===i && !!window.__wa2.line,idx);
  };
  const now=()=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")).cursor.token);
  const at=token=>p.waitForFunction(t=>JSON.parse(localStorage.getItem("wa2.save.auto")).cursor.token===t,token);
  const button=name=>p.getByRole("button",{name,exact:true}).first();
  await seed("1008",402,{clockMs:11500});
  await button("菜单").click();
  await p.waitForTimeout(1650);
  assert.equal(await now(),402);
  await button("继续").click();
  await at(403);
  assert(await p.evaluate(()=>window.__wa2.clockMs>=12850));
  await seed("1008",402,{clockMs:12850},false);
  await p.waitForTimeout(1600);
  assert.equal(await now(),402);
  await button("菜单").click();
  await button("设定").click();
  assert(!(await p.locator("#timed-dialogue").isChecked()));
  await p.locator("#timed-dialogue").check();
  await button("关闭").click();
  await button("继续").click();
  await at(403);
  await p.emulateMedia({reducedMotion:"reduce"});
  await seed("1008",402,{clockMs:12900});
  await p.waitForTimeout(1200);
  assert.equal(await now(),402);
  await p.emulateMedia({reducedMotion:"no-preference"});
  // In the concert the backing song lives on an ordinary, non-looping SE.
  // A cold restore must hold the script clock until that channel is ready.
  let release;
  const paused=new Promise(resolve=>{release=resolve});
  const song="assets/audio/se/ic/se00826.ogg";
  const file=await physicalAudio(p,song);
  const requested=p.waitForRequest("**/"+file);
  await p.route("**/"+file,async route=>{await paused; await route.continue()});
  await seed("1008",402,{clockMs:11500,sound:{se2:{
    url:song,loop:false,vol:120/255,position:{part:0,seconds:13.5},
  }}});
  await requested;
  await p.waitForTimeout(1550);
  assert.equal(await now(),402);
  assert.equal(await p.evaluate(()=>window.__wa2.clockMs),11500);
  release();
  await at(403);
  const checkpoint=await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
  assert.equal(checkpoint.sound.se2.url,song);
  const delta=checkpoint.sound.se2.position.seconds-13.5;
  assert(Math.abs(delta-(checkpoint.clockMs-11500)/1000)<.25);
  await seed("1003",634);
  const start=Date.now();
  await at(635);
  assert(Date.now()-start>=4700);
  assert.deepEqual(errors,[]);
  console.log("Demo timing after menu, manual option, reduced motion, and single silent hold passed");
}finally{await browser.close()}
