import { readMedia } from "./mediaReader.ts";

/** The release index cuts the original Ogg immediately after a complete page. */
type Prefix={bytes:number;sha256:string};
type ResumePrefix=Prefix & {lead:32|60};
export type MusicStart=Prefix & {lead?:20;quick?:Prefix;resumes?:ResumePrefix[]};
export type OfferMusic=(raw:ArrayBuffer,until?:number)=>void;

// Select one cut of the same response. Keep the short cut for a fresh
// song. A loop opened directly has no preceding intro to cover its load.
export function resumePrefix(start:MusicStart,seek:number,directLoop:boolean) {
  if ((!directLoop && !seek) || !Array.isArray(start.resumes)) return start;
  let best:MusicStart|ResumePrefix=start;
  for (const next of start.resumes) {
    if ((best.lead??12)-seek>=18) break;
    if ((next?.lead===32 || next?.lead===60) && next.lead>(best.lead??12) &&
        Number.isSafeInteger(next.bytes) && next.bytes>best.bytes && next.bytes<=1536*1024 &&
        /^[A-Za-z0-9+/]{43}=$/.test(next.sha256)) best=next;
  }
  return best;
}

// The first part has no playing intro to cover a slow download. Recheck
// on subsequent chunks if the opening shared the link with other assets.
// Leave 25% for variability and a second for decode and scheduling.
export function canLead(used:number,total:number,elapsedMs:number,seconds:number) {
  return used>0 && used<total && elapsedMs>=120 &&
    elapsedMs*(total-used)*1.25/used+1000<=seconds*1000;
}

export function nextBridge(start:MusicStart,total:number) {
  const bridge=start.resumes?.[0];
  if (bridge?.lead===32 && Number.isSafeInteger(bridge.bytes) && bridge.bytes>start.bytes &&
      bridge.bytes<=Math.min(total*.8,1536*1024) && /^[A-Za-z0-9+/]{43}=$/.test(bridge.sha256))
    return bridge;
}

// Fresh long intros only. The 32-second cut already used by saves can
// cover the rest of a slow response. Check BOTH deadlines before using a
// shorter cut. Keep the complete download within the playback watchdog.
export function introPlan(start:MusicStart,total:number,used:number,ms:number) {
  if (start.lead!==20 || ms<400 || used>=total) return;
  const bridge=nextBridge(start,total);
  if (!bridge || !canLead(used,total,ms,30)) return;
  if (used>=bridge.bytes) return {first:bridge};
  if (used>=start.bytes)
    return canLead(used,bridge.bytes,ms,20) ? {first:start,bridge} : undefined;
  const cut=start.quick;
  if (cut && Number.isSafeInteger(cut.bytes) && cut.bytes>0 && cut.bytes<=used &&
      /^[A-Za-z0-9+/]{43}=$/.test(cut.sha256) && canLead(used,bridge.bytes,ms,8))
    return {first:{...cut,lead:8},bridge};
}

export async function fetchMusic(url:string,signal:AbortSignal,total:number,start:MusicStart|ResumePrefix,
  offer?:OfferMusic,lead=0,extend=false):Promise<ArrayBuffer> {
  // Bound the single allocation even for a corrupt release index.
  const invalid=()=>new Error("背景音乐长度异常 "+url);
  if (!Number.isSafeInteger(total) || total<=0 || total>64*1024*1024) throw invalid();
  return readMedia(url,signal,!offer,async response=>{
    const reader=response.body?.getReader();
    if (!reader) throw invalid();
    const cancel=()=>{void reader.cancel().catch(()=>{});};
    signal.addEventListener("abort",cancel,{once:true});
    let active=true,used=0,offered=false,bridge:ResumePrefix|undefined;
    const began=performance.now();
    try {
      signal.throwIfAborted();
      const length=response.headers.get("Content-Length");
      if (response.status!==200 || (length!==null && !response.headers.has("Content-Encoding") &&
          Number(length)!==total)) throw invalid();
      const data=new Uint8Array(total);
      const end=start?.bytes;
      const limit=start?.lead===32 || start?.lead===60 ? Math.min(total*.8,1536*1024) : 512*1024;
      const verify=async (cut:Prefix,until?:number)=>{
        // decodeAudioData can detach this buffer. The complete Ogg must
        // remain intact, including its original page flags and checksums.
        const raw=data.buffer.slice(0,cut.bytes);
        const hash=await crypto.subtle.digest("SHA-256",raw);
        if (active && used<total && !signal.aborted &&
            btoa(String.fromCharCode(...new Uint8Array(hash)))===cut.sha256) await offer?.(raw,until);
      };
      for (;;) {
        const {done,value}=await reader.read();
        signal.throwIfAborted();
        if (done) break;
        if (value.length>total-used) throw invalid();
        data.set(value,used);
        used+=value.length;
        // Each cut is offered once, without blocking the network reader.
        if (!offer || used>=total || !Number.isSafeInteger(end) || end<=0 || end>limit) continue;
        if (!offered) {
          const elapsed=performance.now()-began;
          if (end<=used && (!lead || canLead(used,total,elapsed,lead))) {
            offered=true;
            if (!lead && extend && start.lead===undefined) bridge=nextBridge(start,total);
            void verify(start).catch(()=>{});
          } else if (lead===20 && start.lead===20) {
            const plan=introPlan(start,total,used,elapsed);
            if (!plan) continue;
            offered=true;
            bridge=plan.bridge;
            void verify(plan.first,plan.first.lead).catch(()=>{});
          }
        }
        if (bridge && used>=bridge.bytes) {
          void verify(bridge,bridge.lead).catch(()=>{});
          bridge=undefined;
        }
      }
      if (used!==total) throw invalid();
      return data.buffer;
    } catch (error) {
      cancel();
      throw error;
    } finally {
      active=false;
      signal.removeEventListener("abort",cancel);
      reader.releaseLock();
    }
  });
}
