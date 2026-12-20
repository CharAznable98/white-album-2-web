// Native 1005.bnr statements 5334..5386: clear, 12 stops, redraw 1044.
import {expectBuild} from "./expect_build.mjs";
import {chromium} from "playwright-core";
import {existsSync,readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {newRoute} from "../src/engine/flow.ts";
import {isSave,cursorAt} from "../src/engine/store.ts";
const {ops}=JSON.parse(readFileSync("public/data/scenario/1005.json"));
const lines=readFileSync("public/data/scripts/root/1005.txt","utf8").split(",");
const save={scene:"1005",scope:"root",idx:4011,version:1,route:newRoute(),cursor:cursorAt(ops[4011]),
  sprites:{kaz:"kaz002307.tga",set:"set002115.tga"},positions:{kaz:0,set:2},bg:null,bgStems:["b104403"],
  filter:null,at:new Date().toISOString(),label:"1005"};
assert(isSave(save));
const browser=await chromium.launch({executablePath:process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/chromium"].find(existsSync)});
try {
  const p=await browser.newPage({viewport:{width:1904,height:965},reducedMotion:process.argv.includes("--animated")?"no-preference":"reduce"});
  p.setDefaultTimeout(30000);
  p.on("pageerror",e=>console.error(e.message));
  await p.addInitScript(save=>{localStorage.setItem("wa2.save.quick",JSON.stringify(save));
    window.lit=()=>{
      const canvas=document.querySelector(".stage > canvas"),ctx=canvas.getContext("2d");
      let lit=0;
      for(let x=1;x<=9;x++)for(let y=1;y<=5;y++)
        if(ctx.getImageData(canvas.width*x/10,canvas.height*y/10,1,1).data.slice(0,3).some(c=>c>12))lit++;
      return lit;
    };
  },save);
  await p.goto(new URL("#scene=1005",process.env.BASE).href,{waitUntil:"domcontentloaded"});
  await p.waitForFunction(()=>window.__wa2?.scene==="1005" && !!window.__wa2.line);
  await expectBuild(p);
  await p.keyboard.press("l");
  const stops=[4011,4013,4017,4020,4023,4026,4029,4032,4035,4038,4041,4044,4047,4052];
  for(const idx of stops){
    const token=ops[idx].token;
    const expected=lines[token].replace(/\s/g,"");
    const speaker=idx>=4017 ? lines[token-1] : "";
    // A canvas frame can span several lines. Check the actual dialogue layer.
    await p.waitForFunction(({idx,expected,speaker})=>window.__wa2?.idx===idx &&
      document.querySelector(".dialogue.revealed .dialogue-body")?.textContent.replace(/\s/g,"")===expected &&
      (document.querySelector(".dialogue-speaker")?.textContent??"")===speaker,{idx,expected,speaker});
    const room=idx===4011||idx===4052;
    await p.waitForFunction(room=>!window.__wa2.bgFading && (room?window.lit()>20:window.lit()===0),room);
    const frame=await p.evaluate(()=>({idx:window.__wa2.idx,stems:window.__wa2.stems,lit:window.lit(),line:document.querySelector(".dialogue-body").textContent.slice(0,7)}));
    console.log(frame);
    if(room)assert(frame.stems.includes("b104403"));
    else assert(!frame.stems?.length);
    if(idx!==4052)await p.keyboard.press("Space");
  }
  assert.equal(new URL(p.url()).hash,"");
} finally {await browser.close();}
