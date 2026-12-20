import type { Instruction } from "./flow.ts";
import { readMedia } from "./mediaReader.ts";
import { VoiceIntegrityError } from "./voiceDelivery.ts";

// Only the production manifest has this compact run-length index. The
// player, saves and mixer always refer to individual logical clip URLs.
export type VoiceIndex = {version:1|2;ic:number[];root:number[];revisions?:{ic:string[];root:string[]}};
type Group={url:string;first:number;count:number};
export type VoiceProgress=(done:number,total:number)=>void;
type Transfer={
  controller:AbortController;
  listeners:Set<()=>void>;
  expiry?:ReturnType<typeof setTimeout>;
  requested:number;
  data?:ArrayBuffer;
  ready:number;
  received?:number;
  done:boolean;
  prefetched:boolean;
  delivered?:boolean;
  error?:unknown;
};
const maxBytes=384*1024;

// A real line can join a hint or the tail of an earlier line just before
// that reader's deadline. Give each newly requested, still incomplete clip
// one foreground window without restarting the transfer. Packs hold at most
// 16 clips. Replays of the same clip cannot extend a stalled download.
function deadline(job:Transfer,index?:number) {
  if (index!==undefined) {
    const bit=1<<index;
    if (job.requested&bit) return;
    job.requested|=bit;
  }
  clearTimeout(job.expiry);
  job.expiry=setTimeout(()=>job.controller.abort(new DOMException("Voice pack timed out","TimeoutError")),30000);
}

function bank(scope:"ic"|"root",index:VoiceIndex) {
  const lengths=index[scope], revisions=index.revisions?.[scope];
  if (!Array.isArray(lengths)) throw new Error("配音索引缺失");
  if (index.revisions!==undefined && (index.version!==2 || !Array.isArray(revisions) ||
      revisions.some(id=>typeof id!=="string" || !/^[a-f0-9]{16}$/.test(id))))
    throw new Error("配音版本索引损坏");
  const groups:(Group|undefined)[]=[];
  for(const count of lengths) {
    const first=groups.length;
    if(!Number.isInteger(count) || count<1 || count>16 || first+count>100000)
      throw new Error("配音索引损坏");
    // A pack crossing an ID boundary belongs entirely to its initial block.
    const revision=revisions?.[Math.floor(first/256)];
    const suffix=index.version===2 ? "-"+count+(revision ? "-"+revision : "") : "";
    const url="assets/audio/voice/"+scope+"/p"+String(first).padStart(5,"0")+suffix+".bin";
    const group=count===1 ? undefined : {url,first,count};
    for(let i=0;i<count;i++) groups.push(group);
  }
  if (revisions && revisions.length!==Math.ceil(groups.length/256)) throw new Error("配音版本索引损坏");
  return groups;
}

export async function fetchBytes(url:string,signal:AbortSignal,low=false,progress?:VoiceProgress) {
  return readMedia(url,signal,low,async response=>{
    // Some hosts omit the length or send an encoded representation. Show
    // indeterminate progress for those rather than invent a percentage.
    const size=Number(response.headers.get("Content-Length"));
    if (!progress || !response.body || response.headers.has("Content-Encoding") ||
        !Number.isSafeInteger(size) || size<=0 || size>8*1024*1024) return response.arrayBuffer();
    const stream=response.body.getReader(),data=new Uint8Array(size);
    let used=0;
    try {
      while (true) {
        const {value,done}=await stream.read();
        signal.throwIfAborted();
        if (done) break;
        if (used+value.length>size) throw new VoiceIntegrityError();
        data.set(value,used);
        used+=value.length;
        progress(used,size);
      }
      if (used!==size) throw new VoiceIntegrityError();
      return data.buffer;
    } finally { stream.releaseLock(); }
  });
}

