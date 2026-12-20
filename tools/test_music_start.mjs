import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {setImmediate as turn} from "node:timers/promises";
import {canLead,fetchMusic,introPlan,nextBridge,resumePrefix} from "../src/engine/musicStart.ts";
import {musicStart} from "./music_starts.mjs";
import {AudioManager} from "../src/engine/audio.ts";

// The same transfer can begin too slowly, recover, and still leave
// enough margin to start listening before the last byte arrives.
assert(!canLead(438233,1947192,99,20),"cached or very fast response");
assert(canLead(438233,1947192,3200,20));
assert(!canLead(438233,1947192,5600,20));
assert(canLead(1200000,1947192,15300,20));
assert(!canLead(1200000,1947192,15300,12));
assert(!canLead(1947192,1947192,30000,20));

// The actual IC 1004 loop. Resolve the first whole page at or after 16 s
// independently of the release manifest, without decoding or modifying it.
const path="assets/audio/bgm/ic/bgm00003.ogg";
const file=readFileSync(new URL("../public/"+path,import.meta.url));
const total=file.length;
let end=0,rate=0;
while (end<total) {
  const page=end,body=page+27+file[page+26];
  assert.equal(file.toString("ascii",page,page+4),"OggS");
  if (!page) rate=file.readUInt32LE(body+12);
  end=body+file.subarray(page+27,body).reduce((sum,n)=>sum+n,0);
  if (Number(file.readBigInt64LE(page+6))>=16*rate) break;
}
assert(rate>0 && end<total);
const prefix=file.subarray(0,end);
const spec={bytes:end,sha256:createHash("sha256").update(prefix).digest("base64")};
{
  const cuts=[{...spec,lead:32,bytes:610000},{...spec,lead:60,bytes:1110000}];
  const index={...spec,resumes:cuts};
  assert.equal(resumePrefix(index,0,false),index);
  assert.equal(resumePrefix(index,0,true),cuts[0]);
  assert.equal(resumePrefix(index,1.675,true),cuts[0]);
  assert.equal(resumePrefix(index,14,true),cuts[0]);
  assert.equal(resumePrefix(index,38.675,true),cuts[1]);
  assert.equal(resumePrefix({...index,lead:20},1.675,false).lead,20);
  assert.equal(resumePrefix({...index,lead:20},6,false),cuts[0]);
  assert.equal(resumePrefix(spec,38.675,true),spec);
  const malformed={...index,resumes:[null,{...cuts[0],bytes:spec.bytes},
    {...cuts[0],sha256:"broken"},{...cuts[1],bytes:1572865},{...cuts[0],lead:90}]};
  assert.equal(resumePrefix(malformed,38.675,true),malformed);
}
const fetch=globalThis.fetch,digest=crypto.subtle.digest.bind(crypto.subtle);

// The mock intentionally does not forward signal to the stream. Aborting
// a pending read must still release the reader and terminate the producer.
function job({start=spec,headers={},status=200,onOffer,hash=digest}={}) {
  const abort=new AbortController(),offers=[];
  const hashed=Promise.withResolvers();
  let input,requests=0,cancels=0,hashes=0;
  const body=new ReadableStream({
    start(c){input=c;},
    cancel(){cancels++;},
  });
  globalThis.fetch=async (url,init)=>{
    requests++;
    assert.equal(url,path);
    assert.equal(init.signal,abort.signal);
    assert.equal(init.priority,"auto");
    assert.equal(new Headers(init.headers).has("Range"),false);
    return new Response(body,{status,headers});
  };
  crypto.subtle.digest=async (...args)=>{
    hashes++;
    try {return await hash(...args);}
    finally {hashed.resolve();}
  };
  const result=fetchMusic(path,abort.signal,total,start,raw=>{
    offers.push(Buffer.from(raw.slice(0)));
    return onOffer?.(raw);
  });
  return {
    input,result,offers,abort,
    async verified(){await hashed.promise;await turn();},
    async finish(from=end){
      input.enqueue(file.subarray(from));
      input.close();
      const data=await result;
      assert(data instanceof ArrayBuffer && Buffer.from(data).equals(file),"altered full Ogg");
      assert.equal(requests,1);
      assert.equal(cancels,0);
      assert.equal(body.locked,false);
    },
    counts:()=>[requests,cancels,hashes,offers.length],
  };
}

