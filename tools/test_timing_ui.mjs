import assert from "node:assert/strict";
import {chromium} from "playwright-core";
import {readFileSync} from "node:fs";
import {newRoute} from "../src/engine/flow.ts";

const browser=await chromium.launch({executablePath:process.env.CHROME??"C:/Program Files/Google/Chrome/Application/chrome.exe"});
try {
  const p=await browser.newPage({reducedMotion:"no-preference"});
  const errors=[];
  p.on("pageerror",error=>errors.push(error.message));
  const base=process.env.BASE??"http://localhost:4174/";
  const program=JSON.parse(readFileSync("public/data/scenario/1008.json"));
  const idx=program.ops.findIndex(op=>op.t==="line" && op.token===402);
  const blob={scene:"1008",idx,version:1,cursor:{kind:"line",token:402},scope:"root",route:newRoute(),
    sprites:{},bg:null,filter:null,label:"Test",at:"",clockMs:11000};
  await p.goto(base);
  await p.evaluate(blob=>localStorage.setItem("wa2.save.auto",JSON.stringify(blob)),blob);
  await p.goto(base+"?restore-clock");
  await p.getByRole("button",{name:/自动档/}).click();
  const at=token=>p.waitForFunction(t=>JSON.parse(localStorage.getItem("wa2.save.auto"))?.cursor?.token===t,token,{timeout:5000});
  await p.waitForFunction(()=>!!window.__wa2?.line);
  const advance=async()=>{
    if(await p.evaluate(()=>window.__wa2.reveal<window.__wa2.textLen)) await p.keyboard.press("Space");
    await p.keyboard.press("Space");
  };
  await advance();
  await p.waitForTimeout(230);
  const save=()=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
  assert.equal((await save()).cursor.token,402);
  await at(403);
  assert((await save()).clockMs>=12850);
  await advance();
  await p.waitForTimeout(100);
  await p.keyboard.press("Space");
  await at(404);
  assert((await save()).clockMs>=17182);
  assert.deepEqual(errors,[]);
  console.log("Restored clock, absolute wait, manual timing skip and next dialogue passed");
}finally{await browser.close()}
