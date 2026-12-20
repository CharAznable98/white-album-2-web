// Retain each complete WA2P effect. These additional files let a reader
// verify and play the first half second without waiting for the whole cue.
import { createHash } from "node:crypto";
import { readFile,writeFile } from "node:fs/promises";
import { join } from "node:path";
import { encodePcmBlock } from "./pcm_effects.mjs";

const targets=["00307","00568","00569","01130","01131"].map(id=>"se/root/se"+id+".ogg");
const digest=(bytes,format)=>createHash("sha256").update(bytes).digest(format);

// Release 1797464497778. Each old stream was decoded block by block and
// compared with the PCM source. Pin SHA-256 of the complete original WAV,
// the old compressed file, and JSON.stringify(old StreamSpec) respectively.
// A new recording under the same filename must never inherit that stream.
const previous={
  "se/root/se00307.ogg":["VLr+rRLKGfUlIYCXczFzgjAa6fjuFjlHT0+hNvD8s9w=","wFMRvImBxueUc3WNhTBcN3RTNPSSgju/j4ocfcHipFI=","98A33A2AXiz04eHr7D3lYxOGr76SV10m9/lYzaw7iMg="],
  "se/root/se00568.ogg":["cBAvm5qOf8PDlsUZlFLNrFE6dgOdpjVMTpiZHb9+kd4=","bMPyt8wspt3SkeOpkLMxybYWXnY+LBeZ2YWmDyWX2Ys=","4eAYw0DbAR9nVOFVC/zGvtUCWCs5Ezku5c7h06Aa9i8="],
  "se/root/se00569.ogg":["NgJofKoWUoXIDamjq4zzMMbrgaydJWnbZwbaT2AJ0Sc=","rGUKmSM4p0BT24TFiyQRP8HXncafDwdylt8Vq5XfT98=","cYLYuYcvVZ4SCLefmjaxDdcAOiVEEAhvU+S1awjdMJ0="],
  "se/root/se01130.ogg":["MQ26dB2s+/4iXJMg7dxL/9+i4u69vE4f5BeyGUU9F78=","bc2F4rZeEWz4O2NqUfOb2BMmVDt8v1Y6cSysf1vZRec=","gwzDfqA4RHkAcbg3X3W4MczD4ZmPwCQ/oUc/U2ZupL4="],
  "se/root/se01131.ogg":["eJsXQlumwNnm6z6+QD+X1JDR1MB7fAcCnhWqJshXJCw=","vh+X4QiBTmBXyuhzoO8KDQWMrG0lh/Ny7pF6AfgpMG8=","nqQ2CsbMP4/5jaBXE7aobFeqNOAFG6dIQLEw7rWwo6A="],
};
export function legacyPcm(key,wav) {
  const pins=previous[key];
  if (pins && digest(wav,"base64")===pins[0]) return pins.slice(1);
}

export async function buildPcmStreams(source,dest,pcmEffects) {
  const streams={};
  for (const key of targets) {
    if (!pcmEffects.includes(key)) continue;
    const wav=await readFile(join(source,"assets/audio",key));
    // These files use a 44-byte PCM16 header, followed by PCM and a trailer.
    // Preserve the trailer in the complete fallback only.
    const channels=wav.readUInt16LE(22),rate=wav.readUInt32LE(24),stride=channels*2;
    const frames=wav.readUInt32LE(40)/stride;
    if (wav.toString("latin1",0,4)!=="RIFF" || wav.toString("latin1",8,16)!=="WAVEfmt " ||
        wav.readUInt32LE(16)!==16 || wav.readUInt16LE(20)!==1 || ![1,2].includes(channels) ||
        ![44100,48000].includes(rate) || wav.readUInt32LE(28)!==rate*stride || wav.readUInt16LE(32)!==stride ||
        wav.readUInt16LE(34)!==16 || wav.toString("latin1",36,40)!=="data" ||
        !Number.isSafeInteger(frames) || frames<1 || 44+stride*frames>wav.length)
      throw new Error("Unsupported PCM stream source "+key);
    const blockFrames=rate/2;
    const blocks=[],parts=[];
    for(let start=0;start<frames;) {
      const left=frames-start;
      const count=left<blockFrames*1.5 ? left : blockFrames;
      const data=wav.subarray(44+start*stride,44+(start+count)*stride);
      const segment=Buffer.concat([wav.subarray(0,44),data]);
      segment.writeUInt32LE(segment.length-8,4);
      segment.writeUInt32LE(data.length,40);
      // Each block resets both predictors and the DEFLATE dictionary.
      const bytes=await encodePcmBlock(segment);
      if (!bytes) throw new Error("Incompressible PCM block in "+key);
      blocks.push([bytes.length,count,digest(bytes,"base64")]);
      parts.push(bytes);
      start+=count;
    }
    const packed=Buffer.concat(parts);
    const path="assets/audio/"+key.slice(0,-4)+"-"+digest(packed,"hex").slice(0,16)+".bin";
    const file=join(dest,path);
    await writeFile(file,packed,{flag:"wx"});
    if (!(await readFile(file)).equals(packed)) throw new Error("PCM stream write failed "+path);
    streams[key]={path,rate,channels,frames,blocks,legacy:legacyPcm(key,wav)};
  }
  return streams;
}
