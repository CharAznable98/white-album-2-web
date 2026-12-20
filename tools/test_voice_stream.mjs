/** Deterministic streaming tests. Each write and EOF is controlled separately.
 * A turn drains the promise callbacks without imposing a network time limit. */
import assert from "node:assert/strict";
import {mock} from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { VoicePacks, upcomingVoice } from "../src/engine/voicePacks.ts";
import { planGroups } from "./voice_groups.mjs";

const spoken={t:"effect",rec:{ev:"voice",clip:"ic/v00005"}},silent={t:"line"};
assert.equal(upcomingVoice([silent,silent,spoken],0),spoken.rec.clip);
assert.equal(upcomingVoice([silent,silent,silent,silent,spoken],0),undefined);
for(const t of ["choice","branch","goto","call","return","end","movie"]) {
  assert.equal(upcomingVoice([silent,{t},spoken],0),undefined,t);
}
// Distinct scene/branch runs never share an HTTP object. The budget
// includes the WA2V header. Oversize recordings remain standalone.
assert.deepEqual(planGroups([{start:1,end:3}],[10,10,10,10,10],100),[1,2,2]);
assert.deepEqual(planGroups([],[10,10,1024,10,10],40),[2,1,2]);
assert.deepEqual(planGroups([],[10,10],39),[1,1]);

const prefix="assets/audio/voice/root/";
const path=prefix+"p00002-3.bin";
const urls=[2,3,4].map(id=>prefix+"v0000"+id+".ogg");

// One Ogg page per clip, with distinct payloads and lengths. The synthetic
// payloads are not Vorbis audio. Here we check exactly what reaches decode.
function page(id) {
  const packet=Buffer.alloc(28+id,id);
  packet.fill(0,0,27);
  packet.write("OggS");
  packet[5]=6; // BOS and EOS
  packet.writeUInt32LE(id,14);
  packet[26]=1;
  packet[27]=id;
  let crc=0;
  for (const b of packet) {
    crc^=b<<24;
    for (let i=0;i<8;i++) crc=(crc<<1)^(crc<0?0x04c11db7:0);
  }
  packet.writeUInt32LE(crc>>>0,22);
  return packet;
}
const clips=[3,17,11].map(page);
const header=Buffer.alloc(12+4*clips.length);
header.write("WA2V");
header.writeUInt32LE(2,4);
const offsets=[header.length];
for (const clip of clips) offsets.push(offsets.at(-1)+clip.length);
offsets.forEach((n,i)=>header.writeUInt32LE(n,8+4*i));
const pack=Buffer.concat([header,...clips]);

function observe(promise) {
  const result={state:"pending"};
  promise.then(
    data=>Object.assign(result,{state:"ready",data}),
    error=>Object.assign(result,{state:"failed",error}),
  );
  return result;
}
function ready(result,index) {
  assert.equal(result.state,"ready",result.error?.message??("still waiting for "+urls[index]));
  assert(result.data instanceof ArrayBuffer);
  assert.deepEqual(Buffer.from(result.data),clips[index]);
}
function cancelled(result) {
  assert.equal(result.state,"failed");
  assert.equal(result.error.name,"AbortError");
}

function fixture(knownSize=false,version=2,revisions) {
  const jobs=[];
  const packs=new VoicePacks({version,ic:[1],root:[1,1,3],revisions});
  globalThis.fetch=async (url,{signal})=>{
    const job={url,signal};
    jobs.push(job);
    const stream=new ReadableStream({
      start(controller) {
        job.write=bytes=>controller.enqueue(Uint8Array.from(bytes));
        job.end=()=>controller.close();
        signal.addEventListener("abort",()=>controller.error(signal.reason),{once:true});
      }
    });
    const headers={"Content-Type":"application/octet-stream"};
    if (knownSize) headers["Content-Length"]=String(pack.length);
    return new Response(stream,{headers});
  };
  const load=index=>{
    const controller=new AbortController();
    const result=observe(packs.load(urls[index],controller.signal));
    result.abort=()=>controller.abort();
    return result;
  };
  const preload=()=>observe(packs.preload(urls[0],new AbortController().signal));
  return {jobs,load,preload,packs};
}

