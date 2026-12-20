import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { audio } from "../src/engine/audio.ts";
import { captureSound, restoreSound, refreshSavedMusic } from "../src/engine/sound.ts";
import { newRoute } from "../src/engine/flow.ts";
import { musicUrls, soundUrl, voiceUrl } from "../src/engine/manifest.ts";
import { backupProfile, previewProfile, previousProfile } from "../src/engine/profile.ts";
import { DEFAULT_SETTINGS, cursorAt, exportSave, importSave, isSave, loadSettings, readSave,
  saveSettings, writeSave } from "../src/engine/store.ts";
import { cleanText } from "../src/engine/text.ts";
import { performers, voiceIndex } from "../src/engine/voiceMix.ts";

const data=new Map();
Object.defineProperty(globalThis,"localStorage",{value:{
  getItem:k=>data.get(k)??null,
  removeItem:k=>data.delete(k),
  setItem:(k,v)=>data.set(k,v),
}});
const read=path=>readFileSync("public/"+path,"utf8");
const manifest=JSON.parse(read("data/manifest.json"));
const program=JSON.parse(read("data/scenario/2003.json"));
const tokens=read("data/scripts/root/2003.txt").split(",");
globalThis.fetch=async path=>{
  assert(["data/scenario/2003.json","data/scripts/root/2003.txt"].includes(path));
  return {ok:true,json:async()=>program,text:async()=>tokens.join(",")};
};
const scenes=["2003"];
const settings="wa2.settings";
const put=v=>data.set(settings,JSON.stringify(v));
const mix=Object.fromEntries(performers.map(([id],i)=>[id,i===0 ? 0 : i===1 ? 1 : .15]));
loadSettings().voiceMix[1]=.2;
assert.deepEqual(loadSettings().voiceMix,{});
put({lang:"jp"});
assert.deepEqual(loadSettings().voiceMix,{});
put({bgm:-1,voice:"NaN",se:0,voiceMix:{9:1}});
assert.deepEqual(loadSettings(),{...DEFAULT_SETTINGS,se:0});
saveSettings({...DEFAULT_SETTINGS,voice:Infinity,voiceMix:{1:NaN}});
assert.deepEqual(JSON.parse(data.get(settings)),DEFAULT_SETTINGS);
saveSettings({...DEFAULT_SETTINGS,bgm:0,voiceMix:mix});
assert.deepEqual(loadSettings().voiceMix,mix);

const [url,tail]=musicUrls(manifest,"root",1);
const pos=(part,seconds)=>({part,seconds});
const sound={
  bgm:{url,tail,vol:.75,loop:true,position:pos(1,3.25)},
  voice0:{url:voiceUrl("root/v00727"),vol:.9,loop:false},
  voice1:{url:voiceUrl("root/v00405"),vol:1,loop:false,position:pos(0,4.125)},
  voice2:{url:voiceUrl("root/v00406"),vol:0,loop:false,position:pos(0,5.125)},
  se0:{url:soundUrl(manifest,"root",3019),vol:.35,loop:true,position:pos(0,2.5)},
  se6:{url:soundUrl(manifest,"ic",8160),vol:1,loop:false,position:pos(0,0)},
};
assert.equal(voiceIndex(manifest.sound.voiceRoles)(sound.voice0.url),3);
const stop=(idx)=>({version:1,scene:"2003",scope:"root",idx,cursor:cursorAt(program.ops[idx]),sound,
  at:new Date().toISOString(),label:"音量测试",speaker:4,route:newRoute(),sprites:{},bg:null,filter:null});
const row={text:cleanText(tokens[program.ops[15].token]),speaker:cleanText(tokens[4]),voice:sound.voice0.url,stop:stop(15)};
const save={...stop(18),history:[row]};
assert(writeSave(5,save));
assert.deepEqual(await importSave(exportSave(save),scenes),save);
const source=await backupProfile(scenes);
data.clear();
put({voice:.3,lang:"jp"});
(await previewProfile(source,scenes)).restore();
assert.deepEqual(readSave(5),save);
assert.deepEqual(loadSettings(),{...DEFAULT_SETTINGS,bgm:0,voiceMix:mix});
(await previewProfile(previousProfile(),scenes)).restore();
assert.deepEqual(loadSettings(),{...DEFAULT_SETTINGS,voice:.3,lang:"jp"});
assert.equal(readSave(5),null);

