// Decode unmodified Ogg prefixes and render the game's nonzero resume
// schedule beside a single uninterrupted source. No build or audio output.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { chromium, firefox, webkit } from "playwright-core";

// Locate each page independently of the deploy-time indexer. The prefix
// may end in a continued packet. No EOS bit or CRC is changed.
function cut(file,lead) {
  assert.equal(file.toString("ascii",29,35),"vorbis");
  const threshold=BigInt(file.readUInt32LE(40)*(lead+4));
  for (let i=0;i<file.length;) {
    assert.equal(file.toString("ascii",i,i+4),"OggS");
    assert.equal(file.readUInt32LE(i+14),file.readUInt32LE(14));
    const samples=file.readBigInt64LE(i+6);
    const lacing=file.subarray(i+27,i+27+file[i+26]);
    i+=27+lacing.length+lacing.reduce((sum,n)=>sum+n,0);
    if (samples>=threshold) {
      assert(i<file.length);
      return i;
    }
  }
  throw Error("Missing Ogg page for "+lead);
}

async function compare({path,cases,loop,rate}) {
  const Offline=window.OfflineAudioContext||window.webkitOfflineAudioContext;
  if (!Offline) return {skip:"OfflineAudioContext unavailable"};
  const raw=await (await fetch(path)).arrayBuffer();
  const decoder=new Offline(2,1,rate);
  const full=await decoder.decodeAudioData(raw.slice(0));
  const results=[];
  for (const {lead,bytes,seconds,quanta=0} of cases) {
    const part=await decoder.decodeAudioData(raw.slice(0,bytes));
    for (const buf of [part,full]) {
      if (buf.sampleRate!==rate || buf.numberOfChannels!==2 || buf.duration<lead+1)
        throw Error("Invalid decode dimensions");
    }
    const start=Math.round(seconds*rate),seek=start/rate,available=lead-seek;
    const pre=Math.ceil(.025*rate)+128*quanta,when=pre/rate;
    const boundary=pre+lead*rate-start,length=boundary+rate;
    const ctx=new Offline(6,length,rate),merge=ctx.createChannelMerger(6);
    merge.connect(ctx.destination);
    function source(buffer,isLoop,base) {
      const s=ctx.createBufferSource(),split=ctx.createChannelSplitter(2);
      s.buffer=buffer;
      s.loop=isLoop;
      s.connect(split);
      for (let c=0;c<2;c++) split.connect(merge,c,base+c);
      return s;
    }
    source(full,loop,0).start(when,seek);
    const due=Math.round((when+available)*rate)/rate;
    if (due!==boundary/rate) throw Error("Handoff lost a frame");
    const prefix=source(part,false,2);
    prefix.start(when,seek);
    prefix.stop(due);
    source(full,loop,2).start(due,lead);
    // Negative control, recorded only. Some browsers round an explicit
    // duration one sample past the join. Others render both forms exactly.
    source(part,false,4).start(when,seek,available);
    source(full,loop,4).start(when+available,seek+available);
    const output=await ctx.startRendering();
    let decoded=0,single=0,rendered=0,peak=0,seam=0,energy=0,first=null,oldPeak=0;
    for (let c=0;c<2;c++) {
      const original=full.getChannelData(c),partial=part.getChannelData(c);
      const ref=output.getChannelData(c),actual=output.getChannelData(c+2);
      const old=output.getChannelData(c+4);
      for (let i=0;i<length;i++) {
        const frame=start+i-pre;
        const expected=i<pre ? 0 : original[frame];
        if (i>=pre && i<boundary && expected!==partial[frame]) decoded++;
        if (expected!==ref[i]) single++;
        const delta=Math.abs(ref[i]-actual[i]);
        if (delta!==0) {
          rendered++;
          first??=i-boundary;
          peak=Math.max(peak,delta);
          if (Math.abs(i-boundary)<128) seam=Math.max(seam,delta);
        }
        if (Math.abs(i-boundary)<128) {
          energy+=expected*expected;
          oldPeak=Math.max(oldPeak,Math.abs(old[i]-expected));
        }
      }
    }
    if (!Number.isFinite(energy) || energy===0) throw Error("Silent or invalid boundary");
    results.push({lead,seconds,start,bytes,samples:2*(length-pre),decoded,single,rendered,first,peak,seam,oldPeak});
  }
  return {results};
}

const files=new Map(["bgm00025.ogg","bgm00012.ogg"].map(name=>[
  "/"+name,readFileSync(new URL("../public/assets/audio/bgm/root/"+name,import.meta.url))
]));
const targets=[
  ["Chrome",chromium,[process.env.CHROME,"C:/Program Files/Google/Chrome/Application/chrome.exe",
    "/usr/bin/google-chrome","/usr/bin/chromium",chromium.executablePath()].find(p=>p&&existsSync(p))],
  ["Firefox",firefox,firefox.executablePath()],
  ["Edge",chromium,process.env.EDGE??"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"],
  ["WebKit",webkit,webkit.executablePath()]
];
const failures=[];
let checked=0;
for (const [name,engine,executablePath] of targets) {
  if (!executablePath || !existsSync(executablePath)) {
    console.log(name,"skipped (not installed)");
    continue;
  }
  const browser=await engine.launch({executablePath});
  try {
    const page=await browser.newPage();
    await page.route("**/*",route=>{
      const path=new URL(route.request().url()).pathname;
      if (path==="/") return route.fulfill({contentType:"text/html",body:"<!doctype html>"});
      if (files.has(path)) return route.fulfill({contentType:"audio/ogg",body:files.get(path)});
      return route.abort();
    });
    await page.goto("https://localhost/");
    tracks: for (const [path,file] of files) {
      const cases=[{lead:32,seconds:1.675},{lead:60,seconds:38.675},
        {lead:32,seconds:8.515,quanta:2},{lead:60,seconds:45.8,quanta:10}]
        .map(item=>({...item,bytes:cut(file,item.lead)}));
      for (const rate of [48000,44100]) {
        const {skip,results}=await page.evaluate(compare,{path,cases,loop:path==="/bgm00025.ogg",rate});
        if (skip) {
          console.log(name,"skipped",skip);
          if (name!=="WebKit") failures.push({name,skip});
          break tracks;
        }
        for (const r of results) {
          checked+=r.samples;
          if (r.decoded || r.single || r.rendered) failures.push({name,path,rate,...r});
        }
        console.log(name,path,rate,"peak",Math.max(...results.map(r=>r.peak)),
          "old duration peak",Math.max(...results.map(r=>r.oldPeak)));
      }
    }
  } finally {
    await browser.close();
  }
}
assert(checked>0,"No Web Audio tests ran");
assert.deepEqual(failures,[]);
console.log(checked,"stereo channel samples matched");
