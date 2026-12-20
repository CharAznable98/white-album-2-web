// End-to-end scheduling through the real mixer, WA2P loader and stream
// reader. Only the transport, worker thread and Web Audio device are fake.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setImmediate as turn } from "node:timers/promises";
import { AudioManager } from "../src/engine/audio.ts";
import { restoreWave } from "../src/engine/pcm.ts";
import { encodePcmEffect } from "./pcm_effects.mjs";

const key="se/root/se00568.ogg",url="assets/audio/"+key;
const alias=url.replace("/root/","/ic/");
const fallback=url.replace(".ogg",".bin");
const wav=readFileSync(new URL("../public/"+url,import.meta.url));
const rate=wav.readUInt32LE(24),channels=wav.readUInt16LE(22);
const stride=channels*2,half=rate/2,frames=4*half+16000;
const duration=frames/rate;
const hash=(buf,format)=>createHash("sha256").update(buf).digest(format);
async function block(start,count) {
  const bytes=Buffer.concat([wav.subarray(0,44),wav.subarray(44+start*stride,44+(start+count)*stride)]);
  bytes.writeUInt32LE(bytes.length-8,4);
  bytes.writeUInt32LE(bytes.length-44,40);
  const packed=await encodePcmEffect(bytes,9);
  assert(packed);
  return packed;
}
const full=await block(0,frames);
const parts=[],blocks=[];
for (let start=0;start<frames;start+=half) {
  const count=Math.min(half,frames-start);
  const data=await block(start,count);
  parts.push(data);
  blocks.push([data.length,count,hash(data,"base64")]);
}
const path=url.slice(0,-4)+"-"+hash(Buffer.concat(parts),"hex").slice(0,16)+".bin";
const spec={rate,channels,frames,path,blocks};
const near=(a,b)=>assert(Math.abs(a-b)<1e-8,a+" != "+b);
async function until(check) {
  const deadline=Date.now()+3000;
  while(!check()) {
    assert(Date.now()<deadline,"scheduled audio or network request never arrived");
    await turn();
  }
}

class Device {
  currentTime=12;
  sampleRate=44100;
  state="running";
  starts=[];
  createGain() {
    return {connect(){},disconnect(){},gain:{value:1,cancelScheduledValues(){},
      setValueAtTime(v){this.value=v;},linearRampToValueAtTime(v){this.value=v;}}};
  }
  createBuffer(numberOfChannels,length,sampleRate) {
    const planes=Array.from({length:numberOfChannels},()=>new Float32Array(length));
    return {numberOfChannels,length,sampleRate,duration:length/sampleRate,getChannelData:i=>planes[i]};
  }
  async decodeAudioData(raw) {
    const bytes=Buffer.from(raw);
    const sound=this.createBuffer(channels,frames,rate);
    for (let c=0;c<channels;c++) {
      const plane=sound.getChannelData(c);
      for (let i=0;i<frames;i++) plane[i]=bytes.readInt16LE(44+i*stride+c*2)/32768;
    }
    return sound;
  }
  createBufferSource() {
    const ctx=this;
    return {connect(){},disconnect(){},stop(at=0){this.stopAt=at;},
      start(when,offset=0,length) {
        this.when=when;
        this.offset=offset;
        this.length=length??this.buffer.duration-offset;
        this.end=this.loop ? Infinity : when+this.length;
        ctx.starts.push(this);
      }};
  }
  to(t) {
    assert(t>=this.currentTime);
    this.currentTime=t;
    for (const src of this.starts) {
      if (!src.ended && Math.min(src.end,src.stopAt??Infinity)<=t) {
        src.ended=true;
        src.onended();
      }
    }
  }
}

// Compare every scheduled source interval in playback order to the original
// PCM. A repeated prefix, a skipped frame or swapped channels all fail.
function checkAudio(ctx,cursor=0) {
  for (const source of ctx.starts) {
    const offset=Math.round(source.offset*rate),count=Math.round(source.length*rate);
    assert.equal(source.buffer.numberOfChannels,channels);
    assert.equal(source.buffer.sampleRate,rate);
    assert(count>0 && cursor+count<=frames);
    for(let c=0;c<channels;c++) {
      const data=source.buffer.getChannelData(c);
      for(let i=0;i<count;i++) {
        const original=wav.readInt16LE(44+(cursor+i)*stride+c*2);
        assert.equal(data[offset+i]*32768,original);
      }
    }
    cursor+=count;
  }
  assert.equal(cursor,frames);
}

