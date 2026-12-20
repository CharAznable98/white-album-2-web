// Feed real PCM through the stream assembler with controlled delivery
// times. The separate offline browser tests check the device resampler.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {assembleEffect,canStart} from "../src/engine/streamPlayback.ts";
import {encodePcmBlock} from "./pcm_effects.mjs";

async function source(id) {
  const wav=readFileSync(new URL("../public/assets/audio/se/root/se00"+id+".ogg",import.meta.url));
  const rate=wav.readUInt32LE(24),channels=wav.readUInt16LE(22),stride=channels*2;
  const frames=wav.readUInt32LE(40)/stride,half=rate/2;
  const blocks=[],parts=[];
  for (let i=0;i<frames;) {
    const length=frames-i<half*1.5 ? frames-i : half;
    const raw=Buffer.concat([wav.subarray(0,44),wav.subarray(44+i*stride,44+(i+length)*stride)]);
    raw.writeUInt32LE(raw.length-8,4);
    raw.writeUInt32LE(raw.length-44,40);
    const encoded=await encodePcmBlock(raw);
    blocks.push([encoded.length,length,""]);
    parts.push(new Int16Array(raw.buffer,raw.byteOffset+44,length*channels));
    i+=length;
  }
  const planes=Array.from({length:channels},(_,ch)=>Float32Array.from({length:frames},
    (_,i)=>wav.readInt16LE(44+i*stride+ch*2)/32768));
  return {spec:{rate,frames,channels,blocks},half,parts,planes};
}

const crowd=await source(307),mono=await source(569);
assert.deepEqual([crowd.spec.rate,crowd.spec.frames,crowd.spec.channels,crowd.parts.length],[44100,546859,2,25]);
assert.deepEqual([mono.spec.rate,mono.spec.channels],[48000,1]);

// One block received is never sufficient. The deadline for a shifted
// first segment is its end, not the next physical block boundary.
const example={rate:48000,blocks:Array.from({length:5},()=>[50000,24000,""])};
assert(!canStart(example,1,0));
assert(!canStart(example,5,0));
assert(canStart(example,2,400));
// Once a shared rate is observed, do not charge for the same wipe twice.
assert(canStart(example,2,300,1,false,2000));
assert(!canStart(example,2,300,1,false,2000,0,256*1024));
assert(canStart(example,2,300,1,false,Infinity,0,256*1024));
assert(!canStart(example,2,400,1,false,Infinity,1));
assert(canStart(example,3,400,1,false,Infinity,1));
assert(canStart(example,2,200,1,false,Infinity,24000));
assert(!canStart(example,2,200,1,true,Infinity,24000));
assert(canStart(example,2,200,1,true,Infinity,23999));
assert(!canStart(example,2,200,1,false,Infinity,24001));
assert(!canStart(example,2,200,1,false,0,24000));
assert(!canStart(example,2,NaN));
assert(!canStart(example,2,1,1,false,Infinity,-1));
assert(!canStart({...example,blocks:[...example.blocks,[500000,12000,""]]},2,200,1,false,Infinity,1));

function createBuffer(numberOfChannels,length,sampleRate) {
  const data=Array.from({length:numberOfChannels},()=>new Float32Array(length));
  return {numberOfChannels,length,sampleRate,duration:length/sampleRate,getChannelData:i=>data[i]};
}

// Report compatible interpolation at 48 kHz, incompatible at 96 kHz.
// No synthetic resampling results are used as evidence of sound quality.
globalThis.OfflineAudioContext=class {
  constructor(_,length,rate) {this.audio=createBuffer(2,length,rate);}
  createBuffer=createBuffer;
  createChannelMerger(){return {connect(){}};}
  createBufferSource(){return {connect(){},start(){},stop(){}};}
  async startRendering(){
    if(this.audio.sampleRate===96000) this.audio.getChannelData(1)[48000]=1;
    return this.audio;
  }
};

