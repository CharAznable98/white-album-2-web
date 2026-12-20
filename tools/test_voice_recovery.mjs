// Real Chromium audio scheduling and storage. Only the isolated localhost
// origin below is used. Corrupt the transport, the disk cache and playback
// separately to distinguish delivery, connection and browser restrictions.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {createHash} from "node:crypto";
import {readFileSync,existsSync} from "node:fs";
import {chromium} from "playwright-core";
import {build} from "esbuild";

const app=(await build({stdin:{contents:`
  import {AudioManager} from "./src/engine/audio.ts";
  import {currentLoads} from "./src/engine/loadStatus.ts";
  window.reset=()=>{
    window.audio?.stopAll();
    window.audio=new AudioManager();
    audio.ensure();
  };
  window.loads=()=>currentLoads().filter(x=>x.kind==="voice");
  window.reset();
  document.querySelector("button").onclick=()=>loads()[0]?.retry?.();
`,resolveDir:process.cwd()},bundle:true,format:"esm",write:false})).outputFiles[0].contents;
const name="assets/audio/voice/ic/v00354.ogg";
const ok=readFileSync("public/"+name);
const bad=Buffer.from(ok);
bad[bad.length-8]^=1;
// Truncate at an actual Ogg boundary. The remaining pages have valid CRCs.
const partial=ok.subarray(0,ok.lastIndexOf("OggS"));
assert(partial.length>0 && partial.length<ok.length);
const sentinel="assets/audio/voice/ic/v00355.ogg";
const log=[];
let payload=bad;
const server=createServer((req,res)=>{
  const path=req.url.slice(1).split("?")[0];
  if (path===name) {
    log.push(req.url);
    res.setHeader("Content-Type","audio/ogg");
    res.setHeader("Cache-Control","public,max-age=600");
    return res.end(payload);
  }
  if (!path || path==="index.html") return res.writeHead(200,{"Content-Type":"text/html"}).end('<button>retry</button><script type="module" src="/app.js"></script>');
  if (path==="app.js") return res.writeHead(200,{"Content-Type":"text/javascript"}).end(app);
  if (["sw.js","data/manifest.json","app.webmanifest","favicon.png",sentinel].includes(path))
    return res.writeHead(200,{"Content-Type":path==="sw.js"?"text/javascript":
      path===sentinel?"audio/ogg":path==="favicon.png"?"image/png":"application/json"}).end(readFileSync("public/"+path));
  res.writeHead(404).end();
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const browser=await chromium.launch({args:["--mute-audio"],executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe","C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync)});
const failed=[];
async function run(mode) {
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  log.length=0;
  const errors=[];
  page.on("pageerror",e=>errors.push(String(e)));
  try {
    payload=ok;
    await page.goto("http://127.0.0.1:"+server.address().port+"/");
    await page.evaluate(async name=>{
      window.voice=name;
      window.scheduled=()=>audio.state().active.some(c=>c.key==="voice0" && c.scheduled);
      await navigator.serviceWorker.register("sw.js?v=voice-recovery");

    },name);
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
    if (mode==="crc" || mode==="prefix") {
      payload=mode==="crc"?bad:partial;
      await page.evaluate(async guard=>{
        await (await fetch(voice)).arrayBuffer();
        await (await fetch(guard)).arrayBuffer();
      },sentinel);
      await page.waitForFunction(async guard=>!!await caches.match(guard),sentinel);
      assert.equal(await page.evaluate(async()=>!!await caches.match(voice)),false,"bad standalone Ogg persisted");
    } else if (mode==="stale") {
      // Simulate an entry carried over from an older implementation.
      await page.evaluate(async body=>{
        const cache=await caches.open("wa2-web:"+location.origin+"/:voice-recovery:media");
        await cache.put(voice,new Response(Uint8Array.from(atob(body),s=>s.charCodeAt(0)),
          {headers:{"Content-Type":"audio/ogg"}}));
      },bad.toString("base64"));
      await page.context().setOffline(true);
      await page.evaluate(()=>audio.playVoice(voice));
      assert(!await page.evaluate(()=>scheduled()));
      await page.context().setOffline(false);
      await page.getByRole("button").click();
      await page.waitForFunction(()=>scheduled());
      assert.equal(log.length,1);
      await page.waitForFunction(async checksum=>{
        const hit=await caches.match(voice);
        if (!hit) return false;
        const hash=await crypto.subtle.digest("SHA-256",await hit.arrayBuffer());
        return btoa(String.fromCharCode(...new Uint8Array(hash)))===checksum;
      },createHash("sha256").update(ok).digest("base64"));
      await page.context().setOffline(true);
      await page.evaluate(async()=>{reset();await audio.playVoice(voice)});
      assert(await page.evaluate(()=>scheduled()),"repaired Ogg unavailable offline");
      assert.equal(log.length,1);
    } else if (mode==="unsupported" || mode==="constructor") {
      await page.evaluate(mode=>{
        const Native=window.AudioContext;
        window.restoreContext=()=>{window.AudioContext=Native;};
        window.AudioContext=mode==="unsupported"?undefined:class {
          constructor(){throw new DOMException("blocked","NotAllowedError");}
        };
        window.webkitAudioContext=undefined;
        reset();
      },mode);
      await page.evaluate(()=>audio.playVoice(voice));
      assert.equal(log.length,0);
      assert.equal(await page.evaluate(()=>loads()[0]?.failure),mode==="unsupported"?"unsupported":"blocked");
      if(mode==="unsupported") {
        await page.evaluate(async()=>{audio.leaveVoiceLine();await audio.playVoice(voice);});
        assert.equal(await page.evaluate(()=>loads().length),0,"unsupported warning repeated on each line");
      } else {
        await page.evaluate(()=>restoreContext());
        await page.getByRole("button").click();
        await page.waitForFunction(()=>audio.voicePlaying() && !loads().length);
        assert.equal(log.length,1);
      }
    } else if (mode==="denied") {
      const result=await page.evaluate(async()=>{
        const start=AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start=function(){throw new DOMException("denied","NotAllowedError")};
        try {await audio.playVoice(voice);return loads()[0]?.failure}
        finally {AudioBufferSourceNode.prototype.start=start;}
      });
      assert.equal(result,"blocked");
      await page.getByRole("button").click();
      await page.waitForFunction(()=>scheduled());
      assert.equal(log.length,1,"PCM should survive a playback restriction");
    } else {
      await page.evaluate(async()=>{
        await audio.ctx.suspend();
        await audio.playVoice(voice);
      });
      if (mode==="advance") {
        await page.evaluate(()=>audio.leaveVoiceLine());
        assert.equal(await page.evaluate(()=>scheduled()),false,"suspended clip survived a silent next line");
      } else {
        await page.waitForFunction(()=>loads()[0]?.failure==="blocked",null,{timeout:2000});
        await page.getByRole("button").click();
        await page.waitForFunction(()=>audio.voicePlaying() && !loads().length);
        assert.deepEqual(await page.evaluate(()=>[audio.voicePlays,audio.state().active[0].scheduled]),[1,1]);
      }
    }
    assert.deepEqual(errors,[]);
    console.log("Voice recovery",mode,"passed");
  } catch (e) {failed.push(mode+": "+String(e));}
  finally {await page.context().close();}
}
try {
  for (const mode of ["crc","prefix","stale","denied","advance","resume","unsupported","constructor"]) await run(mode);
  assert.deepEqual(failed,[]);
} finally {await browser.close();server.close();}
