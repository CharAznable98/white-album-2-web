// Resolve both branches of every IC image command (--all for all scripts) against a production
// manifest. Decode the actual transfers locally without sending user saves.
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {chromium} from "playwright-core";
import {preview} from "vite";
import {assetScope,bgUrl,spriteUrl} from "../src/engine/manifest.ts";
import {maskName} from "../src/engine/transitions.ts";

const all=process.argv.includes("--all");
const read=file=>JSON.parse(readFileSync("dist/data/"+file+".json","utf8"));
const manifest=read("manifest"),paths=new Set();
let scenes=0,cuts=0,clears=0,actors=0,layers=0,masks=0;
for (const id of manifest.scripts.root) {
  const scope=assetScope(manifest,id);
  if(!all && scope!=="ic") continue;
  const {ops,visuals}=read("scenario/"+id);
  scenes++;
  for (const r of [...Object.values(visuals??{}).flat(),...ops.filter(op=>op.t==="effect").map(op=>op.rec)]) {
    const requirePath=url=>{
      assert(url && existsSync("dist/"+decodeURIComponent(url)),id+" missing "+JSON.stringify(r));
      paths.add(url);
    };
    if (r.ev==="img") {
      cuts++;
      if(r.clear) clears++;
      for(const stems of [r.stems,r.alternateStems]) if (stems?.length)
        requirePath(stems.map(s=>bgUrl(manifest,scope,s)).find(Boolean));
      const mask=maskName(r.transition??1);
      if(mask) {masks++;requirePath(bgUrl(manifest,scope,mask));}
    } else if (r.ev==="spr" && r.show && r.file) {
      actors++;
      requirePath(spriteUrl(manifest,scope,r.file.replace(/\.tga$/i,"")));
    } else if (r.ev==="overlay" && r.action==="show") {
      layers++;
      requirePath(bgUrl(manifest,scope,r.name));
    }
  }
}
assert(scenes && cuts && clears && actors && layers && masks);
const originals=paths.size;
if (manifest.savePreviews) for (const url of [...paths]) {
  if (/\/bgs\/(?:ic_)?bak\/b\d+\.png$/i.test(url))
    paths.add(url.replace("/bgs/","/save-previews/").replace(/\.png$/,".webp"));
}
for (const url of manifest.losslessPlates??[]) if (paths.has(url))
  paths.add(url.replace(/\.png$/,".webp"));
for (const url of manifest.entryPreviews??[]) if (paths.has(url))
  paths.add(url.replace("/bgs/","/entry-previews/").replace(/\.png$/,".avif"));
console.log({scenes,cuts,clears,actors,layers,masks,originals,assets:paths.size});
const server=await preview({configFile:false,build:{outDir:"dist"},preview:{host:"127.0.0.1",port:0,open:false}});
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/chromium","/usr/bin/google-chrome"
].find(existsSync)});
try {
  const p=await browser.newPage({serviceWorkers:"block"});
  await p.goto(server.resolvedUrls.local[0]+"data/manifest.json");
  const errors=await p.evaluate(async urls=>{
    const errors=[];
    async function decode() {
      const image=new Image();
      while(urls.length) {
        const path=urls.pop();
        image.src="/"+path;
        try {
          await image.decode();
          if(!image.naturalWidth || !image.naturalHeight) throw Error("Empty image");
        } catch(err) {errors.push([path,String(err)])}
      }
    }
    await Promise.all(Array.from({length:3},decode));
    return errors;
  },[...paths]);
  assert.deepEqual(errors,[]);
  console.log(all?"Full production scene art decoded":"IC production scene art decoded",paths.size);
} finally {await browser.close();await server.close();}
