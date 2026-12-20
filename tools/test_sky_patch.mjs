// Generate only the optional CATCH patch, in a temporary directory. No
// production build, live server, character assets or screenshots required.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {mkdir,mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {build} from "esbuild";
import {chromium,firefox,webkit} from "playwright-core";
import {buildSkyPatch,verifySkyPatch} from "./sky_patch.mjs";
import {encodeLossless} from "./title_assets.mjs";

const plates=["assets/bgs/bak/b106002.png","assets/bgs/bak/B980100.png"];
const variants=plates.map(name=>name.slice(0,-4)+".webp");
const assets=new Map();
const temp=await mkdtemp(join(tmpdir(),"wa2-sky-"));
let patch;
try {
  await mkdir(join(temp,"assets/bgs/bak"),{recursive:true});
  assert.equal(await buildSkyPatch("public",temp,[]),undefined);
  patch=await buildSkyPatch("public",temp,plates);
  const size=await verifySkyPatch("public",temp,patch,plates);
  assets.set(patch,await readFile(join(temp,patch)));
  for (const [i,file] of plates.entries()) {
    const bytes=await readFile(join("public",file));
    assets.set(file,bytes);
    assets.set(variants[i],await encodeLossless(bytes));
  }
  assert(size<assets.get(variants[1]).length/5);
  console.log(patch,size,"saved",assets.get(variants[1]).length-size,"bytes");
} finally {await rm(temp,{recursive:true});}

const manifest=JSON.parse(await readFile("public/data/manifest.json"));
for (const name of ["assets/bgs/root/f0078.png","assets/bgs/ic/weather.png"])
  assets.set(name,await readFile(join("public",name)));
const source=await build({stdin:{contents:
  'export {InterludeLayer} from "./src/engine/interlude.ts";'+
  'export {FrameImages,configurePlates} from "./src/engine/imageCache.ts";',
  resolveDir:process.cwd()},platform:"browser",format:"esm",bundle:true,write:false});
const metadata={bgs:manifest.bgs,sound:{se:{ic:{},root:{}}},losslessPlates:plates};

async function exercise(browser,mode) {
  const page=await browser.newPage({serviceWorkers:"block"});
  const requests=[],gate=Promise.withResolvers();
  const missing=mode==="missing";
  await page.route("**/*",async route=>{
    const key=new URL(route.request().url()).pathname.slice(1);
    if (!key) return route.fulfill({contentType:"text/html",body:"<!doctype html>"});
    if (key==="engine.js") return route.fulfill({contentType:"text/javascript",body:source.outputFiles[0].text});
    if (!assets.has(key)) return route.abort();
    requests.push(key);
    if (missing && (key===patch || key===variants[1])) return route.fulfill({status:404,body:"absent"});
    if (key===patch) {
      if (mode==="timeout") {
        await gate.promise;
        return route.abort().catch(()=>{});
      }
      if (mode==="corrupt") return route.fulfill({contentType:"image/webp",body:"broken"});
      if (mode==="wrong") return route.fulfill({contentType:"image/svg+xml",
        body:'<svg xmlns="http://www.w3.org/2000/svg" width="510" height="303"/>'});
    }
    return route.fulfill({contentType:key.endsWith(".png")?"image/png":"image/webp",body:assets.get(key)});
  });
  try {
    await page.goto("http://localhost/");
    const catalog=mode==="legacy"?metadata:{...metadata,skyPatch:patch};
    const results=await page.evaluate(async ({mode,catalog})=>{
      const {InterludeLayer,FrameImages,configurePlates}=await import("/engine.js");
      configurePlates(catalog.losslessPlates);
      const canvas=document.createElement("canvas");
      canvas.width=1280;canvas.height=720;
      const ctx=canvas.getContext("2d",{willReadFrequently:true});
      const result=[];
      for (const label of (["legacy","patched"].includes(mode)?[100,101,102]:[100])) {
        let seed=42;
        Math.random=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/2**32);
        const readers=new FrameImages(),abort=new AbortController();
        const start=performance.now();
        if (mode==="patched") void InterludeLayer.prepareCard(label,catalog,"ic",abort.signal);
        const layer=readers.include(()=>new InterludeLayer(label,catalog,"ic"));
        abort.abort();
        do {
          if (performance.now()-start>6000) throw Error("CATCH held the black frame too long");
          readers.draw(()=>layer.draw(ctx));
          if (layer.loading) {
            if(layer.advance(300)!==undefined) throw Error("CATCH cue ran before the sky arrived");
            await new Promise(resolve=>requestAnimationFrame(resolve));
          }
        } while (layer.loading);
        let frame=0;
        const samples=[];
        for (const target of [120,195,267,320]) {
          const cue=layer.advance((target-frame)*1000/60);
          frame=target;
          readers.draw(()=>layer.draw(ctx));
          const hash=await crypto.subtle.digest("SHA-256",ctx.getImageData(0,0,1280,720).data);
          samples.push([cue,btoa(String.fromCharCode(...new Uint8Array(hash)))]);
        }
        result.push(samples);
      }
      return result;
    },{mode,catalog});
    const count=key=>requests.filter(name=>name===key).length;
    assert.equal(count(variants[0]),1,mode+" first sky");
    assert.equal(count(patch),mode==="legacy"?0:1,mode+" patch");
    assert.equal(count(variants[1]),mode==="patched"?0:1,mode+" second sky");
    assert.equal(count(plates[1]),Number(missing),mode+" PNG fallback");
    assert.equal(results[0][3][1],"HS0ycIHKMxrn5aMYrCrPtG/3LeDuq5fkSXkfUQqDspo=",mode);
    return results;
  } finally {
    gate.resolve();
    await page.close();
  }
}

for (const engine of [chromium,webkit,firefox]) {
  const executablePath=engine===chromium?process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync):undefined;
  const browser=await engine.launch({executablePath});
  try {
    const original=await exercise(browser,"legacy");
    assert.deepEqual(await exercise(browser,"patched"),original);
    for (const mode of ["missing","corrupt","wrong","timeout"])
      assert.deepEqual(await exercise(browser,mode),original.slice(0,1),mode);
    console.log(engine.name(),"all three sky cards and four fallback cases passed");
  } finally {await browser.close();}
}