{
  for(const hash of ["1234567890abcdef","2211446699aa00bb"]) {
    const {jobs,load}=fixture(false,2,{ic:[hash],root:[hash]});
    const clip=load(0);
    await turn();
    assert.equal(jobs[0].url,prefix+"p00002-3-"+hash+".bin");
    jobs[0].write(pack);
    jobs[0].end();
    await turn();
    ready(clip,0);
  }
  assert.throws(()=>fixture(false,2,{ic:["1234567890abcdef"],root:[]}));
  assert.throws(()=>fixture(false,2,{ic:["1234567890abcdef"],root:["invalid"]}));
  const {jobs,load}=fixture(false,1);
  const old=load(0);
  await turn();
  assert.equal(jobs[0].url,prefix+"p00002.bin");
  jobs[0].write(pack);
  jobs[0].end();
  await turn();
  ready(old,0);
}

async function outOfOrder(knownSize) {
  const {jobs,load}=fixture(knownSize);
  const last=load(2),first=load(0),middle=load(1);
  await turn();
  assert.deepEqual(jobs.map(j=>j.url),[path]);
  const job=jobs[0];
  // Split the magic, ID, offset table, Ogg marker and first payload.
  for (const b of pack.subarray(0,offsets[1]-1)) job.write([b]);
  await turn();
  assert.deepEqual([first.state,middle.state,last.state],["pending","pending","pending"]);
  job.write(pack.subarray(offsets[1]-1,offsets[1]));
  await turn();
  ready(first,0);
  assert.equal(middle.state,"pending");
  assert.equal(last.state,"pending");
  // decodeAudioData transfers its input. A late subscriber must still get
  // the original clip while the rest of this transfer is pending.
  structuredClone(first.data,{transfer:[first.data]});
  const again=load(0);
  await turn();
  ready(again,0);
  job.write(pack.subarray(offsets[1],offsets[2]+2));
  await turn();
  ready(middle,1);
  assert.equal(last.state,"pending");
  job.write(pack.subarray(offsets[2]+2));
  job.end();
  await turn();
  ready(last,2);
  const cached=clips.map((_,i)=>load(i));
  await turn();
  cached.forEach(ready);
  assert.equal(jobs.length,1);
}

async function single() {
  const {jobs,load}=fixture();
  const first=load(0);
  await turn();
  const job=jobs[0];
  job.write(pack.subarray(0,offsets[1]));
  await turn();
  ready(first,0);
  assert(!job.signal.aborted,"early delivery discarded the remaining pack");
  job.write(pack.subarray(offsets[1]));
  job.end();
  await turn();
  const tail=load(2);
  await turn();
  ready(tail,2);
  assert.equal(jobs.length,1);
}

async function delayedEOF() {
  const {jobs,load,preload}=fixture();
  const warm=preload(),early=load(1),last=load(2);
  await turn();
  assert.equal(jobs.length,1);
  // Even when the final network chunk contains multiple complete clips,
  // only the very last clip and the whole-pack preload must wait for EOF.
  jobs[0].write(pack);
  await turn();
  const late=load(1);
  await turn();
  ready(late,1);
  ready(early,1);
  assert.equal(last.state,"pending");
  assert.equal(warm.state,"pending");
  jobs[0].end();
  await turn();
  ready(last,2);
  assert.equal(warm.state,"ready");
  assert.equal(jobs.length,1);
}

async function cancellation() {
  const {jobs,load}=fixture();
  const previous=load(0),next=load(1);
  await turn();
  jobs[0].write(pack.subarray(0,10));
  previous.abort();
  await turn();
  cancelled(previous);
  assert(!jobs[0].signal.aborted);
  jobs[0].write(pack.subarray(10));
  jobs[0].end();
  await turn();
  cancelled(previous);
  ready(next,1);
  assert.equal(jobs.length,1);

  const cold=fixture();
  const a=cold.load(1),b=cold.load(2);
  await turn();
  cold.jobs[0].write(pack.subarray(0,offsets[1]));
  await turn();
  a.abort();
  b.abort();
  await turn();
  assert(cold.jobs[0].signal.aborted,"abandoned request kept downloading");
  cancelled(a);
  cancelled(b);
  const resumed=cold.load(0);
  await turn();
  assert.deepEqual(cold.jobs.map(j=>j.url),[path,path],"user cancellation is not a network failure");
  cold.jobs[1].write(pack);
  cold.jobs[1].end();
  await turn();
  ready(resumed,0);
}

