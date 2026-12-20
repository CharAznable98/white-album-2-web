/**
 * Read-only movie audit. Run from project root. Optional --audio decodes only
 * the mono loudness envelope; no extracted media or temporary files are kept.
 * --browser checks the selected HD files using Chrome against BASE.
 * Set WA2_GAME, FFPROBE and FFMPEG to override local paths.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync, openSync, closeSync, readSync } from "node:fs";
import { join, basename } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { movieUrl } from "../src/engine/manifest.ts";

const exec = promisify(execFile);
const game = process.env.WA2_GAME;
assert(game, "Set WA2_GAME to the client directory.");
const tool = name => process.env[name.toUpperCase()] || name;
const read = name => JSON.parse(readFileSync("public/data/"+name+".json"));
const manifest = read("manifest");
const audio = process.argv.includes("--audio");
const options = { windowsHide:true, maxBuffer:8*1024*1024 };
const round = n => Math.round(n*1000)/1000;
const instructions = [];
for (const scene of manifest.scripts.root.filter(s=>/^[1235]/.test(s))) {
  for (const op of read("scenario/"+scene).ops) {
    if (op.t === "movie") instructions.push({scene, id:op.id*10});
  }
}
assert.equal(instructions.length,15);
const calls = new Map(instructions.map(({scene,id})=>[id,scene]));
assert.equal(calls.size,15);
const native = new Map();
for (const folder of [game, join(game,"IC")]) {
  for (const file of readdirSync(folder)) {
    const match = /^mv(\d{3})\.pak$/i.exec(file);
    if (!match) continue;
    const key = Number(match[1]);
    assert(!native.has(key), "Ambiguous movie ID "+key);
    native.set(key,join(folder,file));
  }
}
assert.equal(native.size,32);
async function probe(file) {
  const {stdout} = await exec(tool("ffprobe"),["-v","error","-show_streams","-show_format","-of","json", file],options);
  const {streams,format} = JSON.parse(stdout);
  const [video] = streams.filter(s=>s.codec_type==="video");
  const [sound] = streams.filter(s=>s.codec_type==="audio");
  assert.equal(streams.length,2,file);
  assert(video && sound,file);
  assert.equal(sound.channels,2,file);
  assert(Number(format.duration)>0,file);
  return {video,sound,seconds:Number(format.duration),kbps:Math.round(Number(format.bit_rate)/1000)};
}

async function envelope(file) {
  const {stdout:buf} = await exec(tool("ffmpeg"),["-v","error","-i",file,"-map","0:a:0","-vn","-ar","2000","-ac","1","-f","s16le","-"],{...options,encoding:"buffer"});
  const values = [];
  // 100 ms blocks, invariant to small timing and sampling-rate differences.
  for (let i=0; i+400<=buf.length; i+=400) {
    let sum=0;
    for(let j=i;j<i+400;j+=2) sum+=buf.readInt16LE(j)**2;
    values.push(Math.sqrt(sum/200));
  }
  return values;
}

function similarity(a,b) {
  assert(Math.abs(a.length-b.length)<=3,"Decoded audio differs by over 300 ms");
  let best=0;
  for(let offset=-2;offset<=2;offset++) {
    let xx=0,xy=0,yy=0,x=0,y=0,n=0;
    for(let i=Math.max(0,-offset);i<Math.min(a.length,b.length-offset);i++){
      const u=a[i], v=b[i+offset];
      x+=u; y+=v; n++; xx+=u*u; xy+=u*v; yy+=v*v;
    }
    const norm=Math.sqrt((xx-x*x/n)*(yy-y*y/n));
    if (norm>0) best=Math.max(best,(xy-x*y/n)/norm);
  }
  return best;
}

const rows = [];
const used = new Set();
const tailIndex = [];
function hasFastStart(file) {
  const fd=openSync(file,"r");
  try {
    const box=Buffer.alloc(8);
    for(let pos=0;readSync(fd,box,0,8,pos)===8;) {
      const name=box.toString("ascii",4);
      if(name==="moov") return true;
      if(name==="mdat") return false;
      const size=box.readUInt32BE();
      assert(size>=8,"Unexpected atom size in "+file);
      pos+=size;
    }
    throw new Error("No media atom in "+file);
  } finally { closeSync(fd); }
}
const ids = [...native.keys()].filter(id=>id%10===0).sort((a,b)=>a-b);
assert.deepEqual(ids,[0,...calls.keys()].sort((a,b)=>a-b));
for (const id of ids) {
  const files = [native.get(id),native.get(id+1)];
  const row = {id:String(id).padStart(3,"0"),scene:calls.get(id)??"startup"};
  for (const n of [id,id+1]) {
    const url = movieUrl(manifest,n);
    assert(url && /^assets\/movies\/mv\d{3}\.mp4$/i.test(url),"Expected full movie for "+n);
    assert.equal(Number(basename(url).slice(2,5)),n);
    used.add(basename(url));
    if(!hasFastStart(join("public",url))) tailIndex.push(url);
    files.push(join("public",url));
  }
  const [hd,sd,web,low] = await Promise.all(files.map(probe));
  for (const src of [hd,sd]) {
    assert.equal(src.video.codec_name,"wmv3");
    assert.equal(src.sound.codec_name,"wmav2");
  }
  for (const [src,dst,w,h] of [[hd,web,1280,720],[sd,low,704,480]]) {
    assert.equal(src.video.width,w);
    assert.equal(src.video.height,h);
    assert.equal(dst.video.width,w);
    assert.equal(dst.video.height,h);
    assert.equal(dst.video.codec_name,"h264");
    assert.equal(dst.sound.codec_name,"aac");
    assert.equal(dst.sound.sample_rate,src.sound.sample_rate);
    assert(Math.abs(dst.seconds-src.seconds)<0.1,files[0]+" duration mismatch");
  }
  Object.assign(row,{seconds:round(hd.seconds),pairDelta:round(sd.seconds-hd.seconds),webDelta:round(web.seconds-hd.seconds),
    nativeKbps:hd.kbps, webKbps:web.kbps});
  assert(Math.abs(hd.seconds-sd.seconds)<0.1,files[0]+" pair length mismatch");
  if (audio) {
    const [a,b,c,d] = await Promise.all(files.map(envelope));
    row.hdVsSd=round(similarity(a,b));
    row.hdVsWeb=round(similarity(a,c));
    row.sdVsWeb=round(similarity(b,d));
  }
  rows.push(row);
}
console.table(rows);
console.log("Movies with a trailing moov box",tailIndex.length);
assert.deepEqual(tailIndex, [],"Run tools/faststart.py for existing pre-upgrade files");
if (audio) for(const r of rows) {
  assert(r.hdVsSd>0.9 && r.hdVsWeb>0.9 && r.sdVsWeb>0.9, "Investigate audio envelopes "+JSON.stringify(r));
}
const unused = readdirSync("public/assets/movies").filter(n=>/\.mp4$/i.test(n)&&!used.has(n));
console.log("Unreferenced MP4s",unused.length,unused.reduce((n,f)=>n+statSync(join("public/assets/movies",f)).size,0),"bytes");
const ass = join(game,"mv000.ass");
if (existsSync(ass)) {
  const lines = readFileSync(ass,"utf16le").split(/\r?\n/).filter(s=>s.startsWith("Dialogue:"));
  console.log("Native opening credits",lines.length,"events", [...new Set(lines.map(l=>l.split(",").slice(1,3).join("–")))]);
}
if (process.argv.includes("--browser")) {
  const {chromium}=await import("playwright-core");
  const exe=process.env.CHROME || ["C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
  const browser=await chromium.launch({executablePath:exe});
  try {
    const page=await browser.newPage();
    const base=process.env.BASE ?? "http://localhost:4174/";
    for (const row of rows) {
      const src=new URL(movieUrl(manifest,Number(row.id)),base).href;
      const decoded=await page.evaluate(async url=>{
        const video=document.createElement("video");
        video.preload="auto";
        video.muted=true;
        video.playsInline=true;
        return new Promise((resolve,reject)=>{
          const timeout=setTimeout(()=>reject(Error("Movie timeout "+url)),15000);
          video.onerror=()=>reject(Error(url+" "+video.error?.message));
          video.onloadedmetadata=()=>{video.currentTime=video.duration-1;};
          video.onseeked=()=>{
            clearTimeout(timeout);
            resolve({width:video.videoWidth,height:video.videoHeight,duration:video.duration,time:video.currentTime});
            video.removeAttribute("src");
            video.load();
          };
          video.src=url;
        });
      },src);
      assert.equal(decoded.width,1280,src);
      assert.equal(decoded.height,720,src);
      assert(Math.abs(decoded.duration-row.seconds)<0.1,src);
      assert(decoded.time > row.seconds-2,src);
    }
    console.log("Chrome metadata and near-end seek passed",rows.length);
  } finally { await browser.close(); }
}
