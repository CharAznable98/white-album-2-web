import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {newRoute} from "../src/engine/flow.ts";
import {Runner} from "../src/engine/runner.ts";
import {cursorAt,exportSave,importSave,resumeIndex,resumeSpeaker,validateReturnStack} from "../src/engine/store.ts";
import {returnSites} from "./return_sites.mjs";
import {cleanText} from "../src/engine/text.ts";

const read=path=>readFileSync("public/data/"+path,"utf8");
const scenes=JSON.parse(read("manifest.json")).scripts.root;
const programs=new Map(scenes.map(id=>[id,JSON.parse(read("scenario/"+id+".json"))]));
const scripts=new Map();
const script=(scene,scope="root")=>{
  const path="data/scripts/"+scope+"/"+scene+".txt";
  if(!scripts.has(path)) scripts.set(path,readFileSync("public/"+path,"utf8").split(","));
  return scripts.get(path);
};
const load=save=>importSave(exportSave(save),scenes,programs,scripts);
const stop=(scene,idx)=>({scene,idx,scope:"root",route:newRoute([0,21]),label:"",at:"",
  bg:null,filter:null,sprites:{}});

// Reconstruct the pre-timing instruction stream using recompile.py's
// offset contract, then compare actual playthroughs by source token.
function play(scene,program) {
  const runner=new Runner(), stops=new Map();
  runner.load(scene,script(scene).join(","),program,newRoute([0,21]));
  for (let i=0;i<program.ops.length;i++) {
    const event=runner.step();
    if (event.kind==="goto") return stops;
    if (event.kind==="movie") {runner.afterMovie();continue;}
    assert.equal(event.kind,"line");
    stops.set(program.ops[runner.idx].token,[runner.idx,runner.speaker]);
    runner.afterLine();
  }
  assert.fail("no scene transition");
}
const corrections=[];
let count=0;
for(const scene of ["1008","1008_030","2001"]) {
  const p=programs.get(scene), current=play(scene,p);
  const ops=p.ops.flatMap((o,i)=>{
    if (p.inserted.includes(i)) return [];
    if (o.t==="branch") return [{...o,to:o.to-p.inserted.filter(j=>j<o.to).length}];
    if (scene==="2001" && o.t==="speaker" && o.token===595) return [{...o,token:0}];
    return [o];
  });
  for(const [token,[old,speaker]] of play(scene,{ops,entry:p.entry})) {
    const [idx,expected]=current.get(token);
    const legacy={...stop(scene,old),speaker};
    assert.equal(resumeIndex(legacy,p),idx);
    assert.equal(resumeSpeaker(legacy,p,idx),expected);
    if(speaker!==expected) corrections.push([scene,old,speaker,idx,expected]);
    count++;
  }
}
assert.equal(count,968);
assert.equal(corrections.length,8);
for(const [scene,old,speaker,idx,expected] of corrections) {
  const p=programs.get(scene);
  const cursor=cursorAt(p.ops[idx]);
  for(const scope of ["root","root_jp"]) {
    const tokens=script(scene,scope),name=n=>cleanText(tokens[n])||null;
    const legacy={...stop(scene,old),speaker,scope};
    legacy.route.g[7]=3;
    legacy.route.pick=2;
    const migrated=await load(legacy);
    assert.equal(migrated.speaker,expected,scene+"/"+idx);
    assert.equal(migrated.idx,idx);
    assert.deepEqual(migrated.route,legacy.route);
    assert.deepEqual(await load(migrated),migrated);
    // A previous import can already have remapped the cursor but kept the
    // wrong speaker. Rewind rows also contain the old name in plain text.
    const row={stop:{...legacy,version:1,cursor,idx},text:cleanText(tokens[cursor.token]),speaker:name(speaker)};
    const result=await load({...migrated,history:[row]});
    assert.equal(result.history[0].speaker,name(expected));
    assert.equal(result.history[0].stop.speaker,expected);
    await assert.rejects(load({...migrated,history:[{...row,speaker:"forged"}]}));
    assert.deepEqual(await load(result),result);
  }
}