const before=new Map(data);
for (const bad of [null,[],true,"",{"01":.2},{"1.0":.3},{9:.1},{256:.2},{1:-.01},{1:1.1},
    {3:null},{0:false},{1:"0.4"},{["__proto__"]:1},{constructor:.3}]) {
  const file=JSON.parse(source);
  file.entries[settings].voiceMix=bad;
  await assert.rejects(previewProfile(JSON.stringify(file),scenes));
}
for(const [key,cue] of Object.entries(sound)){
  for(const position of [null,[],{},pos(-1,1),pos("0",1),pos(2,0),pos(0,-.1),pos(0,86400.1),
      pos(0,"1"),{...pos(0,0),extra:0},...(key==="bgm"?[]:[pos(1,1)])]) {
    const invalid={...sound,[key]:{...cue,position}};
    assert(!isSave({...save,sound:invalid}));
    await assert.rejects(importSave(exportSave({...save,sound:invalid}),scenes));
    const file=JSON.parse(source);
    file.entries["wa2.save.5"].history[0].stop.sound=invalid;
    await assert.rejects(previewProfile(JSON.stringify(file),scenes));
  }
  assert(!isSave({...save,sound:{[key]:{...cue,position:pos(0,Infinity)}}}));
}
for(const bad of [
  {se00:sound.se0},{se7:sound.se0},{voice01:sound.voice1},{voice3:sound.voice1},
  {voice0:{...sound.voice0,position:pos(0,1)}},
  {bgm:{...sound.bgm,tail:undefined}},
  {voice1:{...sound.voice1,tail}},{se0:{...sound.se0,tail}},
]) await assert.rejects(importSave(exportSave({...save,sound:bad}),scenes));
assert.deepEqual(data,before);
assert(isSave({...save,sound:{voice0:{...sound.voice0,loop:true,position:pos(0,86400)}}}));

// Exercise restoration API parameters independently from decoding and browser scheduling.
const calls=[];
const methods=["stopAll","playBgm","playTogether","playVoice","position"];
const originals=Object.fromEntries(methods.map(k=>[k,audio[k]]));
try {
  for(const name of methods) audio[name]=(...args)=>calls.push([name,...args]);
  const imported=await importSave(exportSave(save),scenes);
  const resumed=restoreSound(imported.sound);
  assert.deepEqual(resumed,sound);
  assert.notEqual(resumed.voice1,imported.sound.voice1);
  assert.deepEqual(calls,[
    ["stopAll"],["playBgm",url,0,tail,true,.75,pos(1,3.25)],
    ["playVoice",sound.voice0.url,0,false,.9,undefined],
    ["playVoice",sound.voice1.url,1,false,1,pos(0,4.125)],
    ["playVoice",sound.voice2.url,2,false,0,pos(0,5.125)],
    ["playTogether",[{url:sound.se0.url,ch:0,loop:true,vol:.35,fadeMs:0,offset:pos(0,2.5)},
      {url:sound.se6.url,ch:6,loop:false,vol:1,fadeMs:0,offset:pos(0,0)}]],
  ]);
  audio.position=(k,u,t)=>{
    assert.notEqual(k,"voice0");
    assert.equal(u,sound[k].url);
    assert.equal(t,sound[k].tail);
    return k==="voice2" || k==="se6" ? undefined : pos(k==="bgm"?1:0,7.5);
  };
  const fresh=refreshSavedMusic(save);
  assert.deepEqual(fresh.sound,captureSound(sound));
  assert.equal(fresh.sound.voice0.position,undefined);
  assert(!fresh.sound.voice2 && !fresh.sound.se6);
  for(const k of ["bgm","voice1","se0"])assert.equal(fresh.sound[k].position.seconds,7.5);
  assert.equal(save.sound.voice1.position.seconds,4.125);
  calls.length=0;
  const legacy=Object.fromEntries(Object.entries(sound).map(([k,{position,...cue}])=>[k,cue]));
  restoreSound((await importSave(exportSave({...save,sound:legacy}),scenes)).sound);
  assert(calls.slice(1,5).every(call=>call.at(-1)===undefined));
  assert(calls[5][1].every(c=>c.offset===undefined));
} finally { Object.assign(audio,originals); }
console.log("Voice settings, legacy fallback, profile + history validation, BGM, layered voices and grouped SE offset restoration passed");
