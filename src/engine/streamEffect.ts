import type { EffectLoader } from "./effectLoader.ts";
import { readMedia } from "./mediaReader.ts";

export type StreamSpec={
  path:string;
  rate:number;
  channels:number;
  frames:number;
  blocks:[number,number,string][];
  legacy?:[string,string];
};

const maxPCM=20*1024*1024;
const maxMusicWait=5000;
function valid(spec:StreamSpec) {
  if (!spec || typeof spec.path!=="string" ||
      !/^assets\/audio\/se\/(?:root|ic)\/se\d{5}-[a-f0-9]{16}\.bin$/.test(spec.path) ||
      !Number.isInteger(spec.rate) || spec.rate<8000 || spec.rate>96000 ||
      (spec.channels!==1 && spec.channels!==2) || !Number.isInteger(spec.frames) ||
      spec.frames<1 || spec.frames*spec.channels*2>maxPCM ||
      !Array.isArray(spec.blocks) || !spec.blocks.length || spec.blocks.length>64) return false;
  let remaining=spec.frames;
  for (const block of spec.blocks) {
    if (!Array.isArray(block) || block.length!==3) return false;
    const [length,frames,hash]=block;
    // Both filters store only blocks smaller than their original PCM16 WAVE.
    // A canonical 32-byte digest ends with four significant bits and '='.
    if (!Number.isInteger(frames) || frames<1 || frames>remaining ||
        !Number.isInteger(length) || length<=26 || length>=44+frames*spec.channels*2 ||
        typeof hash!=="string" || !/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(hash)) return false;
    remaining-=frames;
  }
  return remaining===0;
}

export function validatedStreams(index?:Record<string,StreamSpec>):Map<string,StreamSpec> {
  const result=new Map<string,StreamSpec>();
  for (const [key,spec] of Object.entries(index??{})) {
    if (!/^se\/(root|ic)\/se\d{5}\.ogg$/.test(key) || !valid(spec)) continue;
    const url="assets/audio/"+key;
    if (spec.path.startsWith(url.slice(0,-4)+"-")) result.set(url,spec);
  }
  return result;
}

function check(ok:boolean):asserts ok {
  if (!ok) throw new Error("分段音效资源损坏");
}

// This is a local-only alternative encoding. Never request a legacy URL:
// it no longer exists on the server. A waiting update may still have the
// previous controller, so use its exact scope and its own manifest.
async function localEncoding(spec:StreamSpec) {
  const worker=globalThis.navigator?.serviceWorker?.controller;
  if (!worker || !Array.isArray(spec.legacy) || spec.legacy.length!==2 ||
      !spec.legacy.every(hash=>typeof hash==="string" && /^[A-Za-z0-9+/]{43}=$/.test(hash))) return;
  const script=new URL(worker.scriptURL);
  const version=script.searchParams.get("v");
  const scope=new URL("./",document.baseURI).href;
  if (!version || !/^[\w.-]+$/.test(version) || new URL(script.pathname,script).href!==scope+"sw.js") return;
  const name="wa2-web:"+scope+":"+version;
  const [fileHash,specHash]=spec.legacy;
  const revision=Array.from(atob(fileHash).slice(0,8),c=>c.charCodeAt(0).toString(16).padStart(2,"0")).join("");
  const base=spec.path.slice(0,spec.path.lastIndexOf("-"));
  const path=base+"-"+revision+".bin";
  const hit=await caches.match(scope+path,{cacheName:name+":media"});
  if (hit?.status!==200 || hit.redirected || (hit.url && hit.url!==scope+path) ||
      /html/i.test(hit.headers.get("Content-Type") || "") ||
      hit.headers.has("Content-Range") || /no-store/i.test(hit.headers.get("Cache-Control") || "")) return;
  let table=hit.headers.get("X-WA2-PCM");
  if (!table) {
    const prev=await caches.match(scope+"data/manifest.json",{cacheName:name+":shell"});
    table=JSON.stringify((await prev?.json())?.pcmStreams?.[base.slice("assets/audio/".length)+".ogg"]);
  }
  if (!table || table.length>8192 || !await matches(new TextEncoder().encode(table).buffer,specHash)) return;
  const old:StreamSpec=JSON.parse(table);
  if (!valid(old) || old.path!==path || old.rate!==spec.rate || old.channels!==spec.channels ||
      old.frames!==spec.frames || old.blocks.length!==spec.blocks.length ||
      old.blocks.some((block,i)=>block[1]!==spec.blocks[i][1])) return;
  const blob=await hit.blob();
  if (blob.size!==old.blocks.reduce((sum,[size])=>sum+size,0)) return;
  const bytes=await blob.arrayBuffer();
  if (await matches(bytes,fileHash)) return {spec:old,response:new Response(bytes)};
}

