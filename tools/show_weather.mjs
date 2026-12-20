/** Capture reproducible stills from the web stage at five actual story stops.
 * Start with the matching background instruction so no user's save is needed. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { Runner } from "../src/engine/runner.ts";
import { newRoute } from "../src/engine/flow.ts";
import { cursorAt, isSave } from "../src/engine/store.ts";
import { assetScope } from "../src/engine/manifest.ts";
import { weatherSheets } from "../src/engine/weather.ts";

const dir=process.env.SHOTS??"tools/shots";
mkdirSync(dir,{recursive:true});
const base=process.env.BASE??"http://localhost:4174/";
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync)});
const data=key=>JSON.parse(readFileSync("public/data/"+key+".json","utf8"));
const manifest=data("manifest");
try {
  const p=await browser.newPage({viewport:{width:1280,height:720},reducedMotion:"reduce",serviceWorkers:"block"});
  p.setDefaultTimeout(10000);
  await p.addInitScript(()=>{
    let seed=2;
    Math.random=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/2**32);
    const draw=CanvasRenderingContext2D.prototype.drawImage;
    window.painted=new Set();
    CanvasRenderingContext2D.prototype.drawImage=function(image,...args) {
      draw.call(this,image,...args);
      if (image.src) window.painted.add(decodeURIComponent(image.src.split("/").pop()).replace(/\.png$/,""));
    };
  });
  for(const [scene,start,kind] of [["2322",17,1],["3009",567,0],["1010_030",1727,3],["2025",343,6],["1001",5,4]]) {
    await p.goto(base+"?weather="+scene);
    const program=data("scenario/"+scene),r=new Runner();
    r.load(scene,readFileSync("public/data/scripts/root/"+scene+".txt","utf8"),program,newRoute(),start);
    assert.equal(r.step().kind,"line");
    assert.deepEqual(r.sprites,{});
    assert.equal(r.weather?.kind,kind);
    assert(r.weather.enabled && /^b\d+$/.test(r.bgStems[0]));
    const blob={scene,scope:assetScope(manifest,scene),idx:r.idx,cursor:cursorAt(program.ops[r.idx]),
      version:1,at:"",label:"",route:r.route,bgStems:r.bgStems,bg:r.bg,sprites:{},positions:{},
      filter:r.filter,camera:r.camera,exposure:r.exposure,weather:r.weather};
    assert(isSave(blob));
    await p.evaluate(b=>localStorage.setItem("wa2.save.auto",JSON.stringify(b)),blob);
    await p.reload();
    await p.getByRole("button",{name:/自动档/}).click();
    await p.waitForFunction(({bg,sheets})=>window.painted.has(bg) && sheets.every(n=>window.painted.has(n)),
      {bg:r.bgStems[0],sheets:weatherSheets(kind)});
    const url=await p.locator(".stage canvas[role=img]").evaluate(cv=>cv.toDataURL());
    writeFileSync(dir+"/weather-"+scene+".png",Buffer.from(url.split(",")[1],"base64"));
    console.log(scene,r.idx,r.bgStems[0],kind);
  }
} finally { await browser.close(); }
