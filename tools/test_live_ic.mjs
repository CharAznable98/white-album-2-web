// Read-only media probe. Fetch only the published index, HTML and selected
// IC assets in a new Chromium context. No user data or game saves needed.
// BASE=https://white-album-2-web.pages.dev/ node tools/test_live_ic.mjs
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {existsSync,readFileSync} from "node:fs";
import {chromium} from "playwright-core";
import {assetScope,bgUrl,spriteUrl,voiceUrl} from "../src/engine/manifest.ts";
import {VoicePacks} from "../src/engine/voicePacks.ts";
import {maskName} from "../src/engine/transitions.ts";

const base=new URL(process.env.BASE??"https://white-album-2-web.pages.dev/");
const local=JSON.parse(readFileSync("dist/data/manifest.json"));
const digest=data=>createHash("sha256").update(data).digest("base64");
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync)});
try {
  const ctx=await browser.newContext({serviceWorkers:"block",locale:"zh-CN"});
  const p=await ctx.newPage();
  await p.route("**/*",r=>new URL(r.request().url()).origin===base.origin?r.continue():r.abort());
  // Fetch against the live origin without navigating to the game shell,
  // so auto-starting music and title artwork don't consume the test budget.
  const response=await p.goto(new URL("data/manifest.json",base).href);
  assert.equal(response.status(),200);
  assert.equal(response.url(),new URL("data/manifest.json",base).href);
  const bytes=await response.body(),live=JSON.parse(bytes);
  const html=await p.evaluate(async url=>{
    const r=await fetch(url,{credentials:"omit",redirect:"error"});
    if(!r.ok) throw Error("HTML "+r.status);
    return r.text();
  },base.href);
  assert.match(live.build,/^\d{13}$/);
  assert.equal(live.build,html.match(/<meta name="wa2-build" content="(\d+)"/)?.[1],"edge has mixed releases");
  console.log("IC media",base.host,"live",live.build,"local",local.build);
  const list=new Map(),packs=new VoicePacks(live.voicePacks);
  function sample(path,id) {
    assert.match(path,/^assets\/(?:audio\/voice|bgs|sprites|entry-previews)\/[\w-]+\/[\w-]+\.(?:png|webp|avif|ogg|bin)$/);
    if (!list.has(path)) {
      const raw=readFileSync("dist/"+path);
      list.set(path,{path,bytes:raw.length,sha256:digest(raw),id});
    }
    return list.get(path);
  }
  const media=path=>live.losslessPlates.includes(path)?path.replace(".png",".webp"):path;
  const scenes=["1001","1002","1003","1004","1005","1006","1007","1008","1008_020"];
  for (const id of scenes) {
    const script="scenario/"+id+".json",raw=readFileSync("dist/data/"+script);
    assert.equal(live.integrity[script],"sha256-"+digest(raw),"scenario changed "+id);
    const scope=assetScope(live,id),ops=JSON.parse(raw).ops;
    const records=ops.filter(o=>o.t==="effect").map(o=>o.rec);
    const voices=records.filter(r=>r.ev==="voice").map(r=>voiceUrl(r.clip));
    // Probe both ends of each chapter, including an unpacked recording
    // and the change from ic to root. IC 1001 intentionally has no voices.
    if (id==="1001") {
      assert.equal(voices.length,0);
      for (const rec of records.filter(r=>r.ev==="img")) {
        const mask=maskName(rec.transition);
        if (mask) sample(media(bgUrl(live,scope,mask)),id);
      }
    } else {
      if (id==="1002") assert.deepEqual(voices.slice(0,3),[0,1,2].map(i=>voiceUrl("ic/v0000"+i)));
      for (const url of [...voices.slice(0,id==="1002"?3:1),voices.at(-1)]) {
        const clip=packs.lookup(url);
        const item=sample(clip?.group.url??url,id);
        const original=readFileSync("public/"+url);
        (item.cues??=[]).push({index:clip?.index,sha256:digest(original),url});
      }
    }
    if (id==="1008_020") continue;
    const stem=records.find(r=>r.ev==="img" && r.stems?.length).stems[0];
    const bg=bgUrl(live,scope,stem);
    sample(media(bg),id);
    if (live.entryPreviews.includes(bg))
      sample(bg.replace("/bgs/","/entry-previews/").replace(".png",".avif"),id);
    const cast=records.find(r=>r.ev==="spr" && r.file);
    if (cast) sample(spriteUrl(live,scope,cast.file.replace(/\.tga$/i,"")),id);
  }
  const total=[...list.values()].reduce((n,file)=>n+file.bytes,bytes.length+Buffer.byteLength(html));
  assert(list.size>=20 && list.size<=40 && total<10*1024*1024,"probe budget "+list.size+" files "+total+" bytes");
  const report=await p.evaluate(async({base,files})=>{
    const digest=async raw=>btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256",raw))));
    const decoder=new OfflineAudioContext(2,1,48000);
    const report=[];
    async function check(file) {
      const {path,id,cues}=file;
      try {
        const response=await fetch(new URL(path,base),{credentials:"omit",redirect:"error",signal:AbortSignal.timeout(30000)});
        if (response.status!==200) throw Error("HTTP "+response.status);
        const raw=await response.arrayBuffer();
        if (raw.byteLength!==file.bytes || await digest(raw)!==file.sha256)
          throw Error("unexpected payload "+raw.byteLength+" "+response.headers.get("content-type"));
        if (!cues) {
          const bitmap=await createImageBitmap(new Blob([raw]));
          if (!bitmap.width || !bitmap.height) throw Error("empty image");
          bitmap.close();
        } else for (const {index,url,sha256} of cues) {
          const view=new DataView(raw);
          const clip=index===undefined?raw.slice(0):raw.slice(view.getUint32(8+4*index,true),view.getUint32(12+4*index,true));
          if(await digest(clip)!==sha256) throw Error("wrong clip "+url);
          const pcm=await decoder.decodeAudioData(clip);
          if (!pcm.length || !pcm.getChannelData(0).some(f=>Math.abs(f)>1e-5)) throw Error("silent "+url);
        }
        report.push({path,id,voices:cues?.length??0});
      } catch (e) {report.push({path,id,error:String(e)});}
    }
    // Limit in-flight requests and simultaneous image decoding on the host.
    await Promise.all(Array.from({length:3},async()=>{while(files.length) await check(files.pop());}));
    return report;
  },{base:base.href,files:[...list.values()]});
  const errors=report.filter(item=>item.error);
  console.log({scenes,files:report.length,images:report.filter(r=>r.voices===0).length,
    decodedVoices:report.reduce((n,item)=>n+(item.voices??0),0),bytesIncludingManifestAndHTML:total,
    failures:errors.length});
  assert.equal(report.length,list.size);
  assert.deepEqual(errors,[]);
} finally {await browser.close();}