try {
  // One HTTP body, no Range or re-encoding. Reproduce the arrival
  // clocks independently of digest/decoder completion or local CPU speed.
  {
    const song=readFileSync("public/assets/audio/bgm/root/bgm00012.ogg");
    const start=musicStart(song,20,song.length),length=song.length;
    const quick=start.quick,bridge=start.resumes[0];
    assert.equal(introPlan(start,length,quick.bytes,380),undefined);
    assert.equal(introPlan(start,length,quick.bytes-1,1600),undefined);
    assert.equal(introPlan(start,length,quick.bytes,2000).first.lead,8);
    assert.equal(introPlan(start,length,quick.bytes,5900),undefined);
    assert.equal(introPlan(start,length,420000,8400).first.lead,20);
    assert.equal(introPlan(start,length,bridge.bytes,11500).first.lead,32);
    for (const invalid of [{...bridge,bytes:start.bytes},{...bridge,bytes:length},
        {...bridge,lead:60},{...bridge,sha256:"?"},null])
      assert.equal(nextBridge({...start,resumes:[invalid]},length),undefined);
    for (const mode of ["fresh","damaged","loop","disabled","aborted","seek","fast"]) {
      const ctrl=new AbortController(),offered=[];
      const isLoop=mode==="loop" || mode==="disabled";
      const record=isLoop ? musicStart(song,12,length) : start;
      const {promise:ready,resolve:open}=Promise.withResolvers();
      const extended=Promise.withResolvers();
      const hashes=[];
      crypto.subtle.digest=(...args)=>{
        const result=digest(...args);
        hashes.push(result);
        return result;
      };
      let pipe,requests=0,time=0;
      globalThis.fetch=async (_,options)=>{
        requests++;
        assert(!new Headers(options.headers).has("Range"));
        return new Response(new ReadableStream({start(c){pipe=c;}}));
      };
      const tick=performance.now;
      performance.now=()=>time;
      try {
        const playback=fetchMusic(path,ctrl.signal,length,record,(raw,until)=>{
          assert.deepEqual(Buffer.from(raw),song.subarray(0,raw.byteLength));
          offered.push(until??record.lead??12);
          if (until===32) extended.resolve();
          structuredClone(raw,{transfer:[raw]});
          open();
        },isLoop ? 0 : mode==="seek" ? 19 : 20,mode==="loop");
        await turn();
        time=mode==="fast" ? 120 : 2000;
        const part=song.subarray(0,quick.bytes);
        const body=Buffer.from(part);
        if (mode==="damaged") body[body.length-1]^=1;
        pipe.enqueue(body);
        if (["fresh","aborted"].includes(mode)) await ready;
        if (mode==="aborted") {
          ctrl.abort();
          await assert.rejects(playback,{name:"AbortError"});
          assert.deepEqual(offered,[8]);
          continue;
        }
        await turn();
        time=mode==="fast" ? 400 : 4200;
        pipe.enqueue(song.subarray(quick.bytes,record.bytes));
        if (!["damaged","fresh"].includes(mode)) await ready;
        time=6100;
        pipe.enqueue(song.subarray(record.bytes,bridge.bytes));
        if (mode==="fresh" || mode==="loop") await extended.promise;
        await turn();
        await Promise.all(hashes);
        await turn();
        assert.equal(hashes.length,["fresh","damaged","loop"].includes(mode) ? 2 : 1);
        pipe.enqueue(song.subarray(bridge.bytes));
        pipe.close();
        const raw=Buffer.from(await playback);
        if(mode!=="damaged") assert.deepEqual(raw,song);
        assert.equal(requests,1);
        assert.deepEqual(offered,({fresh:[8,32],damaged:[],loop:[12,32],
          disabled:[12],seek:[20],fast:[20]})[mode],mode);
      } finally {performance.now=tick;delete crypto.subtle.digest;ctrl.abort();}
    }
  }
  // Saved positions use the original response too. Only the declared
  // resume cuts may exceed 512 KiB or be offered before EOF.
  for (const [lead,bytes] of [[32,595680],[60,1100890]]) {
    const part=file.subarray(0,bytes);
    const sha256=createHash("sha256").update(part).digest("base64");
    const j=job({start:{bytes,lead,sha256}});
    j.input.enqueue(part);
    await j.verified();
    assert.deepEqual(j.offers,[part]);
    await j.finish(bytes);
    assert.deepEqual(j.counts(),[1,0,1,1]);
  }
  for (const [lead,bytes] of [[20,595680],[60,Math.floor(total*.8)+1]]) {
    const j=job({start:{...spec,lead,bytes}});
    j.input.enqueue(file.subarray(0,bytes));
    await j.finish(bytes);
    assert.deepEqual(j.counts(),[1,0,0,0]);
  }
  for (const extra of [0,1301]) {
    const j=job({headers:{"Content-Length":String(total)},onOffer:raw=>{
      structuredClone(raw,{transfer:[raw]}); // decodeAudioData takes ownership
      assert.equal(raw.byteLength,0);
    }});
    j.input.enqueue(file.subarray(0,1));
    j.input.enqueue(file.subarray(1,end-1));
    await turn();
    assert.deepEqual(j.counts(),[1,0,0,0]);
    j.input.enqueue(file.subarray(end-1,end+extra));
    await j.verified();
    assert.deepEqual(j.offers,[prefix]);
    j.input.enqueue(new Uint8Array(0));
    await j.finish(end+extra);
    assert.deepEqual(j.counts(),[1,0,1,1]);
  }
  for (const options of [
    {start:{...spec,sha256:spec.sha256.replace(/^./,c=>c==="A"?"B":"A")}},
    {hash:async ()=>{throw new Error("Web Crypto unavailable");}},
    {onOffer(){throw new Error("decoder rejected prefix");}},
    {onOffer:async ()=>{throw new Error("asynchronous decoder failure");}},
  ]) {
    const j=job(options);
    j.input.enqueue(prefix);
    await j.verified();
    await j.finish();
    assert.deepEqual(j.counts(),[1,0,1,options.onOffer?1:0]);
  }
  for (const bytes of [-1,0,NaN,1.5,total,total+1]) {
    const j=job({start:{...spec,bytes}});
    j.input.enqueue(prefix);
    await j.finish();
    assert.deepEqual(j.counts(),[1,0,0,0]);
  }
  {
    const j=job();
    await j.finish(0);
    assert.deepEqual(j.counts(),[1,0,0,0],"cache hit must not trigger duplicate decode");
  }
  // A stalled digest must neither block the file nor publish a stale prefix
  // once EOF, failure, or cancellation has overtaken it.
  for (const mode of ["complete","cancel","truncated","overflow","error"]) {
    const gate=Promise.withResolvers();
    const j=job({hash:async (...args)=>{await gate.promise;return digest(...args);}});
    j.input.enqueue(prefix);
    await turn();
    assert.deepEqual(j.counts(),[1,0,1,0]);
    if (mode==="complete") await j.finish();
    else if (mode==="cancel") {
      j.abort.abort();
      await assert.rejects(j.result,{name:"AbortError"});
    } else {
      if (mode==="truncated") j.input.close();
      if (mode==="overflow") {
        j.input.enqueue(file.subarray(end));
        j.input.enqueue(new Uint8Array(1));
      }
      if (mode==="error") j.input.error(new Error("connection interrupted"));
      await assert.rejects(j.result,mode==="error"?/interrupted/:/长度异常/);
    }
    gate.resolve();
    await j.verified();
    assert.deepEqual(j.counts(),[1,["cancel","overflow"].includes(mode)?1:0,1,0]);
  }
  for (const options of [{headers:{"Content-Length":String(total-1)}},{status:206}]) {
    const j=job(options);
    await assert.rejects(j.result,/长度异常/);
    assert.deepEqual(j.counts(),[1,1,0,0]);
  }
  const aborted=new AbortController();
  aborted.abort();
  globalThis.fetch=()=>assert.fail("unexpected request");
  await assert.rejects(fetchMusic(path,aborted.signal,total,spec,assert.fail),{name:"AbortError"});
  // A complete intro outlives the buffered movie, but never a load or
  // cancellation in flight. Do not decode it before the actual BGM cue.
  const manager=new AudioManager(),alias=path.replace("/ic/","/root/");
  manager.configureMusic({[path]:total},{[path]:spec});
  manager.configureVoicePacks(undefined,{[alias.slice(13)]:path.slice(13)});
  let decoded=0;
  manager.ctx={decodeAudioData:async bytes=>{
    decoded++;
    assert(Buffer.from(bytes).equals(file));
    return {length:123,numberOfChannels:2};
  }};
  globalThis.window={};
  const movie=new AbortController();
  try {
    assert(!await manager.preloadSong(path,aborted.signal));
    manager.volumes.bgm=0;
    assert(!await manager.preloadSong(path,movie.signal));
    manager.volumes.bgm=1;
    let reads=0;
    globalThis.fetch=async (url,options)=>{
      assert.equal(url,path);
      assert.equal(options.priority,"low");
      reads++;
      return new Response(file);
    };
    assert(await manager.preloadSong(alias,movie.signal));
    movie.abort();
    assert.equal(decoded,0);
    assert.equal(reads,1);
    globalThis.fetch=()=>assert.fail("Duplicate intro request");
    await manager.buffer(alias,new AbortController().signal);
    assert.equal(decoded,1);
    assert(!manager.songHint);
    const stalled=new AbortController();
    manager.cache.clear();
    globalThis.fetch=async()=>new Response(new ReadableStream({start(c){c.enqueue(prefix);}}));
    const pending=manager.preloadSong(path,stalled.signal);
    await turn();
    stalled.abort();
    assert(!await pending);
    assert(!manager.songHint);
    assert.equal(decoded,1);
  } finally { manager.cancelSongPreload(); delete globalThis.window; }
  console.log("Single-request music prefix, handoff, cancellation and failure checks passed",{end,total});
} finally {
  globalThis.fetch=fetch;
  delete crypto.subtle.digest;
}