async function exercise(input,seconds,output,options={}) {
  const {spec,parts,planes,half}=input;
  const {rate,frames,channels}=spec;
  const seek=Math.round(seconds*rate),padding=output>rate ? 1 : 0;
  const controller=new AbortController(),completion=Promise.withResolvers();
  if (options.cached) completion.resolve(true);
  let count=0,offered=0,first,buffered=0;
  const stream={
    complete:completion.promise,arrivals:[],
    async *decode() {
      for (const pcm of parts) {
        count++;
        if (count===options.failure) throw new Error("Damaged stream");
        if (count===options.truncated) return;
        if (count===parts.length) completion.resolve(true);
        this.arrivals.push(count*(options.ms??100));
        buffered+=pcm.length/channels;
        yield count===options.badBlock ? pcm.subarray(1) : pcm;
      }
    },
  };
  const offer=(segment,duration)=>{
    first??=count;
    assert(count>=2 && count<parts.length);
    assert.equal(duration,frames/rate);
    assert.equal(segment.sampleRate,rate);
    assert.equal(segment.length,half+padding);
    const start=seek+offered*half;
    assert(start+segment.length<=buffered,"offered audio beyond verified PCM");
    for(let ch=0;ch<channels;ch++)
      assert.deepEqual(segment.getChannelData(ch),planes[ch].subarray(start,start+segment.length));
    offered++;
    if(options.cancel) controller.abort();
  };
  const result=assembleEffect({sampleRate:output,createBuffer},null,spec,stream,controller.signal,
    offer,false,seconds);
  if (options.error) {
    await assert.rejects(result,options.error);
    return {first,offered};
  }
  const full=await result;
  for(let ch=0;ch<channels;ch++) assert.deepEqual(full.getChannelData(ch),planes[ch]);
  // The last, unoffered suffix is read from this complete buffer, whose
  // loop must still contain the audio preceding the saved offset.
  if (offered) {
    const resume=seek+offered*half;
    assert(resume<frames);
    assert.equal(Math.round((seek/rate+offered*.5)*rate),resume);
  }
  return {first,offered};
}

for (const [input,output] of [[crowd,44100],[crowd,48000],[mono,48000],[mono,44100]]) {
  const {half,spec:{rate,frames}}=input;
  const pad=output>rate ? 1 : 0;
  for(const seconds of [0,.42133333333333334,.5,(half+.75)/rate,2.7182818,(frames-2*half)/rate]) {
    const seek=Math.round(seconds*rate);
    const {first,offered}=await exercise(input,seconds,output);
    assert.equal(first,Math.max(2,Math.ceil((seek+half+pad)/half)));
    const beforeTail=(input.parts.length-1)*half;
    assert.equal(offered,Math.floor((beforeTail-seek-pad)/half));
  }
  for(const seconds of [(frames-half)/rate,(frames-.51)/rate,frames/rate,86400,-1,NaN,Infinity])
    assert.equal((await exercise(input,seconds,output)).offered,0);
}
assert.equal((await exercise(crowd,.42133333333333334,48000,{cached:true})).offered,0);
assert.equal((await exercise(crowd,.2,96000)).offered,0);
assert.equal((await exercise(crowd,.8,48000,{ms:20000})).offered,0);
assert.equal((await exercise(crowd,2,44100,{failure:3,error:/Damaged stream/})).offered,0);
assert((await exercise(crowd,.42,48000,{failure:20,error:/Damaged stream/})).offered>0);
assert.equal((await exercise(crowd,.42,48000,{badBlock:2,error:/block length/})).offered,0);
await exercise(crowd,.42,48000,{truncated:25,error:/Incomplete/});
assert.equal((await exercise(crowd,0,44100,{cancel:true,error:{name:"AbortError"}})).offered,1);
console.log("Streamed seeks, deadlines, PCM samples, interpolation padding, cached replay and failures verified.");
