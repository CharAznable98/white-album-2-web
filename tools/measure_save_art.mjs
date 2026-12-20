// BASE=https://white-album-2-web.pages.dev/ node tools/measure_save_art.mjs --verify
// --resume: capture a live quick save after RESUME_MS (default 1750) on PC8 and restore that
// exact nonzero position from the automatic slot in a fresh browser context.
// --resume --loop: from that same save, seek only the BGM to a fixed cue
// in part 1 (LOOP_SECONDS=1.675 or 38.675). SE stays at the real Q cursor.
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {chromium} from "playwright-core";

const base=new URL(process.env.BASE??"http://localhost:4174/");
const verify=process.argv.includes("--verify");
const resume=process.argv.includes("--resume");
const loopTest=process.argv.includes("--loop");
const loopSeconds=Number(process.env.LOOP_SECONDS??1.675);
if(loopTest) assert(resume && [1.675,38.675].includes(loopSeconds),"Use --resume --loop, LOOP_SECONDS=1.675 or 38.675");
const loopCut=loopTest?(loopSeconds<32?32:60):12;
const resumeMs=Number(process.env.RESUME_MS??1750);
if(resume) assert(Number.isInteger(resumeMs) && resumeMs>0 && resumeMs<12000,"Expected 0 < RESUME_MS < 12000");
const viewport={width:390,height:844},bandwidth=180000,latency=140;
// Both prefixes and their complete decodes retain the original Ogg serial.
const songs=["intro","loop"].map((key,i)=>{
  const file="bgm000"+(24+i)+".ogg";
  const ogg=readFileSync(new URL("../public/assets/audio/bgm/ic/"+file,import.meta.url));
  assert.equal(ogg.toString("ascii",0,4),"OggS");
  return {key,file,bytes:ogg.length,serial:ogg.readUInt32LE(14),rate:ogg.readUInt32LE(40),
    frames:Number(ogg.readBigInt64LE(ogg.lastIndexOf("OggS")+6))};
});
function checkPart(key,part,{frames,rate},direct=false){
  assert.equal(part.channels,2,key);
  assert(Math.abs(part.frames-frames*part.hz/rate)<1,key+" incomplete full buffer");
  assert(part.maxGapFrames<1e-3,key+" scheduling gap");
  // A warm unsplit source can start at the saved fractional second instead
  // of the nearest whole PCM sample used by the streaming player.
  const tolerance=direct && part.count===1 ? .50001 : 1e-4;
  assert(Math.abs(part.offsetError)<tolerance,key+" skipped or repeated samples");
  assert.equal(part.earlyStops,0,key+" clipped source");
  assert.equal(part.badSegments,0,key+" invalid segment");
  assert.equal(part.mismatches,0,key+" prefix differs from complete PCM");
  assert(part.clock?.complete>0,key+" missing full-buffer clock");
  assert.equal(part.clock.wrongPart,0,key+" incorrect clock part");
  assert(part.clock.maxErrorFrames<1,key+" clock drifted by one or more samples");
  if(part.count>1) assert(part.clock.early>0,key+" missing prefix clock");
}
const effect={key:"se0",file:"se00307",frames:546859,rate:44100};
const browser=await chromium.launch({args:["--mute-audio"],executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome","/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync)});
const errors=[];
async function fresh(){
  const p=await browser.newPage({viewport,locale:"zh-CN",isMobile:true,hasTouch:true,serviceWorkers:"block"});
  p.setDefaultTimeout(65000);
  p.on("pageerror",e=>errors.push(e.message));
  const cdp=await p.context().newCDPSession(p);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled",{cacheDisabled:true});
  await cdp.send("Network.setBlockedURLs",{
    urlPatterns:[{urlPattern:base.origin+"/*",block:false}],urls:["http://*","https://*"],
  });
  return {p,cdp};
}

