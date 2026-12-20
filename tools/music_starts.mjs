// Extract the prefix from the same response used for the complete track.
// Its last page may continue a packet. Never rewrite flags or checksums.
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";

const maxPrefix=512*1024;
const maxResume=1536*1024;
const crcTable=Uint32Array.from({length:256},(_,i)=>{
  let crc=i<<24;
  for(let bit=0;bit<8;bit++) crc=crc<<1 ^ (crc>>>31)*0x04c11db7;
  return crc;
});

// Decode four seconds past the scheduled handoff. Keep the original
// 12-second metadata shape for the looping part and medium-length intros.
const resumeLimit=total=>total>1_000_000 ? Math.min(maxResume,Math.floor(total*4/5)) : 0;
export function musicStart(bytes,lead=12,total=0) {
  const [first,...resumes]=prefixes(bytes,lead,resumeLimit(total));
  if (resumes.length) first.resumes=resumes;
  return first;
}

// Walk and check each page only once. A damaged later page cannot
// invalidate a shorter prefix that has already passed every check.
function* prefixes(bytes,lead,resumeBytes) {
  if (lead!==12 && lead!==20) return;
  let limit=Math.min(bytes.length,maxPrefix);
  // The identification packet must occupy the entire first Vorbis page.
  if (limit<58 || bytes[5]!==2 || bytes[26]!==1 || bytes[27]!==30 ||
      bytes[28]!==1 || bytes.toString("latin1",29,35)!=="vorbis" ||
      bytes.readUInt32LE(35)!==0 || !bytes[39] || !(bytes[57]&1)) return;
  const rate=bytes.readUInt32LE(40),serial=bytes.readUInt32LE(14);
  if (!rate) return;
  let threshold=BigInt(rate)*BigInt(lead+4);
  let continued=false,last=0n,quick;
  for (let start=0,page=0;start+27<=limit;page++) {
    const flags=bytes[start+5],segments=bytes[start+26];
    if (bytes.toString("latin1",start,start+4)!=="OggS" || bytes[start+4]!==0 ||
        bytes.readUInt32LE(start+14)!==serial || bytes.readUInt32LE(start+18)!==page ||
        flags&~7 || !!(flags&1)!==continued || !!(flags&2)!==(page===0) || !segments) return;
    const payload=start+27+segments;
    if (payload>limit) return;
    let end=payload;
    for(let i=start+27;i<payload;i++) end+=bytes[i];
    if (end>limit) return;
    let crc=0;
    for(let i=start;i<end;i++) {
      const byte=i>=start+22 && i<start+26 ? 0 : bytes[i];
      crc=crc<<8 ^ crcTable[(crc>>>24)^byte];
    }
    if ((crc>>>0)!==bytes.readUInt32LE(start+22)) return;
    // -1 indicates a page with no completed packet. It is not a large
    // unsigned sample count. Granules measure frames, independent of channels.
    const samples=bytes.readBigInt64LE(start+6);
    if (samples!==-1n) {
      if (samples<last || (page===0 && samples!==0n)) return;
      // Fresh long intros can begin at 8 seconds of playable data. Keep
      // the same four seconds of decoder padding as the other cuts.
      if (lead===20 && !quick && samples>=BigInt(rate)*12n && samples<threshold)
        quick={bytes:end,sha256:createHash("sha256").update(bytes.subarray(0,end)).digest("base64")};
      if (samples>=threshold) {
        const sha256=createHash("sha256").update(bytes.subarray(0,end)).digest("base64");
        if (lead===12) yield {bytes:end,sha256};
        else if (lead===20) yield {bytes:end,sha256,lead,...(quick && resumeBytes ? {quick} : {})};
        else yield {lead,bytes:end,sha256};
        if (!resumeBytes || lead===60) return;
        lead=lead===32 ? 60 : 32;
        threshold=BigInt(rate)*BigInt(lead+4);
        if (samples>=threshold) return; // A duplicate cut cannot extend playback.
        limit=Math.min(bytes.length,resumeBytes);
      }
      last=samples;
    }
    if (flags&4) return;
    continued=bytes[payload-1]===255;
    start=end;
  }
}

export async function indexMusicStarts(base,{sound,audioAliases,musicBytes}) {
  const candidates=new Map();
  for (const bank of ["ic","root"]) {
    for (const names of Object.values(sound?.bgm?.[bank]??{})) {
      if (!Array.isArray(names) || ![1,2].includes(names.length) || !names.every(n=>/^bgm\d{5}$/.test(n))) continue;
      const paths=names.map(name=>{
        const key="bgm/"+bank+"/"+name+".ogg";
        return "assets/audio/"+(audioAliases[key]??key);
      });
      const [first,loop]=paths;
      if (first===loop || !paths.every(path=>/^assets\/audio\/bgm\/(?:ic|root)\/bgm\d{5}\.ogg$/.test(path) &&
          Object.hasOwn(musicBytes,path) && Number.isSafeInteger(musicBytes[path]) && musicBytes[path]>0)) continue;
      // A long song cannot reliably catch up with a 20 s head start on
      // a shared link. Short, separate intros already arrive promptly.
      const size=musicBytes[first];
      if (size>=1_000_000 && size<=2_000_000 && !candidates.has(first)) candidates.set(first,20);
      if (loop) {
        if (size>=400_000 && size<1_000_000) candidates.set(first,12);
        // The loop rule wins if a later edition aliases a first part to
        // another song's loop, regardless of catalog iteration order.
        if (musicBytes[loop]>=1_000_000 && musicBytes[loop]<=20_000_000) candidates.set(loop,12);
      }
    }
  }
  const index={},buf=Buffer.alloc(maxResume);
  for (const path of [...candidates.keys()].sort()) {
    const file=await open(join(base,path));
    try {
      const total=musicBytes[path],limit=resumeLimit(total)||maxPrefix;
      let pos=0;
      while (pos<limit) {
        const {bytesRead}=await file.read(buf,pos,limit-pos,pos);
        if (!bytesRead) break;
        pos+=bytesRead;
      }
      const result=musicStart(buf.subarray(0,pos),candidates.get(path),total);
      if (result) index[path]=result;
    } finally {await file.close();}
  }
  return index;
}