const originalFetch=globalThis.fetch,originalWindow=globalThis.window;
let workerCalls=0;
function worker() {
  return {terminate(){},postMessage({id,raw}) {
    workerCalls++;
    const wav=restoreWave(structuredClone(raw,{transfer:[raw]}));
    queueMicrotask(()=>this.onmessage({data:{wav,id}}));
  }};
}
const calls=[];
globalThis.window={AudioContext:Device,setTimeout:(fn,ms)=>setTimeout(fn,ms).unref()};
globalThis.fetch=async(url,{signal,priority})=>{
  const call={url,signal,priority};
  calls.push(call);
  return new Response(new ReadableStream({
    start(feed){call.feed=feed;},
    pull(){call.needsBytes=true;},
    cancel(){call.cancelled=true;},
  },{highWaterMark:0}));
};

async function run(name,test) {
  const audio=new AudioManager();
  calls.length=workerCalls=0;
  audio.configureVoicePacks(undefined,{[alias.slice("assets/audio/".length)]:key});
  audio.configureEffects([key],worker,{[key]:spec});
  try {
    await test(audio);
    console.log(name,"passed");
  } finally {audio.stopAll();}
}
async function prefix(audio) {
  const ctx=audio.ensure();
  assert.equal(calls[0].url,path);
  calls[0].feed.enqueue(Buffer.concat(parts.slice(0,2)));
  await until(()=>ctx.starts.length===2);
  near(ctx.starts[1].when,ctx.starts[0].when+.5);
  assert(ctx.starts.every(s=>s.length===.5 && !s.loop));
  assert.equal(audio.state().cacheBytes,0);
  return ctx;
}

