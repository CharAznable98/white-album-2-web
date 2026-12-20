import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { equivalentProfiles, mergeProfiles } from "../src/engine/cloudMerge.ts";
import { available, newRoute } from "../src/engine/flow.ts";
import { defaultInputs, isInputPrefs } from "../src/engine/inputPrefs.ts";
import { pathTo } from "../src/engine/journey.ts";
import { backupProfile, previewProfile } from "../src/engine/profile.ts";
import { cursorAt, DELETED_KEY, DELETED_LIMIT } from "../src/engine/store.ts";
import { cleanText } from "../src/engine/text.ts";

const data=new Map();
Object.defineProperty(globalThis,"localStorage",{value:{
  getItem:key=>data.get(key)??null,
  setItem:(key,value)=>data.set(key,value),
  removeItem:key=>data.delete(key),
}});
const program=JSON.parse(readFileSync("public/data/scenario/2019.json"));
const script=readFileSync("public/data/scripts/root/2019.txt","utf8"), tokens=script.split(",");
const scenes=["2019"];
globalThis.fetch=async path=>{
  if (path==="data/scripts/root/2019.txt") return {ok:true,text:async()=>script};
  assert.equal(path,"data/scenario/2019.json");
  return {ok:true,json:async()=>program};
};
const at="2026-11-12T02:03:04.000Z";
const later="2026-11-19T02:03:04.000Z";
const raw=(entries,date=at)=>JSON.stringify({format:"wa2-web-profile",version:1,at:date,entries});
const entries=result=>JSON.parse(result.raw).entries;
const merge=(b,l,r,p)=>mergeProfiles(b===null?null:raw(b),raw(l),raw(r,later),p);
const route=newRoute([4,8]);
route.g[9]=route.g[10]=3;
const stop=idx=>({version:1,idx,scene:"2019",scope:"root",label:"分支",at,route,
  cursor:cursorAt(program.ops[idx]),sprites:{},filter:null,bg:null,clockMs:15});
const prompt=stop(program.ops.findIndex(op=>op.t==="choice"));
assert(program.ops[prompt.idx].options.every(option=>available(option,route)));
const lines=program.ops.flatMap((op,i)=>op.t==="line"?[stop(i)]:[]).slice(0,24);
const [a,b,c]=lines;
const auto="wa2.save.auto", first="wa2.save.0", last="wa2.save.59", quick="wa2.save.quick";
const flags="wa2.flags", read="wa2.read.2019", gallery="wa2.gallery.v1", journal="wa2.journey.v1";
const prefs="wa2.settings", input="wa2.input", startup="wa2.startup", checkpoints="wa2.checkpoints";
const idle={[startup]:0,[prefs]:{lang:"cn"},[flags]:[],[read]:"AAA="};
const cloud={[startup]:1,[prefs]:{lang:"jp"},[first]:a,[auto]:b};
assert.deepEqual(merge(null,idle,cloud),{raw:raw(cloud,later),conflicts:[]});
assert.deepEqual(merge(null,cloud,{}),{raw:raw(cloud),conflicts:[]});
assert.deepEqual(entries(merge({[first]:a},{},{[first]:a})),{});
assert.deepEqual(entries(merge({[first]:a},{[first]:a},{})),{});
assert.deepEqual(merge(null,{[first]:a},{[first]:Object.fromEntries(Object.entries(a).reverse())}).conflicts,[]);

const old={[first]:a,[quick]:b,[last]:a};
const local={[quick]:c,[last]:a,[flags]:[3]};
const remote={[first]:{...a,note:"保留"},[quick]:a,[last]:b,[read]:"CA=="};
for (const side of [undefined,"local","remote"]) {
  const result=merge(old,local,remote,side);
  assert.deepEqual(result.conflicts,side?[]:[quick,first]);
  const wanted=side==="remote"?{[first]:remote[first],[quick]:a}:{[quick]:c};
  assert.deepEqual(entries(result),{...wanted,[last]:b,[read]:"CA==",[flags]:[3]});
  await previewProfile(result.raw,scenes);
}

const resumed={...a,clockMs:3000,at:later,sprites:{1:"other"},route:{...route,flags:[8,4],preview:false},
  sound:{bgm:{url:"assets/audio/bgm/root/bgm00000.ogg",loop:true,vol:.5,position:{part:0,seconds:17}}}};
