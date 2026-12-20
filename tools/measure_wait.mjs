// Existing production build only. Chrome, fresh profile, mobile by default.
// BASE=http://localhost:4174/ node tools/measure_wait.mjs --slow
// --limited: 500 kB/s. --native: unthrottled. --desktop: mouse + keyboard.
// --sw: real controller, unthrottled (page CDP limits do not cover SW I/O).
// --verify-prefix: require the early 20 s buffer, not the legacy full start.
// --rate=44100 or --rate=48000: otherwise use the device sample rate.
// Both modes remain at 1002 PC16 past the 20 s join and check actual audio.
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {chromium} from "playwright-core";
import {beforeStop} from "./story_fixture.mjs";

const base=new URL(process.env.BASE??"http://localhost:4174/");
assert(["https:","http:"].includes(base.protocol));
const flag=name=>process.argv.includes("--"+name);
const mobile=!flag("desktop"),worker=flag("sw");
const requestedRate=process.argv.find(a=>a.startsWith("--rate="))?.slice(7);
assert([undefined,"44100","48000"].includes(requestedRate),"Unsupported sample rate");
assert(["slow","limited","native"].filter(flag).length<=1,"Choose only one network mode");
assert(!(worker && (flag("slow") || flag("limited"))),"Use --sw without page throttling");
const bandwidth=worker || flag("native")?null:flag("limited")?500000:180000;
const ogg=readFileSync(new URL("../public/assets/audio/bgm/root/bgm00004.ogg",import.meta.url));
assert.equal(ogg.toString("ascii",0,4),"OggS");
const intro={serial:ogg.readUInt32LE(14),bytes:ogg.length,prefixBytes:438233,seconds:20};

