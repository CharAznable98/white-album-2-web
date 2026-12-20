// The independent Pages verifier uses node:zlib. Also exercise the actual
// client inverse filter on every published effect, including long metadata.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { restoreWave } from "../src/engine/pcm.ts";
import { encodePcmEffect } from "./pcm_effects.mjs";

const sources=JSON.parse(readFileSync("dist/data/manifest.json","utf8")).pcmEffects;
assert(sources?.length>0);
const arrayBuffer=b=>b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength);
let total=0,transport=0,largest=0;
for (const key of sources) {
  const original=readFileSync("public/assets/audio/"+key);
  const packed=readFileSync("dist/assets/audio/"+key.replace(/\.ogg$/,".bin"));
  assert(packed.length<original.length);
  const wav=restoreWave(arrayBuffer(packed));
  assert(Buffer.from(wav).equals(original),key);
  total+=wav.byteLength;
  transport+=packed.byteLength;
  largest=Math.max(largest,packed.length);
}
const example=readFileSync("public/assets/audio/se/root/se00307.ogg");
const packed=await encodePcmEffect(example);
assert(packed);
for (const [offset,value] of [[0,0],[4,0xffffffff],[8,0],[8,48],[12,3],[16,0],[16,1],[16,3]]) {
  const broken=Buffer.from(packed);
  broken.writeUInt32LE(value,offset);
  assert.throws(()=>restoreWave(arrayBuffer(broken)),"accepted invalid field at "+offset);
}
for (const length of [0,20,packed.length-1]) {
  assert.throws(()=>restoreWave(arrayBuffer(packed.subarray(0,length))));
}
const wrong=Buffer.from(packed);
wrong[wrong.length-1]^=1;
assert.throws(()=>restoreWave(arrayBuffer(wrong)));
assert.equal(await encodePcmEffect(Buffer.from("OggS")),undefined);
console.log("Production decoder restored all WAVE bytes and rejected invalid geometry and checksums",
  {effects:sources.length,total,transport,largest});
