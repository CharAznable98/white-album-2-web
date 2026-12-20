import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {newRoute} from "../src/engine/flow.ts";
import {Runner} from "../src/engine/runner.ts";
import {cursorAt,isSave} from "../src/engine/store.ts";
import {journey, noteChoice, noteSelection, pathTo} from "../src/engine/journey.ts";

const memory = new Map();
let blocked = false;
Object.defineProperty(globalThis,"localStorage",{value:{
  getItem:k=>memory.get(k)??null,
  setItem:(k,v)=>{if(blocked)throw new DOMException("quota","QuotaExceededError");memory.set(k,v)},
}});
const json=JSON.parse(readFileSync("public/data/scenario/2019.json"));
const script=readFileSync("public/data/scripts/root/2019.txt","utf8");
const idx=json.ops.findIndex(op=>op.t==="choice");
function snapshot(runner) {
  return {version:1,idx:runner.idx,scene:"2019",label:"分支",scope:"root",sprites:{},bg:null,
    filter:null,at:new Date().toISOString(),route:structuredClone(runner.route),cursor:cursorAt(json.ops[runner.idx])};
}
const route=newRoute();
route.g[8]=route.g[9]=route.g[10]=3;
const runner=new Runner();
runner.load("2019",script,json,route,idx);
const options=runner.step().options;
const root=snapshot(runner);
noteChoice(root);
assert.equal(journey().nodes.length,1);
assert.deepEqual(journey().nodes[0].picked,[]);
noteSelection(route,root,options[2]);
runner.choose(options[2].value);
for(let n=0;n<100;n++){
  const step=runner.step();
  if(step.kind==="choice") break;
  assert.equal(step.kind,"line");
  runner.afterLine();
}
const second=snapshot(runner);
assert.equal(second.cursor.kind,"choice");
noteChoice(second);
let {nodes}=journey();
assert.equal(nodes.length,2);
assert.deepEqual(pathTo(nodes,nodes[1]).map(n=>n.save.idx),[root.idx,second.idx]);
assert.equal(nodes[1].save.route.trail.id,nodes[0].id);
assert(!JSON.stringify(nodes).includes(options[0].text));
noteSelection(structuredClone(root.route),root,options[0]);
nodes=journey().nodes;
assert.equal(nodes.length,2);
assert.deepEqual(nodes.find(n=>n.save.idx===idx).picked.map(o=>o.value),[3,1]);
for(let turn=0;turn<12;turn++) {
  const other=structuredClone(root);
  other.route.flags=[turn];
  noteChoice(other);
}
assert.equal(journey().nodes.length,14);
assert(!isSave({...root,route:{...root.route,trail:{id:"bad",value:1}}}));
blocked=true;
noteChoice({...root,route:newRoute([14])});
assert(journey().temporary);
assert.equal(journey().nodes.length,15);
blocked=false;
noteChoice(root);
assert(!journey().temporary);
assert.equal(journey().nodes.length,15);
console.log("Journey: actual 2019 prompts, distinct conditions, history beyond 8 checkpoints and quota fallback passed");
