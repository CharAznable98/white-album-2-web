import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { newRoute } from "../src/engine/flow.ts";

// A saved scene and the runtime use the archive's .png identity. A wire
// assertion must compare the actual encoded file chosen by this build.
export async function platePaths(base) {
  const response=await fetch(new URL("data/manifest.json",base));
  if (!response.ok) throw new Error("Missing image catalog");
  const {losslessPlates}=await response.json();
  const variants=new Set(losslessPlates);
  return path=>variants.has(path.replace(/^\//,"")) ? path.slice(0,-4)+".webp" : path;
}

// Saves and channel IDs use archive paths. Network probes must intercept
// the canonical object served by the specific build under test.
export async function physicalAudio(page,logical) {
  const key=logical.replace(/^assets\/audio\//,"");
  const response=await page.request.get(new URL("data/manifest.json",page.url()).href);
  if (!response.ok()) throw new Error("Missing media catalog");
  const manifest=await response.json();
  const resolved=manifest.audioAliases?.[key] ?? key;
  if (manifest.pcmStreams?.[resolved]) return manifest.pcmStreams[resolved].path;
  return "assets/audio/"+(manifest.pcmEffects?.includes(resolved) ? resolved.slice(0,-4)+".bin" : resolved);
}

// Start on the line just before the selected prompt or ending. The former
// short click loops no longer reach them after restoring the full scripts.
export async function beforeStop(page, scene="2019", choice=0) {
  const {ops}=JSON.parse(readFileSync(new URL("../public/data/scenario/"+scene+".json",import.meta.url)));
  const stop=choice<0 ? ops.length : ops.map((op,i)=>op.t==="choice"?i:null).filter(i=>i!==null)[choice];
  const idx=ops.slice(0,stop).findLastIndex(op=>op.t==="line");
  if (idx<0 || stop==null) throw new Error("Missing stop in "+scene);
  const route=newRoute();
  if (scene==="2019") route.g[8]=route.g[9]=route.g[10]=3;
  const blob={scene,scope:"root",idx,route,sprites:{},bg:null,filter:null,at:"",label:""};
  const url=new URL(page.url());
  url.hash="";
  url.searchParams.set("storyTest",scene+"-"+choice+"-"+Date.now());
  // A pending transition in the old document can still autosave while
  // navigation is in flight. Seed the new title before it reads storage,
  // and never reinstall this seed on a reload or a later visit.
  const seed=await page.addInitScript(({href,blob})=>{
    if(window===window.top && location.href===href)
      localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
  },{href:url.href,blob});
  try { await page.goto(url.href); }
  finally { await seed.dispose(); }
  await page.getByRole("button",{name:/自动档/}).click();
  await page.waitForFunction(()=>!!window.__wa2?.line);
  assert.deepEqual(await page.evaluate(()=>[window.__wa2.scene,window.__wa2.idx]),[scene,idx],
    "Automatic save opened the wrong story position");
}

