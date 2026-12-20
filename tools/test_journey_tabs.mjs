// Race two readers of the same 2019 prompt. Keep each child's original
// predecessor and selected answer, including when one tab ran out of space.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {newRoute} from "../src/engine/flow.ts";
import {Runner} from "../src/engine/runner.ts";
import {cursorAt,PROFILE_REVISION} from "../src/engine/store.ts";
const key="wa2.journey.v1";
const memory=new Map(),events=new EventTarget();
let blocked=false;
Object.defineProperty(globalThis,"window",{value:events});
Object.defineProperty(globalThis,"localStorage",{value:{
  getItem:k=>memory.get(k)??null,
  setItem:(k,v)=>{if(blocked)throw new DOMException("busy","QuotaExceededError");memory.set(k,v)},
}});
const a=await import("../src/engine/journey.ts?readerA");
const b=await import("../src/engine/journey.ts?readerB");
const program=JSON.parse(readFileSync("public/data/scenario/2019.json"));
const route=newRoute();
route.g[8]=route.g[9]=route.g[10]=3;
const r=new Runner();
r.load("2019",readFileSync("public/data/scripts/root/2019.txt","utf8"),program,
  route,program.ops.findIndex(o=>o.t==="choice"));
const snapshot=()=>({version:1,scene:r.scene,idx:r.idx,scope:"root",label:"分支",filter:null,
  sprites:{},bg:null,at:new Date().toISOString(),route:structuredClone(route),cursor:cursorAt(program.ops[r.idx])});
const root=snapshot(), options=r.step().options;
assert.deepEqual(options.map(o=>o.value),[1,2,3]);
a.noteChoice(root);
const initial=memory.get(key);
blocked=true;
a.noteSelection(route,root,options[2]);
assert(a.journey().temporary);
r.choose(3);
for (let i=0;i<100;i++) {
  const step=r.step();
  if(step.kind==="choice") break;
  assert.equal(step.kind,"line");
  r.afterLine();
}
const second=snapshot();
assert.equal(second.cursor.kind,"choice");
a.noteChoice(second);
blocked=false;
b.noteSelection(structuredClone(root.route),root,options[0]);
assert.deepEqual([...a.noteChoice(root)].sort(),[1,3],"the other tab's real selection was erased");
assert(!a.journey().temporary);
const trail=JSON.parse(memory.get(key));
const leaf=trail.find(n=>n.save.idx===second.idx);
assert.deepEqual(a.pathTo(trail,leaf).map(n=>n.save.idx),[root.idx,second.idx]);
assert.equal(leaf.save.route.trail.value,3);
console.log("2019 first and second prompts, quota recovery and alternate answer passed");

// Profile restore replaces the complete journey. Even the same unlocks
// don't authorize a pending branch from the old profile to be reinserted.
blocked=true;
a.noteSelection(structuredClone(root.route),root,options[1]);
blocked=false;
memory.set(PROFILE_REVISION,"another-profile");
memory.set(key,initial);
assert.deepEqual(a.journey().nodes,JSON.parse(initial));
assert.deepEqual([...a.noteChoice(root)],[]);
console.log("New profile discarded the prior pending choices");

// Model simultaneous writes with two independent snapshots. The storage
// event is delivered only after the browser has published the second edit.
a.noteSelection(structuredClone(root.route),root,options[0]);
memory.set(key,initial);
b.noteSelection(structuredClone(root.route),root,options[2]);
events.dispatchEvent(Object.assign(new Event("storage"),{key}));
assert.deepEqual(JSON.parse(memory.get(key))[0].picked.map(p=>p.value).sort(),[1,3]);
memory.delete(key);
events.dispatchEvent(Object.assign(new Event("storage"),{key}));
assert.equal(a.journey().nodes.length,0);
assert(!memory.has(key),"an intentional clear was undone");
console.log("Concurrent edits retained both answers without undoing a clear");

if(process.argv.includes("--browser")) {
  const {build}=await import("esbuild");
  const {existsSync}=await import("node:fs");
  const {chromium,firefox,webkit}=await import("playwright-core");
  const code=(await build({entryPoints:["src/engine/journey.ts"],bundle:true,
    format:"esm",write:false,logLevel:"silent"})).outputFiles[0].text;
  for(const engine of [chromium,firefox,webkit]) {
    const browser=await engine.launch(engine===chromium ? {executablePath:process.env.CHROME??[
      "C:/Program Files/Google/Chrome/Application/chrome.exe",
      "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync)} : {});
    try {
      const context=await browser.newContext();
      await context.route("**/*",r=>r.fulfill(r.request().url().endsWith(".js") ?
        {contentType:"text/javascript",body:code} :
        {contentType:"text/html",body:'<script type="module">import * as j from "/test.js";window.j=j;</script>'}));
      const tabs=await Promise.all([context.newPage(),context.newPage()]);
      await Promise.all(tabs.map(async tab=>{
        tab.setDefaultTimeout(6000);
        await tab.goto("http://127.0.0.1:6625/");
        await tab.waitForFunction(()=>!!window.j);
      }));
      const [left,right]=tabs;
      for(let turn=0;turn<25;turn++) {
        await left.evaluate(({key,revision,initial,turn})=>{
          localStorage.setItem(revision,"~"+turn);
          localStorage.setItem(key,initial);
          localStorage.setItem(revision,"done-"+turn);
        },{key,revision:PROFILE_REVISION,initial,turn});
        await right.waitForFunction(({revision,turn,initial,key})=>
          localStorage.getItem(revision)==="done-"+turn && localStorage.getItem(key)===initial,
          {revision:PROFILE_REVISION,turn,initial,key},{polling:8});
        await Promise.all(tabs.map((tab,i)=>tab.evaluate(({root,answer})=>{
          window.j.noteSelection(structuredClone(root.route),root,answer);
        },{root,answer:options[2*i]})));
        await Promise.all(tabs.map(tab=>tab.waitForFunction(key=>{
          const journal=JSON.parse(localStorage.getItem(key));
          return journal.length===1 && journal[0].picked.map(a=>a.value).sort().join(",")==="1,3";
        },key,{polling:8})));
      }
      console.log(engine.name(),"25 profile swaps with concurrent 2019 picks passed");
    } finally {await browser.close();}
  }
}