// Resume inside each native subroutine. Both callers of each Coda scene
// must recover their own return address and selection register.
let calls=0;
for(const [scene,program] of programs) for(const [i,op] of program.ops.entries()) {
  if(op.t!=="call") continue;
  const child=programs.get(op.scene);
  const idx=child.ops.findIndex((o,j)=>j>=child.entry[op.label] && o.t==="line");
  const save=stop(op.scene,idx);
  const frame={scene,idx:i+1,pick:2};
  save.route.stack.push(frame);
  const start=child.entry[op.label];
  // IC's label 10 contains no stops. Its first line actually belongs to a
  // different entry, beyond the return. It cannot have this stack frame.
  const transient=op.label===10;
  if(transient) {
    assert(idx>=child.entry[0]);
    await assert.rejects(load(save));
  } else {
    // The two Coda subroutines both end in Return. Mixing their frames
    // makes the reader resume at a different part of the caller.
    const sibling=op.scene==="3014_2"?"3014_3":"3014_2";
    const wrong=program.ops.findIndex(o=>o.t==="call" && o.scene===sibling);
    assert(wrong>=0);
    const stack=[{...frame,idx:wrong+1}];
    await assert.rejects(load({...save,route:{...save.route,stack}}));
  }
  const restored=transient ? {...structuredClone(save),idx:start} : await load(save);
  const runner=new Runner();
  runner.load(op.scene,script(op.scene).join(","),child,restored.route,restored.idx);
  for(let n=0;n<=child.ops.length;n++) {
    const event=runner.step();
    if(event.kind==="line") { runner.afterLine(); continue; }
    assert.deepEqual(event,{kind:"goto",target:scene,idx:i+1});
    assert.equal(runner.route.pick,frame.pick);
    assert.deepEqual(runner.route.stack,[]);
    calls++;
    break;
  }
  const unrelated=stop("2003",programs.get("2003").ops.findIndex(o=>o.t==="line"));
  await assert.rejects(load({...unrelated,route:save.route}));
  await assert.rejects(load({...save,route:{...save.route,stack:[frame,frame]}}));
}
assert.equal(calls,5);
console.log("Legacy saves: 968 dialogue stops, 8 speaker fixes in both languages, rewind and 5 call/return paths passed");

