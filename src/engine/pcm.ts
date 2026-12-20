import { unzlibSync } from "fflate";

// WA2P is a reversible filter around a complete WAVE file. The RIFF
// metadata can include nonstandard length fields or a long trailer.
function requireValid(ok:boolean):asserts ok {
  if (!ok) throw new Error("音效资源损坏");
}
function checksum(bytes:Uint8Array) {
  let a=1,b=0;
  for (let i=0;i<bytes.length;) {
    const end=Math.min(i+5552,bytes.length);
    while (i<end) { a+=bytes[i++]; b+=a; }
    a%=65521;
    b%=65521;
  }
  return ((b<<16)|a)>>>0;
}
// WA2L uses independent signed channels. Keep the full dot product as
// a Number (at most 16 * 32768^2), never a 32-bit shift or Math.imul.
// Only the reconstructed sample wraps to int16. Each channel starts
// with 16 zeros and then reads only samples decoded in this block.
function restoreLinear(filtered:Uint8Array,prefix:DataView,size:number,frames:number,channels:number) {
  const rate=prefix.getUint32(24,true);
  requireValid(prefix.getUint32(4,true)===size-8 && prefix.getUint32(12)===0x666d7420 &&
    prefix.getUint32(16,true)===16 && (rate===44100 || rate===48000) && frames<rate*.75 &&
    prefix.getUint32(28,true)===rate*channels*2 && prefix.getUint16(32,true)===channels*2);
  const wav=new ArrayBuffer(size);
  new Uint8Array(wav).set(filtered.subarray(0,44));
  const data=new DataView(wav);
  const history=new Int16Array(frames+16),q=new Int16Array(16);
  for (let c=0;c<channels;c++) {
    const pos=size+c*33,shift=filtered[pos],plane=44+2*c*frames;
    requireValid(shift<=15);
    const scale=1<<shift;
    for(let j=0;j<16;j++) q[j]=prefix.getInt16(pos+1+j*2,true);
    for(let i=0,p=44+2*c;i<frames;i++,p+=channels*2) {
      let sum=0;
      for(let j=0;j<16;j++) sum+=q[j]*history[i+15-j];
      const z=filtered[plane+i] | (filtered[plane+frames+i]<<8);
      history[i+16]=Math.round(sum/scale)+((z>>>1)^-(z&1));
      data.setInt16(p,history[i+16],true);
    }
  }
  return wav;
}
export function restoreWave(raw:ArrayBuffer):ArrayBuffer {
  const view=new DataView(raw);
  requireValid(raw.byteLength>26);
  const linear=view.getUint32(0)===0x5741324c; // WA2L
  requireValid(linear || view.getUint32(0)===0x57413250);
  const size=view.getUint32(4,true), start=view.getUint32(8,true);
  const frames=view.getUint32(12,true), channels=view.getUint32(16,true);
  requireValid(size>raw.byteLength && size<=20*1024*1024 && start>=44 &&
    frames>0 && (channels===1 || channels===2) && start+2*frames*channels<=size);
  if (linear) requireValid(start===44 && frames>16 && frames<36000 && size===44+2*frames*channels);
  const span=size+(linear?33*channels:0);
  // fflate's synchronous zlib decoder bounds its output with the supplied
  // buffer but does not check the Adler-32 trailer. Reject overflow too.
  const filtered=unzlibSync(new Uint8Array(raw,20),{out:new Uint8Array(span+1)});
  requireValid(filtered.byteLength===span && checksum(filtered)===view.getUint32(raw.byteLength-4));
  const prefix=new DataView(filtered.buffer,filtered.byteOffset,span);
  requireValid(prefix.getUint32(0)===0x52494646 && prefix.getUint32(8)===0x57415645 &&
    prefix.getUint32(start-8)===0x64617461 && prefix.getUint32(start-4,true)===frames*channels*2);
  let fmt=12;
  while (fmt+8<start && prefix.getUint32(fmt)!==0x666d7420) {
    const n=prefix.getUint32(fmt+4,true);
    fmt+=8+n+(n&1);
  }
  requireValid(fmt+24<=start-8 && prefix.getUint16(fmt+8,true)===1 &&
    prefix.getUint16(fmt+10,true)===channels && prefix.getUint16(fmt+22,true)===16);
  if (linear) return restoreLinear(filtered,prefix,size,frames,channels);
  const wav=new ArrayBuffer(size);
  const bytes=new Uint8Array(wav);
  bytes.set(filtered.subarray(0,start));
  const end=start+frames*channels*2;
  bytes.set(filtered.subarray(end),end);
  const data=new DataView(wav);
  for (let c=0;c<channels;c++) {
    const base=start+2*c*frames;
    let prev=0,prev2=0;
    for(let i=0,p=start+2*c;i<frames;i++,p+=channels*2) {
      const z=filtered[base+i] | (filtered[base+frames+i]<<8);
      const sample=(2*prev-prev2+((z>>>1)^-(z&1))) & 65535;
      data.setUint16(p,c ? sample+data.getUint16(p-2,true) : sample,true);
      prev2=prev;
      prev=sample;
    }
  }
  return wav;
}
