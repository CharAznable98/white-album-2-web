// Switch routes while the first scene is still downloading. Seed only
// an isolated profile. The time origin is a real quick-load keystroke.
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {chromium} from "playwright-core";
import {newRoute} from "../src/engine/flow.ts";
import {cursorAt,isSave} from "../src/engine/store.ts";
const server=process.argv.includes("--fast")?await (await import("./preview_fast.mjs")).previewFast(0,{productionMedia:true}):null;
const base=server?.resolvedUrls.local[0]??process.env.BASE??"http://localhost:4174/";
const scene="2401",idx=32;
const {ops}=JSON.parse(readFileSync("public/data/scenario/"+scene+".json"));
const save={scene,scope:"root",idx,version:1,route:newRoute(),cursor:cursorAt(ops[idx]),
  sprites:{izu:"izu004022.tga"},positions:{izu:1},spriteStyle:{},bg:null,bgStems:["b205903"],
  filter:null,at:"",label:""};
assert(isSave(save));
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync)});
async function run() {
  const c=await browser.newContext({locale:"zh-CN",serviceWorkers:"block",reducedMotion:"reduce",
    isMobile:true,hasTouch:true,viewport:{width:390,height:844}});
  const p=await c.newPage();
  const net=await c.newCDPSession(p);
  const rows=new Map(),errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await net.send("Network.enable");
  net.on("Network.requestWillBeSent",({request,requestId})=>{
    if(!/\/assets\/(bgs|sprites|audio)\//.test(request.url))return;
    rows.set(requestId,{path:new URL(request.url).pathname.split("/").at(-1),bytes:0});
  });
  net.on("Network.dataReceived",({requestId,dataLength})=>{const r=rows.get(requestId);if(r)r.bytes+=dataLength;});
  net.on("Network.loadingFinished",({requestId})=>{const r=rows.get(requestId);if(r)r.finished=true;});
  net.on("Network.loadingFailed",({requestId,canceled})=>{const r=rows.get(requestId);if(r)r.cancelled=canceled;});
  try {
    await p.addInitScript(save=>{
      localStorage.setItem("wa2.save.quick",JSON.stringify(save));
      const trace=window.switchTrace={};
      addEventListener("keydown",e=>{if(e.key==="l")trace.start=performance.now();},true);
      const draw=CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage=function(image,...args){
        const value=draw.call(this,image,...args);
        if(trace.start && image.src?.includes("/b102010.") && image.src.includes("/bgs/"))trace.original??=performance.now();
        if(trace.start && image.src?.includes("/bgs/bak/b205903."))trace.full??=performance.now();
        if(trace.start && image.src?.includes("/sprites/root/izu004022."))trace.actor??=performance.now();
        return value;
      };
    },save);
    await p.goto(base);
    await p.waitForFunction(()=>document.querySelector(".title-bg")?.naturalWidth);
    rows.clear();
    await net.send("Network.emulateNetworkConditions",{
      offline:false,latency:100,downloadThroughput:500000,uploadThroughput:125000,connectionType:"cellular3g",
    });
    await p.evaluate(()=>location.hash="scene=1008");
    await p.waitForFunction(()=>window.__wa2?.scene==="1008" && window.__wa2.idx===8 && !!window.__wa2.line);
    const same=process.argv.includes("--same");
    if(same)await p.keyboard.press("q");
    await p.waitForTimeout(450);
    const old=[...rows.values()].find(r=>r.path.startsWith("b102010."));
    assert(old && !old.finished && old.bytes>0,"expected an active old background");
    const before=old.bytes;
    const prior=[...rows.values()].filter(r=>!r.finished).map(r=>[r,r.bytes]);
    await p.keyboard.press("l");
    if(same) {
      await p.waitForFunction(()=>window.switchTrace.original && window.__wa2?.scene==="1008" && window.__wa2.idx===8);
      assert.equal([...rows.values()].filter(r=>r.path.startsWith("b102010.")).length,1);
      assert(old.finished && !old.cancelled);
      assert.deepEqual(errors,[]);
      console.log("1008 → 1008: same in-flight background was drawn with one transfer");
      return;
    }
    await p.waitForFunction(()=>window.__wa2?.scene==="2401" && window.__wa2.idx===32 &&
      window.switchTrace.full && window.switchTrace.actor);
    const report=await p.evaluate(()=>{
      const {start,actor,full}=window.switchTrace;
      return {build:document.querySelector('meta[name="wa2-build"]')?.content,
        artMs:Math.round(Math.max(full,actor)-start)};
    });
    Object.assign(report,{before,stalePlateBytes:old.bytes-before,cancelled:!!old.cancelled,
      oldTransfers:prior.map(([r,bytes])=>[r.path,r.bytes-bytes,!!r.cancelled])});
    console.log(JSON.stringify(report));
    for(const path of ["izu004022.","b205903."])
      assert.equal([...rows.values()].filter(r=>r.path.startsWith(path)).length,1);
    assert.deepEqual(errors,[]);
    if(!process.argv.includes("--baseline"))assert(old.cancelled,"obsolete plate still active");
  } finally {await c.close();}
}
try {
  for(let i=0;i<Number(process.env.ROUNDS??1);i++)await run();
} finally {await browser.close();await server?.close();}
