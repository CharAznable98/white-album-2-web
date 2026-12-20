// Fresh mobile Chrome, same-origin only, no service worker. Run one profile:
// BASE=https://white-album-2-web.pages.dev/ node tools/measure_opening_mix.mjs --slow
// --slow (default) 180 kB/s, --limited 500 kB/s. Both add 140 ms latency.
// --cancel-early exits to title 350 ms after PC15 while downloads are active.
// --continuous additionally fails on scheduling gaps; otherwise report them.
// --verify-preload checks the slow-link wipe and the music handoff.
// --verify-join listens on both sides of every scheduled music splice.
// --unknown throttles from navigation and hides Network Information.
// --next-shot advances into the next snow scene before the effect ends.
// --watch --next-shot plays the entire film and checks both idle transfers.
// Times in ms from New Game. start = first Web Audio schedule, signal =
// first > -120 dBFS after clip gain, pcmMs = leading silence in the asset.
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {chromium} from "playwright-core";

const base=new URL(process.env.BASE??"http://localhost:4174/");
const flag=name=>process.argv.includes("--"+name);
assert(!(flag("slow") && flag("limited")));
const bandwidth=flag("limited")?500000:Number(process.env.SLOW_KB_S??180)*1000,early=flag("cancel-early");
assert(Number.isSafeInteger(bandwidth) && bandwidth>0);
const join=flag("verify-join");
const next=flag("next-shot");
const watch=flag("watch");
assert(!watch || next && !early && !join && !flag("verify-preload"),
  "Use --watch --next-shot without the skip-specific checks");
