// The live backing track is an ordinary SEP, not a grouped SEP or BGM.
// Exercise a cold first play from the line preceding each concert.
import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import {chromium} from "playwright-core";
import {newRoute} from "../src/engine/flow.ts";
import {physicalAudio} from "./story_fixture.mjs";

const base=process.env.BASE??"http://127.0.0.1:5173/";
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync)});
try {
  await Promise.all([["1008",398,749,9779,"se00826",402],["1008_030",111,211,9780,"se00827",113]]
    .map(async([scene,token,pc,id,track,first])=>{
      const p=await browser.newPage({serviceWorkers:"block",reducedMotion:"no-preference"});
      p.setDefaultTimeout(18000);
      const errors=[];
      p.on("pageerror",e=>errors.push(e.message));
      // A Vite hot update would remount the reader midway through a cue.
      await p.routeWebSocket("**/*",()=>{});
      const {ops,visuals}=JSON.parse(readFileSync("public/data/scenario/"+scene+".json"));
      assert.deepEqual(ops[pc].rec,{ev:"seCh",ch:2,id,fade:0,loop:0,vol:120,mode:0});
      assert.deepEqual(visuals[scene==="1008"?754:211],[{ev:"clock"}]);
      const idx=ops.findIndex(o=>o.t==="line" && o.token===token);
      const blob={scene,idx,version:1,cursor:{kind:"line",token},scope:"root",route:newRoute(),
        sprites:{},bg:null,filter:null,label:"",at:""};
      await p.addInitScript(save=>{
        localStorage.setItem("wa2.save.auto",JSON.stringify(save));
        localStorage.setItem("wa2.settings",JSON.stringify({timedDialogue:true,textSpeed:48}));
        window.songs=[];
        const start=AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start=function(when,offset) {
          if (this.buffer?.duration>240) window.songs.push({when,offset});
          return start.apply(this,arguments);
        };
      },blob);
      await p.goto(base,{waitUntil:"domcontentloaded"});
      const song="assets/audio/se/ic/"+track+".ogg";
      const file=await physicalAudio(p,song);
      const gate=Promise.withResolvers();
      await p.route("**/"+file,async route=>{await gate.promise;await route.continue();});
      await p.getByRole("button",{name:/自动档/}).click();
      await p.waitForFunction(i=>window.__wa2?.idx===i && !!window.__wa2.line &&
        window.__wa2.reveal===window.__wa2.textLen,idx);
      const requested=p.waitForRequest("**/"+file);
      await p.keyboard.press("Enter");
      await requested;
      // Leave room for transfer and decoding of the packed production audio
      // within the two-second grace. The second scene tests a late start.
      const hold=scene==="1008"?400:1300;
      await p.waitForTimeout(hold);
      const probe=await p.evaluate(()=>({clock:window.__wa2.clockMs,plays:window.__wa2.sePlays}));
      console.log(scene,"held audio (ms)",hold,probe);
      try {
        if (scene==="1008") assert.equal(probe.plays,1,"applause started before the first music beat");
        else assert(probe.clock<100,"absolute timer advanced before the first beat");
        // A stalled request must not prevent automatic progress. The late
        // track joins the current point instead of replaying a delayed intro.
        if (scene!=="1008") await p.waitForFunction(()=>window.__wa2.clockMs>1500);
      } finally {gate.resolve();}
      await p.waitForFunction(t=>JSON.parse(localStorage.getItem("wa2.save.auto")).cursor.token===t,first)
        .catch(async error=>{
          console.log(scene,errors,await p.evaluate(()=>[window.__wa2?.idx,window.__wa2?.clockMs,window.songs]));
          throw error;
        });
      const saved=await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
      assert.equal(saved.sound.se2.url,song);
      const seconds=saved.sound.se2.position.seconds;
      console.log(scene,"first line",saved.clockMs,"ms, music",seconds,"s");
      const starts=await p.evaluate(()=>window.songs);
      assert.equal(starts.length,1);
      if (scene==="1008") assert.equal(starts[0].offset,0);
      else assert(starts[0].offset>=1.3,"delayed source actually started at the beginning");
      if (scene==="1008") assert(Math.abs(seconds-2-saved.clockMs/1000)<.35);
      else assert(Math.abs(seconds-5.5-saved.clockMs/1000)<.4);
      if (scene==="1008_030") {
        // The concert exceeds the decoded cache budget. Hold a second
        // cold start and cancel it by exiting, before the grace expires.
        const leave=Promise.withResolvers();
        await p.route("**/"+file,async route=>{await leave.promise;await route.continue();});
        const again=p.waitForRequest("**/"+file);
        await p.evaluate(url=>{
          const audio=window.__wa2Audio;
          audio.stopAll();
          window.pending=audio.playTogether([{url,ch:2,vol:1,loop:false,fadeMs:0,concert:true,
            offset:{part:0,seconds:119.2}}]);
        },song);
        await again;
        assert(await p.evaluate(()=>window.__wa2Audio.waitingForConcert));
        await p.keyboard.press("Escape");
        await p.getByRole("button",{name:"回到标题"}).click();
        await p.getByRole("button",{name:"新游戏"}).waitFor();
        leave.resolve();
        await p.evaluate(()=>window.pending);
        assert.equal(await p.evaluate(()=>window.songs.length),1,"a cancelled song restarted on the title");
      }
      assert.deepEqual(errors,[]);
      await p.close();
    }));
} finally {await browser.close();}
