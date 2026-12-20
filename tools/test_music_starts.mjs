// Probe the original score directly. No dist or external codec is required.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile,stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { indexMusicStarts,musicStart } from "./music_starts.mjs";

const source=fileURLToPath(new URL("../public/",import.meta.url));
const {sound}=JSON.parse(await readFile(join(source,"data/manifest.json"),"utf8"));
const base="assets/audio/bgm/root/";
const intro=base+"bgm00002.ogg",loop=base+"bgm00003.ogg";
const original=await readFile(join(source,loop));
const hash=data=>createHash("sha256").update(data).digest("base64");
const expected={bytes:267895,sha256:"i5YQBvngqNmOyx6nLNTqakj/TiECvX8z5yO/JhIaHtY="};
const prefix=original.subarray(0,expected.bytes);
const target=16n*48000n;
// Scene 1004. Page 63 ends too early; page 64 still has a continued
// packet. Include that complete page exactly, with its original CRC.
assert(original.readBigInt64LE(259362+6)<target);
assert(original.readBigInt64LE(263621+6)>=target);
assert.equal(original.readUInt32LE(263621+18),64);
assert.equal(original[263621+5],1);
assert.deepEqual(musicStart(original),expected);
assert.deepEqual(musicStart(prefix),expected);
assert.equal(hash(prefix),expected.sha256);
const seek32={lead:32,bytes:595680,sha256:"g4Q8nSHvTjCKPNzVGWQ0rqtQBvNI+kAY3T7JVlMYF+k="};
const seek60={lead:60,bytes:1100890,sha256:"TpBPHx4uPz/hsPITUGg5uLS6tEXBsxN5W/XDUc0c6qM="};
const extended={...expected,resumes:[seek32,seek60]};
assert.deepEqual(musicStart(original,12,original.length),extended);
assert.deepEqual(musicStart(original,12,1_000_000),expected);
assert.deepEqual(musicStart(original,12,1_000_001),{...expected,resumes:[seek32]});
assert.deepEqual(musicStart(original.subarray(0,seek32.bytes-1),12,original.length),expected);
assert.deepEqual(musicStart(original.subarray(0,seek60.bytes-1),12,original.length),{...expected,resumes:[seek32]});
assert.deepEqual(musicStart(original.subarray(0,seek60.bytes),12,original.length),extended);
const lateDamage=Buffer.from(original);
lateDamage[seek60.bytes-1]^=1;
assert.deepEqual(musicStart(lateDamage,12,original.length),{...expected,resumes:[seek32]});
lateDamage[seek32.bytes-1]^=1;
assert.deepEqual(musicStart(lateDamage,12,original.length),expected);
assert.equal(musicStart(prefix.subarray(0,-1)),undefined);
assert.equal(musicStart(await readFile(join(source,intro))),undefined,"short intro");
assert.equal(musicStart(await readFile(join(source,"assets/audio/se/root/se00307.ogg"))),undefined,"PCM");
const damaged=Buffer.from(prefix);
damaged[1000]^=1;
assert.equal(musicStart(damaged),undefined,"bad page CRC");
const opening=await readFile(join(source,base+"bgm00004.ogg"));
const long={bytes:438233,sha256:"0G4kbzS394wnACdKJ3aMpT6mqkXOuVA01nJvrykxADg=",lead:20};
assert.deepEqual(musicStart(opening,20),long,"1002 long intro");
assert.deepEqual(musicStart(opening.subarray(0,long.bytes),20),long);
assert.equal(musicStart(opening.subarray(0,long.bytes-1),20),undefined);
assert.equal(musicStart(opening,16),undefined,"unsupported playback lead");
const lateCorruption=Buffer.from(opening);
lateCorruption[400000]^=1;
assert.deepEqual(musicStart(lateCorruption),musicStart(opening),"unrelated bytes beyond the 16s cut");
assert.equal(musicStart(lateCorruption,20),undefined,"failed CRC before the 24s cut");

