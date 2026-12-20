/** Reversible WA2P filter for the PCM16 WAVE effects stored with .ogg names. */
import { promisify } from "node:util";
import { constants, createDeflate, deflate } from "node:zlib";

const compress = promisify(deflate);
const HEADER = 20;

function layout(wav) {
  if (wav.length < 44 || wav.toString("latin1", 0, 4) !== "RIFF" ||
      wav.toString("latin1", 8, 12) !== "WAVE") return;
  // Some original RIFF lengths include an extra 8 bytes or exclude a
  // trailing record. Validate the data span against the physical file.
  let channels;
  for (let p = 12; p + 8 <= wav.length;) {
    const type = wav.toString("latin1", p, p + 4);
    const size = wav.readUInt32LE(p + 4);
    const start = p + 8;
    if (start + size > wav.length) return;
    if (type === "fmt ") {
      if (channels || size < 16 || wav.readUInt16LE(start) !== 1) return;
      channels = wav.readUInt16LE(start + 2);
      const rate = wav.readUInt32LE(start + 4);
      if ((channels !== 1 && channels !== 2) || !rate || wav.readUInt16LE(start + 14) !== 16 ||
          wav.readUInt16LE(start + 12) !== channels * 2 ||
          wav.readUInt32LE(start + 8) !== rate * channels * 2) return;
    } else if (type === "data") {
      if (!channels || !size || size % (channels * 2)) return;
      return { start, frames: size / (channels * 2), channels };
    }
    p = start + size + (size & 1);
  }
}

// Return undefined when preserving the original file is preferable.
export async function encodePcmEffect(wav, level=1) {
  const info = layout(wav);
  if (!info) return;
  const { start, frames, channels } = info;
  const filtered = Buffer.from(wav);
  for (let c = 0; c < channels; c++) {
    const plane = start + c * 2 * frames;
    let prev = 0, prev2 = 0;
    for (let frame = 0; frame < frames; frame++) {
      const p = start + 2 * (frame * channels + c);
      // First L, then R-L. All prediction errors wrap as signed int16.
      const sample = wav.readUInt16LE(p) - (c ? wav.readUInt16LE(p - 2) : 0);
      const delta = (sample - 2 * prev + prev2) << 16 >> 16;
      const zigzag = (delta << 1) ^ (delta >> 31);
      filtered[plane + frame] = zigzag & 255;
      filtered[plane + frames + frame] = zigzag >>> 8;
      prev2 = prev;
      prev = sample;
    }
  }
  const payload = await compress(filtered, { level });
  if (payload.length + HEADER >= wav.length) return;
  const header = Buffer.alloc(HEADER);
  header.write("WA2P");
  header.writeUInt32LE(wav.length, 4);
  header.writeUInt32LE(start, 8);
  header.writeUInt32LE(frames, 12);
  header.writeUInt32LE(channels, 16);
  return Buffer.concat([header, payload]);
}

// Fit only rows with all 16 preceding samples available. Training on
// artificial silence at every block boundary biases the predictor. The
// first 16 samples still encode and decode with zero-padded history.
const ORDER=16;
function predictor(x) {
  const rows=Array.from({length:ORDER+1},()=>new Float64Array(ORDER+1));
  for (let lag=0;lag<=ORDER;lag++) {
    let sum=0;
    for (let i=ORDER;i<x.length;i++) sum+=x[i]*x[i-lag];
    for (let j=0;j<=ORDER-lag;j++) {
      rows[j][j+lag]=rows[j+lag][j]=sum;
      if (j===ORDER-lag) break;
      // Shifting both columns one sample back adds one product on
      // the left and drops one on the right. Keep the 17-pass fit.
      const first=ORDER-1-j,last=x.length-1-j;
      sum+=x[first]*x[first-lag]-x[last]*x[last-lag];
    }
  }
  // A small diagonal ridge makes the system positive definite even
  // for silence. Column 0 contains the desired output correlations.
  const ridge=Math.max(1,rows[0][0]*1e-10);
  for (let j=1;j<=ORDER;j++) {
    const row=rows[j];
    row[j]+=ridge;
    for (let k=1;k<=ORDER;k++) {
      if (k===j) continue;
      const other=rows[k],scale=other[j]/row[j];
      other[0]-=scale*row[0];
      for(let i=j+1;i<=ORDER;i++) other[i]-=scale*row[i];
    }
  }
  const taps=rows.slice(1).map((row,j)=>row[0]/row[j+1]);
  let shift=15;
  while (shift>0 && taps.some(t=>Math.abs(t)*(1<<shift)>32767)) shift--;
  return {shift,q:taps.map(t=>Math.max(-32768,Math.min(32767,Math.round(t*(1<<shift)))))};
}

