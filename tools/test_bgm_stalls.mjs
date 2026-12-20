// Drive the audio clock without waiting for real network stalls.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { AudioManager,loopSlack } from "../src/engine/audio.ts";
import { EffectStream } from "../src/engine/streamEffect.ts";
import { encodePcmEffect } from "./pcm_effects.mjs";
import { mock } from "node:test";
import { getImage } from "../src/engine/imageCache.ts";
assert.equal(loopSlack(28000,3200),0);
assert.equal(loopSlack(11999,10,500,1800),0);
assert.equal(loopSlack(28000,6000,500,1800),0);
assert.equal(loopSlack(28000,25000,500,10),0);
assert.equal(loopSlack(28000,1500,500,1800),6500);
assert.equal(loopSlack(14000,500,500,1800),2000);
{
  // Scene 1008 on a shared 3G link. The loop transfer gets a fresh
  // deadline, but its request must start before the intro watchdog.
  const intro=503402,loop=1878949,parallel=490000;
  assert.equal(loopSlack(25300,7000,intro,loop,parallel,267895),10000,
    "protect the streaming crowd when a verified loop opening is available");
  assert(loopSlack(25300,7000,intro,loop,parallel)<6000);
  assert.equal(loopSlack(12500,7000,intro,loop,parallel,1700000),0,
    "a large prefix must itself fit before the loop cue");
  assert.equal(loopSlack(28860,7000,intro,loop,0),0);
  const extra=loopSlack(28860,7000,intro,loop,parallel);
  assert(Math.abs(extra-8486)<0.01,"reserve loop delivery time against the playing intro");
  assert.equal(loopSlack(50000,7000,intro,loop,parallel),10000,"shared download cap");
  assert.equal(loopSlack(28860,18000,intro,loop,2500000),10000);
  assert.equal(loopSlack(28860,21000,intro,loop,2500000),8000,"leave 1 s on intro watchdog");
  assert.equal(loopSlack(28860,28999,intro,loop,2500000),1);
  assert.equal(loopSlack(28860,29000,intro,loop,2500000),0);
  assert.equal(loopSlack(13000,7000,intro,loop,2500000),1000,"near-end seek");
  assert.equal(loopSlack(28860,7000,undefined,loop,parallel),0);
  assert.equal(loopSlack(28860,7000,intro,undefined,parallel),0);
  // Short intro already playing at 100 kB/s. Use only the reserve that
  // fits both prefix deadlines, the final transfer and the live watchdog.
  assert.equal(loopSlack(22500,13700,intro,loop,430000,272381,6400,620212),12000);
  assert.equal(loopSlack(22500,13700,intro,loop,430000,272381,6400),0);
  assert.equal(loopSlack(22500,13700,intro,loop,430000,272381,28750,620212),250);
  assert.equal(loopSlack(22500,13700,intro,loop,430000,272381,6400,1800000),0);
  // A long opening started a fresh 30 s watchdog when its cut played.
  assert.equal(loopSlack(80000,36800,1531657,1531094,0,234835,16000),6500);
  assert.equal(loopSlack(80000,36800,1531657,1531094,0,234835),0);
}
{
  // Feed real WA2P blocks, then set deterministic arrival times. The first
  // verified block in the interval may have started before the intro.
  const wav=await readFile(new URL("../public/assets/audio/se/root/se00307.ogg",import.meta.url));
  const rate=wav.readUInt32LE(24),channels=wav.readUInt16LE(22),frames=rate/2;
  const size=frames*channels*2,parts=[],blocks=[];
  for(let i=0;i<5;i++) {
    const segment=Buffer.concat([wav.subarray(0,44),wav.subarray(44+i*size,44+(i+1)*size)]);
    segment.writeUInt32LE(segment.length-8,4);
    segment.writeUInt32LE(size,40);
    const packed=await encodePcmEffect(segment,9);
    parts.push(packed);
    blocks.push([packed.length,frames,createHash("sha256").update(packed).digest("base64")]);
  }
  const bytes=Buffer.concat(parts);
  const revision=createHash("sha256").update(bytes).digest("hex").slice(0,16);
  const spec={rate,channels,frames:frames*parts.length,blocks,path:"assets/audio/se/root/se00307-"+revision+".bin"};
  const network=mock.method(globalThis,"fetch",async()=>new Response(bytes));
  try {
    const stream=new EffectStream(spec,new AbortController().signal,false);
    assert.equal(await stream.complete,true);
    assert.equal(stream.arrivals.length,5);
    stream.arrivals.splice(0,5,100,200,201,950,951);
    assert.equal(stream.bytesSince(952),0,"all blocks arrived before intro");
    assert.equal(stream.bytesSince(951),0,"single arrival");
    assert.equal(stream.bytesSince(202),0,"local cache burst");
    assert.equal(stream.bytesSince(201),parts[3].length+parts[4].length,"exactly 750 ms");
    assert.equal(stream.bytesSince(200),parts[2].length+parts[3].length+parts[4].length);
    assert.equal(stream.bytesSince(0),bytes.length-parts[0].length);
    stream.arrivals[4]=950;
    assert.equal(stream.bytesSince(201),0,"749 ms is too short to estimate throughput");
    bytes[bytes.length-1]^=1;
    const damaged=new EffectStream(spec,new AbortController().signal,false);
    assert.equal(await damaged.complete,false);
    assert.equal(damaged.arrivals.length,4);
    damaged.arrivals.splice(0,4,100,200,201,950);
    assert.equal(damaged.bytesSince(200),parts[2].length+parts[3].length,"unverified tail must not count");
  } finally {network.mock.restore();}
}
const url="intro", tail="loop";
function setup(duration=4) {
  const audio=new AudioManager();
  const gate=Promise.withResolvers();
  const requested=Promise.withResolvers();
  const nodes=[],requests=[];
  const ctx={
    currentTime:0, state:"running",
    createGain:()=>({connect(){},disconnect(){},gain:{
      value:0,cancelScheduledValues(){},setValueAtTime(v){this.value=v},linearRampToValueAtTime(){},
    }}),
    createBufferSource:()=>{
      const src={connect(){},disconnect(){},start(when,offset,length){Object.assign(this,{when,offset,length})},
        stop(when){this.stopped=true;this.stopAt=when}};
      nodes.push(src);
      return src;
    },
  };
  audio.ctx=ctx;
  audio.buses={bgm:{}};
  audio.buffer=async (key,signal)=>{
    requests.push(key);
    if(key===url) return {duration};
    requested.resolve();
    const data=await gate.promise;
    signal.throwIfAborted();
    return data;
  };
  return {audio,gate,requested:requested.promise,nodes,ctx,requests};
}
for (const outcome of ["joined","stopped","fast","late","unsupported","switched"]) {
  const {audio,gate,requested,nodes,ctx,requests}=setup(11);
  const buffer=audio.buffer;
  let decodes=0;
  const decode=Promise.withResolvers();
  ctx.decodeAudioData=()=>{ decodes++; return decode.promise; };
  audio.buffer=(path,signal,_,offer)=>{
    if (path===tail) offer.offer(new ArrayBuffer(50));
    return buffer(path,signal);
  };
  mock.timers.enable({apis:["setTimeout"]});
  try {
    const play=audio.playBgm(url,0,tail);
    await requested;
    const tick=async ms=>{
      ctx.currentTime+=ms/1000;
      mock.timers.tick(ms);
      await new Promise(resolve=>setImmediate(resolve));
    };
    if (outcome==="fast") {
      gate.resolve({duration:96});
      await play;
    }
    await tick(8000);
    if (outcome==="stopped") audio.stopBgmNow();
    if (outcome==="unsupported") decode.reject(new Error("missing EOS"));
    else decode.resolve({duration:16,numberOfChannels:2});
    await tick(0);
    await tick(4000);
    const bridged=["joined","late","switched"].includes(outcome);
    assert.equal(nodes.length,outcome==="fast" || bridged ? 2 : 1,outcome);
    assert.equal(decodes,outcome==="fast"?0:1);
    if (bridged) {
      assert.deepEqual([nodes[1].when,nodes[1].offset,nodes[1].length,nodes[1].loop],[11,0,12,false]);
      assert.deepEqual(audio.bgmPosition(url,tail),{part:1,seconds:1});
      if (outcome==="late") {
        await tick(13000);
        assert.deepEqual(audio.bgmPosition(url,tail),{part:1,seconds:12});
      }
      if (outcome==="switched") audio.stopBgmNow();
    }
    gate.resolve({duration:96});
    await play;
    assert.deepEqual(requests,[url,tail]);
    if (["switched","stopped"].includes(outcome)) {
      assert(nodes.every(n=>n.stopped));
      assert.equal(audio.bgmPosition(url,tail),undefined);
    } else if (bridged) {
      assert.equal(nodes.length,3);
      assert.deepEqual([nodes[2].when,nodes[2].offset,nodes[2].loop],[outcome==="late"?25:23,12,true]);
      ctx.currentTime=nodes[2].when+1;
      assert.deepEqual(audio.bgmPosition(url,tail),{part:1,seconds:13});
      ctx.currentTime+=84;
      assert.deepEqual(audio.bgmPosition(url,tail),{part:1,seconds:1});
    } else assert.deepEqual([nodes.length,nodes[1].offset,nodes[1].loop],[2,0,true]);
  } finally {
    audio.stopAll();
    mock.timers.reset();
  }
}
// An in-flight full plate and a crowd loop share a single bounded wait.
// The image may finish after the sound, or stall past the remaining budget.
for (const loaded of [true,false]) {
  const {audio,nodes,ctx,requests,gate}=setup(28.86);
  ctx.sampleRate=48000;
  const sha256="A".repeat(43)+"=";
  audio.configureMusic({intro:503402,loop:1878949},{
    intro:{bytes:289589,sha256},loop:{bytes:272381,sha256,resumes:[{bytes:620212,sha256,lead:32}]},
  });
  ctx.decodeAudioData=async()=>({numberOfChannels:2,duration:16});
  const complete=Promise.withResolvers(),intro=Promise.withResolvers(),buffer=audio.buffer;
  audio.activeEffects.add({bytesSince:()=>490000,complete:complete.promise});
  audio.buffer=async (path,signal,_,music)=>{
    if (path===url) {
      await music.offer(new ArrayBuffer(12));
      await intro.promise;
    }
    return buffer(path,signal);
  };
  let pending;
  globalThis.Image=class {constructor(){pending=this;}};
  mock.timers.enable({apis:["setTimeout"]});
  const clock=mock.method(performance,"now",()=>ctx.currentTime*1000);
  const tick=async ms=>{
    ctx.currentTime+=ms/1000;
    mock.timers.tick(ms);
    await new Promise(resolve=>setImmediate(resolve));
  };
  try {
    getImage("assets/bgs/ic_bak/"+(loaded?"b102010":"b102011")+".png");
    const play=audio.playBgm(url,0,tail);
    await tick(0);
    intro.resolve();
    await tick(7000);
    assert.equal(nodes.length,2);
    complete.resolve(true);
    await tick(9000);
    assert.deepEqual(requests,[url],"an active plate can use the remaining slack");
    if (loaded) {
      pending.naturalWidth=1280;
      pending.onload();
      await tick(0);
    } else {
      await tick(2999);
      assert.deepEqual(requests,[url]);
      await tick(1);
      pending.onerror();
    }
    assert.deepEqual(requests,[url,tail],"one budget from completion of the intro download");
    gate.resolve({duration:110});
    await play;
    assert(Math.abs(nodes.at(-1).when-nodes[0].when-28.86)<1e-8);
  } finally {
    audio.stopAll();
    mock.timers.reset();
    clock.mock.restore();
    delete globalThis.Image;
  }
}
// A verified 12 s loop cut can be extended to 32 s from the same response.
// The longer digest may finish first, but must never steal the first cue.
for (const mode of ["earlyHash","laterHash","fullWins","cancel","badExtension"]) {
  const {audio,nodes,ctx,requests,requested,gate}=setup(28.86);
  ctx.sampleRate=48000;
  const sha256="A".repeat(43)+"=";
  audio.configureMusic({intro:503402,loop:1878949},{
    intro:{bytes:289589,sha256},loop:{bytes:272381,sha256,resumes:[{bytes:620212,sha256,lead:32}]},
  });
  const buffer=audio.buffer,decodes=[];
  ctx.decodeAudioData=async raw=>{
    decodes.push(raw.byteLength);
    return {numberOfChannels:2,duration:raw.byteLength===32 && mode==="badExtension"?31:raw.byteLength+4};
  };
  let extend;
  audio.buffer=async (path,signal,_,music)=>{
    if(path===url) await music.offer(new ArrayBuffer(12));
    else {
      assert(music.extend);
      extend=()=>music.offer(new ArrayBuffer(32),32);
      if (mode!=="laterHash") extend();
      music.offer(new ArrayBuffer(12));
    }
    return buffer(path,signal);
  };
  mock.timers.enable({apis:["setTimeout"]});
  const tick=async ms=>{
    ctx.currentTime+=ms/1000;
    mock.timers.tick(ms);
    await new Promise(resolve=>setImmediate(resolve));
  };
  try {
    const play=audio.playBgm(url,0,tail);
    await requested;
    await tick(26000);
    const cue=nodes[0].when+28.86;
    assert.deepEqual(decodes,[12,12]);
    assert.equal(nodes[2].length,12);
    assert(Math.abs(nodes[2].when-cue)<1e-8);
    if (mode==="laterHash") extend();
    if (mode==="cancel") audio.stopBgmNow();
    if (mode!=="fullWins") await tick(12000);
    const long=mode==="earlyHash" || mode==="laterHash";
    if (long) {
      assert.deepEqual([nodes[3].offset,nodes[3].length],[12,20]);
      assert(Math.abs(nodes[3].when-cue-12)<1e-8);
      await tick(6000);
      assert(Math.abs(audio.bgmPosition(url,tail).seconds-(ctx.currentTime-cue))<1e-8);
    }
    gate.resolve({duration:110});
    await play;
    await tick(14000);
    assert.deepEqual(requests,[url,tail]);
    if (mode==="fullWins" || mode==="cancel") assert.deepEqual(decodes,[12,12]);
    else assert.deepEqual(decodes,[12,12,32]);
    if (mode==="cancel") assert.equal(nodes.length,3);
    else {
      const offset=long?32:12;
      assert.deepEqual([nodes.at(-1).offset,nodes.at(-1).loop],[offset,true]);
      assert(Math.abs(nodes.at(-1).when-cue-offset)<1e-8);
    }
  } finally {audio.stopAll();mock.timers.reset();}
}
// A first-part prefix is audible immediately. Simulate a bandwidth drop,
// a quicker full decode, a rejected prefix, stopping and first/loop saves.
for (const mode of ["normal","stall","single","lateDecode","reject","switch","saved","savedZero","once"]) {
  const {audio,nodes,ctx}=setup();
  ctx.sampleRate=48000;
  const full=Promise.withResolvers(),decode=Promise.withResolvers();
  const song=mode==="single" || mode==="once" ? undefined : tail;
  audio.configureMusic(undefined,{intro:{bytes:438233,lead:20}});
  ctx.decodeAudioData=()=>decode.promise;
  let early;
  audio.buffer=async(path,signal,_,music)=>{
    if (path===tail) return {duration:76};
    early=music?.offer(new ArrayBuffer(1));
    await full.promise;
    signal.throwIfAborted();
    return {duration:107};
  };
  const saved=mode==="saved" ? {part:0,seconds:19.25} : mode==="savedZero" ? {part:0,seconds:0} : undefined;
  const play=audio.playBgm(url,0,song,mode!=="once",1,saved);
  if (mode==="once" || saved?.seconds) assert.equal(early,undefined);
  else if (mode==="reject") {
    decode.reject(new Error("unsupported partial Ogg"));
    await assert.rejects(early);
  } else if (mode!=="lateDecode") {
    decode.resolve({duration:24.02,numberOfChannels:2});
    await early;
    assert.deepEqual([nodes[0].when,nodes[0].length,nodes[0].loop],[.025,20,false]);
    ctx.currentTime=3.025;
    assert.deepEqual(audio.bgmPosition(url,song),{part:0,seconds:3});
    audio.level("bgm",.25,0);
    if (mode==="stall") {
      ctx.currentTime=23;
      nodes[0].onended();
      assert.deepEqual(audio.bgmPosition(url,song),{part:0,seconds:20});
    }
    if (mode==="switch") audio.stopBgmNow();
  }
  full.resolve();
  await play;
  if (mode==="lateDecode") {
    decode.resolve({duration:24.02,numberOfChannels:2});
    await early;
  }
  if (mode==="switch") {
    assert.equal(nodes.length,1);
    assert(nodes[0].stopped && !audio.bgmPosition(url,song));
  } else if (["reject","saved","once","lateDecode"].includes(mode)) {
    assert.equal(nodes.length,song?2:1);
    assert.equal(nodes[0].offset,saved?.seconds??0);
  } else {
    const join=mode==="stall" ? 23.025 : 20.025;
    assert.equal(nodes[1].when,join);
    assert.equal(nodes[1].offset,20);
    assert.equal(nodes[1].loop,!song);
    if (mode==="stall") assert.deepEqual(audio.bgmPosition(url,song),{part:0,seconds:20});
    if (song) assert.equal(nodes[2].when,join+87);
    ctx.currentTime=join+88;
    assert.deepEqual(audio.bgmPosition(url,song),{part:song?1:0,seconds:1});
  }
  audio.stopAll();
}
// Reload inside either part of a song. A verified prefix must cover
// only the unplayed interval. A stalled handoff freezes the saved cursor.
for (const part of [0,1]) for (const stall of [false,true]) {
  const {audio,ctx,nodes,requests}=setup();
  ctx.sampleRate=48000;
  const saved={part,seconds:1.73456789};
  const seek=Math.round(saved.seconds*ctx.sampleRate)/ctx.sampleRate;
  const lead=12-seek;
  const ready=Promise.withResolvers();
  const full=Promise.withResolvers();
  audio.configureMusic(undefined,{intro:{bytes:300000},loop:{bytes:310000}});
  ctx.decodeAudioData=async()=>({duration:14,numberOfChannels:2});
  audio.buffer=async (path,signal,_,music)=>{
    requests.push(path);
    if (!part && path===tail) return {duration:76};
    assert.equal(music.lead,lead);
    await music.offer(new ArrayBuffer(1));
    ready.resolve();
    await full.promise;
    return {duration:part ? 76 : 32};
  };
  const playing=audio.playBgm(url,0,tail,true,1,saved);
  await ready.promise;
  const at=nodes[0].when;
  assert.deepEqual([nodes[0].offset,nodes[0].length,nodes[0].loop],[seek,undefined,false]);
  assert.equal(nodes[0].stopAt,Math.round((at+lead)*ctx.sampleRate)/ctx.sampleRate);
  assert.deepEqual(audio.bgmPosition(url,tail),{part,seconds:seek});
  ctx.currentTime=at+2;
  assert.deepEqual(audio.bgmPosition(url,tail),{part,seconds:seek+2});
  if (stall) {
    ctx.currentTime=15;
    nodes[0].onended();
    assert.deepEqual(audio.bgmPosition(url,tail),{part,seconds:12});
  }
  full.resolve();
  await playing;
  assert.deepEqual(requests,part?[tail]:[url,tail]);
  assert.equal(nodes[1].offset,12);
  assert.equal(nodes[1].loop,!!part);
  const join=stall ? 15.025 : nodes[0].stopAt;
  assert.equal(nodes[1].when,join);
  if (stall) assert.deepEqual(audio.bgmPosition(url,tail),{part,seconds:12});
  ctx.currentTime=join+1;
  assert.equal(audio.bgmPosition(url,tail).part,part);
  assert(Math.abs(audio.bgmPosition(url,tail).seconds-13)<1e-9);
  if (!part) assert.equal(nodes[2].when,join+20);
  ctx.currentTime=join+(part?64:20)+1;
  assert(Math.abs(audio.bgmPosition(url,tail).seconds-1)<1e-9);
  assert.equal(audio.bgmPosition(url,tail).part,1);
  audio.stopAll();
}
// Exercise waitForEffects through real BGM scheduling, substituting only
// verified byte counts and completion signals for the two parallel effects.
for (const outcome of ["cancel","early","failed","timeout"]) {
  const {audio,gate,nodes,ctx,requests}=setup(28.86);
  audio.configureMusic({intro:503402,loop:1878949});
  const effects=[Promise.withResolvers(),Promise.withResolvers()];
  const starts=[];
  for (const [i,effect] of effects.entries()) audio.activeEffects.add({
    bytesSince(start){starts.push(start);return i ? 260000 : 230000;},
    complete:effect.promise,
  });
  let elapsed=0;
  const clock=mock.method(performance,"now",()=>1500+elapsed);
  mock.timers.enable({apis:["setTimeout"]});
  const tick=async ms=>{
    elapsed+=ms;
    ctx.currentTime=elapsed/1000;
    mock.timers.tick(ms);
    await new Promise(resolve=>setImmediate(resolve));
  };
  try {
    const play=audio.playBgm(url,0,tail);
    await tick(7000);
    assert.deepEqual(starts,[1500,1500]);
    assert.equal(nodes.length,1);
    assert.deepEqual(requests,[url]);
    if (outcome==="cancel") {
      let done=false;
      play.then(()=>{done=true;});
      audio.stopBgmNow();
      await tick(0);
      assert(done,"stop must release the wait before either transfer settles");
      effects.forEach(e=>e.resolve(true));
      await tick(10000);
      assert.deepEqual(requests,[url],"late completion must not revive a stopped loop");
      assert(nodes[0].stopped);
      continue;
    }
    if (outcome==="early" || outcome==="failed") {
      effects[0].resolve(true);
      await tick(1000);
      assert.deepEqual(requests,[url],"wait for both effect streams");
      effects[1].resolve(outcome==="early");
      await tick(0);
    } else {
      await tick(8484);
      assert.deepEqual(requests,[url],"parallel streams share one measured budget");
      await tick(2);
    }
    assert.deepEqual(requests,[url,tail],outcome);
    effects.forEach(e=>e.resolve(true));
    // The original timeout is past, but the playing intro and the new
    // loop watchdog still have time left for uninterrupted playback.
    await tick(31000-elapsed);
    gate.resolve({duration:110});
    await play;
    assert.deepEqual(requests,[url,tail],"completion and timeout must not request twice");
    assert.equal(nodes.length,2);
    assert.equal(nodes[1].when,35.86);
    assert.equal(nodes[1].offset,0);
  } finally {
    audio.stopAll();
    mock.timers.reset();
    clock.mock.restore();
  }
}
{
  const {audio,gate,requested,nodes,ctx}=setup();
  const play=audio.playBgm(url,0,tail);
  await requested;
  assert.equal(nodes.length,1);
  ctx.currentTime=4;
  nodes[0].onended();
  ctx.currentTime=8;
  assert.deepEqual(audio.bgmPosition(url,tail),{part:1,seconds:0});
  gate.resolve({duration:12});
  await play;
  assert.equal(nodes[1].when,8);
  assert.equal(nodes[1].offset,0);
  assert(nodes[1].loop);
  ctx.currentTime=21;
  assert.deepEqual(audio.bgmPosition(url,tail),{part:1,seconds:1});
  audio.stopAll();
}
{
  const {audio,gate,requested,nodes}=setup();
  const play=audio.playBgm(url,0,tail);
  await requested;
  audio.stopBgmNow();
  gate.resolve({duration:12});
  await play;
  assert.equal(nodes.length,1);
  assert(nodes[0].stopped);
  assert.equal(audio.state().bgm,null);
}
{
  const {audio,gate,requested,nodes}=setup();
  const play=audio.playBgm(url,0,tail);
  await requested;
  const warn=console.warn;
  const warnings=[];
  console.warn=message=>warnings.push(message);
  try {
    gate.reject(new Error("offline"));
    await play;
  } finally {console.warn=warn;}
  assert.deepEqual(warnings,["Audio load failed"]);
  assert(!nodes[0].stopped);
  nodes[0].onended();
  assert.equal(audio.state().bgm,null);
}
for (const part of [0,1]) {
  const {audio,gate,requested,nodes,requests}=setup();
  const play=audio.playBgm(url,0,tail,true,1,{part,seconds:3.75});
  await requested;
  assert.equal(nodes.length,0);
  gate.resolve({duration:12});
  await play;
  assert.deepEqual(requests,part?[tail]:[url,tail]);
  assert.equal(nodes[0].offset,3.75);
  assert.equal(nodes.at(-1).when,part?0:.25);
  audio.stopAll();
}
{
  const {audio,nodes,requests}=setup(28);
  audio.configureMusic({intro:500,loop:1800});
  let pending;
  globalThis.Image=class {constructor(){pending=this;}};
  getImage("assets/bgs/bak/b101.png");
  const play=audio.playBgm(url,0,tail);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(nodes.length,1);
  assert.deepEqual(requests,[url]);
  audio.stopBgmNow();
  await play;
  pending.onerror();
  assert.deepEqual(requests,[url],"stop during stage wait must cancel loop");
  delete globalThis.Image;
}
{
  const {audio,gate,requested,nodes,ctx}=setup(28);
  const buffer=audio.buffer;
  audio.buffer=async(key,signal)=>{
    if (key===url) await new Promise(done=>setTimeout(done,9000));
    return buffer(key,signal);
  };
  mock.timers.enable({apis:["setTimeout"]});
  try {
    const play=audio.playBgm(url,0,tail);
    mock.timers.tick(9000);
    ctx.currentTime=9;
    await requested;
    mock.timers.tick(22000);
    ctx.currentTime=31;
    gate.resolve({duration:110});
    await play;
    assert.equal(nodes[1]?.when,37,"a slow intro must not consume the loop timeout");
    audio.stopAll();
  } finally {mock.timers.reset();}
}
// A slow start must not cut an audible prefix at the original deadline.
// A stalled body still has a hard limit after playback actually begins.
for(const stalled of [false,true]) {
  const {audio,nodes,ctx}=setup();
  ctx.sampleRate=48000;
  ctx.decodeAudioData=async()=>({duration:24,numberOfChannels:2});
  audio.configureMusic(undefined,{intro:{bytes:438233,lead:20}});
  const full=Promise.withResolvers();
  let offer,request;
  audio.buffer=async(path,signal,_,music)=>{
    offer=music.offer;
    request=signal;
    await full.promise;
    signal.throwIfAborted();
    return {duration:107};
  };
  mock.timers.enable({apis:["setTimeout"]});
  try {
    const play=audio.playBgm(url,0,undefined,true,1);
    mock.timers.tick(22000);
    ctx.currentTime=22;
    await offer(new ArrayBuffer(1));
    mock.timers.tick(11000);
    ctx.currentTime=33;
    assert(!request.aborted && !nodes[0].stopped,"Prefix was cut at the startup deadline");
    if(stalled) {
      mock.timers.tick(19000);
      assert(request.aborted,"Prefix stalled indefinitely");
    }
    full.resolve();
    await play;
    if (!stalled) assert.equal(nodes[1].when,42.025);
  } finally {audio.stopAll();mock.timers.reset();}
}
console.log("Music: shared effect wait, delivery budget, late join, cancellation, offline intro, near-end and loop-only restore passed");