// The unpacker consumes one response, independent of HTTP range support.
// Validate all offsets before publishing any clip. The last one waits for
// EOF, and only a completely received pack enters the compressed cache.
async function receive(response:Response,{count,first,url}:Group,job:Transfer) {
  const reader=response.body?.getReader();
  const header=12+count*4;
  const invalid=()=>new VoiceIntegrityError("配音资源包损坏 "+url);
  if(!reader) throw invalid();
  const size=response.headers.has("Content-Encoding") ? 0 : Number(response.headers.get("Content-Length"));
  const bytes=new Uint8Array(header);
  const view=new DataView(bytes.buffer);
  const at=(i:number)=>view.getUint32(8+i*4,true);
  let used=0, data:Uint8Array<ArrayBuffer>|undefined;
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done) break;
      job.controller.signal.throwIfAborted();
      if(!data) {
        const n=Math.min(header-used,value.length);
        bytes.set(value.subarray(0,n),used);
        if(used+n<header) {used+=n; continue;}
        const total=at(count);
        if(view.getUint32(0)!==0x57413256 || view.getUint32(4,true)!==first ||
           at(0)!==header || total>maxBytes || (size && size!==total)) throw invalid();
        for(let i=0;i<count;i++) if(at(i+1)<at(i)+4) throw invalid();
        data=new Uint8Array(total);
        data.set(bytes);
        job.data=data.buffer;
      }
      if(used+value.length>data.length) throw invalid();
      data.set(value,used);
      used+=value.length;
      job.received=used;
      while(job.ready<count && at(job.ready+1)<=used) {
        if(new DataView(data.buffer).getUint32(at(job.ready))!==0x4f676753) throw invalid();
        job.ready++;
      }
      for(const notify of job.listeners) notify();
    }
    if(!data || used!==data.length) throw invalid();
    return data.buffer;
  } finally {
    reader.releaseLock();
  }
}

export class VoicePacks {
  private banks;
  private pending=new Map<string,Transfer>();
  private cache=new Map<string,ArrayBuffer>();
  private failures=new Set<string>();
  private bytes=0;

  constructor(index:VoiceIndex) {
    if(index?.version!==1 && index?.version!==2) throw new Error("配音索引版本不支持");
    this.banks={ic:bank("ic",index),root:bank("root",index)};
  }

  private lookup(url:string) {
    const match=/^assets\/audio\/voice\/(ic|root)\/v(\d{5})\.ogg$/.exec(url);
    if(!match) return;
    const id=Number(match[2]);
    const group=this.banks[match[1]==="ic"?"ic":"root"][id];
    if(group) return {group,index:id-group.first};
  }

  private async download(group:Group,job:Transfer,low:boolean) {
    const {url}=group;
    const {signal}=job.controller;
    try {
      const key=this.failures.has(url) ? url+"?wa2-retry="+Date.now() : url;
      const data=await readMedia(key,signal,low,response=>receive(response,group,job));
      signal.throwIfAborted();
      // An early clip may already have failed decoding before EOF.
      if(this.pending.get(url)!==job) return;
      this.failures.delete(url);
      // Keep a few recent compressed blocks alongside the separate PCM cache.
      while(this.cache.size && this.bytes+data.byteLength>2*1024*1024) {
        const oldest=this.cache.keys().next().value!;
        this.bytes-=this.cache.get(oldest)!.byteLength;
        this.cache.delete(oldest);
      }
      this.cache.set(url,data);
      this.bytes+=data.byteLength;
    } catch(error) {
      job.error=signal.aborted ? signal.reason : error;
      if(!signal.aborted && this.pending.get(url)===job) {
        this.failures.add(url);
        job.controller.abort();
      }
    } finally {
      clearTimeout(job.expiry);
      if(this.pending.get(url)===job) this.pending.delete(url);
      job.done=true;
      for(const notify of job.listeners) notify();
    }
  }

