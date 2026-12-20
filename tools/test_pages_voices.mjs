// Run against the published build. previewFast and the dev server serve loose Ogg files.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { chromium } from "playwright-core";

const base=(process.env.BASE??"http://localhost:4174/").replace(/\/?$/,"/");
const prefix="assets/audio/voice/";
const voice=(id,scope="root")=>prefix+scope+"/v"+String(id).padStart(5,"0")+".ogg";
const digest=url=>createHash("sha256").update(readFileSync("public/"+url)).digest("hex");
function bank(layout,scope) {
  const originals=readdirSync("public/"+prefix+scope).filter(f=>/^v\d{5}\.ogg$/.test(f)).sort();
  let next=0;
  const groups=layout[scope].map(count=>{
    assert(Number.isInteger(count) && count>=1 && count<=16);
    const id=next;
    const urls=Array.from({length:count},()=>voice(next++,scope));
    // The pack belongs to the revision of its first ID, even if its
    // final clips cross the next 256-ID boundary.
    const revision=layout.revisions[scope][Math.floor(id/256)];
    if(count>1) assert.match(revision,/^[0-9a-f]{16}$/);
    const path=count===1?urls[0]:prefix+scope+"/p"+String(id).padStart(5,"0")+"-"+count+"-"+revision+".bin";
    return {id,path,urls};
  });
  assert.deepEqual(groups.flatMap(g=>g.urls),originals.map(f=>prefix+scope+"/"+f));
  return groups;
}
const response=await fetch(base+"data/manifest.json");
assert.equal(response.status,200);
const {voicePacks}=await response.json();
assert.equal(voicePacks?.version,2,"Use BASE pointing at the Pages deployment with packed voices");
const root=bank(voicePacks,"root"),ic=bank(voicePacks,"ic");
const physical=new Map([...root,...ic].flatMap(g=>g.urls.map(url=>[url,g.path])));
// The opening dialogue of 2003 uses consecutive root clips v00727–v00743.
// Find the first new pack after at least two lines of the same conversation.
const boundary=root.find(g=>g.id>=729 && g.id<=743 && g.urls.length>1);
assert(boundary,"no package boundary in scene 2003 opening");
const opening=Array.from({length:boundary.id-726},(_,i)=>voice(727+i));
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});

