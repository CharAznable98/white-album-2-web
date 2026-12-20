import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import {assetScope,musicUrls,soundUrl,voiceUrl} from "../src/engine/manifest.ts";
import {newRoute} from "../src/engine/flow.ts";
import {Runner} from "../src/engine/runner.ts";
import {validSoundState} from "../src/engine/sound.ts";

const read = f=>readFileSync("public/data/"+f,"utf8");
const m=JSON.parse(read("manifest.json"));
const roles=Object.fromEntries(Object.entries(m.sound.voiceRoles).map(([bank,ids])=>[bank,atob(ids)]));
const files=new Set();
for(const kind of ["voice","bgm","se"]) for(const bank of ["ic","root"]) {
  const dir="assets/audio/"+kind+"/"+bank;
  for(const f of readdirSync("public/"+dir)) files.add(dir+"/"+f);
}
const clips=new Set(), songs=new Set(), effects=new Set(), counts={};
const present=(url,kind)=>{
  assert(url?.startsWith("assets/audio/"+kind+"/") && files.has(url),"Missing "+url);
};
for(const scene of m.scripts.root){
  const scope=assetScope(m,scene);
  const p=JSON.parse(read("scenario/"+scene+".json"));
  const events=[...p.ops.map(o=>o.rec).filter(Boolean),...Object.values(p.audioBefore??{}).flat()];
  for(const r of events){
    counts[r.ev]=(counts[r.ev]??0)+1;
    if(r.ev==="voice"){
      const url=voiceUrl(r.clip);
      present(url,"voice");
      const [bank,number]=r.clip.split("/v");
      assert.equal(roles[bank].charCodeAt(+number),r.chr,scene+" / "+r.clip);
      clips.add(url);
    }
    if(["se","seCh"].includes(r.ev)){
      const url=soundUrl(m,scope,r.id);
      present(url,"se");
      effects.add(url);
    }
    if(r.ev==="bgm"){
      const urls=musicUrls(m,scope,r.track);
      assert(urls.length===1||urls.length===2);
      for(const url of urls){present(url,"bgm");songs.add(url)}
    }
  }
}
assert.equal(counts.voice,46012);
assert.equal(counts.voiceVol,7);
assert(clips.size>44000);
assert.equal(counts.se+counts.seCh,4607);
assert.equal(counts.bgm,1128);
assert.equal(counts.seChEnd,1391);
assert(counts.voiceStop>100 && counts.seVol>120);
assert.equal(voiceUrl("../test"),null);
assert.equal(soundUrl(m,"root",99999),null);
assert.equal(soundUrl(m,"root",3019),"assets/audio/se/root/se00307.ogg");
assert.equal(soundUrl(m,"ic",8160),"assets/audio/se/ic/se00569.ogg");
assert.deepEqual(musicUrls(m,"root",1),["assets/audio/bgm/root/bgm00000.ogg","assets/audio/bgm/root/bgm00001.ogg"]);
assert(!validSoundState({bgm:{url:"https://example.org",loop:true,vol:1}}));
const runner=new Runner();
runner.load("2003",read("scripts/root/2003.txt"),JSON.parse(read("scenario/2003.json")),newRoute());
const waits=[], pictures=[], voices=[], sound=[];
while(voices.length<8){
  const step=runner.step(true);
  for(const r of runner.sounds){
    if(r.ev==="voice") voices.push(r.clip);
    else sound.push(r.ev);
  }
  if(step.kind==="wait"){
    waits.push(step.ms);
    pictures.push(runner.bgStems);
  }else{
    assert.equal(step.kind,"line");
    runner.afterLine();
  }
}
assert.deepEqual(waits.map(ms=>Math.round(ms*.06)),[1,181,30,90,60,60,30]);
assert.equal(pictures[1],null,"date precedes the school grounds");
assert(pictures[3].some(n=>n.includes("101300")));
assert(pictures[5].some(n=>n.includes("100700")));
assert.deepEqual(voices,Array.from({length:8},(_,i)=>"root/v00"+(727+i)));
assert.deepEqual(sound.slice(0,4),["bgmStop","seCh","bgm","seChEnd"]);
console.log("All story audio references exist",{voice:counts.voice,clips:clips.size,effects:effects.size,songFiles:songs.size,voiceStop:counts.voiceStop,seVol:counts.seVol,waits});
