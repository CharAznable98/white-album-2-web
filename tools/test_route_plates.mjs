// No real saves or artwork. Verify that old thumbnail-first slots load the
// same picture as normal play, including actual browser request paths.
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {chromium} from "playwright-core";
import {restoredPlate} from "../src/engine/cast.ts";
import {newRoute} from "../src/engine/flow.ts";
import {correctedStems,savedFrame} from "../src/engine/lookahead.ts";
import {bgUrl} from "../src/engine/manifest.ts";
import {cursorAt,isSave} from "../src/engine/store.ts";
import {previewFast} from "./preview_fast.mjs";

const data=file=>JSON.parse(readFileSync("public/data/"+file+".json"));
const manifest=data("manifest");
const cases=[];
function fixture(scene,pc,tod,old,expected,pick=0) {
  const program=data("scenario/"+scene);
  const idx=program.ops.findIndex((op,i)=>i>pc && op.t==="line");
  const url=bgUrl(manifest,"root",expected);
  assert(url);
  const slot={scene,scope:"root",idx,cursor:cursorAt(program.ops[idx]),version:1,route:{...newRoute([21]),pick},
    label:"",at:new Date().toISOString(),bg:null,filter:null,sprites:{},tod,bgStems:["tv"+old.slice(1),old]};
  assert(isSave(slot));
  const original=structuredClone(slot);
  const preload=[...savedFrame(manifest,slot)];
  // A pick-dependent slot defers selection until its script arrives.
  assert.deepEqual(preload,pick===1?[]:[url],scene+" preload "+idx);
  const actual=correctedStems(scene,tod,restoredPlate(program,idx,pick,slot.bgStems));
  assert.equal(actual.map(name=>bgUrl(manifest,"root",name)).find(Boolean),url,scene+" restore "+idx);
  assert.deepEqual(slot,original);
  cases.push({slot,url,old,expected});
}
fixture("2009",3183,2,"b103303","b103302");
fixture("3013",1478,3,"b213602","b213603");
fixture("3013",1547,3,"b204802","b204803");
fixture("3013",1705,2,"b204802","b204802");
for(const [pc,n] of [[795,210300],[827,210400],[879,210402],[956,210404],[1146,210406]]) {
  for(const pick of [0,1]) fixture("3904",pc,0,"v"+n,"v"+(n+pick),pick);
}
console.log(cases.length,"legacy plate candidates passed");
if(process.argv.includes("--browser")) {
  const server=process.env.BASE?null:await previewFast(0);
  const base=process.env.BASE??server.resolvedUrls.local[0];
  const deployed=await (await fetch(new URL("data/manifest.json",base))).json();
  const browser=await chromium.launch({executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});
  try {
    for(const {slot,url,old,expected} of cases) {
      const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:"block",reducedMotion:"reduce"});
      page.setDefaultTimeout(6000);
      const requested=[];
      const asset=deployed.losslessPlates?.includes(url)?url.replace(/\.png$/,".webp"):url;
      await page.addInitScript(blob=>localStorage.setItem("wa2.save.auto",JSON.stringify(blob)),slot);
      await page.route(/\/assets\/(?:bgs|save-previews)\/[^/]+\/t?[bv]\d+\./i,route=>{
        const path=new URL(route.request().url()).pathname;
        requested.push(path);
        const color=path==="/"+asset?"#00ff00":"#ff0000";
        return route.fulfill({contentType:"image/svg+xml",body:
          '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="100%" height="100%" fill="'+color+'"/></svg>'});
      });
      await page.goto(base);
      await page.getByRole("button",{name:"自动档",exact:true}).click();
      await page.waitForFunction(()=>{
        const ctx=document.querySelector(".stage canvas")?.getContext("2d");
        return ctx && ctx.getImageData(16,16,1,1).data[1]>245;
      }).catch(async error=>{
        console.error({scene:slot.scene,pc:slot.idx,expected,url,requested,frame:await page.evaluate(()=>({
          color:[...document.querySelector(".stage canvas").getContext("2d").getImageData(16,16,1,1).data],
          urls:window.__wa2?.bgUrls,stems:window.__wa2?.stems,
        }))});
        throw error;
      });
      assert(requested.includes("/"+asset));
      if(old!==expected) assert(!requested.some(p=>p.includes("/"+old+".")),slot.scene+" wrong branch request");
      assert(!requested.some(p=>/\/tv\d+\./i.test(p)));
      await page.close();
    }
    console.log(cases.length,"isolated browser restores: correct network selection and stage pixels");
  } finally {await browser.close();await server?.close();}
}
