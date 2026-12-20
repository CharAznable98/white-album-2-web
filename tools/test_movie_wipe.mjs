/** Real waits and scene stops, neutral SVG plates and a gated film transfer. */
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {chromium} from "playwright-core";
import {Runner} from "../src/engine/runner.ts";
import {newRoute} from "../src/engine/flow.ts";
import {nextWipe,postMovieSong,postMovieWipe} from "../src/engine/lookahead.ts";
import {wipeTransfers} from "../src/engine/movieHandoff.ts";
import {previewFast} from "./preview_fast.mjs";
import {platePaths} from "./story_fixture.mjs";

const read=key=>JSON.parse(readFileSync("public/data/"+key+".json"));
const manifest=read("manifest");
const logical="assets/bgs/bak/b106010.png",pattern="assets/bgs/root/f0000.png";
const origin="https://example.invalid/";
const delivery={name:origin+pattern.replace(".png",".webp"),transferSize:191966,encodedBodySize:191666,
  responseStart:1500,responseEnd:3000,workerStart:0};
const budget=(props={})=>wipeTransfers([{...delivery,...props}],pattern,3200,origin);
assert.equal(budget(),2);
assert(budget({name:delivery.name+"#wa2-reader=abc",workerStart:1270,transferSize:0}));
assert.equal(budget({responseStart:400}),1);
assert.equal(budget({responseStart:200,responseEnd:3300}),0);
assert.equal(budget({responseStart:10,responseEnd:3190}),0);
assert(!budget({workerStart:1270,transferSize:0,responseStart:2990}));
assert(!budget({transferSize:0}));
assert(!budget({name:delivery.name.replace("f0000","f0070")}));
assert(!wipeTransfers([delivery],pattern,8500,origin));
const found=[],clears=[],songs=[];
for(const id of manifest.scripts.root) {
  const p=read("scenario/"+id),runner=new Runner();
  runner.load(id,"",p,newRoute());
  for(const [i,op] of p.ops.entries()) {
    if (op.t==="movie") {
      runner.idx=i;
      const plan=postMovieSong(manifest,runner);
      if (plan) songs.push([id,i,plan]);
      assert.equal(runner.idx,i);
      assert.deepEqual(runner.route,newRoute());
    }
    if (op.t==="line") {
      runner.idx=i;
      const wipe=nextWipe(manifest,runner);
      if (wipe) clears.push([id,i,wipe.split("/").at(-1)]);
      assert.equal(runner.idx,i);
    }
    if(op.t!=="effect" || op.rec.ev!=="wait") continue;
    runner.idx=i+1;
    const pair=postMovieWipe(manifest,runner);
    if (!pair) continue;
    assert.deepEqual([pair.plate,pair.pattern],[logical,pattern]);
    assert.equal(runner.idx,i+1);
    assert.deepEqual(runner.route,newRoute());
    const next=runner.step(true);
    assert(next.plate && runner.transition.code===128);
    assert.deepEqual(runner.bgStems,["b106010"]);
    found.push([id,i,runner.idx-1]);
  }
}
assert.deepEqual(found,[["1001",5,8],["1013",706,709]]);
assert.deepEqual(songs,[["1001",4,{song:"assets/audio/bgm/ic/bgm00012.ogg",pattern:"assets/bgs/root/f0070.png",following:undefined}]]);
assert.deepEqual(clears,[
  ["1001",15,"f0070.png"],["1004",158,"f0070.png"],["1004",251,"f0070.png"],
  ["1007",4234,"f0000.png"],["1013",717,"f0070.png"],["3004",67,"f0040_mask.png"],
]);
const ops=read("scenario/1001").ops;
const stop={scene:"1001",idx:15,events:ops,paragraph:0,paragraphs:1,chapterCuesAt:()=>({})};
const film={...stop,idx:4};
assert.deepEqual(postMovieSong(manifest,film),songs[0][2]);
const following="assets/bgs/bak/b102210.png";
const withPreview={...manifest,entryPreviews:[following]};
assert.equal(postMovieSong(withPreview,film).following,following);
for (let i=17;i<=20;i++) {
  assert.equal(postMovieSong(withPreview,{...film,events:ops.with(i,{t:"choice"})}).following,undefined);
  assert.equal(postMovieSong(withPreview,{...film,chapterCuesAt:j=>i===j?{demo:true}:{}}).following,undefined);
}
for(let i=5;i<=16;i++) {
  for(const cue of [{card:{}},{audio:[{ev:"waitSe"}]},{visuals:[{ev:"exposure"}]},{demo:true}])
    assert.equal(postMovieSong(manifest,{...film,chapterCuesAt:index=>index===i?cue:{}}),undefined);
  assert.equal(postMovieSong(manifest,{...film,pages:{[i]:true}}),undefined);
  for(const barrier of [{t:"choice"},{t:"goto"},{t:"branch"},{t:"call"},{t:"movie"}])
    assert.equal(postMovieSong(manifest,{...film,events:ops.with(i,barrier)}),undefined);
}
for(const change of [{vol:0},{loop:0},{track:99999},{ev:"bgmStop"}])
  assert.equal(postMovieSong(manifest,{...film,events:ops.with(14,{t:"effect",rec:{...ops[14].rec,...change}})}),undefined);