// Meter only the music bus after both gain nodes. No connection to the
// destination and no PCM leaves the audio thread. A peak above -120 dBFS
// counts as the first signal, even during the scripted 3 s fade-in.
const processor=`
class Meter extends AudioWorkletProcessor {
  batch=[];
  process([channels]) {
    if (!channels.length) return true;
    let peak=0,sum=0,first=-1;
    for (const channel of channels) {
      for (let i=0;i<channel.length;i++) {
        const v=Math.abs(channel[i]);
        if (v>1e-6 && (first<0 || i<first)) first=i;
        peak=Math.max(peak,v);
        sum+=v*v;
      }
    }
    const frames=channels[0].length;
    this.batch.push({frame:currentFrame,frames,first,peak,power:sum/(channels.length*frames)});
    if (this.batch.length>=16) {
      this.port.postMessage(this.batch);
      this.batch=[];
    }
    return true;
  }
}
registerProcessor("music-meter",Meter);`;
const chrome=process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync);
const browser=await chromium.launch({executablePath:chrome,args:["--mute-audio"]});
try {
  const viewport=mobile?{width:390,height:844}:{width:1366,height:768};
  const context=await browser.newContext({viewport,locale:"zh-CN",hasTouch:mobile,isMobile:mobile,
    serviceWorkers:worker?"allow":"block",reducedMotion:"no-preference"});
  const foreign=new Set(),errors=[],musicRequests={page:0,worker:0};
  context.on("request",req=>{
    const url=new URL(req.url());
    if (/^https?:$/.test(url.protocol) && url.origin!==base.origin) foreign.add(url.origin);
    if(url.pathname.endsWith("/bgm00004.ogg")) musicRequests[req.serviceWorker()?"worker":"page"]++;
  });
  // A worker has its own network target outside page-level CDP rules.
  if(worker) await context.route(url=>/^https?:$/.test(url.protocol) && url.origin!==base.origin,
    route=>route.abort("blockedbyclient"));
  const p=await context.newPage();
  p.on("pageerror",e=>errors.push(e.message));
  p.setDefaultTimeout(80000);
  const cdp=await context.newCDPSession(p);
  await cdp.send("Network.enable");
  // Exempt the exact production origin, including the port. Avoid a route
  // interceptor that would disable HTTP cache reuse and skew the transfer.
  await cdp.send("Network.setBlockedURLs",{
    urlPatterns:[{urlPattern:base.origin+"/*",block:false}],urls:["http://*","https://*"],
  });
  await p.addInitScript(({bandwidth,intro,processor,requestedRate})=>{
    if(requestedRate) {
      window.AudioContext=new Proxy(window.AudioContext,{
        construct(target,[opts]) {
          return new target({...opts,sampleRate:Number(requestedRate)});
        },
      });
    }
    if (bandwidth) Object.defineProperty(navigator,"connection",{value:Object.assign(new EventTarget(),
      {type:"cellular",effectiveType:bandwidth===180000?"3g":"4g",saveData:false})});
    const marks=window.waitMarks={};
    const mark=(name,ms=performance.now())=>marks[name]??=Math.round(ms);
    const paint=CanvasRenderingContext2D.prototype.drawImage;
    const textures=new WeakMap();
    const fill=CanvasRenderingContext2D.prototype.fillRect;
    CanvasRenderingContext2D.prototype.fillRect=function(x,y,w,h) {
      if(x===0 && y===0 && w>=this.canvas.width && h>=this.canvas.height)
        textures.delete(this.canvas);
      return fill.call(this,x,y,w,h);
    };
    CanvasRenderingContext2D.prototype.drawImage=function(image,...args) {
      const result=paint.call(this,image,...args);
      if(this.globalAlpha===0) return result;
      const src=image.src??"";
      const name=/\/tak001111\.png/.test(src)?"actor":
        /\/b100401\.(?:png|webp)/.test(src)?(src.includes("/save-previews/")?"preview":"full"):null;
      if(name) mark(name+"Draw");
      // A plate can be graded offscreen before the fade reaches the
      // visible canvas. Follow its provenance without extracting pixels.
      const tags=name?[name]:textures.get(image);
      if(tags) {
        if(this.canvas.isConnected && this.canvas.closest(".stage")) {
          for(const tag of tags) mark(tag+"Visible");
        } else {
          let set=textures.get(this.canvas);
          if(!set) textures.set(this.canvas,set=new Set());
          for(const tag of tags) set.add(tag);
        }
      }
      return result;
    };
    // Keep the original audio graph and its timing. Load the worklet when
    // the context is created, well before the first chapter music cue.
    const downstream=new WeakMap(),meters=new WeakMap(),decoded=new WeakMap();
    const sources=[],blocks=[];
    const connect=AudioNode.prototype.connect;
    AudioNode.prototype.connect=function(target,...args) {
      const result=connect.call(this,target,...args);
      downstream.set(this,target);
      if(target===this.context.destination && !meters.has(this.context)) {
        const url=URL.createObjectURL(new Blob([processor],{type:"text/javascript"}));
        meters.set(this.context,null);
        this.context.audioWorklet.addModule(url).then(()=>{
          meters.set(this.context,new AudioWorkletNode(this.context,"music-meter",{numberOfOutputs:0}));
        }).finally(()=>URL.revokeObjectURL(url));
      }
      return result;
    };
    // Read Ogg identity before decodeAudioData detaches the input buffer.
    const decode=AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData=function(bytes,...args) {
      const n=bytes.byteLength;
      const match=n>=27 && new DataView(bytes).getUint32(0)===0x4f676753 &&
        new DataView(bytes).getUint32(14,true)===intro.serial;
      const result=decode.call(this,bytes,...args);
      if(match) result.then(buf=>decoded.set(buf,n),()=>{});
      return result;
    };
    function observe(source,[when=0,offset=0,duration]) {
      const ctx=source.context,b=source.buffer,bytes=decoded.get(b);
      if(!bytes) return;
      const gain=downstream.get(source),bus=downstream.get(gain);
      if(downstream.get(bus)!==ctx.destination) throw new Error("Unexpected BGM signal path");
      const start=performance.now()-1000*ctx.currentTime;
      const rate=ctx.sampleRate;
      sources.push({b,bytes,rate,when,offset,duration,loop:source.loop,queued:ctx.currentTime});
      if(sources.length!==1) return;
      mark("bgm",start+1000*when);
      const meter=meters.get(ctx);
      if(!meter) throw new Error("BGM meter unavailable");
      meter.port.onmessage=({data})=>{
        blocks.push(...data);
        const active=data.find(x=>x.first>=0);
        if(active) mark("bgmOutput",start+1000*(active.frame+active.first)/rate);
        if(data.at(-1).frame/rate>when+intro.seconds+.2) window.measuredMusic=true;
      };
      connect.call(bus,meter);
    }
    window.musicSummary=()=>{
      const starts=sources.map(({b,...s})=>({...s,frames:b.length,channels:b.numberOfChannels}));
      const [first,next]=sources;
      if(!first) return {starts};
      const {rate,when}=first;
      const seam=Math.round((when+intro.seconds)*rate);
      function level(from,to) {
        const span=blocks.filter(x=>x.frame>=from && x.frame+x.frames<=to);
        if(!span.length) return null;
        const missing=span.at(-1).frame+span.at(-1).frames-span[0].frame-span.reduce((n,x)=>n+x.frames,0);
        return {missing,rms:Math.sqrt(span.reduce((n,x)=>n+x.power,0)/span.length),
          peak:Math.max(...span.map(x=>x.peak)),silentBlocks:span.filter(x=>x.first<0).length};
      }
      const output={before:level(seam-.05*rate,seam),after:level(seam,seam+.05*rate),
        centered:level(seam-.01*rate,seam+.01*rate)};
      if(!next) return {starts,output};
      const frames=intro.seconds*rate;
      let mismatches=0;
      for(let ch=0;ch<first.b.numberOfChannels;ch++) {
        const a=first.b.getChannelData(ch),b=next.b.getChannelData(ch);
        for(let i=0;i<frames;i++) if(a[i]!==b[i]) mismatches++;
      }
      return {starts,output,compared:frames*first.b.numberOfChannels,mismatches,
        gapFrames:Math.round(next.when*rate)-seam,offsetFrames:Math.round(next.offset*rate)-frames};
    };
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args) {
      if(marks.advance!==undefined) observe(this,args);
      const result=start.apply(this,args);
      if (marks.advance!==undefined) {
        const scheduled=performance.now()+1000*Math.max(0,(args[0]??0)-this.context.currentTime);
        for(const clip of window.__wa2Audio?.state()?.active??[]) {
          if(clip.scheduled && ["se0","se1","voice0"].includes(clip.key)) mark(clip.key,scheduled);
        }
      }
      return result;
    };
    function tick(){
      const state=window.__wa2;
      if(state?.scene==="1002") {
        mark("chapter");
        if(state.idx===8) mark("waitStart");
        if(state.idx===14) mark("waitEnd");
        if(state.idx===16 && document.querySelector(".dialogue-body")?.innerText.trim()) mark("line");
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  },{bandwidth,intro,processor,requestedRate});
  await p.goto(base.href);
  if(worker) await p.waitForFunction(()=>navigator.serviceWorker.controller?.state==="activated");
  // A real final-line save avoids replaying all of 1001. No taps across
  // the scripted fades, chapter logo or eight-second WAIT after entry.
  await beforeStop(p,"1001",-1);
  await p.locator(".dialogue.revealed").waitFor();
  assert.equal(await p.evaluate(()=>window.__wa2.idx),127);
  if(bandwidth) await cdp.send("Network.emulateNetworkConditions",{
    offline:false,latency:140,downloadThroughput:bandwidth,uploadThroughput:125000,
    connectionType:bandwidth===180000?"cellular3g":"cellular4g",
  });
  await p.evaluate(()=>window.waitMarks.advance=Math.round(performance.now()));
  if(mobile) await p.touchscreen.tap(180,150);
  else await p.keyboard.press("Space");
  try {
    await p.waitForFunction(()=>window.measuredMusic && ["waitStart","waitEnd","line","actorVisible","fullVisible",
      "se0","se1","voice0","bgm"].every(key=>window.waitMarks[key]!==undefined));
  } finally {
    const info=await p.evaluate(()=>{
      const marks=window.waitMarks;
      const origin=marks.waitEnd??marks.advance;
      const transfers=performance.getEntriesByType("resource").filter(r=>
        /\/(?:1002\.(?:txt|json)|(?:b100101|b100401|tak001111)\.(?:png|webp)|bgm00004\.ogg|se0(?:0749|1051|0569)[.-]|[vp]00000[.-])/.test(r.name))
        .map(r=>({path:new URL(r.name).pathname,start:Math.round(r.startTime-origin),
          end:Math.round(r.responseEnd-origin),bytes:r.encodedBodySize}));
      return {build:document.querySelector('meta[name="wa2-build"]')?.content,
        controlled:!!navigator.serviceWorker?.controller,network:navigator.connection?.effectiveType,
        waitMs:marks.waitEnd-marks.waitStart,relativeTo:marks.waitEnd?"WAIT end":"advance",
        ms:Object.fromEntries(Object.entries(marks).map(([k,v])=>[k,v-origin])),music:window.musicSummary(),transfers};
    });
    console.log(JSON.stringify({host:base.host,viewport,bandwidth,latency:bandwidth?140:null,musicRequests,...info},null,2));
    assert.deepEqual([...foreign],[],"Unexpected off-origin traffic");
    assert.deepEqual(errors,[]);
    assert.equal(info.controlled,worker);
    assert.equal(musicRequests.page,1,"Duplicate or missing BGM request");
    assert(musicRequests.worker<=1,"Duplicate BGM download by worker");
    const files=info.transfers.filter(x=>x.path.endsWith("/bgm00004.ogg"));
    assert.deepEqual(files.map(x=>x.bytes),[intro.bytes],"Expected one complete intro download");
    const {starts,output,gapFrames,offsetFrames,mismatches}=info.music;
    const prefix=starts[0].bytes<intro.bytes;
    if(requestedRate) assert.equal(starts[0].rate,Number(requestedRate));
    if(flag("verify-prefix")) assert(prefix,"Expected early music playback");
    assert.equal(starts.length,prefix?2:1);
    assert.equal(starts.at(-1).bytes,intro.bytes);
    assert.equal(starts[0].offset,0);
    assert(starts.every(s=>!s.loop && s.channels===2 && s.rate===starts[0].rate));
    if(prefix) {
      assert.equal(starts[0].bytes,intro.prefixBytes);
      assert.equal(starts[0].duration,intro.seconds);
      assert.equal(gapFrames,0);
      assert.equal(offsetFrames,0);
      assert.equal(mismatches,0);
      assert(starts[1].queued<starts[1].when,"Full intro arrived too late");
      assert(info.ms.bgmOutput<files[0].end,"No output before EOF");
    }
    assert(Number.isFinite(info.ms.bgmOutput),"No BGM signal");
    for(const level of Object.values(output))
      assert(level?.rms>0 && !level.silentBlocks && !level.missing,"Missing or silent output at handoff");
  }
  assert.deepEqual(await p.evaluate(()=>[window.__wa2.scene,window.__wa2.idx]),["1002",16]);
} finally {await browser.close();}
