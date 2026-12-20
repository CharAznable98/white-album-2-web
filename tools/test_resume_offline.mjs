// Open an actual IC checkpoint directly into the looping section. Check
// that a completed body, never the seek prefix, survives a cold restart.
import {chromium} from "playwright-core";
import {existsSync,readFileSync} from "node:fs";
import assert from "node:assert/strict";

const base=process.env.BASE??"http://localhost:4174/";
const m=JSON.parse(readFileSync("dist/data/manifest.json","utf8"));
const loop="assets/audio/bgm/root/bgm00025.ogg";
const se=m.pcmStreams["se/root/se00307.ogg"];
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome",chromium.executablePath()].find(existsSync)});
try {
  const seed=await browser.newPage({serviceWorkers:"block",reducedMotion:"reduce"});
  await seed.goto(new URL("#scene=1008",base).href);
  const ready=()=>window.__wa2?.scene==="1008" && window.__wa2.idx===8 && !!window.__wa2.line;
  await seed.waitForFunction(ready);
  const save=await seed.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
  await seed.context().close();
  assert(save.sound.bgm.tail.endsWith("/bgm00025.ogg") && save.sound.se0.url.endsWith("/se00307.ogg"));
  save.sound.bgm.position={part:1,seconds:38.675};
  save.sound.se0.position={part:0,seconds:1.80333};

  const c=await browser.newContext({locale:"zh-CN",viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  c.setDefaultTimeout(20000);
  await c.addInitScript(save=>{
    if (!localStorage.getItem("wa2.save.auto")) localStorage.setItem("wa2.save.auto",JSON.stringify(save));
    window.started=[];
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args){
      const result=start.apply(this,args);
      window.started.push({duration:this.buffer.duration,offset:args[1]??0,loop:this.loop});
      return result;
    };
  },save);
  const incoming=[];
  c.on("request",r=>{
    if (r.serviceWorker() && /\/(?:bgm0002[45]|se00307)[.-]/.test(r.url())) incoming.push(r.url());
  });
  const open=async()=>{
    const p=await c.newPage();
    await p.goto(base);
    await p.waitForFunction(()=>navigator.serviceWorker.controller?.state==="activated");
    assert.equal(await p.locator('meta[name="wa2-build"]').getAttribute("content"),m.build);
    await p.getByRole("button",{name:"自动档",exact:true}).tap();
    await p.waitForFunction(ready);
    return p;
  };
  const first=await open();
  await first.waitForFunction(({bgm,se0})=>{
    const b=window.__wa2Audio.bgmPosition(bgm.url,bgm.tail);
    const s=window.__wa2Audio.position("se0",se0.url);
    return b?.part===1 && b.seconds>bgm.position.seconds+.3 && s?.seconds>se0.position.seconds+.3;
  },save.sound);
  await first.keyboard.press("q");
  const quick=await first.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.quick")).sound);
  assert(quick.bgm.position.part===1 && quick.bgm.position.seconds>38.975 && quick.se0.position.seconds>2.10333);
  const bytes={[loop]:m.musicBytes[loop],[se.path]:se.blocks.reduce((n,b)=>n+b[0],0)};
  const until=Date.now()+15000;
  while(!await first.evaluate(async bytes=>{
    for (const [key,size] of Object.entries(bytes)) {
      const response=await caches.match(key);
      if (response?.status!==200 || (await response.blob()).size!==size) return false;
    }
    return true;
  },bytes)) {
    assert(Date.now()<until,"Full song and ambience must be available offline");
    await first.waitForTimeout(60);
  }
  assert.deepEqual(incoming.map(u=>new URL(u).pathname.slice(1)).sort(),Object.keys(bytes).sort());
  await (await c.newCDPSession(first)).send("Network.clearBrowserCache");
  await c.setOffline(true);
  await first.close();
  const page=await open();
  await page.evaluate(()=>window.started=[]);
  await page.keyboard.press("l");
  await page.waitForFunction(({bgm,se0})=>window.started.some(s=>s.loop && s.duration>100 &&
    Math.abs(s.offset-bgm.position.seconds)<1/48000) && window.started.some(s=>s.loop &&
    Math.abs(s.duration-546859/44100)<.0001 && Math.abs(s.offset-se0.position.seconds)<1/44100),quick);
  console.log(new URL(base).host,m.build,"1008 loop-only offline seek",quick.bgm.position,quick.se0.position,bytes);
} finally {await browser.close();}
