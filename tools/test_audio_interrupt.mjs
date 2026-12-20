// Simulate OS interruptions while the actual game is scheduling speech.
// Keep the real AudioContext clock, decoder, gain graph and playback nodes.
import {existsSync} from "node:fs";
import assert from "node:assert/strict";
import {expectBuild} from "./expect_build.mjs";
import {chromium,firefox} from "playwright-core";
import {previewFast} from "./preview_fast.mjs";
const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync);
const failures=[];
async function check(browser,mode) {
  const p=await browser.newPage({hasTouch:true,viewport:{width:390,height:844},
    serviceWorkers:"block",reducedMotion:"reduce"});
  const errors=[],requests=[];
  p.on("pageerror",e=>errors.push(e.message));
  p.on("request",r=>{if(r.url().includes("voice")) requests.push(r.url());});
  p.setDefaultTimeout(12000);
  try {
    await p.addInitScript(()=>{
      window.visible=show=>{
        Object.defineProperty(document,"hidden",{value:!show,configurable:true});
        document.dispatchEvent(new Event("visibilitychange"));
      };
      window.graphs=0;
      window.AudioContext=class extends AudioContext{
        constructor(...args){super(...args);window.graphs++;window.graph=this;}
        async suspend(){
          if(window.holdPause) await new Promise(done=>window.releasePause=done);
          return super.suspend();
        }
        async resume(){
          if(window.block) throw new DOMException("blocked","NotAllowedError");
          if(window.holdResume) await new Promise(done=>window.releaseResume=done);
          return super.resume();
        }
      };
      window.voice=()=>window.__wa2.audioState.active.find(c=>c.key==="voice0");
      window.audible=()=>window.__wa2Audio.voicePlaying();
      // Only inspect the speech bus in this isolated tab, downstream of
      // volume and speaker gains. A scheduled node alone can be silent.
      window.speechPeak=async()=>{
        const analyser=graph.createAnalyser(), bus=window.__wa2Audio.buses.voice;
        bus.connect(analyser);
        try{
          const data=new Float32Array(analyser.fftSize),end=performance.now()+1800;
          let peak=0;
          while(peak<.001 && performance.now()<end) {
            await new Promise(requestAnimationFrame);
            analyser.getFloatTimeDomainData(data);
            for(const sample of data) peak=Math.max(peak,Math.abs(sample));
          }
          return peak;
        }finally{bus.disconnect(analyser);}
      };
      localStorage.setItem("wa2.settings",JSON.stringify({textSpeed:48,lang:"cn"}));
    });
    await p.goto(new URL("#scene=2003",base).href,{waitUntil:"domcontentloaded"});
    await expectBuild(p);
    await p.waitForFunction(()=>window.__wa2?.idx===15 && !!window.__wa2.line);
    await p.keyboard.press("Shift");
    await p.waitForFunction(()=>window.audible());
    const row=p.locator('.load-row[data-kind="voice"][data-failure="blocked"]');
    const played=await p.evaluate(()=>window.__wa2.voicePlays);
    const original=await p.evaluate(()=>window.voice().url);
    if(mode==="pause-race"){
      await p.evaluate(async()=>{
        window.holdPause=true;
        visible(false);
        visible(true);
        window.holdPause=false;
        window.releasePause();
      });
      await p.waitForTimeout(450);
      assert.equal(await p.evaluate(()=>graph.state),"running","late suspension silenced the visible reader");
    }else if(mode==="resume-race"){
      await p.evaluate(()=>visible(false));
      await p.waitForFunction(()=>graph.state==="suspended");
      await p.evaluate(()=>{
        window.holdResume=true;
        visible(true);
        visible(false);
        window.holdResume=false;
        window.releaseResume();
      });
      await p.waitForTimeout(450);
      assert.equal(await p.evaluate(()=>graph.state),"suspended","late resumption played behind the lock screen");
      await p.evaluate(()=>visible(true));
      await p.waitForFunction(()=>window.audible());
    }else if(mode==="page-cache"){
      await p.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true})));
      await p.waitForFunction(()=>graph.state==="suspended",null,{timeout:1600});
      await p.waitForTimeout(900);
      assert.equal(await row.count(),0);
      await p.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})));
      await p.waitForFunction(()=>window.audible());
      assert.equal(await p.evaluate(()=>window.__wa2.voicePlays),played);
    }else if(mode==="interrupted" || mode==="restricted-return" || mode==="restricted-cache"){
      if(mode==="restricted-return") {
        await p.evaluate(()=>visible(false));
        await p.waitForFunction(()=>graph.state==="suspended");
        await p.waitForTimeout(850);
        assert.equal(await row.count(),0);
        await p.evaluate(()=>{window.block=true;visible(true);});
      }else if(mode==="restricted-cache"){
        await p.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true})));
        await p.waitForFunction(()=>graph.state==="suspended");
        await p.waitForTimeout(150);
        await p.evaluate(()=>{
          window.block=true;
          window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true}));
        });
      }else{
        await p.evaluate(async()=>{window.block=true;await graph.suspend();});
      }
      const frozen=await p.evaluate(()=>graph.currentTime);
      await row.waitFor({timeout:2500});
      assert.equal(await p.evaluate(()=>graph.currentTime),frozen);
      const network=requests.length;
      await p.evaluate(()=>window.block=false);
      await row.getByRole("button").tap();
      await p.waitForFunction(()=>window.audible());
      await row.waitFor({state:"detached"});
      assert.equal(await p.evaluate(()=>window.__wa2.voicePlays),played);
      assert.equal(await p.evaluate(()=>voice().scheduled),1);
      assert.equal(requests.length,network);
    }else if(mode==="advance"){
      await p.evaluate(async()=>{
        window.block=true;
        await graph.suspend();
        window.__wa2Audio.leaveVoiceLine();
      });
      assert(!await p.evaluate(()=>voice()),"interrupted dialogue would resume over a new line");
    }else if(mode==="external-resume"){
      await p.evaluate(()=>visible(false));
      await p.waitForFunction(()=>graph.state==="suspended");
      await p.evaluate(()=>graph.resume());
      await p.waitForTimeout(150);
      assert.equal(await p.evaluate(()=>graph.state),"suspended","system resumed a hidden reader");
      await p.evaluate(()=>visible(true));
      await p.waitForFunction(()=>window.audible());
    }else if(mode==="discard"){
      const held=await p.evaluate(async path=>{
        const a=window.__wa2Audio;
        window.block=true;
        await graph.suspend();
        for(let i=0;i<80;i++) await a.playVoice(path);
        a.leaveVoiceLine();
        return a.fading.size;
      },original);
      assert.equal(held,0,"cancelled sources retained on the frozen audio clock");
    }else if(mode==="replay"){
      await p.evaluate(async path=>{
        window.block=true;
        await graph.suspend();
        window.__wa2Audio.replayVoice(path).then(v=>window.result=v);
      },original);
      await p.waitForFunction(()=>window.result,null,{timeout:2500});
      assert.equal(await p.evaluate(()=>window.result),"failed");
      assert(!await p.evaluate(()=>voice()));
    }else if(mode==="closed"){
      await p.waitForFunction(()=>graph.currentTime>.12);
      const offset=await p.evaluate(()=>window.__wa2Audio.position("voice0",voice().url));
      await p.evaluate(()=>graph.close());
      await p.keyboard.press("Shift");
      await p.waitForFunction(()=>window.graphs===2 && window.audible(),null,{timeout:3000});
      assert.equal(await p.evaluate(()=>voice().url),original);
      assert.equal(await p.evaluate(()=>voice().scheduled),1);
      const after=await p.evaluate(()=>window.__wa2Audio.position("voice0",voice().url));
      assert(after.seconds>=offset.seconds && after.seconds<offset.seconds+.75,"reopened at the wrong offset");
      await p.waitForFunction(()=>window.__wa2.audioState.active.some(c=>c.key==="bgm" && c.scheduled>0));
    }
    if(!["discard","advance","replay"].includes(mode))
      assert(await p.evaluate(()=>speechPeak())>.001,"no speech samples reached the voice bus");
    assert.equal(await p.evaluate(()=>window.__wa2.idx),15,"interruption advanced the story");
    assert.deepEqual(errors,[]);
    console.log(browser.browserType().name(),mode,"passed");
  }finally{await p.close();}
}
try{
  for(const engine of process.argv.includes("--all")?[chromium,firefox]:[chromium]){
    const browser=await engine.launch(engine===chromium?{executablePath:chrome,args:["--mute-audio"]}:{});
    try{
      const modes=process.env.AUDIO_CASES?.split(",")??["pause-race","resume-race","page-cache","interrupted",
        "restricted-return","restricted-cache","external-resume","advance","discard","replay","closed"];
      for(const mode of modes){
        try{await check(browser,mode);}
        catch(error){failures.push(engine.name()+" "+mode+" "+error.message);}
      }
    }finally{await browser.close();}
  }
}finally{await server?.close();}
assert.deepEqual(failures,[]);