async function truncated() {
  const {jobs,load}=fixture(true);
  const first=load(0),last=load(2);
  await turn();
  jobs[0].write(pack.subarray(0,-1));
  await turn();
  ready(first,0);
  assert.equal(last.state,"pending");
  jobs[0].end();
  await turn();
  assert.equal(last.state,"failed","truncated tail reached decode");
  const retry=load(0);
  await turn();
  assert.equal(retry.state,"pending","truncated transfer polluted the cache");
  assert.equal(jobs.length,2);
  assert.equal(jobs[1].url.split("?")[0],path);
  assert.match(jobs[1].url,/\?wa2-retry=\d+$/);
  jobs[1].write(pack);
  jobs[1].end();
  await turn();
  ready(retry,0);
  const cached=load(2);
  await turn();
  ready(cached,2);
  assert.equal(jobs.length,2);
}

// An early corrupt clip may be rejected while another reader waits for
// the tail. That tail must still arrive, without replacing a repaired pack.
async function rejectedDecode() {
  const {jobs,packs,load}=fixture();
  const fail=async()=>{throw new Error("bad clip");};
  const bad=observe(packs.decodePacked(urls[0],new AbortController().signal,fail));
  const last=load(2);
  await turn();
  jobs[0].write(pack.subarray(0,offsets[1]));
  await turn();
  assert.equal(bad.error.message,"bad clip");
  assert(!jobs[0].signal.aborted);
  const retry=load(0);
  await turn();
  assert.match(jobs[1].url,/\?wa2-retry=\d+$/);
  jobs[1].write(pack);
  jobs[1].end();
  await turn();
  ready(retry,0);
  const different=Buffer.from(pack);
  different[offsets[1]+8]^=1;
  jobs[0].write(different.subarray(offsets[1]));
  jobs[0].end();
  await turn();
  ready(last,2);
  const cancelled=new AbortController();
  await assert.rejects(packs.decodePacked(urls[0],cancelled.signal,async()=>{
    cancelled.abort();
    throw cancelled.signal.reason;
  }),{name:"AbortError"});
  const fromCache=load(1);
  await turn();
  ready(fromCache,1);
  assert.equal(jobs.length,2);
}

// A late line may adopt the tail of an old speculative or foreground
// transfer. The line has its own 30 s deadline and should get more than
// the last few milliseconds of the previous consumer's timeout.
async function handoffDeadline() {
  mock.timers.enable({apis:["setTimeout"]});
  try {
    for (const prefetch of [true,false]) {
      const {jobs,load,preload}=fixture();
      const start=prefetch?preload():load(0);
      await turn();
      jobs[0].write(pack.subarray(0,offsets[1]));
      await turn();
      if (!prefetch) ready(start,0);
      mock.timers.tick(29900);
      const last=load(2);
      await turn();
      mock.timers.tick(400);
      await turn();
      assert(!jobs[0].signal.aborted,"new line inherited a nearly expired transfer");
      jobs[0].write(pack.subarray(offsets[1]));
      jobs[0].end();
      await turn();
      ready(last,2);
      assert.equal(jobs.length,1);
    }
    const {jobs,load,preload}=fixture();
    preload();
    mock.timers.tick(29000);
    const last=load(2);
    await turn();
    mock.timers.tick(29000);
    load(2);
    mock.timers.tick(1001);
    await turn();
    assert(jobs[0].signal.aborted,"repeated subscriptions extended a stalled request forever");
    assert.equal(last.error?.name,"TimeoutError");
  } finally {mock.timers.reset();}
}
const originalFetch=globalThis.fetch;
try {
  await outOfOrder(false);
  await outOfOrder(true);
  await single();
  await delayedEOF();
  await cancellation();
  await truncated();
  await rejectedDecode();
  await handoffDeadline();
  console.log("Streaming voice packs: early clips, shared transfer, cancellation, EOF, caching and retry passed");
} finally {globalThis.fetch=originalFetch}
