/** Offline Web Audio experiment. Compare fractional-rate playback with one
 * unbroken source, including the offset where the full clip takes over.
 * No dev server, sound output or built assets are used. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { chromium, firefox, webkit } from "playwright-core";
const playback=stripTypeScriptTypes(readFileSync(new URL("../src/engine/streamPlayback.ts",import.meta.url),"utf8"));

const inputs = new Map([307,1130,1131,568,569].map(id=>{
  const name="se"+String(id).padStart(5,"0")+".ogg";
  const bytes=readFileSync(new URL("../public/assets/audio/se/root/"+name,import.meta.url));
  assert.equal(bytes.toString("ascii",0,4),"RIFF");
  assert.equal(bytes.toString("ascii",8,16),"WAVEfmt ");
  assert.equal(bytes.readUInt16LE(20),1);
  assert.equal(bytes.readUInt16LE(22),id===569?1:2);
  assert.equal(bytes.readUInt32LE(24),[307,1130].includes(id)?44100:48000);
  assert.equal(bytes.readUInt16LE(34),16);
  assert.equal(bytes.toString("ascii",36,40),"data");
  return ["/"+name,bytes];
}));

async function compare(path) {
  const {assembleEffect,testUpsampling}=await import("/streamPlayback.js");
  const raw=await (await fetch(path)).arrayBuffer();
  const view=new DataView(raw);
  const channels=view.getUint16(22,true), hz=view.getUint32(24,true);
  const frames=view.getUint32(40,true)/(channels*2);
  const chunk=hz/2;
  const offline=typeof OfflineAudioContext==="function";
  // Replace only the network and decoder. Feed native PCM to the same
  // assembler as the player, including the shorter or merged last block.
  const blocks=[],data=[];
  for(let i=0;i<frames;) {
    const n=frames-i<chunk*1.5 ? frames-i : chunk;
    data.push(new Int16Array(raw,44+i*channels*2,n*channels));
    blocks.push([n*channels*2,n]);
    i+=n;
  }
  const spec={channels,rate:hz,frames,blocks};
  const offsets=[0,1/hz,12345/hz,(chunk-.51)/hz,(chunk+.51)/hz,2.640317,3.95123];
  const stats=[];
  for(const rate of [48000,44100]) {
    const early=await testUpsampling(hz,rate);
    // Some WebKit builds expose no Web Audio. Still check all original
    // samples on those builds, but never report that as a rendered seam.
    const factory=offline ? new OfflineAudioContext(channels,1,rate) : {
      sampleRate:rate,createBuffer(count,length,hz) {
        const planes=Array.from({length:count},()=>new Float32Array(length));
        return {length,duration:length/hz,sampleRate:hz,getChannelData:c=>planes[c]};
      }
    };
    // Reference PCM comes straight from the WAVE, not the stream's tail.
    const original=factory.createBuffer(channels,frames,hz);
    for(let c=0;c<channels;c++){
      const dst=original.getChannelData(c);
      for(let i=0;i<frames;i++) dst[i]=view.getInt16(44+(i*channels+c)*2,true)/32768;
    }
    // A common output-frame grid for all starts, deliberately off the
    // 128-sample render quantum. Accumulate time in source frames.
    const base=Math.ceil(.027123*rate)/rate;
    let max=0, seam=0, rms=0, windows=0, segments=0, rejectedPeak=0;
    for(const offset of offsets) {
      const seek=Math.round(offset*hz);
      const parts=[];
      const stream={complete:new Promise(()=>{}),arrivals:blocks.map((_,i)=>i*4),
        async *decode(){yield* data;}};
      // The production upsampling probe is asynchronous. A transfer which
      // beat that first probe legitimately falls back to the full buffer.
      const deadline=performance.now()+3000;
      let full;
      do {
        full=await assembleEffect(factory,null,spec,stream,new AbortController().signal,
          part=>parts.push(part),false,offset);
        if (!early || parts.length) break;
        await new Promise(resolve=>setTimeout(resolve,25));
      } while (performance.now()<deadline);
      const expected=early ? Math.floor((frames-blocks.at(-1)[1]-seek-Number(rate>hz))/chunk) : 0;
      if (parts.length!==expected) throw Error(JSON.stringify({path,rate,seek,expected,actual:parts.length}));
      segments+=parts.length;
      const check=(buffer,start,count)=>{
        if(buffer.length!==count || buffer.sampleRate!==hz) throw Error("Wrong segment length or PCM rate");
        for(let c=0;c<channels;c++) {
          const a=buffer.getChannelData(c),b=original.getChannelData(c);
          for(let i=0;i<count;i++) if(a[i]!==b[start+i])
            throw Error(JSON.stringify({path,rate,seek,start,c,i}));
        }
      };
      parts.forEach((part,n)=>check(part,seek+n*chunk,chunk+Number(rate>hz)));
      check(full,0,frames);
      if(!offline) continue;
      // On a browser that declined early playback, quantify the error of
      // bypassing that guard once rather than comparing full with itself.
      if(!early) {
        if(seek!==12345) continue;
        const unsafe=factory.createBuffer(channels,chunk+1,hz);
        for(let c=0;c<channels;c++)
          unsafe.getChannelData(c).set(original.getChannelData(c).subarray(seek,seek+chunk+1));
        parts.push(unsafe);
      }
      for(const loop of [false,true]) {
        const duration=(frames*(loop?2.1:1)-seek)/hz;
        const length=Math.ceil((base+duration)*rate)+256;
        const at=frame=>base+(frame-seek)/hz;
        async function render(handoff) {
          const ctx=new OfflineAudioContext(channels,length,rate);
          const source=buffer=>{
            const s=ctx.createBufferSource();
            s.buffer=buffer;
            s.connect(ctx.destination);
            return s;
          };
          // Even when multiple chunks arrive together, schedule them
          // separately. Coalescing the first second can duplicate a sample
          // in Chromium at 44.1 kHz, even with an explicit duration.
          for(let i=0;i<handoff;i++) {
            const node=source(parts[i]),when=base+i*.5;
            node.start(when,0,.5);
            if (rate>hz) node.stop(when+.5);
          }
          // Only the full clip may loop. Starting it at the transfer
          // offset must preserve the original loop points, including zero.
          const tail=source(handoff ? full : original);
          tail.loop=loop;
          tail.start(base+handoff*.5,seek/hz+handoff*.5);
          return ctx.startRendering();
        }
        const ref=await render(0);
        for(const transfer of new Set([1,2,5,parts.length])) {
          if (transfer>parts.length) continue;
          const actual=await render(transfer);
          const joins=[];
          for(let i=1;i<=transfer;i++) joins.push(Math.round((base+i*.5)*rate));
          joins.push(Math.round(at(frames)*rate));
          if(loop) joins.push(Math.round(at(2*frames)*rate));
          let peak=0, sum=0, edge=0;
          for(let c=0;c<channels;c++) {
            const a=actual.getChannelData(c), b=ref.getChannelData(c);
            for(let i=0;i<length;i++) {
              const e=Math.abs(a[i]-b[i]);
              peak=Math.max(peak,e);
              sum+=e*e;
            }
            for(const join of joins)
              for(let i=join-128;i<join+128;i++) edge=Math.max(edge,Math.abs(a[i]-b[i]));
          }
          const error=Math.sqrt(sum/(length*channels));
          if (!early) {rejectedPeak=Math.max(rejectedPeak,peak); continue;}
          windows+=joins.length;
          // Absolute full-scale errors. Keep the bound well below one
          // original PCM16 step, allowing only resampler round-off.
          if(!(peak<3e-6 && edge<3e-6 && error<3e-7))
            throw new Error(JSON.stringify({path,rate,loop,seek,transfer,peak,edge,error}));
          max=Math.max(max,peak);
          seam=Math.max(seam,edge);
          rms=Math.max(rms,error);
        }
      }
    }
    stats.push({rate,windows,max,seam,rms,early,offline,segments,rejectedPeak});
  }
  return stats;
}

const targets=[
  ["Chrome",chromium,[process.env.CHROME,"C:/Program Files/Google/Chrome/Application/chrome.exe",
    "/usr/bin/google-chrome","/usr/bin/chromium",chromium.executablePath()].find(p=>p&&existsSync(p))],
  ["Firefox",firefox,firefox.executablePath()],
  ["WebKit",webkit,webkit.executablePath()],
  ["Edge",chromium,process.env.EDGE??"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"]
];
let tested=0;
for(const [name,engine,executablePath] of targets) {
  if(!executablePath || !existsSync(executablePath)) {
    console.log(name,"skipped (not installed)");
    continue;
  }
  const browser=await engine.launch({executablePath});
  try {
    const p=await browser.newPage();
    await p.route("**/*",route=>{
      const path=new URL(route.request().url()).pathname;
      if(path==="/") return route.fulfill({contentType:"text/html",body:"<!doctype html>"});
      if(path==="/streamPlayback.js") return route.fulfill({contentType:"text/javascript",body:playback});
      if(inputs.has(path)) return route.fulfill({contentType:"audio/wav",body:inputs.get(path)});
      return route.abort();
    });
    await p.goto("https://localhost/");
    for(const path of inputs.keys()) {
      const results=await p.evaluate(compare,path);
      for(const {rate,windows,max,seam,rms,early,offline,segments,rejectedPeak} of results) {
        if (rate<=inputs.get(path).readUInt32LE(24) || (name==="Chrome" && offline)) assert(early);
        if (!offline) {
          console.log(name,path,rate,"PCM only, no OfflineAudioContext,",segments,"segments");
          continue;
        }
        if (!early) {
          console.log(name,path,rate,"full buffer fallback, forced split peak",rejectedPeak.toExponential(2));
          continue;
        }
        tested+=windows;
        console.log(name,path,rate,segments,"segments,",windows,"windows, peak",max.toExponential(2),
          "seams",seam.toExponential(2),"RMS",rms.toExponential(2));
      }
    }
  } finally {
    await browser.close();
  }
}
assert(tested>0,"No browser with OfflineAudioContext available");