// Low residual bytes are often noisy while the upper bytes are almost
// constant. Start a fresh DEFLATE block at each byte plane, preserving
// the dictionary and the single zlib checksum expected by old decoders.
function compressPlanes(filtered,frames,channels,strategy) {
  return new Promise((resolve,reject)=>{
    const writer=createDeflate({level:9,strategy});
    const parts=[];
    writer.on("data",part=>parts.push(part));
    writer.on("error",reject);
    writer.on("end",()=>resolve(Buffer.concat(parts)));
    for(let i=0;i<2*channels;i++) {
      writer.write(filtered.subarray(i===0?0:44+i*frames,44+(i+1)*frames));
      if(i+1<2*channels) writer.flush(constants.Z_BLOCK);
    }
    writer.end(filtered.subarray(44+2*channels*frames));
  });
}

// Same 20-byte geometry as WA2P. Append one shift and 16 signed LE
// coefficients per channel inside the checked zlib stream. Select the
// original filter for blocks where the additional work saves < 2%.
export async function encodePcmBlock(wav) {
  const legacy=await encodePcmEffect(wav,9);
  const info=layout(wav);
  if (!info || info.start!==44 || info.frames<=ORDER ||
      wav.length!==44+2*info.frames*info.channels || wav.readUInt32LE(4)!==wav.length-8 ||
      wav.readUInt32LE(16)!==16) return legacy;
  const {frames,channels}=info;
  const rate=wav.readUInt32LE(24);
  if (![44100,48000].includes(rate) || frames>=rate*.75) return legacy;
  const filtered=Buffer.alloc(wav.length+33*channels);
  wav.copy(filtered,0,0,44);
  for (let c=0;c<channels;c++) {
    const x=new Int16Array(frames);
    for (let i=0;i<frames;i++) x[i]=wav.readInt16LE(44+2*(i*channels+c));
    const {shift,q}=predictor(x);
    const pos=wav.length+33*c,plane=44+2*c*frames;
    filtered[pos]=shift;
    q.forEach((t,j)=>filtered.writeInt16LE(t,pos+1+2*j));
    const scale=1<<shift;
    for (let i=0;i<frames;i++) {
      let sum=0;
      for(let j=0;j<ORDER && j<i;j++) sum+=q[j]*x[i-j-1];
      const delta=(x[i]-Math.round(sum/scale))<<16>>16;
      const z=(delta<<1)^(delta>>31);
      filtered[plane+i]=z&255;
      filtered[plane+frames+i]=z>>>8;
    }
  }
  // Compare in fixed order, including ties, regardless of worker timing.
  const strategies=[constants.Z_DEFAULT_STRATEGY,constants.Z_FILTERED,constants.Z_HUFFMAN_ONLY,constants.Z_RLE];
  const options=await Promise.all(strategies.map(strategy=>compressPlanes(filtered,frames,channels,strategy)));
  const payload=options.reduce((best,next)=>best.length<=next.length ? best : next);
  if (payload.length+HEADER>=(legacy?.length??wav.length)*.98) return legacy;
  const header=Buffer.alloc(HEADER);
  header.write("WA2L");
  header.writeUInt32LE(wav.length,4);
  header.writeUInt32LE(44,8);
  header.writeUInt32LE(frames,12);
  header.writeUInt32LE(channels,16);
  return Buffer.concat([header,payload]);
}
