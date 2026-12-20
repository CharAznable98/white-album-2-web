// Read an existing production bundle in a fresh browser context. Keep the
// music HTTP request open across a quick save, then test a cold PCM cache.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {existsSync,readFileSync} from "node:fs";
import {chromium} from "playwright-core";
import {preview} from "vite";

const catalog=JSON.parse(readFileSync("dist/data/manifest.json"));
const digest=b=>createHash("sha256").update(b).digest("base64");
const tracks=["bgm00004","bgm00005"].map(stem=>{
  const path="assets/audio/bgm/root/"+stem+".ogg";
  const raw=readFileSync("dist/"+path);
  assert.equal(raw.length,catalog.musicBytes[path]);
  return {path,raw,serial:raw.readUInt32LE(14),size:raw.length};
});
const [head,tail]=tracks;
const start=catalog.musicStarts?.[head.path];
assert(start,"Expected a production build with a 1002 intro prefix");
const {bytes:cut,lead}=start;
assert.equal(cut,438233);
assert.equal(lead,20);
assert.equal(start.sha256,digest(head.raw.subarray(0,cut)));
const gate=Promise.withResolvers();
const transfers=[];
const server=await preview({configFile:false,logLevel:"error",build:{outDir:"dist"},
  preview:{host:"127.0.0.1",port:0,open:false},plugins:[{
    name:"hold-intro",
    configurePreviewServer(s){
      s.middlewares.use(async(req,res,next)=>{
        const path=req.url.split("?")[0].slice(1);
        if (path!==head.path && path!==tail.path) return next();
        transfers.push({path,range:req.headers.range});
        if (path!==head.path) return next();
        res.writeHead(200,{"Content-Type":"audio/ogg","Content-Length":head.size,"Cache-Control":"no-cache"});
        // A localhost burst (<120 ms) is deliberately treated as a likely
        // cache hit. Send a second chunk on a realistic network clock.
        res.write(head.raw.subarray(0,cut/2));
        await new Promise(resolve=>setTimeout(resolve,400));
        if (res.destroyed) return;
        res.write(head.raw.subarray(cut/2,cut));
        await gate.promise;
        if (!res.destroyed) res.end(head.raw.subarray(cut));
      });
    },
  }]});
