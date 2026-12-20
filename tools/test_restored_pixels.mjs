// Use the release's own saved-game restore path and compare its visible canvas
// against native-verified source pixels, including the actual production CDN.
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {chromium} from "playwright-core";
import {Runner} from "../src/engine/runner.ts";
import {newRoute} from "../src/engine/flow.ts";
import {cursorAt} from "../src/engine/store.ts";

const base=process.env.BASE??"http://127.0.0.1:4174/";
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync);
const browser=await chromium.launch({executablePath:chrome});
const build=JSON.parse(readFileSync("dist/data/manifest.json")).build;
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
try {
  // These three ordinary, unfiltered frames have no camera offset or actor LUT.
  // Named center positions come from the client's horizontal placement table.
  for(const [scene,idx,stem,center] of [
    ["1002",724,"set001106",928],["1008",35,"set003101",928],["2003",84,"say001004",256]
  ]) {
    const program=JSON.parse(readFileSync("dist/data/scenario/"+scene+".json"));
    const r=new Runner();
    r.load(scene,readFileSync("dist/data/scripts/root/"+scene+".txt","utf8"),program,newRoute());
    for(let i=0;i<idx+1;i++) {
      const step=r.step();
      assert.equal(step.kind,"line");
      if(r.idx>=idx) break;
      r.afterLine();
    }
    assert.equal(r.idx,idx);
    assert(Object.values(r.sprites).includes(stem+".tga"));
    const save={scene,idx,scope:"root",route:r.route,label:"",at:"",sprites:r.sprites,
      filter:r.filter,chroma:r.chroma,tod:r.tod,bg:r.bg,bgStems:r.bgStems,spriteStyle:r.spriteStyle,
      positions:r.positions,cursor:cursorAt(program.ops[idx])};
    const p=await browser.newPage({viewport:{width:1280,height:720},deviceScaleFactor:1,
      reducedMotion:"reduce",serviceWorkers:"block"});
    p.setDefaultTimeout(15000);
    await p.addInitScript(save=>localStorage.setItem("wa2.save.auto",JSON.stringify(save)),save);
    const path="assets/sprites/root/"+stem+".png";
    await p.goto(new URL("?title=1",base).href,{waitUntil:"domcontentloaded"});
    assert.equal(await p.locator('meta[name="wa2-build"]').getAttribute("content"),build);
    const response=p.waitForResponse(new URL(path,base).href);
    await p.getByRole("button",{name:/自动档/}).click();
    const raw=await (await response).body();
    assert.equal(sha(raw),sha(readFileSync("public/"+path)));
    await p.waitForFunction(idx=>window.__wa2?.idx===idx && !!window.__wa2?.line,idx);
    const pixels=await p.evaluate(async ({encoded,center})=>{
      const img=new Image();
      img.src="data:image/png;base64,"+encoded;
      await img.decode();
      const source=document.createElement("canvas");
      source.width=img.width; source.height=img.height;
      const ctx=source.getContext("2d");
      ctx.drawImage(img,0,0);
      const frame=document.querySelector(".stage > canvas").getContext("2d");
      const bytes=ctx.getImageData(0,0,img.width,img.height).data;
      const end=performance.now()+8000;
      let matched=0,total=0;
      do {
        await new Promise(r=>setTimeout(r,60));
        const stage=frame.getImageData(center-img.width/2,720-img.height,img.width,img.height).data;
        matched=total=0;
        for(let i=0;i<bytes.length;i+=4) {
          if(bytes[i+3]!==255) continue;
          total++;
          if(bytes[i]===stage[i] && bytes[i+1]===stage[i+1] && bytes[i+2]===stage[i+2]) matched++;
        }
        if(total===matched) break;
      } while(performance.now()<end);
      return {matched,total};
    },{encoded:raw.toString("base64"),center});
    console.log(new URL(base).hostname,scene,idx,stem,pixels);
    assert(pixels.total>10000 && pixels.matched===pixels.total,"incorrect sprite, position, or colour");
    await p.close();
  }
} finally {await browser.close();}

