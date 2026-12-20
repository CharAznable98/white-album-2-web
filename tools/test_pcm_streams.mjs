// Build a tiny disposable deployment with the real IC/CC stream targets.
// No workspace output, codec tools or complete voice bank are needed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile,mkdir,mkdtemp,readFile,rm,unlink,writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync,deflateSync } from "node:zlib";
import { buildPagesAssets } from "./pages_assets.mjs";
import { encodePcmBlock,encodePcmEffect } from "./pcm_effects.mjs";
import { legacyPcm } from "./pcm_streams.mjs";
import { restoreWave } from "../src/engine/pcm.ts";
import { EffectStream } from "../src/engine/streamEffect.ts";

const root=await mkdtemp(join(tmpdir(),"wa2-pcm-streams-"));
const source=join(root,"source"),output=join(root,"output");
const audio="assets/audio/";
const manifest=join(output,"data/manifest.json");
const versioned=join(output,"data/manifest-test.json");
const verifier=fileURLToPath(new URL("./verify_pages.mjs",import.meta.url));
const hash=(file,format="base64")=>createHash("sha256").update(file).digest(format);
const verify=expectedError=>{
  const result=spawnSync(process.execPath,[verifier,output,source],{encoding:"utf8"});
  assert(!result.error,result.error?.message);
  if (!expectedError) {
    assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,/streamBlocks: 110/);
    assert.match(result.stdout,/manifestFiles: 2/);
  } else {
    assert.notEqual(result.status,0);
    assert.match(result.stderr,expectedError);
  }
};
const check=async (catalog,expectedError)=>{
  // Keep both release URLs in sync when testing a malformed PCM table.
  for (const path of [manifest,versioned]) await writeFile(path,JSON.stringify(catalog));
  verify(expectedError);
};
// Rate, channels, PCM frames, half-second blocks, final block frames.
const geometry={
  "se/root/se00307.ogg":[44100,2,546859,25,17659],
  "se/root/se00568.ogg":[48000,2,682666,28,34666],
  "se/root/se00569.ogg":[48000,1,373175,16,13175],
  "se/root/se01130.ogg":[44100,2,545737,25,16537],
  "se/root/se01131.ogg":[48000,2,378778,16,18778],
};
const keys=Object.keys(geometry);
// Allow minor zlib variation across Node releases. Within one build
// the independently encoded file, block hashes and URL must be identical.
const ceilings={
  "se/root/se00307.ogg":1320000,
  "se/root/se00568.ogg":1480000,
  "se/root/se00569.ogg":301000,
  "se/root/se01130.ogg":785000,
  "se/root/se01131.ogg":838000,
};
const shared=key=>!key.includes("/se0113");
const unpack=b=>Buffer.from(restoreWave(Uint8Array.from(b).buffer));
const rewrap=(block,body)=>Buffer.concat([block.subarray(0,20),deflateSync(body)]);
async function streamSamples(spec,file,valid=true) {
  const old=globalThis.fetch;
  globalThis.fetch=async url=>{
    assert.equal(url,spec.path);
    return new Response(file);
  };
  try {
    const {signal}=new AbortController();
    const stream=new EffectStream(spec,signal,false);
    assert.equal(await stream.complete,valid);
    if (!valid) return;
    const parts=[];
    for await (const pcm of stream.decode({decode:restoreWave},signal)) parts.push(Buffer.from(pcm.buffer,pcm.byteOffset,pcm.byteLength));
    return Buffer.concat(parts);
  } finally {
    globalThis.fetch=old;
  }
}

