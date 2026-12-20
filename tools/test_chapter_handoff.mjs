// Exercise the production manifest's real preview and lossless mappings.
// BASE=http://localhost:4174/ node tools/test_chapter_handoff.mjs
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium} from "playwright-core";
import {beforeStop,physicalAudio} from "./story_fixture.mjs";

const base=process.env.BASE??"http://localhost:4174/";
const manifest=await (await fetch(base+"data/manifest.json")).json();
const names={
  script:"/data/scenario/1008.json",text:"/data/scripts/root/1008.txt",
  preview:manifest.entryPreviews?.includes("assets/bgs/ic_bak/b102010.png")
    ? "/assets/entry-previews/ic_bak/b102010.avif" : "/assets/save-previews/ic_bak/b102010.webp",
  full:"/assets/bgs/ic_bak/b102010.webp",fallback:"/assets/bgs/ic_bak/b102010.png",
  logo:"/catch_IC.png"
};
const small=["preview","script","text"];
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"
].find(existsSync)});

async function run(mode) {
  const delayed=mode==="cue-timeout" || mode==="cue-skip" || mode==="cue-release";
  const card=mode==="card" || delayed;
  const mobile=mode!=="card" && mode!=="menu";
  const context=await browser.newContext({serviceWorkers:"block",locale:"zh-CN",
    viewport:mobile?{width:390,height:844}:{width:1280,height:720},hasTouch:mobile,isMobile:mobile});
  const p=await context.newPage();
  p.setDefaultTimeout(7000);
  const cdp=await context.newCDPSession(p);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled",{cacheDisabled:true});
  const traffic=[], errors=[];
  const count=key=>traffic.filter(r=>r.key===key).length;
  const requests=()=>traffic.map(x=>x.key).filter(k=>k!=="logo").sort();
  const keyOf=url=>Object.keys(names).find(k=>new URL(url).pathname.endsWith(names[k]));
  cdp.on("Network.requestWillBeSent",({request})=>{
    const key=keyOf(request.url);
    if(key) traffic.push({key,priority:request.initialPriority,at:performance.now()});
  });
  p.on("pageerror",e=>errors.push(e.message));
  const gate=Promise.withResolvers(),logo=Promise.withResolvers(),full=Promise.withResolvers();
  const cue=Promise.withResolvers();
  let cuePath, cueStarted=0, cueFinished=0, cueRequests=0;
  const isCue=url=>cuePath && new URL(url).pathname.endsWith("/"+cuePath);
  p.on("request",r=>{
    if(isCue(r.url())) {
      cueStarted=performance.now();
      cueRequests++;
    }
  });
  p.on("requestfinished",r=>{
    if(isCue(r.url())) cueFinished=performance.now();
  });
  // Hold requests in flight across the second tap and network changes.
  // Use neutral artwork, with the actual 1007/1008 text and programs.
  await p.route(/\/1008\.(txt|json)(\?|$)/,async r=>{
    await gate.promise;
    await r.continue();
  });
  await p.route(/\.(webp|png|avif)(\?|$)/i,async r=>{
    const key=keyOf(r.request().url());
    if(key==="preview") await gate.promise;
    if(key==="logo") await logo.promise;
    if(key==="full") await full.promise;
    await r.fulfill({contentType:"image/svg+xml",headers:{"Cache-Control":"no-store"},
      body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#abc"/></svg>'});
  });
  await p.addInitScript(({mode,names})=>{
    const link=Object.assign(new EventTarget(),{type:"cellular",rtt:140,saveData:mode==="saver",
      effectiveType:mode==="2g"?"2g":"3g"});
    Object.defineProperty(navigator,"connection",{value:link});
    const q=window.handoff={cancelled:[],draws:[]};
    const fetch=window.fetch;
    window.fetch=function(input,init){
      const path=new URL(input.url??input,location.href).pathname;
      for(const key of ["script","text"]) if(path.endsWith(names[key]))
        init?.signal?.addEventListener("abort",()=>q.cancelled.push(key),{once:true});
      return fetch.apply(this,arguments);
    };
    const remove=HTMLImageElement.prototype.removeAttribute;
    HTMLImageElement.prototype.removeAttribute=function(name) {
      if(name==="src" && this.src.endsWith(names.preview)) q.cancelled.push("preview");
      return remove.call(this,name);
    };
    const draw=CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage=function(source,...args) {
      const result=draw.call(this,source,...args);
      for(const key of ["preview","full"]) if(source.src?.endsWith(names[key]) && !q.draws.includes(key))
        q.draws.push(key);
      return result;
    };
  },{mode,names});
  const progress=()=>mobile?p.touchscreen.tap(180,150):p.keyboard.press("Space");
  try {
    await p.goto(base);
    if(card) {
      // IC command 9800 uses se00828. Production aliases its identical
      // bytes to root/se01130, which may carry a stream revision suffix.
      cuePath=await physicalAudio(p,"assets/audio/se/ic/se00828.ogg");
      assert.match(cuePath,/^assets\/audio\/se\/root\/se01130(?:-[a-f0-9]{16})?\.(?:bin|ogg)$/);
      if(delayed) await p.route(url=>isCue(url.href),async route=>{
        // Deliver the real response unmodified when the gate is released.
        const response=await route.fetch();
        await cue.promise;
        if(!p.isClosed()) await route.fulfill({response});
      });
    }
    await beforeStop(p,"1007",-1);
    await p.waitForFunction(()=>window.__wa2?.idx===4598 && document.querySelector(".dialogue.revealed"));
    await p.waitForTimeout(mode==="quick"?5000:650);
    assert.deepEqual(requests(),[],mode+" predicted while still reading");
    const advance=performance.now();
    await progress();
    if(mode==="saver" || mode==="2g") {
      logo.resolve();
      await p.waitForTimeout(2650);
      assert.equal(count("logo"),1,mode+" did not enter the chapter card");
      assert.deepEqual(requests(),[],mode+" should not speculate");
      console.log(mode,"no next-chapter traffic during pause or card");
      return;
    }
    for(let i=0;i<15 && requests().length<3;i++) await p.waitForTimeout(20);
    assert.deepEqual(requests(),small,mode+" missing compact handoff at the start of the wait");
    const startup=Math.round(Math.max(...traffic.filter(r=>small.includes(r.key)).map(r=>r.at))-advance);
    assert(startup<200,mode+" waited for a fraction of the pause before requesting: "+startup+"ms");
    for(const row of traffic.filter(r=>small.includes(r.key)))
      assert(["Low","VeryLow"].includes(row.priority),row.key+" was "+row.priority);

    if(mode==="menu" || mode==="optout") {
      if(mode==="menu") {
        await p.keyboard.press("Escape");
        await p.locator(".overlay").first().waitFor();
      } else await p.evaluate(()=>{
        navigator.connection.saveData=true;
        navigator.connection.dispatchEvent(new Event("change"));
      });
      await p.waitForFunction(()=>window.handoff.cancelled.length>=3);
      assert.deepEqual(await p.evaluate(()=>window.handoff.cancelled.sort()),small,mode);
      await p.waitForTimeout(180);
      assert.deepEqual(requests(),small,mode+" restarted cancelled hints");
      console.log(mode,"cancelled all three pending requests");
      return;
    }
    if(card) {
      gate.resolve();
      // Hold one logo across the 120-frame pause. Both the card and its
      // SE should follow the script while the texture is still missing.
      await p.waitForTimeout(2450);
      assert.equal(count("logo"),1,"missing chapter card");
      const logoDelay=traffic.find(r=>r.key==="logo").at-advance;
      assert(logoDelay>=450 && logoDelay<1500,"unexpected 3G logo request delay "+logoDelay);
      if(delayed) assert.deepEqual(requests(),small,"large plate competed with a pending cue");
      const scheduled=advance+2000;
      assert.equal(cueRequests,1,mode+" missing or repeated IC transition sound");
      assert(cueStarted>=scheduled && cueStarted<scheduled+400,mode+" sound blocked by the logo");
      logo.resolve();
      if(delayed) {
        await p.waitForTimeout(mode==="cue-timeout" ? 3900 : 580);
        assert.equal(cueFinished,0,mode+" gate did not hold the response");
        assert.equal(count("full"),0,mode+" downloaded artwork during a pending cue");
      }
      if(mode==="cue-release") cue.resolve();
      if(mode!=="cue-skip") {
        for(let i=0;i<65 && !count("full");i++) await p.waitForTimeout(25);
        const at=traffic.find(r=>r.key==="full");
        const ms=at?.at-scheduled;
        assert(at && ms>=150,"full plate must respect the 200 ms chapter budget, ms "+ms);
        assert(["Low","VeryLow"].includes(at.priority),"full plate priority "+at.priority);
        if(mode==="cue-timeout") {
          assert.equal(cueFinished,0,"art should proceed without waiting indefinitely for sound");
          assert(ms>=4900 && ms<5750,"stalled cue should yield after five visible seconds, got "+ms);
        } else {
          await p.waitForFunction(()=>window.__wa2Audio.state().active.some(c=>
            c.key==="se3" && c.url.endsWith("/se00828.ogg") && c.scheduled>0));
          assert(cueFinished && cueFinished<=at.at,mode+" full plate started before cue finished");
          assert(mode==="card" ? ms<650 : at.at-cueFinished<500,
            mode+" unnecessary hold after audio was ready");
        }
        console.log(mode,"pause to logo",Math.round(logoDelay),"ms, card to full request",Math.round(ms),"ms");
      }
      assert.equal(await p.evaluate(()=>window.__wa2.scene),"1007");
    } else {
      await p.evaluate(()=>{
        navigator.connection.rtt=220;
        navigator.connection.dispatchEvent(new Event("change"));
      });
      await p.waitForTimeout(150);
      assert.deepEqual(await p.evaluate(()=>window.handoff.cancelled),[],"3G RTT update cancelled hint");
      assert.deepEqual(requests(),small,"3G RTT update restarted hint");
    }
    const pressed=performance.now();
    await progress();
    gate.resolve();
    await p.waitForFunction(()=>window.__wa2?.scene==="1008" && window.__wa2.idx===8 &&
      !!window.__wa2.line && window.handoff.draws.includes("preview"));
    if(mode==="cue-skip") {
      assert.equal(cueFinished,0,"manual advance depended on the pending sound");
      assert(performance.now()-pressed<1600,"manual advance waited for the five-second limit");
    }
    if(card) assert.equal(cueRequests,1,"chapter sound requested twice");
    full.resolve();
    await p.waitForFunction(()=>window.handoff.draws.includes("full"));
    if(mode==="quick") assert.equal(count("logo"),0,"rapid advance downloaded unused logo");
    assert.deepEqual(requests(),["full",...small],mode+" fetched a chapter asset twice");
    assert.deepEqual(await p.evaluate(()=>window.handoff.draws),["preview","full"]);
    console.log(mode,"1008 scripts and preview started within",startup,"ms, each asset fetched once");
  } finally {
    gate.resolve();logo.resolve();full.resolve();cue.resolve();
    await context.close();
    assert.deepEqual(errors,[],mode);
  }
}
try {
  await Promise.all(["quick","cue-timeout","cue-skip"].map(run));
  await Promise.all(["card","saver","2g"].map(run));
  await Promise.all(["menu","optout","cue-release"].map(run));
} finally {
  await browser.close();
}