try {
  const {p:seed}=await fresh();
  await seed.emulateMedia({reducedMotion:resume?"no-preference":"reduce"});
  await seed.goto(new URL("#scene=1008",base).href);
  await seed.waitForFunction(()=>window.__wa2?.scene==="1008" && window.__wa2.idx===8);
  if(resume) {
    if(await seed.evaluate(()=>window.__wa2Audio.state().ctx==="suspended")) await seed.keyboard.press("Shift");
    await seed.waitForFunction(()=>["bgm","se0"].every(key=>
      window.__wa2Audio.state().active.some(c=>c.key===key && c.scheduled)));
    await seed.waitForTimeout(resumeMs);
    await seed.keyboard.press("q");
    await seed.waitForFunction(()=>localStorage.getItem("wa2.save.quick"));
  }
  const slot=await seed.evaluate(key=>JSON.parse(localStorage.getItem(key)),resume?"wa2.save.quick":"wa2.save.auto");
  assert.equal(slot.scene,"1008");
  assert.equal(slot.idx,8);
  assert(slot.bg==="b102010" || slot.bgStems?.includes("b102010"));
  assert(slot.sound.bgm && slot.sound.se0);
  const original={bgm:slot.sound.bgm.position,se0:slot.sound.se0.position};
  for(const [key,pos] of Object.entries(original)) {
    if(resume) assert(pos.part===0 && pos.seconds>0 && pos.seconds<12,key+" expected a mid-track save");
    else assert.deepEqual(pos,{part:0,seconds:0},key+" expected a fresh start");
  }
  await seed.context().close();
  if(loopTest) slot.sound.bgm.position={part:1,seconds:loopSeconds};
  const positions={bgm:slot.sound.bgm.position,se0:slot.sound.se0.position};

  const {p,cdp}=await fresh();
  await p.addInitScript(({slot,songs,loopCut})=>{
    localStorage.setItem("wa2.save.auto",JSON.stringify(slot));
    Object.defineProperty(navigator,"connection",{value:Object.assign(new EventTarget(),
      {type:"cellular",effectiveType:"3g",saveData:false})});
    const marks=window.marks={},art=window.art={};
    const mark=(key,ms=performance.now())=>marks[key]??=ms;
    addEventListener("click",e=>{
      if(e.target.closest('[aria-label="自动档"]')) mark("click");
    },true);

    // Trace the source through grading and the offscreen stage. The tiny
    // portrait edge-colour sampler must not count as the visible canvas.
    const layers=new WeakMap(),proto=CanvasRenderingContext2D.prototype,draw=proto.drawImage;
    for(const key of ["clearRect","fillRect"]) {
      const clear=proto[key];
      proto[key]=function(x,y,w,h) {
        if(!x && !y && w>=this.canvas.width && h>=this.canvas.height) layers.delete(this.canvas);
        return clear.call(this,x,y,w,h);
      };
    }
    proto.drawImage=function(image,...args) {
      const result=draw.call(this,image,...args);
      if(!this.globalAlpha || !marks.click) return result;
      let layer=layers.get(image);
      if(image.src?.includes("/b102010.")) {
        const path=new URL(image.src).pathname;
        const key=path.includes("/bgs/")?"full":path.includes("/entry-previews/")?"avif":"thumbnail";
        layer={key,path,width:image.naturalWidth,height:image.naturalHeight};
      }
      if(layer) {
        layers.set(this.canvas,layer);
        if(this.canvas.isConnected && this.canvas.matches('.stage > canvas[role="img"]')) {
          mark(layer.key);
          art[layer.key]??=layer;
        }
      }
      return result;
    };

    // Measure the first post-gain sample above -120 dBFS on each isolated
    // channel. Only its frame number leaves the rendering thread.
    function meterModule(){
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
    const gains=new WeakMap(),meters=new Map(),ready=new WeakSet();
    const connect=AudioNode.prototype.connect;
    AudioNode.prototype.connect=function(target,...args) {
      const result=connect.call(this,target,...args);
      if(this instanceof AudioBufferSourceNode) gains.set(this,target);
      if(target===this.context.destination && this.context instanceof AudioContext && !ready.has(this.context)) {
        ready.add(this.context);
        const url=URL.createObjectURL(new Blob(["("+meterModule.toString()+")()"],{type:"text/javascript"}));
        this.context.audioWorklet.addModule(url).finally(()=>URL.revokeObjectURL(url));
      }
      return result;
    };
    const decoded=new WeakMap(),sources=new WeakMap();
    const decode=AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData=function(raw,...args){
      const size=raw.byteLength;
      const song=size>=27 && songs.find(s=>s.serial===new DataView(raw).getUint32(14,true));
      const result=decode.call(this,raw,...args);
      if(song) result.then(b=>decoded.set(b,{key:song.key,full:size===song.bytes}),()=>{});
      return result;
    };
    const groups={intro:[],loop:[],se0:[]},channelGains=new Map();
    function seekFrame(key,hz) {
      const pos=slot.sound[key==="se0"?"se0":"bgm"].position;
      return Math.round(key==="loop" && pos.part===0 ? 0 : pos.seconds*hz);
    }
    function listen(node,key,epoch){
      if(meters.has(key)) return;
      const ctx=node.context;
      const meter=new AudioWorkletNode(ctx,"onset",{numberOfOutputs:0});
      meter.port.onmessage=({data})=>mark(key,epoch+1000*data/ctx.sampleRate);
      connect.call(node,meter);
      meters.set(key,meter);
    }
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args) {
      if(marks.click && this.context instanceof AudioContext) {
        const ctx=this.context,b=this.buffer,[when=0,offset=0,duration]=args;
        const song=decoded.get(b);
        // SE00307 uses 44100 Hz stereo PCM. A half-second source can
        // contain one extra interpolation frame on a 48 kHz output.
        const ambience=b?.numberOfChannels===2 && b.sampleRate===44100 &&
          (b.length===546859 || (duration===0.5 && (b.length===22050 || b.length===22051)));
        const channel=song?"bgm":"se0";
        const active=window.__wa2Audio?.state()?.active.some(c=>
          c.key===channel && c.scheduled && c.url===slot.sound[channel].url);
        if(active && (song || ambience)) {
          const epoch=performance.now()-1000*ctx.currentTime;
          const key=song?.key??"se0",full=song?.full??(b.length===546859);
          const part={b,when,offset,duration,full,loop:this.loop,queued:ctx.currentTime,rate:ctx.sampleRate};
          groups[key].push(part);
          sources.set(this,part);
          mark(channel+"Start",epoch+1000*when);
          const gain=gains.get(this);
          if(!channelGains.has(channel)) channelGains.set(channel,gain);
          if(!gain || channelGains.get(channel)!==gain || gain===channelGains.get(song?"se0":"bgm"))
            throw new Error("Expected separate, stable music and ambience gains");
          listen(gain,channel+"Signal",epoch);
          // A queued source is not proof that its samples ever rendered.
          if(key==="loop") listen(this,"loopSignal",epoch);
          if(full) listen(this,key+"CompleteSignal",epoch);
        }
      }
      return start.apply(this,args);
    };
    // Bracket the real Q key handler on the same rendering quantum. If the
    // audio thread advances in the middle of the snapshot, repeat the key.
    window.watchSave=key=>{
      const first=groups[key][0],channel=key==="intro"?"bgm":"se0";
      if(first.full) return false;
      const ctx=channelGains.get(channel).context,hz=first.b.sampleRate;
      const seek=Math.round(slot.sound[channel].position.seconds*hz);
      let time;
      window.quickCheck=null;
      addEventListener("keydown",()=>{time=ctx.currentTime},{capture:true,once:true});
      addEventListener("keydown",()=>{
        if(time!==ctx.currentTime) return;
        const saved=JSON.parse(localStorage.getItem("wa2.save.quick"));
        const pos=saved?.sound[channel].position;
        window.quickCheck={channel,pc:saved?.idx,part:pos?.part,seconds:pos?.seconds,
          early:time>=first.when && groups[key].every(p=>!p.full || time<p.when),
          errorFrames:(pos?.seconds-(time-first.when))*hz-seek};
      },{once:true});
      return true;
    };
    const stop=AudioBufferSourceNode.prototype.stop;
    AudioBufferSourceNode.prototype.stop=function(when=0){
      const part=sources.get(this);
      if(part) {
        part.stop=when;
        // A nonzero BGM prefix uses an explicit output-frame boundary,
        // avoiding a one-sample duration rounding error in Chromium.
        if(!part.full && part.offset>0 && part.duration===undefined) {
          part.duration=when-part.when;
          part.explicitStop=true;
        }
      }
      return stop.call(this,when);
    };
    // Check the game's save clock against independent Web Audio time while
    // the prefix plays, through the complete buffer and into the loop. SE
    // wraps to sample zero after its first (possibly partial) pass.
    const clocks={};
    window.resetForQuickLoad=()=>{
      // The first run has already been snapshotted by Playwright. Never
      // write the Q checkpoint to localStorage's original automatic slot.
      slot=JSON.parse(localStorage.getItem("wa2.save.quick"));
      for(const parts of Object.values(groups)) parts.length=0;
      for(const key of Object.keys(clocks)) delete clocks[key];
      for(const key of Object.keys(marks)) delete marks[key];
      channelGains.clear();
      meters.clear();
      mark("click");
      return {bgm:slot.sound.bgm.position,se0:slot.sound.se0.position};
    };
    function checkClock(channel,gain) {
      const ctx=gain.context,now=ctx.currentTime,cue=slot.sound[channel];
      const loop=channel==="bgm" && groups.loop[0]?.when<=now;
      const key=channel==="se0"?"se0":loop?"loop":"intro";
      const parts=groups[key],first=parts[0],last=parts.at(-1);
      if(!first || now<first.when) return;
      const actual=window.__wa2Audio.position(channel,cue.url,cue.tail);
      // Read atomically with respect to the audio thread's render quantum.
      if(ctx.currentTime!==now) return;
      const hz=first.b.sampleRate;
      const seek=seekFrame(key,hz);
      const frames=seek+(now-first.when)*hz;
      const expected=key==="se0"?frames%546859:frames;
      const clock=clocks[key]??={early:0,complete:0,maxErrorFrames:0,wrongPart:0};
      if(last.full && now>=last.when) clock.complete++;
      else clock.early++;
      if(actual?.part!==(loop?1:0) || actual.seconds<0 ||
        (key==="se0" && actual.seconds*hz>=546859)) clock.wrongPart++;
      else {
        const error=Math.abs(actual.seconds*hz-expected);
        clock.maxErrorFrames=Math.max(clock.maxErrorFrames,
          key==="se0"?Math.min(error,Math.abs(546859-error)):error);
      }
    }
    window.summary=()=>{
      const audio={};
      for(const [key,parts] of Object.entries(groups)) {
        const full=parts.at(-1);
        if(!full?.full) {audio[key]={count:parts.length};continue}
        const buffer=full.b,hz=buffer.sampleRate;
        const seek=seekFrame(key,hz);
        let compared=0,padding=0,mismatches=0,earlyStops=0,maxGapFrames=0,badSegments=0;
        for(const [i,part] of parts.entries()) {
          const {b,offset,duration,when,rate}=part;
          if(i) {
            const prev=parts[i-1];
            maxGapFrames=Math.max(maxGapFrames,Math.abs(when-prev.when-prev.duration)*rate);
            if(part.queued>=when) badSegments++;
          }
          if(part===full) {
            if(duration!==undefined || part.stop!==undefined || part.loop!==(key!=="intro")) badSegments++;
            break;
          }
          const first=key==="se0"?0:seek;
          if(first && (!part.explicitStop || part.stop!==Math.round((when+(loopCut-offset))*rate)/rate)) badSegments++;
          if(part.full || Math.abs(offset*hz-first)>1e-4 || part.loop || hz!==b.sampleRate ||
              b.numberOfChannels!==buffer.numberOfChannels ||
              Math.abs((offset+duration)*hz-(key==="se0"?hz/2:hz*loopCut))>1e-4 ||
              offset+duration>b.duration) badSegments++;
          if(part.stop!==undefined && part.stop<when+duration-1e-7) earlyStops++;
          const n=Math.round(duration*hz);
          const extra=key==="se0" && hz<rate ? 1 : 0;
          if(key==="se0" && b.length!==n+extra) badSegments++;
          for(let c=0;c<b.numberOfChannels;c++) {
            const a=b.getChannelData(c),ref=buffer.getChannelData(c);
            for(let j=0;j<n+extra;j++) if(a[first+j]!==ref[seek+compared+j]) mismatches++;
          }
          compared+=n;
          padding+=extra;
        }
        audio[key]={count:parts.length,hz,frames:buffer.length,channels:buffer.numberOfChannels,clock:clocks[key],
          seekFrame:seek,firstOffset:parts[0].offset,fullOffset:full.offset,
          comparedFrames:compared,padding,mismatches,maxGapFrames,
          offsetError:full.offset*hz-seek-compared,
          badSegments,earlyStops};
      }
      const intro=groups.intro.at(-1),loop=groups.loop[0];
      if(intro?.full && loop) {
        audio.loop.joinFrames=(loop.when-intro.when-intro.b.duration+intro.offset)*intro.rate;
        audio.loop.marginMs=(loop.when-loop.queued)*1000;
      }
      return audio;
    };
    function tick(){
      for(const [channel,gain] of channelGains) checkClock(channel,gain);
      const current=window.__wa2;
      if(current?.scene==="1008" && current.idx===8) {
        mark("pc8");
        const text=document.querySelector(".dialogue-body");
        if(text?.innerText.trim() && text.checkVisibility({opacityProperty:true,visibilityProperty:true})) mark("line");
        if(document.querySelector(".dialogue.revealed")) mark("revealed");
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  },{slot,songs,loopCut});
  const traffic=new Map();
  cdp.on("Network.requestWillBeSent",e=>{
    const url=new URL(e.request.url);
    if(!/^https?:$/.test(url.protocol)) return;
    if(url.origin!==base.origin) errors.push("Off-origin request "+url.origin);
    traffic.set(e.requestId,{path:url.pathname,at:e.wallTime*1000,clock:e.timestamp,bytes:0});
  });
  cdp.on("Network.responseReceived",e=>{
    const row=traffic.get(e.requestId);
    if(row) {row.status=e.response.status;row.cached=e.response.fromDiskCache}
  });
  cdp.on("Network.dataReceived",e=>{
    const row=traffic.get(e.requestId);
    if(row) row.bytes+=e.dataLength;
  });
  for(const event of ["loadingFinished","loadingFailed"]) cdp.on("Network."+event,e=>{
    const row=traffic.get(e.requestId);
    if(!row) return;
    row.end=row.at+(e.timestamp-row.clock)*1000;
    if(e.errorText) row.error=e.errorText;
  });
  // Apply limits to the game restore, not to the initial HTML download.
  await p.goto(base.href,{waitUntil:"networkidle"});
  assert(![...traffic.values()].some(r=>/\/(?:1008|b102010)\./.test(r.path)),"Scene already warm at title");
  traffic.clear();
  await cdp.send("Network.emulateNetworkConditions",{offline:false,latency,
    downloadThroughput:bandwidth,uploadThroughput:125000,connectionType:"cellular3g"});
  await p.getByRole("button",{name:"自动档",exact:true}).tap();
  const saves=[];
  try {
    if(resume && !loopTest) for(const key of ["intro","se0"]) {
      const signal=key==="intro"?"bgmSignal":"se0Signal";
      await p.waitForFunction(k=>performance.now()>window.marks[k]+175,signal);
      for(let i=0;i<4;i++) {
        if(!await p.evaluate(k=>window.watchSave(k),key)) break;
        await p.keyboard.press("q");
        const save=await p.evaluate(()=>window.quickCheck);
        if(save) {saves.push(save);break}
      }
    }
    await p.waitForFunction(loop=>["line","revealed","full","bgmSignal","se0Signal",
      "loopSignal","loopCompleteSignal","se0CompleteSignal"].every(k=>window.marks[k]) &&
      (loop || window.marks.introCompleteSignal) &&
      performance.now()>window.marks.loopCompleteSignal+250,loopTest);
  } finally {
    const {zero,ms,art,build,pc,audio}=await p.evaluate(()=>{
      const {click}=window.marks;
      return {zero:performance.timeOrigin+click,art:window.art,pc:window.__wa2?.idx,audio:window.summary(),
        build:document.querySelector('meta[name="wa2-build"]')?.content,
        ms:Object.fromEntries(Object.entries(window.marks).map(([k,v])=>[k,Math.round(v-click)]))};
    });
    const requests=[...traffic.values()].map(({at,clock,end,...r})=>({...r,
      start:Math.round(at-zero),end:end && Math.round(end-zero)}));
    const firstArt=Math.min(...Object.keys(art).map(k=>ms[k]));
    console.log(JSON.stringify({host:base.host,build,viewport,bandwidth,latency,pc,resume,
      loopCue:loopTest?{original:original.bgm,seconds:loopSeconds,loopCut}:undefined,
      resumeMs:resume?resumeMs:undefined,positions,saves,ms,art,audio,
      artMinusLine:firstArt-ms.line,requests,errors},null,2));
    assert.deepEqual(errors,[]);
    assert.equal(pc,8);
    if(loopTest) {
      assert.equal(audio.intro.count,0,"Unexpected intro during loop seek");
      assert(!requests.some(r=>r.path.includes("/"+songs[0].file)),"Intro fetched during loop seek");
    }
    if(verify) {
      assert(["avif","full"].some(k=>Math.abs(ms[k]-ms.line)<=100),"No sharp plate within 100ms of text");
      assert(!requests.some(r=>r.path.includes("/save-previews/")),"Unexpected thumbnail transfer");
      assert.equal(requests.filter(r=>r.path.includes("/bgs/") && r.path.includes("/b102010.")).length,1);
      assert.equal(requests.filter(r=>r.path.includes("/entry-previews/") && r.path.includes("/b102010.")).length,
        art.avif?1:0);
      for(const image of [art.avif,art.full].filter(Boolean)) assert.deepEqual([image.width,image.height],[1280,720]);
      assert(art.full && ms.full>=(ms.avif??0),"Lossless plate was never presented");
      assert(ms.bgmSignal<(loopTest?(loopCut===32?14000:21000):6500),"BGM started late");
      assert(ms.se0Signal<(loopTest?20000:14000),"Ambience started late");
      for(const spec of [...songs.slice(loopTest?1:0),effect]) {
        const {key,file}=spec;
        const part=audio[key];
        assert.equal(requests.filter(r=>r.path.includes("/"+file)).length,1,key+" transfer count");
        checkPart(key,part,spec);
        if(resume && (loopTest || key!=="loop")) assert(part.comparedFrames>0,key+" missing resumed prefix");
      }
      if(!loopTest) assert(Math.abs(audio.loop.joinFrames)<1e-3 && audio.loop.marginMs>0,"BGM intro/loop handoff gap");
      if(audio.loop.count>1) assert(ms.loopSignal<ms.loopCompleteSignal,"Loop prefix produced no separate signal");
      if(resume && !loopTest) {
        assert.deepEqual(saves.map(s=>s.channel),["bgm","se0"],"Missing real Q during early playback");
        for(const save of saves) {
          assert(save.early && save.pc===8 && save.part===0,"Q did not save the playing prefix");
          assert(Math.abs(save.errorFrames)<1,save.channel+" quick save drifted by one or more samples");
        }
      }
    }
  }
  if(saves.length===2) {
    // Exercise a real warm restore after the cold run, never replace its
    // original automatic slot or use the Q snapshots as cold expectations.
    const target=await p.evaluate(()=>window.resetForQuickLoad());
    assert.equal(target.se0.seconds,saves.at(-1).seconds);
    await p.keyboard.press("l");
    await p.waitForFunction(()=>window.marks.bgmSignal && window.marks.se0Signal &&
      performance.now()>Math.max(window.marks.introCompleteSignal,window.marks.se0CompleteSignal)+250);
    const replay=await p.evaluate(()=>{
      const {intro,se0}=window.summary();
      return {pc:window.__wa2?.idx,bgm:intro,se0};
    });
    console.log(JSON.stringify({target,replay},null,2));
    assert.deepEqual(errors,[]);
    assert.equal(replay.pc,8);
    for(const key of ["bgm","se0"]) {
      assert(target[key].part===0 && target[key].seconds>0,key+" missing quick reload source");
      checkPart(key,replay[key],key==="bgm"?songs[0]:effect,true);
    }
  }
} finally {await browser.close();}
