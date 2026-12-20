// Existing build, real media, mobile Chrome without SW. Do not capture any images or dialogue.
// BASE=http://localhost:4174/ DWELL=1800 READ_MS=1200 node tools/measure_chapter_art.mjs --slow
// --limited: 500 kB/s instead of 180 kB/s. Both use 140 ms latency.
// --hold: stop advancing at 1008 PC8 until full resolution reaches the stage.
// --verify-middle: require an entry preview or a full plate by the first line.
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {chromium} from "playwright-core";
import {beforeStop} from "./story_fixture.mjs";
import {newRoute} from "../src/engine/flow.ts";

const flag=name=>process.argv.includes("--"+name);
assert(!(flag("slow") && flag("limited")));
const base=new URL(process.env.BASE??"http://localhost:4174/");
const bandwidth=flag("limited")?500000:180000,hold=flag("hold");
const dwell=Number(process.env.DWELL??1800),read=Number(process.env.READ_MS??1200);
assert(dwell>=0 && read>=0);
const chrome=process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome","/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync);
const tracks=["bgm00024","v04097","v04106","v04107","v04108","v04109","v04110","v04111"].map(id=>{
  const dir=id.startsWith("v")?"voice":"bgm";
  const bytes=readFileSync(new URL("../public/assets/audio/"+dir+"/ic/"+id+".ogg",import.meta.url));
  assert.equal(bytes.toString("ascii",0,4),"OggS");
  return {id,serial:bytes.readUInt32LE(14),size:bytes.length};
});
const browser=await chromium.launch({executablePath:chrome,args:["--mute-audio"]});
try {
  const ctx=await browser.newContext({viewport:{width:390,height:844},locale:"zh-CN",
    hasTouch:true,isMobile:true,serviceWorkers:"block",reducedMotion:"no-preference"});
  const p=await ctx.newPage(),errors=[],net=new Map();
  p.setDefaultTimeout(60000);
  const cdp=await ctx.newCDPSession(p);
  await cdp.send("Network.enable");
  await cdp.send("Network.setBlockedURLs",{
    urlPatterns:[{urlPattern:base.origin+"/*",block:false}],urls:["http://*","https://*"],
  });
  p.on("pageerror",e=>errors.push(e.message));
  // Resource Timing reports zero bytes for an aborted image. Count the
  // bytes actually received before cancellation using CDP data events.
  cdp.on("Network.requestWillBeSent",e=>{
    const u=new URL(e.request.url);
    if(!/^https?:$/.test(u.protocol)) return;
    if(u.origin!==base.origin) errors.push("Unexpected origin "+u.origin);
    const path=u.pathname;
    if(!/\/(?:b102010|b100500|kaz003104|set003101|1008)\.|\/audio\/(?:voice|se|bgm)\//.test(path)) return;
    net.set(e.requestId,{path,at:e.wallTime*1000,clock:e.timestamp,bytes:0});
  });
  cdp.on("Network.responseReceived",e=>{
    const r=net.get(e.requestId);
    if(r) {r.status=e.response.status;r.cache=e.response.fromDiskCache}
  });
  cdp.on("Network.dataReceived",e=>{
    const r=net.get(e.requestId);
    if(r) r.bytes+=e.dataLength;
  });
  for(const event of ["loadingFinished","loadingFailed"]) cdp.on("Network."+event,e=>{
    const r=net.get(e.requestId);
    if(!r) return;
    r.end=r.at+(e.timestamp-r.clock)*1000;
    if(e.errorText) r.error=e.errorText;
  });
  const unknown=flag("unknown");
  await p.addInitScript(({bandwidth,tracks,unknown})=>{
    Object.defineProperty(navigator,"connection",{value:unknown?undefined:Object.assign(new EventTarget(),
      {type:"cellular",effectiveType:bandwidth===180000?"3g":"4g",saveData:false})});
    const marks=window.marks={},art=window.art={},audio=window.notes={};
    const mark=key=>marks[key]??=performance.now();
    addEventListener("pointerup",()=>{
      if(window.__wa2?.scene==="1007") {
        if(marks.start!==undefined) mark("advance");
        else if(window.__wa2.idx===4598) mark("start");
      }
      if(window.__wa2?.scene==="1008") mark("tap"+window.__wa2.idx);
    },true);
    // Tag offscreen textures by provenance, not by their final scaled
    // width. A preview and its replacement both draw into 1280 x 720.
    const provenance=new WeakMap();
    const proto=CanvasRenderingContext2D.prototype,draw=proto.drawImage;
    for(const method of ["fillRect","clearRect"]) {
      const paint=proto[method];
      proto[method]=function(x,y,w,h) {
        if(x===0 && y===0 && w>=this.canvas.width && h>=this.canvas.height && this.globalAlpha===1)
          provenance.delete(this.canvas);
        return paint.call(this,x,y,w,h);
      };
    }
    proto.drawImage=function(image,...args) {
      const result=draw.call(this,image,...args);
      if(!this.globalAlpha || marks.start===undefined) return result;
      const src=image.src??"";
      const name=/\/(b102010|b100500|kaz003104|set003101)\./.exec(src)?.[1];
      let tags=provenance.get(image);
      if(name) {
        const path=new URL(src).pathname;
        const tier=name[0]!=="b"?"sprite":path.includes("/bgs/")?"full":
          path.includes("/save-previews/")?"preview":"middle";
        const id=name+"."+tier;
        art[id]??={path,width:image.naturalWidth,height:image.naturalHeight,draw:performance.now()};
        tags=[id];
      }
      if(!tags) return result;
      let target=provenance.get(this.canvas);
      if(!target) provenance.set(this.canvas,target=new Set());
      for(const id of tags) {
        target.add(id);
        // Exclude the tiny secondary canvas used for portrait edge colours.
        if(this.canvas.isConnected && this.canvas.matches('.stage > canvas[role="img"]')) {
          const item=art[id];
          item.visible??=performance.now();
          if(this.globalAlpha===1) item.opaque??=performance.now();
        }
      }
      return result;
    };
    const decoded=new WeakMap(),meters=[];
    const decode=AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData=function(raw,...args){
      if(raw.byteLength<27) return decode.call(this,raw,...args);
      const serial=new DataView(raw).getUint32(14,true),n=raw.byteLength;
      const track=tracks.find(t=>t.serial===serial && (t.size===n || (t.id==="bgm00024" && n<t.size)));
      const result=decode.call(this,raw,...args);
      if(track) result.then(b=>decoded.set(b,track.id),()=>{});
      return result;
    };
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args){
      const id=decoded.get(this.buffer);
      if(id && !audio[id]) {
        const meter=this.context.createAnalyser();
        meter.fftSize=4096;
        this.connect(meter);
        const when=args[0]??this.context.currentTime;
        audio[id]={start:performance.now()+1000*(when-this.context.currentTime)};
        meters.push({meter,id,samples:new Float32Array(meter.fftSize)});
      }
      return start.apply(this,args);
    };
    function tick(){
      for(const {meter,id,samples} of meters) if(!audio[id].signal) {
        meter.getFloatTimeDomainData(samples);
        if(samples.some(x=>Math.abs(x)>1e-6)) audio[id].signal=performance.now();
      }
      const state=window.__wa2;
      if(state?.scene==="1008") {
        mark("chapter");
        if(state.line && document.querySelector(".dialogue-body")?.innerText.trim()) {
          mark("pc"+state.idx);
          if(document.querySelector(".dialogue.revealed")) mark("read"+state.idx);
        }
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  },{bandwidth,tracks,unknown});
  const throttle=()=>cdp.send("Network.emulateNetworkConditions",{offline:false,latency:140,
    downloadThroughput:bandwidth,uploadThroughput:125000,connectionType:bandwidth===180000?"cellular3g":"cellular4g"});
  if(unknown) await throttle();
  await p.goto(base.href,{waitUntil:"domcontentloaded"});
  await p.locator(".title-item").first().waitFor();
  if(!unknown) await throttle();
  const tap=()=>p.touchscreen.tap(180,150);
  if(flag("voiced")) {
    const blob={scene:"1007",scope:"root",idx:4590,route:newRoute(),sprites:{},bg:null,filter:null,at:"",label:""};
    await p.evaluate(b=>localStorage.setItem("wa2.save.auto",JSON.stringify(b)),blob);
    await p.reload();
    await p.getByRole("button",{name:/自动档/}).click();
    const shown=i=>p.waitForFunction(pc=>window.__wa2?.idx===pc && document.querySelector(".dialogue.revealed"),i);
    await shown(4590);
    await tap();
    await p.waitForFunction(()=>window.notes.v04097?.signal);
    await p.waitForTimeout(Number(process.env.VOICE_MS??7500));
    await shown(4594);
    await tap();
    await shown(4598);
  } else await beforeStop(p,"1007",-1);
  await p.locator(".dialogue.revealed").waitFor();
  await p.waitForTimeout(dwell);
  try {
    assert.equal(await p.evaluate(()=>window.__wa2.idx),4598);
    await tap();
    await p.waitForTimeout(350);
    await tap();
    await p.waitForFunction(()=>window.marks.read8);
    if(hold) await p.waitForFunction(()=>window.art["b102010.full"]?.opaque);
    else {
      for(const pc of [8,9,10,15,18,21,24,27]) {
        await p.waitForFunction(pc=>window.marks["read"+pc],pc);
        await p.waitForTimeout(read);
        assert.equal(await p.evaluate(()=>window.__wa2.idx),pc);
        await tap();
      }
      await p.waitForFunction(()=>window.marks.read35 && window.art["kaz003104.sprite"]?.opaque &&
        window.art["set003101.sprite"]?.opaque && window.art["b100500.full"]?.opaque);
      await p.waitForTimeout(500);
    }
  } finally {
    const data=await p.evaluate(()=>{
      const {start}=window.marks;
      const rel=n=>Math.round(n-start);
      const relative=(obj,keys)=>Object.fromEntries(Object.entries(obj).map(([k,v])=>
        [k,keys?.includes(k) || !keys ? rel(v):v]));
      const art=Object.fromEntries(Object.entries(window.art).map(([id,item])=>
        [id,relative(item,["draw","visible","opaque"])]));
      const audio=Object.fromEntries(Object.entries(window.notes).map(([id,item])=>[id,relative(item)]));
      return {zero:performance.timeOrigin+start,build:document.querySelector('meta[name="wa2-build"]')?.content,
        pc:window.__wa2?.idx,ms:relative(window.marks),art,audio};
    });
    const {zero,ms,art,audio}=data;
    delete data.zero;
    const requests=[...net.values()].map(({clock,at,end,...row})=>({...row,
      start:Math.round(at-zero),end:end && Math.round(end-zero)}));
    const originals=requests.filter(r=>r.path.includes("/bgs/") && r.path.includes("/b102010."));
    const qualityAt=t=>["full","middle","preview"].find(q=>art["b102010."+q]?.visible<=t)??"none";
    const timing={qualityAtFirstLine:qualityAt(ms.pc8),qualityAtFirstReveal:qualityAt(ms.read8),
      qualityAtThirdLine:hold?undefined:qualityAt(ms.pc10),
      original:art["b102010.full"]?.visible?"shown":originals.some(r=>r.error)?"cancelled":
        originals.length?"not presented":"not requested",
      voiceDelay:hold?undefined:audio.v04106?.signal-ms.pc15,
      firstCastDelay:hold?undefined:art["kaz003104.sprite"]?.visible-ms.tap27};
    console.log(JSON.stringify({host:base.host,bandwidth,dwell,read,hold,...data,timing,requests,errors},null,2));
    assert.deepEqual(errors,[]);
    assert(ms.advance && ms.pc8 && ms.read8 && data.pc===(hold?8:35));
    assert.notEqual(timing.qualityAtFirstLine,"none");
    for(const [id,t] of Object.entries(art)) {
      if(id.endsWith(".preview")) assert.deepEqual([t.width,t.height],[288,162]);
      if(id.endsWith(".full")) assert.deepEqual([t.width,t.height],[1280,720]);
      if(id.endsWith(".middle")) {
        assert.match(t.path,/\/entry-previews\/[^?]+\.avif$/);
        assert.deepEqual([t.width,t.height],[1280,720]);
      }
      assert.equal(requests.filter(r=>r.path===t.path).length,1,id+" transferred repeatedly");
    }
    if(flag("verify-middle")) assert(["full","middle"].includes(timing.qualityAtFirstLine));
    if(flag("verify-warm")) {
      assert(flag("voiced") && audio.v04097.signal<originals[0].start && originals[0].end<ms.start);
      assert.equal(timing.qualityAtFirstLine,"full");
      assert(!requests.some(r=>r.path.includes("-previews/") && r.path.includes("b102010.")));
    }
    if(flag("verify-cast")) {
      assert(!hold);
      for(const name of ["kaz003104","set003101","b100500"]) {
        const rows=requests.filter(r=>r.path.includes("/"+name+".") && !r.path.includes("-previews/"));
        assert.equal(rows.length,1);
        assert(rows[0].start>=audio.v04106.signal && rows[0].start<ms.tap27,"cast outside voice window");
      }
      for(const track of tracks.slice(2)) assert(audio[track.id]?.signal,"missing "+track.id);
      assert(art["b100500.full"].opaque,"lossless scene did not finish");
    }
    if(!hold) assert(audio.v04106?.signal,"First spoken line did not play");
    assert(originals.length<=1,"Repeated full plate download");
  }
} finally {await browser.close();}
