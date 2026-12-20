// Compare the full RGBA grids actually presented to the transition shader.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";

const base=new URL(process.env.BASE??"http://localhost:4174/");
const manifest=await (await fetch(new URL("data/manifest.json",base))).json();
const masks=manifest.losslessPlates?.filter(p=>p.startsWith("assets/bgs/root/"))??[];
assert(masks.includes("assets/bgs/root/f0000.png"));
assert(!masks.includes("assets/bgs/root/f0040.png"),"RGB overlay isn't a transition mask");
for (const engine of [chromium,firefox,webkit]) {
  const b=await engine.launch(engine===chromium ? {executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/chromium","/usr/bin/google-chrome"
  ].find(existsSync)} : {});
  try {
    const p=await b.newPage({serviceWorkers:"block"});
    await p.goto(new URL("data/manifest.json",base).href);
    const result=await p.evaluate(async ({base,masks})=>{
      const canvas=document.createElement("canvas");
      canvas.width=1280;canvas.height=720;
      const ctx=canvas.getContext("2d",{willReadFrequently:true});
      const raster=async name=>{
        const img=new Image();
        img.src=new URL(name,base).href;
        await img.decode();
        if(img.naturalWidth!==1280 || img.naturalHeight!==720)throw Error(name);
        ctx.clearRect(0,0,1280,720);
        ctx.drawImage(img,0,0);
        return ctx.getImageData(0,0,1280,720).data;
      };
      for(const path of masks) {
        const a=await raster(path),b=await raster(path.replace(/\.png$/,".webp"));
        for(let i=0;i<a.length;i++)if(a[i]!==b[i])return {path,i,png:a[i],webp:b[i]};
      }
      return masks.length;
    },{base:base.href,masks});
    assert.equal(result,masks.length);
    console.log(engine.name(),result,"pixel-identical transition masks at 1280 × 720");
  } finally {await b.close();}
}