// Both 3014 and 3015 call the same two subroutines. Walk the real route
// from 3001 for both values of the repeat flag. Silence presentation only,
// keeping PCs, choices, script transfers and register updates unchanged.
const logic=new Map(),seen=new Set(),arrivals=[];
for(const [scene,p] of programs) if(scene>="3001" && scene<"3016") {
  logic.set(scene,{entry:p.entry,ops:p.ops.map(o=>
    ["effect","speaker","filter","line","movie"].includes(o.t)?{t:"speaker",token:0}:o)});
}
function walk(scene,state,idx,label=0) {
  if(scene==="3016") return;
  const key=JSON.stringify([scene,state,idx,label]);
  if(seen.has(key)) return;
  seen.add(key);
  if(scene==="3014_2" || scene==="3014_3") arrivals.push([scene,structuredClone(state)]);
  const runner=new Runner();
  runner.load(scene,"",logic.get(scene),state,idx,label);
  runner.tokens=script(scene);
  const event=runner.step();
  if(event.kind==="choice") {
    for (const choice of event.options) {
      const next=structuredClone(state);
      next.pick=choice.value;
      walk(scene,next,runner.idx+1);
    }
  } else {
    assert.equal(event.kind,"goto");
    walk(event.target,state,event.idx,event.label);
  }
}
for (const flags of [[21],[4,21]]) walk("3001",newRoute(flags));
const sites=returnSites("public/data");
assert.equal(Object.values(sites).flat().length,calls);
assert.equal(arrivals.length,1544);
const combinations=new Set();
for (const [scene,route] of arrivals) {
  const frame=route.stack[0];
  combinations.add([scene,route.g[22],route.g[25],frame.scene,frame.pick].join("/"));
  const p=programs.get(scene),idx=p.ops.findIndex(o=>o.t==="line");
  const legacy={...stop(scene,idx),route};
  const current={...legacy,version:1,cursor:cursorAt(p.ops[idx])};
  assert.deepEqual(await load(current),current);
  const noFrame={...route,stack:[]};
  const fixed=await load({...legacy,route:noFrame});
  assert.deepEqual(fixed.route,route);
  assert.deepEqual(await load(fixed),fixed);
  const local=structuredClone(noFrame);
  await validateReturnStack(legacy,local,p,idx,async callee=>sites[callee]);
  assert.deepEqual(local,route);
  const replay=new Runner();
  replay.load(scene,"",logic.get(scene),local,idx);
  assert.deepEqual(replay.step(),{kind:"goto",target:frame.scene,idx:frame.idx});
  assert.equal(local.pick,frame.pick);
  assert.deepEqual(local.stack,[]);
  await assert.rejects(load({...current,route:noFrame}));
  const other=frame.scene==="3014"?"3015":"3014";
  const wrong=programs.get(other).ops.findIndex(op=>op.t==="call" && op.scene===scene);
  assert(wrong>=0);
  const swapped={scene:other,idx:wrong+1,pick:other==="3014"?2:0};
  for (const bad of [swapped,{...frame,pick:swapped.pick}]) {
    await assert.rejects(load({...current,route:{...route,stack:[bad]}}));
  }
}
assert.deepEqual([...combinations].sort(),["3014_2","3014_3"].flatMap(id=>[
  id+"/0/1/3015/0",id+"/0/2/3014/2",id+"/1/0/3015/0",
]));
console.log("Coda: repaired and replayed",arrivals.length,"call states with offline and imported return sites");
for (const scene of ["3014_2","3014_3"]) {
  const p=programs.get(scene),idx=p.ops.findIndex(o=>o.t==="line");
  const direct={...stop(scene,idx),version:1,cursor:cursorAt(p.ops[idx])};
  assert.deepEqual(await load(direct),direct);
  await validateReturnStack(direct,direct.route,p,idx,async()=>assert.fail("direct entry requested a caller"));
  const legacy=stop(scene,idx);
  legacy.route.g[25]=2;
  const site=sites[scene].find(s=>s.scene==="3014");
  await assert.rejects(validateReturnStack(legacy,legacy.route,p,idx,async()=>[site,site]));
  assert.deepEqual(legacy.route.stack,[],"ambiguous return mutated the local route");
}

if(process.argv.includes("--browser")) {
  const {chromium}=await import("playwright-core");
  const base=process.env.BASE??"http://localhost:4174/";
  const browser=await chromium.launch({executablePath:process.env.CHROME??"C:/Program Files/Google/Chrome/Application/chrome.exe"});
  try {
    for (const [scene,old,speaker,idx,expected] of corrections) {
      const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,reducedMotion:"reduce"});
      p.setDefaultTimeout(10000);
      const save={...stop(scene,old),speaker};
      const lang=old%2?"cn":"jp";
      const scope=lang==="cn"?"root":"root_jp";
      await p.addInitScript(({save,lang})=>{
        localStorage.setItem("wa2.save.auto",JSON.stringify(save));
        localStorage.setItem("wa2.settings",JSON.stringify({timedDialogue:false,lang}));
      },{save,lang});
      await p.goto(base+"?title=1");
      await p.getByRole("button",{name:/自动档/}).tap();
      await p.waitForFunction(idx=>window.__wa2?.idx===idx && !!window.__wa2.line,idx);
      const result=await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
      assert.equal(result.speaker,expected);
      assert.equal(result.scope,scope);
      const names=await p.locator(".dialogue-speaker").allTextContents();
      assert.deepEqual(names,expected?[cleanText(script(scene,scope)[expected])]:[]);
      await p.close();
    }
    console.log("Phone auto-load: 8 corrected speaker labels and updated local autosaves passed");
  } finally { await browser.close(); }
}
