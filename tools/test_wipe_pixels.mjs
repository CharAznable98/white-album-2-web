/** Full-grid shader comparison, including mobile settings. verify_transitions.py
 * independently compares all 12 grayscale PNGs to the original KCAP channels.
 * No story pictures, screenshots, server, or real client execution. */
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {chromium} from "playwright-core";
import {maskName} from "../src/engine/transitions.ts";
import {interludePlan} from "../src/engine/interludeScript.ts";

const read=key=>JSON.parse(readFileSync("public/data/"+key+".json"));
const masks=new Map(),durations=new Set();
let story=0,sky=0;
for (const scene of read("manifest").scripts.root) {
  const {ops,visuals={},interludes={}}=read("scenario/"+scene);
  for (const r of [...ops.map(op=>op.rec),...Object.values(visuals).flat()]) {
    if (r?.ev!=="img") continue;
    const name=maskName(r.transition);
    if (name) {
      story++;
      masks.set(name,r.transition&255);
      if(name==="f0100") durations.add(r.fade);
    }
  }
  for(const {script,label} of Object.values(interludes)) {
    if(script!=="catch" || label<100) continue;
    const p=interludePlan(label);
    assert.equal(p.kind,"sky");
    sky++;
    masks.set(maskName(p.code),p.code);
  }
}
assert.equal(story,104);
assert(sky>0);
assert.equal(masks.size,12);
assert.deepEqual([...durations].sort(),[20,40]);
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync)});
try {
  const page=await browser.newPage({isMobile:true,hasTouch:true,viewport:{width:390,height:844},deviceScaleFactor:2});
  const script=stripTypeScriptTypes(readFileSync("src/engine/transitions.ts","utf8"));
  const fixtures=[...masks].map(([name,code])=>({
    name,code,src:"data:image/png;base64,"+readFileSync("public/assets/bgs/root/"+name+".png").toString("base64"),
  }));
  const rows=await page.evaluate(async ({fixtures,script})=>{
    const {Wipe}=await import("data:text/javascript,"+encodeURIComponent(script));
    const w=1280,h=720;
    const canvas=()=>{
      const c=document.createElement("canvas");
      c.width=w;c.height=h;
      return c.getContext("2d",{willReadFrequently:true});
    };
    const screen=canvas(),front=canvas(),mask=canvas();
    front.fillStyle="white";front.fillRect(0,0,w,h);
    const proto=CanvasRenderingContext2D.prototype;
    let reads=0,writes=0;
    for (const op of ["getImageData","putImageData"]) {
      const orig=proto[op];
      proto[op]=function(...args) {
        if(this!==screen && this!==mask) {
          if(op==="getImageData") reads++;
          else writes++;
        }
        return orig.call(this,...args);
      };
    }
    const results=[];
    for(const {name,code,src} of fixtures) {
      const image=new Image();
      image.src=src;
      await image.decode();
      mask.drawImage(image,0,0);
      const source=mask.getImageData(0,0,w,h).data;
      const row={name,peak:0,large:0,frames:0,reads:0,writes:0};
      for(const reverse of [false,true]) {
        // Third argument reproduces the former small-screen path on old builds.
        const wipe=new Wipe(image,code|(reverse?256:0),true);
        reads=writes=0;
        // Cross the midpoint both ways. Reusing the pattern must not
        // accumulate color changes or retain the previous frame's polarity.
        for(const tick of [0,1,64,127,128,129,192,254,127,128,64,255]) {
          if(tick===129 || tick===254) {
            if(reads || writes) throw Error("per-frame CPU mask transfer");
            for(const c of [wipe.pattern.canvas,wipe.clipped.canvas]) {
              c.width=c.width;
              c.dispatchEvent(new Event("contextrestored"));
            }
            if(reads!==1 || writes!==1) throw Error("mask was not rebuilt once on recovery");
            reads=writes=0;
          }
          screen.fillStyle="black";screen.fillRect(0,0,w,h);
          wipe.paint(screen,front.canvas,tick/255);
          const actual=screen.getImageData(0,0,w,h).data;
          // pf00.psh adds (2*tick/256 - 1) to the sampled alpha.
          const table=Uint8Array.from({length:256},(_,n)=>tick===255?255:
            Math.max(0,Math.min(255,Math.round(((reverse?255-n:n)/255+2*tick/256-1)*255))));
          for(let i=0;i<actual.length;i+=4) {
            const error=Math.abs(table[source[i]]-actual[i]);
            row.peak=Math.max(error,row.peak);
            if(error>=16) row.large++;
          }
          row.frames++;
          if(screen.globalAlpha!==1 || screen.globalCompositeOperation!=="source-over")
            throw Error("leaked compositing state");
        }
        row.reads+=reads;
        row.writes+=writes;
      }
      results.push(row);
    }
    return results;
  },{fixtures,script});
  const peak=Math.max(...rows.map(r=>r.peak));
  assert(peak<=1,"native mask errors "+JSON.stringify(rows.filter(r=>r.peak>1)));
  assert(rows.every(r=>!r.reads&&!r.writes),"per-frame CPU mask transfer");
  console.log({story,sky,masks:masks.size,frames:rows.reduce((a,r)=>a+r.frames,0),peak});
} finally {await browser.close();}
