// Real Web Audio devices in fresh browser contexts. Simulate a temporary
// device loss, a refused replacement graph, and a refused source start.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";
import {createServer} from "vite";

const server=process.env.BASE?null:await createServer({
  server:{host:"127.0.0.1",port:0,hmr:false,watch:null},logLevel:"error",
});
await server?.listen();
const base=process.env.BASE??server.resolvedUrls.local[0];
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync);
const failures=[];
const sample="assets/audio/voice/root/v00728.ogg";
async function check(browser,mode) {
  const p=await browser.newPage({hasTouch:true,viewport:{width:390,height:844},
    serviceWorkers:"block",reducedMotion:"reduce"});
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  p.setDefaultTimeout(6500);
  try {
    await p.addInitScript(()=>{
      localStorage.setItem("wa2.settings",JSON.stringify({textSpeed:48,lang:"cn"}));
      const AC=window.AudioContext??window.webkitAudioContext;
      if (!AC) return;
      const start=AudioBufferSourceNode.prototype.start;
      window.seeks=[];
      AudioBufferSourceNode.prototype.start=function(when,offset){
        if (Math.abs(this.buffer?.duration-13.702)<.08) {
          if (window.rejectStart) throw new DOMException("blocked","NotAllowedError");
          window.seeks.push(offset);
        }
        return start.apply(this,arguments);
      };
      window.AudioContext=class extends AC {
        constructor(...args) {
          if (window.rejectDevice) throw new DOMException("blocked","NotAllowedError");
          super(...args);
          window.graph=this;
        }
        get state(){
          return window.interrupted && super.state==="suspended" ? "interrupted" : super.state;
        }
        async resume(){
          if (window.rejectResume) {
            window.attempts++;
            throw new DOMException("blocked","NotAllowedError");
          }
          return super.resume();
        }
      };
    });
    await p.goto(new URL("#scene=2003",base).href,{waitUntil:"domcontentloaded"});
    await p.waitForFunction(()=>window.__wa2?.idx===15 && !!window.__wa2.line);
    if (!await p.evaluate(()=>!!(window.AudioContext??window.webkitAudioContext))) {
      await p.locator('.load-row[data-kind="voice"][data-failure="unsupported"]').waitFor();
      assert.equal(await p.evaluate(()=>window.__wa2.audioState.ctx),null);
      assert.deepEqual(errors,[]);
      console.log(browser.browserType().name(),"no Web Audio device in this runtime, unsupported notice verified");
      return false;
    }
    await p.keyboard.press("Shift");
    await p.waitForFunction(()=>window.__wa2Audio.voicePlaying());
    const blocked=p.locator('.load-row[data-kind="voice"][data-failure="blocked"]');
    if (mode==="replace") {
      await p.evaluate(async url=>{
        const a=window.__wa2Audio;
        a.leaveVoiceLine();
        await graph.close();
        window.rejectDevice=true;
        await a.playVoice(url);
      },sample);
      await blocked.waitFor();
      // App's capture-phase unlock runs before the button's click.
      await p.evaluate(()=>{window.rejectDevice=false;window.__wa2Audio.resume();});
      const result=await p.evaluate(()=>[window.__wa2.audioState.active.find(c=>c.key==="voice0")?.url??null,
        !!document.querySelector('.load-row[data-kind="voice"][data-failure="blocked"]')]);
      assert.deepEqual(result,[null,true],"stale source or missing retry after rebuilding the graph");
      await blocked.getByRole("button").tap();
      await p.waitForFunction(()=>window.__wa2Audio.voicePlaying());
      assert.deepEqual(await p.evaluate(()=>window.seeks),[0]);
    } else {
      await p.evaluate(url=>window.__wa2Audio.playVoice(url),sample);
      await p.waitForFunction(url=>window.__wa2Audio.position("voice0",url)?.seconds>.35,sample);
      if (mode==="seek") {
        const offset=await p.evaluate(async url=>{
          const a=window.__wa2Audio;
          await graph.close();
          const offset=a.position("voice0",url).seconds;
          window.rejectStart=true;
          a.resume();
          return offset;
        },sample);
        await blocked.waitFor();
        await p.evaluate(()=>window.rejectStart=false);
        await blocked.getByRole("button").tap();
        await p.waitForFunction(()=>window.__wa2Audio.voicePlaying());
        const seeks=await p.evaluate(()=>window.seeks);
        assert.equal(seeks.length,2);
        assert(Math.abs(seeks[1]-offset)<.04,"retry lost the interrupted offset: "+offset+" -> "+seeks[1]);
      } else if (mode==="restricted") {
        await p.evaluate(async()=>{
          window.attempts=0;
          window.rejectResume=true;
          await graph.suspend();
        });
        await blocked.waitFor();
        assert.equal(await p.evaluate(()=>window.attempts),1);
        await p.evaluate(()=>window.rejectResume=false);
        await blocked.getByRole("button").tap();
        await p.waitForFunction(()=>window.__wa2Audio.voicePlaying());
        assert.deepEqual(await p.evaluate(()=>window.seeks),[0]);
      } else {
        await p.evaluate(async interrupted=>{
          window.interrupted=interrupted;
          await graph.suspend();
        },mode==="interrupted");
        await p.waitForTimeout(950);
        assert.equal(await p.evaluate(()=>graph.state),"running","recoverable interruption needed a gesture");
        assert.deepEqual(await p.evaluate(()=>window.seeks),[0],"interruption restarted the clip");
      }
    }
    await blocked.waitFor({state:"detached"});
    assert(await p.evaluate(()=>window.__wa2Audio.voicePlaying()));
    // A graph can own a scheduled node without routing any speech. Check
    // the actual post-mix samples independently from the channel state.
    const signal=await p.evaluate(async()=>{
      const bus=window.__wa2Audio.buses.voice;
      const analyser=graph.createAnalyser();
      const frames=new Float32Array(analyser.fftSize);
      bus.connect(analyser);
      try {
        const until=performance.now()+1800;
        while (performance.now()<until) {
          await new Promise(requestAnimationFrame);
          analyser.getFloatTimeDomainData(frames);
          if (frames.some(frame=>Math.abs(frame)>.001)) return true;
        }
        return false;
      } finally {bus.disconnect(analyser);}
    });
    assert(signal,"no speech reached the new audio graph");
    assert.equal(await p.evaluate(()=>window.__wa2.idx),15);
    assert.deepEqual(errors,[]);
    console.log(browser.browserType().name(),mode,"passed");
    return true;
  } finally {await p.close();}
}
try {
  for (const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]) {
    const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
    try {
      for (const mode of ["suspended","interrupted","replace","seek","restricted"]) {
        try {if (!await check(browser,mode)) break;}
        catch(e) {failures.push(engine.name()+" "+mode+" "+e.message);}
      }
    } finally {await browser.close();}
  }
} finally {await server?.close();}
assert.deepEqual(failures,[]);