async function matches(raw:ArrayBuffer,hash:string) {
  const digest=await crypto.subtle.digest("SHA-256",raw);
  return btoa(String.fromCharCode(...new Uint8Array(digest)))===hash;
}

async function verify(raw:ArrayBuffer,frames:number,channels:number,hash:string) {
  check(await matches(raw,hash));
  // Limit allocations in the worker before handing it an untrusted header.
  const v=new DataView(raw);
  const format=v.getUint32(0);
  check(format===0x57413250 || (format===0x5741324c && frames>16 && frames<36000));
  check(v.getUint32(4,true)===44+frames*channels*2 &&
    v.getUint32(8,true)===44 && v.getUint32(12,true)===frames && v.getUint32(16,true)===channels);
}

function samples(wav:ArrayBuffer,frames:number,{rate,channels}:StreamSpec) {
  const v=new DataView(wav), size=frames*channels*2;
  check(wav.byteLength===size+44 && v.getUint32(0)===0x52494646 && v.getUint32(4,true)===size+36 &&
    v.getUint32(8)===0x57415645 && v.getUint32(12)===0x666d7420 && v.getUint32(16,true)===16 &&
    v.getUint16(20,true)===1 && v.getUint16(22,true)===channels && v.getUint32(24,true)===rate &&
    v.getUint32(28,true)===rate*channels*2 && v.getUint16(32,true)===channels*2 &&
    v.getUint16(34,true)===16 && v.getUint32(36)===0x64617461 && v.getUint32(40,true)===size);
  return new Int16Array(wav,44);
}

// The fetch and playback have separate owners. A hint can finish before
// playback starts, or playback can claim its first verified block in flight.
export class EffectStream {
  // Expected finite image transfer before this stream begins sharing
  // the link with music. Used only to select the first playable block.
  competingBytes=0;
  readonly complete:Promise<boolean>;
  readonly arrivals:number[]=[];
  private readonly request:StreamSpec;
  private spec:StreamSpec;
  private data:ArrayBuffer[]=[];
  private failure?:unknown;
  private waiting=new Set<()=>void>();

  uses(spec:StreamSpec) { return this.request===spec; }
  get currentSpec() { return this.spec; }

  // Exclude the first block (possibly in flight before the intro) and
  // short bursts from a local cache. Count only verified network progress.
  bytesSince(start:number) {
    const first=this.arrivals.findIndex(t=>t>=start);
    if (first<0 || this.arrivals[this.arrivals.length-1]-this.arrivals[first]<750) return 0;
    let bytes=0;
    for (let i=first+1;i<this.arrivals.length;i++) bytes+=this.spec.blocks[i][0];
    return bytes;
  }

  constructor(spec:StreamSpec,signal:AbortSignal,low:boolean) {
    this.request=this.spec=spec;
    this.complete=this.download(signal,low).then(()=>true,error=>{
      this.failure=error??new Error("分段音效加载失败");
      this.notify();
      return false;
    });
  }

  private notify() {
    for (const wake of this.waiting) wake();
  }

  private sharingAt?:number;
  // If a long effect is the only cold resource, the first blocks can
  // arrive at twice the sustained rate once the music request joins.
  // After the measurement window moves past that request, use the
  // observed rate directly. A stopped or muted song needs no reserve.
  musicWindow(count:number,from:number) {
    if (this.sharingAt===undefined) return {from,exclusive:maxMusicWait};
    // Discard any block straddling the start of music. Once a whole
    // block has arrived on the shared link, measure only that link.
    for (let i=from;i<count;i++)
      if (this.arrivals[i-1]>=this.sharingAt) return {from:i,exclusive:Infinity};
    return {from,exclusive:Math.max(0,this.sharingAt-performance.now())};
  }