// Re-sign modified headers independently, so these exercise geometry and
// granule checks even when the page CRC itself is valid.
function sign(bytes,start,end) {
  bytes.writeUInt32LE(0,start+22);
  let crc=0;
  for (const byte of bytes.subarray(start,end)) {
    crc^=byte<<24;
    for(let i=0;i<8;i++) crc=crc<0 ? (crc<<1)^0x04c11db7 : crc<<1;
  }
  bytes.writeUInt32LE(crc>>>0,start+22);
}
const slow=Buffer.from(original);
slow.writeUInt32LE(192000,40);
sign(slow,0,58);
assert.equal(musicStart(slow),undefined,"16 s would exceed 512 KiB");
assert.equal(musicStart(slow,12,original.length),undefined,"no longer cut without a valid first one");
const highRate=Buffer.from(original);
highRate.writeUInt32LE(72000,40);
sign(highRate,0,58);
assert.deepEqual(musicStart(highRate,12,3_000_000).resumes.map(r=>r.lead),[32],"hard 1.5 MiB cap");
const boundary=Buffer.from(prefix);
boundary.writeBigInt64LE(target,259362+6);
sign(boundary,259362,263621);
assert.deepEqual(musicStart(boundary),{bytes:263621,sha256:hash(boundary.subarray(0,263621))});
boundary.writeBigInt64LE(-1n,259362+6);
sign(boundary,259362,263621);
assert.deepEqual(musicStart(boundary),{bytes:expected.bytes,sha256:hash(boundary)});

const musicBytes={},audioAliases={};
for(const id of [2,3,4,5,6,8,9,24,25]) {
  const path=base+"bgm"+String(id).padStart(5,"0")+".ogg";
  musicBytes[path]=(await stat(join(source,path))).size;
  const key=path.slice("assets/audio/".length);
  audioAliases[key.replace("/root/","/ic/")]=key;
}
const probe=(bgm,sizes=musicBytes)=>indexMusicStarts(source,{sound:{bgm},musicBytes:sizes,audioAliases});
const initial=record=>{
  if (!record) return;
  const {resumes,quick,...cut}=record;
  return cut;
};
assert.deepEqual(await probe({ic:{2:sound.bgm.ic[2]}}),{[loop]:extended},"physical alias only");
const sample=await probe(sound.bgm);
assert.deepEqual(Object.fromEntries(Object.entries(sample).map(([path,record])=>[path,initial(record)])),{
  [loop]:expected,
  [base+"bgm00004.ogg"]:long,
  [base+"bgm00005.ogg"]:musicStart(await readFile(join(source,base+"bgm00005.ogg"))),
  [base+"bgm00006.ogg"]:musicStart(await readFile(join(source,base+"bgm00006.ogg")),20),
  [base+"bgm00024.ogg"]:{bytes:289589,sha256:"R/1jz3XCd7BG3x5gM/cULAbn30KeyB1mEomXXkFa7Pw="},
  [base+"bgm00025.ogg"]:musicStart(await readFile(join(source,base+"bgm00025.ogg"))),
},"long opening, standalone, medium intro and unchanged loop cuts");
assert.equal(sample[base+"bgm00024.ogg"].resumes,undefined);
assert.deepEqual(sample[base+"bgm00025.ogg"].resumes.map(r=>[r.lead,r.bytes]),[[32,620212],[60,1088141]]);
const five=base+"bgm00005.ogg";
const exactLimit=1162564*5/4;
for(const size of [exactLimit-1,exactLimit]) {
  const record=(await probe(sound.bgm,{...musicBytes,[five]:size}))[five];
  assert.deepEqual(record.resumes.map(r=>r.lead),size===exactLimit?[32,60]:[32],"inclusive 80% cap");
}
assert.deepEqual(await probe({root:{2:sound.bgm.root[2]}},{[loop]:original.length}),{},"missing intro");
for(const size of [999999,20000001])
  assert.deepEqual(await probe({root:{2:sound.bgm.root[2]}},{...musicBytes,[loop]:size}),{});