// Deliberately exceed the signed 32-bit accumulator range, including
// negative predictions. Use BigInt to generate the reference residuals.
function checkAccumulator(block) {
  const raw=unpack(block),body=inflateSync(block.subarray(20));
  const frames=raw.readUInt32LE(40)/2;
  assert.equal(raw.readUInt16LE(22),1);
  body[raw.length]=15;
  for(let j=0;j<16;j++) body.writeInt16LE(32767,raw.length+1+j*2);
  let sum=0n;
  for(let i=0;i<frames;i++) {
    const sample=i%64<32 ? 32767 : -32768;
    const prediction=Number((sum*32767n+16384n)>>15n);
    const delta=(sample-prediction)<<16>>16;
    const z=(delta<<1)^(delta>>31);
    body[44+i]=z&255;
    body[44+frames+i]=z>>>8;
    raw.writeInt16LE(sample,44+2*i);
    sum+=BigInt(sample);
    if (i>=16) sum-=BigInt(raw.readInt16LE(44+2*(i-16)));
  }
  assert(unpack(rewrap(block,body)).equals(raw));
}
try {
  await mkdir(output);
  await mkdir(join(source,"data/scenario"),{recursive:true});
  await writeFile(join(source,"data/manifest.json"),'{"scripts":{"ic":[],"root":[]}}');
  await writeFile(join(output,"index.html"),'<meta name="wa2-build" content="test">');
  for (const bank of ["ic","root"]) {
    for (const group of ["se","voice"])
      await mkdir(join(source,audio,group,bank),{recursive:true});
    for (const key of keys) {
      if (bank==="ic" && !shared(key)) continue;
      const path=audio+key.replace("/root/","/"+bank+"/");
      await copyFile(join("public",path),join(source,path));
    }
    await copyFile(join("public",audio,"voice/root/v00726.ogg"),join(source,audio,"voice",bank,"v00000.ogg"));
  }
  const stats=await buildPagesAssets(source,output,"test");
  assert.deepEqual([stats.pcmStreams.count,stats.pcmStreams.blocks,stats.aliases],[5,110,3]);
  const bytesOnDisk=await readFile(manifest);
  assert((await readFile(versioned)).equals(bytesOnDisk));
  assert.deepEqual([stats.manifestFiles,stats.manifestBytes],[2,2*bytesOnDisk.length]);
  const clean=JSON.parse(bytesOnDisk.toString("utf8"));
  assert.deepEqual(Object.keys(clean.pcmStreams),keys);
  verify();
  await unlink(versioned);
  verify(/Missing versioned manifest/);
  await writeFile(versioned,JSON.stringify({...clean,build:"past"}));
  verify(/Versioned manifest bytes differ/);
  await writeFile(versioned,Buffer.concat([bytesOnDisk,Buffer.from("\n")]));
  verify(/Versioned manifest bytes differ/);
  await writeFile(versioned,bytesOnDisk);
  const stale=join(output,"data/manifest-past.json");
  await copyFile(manifest,stale);
  verify(/Unexpected deployment resource/);
  await unlink(stale);
  const all=[];
  for(const key of keys) {
    const spec=clean.pcmStreams[key];
    const original=await readFile(join(source,audio,key));
    assert.equal(spec.legacy.length,2);
    assert.deepEqual(legacyPcm(key,original),spec.legacy);
    const changed=Buffer.from(original);
    changed[44]^=1;
    assert.equal(legacyPcm(key,changed),undefined);
    assert.equal(clean.audioAliases[key.replace("/root/","/ic/")],shared(key)?key:undefined);
    const fallback=await readFile(join(output,audio,key.replace(".ogg",".bin")));
    assert.equal(fallback.toString("ascii",0,4),"WA2P");
    assert(fallback.equals(await encodePcmEffect(original,1)));
    assert(unpack(fallback).equals(original));
    assert.deepEqual([spec.rate,spec.channels,spec.frames,spec.blocks.length,spec.blocks.at(-1)[1]],
      geometry[key]);
    assert(spec.blocks.slice(0,-1).every(b=>b[1]===spec.rate/2));
    const file=await readFile(join(output,spec.path));
    assert(file.length<=ceilings[key],key+" compression regressed: "+file.length);
    assert.equal(spec.path,audio+key.slice(0,-4)+"-"+hash(file,"hex").slice(0,16)+".bin");
    let pos=0,legacyBytes=0,linear=0;
    const blocks=[],samples=[];
    for(const [length,frames,digest] of spec.blocks) {
      const piece=file.subarray(pos,pos+length);
      assert.equal(hash(piece),digest);
      const raw=unpack(piece);
      assert(piece.equals(await encodePcmBlock(raw)),key+" nondeterministic block at "+pos);
      const old=await encodePcmEffect(raw,9);
      legacyBytes+=old.length;
      if (piece.toString("ascii",0,4)==="WA2L") {
        linear++;
        assert(length<old.length*.98);
      } else assert(piece.equals(old));
      assert.equal(raw.length,44+frames*spec.channels*2);
      assert.equal(raw.readUInt32LE(4),raw.length-8);
      assert.equal(raw.readUInt32LE(40),raw.length-44);
      samples.push(raw.subarray(44));
      blocks.push(piece);
      pos+=length;
    }
    assert.equal(pos,file.length);
    assert(Buffer.concat(samples).equals(original.subarray(44,44+original.readUInt32LE(40))));
    assert((await streamSamples(spec,file)).equals(Buffer.concat(samples)));
    if (key.endsWith("00568.ogg")) {
      assert(file.length<legacyBytes*.86);
      assert(blocks[0].length+blocks[1].length<79000);
    }
    if (key.endsWith("00569.ogg")) {
      assert(file.length<legacyBytes*.93);
      checkAccumulator(blocks[0]);
    }
    console.log(key,{bytes:file.length,legacyBytes,first:blocks[0].length,linear,blocks:blocks.length});
    all.push(blocks);
  }
  const key=keys[0],spec=clean.pcmStreams[key];
  for (const [mutate,reason] of [
    [s=>{s.legacy.reverse();},/Invalid legacy PCM hashes/],
    [s=>{s.blocks.pop();},/Wrong stream block count/],
    [s=>{s.blocks[0][2]="sha256-"+s.blocks[0][2];},/Wrong SHA-256/],
    [s=>{s.frames++;},/Wrong stream geometry/],
    [s=>{s.rate=48000;},/Wrong stream geometry/],
    [s=>{s.blocks[0][1]=24000;},/Wrong frame count/],
    [s=>{s.blocks[2][1]--;},/Wrong frame count/],
    [s=>{s.path="../bad.bin";},/Missing or repeated PCM stream/],
  ]) {
    const catalog=structuredClone(clean);
    mutate(catalog.pcmStreams[key]);
    await check(catalog,reason);
  }
  const missing=structuredClone(clean);
  delete missing.pcmStreams[key];
  await check(missing,/Wrong PCM stream targets/);

  // Re-sign incorrect files so passing their SHA checks alone cannot hide
  // missing samples, wrong positions or a noncanonical RIFF header.
  const badFile=async (parts,reason,tail=Buffer.alloc(0))=>{
    const catalog=structuredClone(clean);
    const entry=catalog.pcmStreams[key];
    const file=Buffer.concat([...parts,tail]);
    entry.path=audio+key.slice(0,-4)+"-"+hash(file,"hex").slice(0,16)+".bin";
    entry.blocks=parts.map((part,i)=>[part.length,spec.blocks[i][1],hash(part)]);
    const tmp=join(output,entry.path);
    await writeFile(tmp,file,{flag:"wx"});
    await check(catalog,reason);
    await unlink(tmp);
  };
  const bytes=all[0];
  await unlink(join(output,spec.path));
  await check(clean,/Missing or repeated PCM stream/);
  await badFile([bytes[1],bytes[0],...bytes.slice(2)],/PCM bytes or block order changed/);
  await badFile(bytes.slice(0,-1),/Wrong stream block count/);
  await badFile(bytes,/Unclaimed stream bytes/,Buffer.from([0]));
  const first=bytes[0],size=first.readUInt32LE(4),body=inflateSync(first.subarray(20));
  assert.equal(first.toString("ascii",0,4),"WA2L");
  for (const offset of [size,size+33]) {
    const broken=Buffer.from(body);
    broken[offset]=16;
    const invalid=rewrap(first,broken);
    assert.throws(()=>unpack(invalid));
    await badFile([invalid,...bytes.slice(1)],/Invalid LPC shift/);
  }
  for (const b of [body.subarray(0,-1),Buffer.concat([body,Buffer.alloc(1)])]) {
    assert.throws(()=>unpack(rewrap(first,b)));
  }
  for (const offset of [3,4,8,12,16]) {
    const altered=Buffer.from(first);
    altered[offset]^=1;
    assert.throws(()=>unpack(altered));
    const corrupt=structuredClone(spec);
    corrupt.blocks[0][2]=hash(altered);
    await streamSamples(corrupt,Buffer.concat([altered,...bytes.slice(1)]),false);
  }
  const badChecksum=Buffer.from(first);
  badChecksum[badChecksum.length-1]^=1;
  assert.throws(()=>unpack(badChecksum));
  const wrong=Buffer.from(restoreWave(Uint8Array.from(bytes[0]).buffer));
  wrong.writeUInt32LE(wrong.length,4);
  await badFile([await encodePcmEffect(wrong,9),...bytes.slice(1)],/Noncanonical block WAV/);
  console.log("Three aliases, five legacy files and 110 independent blocks verified. Mutations rejected.");
} finally {
  await rm(root,{recursive:true,force:true});
}
