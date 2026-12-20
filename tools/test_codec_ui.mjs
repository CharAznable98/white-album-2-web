import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium,firefox } from "playwright-core";
const base=process.env.BASE??"http://localhost:4174/";
for (const engine of process.argv.includes("--all")?[chromium,firefox]:[chromium]) {
const browser=await engine.launch(engine===chromium?{executablePath:process.env.CHROME??[
 "C:/Program Files/Google/Chrome/Application/chrome.exe",
 "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium"].find(existsSync)}:{});
try {
  const results=[];
  for (const fallback of [false,true,"intermittent","silent","short","resample"]) {
    const page=await browser.newPage({reducedMotion:"reduce",serviceWorkers:"block"});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("console",m=>{if(m.text().includes("Audio load failed")) errors.push(m.text())});
    await page.addInitScript(fallback=>{
      if (fallback==="resample") window.AudioContext=class extends AudioContext {
        constructor(opts){super({...opts,sampleRate:44100});}
      };
      const decode=AudioContext.prototype.decodeAudioData;
      window.probe={native:0,riff:0,starts:[],workers:0};
      window.Worker=new Proxy(Worker,{construct(target,args){
        if(String(args[0]).includes("vorbis.worker")) window.probe.workers++;
        return Reflect.construct(target,args);
      }});
      AudioContext.prototype.decodeAudioData=function(raw,...rest){
        if (new DataView(raw).getUint32(0)===0x4f676753) {
          window.probe.native++;
          if (fallback===true || fallback==="intermittent" && window.probe.native===2) {
            structuredClone(raw,{transfer:[raw]});
            return Promise.reject(new DOMException("No Ogg","EncodingError"));
          }
          if (window.probe.native===2 && (fallback==="silent" || fallback==="short")) {
            return decode.call(this,raw,...rest).then(pcm=>{
              const length=fallback==="short"?Math.floor(pcm.length/2):pcm.length;
              const out=this.createBuffer(pcm.numberOfChannels,length,pcm.sampleRate);
              if (fallback==="short") out.copyToChannel(pcm.getChannelData(0).subarray(0,length),0);
              return out;
            });
          }
        } else window.probe.riff++;
        return decode.call(this,raw,...rest);
      };
      const start=AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start=function(...args){
        const samples=this.buffer.getChannelData(0);
        let energy=0;
        for(const sample of samples) energy+=sample*sample;
        window.probe.starts.push({duration:this.buffer.duration,rms:Math.sqrt(energy/samples.length)});
        return start.apply(this,args);
      };
    },fallback);
    await page.goto(base+"#scene=5000");
    await page.waitForFunction(()=>window.__wa2?.line);
    await page.keyboard.press("Shift");
    const stats=await page.evaluate(async ()=>{
      const audio=window.__wa2Audio;
      audio.stopAll();
      Object.assign(window.probe,{native:0,riff:0,starts:[],workers:0});
      for(const id of [727,728,728,729]) await audio.playVoice("assets/audio/voice/root/v00"+id+".ogg");
      await audio.playSe("assets/audio/se/root/se00001.ogg");
      return window.probe;
    });
    assert.deepEqual(errors,[]);
    console.log(engine.name(),fallback,"native / worker",stats.native,stats.workers,stats.starts[1]);
    assert.equal(stats.starts.length,5);
    assert.equal(stats.native,fallback===true?1:3);
    assert.equal(stats.workers,fallback===true?3:fallback && fallback!=="resample"?1:0);
    assert.equal(stats.riff,1);
    results.push(stats.starts);
    await page.close();
  }
  for(const run of results.slice(1)) results[0].forEach(({duration,rms},idx)=>{
    const alt=run[idx];
    assert(rms>0 && alt.rms>0);
    assert(Math.abs(alt.duration-duration)<.06);
    assert(Math.abs(alt.rms/rms-1)<.08);
  });
  console.log("Native/WASM audio duration and RMS, detached input, cache and RIFF passed",results[1][0]);
} finally { await browser.close(); }
}
