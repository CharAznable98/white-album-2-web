import {chromium} from "playwright-core";
import assert from "node:assert/strict";
import {beforeStop,physicalAudio} from "./story_fixture.mjs";
import {newRoute} from "../src/engine/flow.ts";
import {readFileSync} from "node:fs";
import {cursorAt,isSave} from "../src/engine/store.ts";

const browser=await chromium.launch({executablePath:process.env.CHROME??"C:/Program Files/Google/Chrome/Application/chrome.exe"});
try {
  const p=await browser.newPage({viewport:{width:1280,height:720},serviceWorkers:"block"});
  p.setDefaultTimeout(10000);
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await p.addInitScript(()=>{
    window.logos=new Set();
    window.logoBottom=[];
    window.sky={snow:0,mask:0,blends:0,early:0,late:0};
    const masks=new WeakSet(),prepared=new WeakSet(),clipped=new WeakMap(),rebuilt=new WeakSet();
    const draw=CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage=function(img,...args){
      const op=this.globalCompositeOperation;
      const result=draw.call(this,img,...args);
      if (img.src?.includes("/catch_")) window.logos.add(img.src.split("/").pop());
      if (img.src?.endsWith("/catch_WA2.png")) window.logoBottom.push(args[1]+args[3]);
      if (img.src?.endsWith("/weather.png")) window.sky.snow++;
      // Count only a completed F0078 -> clipped sky -> stage draw. The
      // two halves use complementary alpha and normal alpha respectively.
      if (img.src?.endsWith("/f0078.png")) {
        window.sky.mask++;
        masks.add(this.canvas);
      }
      if (op==="copy" && masks.has(img)) prepared.add(this.canvas);
      if (/\/B980100-[a-f0-9]{16}\.webp$/.test(img.src)) rebuilt.add(this.canvas);
      const secondSky=rebuilt.has(img) || /\/B980100\.(png|webp)$/.test(img.src);
      if (secondSky && (op==="source-out" || op==="source-in") &&
          prepared.delete(this.canvas)) clipped.set(this.canvas,op==="source-out"?"early":"late");
      if (op==="source-over" && clipped.has(img)) {
        window.sky[clipped.get(img)]++;
        window.sky.blends++;
        clipped.delete(img);
      }
      if (this.canvas.isConnected && /\/b106002\.(png|webp)$/.test(img.src)) window.sky.first??=performance.now();
      if (secondSky) window.sky.second??=performance.now();
      return result;
    };
  });
  await p.goto(process.env.BASE??"http://localhost:4174/");
  await beforeStop(p,"1001",-1);
  await p.keyboard.press("Space");
  await p.keyboard.press("Space");
  await p.waitForFunction(()=>window.logos.size===4);
  await p.waitForTimeout(1250);
  assert(await p.evaluate(()=>window.logoBottom.length>0 && window.logoBottom.every(y=>Math.abs(y-224)<.01)));
  assert(await p.evaluate(()=>window.sky.snow>0));
  assert.deepEqual(await p.evaluate(()=>[...window.logos]),["catch_IC.png","catch_WA2.png","catch_V.png","catch_H.png"]);
  assert.equal(await p.evaluate(()=>window.__wa2.scene),"1001");
  if(process.env.SHOTS) await p.screenshot({path:process.env.SHOTS+"/transition.png"});
  await p.keyboard.press("Space");
  await p.waitForFunction(()=>window.__wa2.scene==="1002");
  // 480 ticks of ambience plus two 60-tick fades before the first line.
  await p.waitForFunction(()=>window.__wa2.idx===16 && !!window.__wa2.line,null,{timeout:20000});
  const quick=()=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.quick")));
  await p.keyboard.press("q");
  const after=await quick();
  assert.equal(after.scene,"1002");
  assert.equal(after.chroma,255,"1001's explicit color mode survives CATCH and SLoad");
  await p.waitForFunction(()=>window.__wa2.reveal>=window.__wa2.textLen);
  await p.keyboard.press("Space");
  await p.waitForFunction(idx=>window.__wa2.idx!==idx && !!window.__wa2.line,after.idx);
  await p.keyboard.press("l");
  await p.waitForFunction(idx=>window.__wa2.idx===idx && !!window.__wa2.line,after.idx);
  await p.keyboard.press("q");
  const reloaded=await quick();
  assert.notEqual(reloaded.at,after.at);
  assert.equal(reloaded.chroma,255,"restoring 1002 must not reset 255 to 256");
  assert.deepEqual(errors,[]);
  console.log("IC transition rendered 4 layers and resumed at 1002");

  // Hold the last texture while every other asset can decode. The SE and
  // script clock must continue independently while the sky remains gated.
  for (const [scene,idx] of [["1002",345],["1010_030",2014]]) {
    const snow=scene==="1010_030";
    const program=JSON.parse(readFileSync("public/data/scenario/"+scene+".json"));
    const blob={scene,idx,scope:"root",route:newRoute(),version:1,at:"",label:"sky",
      cursor:cursorAt(program.ops[idx]),sprites:{},bg:null,filter:null,positions:{}};
    assert(isSave(blob));
    await p.evaluate(b=>localStorage.setItem("wa2.save.auto",JSON.stringify(b)),blob);
    await p.setViewportSize(snow ? {width:390,height:844} : {width:1280,height:720});
    await p.goto(new URL("?sky="+scene,p.url()).href);
    const maskPath="**/f0078.png", gate=Promise.withResolvers();
    await p.route(maskPath,async r=>{await gate.promise; await r.continue();},{times:1});
    const after=idx+2;
    let sounds=0,started,requestedAt;
    const path=await physicalAudio(p,"assets/audio/se/ic/se00829.ogg");
    const requests=r=>{if (r.url().endsWith("/"+path)) {sounds++;requestedAt=performance.now();}};
    p.on("request",requests);
    try {
      await p.getByRole("button",{name:/自动档/}).click();
      await p.waitForFunction(({scene,idx})=>window.__wa2?.scene===scene && window.__wa2.idx===idx,{scene,idx});
      const requested=p.waitForRequest(maskPath);
      await p.waitForFunction(()=>window.__wa2.reveal>=window.__wa2.textLen);
      // Both scenes lead into the card with a separate 120-tick WAIT.
      started=await p.evaluate(()=>performance.now()+2000);
      const start=performance.now()+2000;
      await p.keyboard.press("Space");
      await requested;
      await p.waitForTimeout(600);
      assert.equal(await p.evaluate(()=>window.__wa2.idx),after);
      assert.equal(await p.evaluate(()=>window.sky.first),undefined);
      assert.equal(sounds,1,"sky sound was blocked by the mask");
      assert(requestedAt-start>=145 && requestedAt-start<500,"unexpected 11-tick sound cue: "+(requestedAt-start));
    } finally {gate.resolve();}
    await p.waitForFunction(()=>window.sky.blends>=3);
    const state=await p.evaluate(()=>window.sky);
    assert.equal(state.mask,1);
    assert(state.early>0,"first half of sky wipe missing");
    assert.equal(state.snow>0,snow);
    const expected=(snow?167:162)*1000/60;
    assert(state.first-started>=550,"sky displayed before delayed texture was available");
    assert(state.second-started>=expected-75 && state.second-started<expected+450,
      "sky wipe drifted relative to the script: "+(state.second-started));
    assert.equal(sounds,1);
    if(snow) await p.keyboard.press("Space");
    await p.waitForFunction(after=>window.__wa2.idx>after,after,{timeout:15000});
    const ms=await p.evaluate(start=>performance.now()-start,started);
    if(!snow) {
      assert(await p.evaluate(()=>window.sky.late>0),"second half of sky wipe missing");
      assert(ms>10350 && ms<11000,"unexpected 630-tick sky duration "+ms);
    }
    console.log(scene,"delayed mask, independent SE and snow passed, ms from cue",Math.round(ms),snow?"tap":"full");
    p.off("request",requests);
  }
  // A tap in the chapter's leading silence can finish the card as well.
  // It must not carry skip into the next line or run the logo for 766 ticks.
  await beforeStop(p,"1007",-1);
  await p.waitForFunction(()=>window.__wa2.reveal>=window.__wa2.textLen);
  await p.keyboard.press("Space");
  await p.waitForFunction(()=>window.__wa2.idx===4600);
  await p.waitForTimeout(340);
  await p.keyboard.press("Space");
  await p.waitForFunction(()=>window.__wa2.scene==="1008" && window.__wa2.idx===8 && !!window.__wa2.line,
    null,{timeout:4500});
  assert.equal(await p.evaluate(()=>window.logos.size),0);
  console.log("1007 chapter pause completed on tap and stopped at 1008 PC8");
  assert.deepEqual(errors,[]);
}finally{await browser.close()}