assert.equal(merge(null,{[auto]:resumed},{[auto]:a}).raw,raw({[auto]:a},later));
for (const [left,right] of [[resumed,b],[b,resumed]]) {
  const result=merge({[auto]:a},{[auto]:left},{[auto]:right});
  assert.deepEqual(result.conflicts,[]);
  assert.deepEqual(entries(result)[auto],b);
}
for (const changed of [c,{...b,readOffset:27},{...b,paragraph:1},{...b,route:{...route,pick:1}},
  {...b,route:{...route,preview:true}},{...b,route:{...route,trail:{id:"e".repeat(24),value:1}}}]) {
  assert.deepEqual(merge({[auto]:a},{[auto]:b},{[auto]:changed}).conflicts,[auto]);
}
assert.deepEqual(merge(null,{[first]:a},{[first]:resumed}).conflicts,[first]);
const row={speaker:cleanText(tokens[0])||null,text:cleanText(tokens[a.cursor.token]),stop:a};
const withHistory={...b,history:[row]};
const withClock={...b,at:later,clockMs:78,history:[{...row,stop:resumed}]};
const saved=raw({[auto]:withHistory,[first]:withHistory});
const reloaded=raw({[first]:withHistory,[auto]:withClock},later);
assert(equivalentProfiles(saved,reloaded));
assert(!equivalentProfiles(saved,raw({[auto]:withHistory,[first]:withClock})));
assert(!equivalentProfiles(saved,raw({[first]:withHistory})));
assert(!equivalentProfiles(saved,raw({[first]:withHistory,[auto]:c})));
assert(!equivalentProfiles(saved,raw({[auto]:withHistory,[first]:withHistory,[read]:"AQ=="})));
await previewProfile(saved,scenes);
await previewProfile(reloaded,scenes);
const progressed=raw({[first]:withHistory,[auto]:{...c,history:[row]}});
assert.deepEqual(mergeProfiles(saved,reloaded,progressed),{raw:progressed,conflicts:[]});

const settings={[input]:defaultInputs,[prefs]:{voice:.7,lang:"cn",voiceMix:{1:.2}},[startup]:1};
const mine=structuredClone(settings), theirs=structuredClone(settings);
mine[prefs].voice=.4;
mine[prefs].voiceMix[1]=.9;
mine[input].keys.log="j";
theirs[prefs]={voice:.9,lang:"jp",voiceMix:{1:.2,2:.8}};
theirs[input].keys.auto="j";
theirs[input].swipe.down="advance";
theirs[startup]=0;
const choices=merge(settings,mine,theirs,"remote");
assert.deepEqual(entries(choices)[prefs],{voice:.4,lang:"jp",voiceMix:{1:.9,2:.8}});
assert.equal(entries(choices)[startup],0);
assert.equal(entries(choices)[input].swipe.down,"advance");
assert.equal(entries(choices)[input].keys.log,"j");
assert(isInputPrefs(entries(choices)[input]));
await previewProfile(choices.raw,scenes);
theirs[input].keys.auto="i";
assert.equal(entries(merge(settings,mine,theirs))[input].keys.auto,"i");

const id="a".repeat(24), link="b".repeat(24);
const pick=value=>({value,text:String(value)});
const visit={id,save:prompt,picked:[]};
const child={id:link,save:{...prompt,route:{...route,trail:{id,value:2}}},picked:[]};
const common={[flags]:[4],[journal]:[visit],[read]:"AQ=="};
const left={[flags]:[4,5],[read]:"Aw==",[gallery]:["root|assets/bgs/bak/b100700.png"],
  [journal]:[{...visit,picked:[pick(1)]}],[first]:a};
const right={[flags]:[4,6],[read]:"BQCA",[gallery]:["ic|assets/bgs/ic/b100101.png"],
  [journal]:[{...visit,save:{...prompt,at:later},picked:[pick(2)]},child],[last]:c};
const combined=merge(common,left,right);
assert.deepEqual(combined.conflicts,[]);
const union=entries(combined);
assert.equal(union[read],"BwCA");
assert.deepEqual(new Set(union[flags]),new Set([4,5,6]));
assert.deepEqual(new Set(union[gallery]),new Set([...left[gallery],...right[gallery]]));
assert.deepEqual(union[journal][0].picked,[pick(1),pick(2)]);
assert.equal(pathTo(union[journal],union[journal][1]).length,2);
for (const profile of [common,left,right]) await previewProfile(raw(profile),scenes);
(await previewProfile(combined.raw,scenes)).restore();
assert.deepEqual(JSON.parse(await backupProfile(scenes)).entries,union);
const reused={...child,id,save:{...prompt,route:{...route,pick:3}}};
assert.deepEqual(merge(null,left,{[journal]:[reused]}).conflicts,[journal]);
assert.deepEqual(entries(merge(null,left,{[journal]:[reused,child]},"remote"))[journal],[reused,child]);
assert.deepEqual(merge(null,{[flags]:Array.from({length:256},(_,i)=>i)},{[flags]:[256]}).conflicts,[flags]);

const bin=lines.slice(0,5).map((save,slot)=>({save,slot,deletedAt:at}));
const before={[checkpoints]:lines.slice(2,10),[DELETED_KEY]:bin.slice(2)};
const here={[checkpoints]:[a,...lines.slice(2,9)],[DELETED_KEY]:[bin[0],bin[3],bin[4]]};
const there={[checkpoints]:[b,...lines.slice(2,9)],[DELETED_KEY]:[bin[1],bin[2],bin[3]]};
const recent=merge(before,here,there);
assert.deepEqual(recent.conflicts,[]);
assert.deepEqual(entries(recent)[checkpoints],lines.slice(0,8));
assert.deepEqual(entries(recent)[DELETED_KEY],[bin[0],bin[1],bin[3]]);
assert.equal(entries(recent)[DELETED_KEY].length,DELETED_LIMIT);
await previewProfile(recent.raw,scenes);
console.log("Cloud merge passed: first login, three-way edits/deletions, auto positions, settings, read bits, routes, recovery rings and real profile roundtrip.");
