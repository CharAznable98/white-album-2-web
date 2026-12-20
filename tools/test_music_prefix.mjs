// Run directly against the local archive. No app server, audio playback,
// re-encoding or on-disk prefix files are needed. Use --all to check every
// eligible opening and loop with the unmodified bytes used by the player.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {existsSync,readFileSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";
import {musicStart} from "./music_starts.mjs";

const quick=process.argv.includes("--quick");
const all=quick || process.argv.includes("--all");
const source=readFileSync(new URL("../public/assets/audio/bgm/root/bgm00003.ogg",import.meta.url));
const rates=[44100,48000], seconds=16, overlap=12;
const crcTable=Uint32Array.from({length:256},(_,i)=>{
  let x=i<<24;
  for(let j=0;j<8;j++) x=(x<<1)^((x>>>31)*0x04c11db7);
  return x;
});
function checksum(page) {
  let crc=0;
  for(let i=0;i<page.length;i++) {
    const byte=i>=22 && i<26?0:page[i];
    crc=(crc<<8)^crcTable[(crc>>>24)^byte];
  }
  return crc>>>0;
}

const first=27+source[26];
assert.equal(source.toString("ascii",first,first+7),"\x01vorbis");
const nativeRate=source.readUInt32LE(first+12);
const channels=source[first+11];
const serial=source.readUInt32LE(14);
let offset=0, sequence=0, granule=-1, page;
while(granule<seconds*nativeRate) {
  const begin=offset;
  assert.equal(source.toString("ascii",begin,begin+4),"OggS");
  assert.equal(source.readUInt32LE(begin+14),serial);
  assert.equal(source.readUInt32LE(begin+18),sequence++);
  const head=begin+27;
  const lacing=source.subarray(head,head+source[begin+26]);
  offset=head+lacing.length+lacing.reduce((total,n)=>total+n,0);
  assert(offset<source.length);
  page=source.subarray(begin,offset);
  assert.equal(checksum(page),page.readUInt32LE(22));
  granule=Number(page.readBigInt64LE(6));
}
// A complete page may still end partway through a packet. The granule
// already describes the last finished packet, so no PCM offset changes.
function endStream(trim) {
  let count=page[26];
  if (trim) while(count && page[26+count]===255) count--;
  assert(count>0);
  const last=Buffer.concat([page.subarray(0,27+count),
    page.subarray(27+page[26],page.length-255*(page[26]-count))]);
  last[26]=count;
  last[5]|=4;
  last.writeUInt32LE(checksum(last),22);
  assert.equal(last.readUInt32LE(22),checksum(last));
  return Buffer.concat([source.subarray(0,offset-page.length),last]);
}
const variants={raw:source.subarray(0,offset),eos:endStream(false)};
if (page[26+page[26]]===255) variants.packetEOS=endStream(true);
assert.equal(musicStart(source)?.bytes,offset);
if (!all) console.log("bgm00003.ogg",{nativeRate,channels,granule,pages:sequence,full:source.length,
  ...Object.fromEntries(Object.entries(variants).map(([name,bytes])=>[name,bytes.length]))});

function tracks() {
  if (!all) return [{id:"bgm00003",full:source,variants,channels}];
  const catalog=JSON.parse(readFileSync(new URL("../public/data/manifest.json",import.meta.url)));
  const seen=new Set(),out=[];
  for(const bank of ["ic","root"]) {
    for(const names of Object.values(catalog.sound.bgm[bank])) {
      if(names[0]===names[1]) continue;
      for (const [i,name] of names.entries()) {
        const id=bank+"/"+name+".ogg";
        const full=readFileSync(new URL("../public/assets/audio/bgm/"+id,import.meta.url));
        const min=!i && names.length===2 ? 400_000 : 1_000_000;
        if(full.length<min || full.length>(i ? 20_000_000 : 2_000_000)) continue;
        const hash=createHash("sha256").update(full).digest("hex");
        if(seen.has(hash)) continue;
        seen.add(hash);
        const lead=!i && full.length>=1_000_000 ? 20 : 12;
        if (quick && lead!==20) continue;
        const start=musicStart(full,lead,full.length);
        const prefix=quick ? start.quick : start;
        assert(prefix,"No playable prefix for "+id);
        const raw=full.subarray(0,prefix.bytes);
        assert.equal(createHash("sha256").update(raw).digest("base64"),prefix.sha256,id);
        out.push({id,full,variants:{raw},channels:full[39],lead:quick ? 8 : lead});
      }
    }
  }
  assert.equal(out.length,quick ? 20 : 61,"Unexpected music prefix coverage");
  return out;
}
const chrome=process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync);