const first=base+"bgm00004.ogg";
for(const [size,lead] of [[399999,0],[400000,12],[999999,12],[1000000,20],[2000000,20],[2000001,0]]) {
  const sizes={...musicBytes,[first]:size};
  const pair=await probe({ic:{3:sound.bgm.ic[3]}},sizes);
  const single=await probe({root:{3:["bgm00004"]}},sizes);
  assert.deepEqual(initial(pair[first]),lead?musicStart(opening,lead):undefined,"intro size "+size);
  assert.deepEqual(initial(single[first]),lead===20?long:undefined,"standalone size "+size);
  assert.equal(!!pair[first]?.resumes,size===2_000_000);
}
for(const names of [[["bgm00004"],["bgm00002","bgm00004"]],[["bgm00002","bgm00004"],["bgm00004"]]]) {
  const index=await probe({root:names});
  assert.deepEqual(initial(index[first]),musicStart(opening),"a shared loop keeps the 12s cut");
}

// Derive physical copies from the source bytes, independent of deployment.
// Check every eligible page boundary with a separate lacing-table walk.
const aliases={},sizes={},seen=new Map(),cuts=new Map();
for(const bank of ["root","ic"]) for(const names of Object.values(sound.bgm[bank])) {
  for(const [part,name] of names.entries()) {
    const key="bgm/"+bank+"/"+name+".ogg",path="assets/audio/"+key;
    const file=await readFile(join(source,path)),sum=hash(file);
    if(seen.has(sum)) {
      aliases[key]=seen.get(sum);
      continue;
    }
    seen.set(sum,key);
    sizes[path]=file.length;
    const lead=part===1 ? (file.length>=1e6 ? 12 : 0) :
      file.length>=1e6 && file.length<=2e6 ? 20 :
      names.length===2 && file.length>=4e5 && file.length<1e6 ? 12 : 0;
    if(!lead) continue;
    assert.equal(file.readUInt32LE(40),48000);
    assert.equal(file[39],2);
    const frames=BigInt((lead+4)*48000);
    let boundary=0,samples=-1n,quick;
    while(samples<frames) {
      const start=boundary,head=start+27;
      const lacing=file.subarray(head,head+file[start+26]);
      boundary=head+lacing.length+lacing.reduce((sum,n)=>sum+n,0);
      assert.equal(file.toString("ascii",start,start+4),"OggS");
      assert(boundary<file.length && boundary<=512*1024,path);
      samples=file.readBigInt64LE(start+6);
      if (lead===20 && !quick && samples>=12n*48000n)
        quick={bytes:boundary,sha256:hash(file.subarray(0,boundary))};
    }
    const record={bytes:boundary,sha256:hash(file.subarray(0,boundary))};
    if(lead===20) Object.assign(record,{lead,quick});
    if (file.length>1_000_000) for(const next of [32,60]) {
      while(samples<BigInt((next+4)*48000) && boundary<file.length) {
        const page=boundary;
        const n=file[page+26];
        boundary+=27+n;
        for(let i=0;i<n;i++) boundary+=file[page+27+i];
        samples=file.readBigInt64LE(page+6);
      }
      if(boundary>1536*1024 || boundary*5>file.length*4) break;
      (record.resumes??=[]).push({lead:next,bytes:boundary,sha256:hash(file.subarray(0,boundary))});
    }
    cuts.set(path,record);
  }
}
const all=await indexMusicStarts(source,{sound,musicBytes:sizes,audioAliases:aliases});
assert.equal(seen.size,108);
assert.equal(Object.keys(aliases).length,57);
assert.equal(cuts.size,61);
assert.equal(Object.values(all).filter(r=>r.lead===20).length,20);
assert.deepEqual(all,Object.fromEntries(cuts));
assert.equal(Object.values(all).filter(r=>r.resumes).length,55);
assert.equal(Object.values(all).filter(r=>r.resumes?.length===2).length,47);
console.log("Verified 55 additional 32s and 47 additional 60s music prefixes.");
console.log("Music starts: 35 loops, 6 medium intros, 12 long intros, 8 singles, aliases, CRC and granules passed");
