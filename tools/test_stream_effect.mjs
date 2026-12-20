// Feed the actual decoder irregular network chunks, independent of SW,
// Web Audio, a generated dist directory or an active browser session.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setImmediate as turn } from "node:timers/promises";
import { mock } from "node:test";
import { encodePcmEffect } from "./pcm_effects.mjs";
import { restoreWave } from "../src/engine/pcm.ts";
import { EffectStream,validatedStreams } from "../src/engine/streamEffect.ts";
import { canStart } from "../src/engine/streamPlayback.ts";

const digest=b=>createHash("sha256").update(b).digest("base64");
async function fixture(key) {
  const file=await readFile(new URL("../public/assets/audio/"+key,import.meta.url));
  const channels=file.readUInt16LE(22),rate=file.readUInt32LE(24);
  const blocks=[],parts=[],pcm=[];
  let frames=0;
  for (const count of [24000,24000,15631]) {
    const body=file.subarray(44+frames*channels*2,44+(frames+count)*channels*2);
    const wav=Buffer.concat([file.subarray(0,44),body]);
    wav.writeUInt32LE(wav.length-8,4);
    wav.writeUInt32LE(body.length,40);
    const packed=await encodePcmEffect(wav,9);
    assert(packed);
    parts.push(packed);
    blocks.push([packed.length,count,digest(packed)]);
    pcm.push(body);
    frames+=count;
  }
  const bytes=Buffer.concat(parts);
  const revision=createHash("sha256").update(bytes).digest("hex").slice(0,16);
  const path="assets/audio/"+key.slice(0,-4)+"-"+revision+".bin";
  return {key,spec:{path,channels,rate,frames,blocks},parts,bytes,pcm};
}
const stereo=await fixture("se/root/se00568.ogg");
const mono=await fixture("se/root/se00569.ogg");
const {spec,key,bytes,parts}=stereo;
const [size,frames,hash]=spec.blocks[0];
for (const invalid of [null,{}, {path:"https://invalid.test/"+spec.path},{path:spec.path+"?x"},
  {path:spec.path.replace("root","ic")},{path:mono.spec.path},{channels:3},{rate:0},{rate:4.3},
  {frames:spec.frames+1},{frames:Infinity},{blocks:[]},{blocks:[null]},
  {blocks:Array(65).fill(spec.blocks[0]),frames:65*frames},
  ...[[0,frames,hash],[size,frames+.5,hash],[frames*4+44,frames,hash],[size,frames,"sha256-"+hash],
    [size,frames,hash.slice(0,-2)+"B="],[size,frames,hash,0]].map(block=>({blocks:[block],frames})),
]) {
  const bad=invalid===null ? null : Object.keys(invalid).length ? {...spec,...invalid} : invalid;
  const valid=validatedStreams({[key]:bad,[mono.key]:mono.spec,"../se/root/se00568.ogg":spec});
  assert.deepEqual([...valid.keys()],["assets/audio/"+mono.key]);
}
assert.deepEqual(validatedStreams(),new Map());
assert.deepEqual(validatedStreams({[key]:spec}).get("assets/audio/"+key),spec);

