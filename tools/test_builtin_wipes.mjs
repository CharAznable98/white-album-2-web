/** Verify the two built-in transitions actually used by story LSCR, separate from bitmap wipes. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { makeBuiltinWipe } from "../src/engine/builtinWipe.ts";
import { maskName } from "../src/engine/transitions.ts";

const load=key=>JSON.parse(readFileSync("public/data/"+key+".json","utf8"));
const counts={},zooms={},durations={},slides=[],reverse={};
const add=(totals,id)=>totals[id]=(totals[id]??0)+1;
for(const id of load("manifest").scripts.root.filter(s=>/^[1235]/.test(s))){
  const p=load("scenario/"+id);
  const records=[...p.ops.map(o=>o.rec),...Object.values(p.visuals??{}).flat()];
  for (const rec of records) {
    if(rec?.ev!=="img") continue;
    const n=rec.transition;
    add(counts,n);
    if (n===12) { add(zooms,id); add(durations,rec.fade); }
    if (n===17) slides.push([id,rec.fade,rec.clear]);
    if (maskName(n) && n&256) add(reverse,n);
    assert.equal(!!makeBuiltinWipe(n),n!==1 && n!==-1 && !maskName(n),id+" unknown transition "+n);
  }
}
assert.equal(Object.values(counts).reduce((n,v)=>n+v),7236);
assert.equal(counts[1],6912);
assert.equal(counts[-1],174);
assert.equal(maskName(-1),null);
assert.equal(counts[12],45);
assert.deepEqual(zooms,{"1002":3,"1004":4,"1012_030_2":13,"1013":1,"2306":1,"3001":2,"3010":2,"3109":18,"3210":1});
assert.deepEqual(durations,{30:39,60:3,90:3});
assert.deepEqual(slides,[["1004",30,true]]);
assert.deepEqual(reverse,{384:1,404:5,414:3,424:3,434:1});
for (const n of [undefined,0,1,11,13,16,18,128,384]) assert.equal(makeBuiltinWipe(n),undefined);

// Check actual draw commands against independent checkpoints from the client.
for(const [frame,alpha,boundary] of [[1,8,675],[5,42,503],[10,85,321],[15,127,182],[20,170,81],[25,212,21],[29,246,1]]) {
  const calls=[];
  const ctx={
    canvas:"old", globalAlpha:1, save(){},restore(){this.globalAlpha=1},
    drawImage(...args){calls.push([this.globalAlpha,...args])},
  };
  const history={...ctx,canvas:"retained"};
  globalThis.document={createElement:()=>({getContext:()=>history})};
  try { makeBuiltinWipe(17).paint(ctx,"new",frame/30); }
  finally { delete globalThis.document; }
  assert.equal(calls.length,2+frame*2);
  assert.deepEqual(calls[0],[1,"old",0,0]);
  assert.deepEqual(calls.slice(-3),[[alpha/255,"old",0,boundary-720],
    [alpha/255,"new",0,boundary],[1,"retained",0,0]]);
  calls.length=0;
  makeBuiltinWipe(12).paint(ctx,"new",frame/30,"clean");
  const [[,plate,x,y,w,h],front]=calls;
  assert.equal(plate,"clean");
  assert.equal(x+w/2,640);
  assert.equal(y+h/2,360);
  if(frame===15) assert.deepEqual([x,y,w,h],[-480,-270,2240,1260]);
  assert.deepEqual(front,[alpha/255,"new",0,0]);
}
console.log("Built-in transition calls, frame timing, zoom centre and upward motion passed",counts);

if(process.argv.includes("--browser")){
  const { chromium }=await import("playwright-core");
  const { stripTypeScriptTypes }=await import("node:module");
  const js=stripTypeScriptTypes(readFileSync("src/engine/builtinWipe.ts","utf8"));
  const browser=await chromium.launch({executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe","C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});
  try {
    const page=await browser.newPage();
    const result=await page.evaluate(async source=>{
      const {makeBuiltinWipe}=await import("data:text/javascript,"+encodeURIComponent(source));
      function plate(color) {
        const canvas=document.createElement("canvas");
        canvas.width=1280;
        canvas.height=720;
        const ctx=canvas.getContext("2d",{willReadFrequently:true});
        ctx.fillStyle=color;
        ctx.fillRect(0,0,1280,720);
        return ctx;
      }
      const incoming=plate("blue").canvas;
      const captures=[];
      for (const shake of [false,true])for(const code of [12,17])for(const t of [0,.5,1]) {
        const old=plate("red");
        old.fillStyle="lime";
        old.fillRect(500,0,780,720);
        const ctx=shake?plate("black"):old;
        if(shake){ctx.translate(35,-11);ctx.drawImage(old.canvas,0,0)}
        makeBuiltinWipe(code).paint(ctx,incoming,t,shake?old.canvas:undefined);
        const sample=(x,y)=>[...ctx.getImageData(x+(shake?35:0),y-(shake?11:0),1,1).data];
        captures.push([sample(300,181),sample(450,182),ctx.globalAlpha]);
      }
      return captures;
    },js);
    const old=[[255,0,0,255],[255,0,0,255],1], end=[[0,0,255,255],[0,0,255,255],1];
    const frames=[old,[[128,0,127,255],[0,128,127,255],1],end,old,[[255,0,0,255],[128,0,127,255],1],end];
    assert.equal(result.length,frames.length*2);
    result.forEach(([left,right,alpha],i)=>{
      assert.equal(alpha,1);
      const expected=frames[i%frames.length];
      // Canvas implementations can differ by one 8-bit level after blending.
      [left,right].forEach((pixel,p)=>pixel.forEach((value,c)=>{
        const target=expected[p][c];
        assert(Math.abs(value-target)<=(target===127||target===128?1:0),
          "Unexpected pixel at "+[i,p,c]+", expected "+target+", got "+value);
      }));
    });
    console.log("Zoom + upward slide at 0, 50 and 100%, direct self-blit and translated viewport passed");
  }finally{await browser.close()}
}
