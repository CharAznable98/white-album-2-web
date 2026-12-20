import {chromium,firefox,webkit} from "playwright-core";
import {readFileSync,existsSync} from "node:fs";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {newRoute} from "../src/engine/flow.ts";
import {cursorAt,isSave} from "../src/engine/store.ts";
import {expectBuild} from "./expect_build.mjs";

const base=process.env.BASE;
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync);
const file="data/scripts/root/3103.txt";
const source=readFileSync("public/"+file,"utf8");
const old=source.replace("之间的罅隙","之间的隙隙");
const sha=body=>createHash("sha256").update(body).digest("hex");
const revision=sha(source).slice(0,16);
const current=file.slice(0,-4)+"."+revision+".txt";
const program=JSON.parse(readFileSync("public/data/scenario/3103.json"));
const idx=program.ops.findIndex(op=>op.t==="line"&&op.token===473);
const save={scene:"3103",idx,scope:"root",version:1,cursor:cursorAt(program.ops[idx]),label:"3103",
  at:new Date().toISOString(),route:newRoute([21]),speaker:0,sprites:{},bg:null,filter:null};
assert(isSave(save));
assert.equal(sha(old),"5f7cca1368a43f3d7feadb3e6046710b4778916bbcc5f7f5203c425b6372f291");
for(const [path,expected] of [[file,old],[current,source]]) {
  const response=await fetch(new URL(path,base));
  assert.equal(response.status,200);
  assert.equal(sha(await response.text()),sha(expected),path);
}

for(const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]) {
  const b=await engine.launch(engine===chromium?{executablePath:chrome}:{});
  try {
    const ctx=await b.newContext({reducedMotion:"reduce",locale:"zh-CN",viewport:{width:390,height:844}});
    const p=await ctx.newPage();
    p.setDefaultTimeout(18000);
    await p.addInitScript(save=>localStorage.setItem("wa2.save.auto",JSON.stringify(save)),save);
    p.on("requestfailed",r=>{if(r.url().includes("/data/"))console.log("failed",new URL(r.url()).pathname,r.failure()?.errorText)});
    p.on("response",r=>{if(r.url().includes("3103"))console.log("response",new URL(r.url()).pathname,r.status(),r.fromServiceWorker())});
    await p.goto(base);
    await expectBuild(p);
    await p.getByRole("button",{name:/自动档/}).waitFor();
    const opened=()=>p.waitForFunction(idx=>window.__wa2?.idx===idx &&
      document.querySelector(".dialogue.revealed .dialogue-body")?.textContent.includes("之间的罅隙"),idx);
    const requested=[];
    p.on("request",r=>{if(r.url().includes("/scripts/root/3103"))requested.push(new URL(r.url()).pathname)});
    const enter=async()=>{
      await p.getByRole("button",{name:/自动档/}).click();
      try{await opened();}catch(e){
        console.log(await p.evaluate(()=>({scene:window.__wa2?.scene,pc:window.__wa2?.idx,
          text:document.querySelector(".dialogue-body")?.textContent?.slice(0,78),
          error:document.querySelector(".scene-status")?.textContent,
          sw:navigator.serviceWorker.controller?.scriptURL,title:!!document.querySelector(".title-item")})));
        throw e;
      }
      assert(!requested.includes("/"+file),"new client requested legacy bytes");
    };
    if (engine===chromium) {
      // Cold service worker prime, before the app itself has read this scene.
      await p.waitForFunction(()=>navigator.serviceWorker.controller?.state==="activated");
      await p.evaluate(()=>navigator.serviceWorker.controller.postMessage({type:"cache-current-scene",scene:"3103",
        build:document.querySelector('meta[name="wa2-build"]').content}));
      const pinned=JSON.parse(readFileSync("dist/data/manifest.json")).integrity;
      const keys=[current,"data/scenario/3103.json"].map((path,i)=>path+"?wa2-sri="+encodeURIComponent(
        pinned[i ? "scenario/3103.json" : "scripts/root/3103.txt"]));
      const limit=Date.now()+18000;
      while (!await p.evaluate(async keys=>{
        const entries=await Promise.all(keys.map(key=>caches.match(key)));
        return entries.every(r=>r?.ok);
      },keys)) {
        assert(Date.now()<limit,"worker did not cache both resources");
        await p.waitForTimeout(100);
      }
      await ctx.setOffline(true);
    }
    await enter();
    if(engine!==chromium) assert(requested.includes("/"+current));
    console.log(engine.name(),"3103 prior digest, current script and restored line passed",
      engine===chromium?"offline after worker prime":"online");
  } finally {await b.close();}
}