const base=server.resolvedUrls.local[0];
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync)});
try {
  const p=await browser.newPage({reducedMotion:"reduce"});
  p.setDefaultTimeout(15000);
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await p.addInitScript(({files,cut})=>{
    // The physical URL may be an alias. Tag real decoded Ogg buffers,
    // never voice/ambient sources or another clip with a similar duration.
    const tags=new WeakMap();
    const decode=AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData=function(raw,...rest) {
      const size=raw.byteLength;
      const serial=size>=18 ? new DataView(raw).getUint32(14,true) : -1;
      const tag=serial===files[0].serial && size===cut ? "prefix" :
        files.findIndex(f=>f.serial===serial && f.size===size);
      const result=decode.call(this,raw,...rest);
      if (tag!==-1) result.then(buf=>tags.set(buf,tag),()=>{});
      return result;
    };
    const schedule=AudioBufferSourceNode.prototype.start;
    window.cues=[];
    AudioBufferSourceNode.prototype.start=function(when=0,offset=0,duration) {
      const tag=tags.get(this.buffer);
      if (tag!==undefined) {
        window.bgmClock=this.context;
        window.cues.push({tag,when,offset,duration,loop:this.loop,at:this.context.currentTime,
          length:this.buffer.duration,rate:this.context.sampleRate});
      }
      return schedule.apply(this,arguments);
    };
  },{files:tracks.map(({size,serial})=>({size,serial})),cut});
  const atLine=()=>p.waitForFunction(()=>window.__wa2?.scene==="1002" && window.__wa2.idx===16 && !!window.__wa2.line);
  const playing=()=>p.evaluate(()=>window.bgmClock.currentTime-window.cues[0].when);
  await p.goto(base);
  await p.waitForFunction(()=>navigator.serviceWorker.controller?.state==="activated");
  await p.goto(base+"?intro=1#scene=1002");
  await atLine();
  await p.keyboard.press("Shift");
  await p.waitForFunction(()=>window.cues[0]?.tag==="prefix" && window.bgmClock.currentTime-window.cues[0].when>.4);
  const before=await playing();
  await p.keyboard.press("q");
  const after=await playing();
  const quick=await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.quick")));
  assert.equal(quick.scene,"1002");
  assert.equal(quick.idx,16);
  const {url,tail:logicalTail,position}=quick.sound.bgm;
  assert.equal(url,"assets/audio/bgm/ic/bgm00004.ogg");
  assert.equal(logicalTail,"assets/audio/bgm/ic/bgm00005.ogg");
  assert.equal(position.part,0);
  const offset=position.seconds;
  assert(offset>=before-.001 && offset<=after+.001 && offset<lead,"save must follow audible intro time");
  assert.deepEqual(transfers.filter(t=>t.path===head.path),[{path:head.path,range:undefined}]);
  assert(!await p.evaluate(async path=>!!await caches.match(path,{ignoreSearch:true}),head.path),"partial intro cached");
  gate.resolve();
  await p.waitForFunction(()=>window.cues.some(c=>c.tag===1));
  const cues=await p.evaluate(()=>window.cues);
  assert.deepEqual(cues.map(c=>c.tag),["prefix",0,1]);
  const [prefix,full,loop]=cues;
  assert(!prefix.loop && !full.loop && loop.loop);
  assert.equal(prefix.duration,lead);
  assert.equal(prefix.offset,0);
  assert.equal(full.offset,lead);
  assert(full.at<full.when && Math.abs(full.when-prefix.when-lead)<1/full.rate);
  assert(Math.abs(loop.when-prefix.when-full.length)<1/full.rate,"loop must start after the complete intro");
  const resumed=await p.evaluate(({url,tail})=>({
    position:window.__wa2Audio.bgmPosition(url,tail),
    audible:window.bgmClock.currentTime-window.cues[0].when,
  }),quick.sound.bgm);
  assert.equal(resumed.position.part,0);
  assert(Math.abs(resumed.position.seconds-resumed.audible)<.01,"handoff reset the saved timeline");
  for (const track of tracks) {
    await p.waitForFunction(async path=>!!await caches.match(path),track.path);
    const cached=await p.evaluate(async path=>{
      const hit=await caches.match(path);
      return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256",await hit.arrayBuffer()))));
    },track.path);
    assert.equal(cached,digest(track.raw));
  }
  // Reload destroys the old AudioContext and decoded PCM. The quick
  // slot must restore on its own, not reuse the pagehide resume offset.
  await p.context().setOffline(true);
  await p.reload();
  await atLine();
  await p.keyboard.press("Shift");
  await p.waitForFunction(()=>window.cues.some(c=>c.tag===0));
  const restore=async expected=>{
    const n=await p.evaluate(()=>window.cues.length);
    await p.keyboard.press("l");
    await p.waitForFunction(n=>window.cues.slice(n).some(c=>c.tag===1),n);
    const events=await p.evaluate(n=>window.cues.slice(n),n);
    assert.deepEqual(events.map(c=>c.tag),[0,1]);
    const [intro,loop]=events;
    assert(Math.abs(intro.offset-expected)<1/intro.rate);
    assert(Math.abs(loop.when-intro.when-(intro.length-expected))<1/intro.rate);
    assert(!intro.loop && loop.loop);
  };
  await restore(offset);
  await p.evaluate(()=>{
    const save=JSON.parse(localStorage.getItem("wa2.save.quick"));
    delete save.sound.bgm.position;
    localStorage.setItem("wa2.save.quick",JSON.stringify(save));
  });
  await restore(0);
  assert.deepEqual(transfers.map(t=>t.path),[head.path,tail.path]);
  assert.deepEqual(errors,[]);
  console.log(catalog.build,"1002: prefix save, both joins, full cache integrity, offline quick and legacy load passed",offset);
} finally {
  gate.resolve();
  await browser.close();
  await server.close();
}