assert.equal(nextWipe(manifest,stop),"assets/bgs/root/f0070.png");
assert.equal(nextWipe(manifest,{...stop,paragraphs:2}),undefined);
for (const cue of [{card:{}},{audio:[{ev:"waitSe"}]},{visuals:[{ev:"exposure"}]},{demo:true}])
  assert.equal(nextWipe(manifest,{...stop,chapterCuesAt:()=>cue}),undefined);
for (const barrier of [{t:"choice"},{t:"goto"},{t:"line"},{t:"effect",rec:{...ops[16].rec,wait:false}}])
  assert.equal(nextWipe(manifest,{...stop,events:ops.with(16,barrier)}),undefined);
for (const barrier of [{t:"branch",to:8},ops[4],{t:"line",token:0},{t:"choice",options:[]},
  {t:"effect",rec:{...ops[8].rec,alternateStems:["v000000"]}}]) {
  const events=ops.with(6,barrier);
  assert.equal(postMovieWipe(manifest,{scene:"1001",events,idx:6}),undefined);
}

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const physical=await platePaths(base);
const plate=physical(logical),mask=physical(pattern);
const maskPaths=[...new Set([mask,pattern])];
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync)});

async function exercise(mode) {
  const mobile=mode!=="wifi",reduced=mode==="reduce";
  const allowed=["wifi","adopt","cancel","retry","fallback","3g"].includes(mode);
  const ctx=await browser.newContext({locale:"zh-CN",isMobile:mobile,hasTouch:mobile,
    viewport:mobile?{width:390,height:844}:{width:1366,height:768},
    reducedMotion:reduced?"reduce":"no-preference",serviceWorkers:"block"});
  const p=await ctx.newPage();
  p.setDefaultTimeout(6500);
  const cd=await ctx.newCDPSession(p),requests=[],errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await cd.send("Network.enable");
  await cd.send("Network.setCacheDisabled",{cacheDisabled:true});
  cd.on("Network.requestWillBeSent",({request})=>{
    const url=new URL(request.url);
    for(const key of [plate,...maskPaths]) if(url.pathname.endsWith("/"+key))
      requests.push({key,priority:request.initialPriority,retry:url.searchParams.has("wa2-retry")});
  });
  const film=Promise.withResolvers(),gate=Promise.withResolvers();
  await p.route(/\.mp4(\?|$)/i,async r=>{await film.promise;await r.abort();});
  await p.route(/\/assets\/(audio|sprites)\//,r=>r.abort());
  await p.route(/\/assets\/bgs\//,async r=>{
    const url=new URL(r.request().url());
    if(maskPaths.some(path=>url.pathname.endsWith("/"+path))) {
      if(mode==="retry" || (mode==="fallback" && url.pathname.endsWith("/"+mask))) {
        if(url.searchParams.has("wa2-retry")) return r.fulfill({
          contentType:"image/svg+xml",body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"/>'});
        await delay(150);
        return r.fulfill({status:503,body:"unavailable"});
      }
      if(mode==="adopt" || mode==="cancel") await gate.promise;
      else await delay(260);
    }
    await r.fulfill({contentType:"image/svg+xml",body:
      '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="gray"/></svg>'});
  });
  await p.addInitScript(({mode,maskPaths})=>{
    const net=Object.assign(new EventTarget(),{type:"wifi",effectiveType:["2g","3g"].includes(mode)?mode:"4g",saveData:mode==="saver"});
    Object.defineProperty(navigator,"connection",{value:net});
    const images=window.masks=[];
    const src=Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,"src");
    Object.defineProperty(HTMLImageElement.prototype,"src",{...src,set(value){
      // A WebP failure falls back on the very same image. Only a failed
      // original should allocate a second image for the on-demand retry.
      if (this!==images.at(-1)?.image && maskPaths.some(path=>new URL(value,location).pathname.endsWith("/"+path))) {
        const entry={image:this,priority:this.fetchPriority,at:performance.now()};
        this.addEventListener("load",()=>entry.loaded=performance.now(),{once:true});
        images.push(entry);
      }
      src.set.call(this,value);
    }});
    const draw=CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage=function(image,...args){
      const entry=images.at(-1);
      if(image!==entry?.image || entry.drawn!==undefined) return draw.call(this,image,...args);
      // Chromium can reuse the cancelled request's decoded image and
      // dispatch load after that first synchronous draw. Inspect the
      // source at use time and verify the actual mask pixels instead.
      entry.ready=image.complete && image.naturalWidth===1280 && image.naturalHeight===720;
      const result=draw.call(this,image,...args);
      entry.drawn=performance.now();
      entry.pixel=Array.from(this.getImageData(640,360,1,1).data);
      return result;
    };
    addEventListener("keydown",e=>{if(e.key==="Escape") window.leftMovie=performance.now();},true);
  },{mode,maskPaths});
  try {
    await p.goto(base);
    await p.getByRole("button",{name:"新游戏",exact:true}).click();
    if(!reduced) {
      await p.waitForFunction(()=>window.__wa2?.idx===4 && !window.__wa2.movie);
      await p.keyboard.press("Space");
    }
    await p.locator(".videohole video").waitFor();
    await p.waitForTimeout(100);
    assert.equal(await p.evaluate(()=>window.masks.length),0,"mask competed with movie");
    await p.keyboard.press("Escape");
    if (allowed) {
      await p.waitForFunction(()=>window.masks.length===1);
      const at=await p.evaluate(()=>window.masks[0].at-window.leftMovie);
      assert(at>=0 && at<400,mode+" mask missed the scripted pause: "+at);
      if (mode==="3g") {
        await p.waitForTimeout(400);
        assert(!requests.some(r=>r.key===plate),"3G background competed with mask");
      }
      if(mode==="cancel") {
        await p.evaluate(()=>{
          navigator.connection.saveData=true;
          navigator.connection.dispatchEvent(new Event("change"));
        });
        await p.waitForFunction(()=>!window.masks[0].image.hasAttribute("src"));
      }
      if(mode==="adopt") {
        await p.keyboard.press("Space");
        await p.waitForFunction(()=>window.masks[0].image.fetchPriority==="high");
      }
    }
    gate.resolve();
    await p.waitForFunction(()=>window.__wa2?.scene==="1001" && window.__wa2.idx===12 && window.__wa2.line);
    const result=await p.evaluate(()=>window.masks.map(({at,loaded,drawn,priority,ready,pixel})=>({
      at:Math.round(at-window.leftMovie),loaded:loaded && Math.round(loaded-window.leftMovie),
      drawn:drawn && Math.round(drawn-window.leftMovie),priority,ready,pixel,
    })));
    assert.equal(requests.filter(r=>r.key===plate).length,1,mode+" duplicated plate");
    const sent=requests.filter(r=>maskPaths.includes(r.key));
    assert.equal(result.length,reduced?0:mode==="cancel" || mode==="retry"?2:1,mode+" detached image count");
    if (mode!=="cancel") {
      const expected=reduced ? [] : mode==="retry" || mode==="fallback" ? [...maskPaths] : [mask];
      assert.deepEqual(sent.map(r=>[r.key,r.retry]),[
        ...expected.map(path=>[path,false]),
        ...(mode==="retry"?[[pattern,true]]:[]),
      ],mode+" network transfers");
    }
    if(allowed) assert.equal(result[0].priority,"low");
    if(mode==="wifi" || mode==="adopt") assert.equal(sent[0].priority,"Low");
    if(!reduced) {
      const last=result.at(-1);
      assert(last.ready && last.drawn>=last.at && last.loaded>=last.at,mode+" bad handoff "+JSON.stringify(result));
      assert.deepEqual(last.pixel,mode==="retry"?[0,0,0,0]:[128,128,128,255],mode+" mask pixels");
      if(mode==="wifi" || mode==="fallback") assert(last.loaded<900 && last.drawn>=980,"WAIT must stay intact");
      if(!allowed || mode==="cancel" || mode==="retry") assert(last.priority!=="low" && last.at>=980,"demand only "+mode);
    }
    assert.deepEqual(errors,[]);
    console.log("Movie wipe",mode,result);
  } finally {
    film.resolve();gate.resolve();
    await ctx.close();
  }
}
try {
  for(const mode of ["wifi","adopt","cancel","retry","3g","2g","saver","reduce"]) await exercise(mode);
  if (mask!==pattern) await exercise("fallback");
} finally {await browser.close();await server?.close();}