  // Leave up to 8.5 verified seconds of headroom (160 kB/s plus jitter).
  // A short or already buffered cue never delays music.
  async beforeMusic(signal:AbortSignal,measure=false) {
    const {frames,rate}=this.spec;
    if (frames<10*rate || signal.aborted) return;
    let count=0,buffered=0,bytes=0;
    const enough=()=>{
      const {blocks}=this.spec;
      while (count<this.arrivals.length) {
        if (count) bytes+=blocks[count][0];
        buffered+=blocks[count++][1];
      }
      // Ignore request setup and the first block. Four verified blocks
      // can establish headroom even with no browser network estimate.
      if (measure && count>=4 && bytes>=100000 &&
          bytes>=350*(this.arrivals[count-1]-this.arrivals[0])) return true;
      return this.failure!==undefined || buffered>=8.5*rate;
    };
    this.sharingAt=performance.now();
    if (enough()) return;
    this.sharingAt+=maxMusicWait;
    await new Promise<void>(resolve=>{
      const done=()=>{
        clearTimeout(limit);
        this.waiting.delete(progress);
        signal.removeEventListener("abort",done);
        resolve();
      };
      const progress=()=>{if (enough()) done();};
      const limit=setTimeout(done,maxMusicWait);
      this.waiting.add(progress);
      signal.addEventListener("abort",done,{once:true});
    });
    this.sharingAt=signal.aborted ? -Infinity : performance.now();
  }

  private async download(signal:AbortSignal,low:boolean) {
    check(valid(this.spec));
    signal.throwIfAborted();
    const local=this.spec.legacy ? await localEncoding(this.spec).catch(()=>undefined) : undefined;
    signal.throwIfAborted();
    // Commit once, before publishing any bytes. The sample boundaries
    // and the logical request identity stay fixed across this decision.
    if (local) this.spec=local.spec;
    const {path,blocks,channels}=this.spec;
    const total=blocks.reduce((sum,[size])=>sum+size,0);
    const consume=async (response:Response)=>{
      const reader=response.body?.getReader();
      check(!!reader);
      const cancel=()=>{ void reader.cancel().catch(()=>{}); };
      signal.addEventListener("abort",cancel,{once:true});
      try {
        signal.throwIfAborted();
        const size=response.headers.get("Content-Length");
        check(response.status===200 && (size===null || response.headers.has("Content-Encoding") || Number(size)===total));
        let index=0,used=0,block=new Uint8Array(blocks[0][0]);
        for (;;) {
          const {done,value}=await reader.read();
          signal.throwIfAborted();
          if (done) break;
          for (let offset=0;offset<value.length;) {
            check(index<blocks.length);
            const n=Math.min(block.length-used,value.length-offset);
            block.set(value.subarray(offset,offset+n),used);
            used+=n;
            offset+=n;
            if (used!==block.length) continue;
            const [,frames,hash]=blocks[index++];
            await verify(block.buffer,frames,channels,hash);
            signal.throwIfAborted();
            if (index<blocks.length) {
              this.arrivals.push(performance.now());
              this.data.push(block.buffer);
              this.notify();
              block=new Uint8Array(blocks[index][0]);
              used=0;
            }
          }
        }
        // Never release the last block until an exact EOF rules out a tail.
        check(index===blocks.length);
        this.arrivals.push(performance.now());
        this.data.push(block.buffer);
        this.notify();
      } catch (error) {
        cancel();
        throw error;
      } finally {
        signal.removeEventListener("abort",cancel);
        reader.releaseLock();
      }
    };
    if (local) return consume(local.response);
    return readMedia(path,signal,low,consume);
  }

  async *decode(loader:EffectLoader,signal:AbortSignal):AsyncGenerator<Int16Array> {
    check(valid(this.spec));
    for (const [index,[,frames]] of this.spec.blocks.entries()) {
      signal.throwIfAborted();
      if (this.failure===undefined && !this.data[index]) {
        await new Promise<void>(resolve=>{
          const wake=()=>{
            signal.removeEventListener("abort",wake);
            this.waiting.delete(wake);
            resolve();
          };
          this.waiting.add(wake);
          signal.addEventListener("abort",wake,{once:true});
        });
      }
      signal.throwIfAborted();
      if (this.failure!==undefined) throw this.failure;
      // EffectLoader transfers its input. Preserve the bytes for replay.
      const wav=await loader.decode(this.data[index].slice(0),signal);
      signal.throwIfAborted();
      if (this.failure!==undefined) throw this.failure;
      yield samples(wav,frames,this.spec);
    }
  }
}
