import type {EffectLoader} from "./effectLoader.ts";
import type {EffectStream,StreamSpec} from "./streamEffect.ts";

// Estimate the arrival of each remaining block against the first sample
// that needs it. Exclude request setup and require 15% spare bandwidth.
// Compressed sizes vary considerably within a clip, even in the same second.
export function canStart(spec:StreamSpec,received:number,ms:number,from=1,interpolate=false,
    exclusiveMs=Infinity,seekFrame=0,competingBytes=0) {
  if (!Number.isInteger(received) || received<2 || received>=spec.blocks.length ||
      !Number.isInteger(from) || from<1 || from>=received ||
      !Number.isFinite(ms) || ms<0 || !Number.isSafeInteger(seekFrame) || seekFrame<0) return false;
  let arrived=0,scheduled=-seekFrame;
  for (let i=0;i<received;i++) {
    if (i>=from) arrived+=spec.blocks[i][0];
    scheduled+=spec.blocks[i][1];
  }
  // A wipe is a single finite download. Charge it once, separately
  // from the continuing music stream. Once a shared rate is measured
  // it already includes contention from other in-flight transfers.
  const reserve=Number.isFinite(exclusiveMs) ? ms*competingBytes/arrived : 0;
  let ahead=0;
  for (let i=received;i<spec.blocks.length;i++) {
    const [bytes,frames]=spec.blocks[i];
    ahead+=bytes;
    const transfer=ms*ahead/arrived;
    const shared=Math.max(0,transfer-exclusiveMs);
    // The reader still downloads from byte zero. A saved cursor can fall
    // anywhere inside a block. Count only complete playable half seconds,
    // retaining the look-ahead sample needed for interpolation.
    const available=Math.floor((scheduled-(interpolate?1:0))/(spec.rate/2))*500;
    if ((transfer+shared+reserve)*1.15+160>available) return false;
    scheduled+=frames;
  }
  return true;
}

export type EarlySound=(part:AudioBuffer,duration:number)=>void;

// An upsampling filter may depend on many samples on either side of a
// boundary. Compare a continuous tone with a scheduled split in the same
// offline render. Use the full buffer on devices with a non-local filter.
export async function testUpsampling(rate:number,output:number) {
  if (rate>=output) return true;
  if (typeof OfflineAudioContext==="undefined" || output%2 || rate%2) return false;
  const half=rate/2;
  const ctx=new OfflineAudioContext(2,output/2+2048,output);
  const whole=ctx.createBuffer(1,half+2048,rate);
  const samples=whole.getChannelData(0);
  for (let i=0;i<samples.length;i++) samples[i]=.4*Math.cos(i*.07)+.2*Math.sin(i*.21);
  const part=ctx.createBuffer(1,half+1,rate);
  part.getChannelData(0).set(samples.subarray(0,half+1));
  const merge=ctx.createChannelMerger(2);
  merge.connect(ctx.destination);
  const source=(buffer:AudioBuffer,channel:number)=>{
    const node=ctx.createBufferSource();
    node.buffer=buffer;
    node.connect(merge,0,channel);
    return node;
  };
  source(whole,0).start();
  const first=source(part,1);
  first.start(0,0,.5);
  first.stop(.5);
  source(whole,1).start(.5,.5);
  const audio=await ctx.startRendering();
  const ref=audio.getChannelData(0),split=audio.getChannelData(1);
  for (let i=output/2-256;i<output/2+256;i++)
    if (Math.abs(ref[i]-split[i])>3e-6) return false;
  return true;
}
const upsampling=new Map<string,Promise<boolean>>();

// Keep the original PCM rate. Resampling individual WAVE files with
// decodeAudioData can round each duration and accumulate sample drift.
// Only a complete verified clip can become a looping or cached buffer.
export async function assembleEffect(ctx:AudioContext,loader:EffectLoader,spec:StreamSpec,
    stream:EffectStream,signal:AbortSignal,offer?:EarlySound,protectMusic=false,seekSeconds=0) {
  const {rate,channels,frames}=spec;
  const full=ctx.createBuffer(channels,frames,rate);
  const padding=ctx.sampleRate>rate ? 1 : 0;
  const seekFrame=Math.round(seekSeconds*rate);
  const half=rate/2;
  // Always assemble the entire source for the final handoff, looping and
  // cache. Leave out-of-range positions to the full-buffer player.
  if (!(seekSeconds>=0 && seekFrame<frames) || !Number.isInteger(half)) offer=undefined;
  let enabled=!padding;
  if (offer && padding) {
    const key=rate+"/"+ctx.sampleRate;
    let probe=upsampling.get(key);
    if (!probe) {
      probe=testUpsampling(rate,ctx.sampleRate).catch(()=>false);
      upsampling.set(key,probe);
    }
    void probe.then(ok=>{enabled=ok;});
  }
  // A completed transfer needs no temporary sources. The assembled
  // waveform is also the only source used on later replays.
  let complete=false;
  void stream.complete.then(ok=>{complete=ok;});
  let filled=0,sent=seekFrame,count=0;
  for await (const samples of stream.decode(loader,signal)) {
    signal.throwIfAborted();
    if (samples.length!==spec.blocks[count]?.[1]*channels || filled+samples.length/channels>frames)
      throw new Error("Wrong PCM block length");
    count++;
    for(let ch=0;ch<channels;ch++) {
      const plane=full.getChannelData(ch);
      for(let i=ch,j=filled;i<samples.length;i+=channels) plane[j++]=samples[i]/32768;
    }
    filled+=samples.length/channels;
    if (offer && enabled && !complete && filled<frames) {
      // A large one-shot initially shares the connection with the plate,
      // UI and ambience. Re-evaluate after those readers have finished.
      // Measure the transfer, not how fast the worker decoded a backlog
      // of compressed blocks when the reader skipped a movie.
      if (sent===seekFrame) {
        const recent=Math.max(1,count-3);
        const {from,exclusive}=protectMusic && frames>=10*rate ? stream.musicWindow(count,recent)
          : {from:recent,exclusive:Infinity};
        const reserved=seekFrame ? 0 : stream.competingBytes;
        if (!canStart(stream.currentSpec??spec,count,stream.arrivals[count-1]-stream.arrivals[from-1],from,!!padding,exclusive,seekFrame,reserved)) continue;
      }
      // Keep every segment exactly half a second from the saved frame.
      // Shortening or coalescing the first segment can duplicate a sample
      // on resampling. The extra frame is only for interpolation.
      while (filled-sent>=half+padding) {
        signal.throwIfAborted();
        const segment=ctx.createBuffer(channels,half+padding,rate);
        for(let ch=0;ch<channels;ch++)
          segment.getChannelData(ch).set(full.getChannelData(ch).subarray(sent,sent+half+padding));
        offer(segment,full.duration);
        sent+=half;
      }
    }
  }
  if (filled!==frames) throw new Error("Incomplete PCM effect");
  return full;
}