try {
  await run("Movie hint handoff, sample continuity and cached replay",async audio=>{
    const owner=new AbortController();
    const hint=audio.preloadEffect(alias,owner.signal);
    const same=audio.preloadEffect(url,owner.signal);
    assert.deepEqual(calls.map(r=>[r.url,r.priority]),[[path,"low"]]);
    const call=calls[0];
    call.feed.enqueue(Buffer.concat(parts.slice(0,2)));
    await until(()=>call.needsBytes);
    assert.equal(workerCalls,0);
    assert.equal(audio.state().ctx,null);
    const play=audio.playSe(alias,0);
    owner.abort();
    audio.cancelEffectPreloads();
    assert(!call.signal.aborted);
    const ctx=audio.ensure();
    await until(()=>ctx.starts.length===2);
    const start=ctx.starts[0].when;
    ctx.to(start+.28);
    near(audio.position("se0",alias).seconds,.28);
    call.feed.enqueue(parts[2]);
    await until(()=>ctx.starts.length===3);
    assert.equal(audio.state().cacheBytes,0);
    call.feed.enqueue(Buffer.concat(parts.slice(3)));
    call.feed.close();
    await Promise.all([play,hint,same]);
    assert.equal(calls.length,1);
    assert.equal(workerCalls,blocks.length);
    assert.equal(audio.state().cacheBytes,frames*channels*4);
    for(let i=1;i<ctx.starts.length;i++) near(ctx.starts[i].when,ctx.starts[i-1].end);
    checkAudio(ctx);
    const tail=ctx.starts.at(-1);
    ctx.to(start+duration+.1);
    assert.equal(audio.state().active.length,0);
    const before=ctx.starts.length;
    await audio.playSe(url,1);
    assert.equal(ctx.starts.length,before+1);
    assert.equal(ctx.starts.at(-1).buffer,tail.buffer);
    assert.equal(ctx.starts.at(-1).offset,0);
    assert.equal(calls.length,1);
    assert.equal(workerCalls,blocks.length);
  });

  for (const started of [false,true]) await run("Stop before EOF, audible="+started,async audio=>{
    const play=audio.playSe(url,1);
    const ctx=audio.ensure(),call=calls[0];
    if (started) {
      await prefix(audio);
      ctx.to(ctx.starts[0].when+.17);
    } else await until(()=>call.needsBytes);
    audio.stop("se1");
    await play;
    assert(call.signal.aborted && call.cancelled);
    assert(ctx.starts.every(s=>s.stopAt===ctx.currentTime));
    ctx.to(ctx.currentTime+5);
    assert.equal(ctx.starts.length,started ? 2 : 0);
    assert.equal(audio.position("se1",url),undefined);
    assert.equal(audio.state().cacheBytes,0);
    assert.equal(calls.length,1,"cancelled stream attempted a repair");
  });

  await run("Reconnect after both stream and fallback failed, retry streaming through alias",async audio=>{
    const offline=new TypeError("offline");
    const warn=console.warn;
    const warnings=[];
    try {
      console.warn=(...args)=>warnings.push(args);
      const failed=audio.playSe(url,0);
      calls[0].feed.error(offline);
      await until(()=>calls.length===2);
      assert.deepEqual(calls.map(r=>r.url),[path,fallback]);
      calls[1].feed.error(offline);
      await failed;
    } finally {console.warn=warn;}
    assert.equal(warnings.length,1);
    assert.equal(warnings[0].at(-1),offline);
    assert(!audio.effectBusy(0));
    assert.equal(audio.state().cacheBytes,0);
    assert.equal(workerCalls,0);

    const retry=audio.playSe(alias,0);
    const ctx=audio.ensure();
    const call=calls[2];
    assert.equal(call.url,path,"temporary outage permanently disabled streaming");
    call.feed.enqueue(Buffer.concat(parts.slice(0,2)));
    await until(()=>ctx.starts.length===2);
    assert.equal(audio.state().cacheBytes,0);
    call.feed.enqueue(Buffer.concat(parts.slice(2)));
    call.feed.close();
    await retry;
    assert.equal(calls.length,3);
    assert.equal(workerCalls,blocks.length);
    checkAudio(ctx);
    assert.equal(audio.state().cacheBytes,frames*channels*4);
  });

  await run("Damaged tail, fallback from first unscheduled frame and loop restart",async audio=>{
    const play=audio.playSe(url,0,true);
    const ctx=await prefix(audio);
    const start=ctx.starts[0].when;
    ctx.to(start+.32);
    const broken=Buffer.from(parts[2]);
    broken[broken.length-1]^=1;
    calls[0].feed.enqueue(broken);
    await until(()=>calls.length===2);
    assert.deepEqual(calls.map(r=>[r.url,r.priority]),[[path,"auto"],[fallback,"auto"]]);
    assert.equal(workerCalls,2);
    assert.equal(audio.state().cacheBytes,0);
    calls[1].feed.enqueue(full);
    calls[1].feed.close();
    await play;
    assert.equal(ctx.starts.length,3);
    const tail=ctx.starts[2];
    near(tail.when,start+1);
    assert.equal(tail.offset,1);
    assert(tail.loop);
    checkAudio(ctx);
    ctx.to(start+duration+.17);
    near(audio.position("se0",url).seconds,.17);
    assert.equal(audio.state().active[0].scheduled,1);
  });

  for (const broken of [false,true]) await run("Seeked ambience, saved cursor and loop, repair="+broken,async audio=>{
    const seconds=.421333,frame=Math.round(seconds*rate),seek=frame/rate;
    const play=audio.playTogether([{url:alias,ch:0,loop:true,vol:1,fadeMs:0,offset:{part:0,seconds}}]);
    const ctx=audio.ensure();
    near(audio.position("se0",alias).seconds,seconds);
    calls[0].feed.enqueue(Buffer.concat(parts.slice(0,2)));
    await until(()=>ctx.starts.length===1);
    const start=ctx.starts[0].when;
    ctx.to(start+.25);
    near(audio.position("se0",alias).seconds,seek+.25);
    if (broken) {
      // Stop advancing the saved cursor until the fallback actually starts.
      ctx.to(start+1);
      near(audio.position("se0",alias).seconds,seek+.5);
      calls[0].feed.error(new TypeError("connection lost"));
      await until(()=>calls.length===2);
      assert.equal(calls[1].url,fallback);
      calls[1].feed.enqueue(full);
      calls[1].feed.close();
    } else {
      calls[0].feed.enqueue(Buffer.concat(parts.slice(2)));
      calls[0].feed.close();
    }
    await play;
    const tail=ctx.starts.at(-1);
    assert(tail.loop);
    if (broken) {
      near(audio.position("se0",alias).seconds,seek+.5);
      assert(tail.when>ctx.currentTime);
    } else near(tail.when,ctx.starts.at(-2).end);
    checkAudio(ctx,frame);
    ctx.to(tail.when+.125);
    near(audio.position("se0",alias).seconds,tail.offset+.125);
    ctx.to(tail.when+duration-tail.offset+.125);
    near(audio.position("se0",alias).seconds,.125);
  });

  await run("Stalled clock, gap-free saved cursor and normal completion",async audio=>{
    const play=audio.playSe(url,0);
    const ctx=await prefix(audio);
    const start=ctx.starts[0].when;
    for (const t of [1.2,5,19]) {
      ctx.to(start+t);
      near(audio.position("se0",url).seconds,1);
      assert.equal(audio.state().active[0].scheduled,0);
      assert(audio.effectBusy(0));
    }
    calls[0].feed.enqueue(parts[2]);
    await until(()=>ctx.starts.length===3);
    const resumed=ctx.starts[2].when;
    assert(resumed>=ctx.currentTime);
    near(audio.position("se0",url).seconds,1);
    ctx.to(resumed+.12);
    near(audio.position("se0",url).seconds,1.12);
    calls[0].feed.enqueue(Buffer.concat(parts.slice(3)));
    calls[0].feed.close();
    await play;
    checkAudio(ctx);
    ctx.to(resumed+duration-1+.1);
    assert.equal(audio.position("se0",url),undefined);
    assert(!audio.effectBusy(0));
  });

  await run("Final block after underrun, stable cursor and repeated loops",async audio=>{
    const play=audio.playSe(url,1,true);
    const ctx=await prefix(audio);
    calls[0].feed.enqueue(Buffer.concat(parts.slice(2,4)));
    await until(()=>ctx.starts.length===4);
    const initial=ctx.starts[0].when;
    ctx.to(initial+10);
    near(audio.position("se1",url).seconds,2);
    assert.equal(audio.state().active[0].scheduled,0);
    calls[0].feed.enqueue(parts.at(-1));
    calls[0].feed.close();
    await play;
    const tail=ctx.starts.at(-1);
    assert(tail.loop && tail.when>=ctx.currentTime);
    assert.equal(tail.offset,2);
    checkAudio(ctx);
    // The current cursor is still the end of the prefix during the
    // device's scheduling lead, even after the complete buffer takes over.
    near(audio.position("se1",url).seconds,2);
    ctx.to(tail.when+.12);
    near(audio.position("se1",url).seconds,2.12);
    for(const pass of [1,2,10]) {
      ctx.to(tail.when+duration*pass-2+.03);
      near(audio.position("se1",url).seconds,.03);
    }
    assert.equal(calls.length,1);
  });

  await run("Completed compressed hint, single playback source",async audio=>{
    const hint=audio.preloadEffect(url,new AbortController().signal);
    calls[0].feed.enqueue(Buffer.concat(parts));
    calls[0].feed.close();
    await hint;
    assert.equal(workerCalls,0);
    assert.equal(audio.state().ctx,null);
    await audio.playSe(url,1,false);
    const ctx=audio.ensure();
    assert.equal(calls.length,1);
    assert.equal(ctx.starts.length,1);
    checkAudio(ctx);
  });
} finally {
  globalThis.fetch=originalFetch;
  if (originalWindow===undefined) delete globalThis.window;
  else globalThis.window=originalWindow;
}