async function check(sw) {
  const context=await browser.newContext({serviceWorkers:sw?"allow":"block",reducedMotion:"reduce"});
  const errors=[],network=[],requests=[],faults=new Map();
  const page=await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",req=>{
    if (req.url().startsWith(base+prefix)) requests.push(req.url().slice(base.length));
  });
  // Context routes catch the worker's own requests as well. A cached response
  // appears in 'requests' but should never make another trip to 'network'.
  await context.route("**/assets/audio/voice/**",async route=>{
    const url=route.request().url().slice(base.length);
    network.push(url);
    const path=url.split("?")[0];
    const fault=faults.get(path);
    if (!fault) return route.continue();
    if (!--fault.left) faults.delete(path);
    const {kind}=fault;
    if (kind==="html") return route.fulfill({status:200,contentType:"text/html",body:"<!doctype html>SPA fallback"});
    const upstream=await route.fetch();
    let body=Buffer.from(await upstream.body());
    if (kind==="truncated") body=body.subarray(0,-1);
    else if (kind==="wrong ID") body.writeUInt32LE(body.readUInt32LE(4)+1,4);
    else if (kind==="bad CRC") body[body.readUInt32LE(12)-4]^=1;
    else body.fill(0,0,4);
    await route.fulfill({status:200,contentType:"application/octet-stream",body});
  });
  await page.addInitScript(saveData=>{
    Object.defineProperty(navigator,"connection",{value:{effectiveType:"4g",saveData}});
    // Check the bytes that reached actual scheduled sources, not just URLs.
    const buffers=new WeakMap();
    const decode=AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData=async function(raw,...args){
      const hash=crypto.subtle.digest("SHA-256",raw.slice(0));
      const decoded=await decode.call(this,raw,...args);
      buffers.set(decoded,hash.then(buf=>Array.from(new Uint8Array(buf),
        b=>b.toString(16).padStart(2,"0")).join("")));
      return decoded;
    };
    window.voiceStarts=[];
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args) {
      window.voiceStarts.push(buffers.get(this.buffer));
      return start.apply(this,args);
    };
  },sw);
  if (sw) {
    await page.goto(base);
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  }
  await page.goto(base+"?voices=1#scene=2003");
  await page.waitForFunction(()=>window.__wa2?.idx===15 && !!window.__wa2.line);
  await page.keyboard.press("Shift");
  await page.waitForFunction(()=>window.__wa2.audioState.ctx==="running" &&
    window.__wa2.audioState.active.some(c=>c.key==="voice0" && c.scheduled===1));
  for (const url of opening.slice(1)) {
    if (url===opening.at(-1)) {
      // Wait while the previous line is still showing, past the 450 ms
      // lookahead timer. In data saver mode only demand may fetch this pack.
      if (sw) {
        await page.waitForTimeout(700);
        assert(!requests.includes(boundary.path),"lookahead ignored Save-Data");
      } else {
        await page.waitForFunction(path=>performance.getEntriesByName(new URL(path,location).href).length,
          boundary.path);
        assert.equal(await page.evaluate(()=>window.__wa2.voice),opening.at(-2));
      }
    }
    await page.keyboard.press("Space");
    await page.waitForFunction(url=>window.__wa2.voice===url &&
      window.__wa2.audioState.active.some(c=>c.key==="voice0" && c.scheduled===1 && c.url===url),url);
  }
  const first=await page.evaluate(async()=>{
    const save=JSON.parse(localStorage.getItem("wa2.save.auto"));
    const starts=await Promise.all(window.voiceStarts.splice(0));
    window.__wa2Audio.stopAll();
    return {saved:[...save.history.map(line=>line.voice),save.sound.voice0.url],starts};
  });
  assert.deepEqual(first.saved,opening);
  for (const url of first.saved) assert(first.starts.includes(digest(url)));
  const once=path=>{
    for (const calls of [requests,network]) assert.equal(calls.filter(s=>s===path).length,1,path);
  };
  for (const url of first.saved) once(physical.get(url));
  async function play(url) {
    const result=await page.evaluate(async url=>{
      const audio=window.__wa2Audio;
      await audio.playVoice(url);
      return {voice:window.__wa2.voice,active:audio.state().active.map(c=>[c.key,c.url,c.scheduled]),
        started:await Promise.all(window.voiceStarts.splice(0))};
    },url);
    assert.deepEqual(result,{voice:url,active:[["voice0",url,1]],started:[digest(url)]});
  }
  // Scene lookahead may already own the first few packs. Select cold
  // samples by the deployed partition rather than assuming a fixed stride.
  const cold=g=>!requests.includes(g.path) && !network.includes(g.path);
  const packed=g=>g.urls.length>1 && cold(g);
  const both=new Map(ic.slice(0,-1).filter(packed).map(g=>[g.id,g]));
  const common=root.find(g=>packed(g) && both.has(g.id));
  assert(common,"need two packs with the same base ID in different banks");
  const loose=root.slice(0,-1).find(g=>cold(g) && g.urls.length===1);
  assert(loose);
  for (const group of [common,both.get(common.id),loose,ic.at(-1),root.at(-1)]) {
    for (const url of [...group.urls].reverse()) await play(url);
    once(group.path);
  }
  const [replaced,...coldPacks]=root.filter(packed);
  const kinds=["html","bad header","wrong ID","truncated","bad CRC"];
  assert(coldPacks.length>=3*kinds.length);

  // Replace a voice before its network response. The cancelled source
  // must not start, even though the replacement consumes the same pack.
  const cancelled=await page.evaluate(async ([old,next])=>{
    const audio=window.__wa2Audio;
    const first=audio.replayVoice(old);
    await audio.playVoice(next);
    return [await first,await Promise.all(window.voiceStarts.splice(0)),audio.state().active.map(c=>c.url)];
  },replaced.urls);
  assert.deepEqual(cancelled,["cancelled",[digest(replaced.urls[1])],[replaced.urls[1]]]);
  once(replaced.path);

  for (const [i,kind] of kinds.entries()) {
    const {path,urls}=coldPacks[2*i],guard=coldPacks[2*i+1];
    faults.set(path,{kind,left:2});
    const failed=await page.evaluate(async url=>{
      const audio=window.__wa2Audio;
      await audio.playVoice(url);
      return [audio.state().active.length,window.voiceStarts.length];
    },urls[0]);
    assert.deepEqual(failed,[0,0],kind+" scheduled a source");
    assert(!faults.has(path));
    const attempts=network.filter(s=>s.startsWith(path));
    assert.equal(attempts.length,2);
    assert.equal(attempts[0],path);
    assert.match(attempts[1],/\?wa2-retry=\d+$/);
    if (sw) {
      // Cache writes run asynchronously after respondWith. Wait for a
      // subsequent valid media write before testing absence of the bad one.
      await play(guard.urls[0]);
      await page.waitForFunction(async path=>!!await caches.match(path),guard.path);
    }
    assert(!await page.evaluate(async path=>!!await caches.match(path),path),kind+" cached");
    await play(urls[0]);
    const retry=network.filter(s=>s.startsWith(path)).at(-1);
    assert.match(retry,/\?wa2-retry=\d+$/);
    await play(urls[1]);
    assert.deepEqual(network.filter(s=>s.startsWith(path)),[...attempts,retry]);
    if (sw) {
      await page.waitForFunction(async path=>!!await caches.match(path),path);
      assert(!await page.evaluate(async path=>!!await caches.match(path),retry));
    }
  }
  // A single transient delivery error should recover without a user
  // action, schedule exactly the original clip, and leave siblings usable.
  for (const [i,kind] of kinds.entries()) {
    const {path,urls}=coldPacks[2*kinds.length+i];
    faults.set(path,{kind,left:1});
    await play(urls[0]);
    await play(urls[1]);
    const calls=network.filter(s=>s.startsWith(path));
    assert.equal(calls.length,2);
    assert.equal(calls[0],path);
    assert.match(calls[1],/\?wa2-retry=\d+$/);
  }
  if (sw) {
    // A new document has neither decoded PCM nor the previous pack map.
    // Disable the network and request a sibling of the recovered clip.
    const count=network.length, before=requests.length;
    await context.setOffline(true);
    await page.reload();
    await page.waitForFunction(()=>window.__wa2?.audioState.active.some(c=>c.key==="voice0" && c.scheduled===1));
    await page.keyboard.press("Shift");
    assert.equal(await page.evaluate(()=>window.__wa2.voice),opening.at(-1));
    await page.evaluate(()=>{window.__wa2Audio.stopAll();window.voiceStarts=[];});
    const broken=coldPacks[2*kinds.length-2];
    await play(broken.urls.at(-1));
    assert(requests.slice(before).includes(boundary.path));
    assert(requests.slice(before).includes(broken.path));
    assert.equal(network.length,count);
  }
  assert.deepEqual(errors,[]);
  await context.close();
  console.log("Pages voice packs",sw?"with SW + offline reload":"without SW","passed");
}
try {
  await check(false);
  await check(true);
} finally {
  await browser.close();
}