assert(!(early && next));
assert(!(early && join));
const chrome=process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome","/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync);
const song=readFileSync(new URL("../public/assets/audio/bgm/root/bgm00012.ogg",import.meta.url));
const targets=["se00569","se00568","bgm00012"];
const browser=await chromium.launch({executablePath:chrome,args:["--mute-audio"]});
try {
  const ctx=await browser.newContext({viewport:{width:390,height:844},locale:"zh-CN",
    hasTouch:true,isMobile:true,serviceWorkers:"block",reducedMotion:"no-preference"});
  const p=await ctx.newPage(),errors=[],requests=[];
  p.setDefaultTimeout(80000);
  const cdp=await ctx.newCDPSession(p);
  await cdp.send("Network.enable");
  await cdp.send("Network.setBlockedURLs",{
    urlPatterns:[{urlPattern:base.origin+"/*",block:false}],urls:["http://*","https://*"],
  });
  p.on("pageerror",e=>errors.push(e.message));
  ctx.on("request",req=>{
    const url=new URL(req.url());
    if(!/^https?:$/.test(url.protocol)) return;
    if(url.origin!==base.origin) errors.push("Off-origin request "+url.origin);
    const id=/\/(se0056[89]|bgm0001[23]|b106010|f0000|f0070)[.-]/.exec(url.pathname)?.[1];
    if(!id) return;
    const row={id,path:url.pathname,preview:url.pathname.includes("-previews/")};
    requests.push(row);
    req.response().then(r=>{row.status=r?.status()});
  });
  ctx.on("requestfailed",req=>{
    const row=requests.find(r=>r.path===new URL(req.url()).pathname);
    if(row) row.failed=req.failure()?.errorText;
  });
  const unknown=flag("unknown");
  await p.addInitScript(({bandwidth,serial,targets,join,unknown})=>{
    Object.defineProperty(navigator,"connection",{value:unknown?undefined:Object.assign(new EventTarget(),
      {type:"cellular",effectiveType:bandwidth<500000?"3g":"4g",saveData:false})});
    const marks=window.times={},tracks=window.tracks=Object.fromEntries(targets.map(k=>[k,{parts:[]}]));
    function mark(key,ms=performance.now()) {marks[key]??=ms}
    addEventListener("click",e=>{
      if(e.target.closest('[aria-label="新游戏"]')) mark("start");
      if(e.target.closest("button")?.innerText==="回到标题") mark("exit");
    },true);
    addEventListener("playing",e=>{if(e.target instanceof HTMLVideoElement) mark("playing")},true);
    addEventListener("waiting",e=>{
      if(e.target instanceof HTMLVideoElement && marks.playing && !marks.ended) mark("stall");
    },true);
    addEventListener("ended",e=>{
      if(e.target instanceof HTMLVideoElement) {mark("ended");window.played=e.target.currentTime}
    },true);
    addEventListener("keydown",e=>{
      if(e.code!=="Escape") return;
      const video=document.querySelector(".videohole video");
      if(video) {mark("skip");window.played=video.currentTime}
    },true);
    addEventListener("pointerup",()=>{
      const idx=window.__wa2?.idx;
      if(idx===4) mark("advance");
      if(idx===12) mark("songTap");
      if(idx===15) mark("wipeTap");
    },true);
    const draw=CanvasRenderingContext2D.prototype.drawImage;
    const full=new WeakSet(),middle=new WeakSet(),second=new WeakSet();
    CanvasRenderingContext2D.prototype.drawImage=function(image,...args) {
      const result=draw.call(this,image,...args);
      if(!marks.start || this.globalAlpha===0) return result;
      if(/\/b102210\.webp/.test(image.src??"") && image.naturalWidth===1280 || second.has(image)) {
        second.add(this.canvas);
        if(this.canvas.isConnected && this.canvas.closest(".stage")) mark("second");
      }
      if (marks.visible) return result;
      if(/\/b106010\.avif/.test(image.src??"") && image.naturalWidth===1280 || middle.has(image)) {
        middle.add(this.canvas);
        if(this.canvas.isConnected && this.canvas.closest(".stage")) mark("middle");
      }
      const original=/\/b106010\.(?:png|webp)/.test(image.src??"") && !image.src.includes("save-previews");
      if(original) mark("full");
      if(original || full.has(image)) {
        full.add(this.canvas);
        if(this.canvas.isConnected && this.canvas.closest(".stage")) mark("visible");
      }
      return result;
    };
    function tick(){
      const pc=window.__wa2?.idx;
      if(window.__wa2?.scene==="1001") {
        if(pc===4) mark("wait");
        if(pc===9) mark("firstFade");
        if(pc===12 && document.querySelector(".dialogue-body")?.innerText.trim()) mark("line");
        if(pc===12 && document.querySelector(".dialogue.revealed")) mark("revealed");
        if(pc===15) mark("pc15");
        if(pc===17) mark("wipe");
        if(pc===21) mark("afterWipe");
        if(pc===23 && document.querySelector(".dialogue-body")?.innerText.trim()) mark("pc23");
      }
      if(!marks.exit) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
    // Each isolated clip has its own gain before it reaches the shared SE
    // or music bus. Tap there; listening to the mix would count other clips.
    function meterModule(){
      registerProcessor("join",class extends AudioWorkletProcessor {
        constructor(options){
          super();
          this.frame=options.processorOptions.frame;
          this.before=this.after=0;
        }
        process([channels]){
          const delta=currentFrame-this.frame;
          if(delta < -512) return true;
          for(const ch of channels) {
            for(let i=0;i<ch.length;i++) {
              const pos=delta+i;
              if(pos>=-128 && pos<0) this.before=Math.max(this.before,Math.abs(ch[i]));
              if(pos>=0 && pos<128) this.after=Math.max(this.after,Math.abs(ch[i]));
            }
          }
          if(delta<128) return true;
          this.port.postMessage([this.before,this.after]);
          return false;
        }
      });
      registerProcessor("onset",class extends AudioWorkletProcessor {
        process([channels]){
          if(this.done) return false;
          let first=Infinity;
          for(const ch of channels) {
            for(let i=0;i<ch.length;i++) {
              if(Math.abs(ch[i])>1e-6) {first=Math.min(first,i);break}
            }
          }
          if(!Number.isFinite(first)) return true;
          this.done=true;
          this.port.postMessage(currentFrame+first);
          return false;
        }
      });
    }
    const gains=new WeakMap(),ready=new WeakSet(),music=new WeakSet(),sources=new WeakMap();
    const connect=AudioNode.prototype.connect;
    AudioNode.prototype.connect=function(target,...args) {
      const result=connect.call(this,target,...args);
      gains.set(this,target);
      const ctx=this.context;
      if(ctx instanceof AudioContext && target===ctx.destination && !ready.has(ctx)) {
        ready.add(ctx);
        const url=URL.createObjectURL(new Blob(["("+meterModule.toString()+")()"],{type:"text/javascript"}));
        ctx.audioWorklet.addModule(url).finally(()=>URL.revokeObjectURL(url));
      }
      return result;
    };
    const decode=AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData=function(raw,...args) {
      const isMusic=raw.byteLength>=27 && new DataView(raw).getUint32(14,true)===serial;
      const result=decode.call(this,raw,...args);
      if(isMusic) result.then(b=>music.add(b),()=>{});
      return result;
    };
    function record(source,[when=0,offset=0,duration]) {
      const ctx=source.context,b=source.buffer;
      if(!(ctx instanceof AudioContext) || !(marks.skip || marks.ended) || !b) return;
      const id=music.has(b)?"bgm00012":b.numberOfChannels===1?"se00569":"se00568";
      if(!music.has(b) && (b.sampleRate!==48000 || !window.__wa2Audio?.state()?.active.some(c=>
        c.scheduled && c.url.endsWith("/"+id+".ogg")))) return;
      if(id==="se00568" && b.length!==682666 && duration!==.5) return;
      if(id==="se00569" && b.length!==373175 && duration!==.5) return;
      const track=tracks[id],rate=ctx.sampleRate,epoch=performance.now()-1000*ctx.currentTime;
      const length=duration??(b.duration-offset);
      const part={when,offset,length,whole:duration===undefined,loop:source.loop,queued:performance.now()};
      sources.set(source,part);
      track.parts.push(part);
      source.addEventListener("ended",()=>part.ended=performance.now(),{once:true});
      if(track.parts.length===1) {
        track.rate=rate;
        track.start=epoch+when*1000;
        const meter=new AudioWorkletNode(ctx,"onset",{numberOfOutputs:0});
        meter.port.onmessage=({data})=>track.signal??=epoch+1000*data/rate;
        connect.call(gains.get(source),meter);
      }
      if(join && id==="bgm00012" && !part.whole) {
        const seam=new AudioWorkletNode(ctx,"join",{numberOfOutputs:0,
          processorOptions:{frame:Math.round((when+length)*rate)}});
        seam.port.onmessage=({data})=>part.peaks=data;
        connect.call(gains.get(source),seam);
      }
      // Distinguish authored leading silence from waiting for the next source.
      if(track.pcmMs===undefined) {
        const from=Math.round(offset*b.sampleRate),to=Math.min(b.length,from+Math.round(length*b.sampleRate));
        let at=to;
        for(let ch=0;ch<b.numberOfChannels;ch++) {
          const samples=b.getChannelData(ch);
          for(let i=from;i<at;i++) if(Math.abs(samples[i])>1e-6) {at=i;break}
        }
        if(at<to) track.pcmMs=(track.played??0)+(at-from)*1000/b.sampleRate;
      }
      track.played=(track.played??0)+1000*length;
    }
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args){
      record(this,args);
      return start.apply(this,args);
    };
    const stop=AudioBufferSourceNode.prototype.stop;
    AudioBufferSourceNode.prototype.stop=function(...args){
      const part=sources.get(this);
      if(part && marks.exit) part.stopped=true;
      return stop.apply(this,args);
    };
  },{bandwidth,serial:song.readUInt32LE(14),targets,join,unknown});
  const throttle=()=>cdp.send("Network.emulateNetworkConditions",{offline:false,latency:140,
    downloadThroughput:bandwidth,uploadThroughput:125000,connectionType:bandwidth<500000?"cellular3g":"cellular4g"});
  if(unknown) await throttle();
  await p.goto(base.href,{waitUntil:"domcontentloaded"});
  const button=p.getByRole("button",{name:"新游戏",exact:true});
  await button.waitFor();
  if(!unknown) await throttle();
  const tap=()=>p.touchscreen.tap(180,150);
  try {
    await button.tap();
    await p.waitForFunction(()=>window.times.wait);
    if (!flag("wait-opening")) {
      await p.waitForTimeout(350);
      await tap();
    }
    await p.waitForFunction(()=>window.times.playing && document.querySelector(".videohole video")?.currentTime>=.36);
    if (watch) await p.waitForFunction(()=>window.times.ended);
    else await p.keyboard.press("Escape");
    await p.waitForFunction(()=>window.times.revealed);
    await p.waitForTimeout(350);
    await tap();
    await p.waitForFunction(()=>window.times.pc15);
    if(next) {
      await p.waitForFunction(()=>window.__wa2?.idx===15 && document.querySelector(".dialogue.revealed"));
      await p.waitForTimeout(Number(process.env.READ_MS??1200));
      await tap();
      await p.waitForFunction(()=>window.times.pc23);
    }
    if(early) await p.waitForTimeout(350);
    else await p.waitForFunction(next=>Object.values(window.tracks).every(t=>t.signal && t.parts.at(-1)?.whole)
      && window.tracks.se00568.parts.at(-1).ended && (next?window.times.second:window.times.visible),next);
    if(join) await p.waitForFunction(()=>window.tracks.bgm00012.parts.every(t=>t.whole || t.peaks));
    await p.keyboard.press("Escape");
    await p.getByRole("button",{name:"回到标题",exact:true}).tap();
    await p.locator(".title-item").first().waitFor();
    await p.waitForFunction(()=>Object.values(window.tracks).every(t=>t.parts.every(s=>s.ended)));
    await p.waitForTimeout(600);
  } finally {
    const data=await p.evaluate(()=>{
      const {start}=window.times;
      const rel=t=>Math.round(t-start);
      const ms=Object.fromEntries(Object.entries(window.times).map(([key,t])=>[key,rel(t)]));
      const audio={};
      for(const [id,t] of Object.entries(window.tracks)) {
        const parts=t.parts,gaps=[];
        for(let i=1;i<parts.length;i++) {
          const prev=parts[i-1],next=parts[i];
          const frames=Math.round((next.when-prev.when-prev.length)*t.rate);
          if(frames) gaps.push({part:i,frames});
        }
        const tail=parts.at(-1);
        const cuts=id==="bgm00012" ? parts.map(({offset,length,whole,peaks})=>({offset,length,whole,peaks})) : undefined;
        audio[id]={count:parts.length,rate:t.rate,cuts,start:t.start && rel(t.start),signal:t.signal && rel(t.signal),
          pcmMs:t.pcmMs,signalDelay:t.signal && Math.round(t.signal-t.start),
          gapMs:t.rate && gaps.reduce((n,g)=>n+Math.max(g.frames,0),0)*1000/t.rate,gaps,
          full:tail?.whole,offset:tail?.offset,loop:tail?.loop,ended:tail?.ended && rel(tail.ended),
          cancelled:parts.filter(s=>s.stopped).length,
          late:parts.filter(s=>s.queued>window.times.exit).length,active:parts.filter(s=>!s.ended).length};
      }
      const resources=performance.getEntriesByType("resource").filter(r=>/\/(?:se0056[89]|bgm0001[23]|b106010|b102210|f0000|f0070)[.-]/.test(r.name))
        .map(r=>({path:new URL(r.name).pathname,start:rel(r.startTime),first:rel(r.responseStart),end:rel(r.responseEnd),bytes:r.encodedBodySize}));
      return {build:document.querySelector('meta[name="wa2-build"]')?.content,played:window.played,ms,audio,resources};
    });
    console.log(JSON.stringify({host:base.host,bandwidth,early,unknown,...data,requests,errors},null,2));
    assert.deepEqual(errors,[]);
    assert(data.played>=.36 && (flag("wait-opening") ? data.ms.playing-data.ms.wait>=1950 : data.ms.advance<data.ms.playing));
    assert(data.ms.line && data.ms.pc15 && data.ms.exit);
    const firstDuration=data.ms.line-data.ms.firstFade;
    assert(firstDuration>=1900 && firstDuration<=2450,
      "First 120-frame fade must run concurrently with artwork: "+firstDuration);
    assert((flag("wait-opening") || data.ms.advance-data.ms.wait>=349) && data.ms.songTap-data.ms.revealed>=349);
    assert(data.audio.se00569.cancelled>0,"The ambient loop was not stopped at exit");
    if(join) {
      const cuts=data.audio.bgm00012.cuts;
      assert(cuts.length>=2,"Missing verified music intro");
      for (const cut of cuts.slice(0,-1))
        assert(cut.peaks?.every(n=>n>1e-6),"Silent audio at the music splice");
    }
    const paced=flag("verify-preload") && bandwidth<500000;
    if (watch) {
      assert(data.played>=51 && !data.ms.skip && !data.ms.stall,"Film did not finish continuously");
      const mask=data.resources.filter(r=>r.path.endsWith("/f0070.webp"));
      const intro=data.resources.find(r=>r.path.includes("bgm00012."));
      const effect=data.resources.find(r=>r.path.includes("/se00568-"));
      assert.equal(mask.length,1);
      assert(effect.end<=mask[0].start+5 && mask[0].end<=intro.start+5 && intro.end<data.ms.ended,
        "Idle downloads must follow both effects and finish before the movie ends");
      assert.equal(data.audio.bgm00012.count,1,"The warm song must use the whole buffer");
      assert(data.audio.bgm00012.signal>=data.ms.songTap && data.audio.bgm00012.signal-data.ms.songTap<600,
        "Music did not follow the script cue");
      assert(data.ms.visible<=data.ms.line);
      if (flag("verify-film-plate")) {
        const original=data.resources.filter(r=>r.path.includes("/bgs/bak/b102210."));
        assert.equal(original.length,1);
        assert(original[0].start>=intro.end-5 && original[0].end<data.ms.ended);
        assert(data.ms.second<=data.ms.pc23,"Full artwork was late despite idle movie time");
        assert(!data.resources.some(r=>r.path.endsWith("/b102210.avif")));
      }
    }
    if(flag("verify-middle")) {
      assert(data.ms.middle<=data.ms.line || data.ms.visible<=data.ms.line,"Missing native-width opening shot");
      assert(!requests.some(r=>r.path.includes("/save-previews/")),"Thumbnail used for movie handoff");
      if (!early && !next) assert(data.resources.find(r=>r.path.includes("/bgs/bak/b106010."))?.start>=data.ms.skip,
        "Full background competed with opening movie");
      if (!early && paced) {
        const effect=data.resources.find(r=>r.path.includes("/se00568-"));
        const plate=data.resources.find(r=>r.path.includes(next?"/bgs/bak/b102210.":"/bgs/bak/b106010."));
        assert(plate.start>=effect.end,"Lossless transfer competed with the streaming effect");
        if (next) {
          const masks=data.resources.filter(r=>r.path.endsWith("/f0070.webp"));
          assert.equal(masks.length,1,"The stage must adopt an in-flight wipe");
          const duration=data.ms.afterWipe-data.ms.wipe;
          assert(duration>=1900 && duration<=2450,
            "Second 120-frame wipe must run concurrently with its mask: "+duration);
          if (flag("verify-wipe")) {
            const second=data.resources.find(r=>r.path.includes("/se00568-"));
            assert(masks[0].start>=data.audio.se00569.start-50,"Wipe competed with initial ambience");
            if (flag("staggered")) {
              const lead=second.start-masks[0].start;
              assert(lead>=1350 && lead<=1650,"No protected interval before the one-shot");
            } else assert(masks[0].start>=second.start-5,"Unexpected staggered wipe");
            assert(masks[0].start<data.ms.wipeTap,"Wipe did not use reading time");
          }
          const preview=data.resources.filter(r=>r.path.endsWith("/b102210.avif"));
          assert.equal(preview.length,1);
          assert(preview[0].end<data.ms.pc23,"Second preview did not finish during the fade");
        }
      }
    }
    if(paced) {
      const cue=data.resources.find(r=>r.path.includes("/se00568-"));
      // The device schedules each source 25 ms before its first sample.
      assert(cue && cue.start>=data.audio.se00569.start-50 && cue.start<data.ms.line,
        "One-shot should use the remaining wipe after ambient scheduling");
      if(!early) {
        const intro=data.resources.find(r=>r.path.includes("/bgm00012."));
        assert(intro && intro.start>data.ms.songTap && intro.start<=data.ms.songTap+5350,
          "Intro did not yield to the active effect within its deadline");
      }
    }
    if(!early) assert(next ? data.ms.second : data.ms.visible,"Original plate missing");
    else {
      assert(requests.some(r=>r.failed==="net::ERR_ABORTED"),"Early exit did not abort pending media");
      for(const r of data.resources.filter(r=>!r.bytes))
        assert(requests.some(req=>req.path===r.path && req.failed==="net::ERR_ABORTED"),r.path);
    }
    for(const [id,track] of Object.entries(data.audio)) {
      const deferred=early && bandwidth<500000 && id==="bgm00012" &&
        (paced || !requests.some(r=>r.id===id));
      assert.equal(requests.filter(r=>r.id===id).length,deferred?0:1,id+" request count");
      if(deferred) assert.equal(track.count,0,"Deferred track escaped after exit");
      assert.equal(track.active,0,id+" still playing");
      assert.equal(track.late,0,id+" queued after exit");
      if(track.ended) assert(track.ended-data.ms.exit<350,id+" slow cancellation");
      if(early) continue;
      assert(track.start && track.signal && track.full,id+" missing playback");
      assert.equal(track.loop,id==="se00569");
      if (id==="bgm00012") {
        const offsets=track.cuts.map(part=>part.offset);
        assert(["0","0,8","0,20","0,32","0,8,32","0,20,32"].includes(offsets.join(",")),
          "Unexpected intro offsets: "+offsets);
        for (const [i,part] of track.cuts.slice(0,-1).entries()) {
          assert(!part.whole);
          assert.equal(part.offset+part.length,offsets[i+1],"Duplicate or omitted song samples");
        }
      } else assert.equal(track.offset,(track.count-1)*.5,id+" unexpected tail offset");
      assert.equal(track.cancelled>0,id!=="se00568",id+" wrong cancellation state");
      if(flag("continuous")) assert.deepEqual(track.gaps,[],id+" interrupted");
    }
    const fullCount=requests.filter(r=>r.id==="b106010" && !r.preview).length;
    if ((early || next) && data.ms.middle) {
      if (paced) assert.equal(fullCount,0,"Unused lossless transfer during the opening effect");
      else assert(fullCount<=1,"Repeated lossless transfer");
    } else assert.equal(fullCount,1,"Full plate request count");
    if(!early) assert(data.audio.se00568.ended<data.ms.exit,"One-shot did not end naturally");
  }
} finally {await browser.close();}