  private async block(group:Group,signal:AbortSignal,index?:number,progress?:VoiceProgress):Promise<ArrayBuffer> {
    signal.throwIfAborted();
    const {url}=group;
    const cached=this.cache.get(url);
    if(cached) {
      this.cache.delete(url);
      this.cache.set(url,cached);
      return cached;
    }
    let job=this.pending.get(url);
    if(!job) {
      job={controller:new AbortController(),listeners:new Set(),requested:0,ready:0,done:false,prefetched:index===undefined};
      deadline(job,index);
      this.pending.set(url,job);
      void this.download(group,job,index===undefined);
    } else if (index!==undefined && (index>=job.ready || index===group.count-1)) {
      deadline(job,index);
    }
    return new Promise<ArrayBuffer>((resolve,reject)=>{
      const notify=()=>{
        // The caller only needs bytes up to this clip's end offset, not
        // the following clips. Include an in-flight prefetch's progress.
        if (progress && !signal.aborted && job.data && job.received && index!==undefined) {
          const end=new DataView(job.data).getUint32(12+index*4,true);
          progress(Math.min(end,job.received),end);
        }
        if(!signal.aborted && !job.done && (index===undefined || index>=job.ready || index===group.count-1)) return;
        signal.removeEventListener("abort",notify);
        job.listeners.delete(notify);
        if(signal.aborted) {
          reject(signal.reason);
          // A replacement in this event can reuse the same transfer.
          queueMicrotask(()=>{
            if(!job.delivered && !job.listeners.size && this.pending.get(url)===job) {
              this.pending.delete(url);
              job.controller.abort();
            }
          });
        } else if(job.error || !job.data) {
          // Raw consumers of a failed hint need a foreground attempt.
          // Tracked dialogue does that once in AudioManager, sharing the
          // same budget with checksum and decoder errors.
          if (!progress && job.prefetched && index!==undefined && this.failures.has(url) && globalThis.navigator?.onLine!==false)
            resolve(this.block(group,signal,index));
          else reject(job.error);
        } else {
          // A demand reader may already have taken an early clip before
          // the preloader lets go. Keep the tail for the next line.
          if(index!==undefined) job.delivered=true;
          resolve(job.data);
        }
      };
      job.listeners.add(notify);
      signal.addEventListener("abort",notify,{once:true});
      notify();
    });
  }

  decodePacked<T>(url:string,signal:AbortSignal,decode:(bytes:ArrayBuffer)=>Promise<T>,progress?:VoiceProgress) {
    const clip=this.lookup(url);
    if(!clip) return;
    const key=clip.group.url;
    return this.block(clip.group,signal,clip.index,progress).then(async data=>{
      const header=new DataView(data), pos=8+clip.index*4;
      // decodeAudioData can detach its input. Never hand it the cached buffer.
      const raw=data.slice(header.getUint32(pos,true),header.getUint32(pos+4,true));
      signal.throwIfAborted();
      try {
        return await decode(raw);
      } catch(error) {
        // Only invalidate the exact transfer that produced these bytes.
        // Late failures must not evict a healthy replacement or interrupt
        // other clips still being read from the same streaming response.
        const pending=this.pending.get(key);
        if(!signal.aborted && pending?.data===data) {
          this.pending.delete(key);
          this.failures.add(key);
          if(!pending.listeners.size) pending.controller.abort();
        } else if(!signal.aborted && this.cache.get(key)===data) {
          this.bytes-=data.byteLength;
          this.cache.delete(key);
          this.failures.add(key);
        }
        throw error;
      }
    });
  }

  async load(url:string,signal:AbortSignal) {
    return this.decodePacked(url,signal,async bytes=>bytes) ?? fetchBytes(url,signal);
  }

  packed(url:string) {
    return !!this.lookup(url);
  }
  cached(url:string) {
    const clip=this.lookup(url);
    return !!clip && this.cache.has(clip.group.url);
  }

  async preload(url:string,signal:AbortSignal) {
    const clip=this.lookup(url);
    if(!clip || this.cache.has(clip.group.url) || this.failures.has(clip.group.url)) return;
    await this.block(clip.group,signal);
  }
}

// A short look-ahead may cross a silent line, never a decision or scene change.
export function upcomingVoice(ops:Instruction[],pc:number) {
  let lines=0;
  for(let i=pc+1;i<Math.min(ops.length,pc+25);i++) {
    const op=ops[i];
    if(op.t==="effect") {
      if(op.rec.ev==="voice") return op.rec.clip;
    } else if(op.t==="line") {
      if(++lines>=3) return;
    } else if(op.t!=="speaker" && op.t!=="filter") return;
  }
}
