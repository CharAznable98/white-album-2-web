// A fully buffered film can lend its remaining playback time to the next
// mandatory wipe and music. Never advance a cue or decode PCM to do this.
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {chromium} from "playwright-core";
import {previewFast} from "./preview_fast.mjs";

const server=process.env.BASE?null:await previewFast(0,{productionMedia:true});
const base=process.env.BASE??server.resolvedUrls.local[0];
const serial=readFileSync("public/assets/audio/bgm/ic/bgm00012.ogg").readUInt32LE(14);
const browser=await chromium.launch({args:["--mute-audio"],executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome","/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync)});
const cue=/\/(se00568|f0070|bgm00012|bgm00013)[.-]/;
async function run(mode) {
  const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
    locale:"zh-CN",serviceWorkers:"block",reducedMotion:"no-preference"});
  const errors=[],files=[],effect=Promise.withResolvers(),music=Promise.withResolvers();
  p.setDefaultTimeout(13000);
  p.on("pageerror",e=>errors.push(e.message));
  const cdp=await p.context().newCDPSession(p);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled",{cacheDisabled:true});
  cdp.on("Network.requestWillBeSent",({request})=>{
    const key=cue.exec(request.url)?.[1];
    if(key) files.push({key,priority:request.initialPriority});
  });
  const keys=()=>files.map(f=>f.key);
  await p.route(/\/se00568[.-]/,async r=>{await effect.promise;await r.continue()});
  if(mode==="cancel") await p.route(/\/bgm00012\./,async r=>{await music.promise;await r.abort()});
  await p.addInitScript(({mode,serial})=>{
    if(mode==="mute") localStorage.setItem("wa2.settings",JSON.stringify({bgm:0}));
    Object.defineProperty(navigator,"connection",{value:Object.assign(new EventTarget(),
      {type:"cellular",effectiveType:"3g",saveData:mode==="save"})});
    const decode=AudioContext.prototype.decodeAudioData;
    window.songDecodes=0;
    AudioContext.prototype.decodeAudioData=function(data,...rest) {
      if(data.byteLength>18 && new DataView(data).getUint32(14,true)===serial) window.songDecodes++;
      return decode.call(this,data,...rest);
    };
    const fetch=window.fetch;
    window.fetch=function(input,init) {
      if(String(input).includes("bgm00012.ogg")) window.musicSignal=init?.signal;
      return fetch.call(this,input,init);
    };
  },{mode,serial});
  try {
    await p.goto(base);
    await p.getByRole("button",{name:"新游戏",exact:true}).tap();
    await p.waitForFunction(()=>window.__wa2?.idx===4);
    await p.keyboard.press("Space");
    const video=p.locator(".videohole video");
    await p.waitForFunction(()=>document.querySelector(".videohole video")?.currentTime>.2);
    if(mode==="save") {
      await p.waitForFunction(()=>document.querySelector("video")?.currentTime>2.8);
      assert.deepEqual(keys(),[]);
      return;
    }
    await p.waitForRequest(/\/se00568[.-]/);
    await p.waitForTimeout(150);
    assert.deepEqual(keys(),["se00568"],"new transfers competed with the second effect");
    if(mode==="skip") {
      await p.keyboard.press("Escape");
      await p.waitForFunction(()=>window.__wa2?.idx===6);
      effect.resolve();
      await p.waitForFunction(()=>window.__wa2?.idx===12);
      assert.deepEqual(keys(),["se00568"],"the player already left the film");
      return;
    }
    effect.resolve();
    await p.waitForFunction(()=>performance.getEntriesByType("resource").some(e=>e.name.includes("/f0070.")));
    if(mode==="mute") {
      await p.waitForTimeout(350);
      assert.deepEqual(keys(),["se00568","f0070"]);
      return;
    }
    await p.waitForFunction(()=>window.musicSignal);
    if(mode==="cancel") {
      await p.evaluate(()=>{
        navigator.connection.saveData=true;
        navigator.connection.dispatchEvent(new Event("change"));
      });
      await p.waitForFunction(()=>window.musicSignal.aborted);
      return;
    }
    await p.waitForFunction(()=>performance.getEntriesByType("resource").some(e=>e.name.includes("/bgm00012.")));
    assert.deepEqual(keys(),["se00568","f0070","bgm00012"]);
    assert(files.every(f=>f.priority==="Low"),"high priority idle request: "+JSON.stringify(files));
    assert.equal(await p.evaluate(()=>window.songDecodes),0);
    // Finish through the player's native ended handler. The compressed
    // intro must survive cancellation of the movie handoff on the first line.
    // A Pages response can be fully buffered yet only seekable to 0.
    // Assigning currentTime on that response restarts the movie.
    const remaining=await video.evaluate(v=>{
      const end=v.duration-.35;
      for(let i=0;i<v.seekable.length;i++) {
        if(v.seekable.start(i)<=end && v.seekable.end(i)>=end) {
          v.currentTime=end;
          break;
        }
      }
      return Math.ceil(1000*(v.duration-v.currentTime));
    });
    await p.waitForFunction(()=>window.__wa2?.idx===12 && document.querySelector(".dialogue.revealed"),
      null,{timeout:remaining+13000});
    assert.equal(await p.evaluate(()=>window.songDecodes),0);
    await p.touchscreen.tap(180,150);
    await p.waitForFunction(()=>window.__wa2?.idx===15 &&
      window.__wa2Audio.state().active.some(c=>c.key==="bgm" && c.scheduled));
    assert.equal(await p.evaluate(()=>window.songDecodes),1);
    await p.locator(".dialogue.revealed").waitFor();
    await p.touchscreen.tap(180,150);
    await p.waitForFunction(()=>window.__wa2?.idx===23);
    assert.deepEqual(keys().filter(k=>k!=="bgm00013"),["se00568","f0070","bgm00012"]);
  } finally {
    effect.resolve();
    music.resolve();
    await p.context().close();
    assert.deepEqual(errors,[]);
  }
}
try {
  for(const mode of ["play","mute","skip","cancel","save"]) {
    await run(mode);
    console.log("Buffered movie",mode,"passed");
  }
} finally {await browser.close();await server?.close()}
