// Trigger real IC cues on the first three voiced lines. Vite serves the
// current app and the existing production media. Gate the first pack
// and one standalone clip, with no requests leaving localhost.
// --deployed checks playback restriction recovery on one genuine release
// cue with an isolated phone profile. No media responses are substituted.
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {chromium} from "playwright-core";
import {previewFast} from "./preview_fast.mjs";

const deployed=process.argv.includes("--deployed");
const server=deployed?null:await previewFast(0,{productionMedia:true});
const base=deployed?(process.env.BASE??"https://white-album-2-web.pages.dev/"):server.resolvedUrls.local[0];
const {voicePacks:index,build}=JSON.parse(readFileSync("dist/data/manifest.json"));
const path="/assets/audio/voice/ic/p00000-"+index.ic[0]+"-"+index.revisions.ic[0]+".bin";
const raw=readFileSync("dist"+path);
const cut=raw.readUInt32LE(12),serial=raw.readUInt32LE(raw.readUInt32LE(8)+14);
assert.equal(index.ic[0],3);
const solo=index.ic.slice(0,index.ic.indexOf(1)).reduce((n,len)=>n+len,0);
const soloPath="/assets/audio/voice/ic/v"+String(solo).padStart(5,"0")+".ogg";
const soloRaw=readFileSync("dist"+soloPath);
let state;
server?.middlewares.stack.unshift({route:"",handle:async(req,res,next)=>{
  if (req.url.split("?")[0]===soloPath && state.solo) {
    const {solo,gate}=state;
    const n=solo.push(req.url),bytes=Buffer.from(soloRaw);
    if (n===1) bytes[bytes.length-1]^=1;
    res.writeHead(200,{"Content-Type":"audio/ogg","Content-Length":bytes.length,"Cache-Control":"no-store"});
    if (n!==1) {
      const split=Math.floor(bytes.length/2);
      res.write(bytes.subarray(0,split));
      await gate.promise;
      if (!res.destroyed) res.end(bytes.subarray(split));
    } else res.end(bytes);
    return;
  }
  if(req.url.split("?")[0]!==path) return next();
  const check=state;
  const n=check.urls.push(req.url);
  const mode=check.mode;
  if (mode==="timeout" && n===1) {
    await check.gate.promise;
    if (!res.destroyed) res.end(raw);
    return;
  }
  if (mode==="offline" && n===1) return res.writeHead(503).end();
  if (mode==="recover" && n===1) return res.writeHead(503).end();
  if (mode==="missing" && n<=2) return res.writeHead(404).end();
  if (mode==="network" && n<=2) return res.writeHead(502).end();
  const bytes=Buffer.from(raw);
  if (mode==="integrity" && n<=2) bytes[cut-8]^=1;
  res.writeHead(200,{"Content-Type":"application/octet-stream","Content-Length":bytes.length,"Cache-Control":"no-store"});
  if (["progress","replace","auto"].includes(mode) && n===1) {
    res.write(bytes.subarray(0,Math.floor(cut/2)));
    await check.gate.promise;
    if (!res.destroyed) res.end(bytes.subarray(Math.floor(cut/2)));
  } else res.end(bytes);
}});
const browser=await chromium.launch({args:["--mute-audio"],executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync)});
async function check(mode) {
  state={mode,urls:[],gate:Promise.withResolvers()};
  const p=await browser.newPage({hasTouch:true,isMobile:true,viewport:{width:390,height:844},
    serviceWorkers:"block",reducedMotion:"reduce",locale:"zh-CN"});
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  p.setDefaultTimeout(8500);
  try {
    await p.addInitScript(({serial,mode})=>{
      localStorage.setItem("wa2.settings",JSON.stringify({autoDelay:700}));
      Object.defineProperty(navigator,"connection",{value:{saveData:true,effectiveType:"3g"}});
      if (mode==="offline") Object.defineProperty(navigator,"onLine",{value:false,configurable:true});
      if (mode==="timeout") {
        const later=window.setTimeout;
        window.setTimeout=(fn,ms,...args)=>later(fn,ms===30000?1600:ms,...args);
      }
      const decode=AudioContext.prototype.decodeAudioData;
      const first=new WeakSet();
      window.firstStarts=0;
      let tries=0;
      if (mode==="blocked") {
        window.AudioContext=class extends AudioContext {
          constructor(...args) {super(...args);void this.suspend();}
          resume() {
            return window.unlock ? super.resume() : Promise.reject(new DOMException("blocked","NotAllowedError"));
          }
        };
      }
      if (mode==="decode") {
        // If this was the first Vorbis in the scene the alternate decoder
        // can rescue it. Simulate both decoders being unavailable.
        const Worker=window.Worker;
        window.Worker=class extends Worker {
          constructor(url,...args) {
            if (String(url).includes("vorbis.worker")) throw new Error("no fallback");
            super(url,...args);
          }
        };
      }
      AudioContext.prototype.decodeAudioData=function(raw,...args) {
        if (raw.byteLength<18 || new DataView(raw).getUint32(14,true)!==serial) return decode.call(this,raw,...args);
        if (mode==="decode" && tries++<2) return Promise.reject(new DOMException("unsupported","EncodingError"));
        return decode.call(this,raw,...args).then(buffer=>{first.add(buffer);return buffer});
      };
      const start=AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start=function(...args) {
        if (first.has(this.buffer)) window.firstStarts++;
        return start.apply(this,args);
      };
    },{serial,mode});
    if (deployed) {
      await p.route("https://static.cloudflareinsights.com/**",route=>route.abort());
      p.on("request",req=>{if(new URL(req.url()).pathname===path) state.urls.push(req.url());});
    }
    await p.goto(new URL("#scene=1002",base).href,{waitUntil:"domcontentloaded",timeout:30000});
    if (deployed) assert.equal(await p.locator('meta[name="wa2-build"]').getAttribute("content"),build);
    await p.waitForFunction(()=>window.__wa2?.scene==="1002" && window.__wa2.idx===16 && !!window.__wa2.line);
    await p.keyboard.press("Shift");
    const row=p.locator('.load-row[data-kind="voice"]');
    const replaced=mode==="replace" || mode==="auto";
    const auto=p.locator('.topbar [data-tool="auto"]');
    if (mode==="progress" || replaced) {
      const meter=row.getByRole("progressbar");
      await meter.waitFor();
      assert([49,50].includes(Number(await meter.getAttribute("aria-valuenow"))),"progress must stop at this clip's offset");
      assert.deepEqual(await p.evaluate(()=>[window.__wa2Audio.voiceBusy(0),window.__wa2Audio.voicePlaying()]),[true,false]);
      if (replaced) {
        if (mode==="replace") await p.keyboard.press("Space");
        else await auto.tap();
        await p.waitForFunction(()=>window.__wa2.idx===19,null,{timeout:2600});
        if (mode==="auto") await auto.tap();
      }
      state.gate.resolve();
    } else if (mode!=="recover") {
      await p.locator('.load-row[data-kind="voice"][data-failure]').waitFor({state:"visible"});
      assert.equal(await row.getAttribute("data-failure"),mode);
      assert.equal(await p.evaluate(()=>window.firstStarts),mode==="blocked"?1:0);
      assert.equal(state.urls.length,["timeout","offline","blocked"].includes(mode)?1:2);
      if (mode==="offline") await p.evaluate(()=>Object.defineProperty(navigator,"onLine",{value:true}));
      if (mode==="blocked") await p.evaluate(()=>window.unlock=true);
      await row.getByRole("button",{name:"重试语音"}).tap();
      if (mode==="blocked") await p.waitForFunction(()=>window.__wa2Audio.voicePlaying());
    }
    await p.waitForFunction(id=>window.__wa2.audioState.active.some(c=>c.key==="voice0" && c.scheduled===1 &&
      c.url.endsWith(id+".ogg")),replaced?"v00001":"v00000");
    await row.waitFor({state:"detached"});
    assert.equal(await p.evaluate(()=>window.firstStarts),replaced?0:1);
    assert.equal(await p.evaluate(()=>window.__wa2.idx),replaced?19:16);
    assert.equal(state.urls.length,mode==="progress" || mode==="blocked" || replaced?1:
      ["recover","timeout","offline"].includes(mode)?2:3);
    if (mode!=="timeout") for (const url of state.urls.slice(1)) assert.match(url,/\?wa2-retry=\d+$/);
    if (mode==="progress") {
      // start() queues the source before the Web Audio render thread
      // applies the initial gain. Require the audible state within 500 ms.
      await p.waitForFunction(()=>window.__wa2Audio.voicePlaying(),null,{timeout:500});
      await auto.tap();
      await p.waitForTimeout(1000);
      assert.equal(await p.evaluate(()=>window.__wa2.idx),16,"auto cut off a normally playing voice");
      await p.waitForFunction(()=>window.__wa2.idx===19);
    }
    if (mode==="recover" || mode==="missing") {
      state.solo=[];
      const url=soloPath.slice(1);
      await p.evaluate(path=>{window.soloPlay=window.__wa2Audio.playVoice(path);},url);
      const meter=row.getByRole("progressbar");
      await meter.waitFor();
      assert([49,50].includes(Number(await meter.getAttribute("aria-valuenow"))));
      assert.equal(state.solo.length,2);
      assert.match(state.solo[1],/\?wa2-retry=\d+$/);
      if (mode==="missing") await p.evaluate(()=>window.__wa2Audio.leaveVoiceLine());
      state.gate.resolve();
      await p.evaluate(()=>window.soloPlay);
      await row.waitFor({state:"detached"});
      const played=await p.evaluate(path=>window.__wa2.audioState.active.some(c=>c.url===path && c.scheduled),url);
      assert.equal(played,mode==="recover","voice started on a later silent line");
    }
    assert.deepEqual(errors,[]);
    console.log("IC voice",mode,"passed",state.urls.length,"requests");
  } finally {
    state.gate.resolve();
    await p.context().close();
  }
}
try {
  for (const mode of deployed?["blocked"]:["blocked","progress","replace","auto","recover","missing","integrity","network","decode","offline","timeout"])
    await check(mode);
} finally {await browser.close();await server?.close();}