const original=globalThis.fetch;
let calls=0,decodes=0;
const loader={
  async decode(raw,signal) {
    signal.throwIfAborted();
    decodes++;
    // EffectLoader transfers ownership of this ArrayBuffer to a worker.
    return restoreWave(structuredClone(raw,{transfer:[raw]}));
  },
};
function open(info=spec,low=true,headers={}) {
  const controller=new AbortController();
  const pulls=Promise.withResolvers();
  let feed,cancelled=false;
  globalThis.fetch=async(url,init)=>{
    calls++;
    assert.equal(url,info.path);
    assert.equal(init.priority,low?"low":"auto");
    assert.equal(init.signal,controller.signal);
    return new Response(new ReadableStream({
      start(c){feed=c;},cancel(){cancelled=true;},pull(){pulls.resolve();},
    },{highWaterMark:0}),{headers});
  };
  const stream=new EffectStream(info,controller.signal,low);
  return {controller,feed,stream,cancelled:()=>cancelled,pulled:pulls.promise};
}
const pcm=s=>Buffer.from(s.buffer,s.byteOffset,s.byteLength);
const decoded=async stream=>{
  const result=[];
  for await(const chunk of stream.decode(loader,new AbortController().signal)) result.push(pcm(chunk));
  return Buffer.concat(result);
};
try {
  // Hand over a live hint without waiting for any byte of the second block.
  const first=open();
  const iterator=first.stream.decode(loader,first.controller.signal);
  first.feed.enqueue(parts[0].subarray(0,1));
  first.feed.enqueue(parts[0].subarray(1));
  const a=await iterator.next();
  assert(pcm(a.value).equals(stereo.pcm[0]));
  assert.equal(calls,1);
  const b=iterator.next();
  first.feed.enqueue(Buffer.concat([parts[1],parts[2]]));
  assert(pcm((await b).value).equals(stereo.pcm[1]));
  const last=iterator.next();
  assert.equal(decodes,2);
  first.feed.close();
  assert(await first.stream.complete);
  assert(pcm((await last).value).equals(stereo.pcm[2]));
  assert((await iterator.next()).done);
  assert((await decoded(first.stream)).equals(Buffer.concat(stereo.pcm)));
  assert.equal(calls,1,"replay refetched compressed audio");

  // A single-block response cannot release anything before EOF. Queue it
  // synchronously, then wait for the reader to ask for another network chunk.
  const one=open({...spec,blocks:[spec.blocks[0]],frames});
  const singleRead=decoded(one.stream), previous=decodes;
  one.feed.enqueue(parts[0]);
  await one.pulled;
  await turn();
  assert.equal(decodes,previous);
  one.feed.close();
  assert((await singleRead).equals(stereo.pcm[0]));

  // A completed prefetch does not call the PCM decoder. An encoded response
  // may carry its wire length rather than its decompressed length.
  const before=decodes;
  const complete=open(mono.spec,true,{"Content-Encoding":"gzip","Content-Length":"111"});
  complete.feed.enqueue(mono.bytes);
  complete.feed.close();
  assert(await complete.stream.complete);
  assert.equal(decodes,before);
  assert((await decoded(complete.stream)).equals(Buffer.concat(mono.pcm)));

  for (const bad of [bytes.subarray(0,-1),Buffer.concat([bytes,Buffer.of(1)]),Buffer.alloc(0),
    Buffer.concat([parts[1],parts[0],parts[2]])]) {
    const {feed,stream}=open(spec,false);
    feed.enqueue(bad);
    feed.close();
    assert.equal(await stream.complete,false);
    await assert.rejects(decoded(stream));
  }
  const length=open(spec,false,{"Content-Length":String(bytes.length+1)});
  assert.equal(await length.stream.complete,false);
  assert(length.cancelled());

  // A valid header with corrupted payload must never reach the decoder.
  const damaged=open(), count=decodes;
  const wrong=Buffer.from(parts[0]);
  wrong[wrong.length-1]^=1;
  const waiting=decoded(damaged.stream);
  damaged.feed.enqueue(wrong);
  await assert.rejects(waiting);
  assert.equal(await damaged.stream.complete,false);
  assert.equal(decodes,count);
  assert(damaged.cancelled());

  // Each compressed block must describe exactly the declared frame count.
  const single={...spec,blocks:[[size,frames+1,hash]],frames:frames+1};
  const mismatch=open(single);
  mismatch.feed.enqueue(parts[0]);
  mismatch.feed.close();
  assert.equal(await mismatch.stream.complete,false);
  for (const offset of [0,4,8,12,16,20,22,24,28,32,34,36,40]) {
    const invalid={async decode(...args){
      const wav=await loader.decode(...args);
      new Uint8Array(wav)[offset]^=1;
      return wav;
    }};
    await assert.rejects(first.stream.decode(invalid,new AbortController().signal).next());
  }

  // Playback cancellation must not cancel an independently owned hint.
  const hint=open(), consumer=new AbortController();
  const read=hint.stream.decode(loader,consumer.signal).next();
  consumer.abort();
  await assert.rejects(read,{name:"AbortError"});
  assert(!hint.cancelled());
  hint.feed.enqueue(bytes);
  hint.feed.close();
  assert(await hint.stream.complete);
  assert((await decoded(hint.stream)).equals(Buffer.concat(stereo.pcm)));
  const cancelled=open();
  const active=decoded(cancelled.stream);
  await turn();
  cancelled.controller.abort();
  await assert.rejects(active,{name:"AbortError"});
  assert.equal(await cancelled.stream.complete,false);
  assert(cancelled.cancelled());

  // Only verified frames can release a competing music request. The
  // signal belongs to music, independent of the live effect's reader.
  const long={...spec,frames:24*frames,blocks:Array(24).fill(spec.blocks[0])};
  assert.equal(frames,long.rate/2);
  // An exclusive transfer of one half-second every 400 ms would be
  // fast enough in isolation. Sharing after 5 s breaks that estimate.
  assert(canStart(long,2,400));
  assert(!canStart(long,2,400,1,false,5000));
  assert(canStart(long,2,210,1,false,5000));
  mock.timers.enable({apis:["setTimeout"]});
  try {
    const short=open();
    await short.stream.beforeMusic(short.controller.signal);
    short.controller.abort();
    // A fast transfer can release the intro after four verified blocks.
    // A slow sample with the same bytes must still reserve more audio.
    for (const interval of [80,220]) {
      const link=open(long),cancel=new AbortController();
      link.stream.arrivals.push(1,1+interval,1+2*interval,1+3*interval);
      let released=false;
      const check=link.stream.beforeMusic(cancel.signal,true).then(()=>{released=true;});
      await turn();
      assert.equal(released,interval===80);
      cancel.abort();
      await check;
      link.controller.abort();
    }
    const live=open(long), music=new AbortController();
    assert.deepEqual(live.stream.musicWindow(1,1),{from:1,exclusive:5000});
    let ready=false;
    const pending=live.stream.beforeMusic(music.signal).then(()=>{ready=true;});
    const it=live.stream.decode(loader,live.controller.signal);
    live.feed.enqueue(Buffer.concat([...Array(16).fill(parts[0]),parts[0].subarray(0,-1)]));
    for(let i=0;i<16;i++) assert(!(await it.next()).done);
    await turn();
    assert.equal(ready,false,"partial block counted as music headroom");
    live.feed.enqueue(parts[0].subarray(-1));
    await pending;
    assert.equal(live.stream.arrivals.length,17);
    await live.stream.beforeMusic(music.signal);
    const shared=performance.now()+1;
    live.stream.arrivals.push(shared,shared+600);
    assert.deepEqual(live.stream.musicWindow(19,16),{from:18,exclusive:Infinity});
    live.controller.abort();

    const stalled=open(long);
    const waiting=stalled.stream.beforeMusic(music.signal);
    music.abort();
    await waiting;
    assert(!stalled.cancelled());
    ready=false;
    const bounded=stalled.stream.beforeMusic(new AbortController().signal).then(()=>{ready=true;});
    mock.timers.tick(4999);
    await turn();
    assert(!ready);
    mock.timers.tick(1);
    await bounded;
    const failed=stalled.stream.beforeMusic(new AbortController().signal);
    stalled.feed.error(new Error("offline"));
    await failed;
    assert.equal(await stalled.stream.complete,false);
  } finally {mock.timers.reset();}
  console.log("PCM stream index, handoff, hash, WAVE, exact EOF, cancellation and mono/stereo sample identity passed");
} finally {globalThis.fetch=original;}