async function compare(tab,track) {
    const fixture=Object.fromEntries(Object.entries({full:track.full,...track.variants})
      .map(([name,data])=>[name,data.toString("base64")]));
    return await tab.evaluate(async({fixture,rates,overlap})=>{
      const Audio=window.AudioContext||window.webkitAudioContext;
      const Offline=window.OfflineAudioContext||window.webkitOfflineAudioContext;
      if (!Audio && !Offline) return {skip:"No Web Audio API"};
      const results=[];
      const bytes=Object.fromEntries(Object.entries(fixture).map(([key,data])=>
        [key,(Uint8Array.fromBase64?.(data)??Uint8Array.from(atob(data),c=>c.charCodeAt(0))).buffer]));
      for(const rate of rates) {
        const ctx=Audio?new Audio({sampleRate:rate}):new Offline(2,1,rate);
        const decode=data=>ctx.decodeAudioData(data.slice(0));
        try {
          const full=await decode(bytes.full), frames=overlap*rate;
          if(full.sampleRate!==rate || full.length<frames) throw Error("Unexpected source rate or length");
          for(const [name,buffer] of Object.entries(bytes)) {
            if(name==="full") continue;
            try {
              const clip=await decode(buffer);
              if(clip.sampleRate!==rate || clip.numberOfChannels!==full.numberOfChannels || clip.length<frames)
                throw Error("Invalid decoded prefix dimensions");
              let mismatched=0,maxDelta=0,energy=0;
              for(let channel=0;channel<full.numberOfChannels;channel++) {
                const a=full.getChannelData(channel),b=clip.getChannelData(channel);
                const ai=new Uint32Array(a.buffer,a.byteOffset,frames);
                const bi=new Uint32Array(b.buffer,b.byteOffset,frames);
                for(let i=0;i<frames;i++) {
                  energy+=a[i]*a[i];
                  if(ai[i]!==bi[i]) {
                    mismatched++;
                    maxDelta=Math.max(maxDelta,Math.abs(a[i]-b[i]));
                  }
                }
              }
              if (!Number.isFinite(energy) || !energy) throw Error("Empty or invalid reference audio");
              results.push({rate,name,channels:full.numberOfChannels,frames:clip.length,
                samples:frames*full.numberOfChannels,mismatched,maxDelta});
            } catch(error) {results.push({rate,name,error:String(error)});}
          }
        } finally {await ctx.close?.();}
      }
      return {results};
    },{fixture,rates,overlap:track.lead??overlap});
}

const failures=[],suite=tracks();
for(const engine of all?[chromium,firefox]:[chromium,firefox,webkit]) {
  const browser=await engine.launch(engine===chromium?{executablePath:chrome}:undefined);
  try {
    let samples=0,checks=0;
    for(const track of suite) {
      // Release the long uncompressed song before allocating the next one.
      const tab=await browser.newPage();
      try {
        const {skip,results}=await compare(tab,track);
        if(skip) {
          console.log(engine.name(),"SKIP",skip);
          if(engine!==webkit) failures.push(engine.name()+": "+skip);
          break;
        }
        if(!all) console.table(results);
        for(const rate of rates) {
          const raw=results.find(r=>r.name==="raw" && r.rate===rate);
          if(raw?.channels!==track.channels || raw.mismatched!==0)
            failures.push({engine:engine.name(),id:track.id,rate,raw});
          else {samples+=raw.samples;checks++;}
        }
      } catch(error) {
        failures.push({engine:engine.name(),id:track.id,error:String(error)});
      } finally {await tab.close();}
    }
    if(checks) console.log(engine.name(),{tracks:suite.length,rates,checks,bitExactSamples:samples});
  } finally {await browser.close();}
}
assert.deepEqual(failures,[]);
