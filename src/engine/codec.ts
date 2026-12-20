// RIFF effects and Ogg Vorbis clips share a legacy .ogg URL suffix.
type Pcm = {failed?:boolean; channelData:Float32Array[]; sampleRate:number; samplesDecoded:number};

let waitingForControl=false;
function cacheFirstDecoder(url:string) {
  const sw=globalThis.navigator?.serviceWorker;
  if (!sw || sw.controller || waitingForControl) return;
  waitingForControl=true;
  // The first worker can start before clients.claim(). Reuse its HTTP
  // cache entry through the new controller for subsequent offline workers.
  sw.addEventListener("controllerchange",()=>{
    if (sw.controller) void fetch(url,{cache:"force-cache"}).then(r=>r.arrayBuffer()).catch(()=>{});
  },{once:true});
}

function vorbis(context:AudioContext,raw:ArrayBuffer,signal:AbortSignal):Promise<AudioBuffer> {
  return new Promise((resolve,reject)=>{
    // Resolve the bundled URL only on fallback. Plain Node imports used by
    // audio tests must not evaluate the browser worker module.
    const url=import.meta.glob<string>("./vorbis.worker.ts",{
      eager:true,query:"?worker&url",import:"default",
    })["./vorbis.worker.ts"];
    const worker=new Worker(url,{type:"module"});
    cacheFirstDecoder(url);
    const close=()=>{
      clearTimeout(timeout);
      signal.removeEventListener("abort",cancel);
      worker.terminate();
    };
    const fail=()=>{close(); reject(new Error("Unable to decode Ogg Vorbis"));};
    const cancel=()=>{close(); reject(new DOMException("Cancelled","AbortError"));};
    const timeout=setTimeout(fail,30000);
    signal.addEventListener("abort",cancel,{once:true});
    worker.onerror=fail;
    worker.onmessageerror=fail;
    worker.onmessage=({data}:MessageEvent<Pcm>)=>{
      if (data.failed) return fail();
      close();
      try {
        const buffer=context.createBuffer(data.channelData.length,data.samplesDecoded,data.sampleRate);
        data.channelData.forEach((channel,i)=>buffer.getChannelData(i).set(channel));
        resolve(buffer);
      } catch(error) { reject(error); }
    };
    worker.postMessage(raw,[raw]);
  });
}

let nativeVorbis:boolean|undefined;
// All shipped voice recordings contain audible samples. Leave music, sound
// effects and intentionally partial music prefixes out of this check.
// Tolerate Vorbis block padding and browser sample-rate conversion.
export function playableVoice(buffer:AudioBuffer,seconds:number) {
  if (!(Math.abs(buffer.duration-seconds)<.06)) return false;
  for(let i=0;i<buffer.numberOfChannels;i++) {
    const samples=buffer.getChannelData(i);
    for(let j=0;j<samples.length;j++) if(Math.abs(samples[j])>1e-5) return true;
  }
  return false;
}

export async function decodeClip(context:AudioContext, raw:ArrayBuffer, signal:AbortSignal,voiceSeconds?:number) {
  signal.throwIfAborted();
  if(raw.byteLength<4 || new DataView(raw).getUint32(0)!==0x4f676753)
    return context.decodeAudioData(raw);
  if(nativeVorbis!==false) {
    // decodeAudioData detaches its input, including on some failed decodes.
    try {
      const result=await context.decodeAudioData(nativeVorbis && !voiceSeconds ? raw : raw.slice(0));
      nativeVorbis=true;
      if (!voiceSeconds || playableVoice(result,voiceSeconds)) return result;
    } catch(error) {
      if((nativeVorbis && !voiceSeconds) || raw.byteLength===0) throw error;
    }
  }
  signal.throwIfAborted();
  const result=await vorbis(context,raw,signal);
  if (voiceSeconds && !playableVoice(result,voiceSeconds)) throw new Error("Invalid decoded voice");
  // One bad native result must not force all subsequent voices onto workers.
  nativeVorbis??=false;
  return result;
}
