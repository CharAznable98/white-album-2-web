import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";
import {cursorAt} from "../src/engine/store.ts";
import {readFileSync} from "node:fs";
import {newRoute} from "../src/engine/flow.ts";
import {expectBuild} from "./expect_build.mjs";
import {previewFast} from "./preview_fast.mjs";

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync);

async function check(browser,effectiveType,saveData,expected) {
  const p=await browser.newPage({serviceWorkers:"block",reducedMotion:"no-preference"});
  p.setDefaultTimeout(12000);
  const save={scene:"2001",scope:"root",idx:1207,version:1,cursor:cursorAt(JSON.parse(readFileSync("public/data/scenario/2001.json")).ops[1207]),route:newRoute(),sprites:{},bg:null,filter:null,at:"",label:""};
  const files=[];
  p.on("request",r=>{
    const name=new URL(r.url()).pathname.split("/").pop();
    if (name.startsWith("calender_")) files.push(name.slice(9,11));
  });
  // The final WAIT and CATCH2 lead to 11/25. Hold the digits through the
  // handoff to ensure an active layer adopts the prediction without a restart.
  let resume;
  const held=new Promise(resolve=>resume=resolve);
  try {
    await p.route("**/calender_10.png",async route=>{await held;await route.continue();});
    await p.addInitScript(({effectiveType,saveData,save})=>{
      Object.defineProperty(navigator,"connection",{value:Object.assign(new EventTarget(),{effectiveType,saveData})});
      localStorage.setItem("wa2.save.auto",JSON.stringify(save));
    },{effectiveType,saveData,save});
    await p.goto(base);
    await expectBuild(p);
    await p.getByRole("button",{name:/自动档/}).click();
    await p.waitForFunction(()=>window.__wa2?.scene==="2001");
    console.log("start",await p.evaluate(()=>[window.__wa2.idx,window.__wa2.line]));
    await p.locator(".dialogue.revealed").waitFor();
    assert.equal(await p.evaluate(()=>window.__wa2.idx),1207);
    await p.keyboard.press("Space");
    await p.waitForFunction(()=>window.__wa2.idx===1209);
    await p.waitForTimeout(370);
    assert.deepEqual([...files].sort(),expected,effectiveType+" saver="+saveData);
    await p.keyboard.press("Space");
    await p.waitForFunction(()=>window.__wa2.idx===1210);
    resume();
    await p.waitForTimeout(300);
    assert.deepEqual([...files].sort(),["00","10","11"]);
    console.log(browser.browserType().name(),effectiveType,"saver",saveData,"predicted",expected,"no duplicate fetch");
  } finally {resume();await p.close();}
}

try {
  for(const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]) {
    const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
    try {
      await check(browser,"4g",false,["00","10","11"]);
      await check(browser,"3g",false,["10","11"]);
      await check(browser,"4g",true,[]);
    } finally {await browser.close();}
  }
} finally {await server?.close();}
