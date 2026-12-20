/** node tools/test_scene_library.mjs
 * Deterministic network handoff tests, then real LSCR-derived scripts in both languages.
 * No browser, real server, timers for simulating latency or writes to public/. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { setImmediate as flush } from "node:timers/promises";
import { newRoute } from "../src/engine/flow.ts";
import { castAfterDialogue, entryPlate, frameAfterWait, indexedPlate, savedFrame, upcomingScene, voicedChapterExit } from "../src/engine/lookahead.ts";
import {indexPlates} from "./entry_plates.mjs";
import {fileURLToPath} from "node:url";
import { assetScope, bgUrl } from "../src/engine/manifest.ts";
import { Runner } from "../src/engine/runner.ts";
import { SceneLibrary } from "../src/engine/scenes.ts";

const digest=body=>"sha256-"+createHash("sha256").update(body).digest("base64");
const script=(id,scope="root")=>"scripts/"+scope+"/"+id+".txt";
const scenario=id=>"scenario/"+id+".json";
const program=op=>JSON.stringify({entry:{0:0},ops:[op]});
const load=(library,id,scope="root",signal=new AbortController().signal)=>library.load(id,scope,signal);
const abort={name:"AbortError"};

function fixture(build="A") {
  const files={};
  for (const id of ["1001","1002","1003"]) {
    files[script(id)]="对白,"+id+build;
    files[script(id,"root_jp")]="台詞,"+id+build;
    files[scenario(id)]=program({t:"line",token:build==="A"?0:1});
  }
  const integrity=Object.fromEntries(Object.entries(files).map(([k,v])=>[k,digest(v)]));
  const library=new SceneLibrary({build,integrity});
  const requests=[];
  globalThis.fetch=async (url,{signal,priority,integrity:sri,cache})=>{
    const key=url.slice("data/".length);
    assert.equal(url,"data/"+key);
    assert.equal(cache,"no-cache");
    assert.equal(sri,digest(files[key]),key+" stale release");
    signal.throwIfAborted();
    return new Promise((resolve,reject)=>{
      const done=(body=files[key],options)=>resolve(new Response(body,options));
      requests.push({key,priority,signal,done,reject});
      signal.addEventListener("abort",()=>reject(signal.reason),{once:true});
    });
  };
  function take(id,priority,scope="root",reuseProgram=false) {
    const keys=[script(id,scope)];
    if (!reuseProgram) keys.push(scenario(id));
    assert.deepEqual(requests.map(r=>r.key).sort(),keys.sort());
    assert(requests.every(r=>r.priority===priority));
    const pending=requests.splice(0);
    return {
      pending,
      complete(){for (const r of pending) r.done();},
      aborted(value){assert(pending.every(r=>r.signal.aborted===value));},
    };
  }
  return {library,requests,take,integrity};
}

async function handoff() {
  const {library:l,take,requests,integrity}=fixture();
  new SceneLibrary({}).prepare("1001","root");
  new SceneLibrary({integrity:{[scenario("1001")]:integrity[scenario("1001")]}}).prepare("1001","root");
  await assert.rejects(load(l,"1001","root",AbortSignal.abort()),abort);
  assert.equal(requests.length,0);

  const ready=[];
  l.prepare("1001","root",p=>ready.push(p));
  l.prepare("1001","root");
  const cancelled=take("1001","low");
  l.cancelPending();
  cancelled.aborted(true);
  l.prepare("1001","root",p=>ready.push(p));
  const stale=take("1001","low");
  l.prepare("1002","root",p=>ready.push(p));
  stale.aborted(true);
  const shared=take("1002","low");
  await flush(); // cancellation of the old hints cannot discard their replacement
  const actual=load(l,"1002");
  l.cancelPending();
  shared.aborted(false);
  shared.complete();
  const data=await actual;
  assert.equal(data.txt,"对白,1002A");
  assert.deepEqual(ready,[],"navigation already owns the hint");
  assert.equal(requests.length,0);
  l.commit(data);

  const controller=new AbortController();
  l.prepare("1001","root");
  const taken=take("1001","low");
  const stopped=load(l,"1001","root",controller.signal);
  controller.abort();
  await assert.rejects(stopped,abort);
  taken.aborted(true);
  assert.equal(requests.length,0,"an aborted navigation must not retry");
  const retry=load(l,"1001");
  take("1001","auto").complete();
  assert.equal((await retry).id,"1001");

  l.prepare("1003","root");
  const unwanted=take("1003","low");
  assert.equal(await load(l,"1002"),data);
  unwanted.aborted(true);
  l.prepare("1001","root",p=>ready.push(p));
  take("1001","low").complete();
  await flush();
  l.cancelPending(); // a finished, validated hint is still usable
  const prepared=await load(l,"1001");
  assert.deepEqual(ready,[prepared.program]);
  assert.equal(requests.length,0);
}

async function cache() {
  const {library:l,take,requests}=fixture();
  async function fetchScene(id,commit=true) {
    const pending=load(l,id);
    take(id,"auto").complete();
    const data=await pending;
    if (commit) l.commit(data);
    return data;
  }
  const cn=await fetchScene("1001",false);
  const messages=[];
  // A worker may take control between a cold fetch and a successful commit.
  const worker={controller:{postMessage:m=>messages.push(m)}};
  Object.defineProperty(navigator,"serviceWorker",{value:worker,configurable:true});
  try {
    l.commit(cn);
    l.commit(cn);
    l.prepare("1001","root");
    assert.equal(await load(l,"1001"),cn);
    l.prepare("1001","root_jp");
    take("1001","low","root_jp",true).complete();
    const jp=await load(l,"1001","root_jp");
    assert.equal(jp.txt,"台詞,1001A");
    assert.equal(jp.program,cn.program);
    l.commit(jp);
    assert.equal(await load(l,"1001"),cn);
    assert.deepEqual(messages,[{type:"cache-current-scene",scene:"1001",lang:"zh-CN",build:"A"}]);
    const second=await fetchScene("1002");
    await fetchScene("1003",false); // rejected cursor ticket must not evict either
    assert.equal(await load(l,"1002"),second);
    assert.equal(await load(l,"1001","root_jp"),jp);
    l.commit(jp);
    await fetchScene("1003");
    assert.equal(await load(l,"1001"),cn);
    assert.equal(await load(l,"1001","root_jp"),jp);
    await fetchScene("1002"); // least recently committed scene was evicted
    assert.equal(requests.length,0);
  } finally { delete navigator.serviceWorker; }

  const b=fixture("B");
  const fresh=load(b.library,"1001");
  b.take("1001","auto").complete();
  const next=await fresh;
  assert.equal(next.txt,"对白,1001B");
  assert.equal(next.program.ops[0].token,1);
  assert.equal(cn.program.ops[0].token,0);
}

async function corruption() {
  // Model invalid responses even when a manifest happens to sign bad data.
  for (const [key,body,options] of [
    [script("1001"),"ok",{status:206}],
    [script("1001"),"ok",{headers:{"Content-Type":"text/html"}}],
    [script("1001")," \n <!doctype html>"],
    [script("1001"),new Uint8Array([0xc3,0x28])],
    [script("1001"),"bad\uFFFD"],
    [script("1001"),""],
    [scenario("1001"),"{"],
    [scenario("1001"),'{"ops":[],"entry":{"0":0}}'],
    [scenario("1001"),program({t:"line",token:2})],
    [scenario("1001"),program({t:"choice",options:[{token:2}]})],
    [scenario("1001"),program({t:"choice",options:[]})],
    [scenario("1001"),program({t:"branch",to:-1})],
    [scenario("1001"),program({t:"branch",to:2})],
  ]) {
    const {library:l,take}=fixture();
    const bad=load(l,"1001");
    for (const r of take("1001","auto").pending) {
      if (r.key===key) r.done(body,options);
      else r.done();
    }
    await assert.rejects(bad,undefined,"unexpected acceptance of "+key+" "+body);
    const retry=load(l,"1001");
    take("1001","auto").complete();
    assert.equal((await retry).id,"1001");
  }
  for (const adopted of [true,false]) {
    const {library:l,take}=fixture();
    l.prepare("1001","root");
    const failed=take("1001","low");
    const foreground=adopted && load(l,"1001");
    failed.pending[0].reject(new TypeError("digest mismatch"));
    await flush();
    failed.aborted(true);
    const retry=foreground || load(l,"1001");
    take("1001","auto").complete();
    assert.equal((await retry).id,"1001");
  }
}

function boundaries() {
  const vm=new Runner(),line={t:"line",token:0},jump={t:"goto",scene:"1002",label:0};
  const state=newRoute();
  for (const obstacle of [{t:"branch",test:1,to:3},{t:"choice",options:[]},
    {t:"movie",id:10},line,{t:"end"},{t:"return"}]) {
    vm.load("1001","line",{entry:{0:0},ops:[line,obstacle,jump]},state);
    assert.equal(upcomingScene(vm),undefined,"prefetched across "+obstacle.t);
  }
  vm.load("1001","line",{entry:{0:0},ops:[line,...Array(24).fill({t:"decrement"}),jump]},state);
  assert.equal(upcomingScene(vm),undefined,"prefetched past scan limit");
  assert.deepEqual(state,newRoute());
}

function firstPlate(manifest,source,dest,route,reduced=false) {
  const vm=new Runner(),scope=assetScope(manifest,dest.scene);
  vm.load(dest.scene,source.txt,source.program,route,dest.idx,dest.label);
  for (let i=0;i<80;i++) {
    const step=vm.step(!reduced);
    for (const name of vm.bgStems??[]) {
      const url=bgUrl(manifest,scope,name);
      if (url) return url;
    }
    if (reduced) return;
    if (step.kind==="movie") vm.afterMovie();
    else if (step.kind!=="wait") return;
  }
  assert.fail("No stop at "+dest.scene);
}

function voicedExits(manifest,sources) {
  const hits=[];
  const casts=[];
  let lines=0;
  for (const [id,{program,txt}] of sources) {
    const probe=new Runner(),route=newRoute();
    probe.load(id,txt,program,route);
    for (const [idx,op] of program.ops.entries()) {
      if (op.t!=="line") continue;
      lines++;
      // Give every adjacent voice the benefit of the doubt. Replay each
      // positive prediction in a fresh VM to check actual cue emission.
      probe.idx=idx;
      const previous=program.ops[idx-1];
      probe.sounds=previous?.rec?.ev==="voice" ? [previous.rec] : [];
        const cast=castAfterDialogue(manifest,probe);
        if (cast) casts.push([id,idx,cast]);
      const dest=voicedChapterExit(probe);
      assert.equal(probe.idx,idx);
      if (!dest) continue;
      const vm=new Runner();
      vm.load(id,txt,program,newRoute(),idx-1);
      assert.equal(vm.step(true).kind,"line");
      assert.equal(vm.idx,idx);
      assert.deepEqual(voicedChapterExit(vm),dest);
      vm.afterLine();
      let next=vm.step(),extra=0;
      if (next.kind==="line") {
        assert.equal(next.speaker,null);
        extra++;
        vm.afterLine();
        next=vm.step();
      }
      assert.deepEqual(next,{kind:"goto",target:dest.scene,label:dest.label});
      assert(indexedPlate(manifest,dest));
      assert.equal(indexedPlate(manifest,dest),firstPlate(manifest,sources.get(dest.scene),dest,vm.route));
      hits.push([id,idx,dest.scene,extra]);
    }
    assert.deepEqual(route,newRoute());
  }
  assert.equal(lines,71135);
    assert.deepEqual(casts,[["1008",15,{
      voices:[6,7,8,9,10].map(n=>"assets/audio/voice/ic/v"+String(4100+n).padStart(5,"0")+".ogg"),
      urls:["assets/sprites/ic/kaz003104.png","assets/sprites/root/set003101.png","assets/bgs/bak/b100500.png"],
    }]]);
    const opening=sources.get("1008");
    const inspect=program=>{
      const r=new Runner();
      r.load("1008",opening.txt,program,newRoute(),14);
      assert.equal(r.step(true).kind,"line");
      return castAfterDialogue(manifest,r);
    };
    assert.deepEqual(inspect(opening.program),casts[0][2]);
    for(const t of ["branch","choice","goto","call","movie","end"])
      assert.equal(inspect({...opening.program,ops:opening.program.ops.with(19,{t})}),undefined);
    assert.equal(inspect({...opening.program,visuals:{20:[{ev:"img",clear:true}]}}),undefined);
    assert.equal(inspect({...opening.program,interludes:{22:{script:"catch",label:1}}}),undefined);
  assert.deepEqual(hits,[["1007",4594,"1008",1],["1009_030",335,"1010",0]]);
  console.log("Voiced chapter exits before playback duration checks",hits,"of",lines,"lines");

  const {program,txt}=sources.get("1007");
  function at(changes={},idx=4593) {
    const r=new Runner();
    r.load("1007",txt,{...program,...changes},newRoute(),idx);
    assert.equal(r.step(true).kind,"line");
    return r;
  }
  const live=at();
  assert.deepEqual(voicedChapterExit(live),{scene:"1008",label:0});
  assert.equal(upcomingScene(live),undefined,"general lookahead must still stop at narration");
  live.paragraphs=2;
  assert.equal(voicedChapterExit(live),undefined);
  assert.equal(voicedChapterExit(at({},4594)),undefined,"restoring directly did not emit a voice");
  assert.equal(voicedChapterExit(at({},4598)),undefined,"silent closing line");
  const effect=rec=>({t:"effect",rec});
  for (const barrier of [
    {t:"branch",test:1,to:4598},{t:"choice",options:[]},{t:"call",scene:"1008",label:0},
    {t:"line",token:2511},{t:"movie",id:1},{t:"return"},
    ...["voice","seCh","bgm","spr","overlay","menu"].map(ev=>effect({ev})),
  ]) {
    const ops=program.ops.slice();
    ops[4597]=barrier;
    assert.equal(voicedChapterExit(at({ops})),undefined,JSON.stringify(barrier));
  }
  for (const [i,patch] of [[4593,{loop:1}],[4593,{ch:1}],[4593,{vol:0}],
    [4596,{transition:128}],[4596,{stems:["b102010"]}],[4596,{alternateStems:["b102010"]}]]) {
    const ops=program.ops.slice();
    ops[i]=effect({...ops[i].rec,...patch});
    assert.equal(voicedChapterExit(at({ops})),undefined,JSON.stringify(patch));
  }
  for (const parallel of [
    {interludes:{}},{interludes:{...program.interludes,4599:{script:"catch2",label:0}}},
    {visuals:{4598:[{ev:"overlay"}]}},{audioBefore:{4599:[{ev:"seCh"}]}},
    {demoLines:[4598]},{deadlines:{4598:1500}},{pages:{4598:{novel:true,before:[]}}},
  ]) assert.equal(voicedChapterExit(at(parallel)),undefined);
}

async function scripts() {
  const dir=new URL("../public/data/",import.meta.url);
  const manifest=JSON.parse(readFileSync(new URL("manifest.json",dir)));
  const ids=readdirSync(new URL("scenario/",dir)).filter(x=>x.endsWith(".json")).map(x=>x.slice(0,-5));
  assert.deepEqual(ids.sort(),[...manifest.scripts.root].sort());
  assert.deepEqual(ids,[...manifest.scripts.root_jp].sort());
  const reads=new Set(),sources=new Map(),returns=new Map();
  globalThis.fetch=async (url,{integrity})=>{
    const bytes=readFileSync(new URL("../public/"+url,import.meta.url));
    assert.equal(integrity,digest(bytes),url);
    assert(!reads.has(url),"duplicate "+url);
    reads.add(url);
    return new Response(bytes);
  };
  const library=new SceneLibrary(manifest);
  for (const id of ids) {
    const cn=await load(library,id);
    library.commit(cn);
    const jp=await load(library,id,"root_jp");
    assert.equal(jp.program,cn.program);
    library.commit(jp);
    sources.set(id,cn);
    for (const [idx,op] of cn.program.ops.entries()) if (op.t==="call") {
      returns.set(op.scene,{scene:id,idx:idx+1,pick:2});
    }
  }
  assert.equal(reads.size,ids.length*3);
  manifest.entryPlates=await indexPlates(fileURLToPath(new URL("../",dir)),manifest);
  voicedExits(manifest,sources);
  let verified=0;
  for(const [scene,source] of sources) {
    for(const label of Object.keys(source.program.entry).map(Number)) {
      const dest={scene,label};
      assert.equal(indexedPlate(manifest,{...dest,idx:99}),undefined,"return addresses must bypass entry hints");
      for(const reduced of [false,true]) {
        const plate=indexedPlate(manifest,dest,reduced);
        if(!plate)continue;
        assert.equal(plate,firstPlate(manifest,source,dest,newRoute(),reduced),JSON.stringify({dest,reduced}));
        verified++;
      }
    }
  }
  assert(verified>=200);
  let shots=0,withCast=0;
  for (const [id,{program,txt}] of sources) {
    for (const [i,op] of program.ops.entries()) {
      if (op.t!=="effect" || op.rec.ev!=="wait" || op.rec.frames<180) continue;
      const r=new Runner();
      r.load(id,txt,program,newRoute(),i+1);
      const before=JSON.stringify(r.route);
      const frame=frameAfterWait(manifest,r);
      assert.equal(r.idx,i+1);
      assert.equal(JSON.stringify(r.route),before);
      if (!frame) continue;
      shots++;
      if (frame.length>1) withCast++;
      const next=r.step(true);
      assert(next.plate,id+"."+i+" did not present a blocking plate");
      assert.equal(frame.at(-1),bgUrl(manifest,assetScope(manifest,id),r.bgStems[0]));
      for (const sprite of frame.slice(0,-1)) assert(Object.values(r.sprites).some(
        file=>file.toLowerCase().replace(/\.tga$/,".png")===sprite.split("/").at(-1).toLowerCase()),id+"."+i);
    }
  }
  const {program,txt}=sources.get("1002");
  const r=new Runner();
  r.load("1002",txt,program,newRoute(),8);
  assert.deepEqual(frameAfterWait(manifest,r).map(url=>url.split("/").at(-1)),["tak001111.png","b100401.png"]);
  for (const barrier of [{t:"choice"},{t:"line"},{t:"branch",to:11},{t:"movie"},{t:"effect",rec:{ev:"wait"}}]) {
    const ops=program.ops.slice();
    ops[10]=barrier;
    r.load("1002",txt,{...program,ops},newRoute(),8);
    assert.equal(frameAfterWait(manifest,r),undefined);
  }
  assert(shots>0 && withCast>0);
  console.log("Fixed waits leading to a verified next shot",shots,"including cast",withCast);
  const stop={scene:"2003",version:1,route:newRoute(),bgStems:["tv001","b100700"],
    sprites:{a:"https://example.org/bad.tga",b:"../../bad.tga"},spriteStyle:{}};
  assert.deepEqual([...savedFrame(manifest,stop)],["assets/bgs/bak/b100700.png"]);
  assert.equal(savedFrame(manifest,{...stop,version:undefined}).size,0);
  assert.equal(savedFrame(manifest,{...stop,route:{...stop.route,pick:1}}).size,0);
  assert.equal(savedFrame(manifest,{...stop,cursor:{kind:"movie"}}).size,0);
  console.log("Verified",verified,"indexed entry plates in normal and reduced motion");
  const totals={line:0,interlude:0,goto:0,call:0,return:0,cardGoto:0};
  let plates=0;
  for (const [id,{program,txt}] of sources) {
    const runner=new Runner(),route=newRoute([2,5]);
    route.pick=3;
    route.g[0]=1;
    if (returns.has(id)) route.stack.push(returns.get(id));
    const before=structuredClone(route);
    runner.load(id,txt,program,route);
    const probe=(idx,card)=>{
      runner.idx=idx;
      const predicted=upcomingScene(runner,card);
      assert.equal(runner.idx,idx);
      assert.equal(runner.route,route);
      if (!predicted) return;
      const where=id+"/"+idx+(card?" CATCH":"");
      const vm=new Runner();
      vm.load(id,txt,program,structuredClone(before),idx);
      if (!card) vm.afterLine();
      const step=vm.step();
      assert.equal(step.kind,"goto",where);
      const destination={scene:step.target,...("idx" in step?{idx:step.idx}:{label:step.label})};
      assert.deepEqual(predicted,destination,where);
      const target=sources.get(predicted.scene).program;
      assert(target.ops[predicted.idx??target.entry[predicted.label]],where+" invalid destination");
      const image=entryPlate(manifest,predicted,target);
      if (image) {
        const actual=firstPlate(manifest,sources.get(step.target),destination,vm.route);
        assert.equal(image,actual,where+" wrong entry image for "+step.target);
        plates++;
      }
      totals[card?"cardGoto":vm.events[vm.idx].t]++;
      if (!card) {
        runner.paragraphs=2;
        assert.equal(upcomingScene(runner),undefined,where+" incomplete paragraph");
        runner.paragraphs=1;
      }
    };
    for (const [idx,op] of program.ops.entries()) {
      if (op.t==="line") { totals.line++; probe(idx,false); }
      if (program.interludes?.[idx]) { totals.interlude++; probe(idx,true); }
    }
    assert.deepEqual(route,before,id+" lookahead modified route");
  }
  assert.deepEqual(totals,{line:71135,interlude:219,goto:149,call:3,return:2,cardGoto:128});
  assert.equal(plates,226);
  console.log(ids.length+" bilingual scripts, validated navigation predictions",{...totals,plates});
}

const original=globalThis.fetch;
try {
  await handoff();
  await cache();
  await corruption();
  boundaries();
  console.log("Scene cache, cancellation, handoff, retries, invalid content and release isolation passed");
  await scripts();
} finally { globalThis.fetch=original; }
