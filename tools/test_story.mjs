import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Runner } from "../src/engine/runner.ts";
import { newRoute } from "../src/engine/flow.ts";
import { cleanText } from "../src/engine/text.ts";

const read = path => readFileSync("public/data/" + path, "utf8");
const ids = JSON.parse(read("manifest.json")).scripts.root.filter(id => /^[1235]/.test(id));
const programs = new Map(), scripts = new Map(), short = new Map();
let lineCount = 0, groups = 0;
for (const id of ids) {
  const p = JSON.parse(read("scenario/"+id+".json"));
  const text = read("scripts/root/"+id+".txt");
  scripts.set(id,text);
  const cn = text.split(","), jp = read("scripts/root_jp/"+id+".txt").split(",");
  assert.equal(cn.length,jp.length,id);
  assert(!/[\u0000-\u0009\u000b-\u001f\ufffd]|兵衣，剳积/.test(text),id);
  for (const op of p.ops) {
    if (op.t==="choice") groups++;
    if (op.t==="line") {
      lineCount++;
      assert(cn[op.token]!==undefined && jp[op.token]!==undefined,id);
      assert(!/\\[nk]|<[^>]*>/.test(cleanText(cn[op.token])),id);
    }
  }
  programs.set(id,p);
  // Compress only presentation instructions for the exhaustive walk.
  for (const [index, op] of p.ops.entries()) {
    if (op.t==="branch") assert(op.to>index && op.to<=p.ops.length, id+" branch "+index);
    if (op.t==="line") assert(cleanText(cn[op.token]).length>0, id+" blank "+index);
    if (op.t==="choice") for(const opt of op.options){
      assert(cn[opt.token]?.trim() && jp[opt.token]?.trim(),id+" missing label");
    }
  }
  const at = [], ops = [];
  for (const op of p.ops) {
    at.push(ops.length);
    if (!["effect","speaker","filter","line","movie"].includes(op.t)) ops.push({...op});
  }
  at.push(ops.length);
  for (const op of ops) if (op.t==="branch") op.to=at[op.to];
  short.set(id,{ops,entry:Object.fromEntries(Object.entries(p.entry).map(([k,v])=>[k,at[v]]))});
}
assert.match(scripts.get("1001"),/「啊…」,终于，还是下起来了。.*机场/);
assert.equal(groups,32);
console.log(ids.length,"scripts",groups,"choices",lineCount,"line commands");
const tokens = new Map([...scripts].map(([k,v])=>[k,v.split(",")]));
const picks = new Set();
const seen = new Set(), endings = new Map(), reached = new Set(), visited = new Set();
function walk(scene, state, path=[], idx, label=0) {
  for (let steps=0; steps<250; steps++) {
    // Coda never reads CC-only registers G[8..19].
    const g = scene.startsWith("3") ? [...state.g.slice(0,8),...state.g.slice(20)] : state.g;
    const key = JSON.stringify([scene,idx,label,g,state.pick,state.flags,state.stack]);
    if (seen.has(key)) return;
    seen.add(key);
    reached.add(scene);
    const r = new Runner();
    r.load(scene,"",short.get(scene),state,idx,label);
    r.tokens = tokens.get(scene);
    const step=r.step();
    if(step.kind==="choice"){
      visited.add(scene+"/"+r.idx);
      for (const opt of step.options) {
        picks.add(scene+"/"+r.idx+"/"+opt.value);
        const copy = structuredClone(state);
        copy.pick = opt.value;
        walk(scene,copy,[...path,opt.value],r.idx+1);
      }
      return;
    }
    if(step.kind==="end"){
      const k = scene + "/" + state.flags.filter(x=>x>=20&&x<=33).join("-");
      if(!endings.has(k)) endings.set(k,path);
      return;
    }
    assert.equal(step.kind,"goto");
    scene=step.target; idx=step.idx; label=step.label??0;
  }
  assert.fail("loop "+scene);
}
for(const flags of [[],[0,1,4],[0,1,4,5]])walk("1001",newRoute(flags));
for(const id of ["5000","5100"])walk(id,newRoute());
console.log("endings",Object.fromEntries([...endings].map(([k,v])=>[k,v.join("")])));
const locked = [];
for(const [id,p] of short){
  p.ops.forEach((op,i)=>{
    if(op.t==="choice") op.options.forEach((o,j)=>{
      if(!picks.has(id+"/"+i+"/"+(j+1)))locked.push([id,j+1,o.lock]);
    });
  });
}
console.log("states",seen.size,"choice groups",visited.size,"picks",picks.size,"locked",locked);
assert.deepEqual(locked,[["2024",1,1],["2503",1,1]]);
assert.equal(visited.size,32);
assert.deepEqual(ids.filter(x=>!reached.has(x)),[]);
const expected = ["2322/22","2025/20","2413/24","2412/23","2517/25","3024/21-30",
  "3111/21-31","3909/21-32","3211/21-33","5004/","5104/"];
assert.deepEqual([...endings.keys()].sort(),expected.sort());

function replay(key,path,flags=key.startsWith("2412") ? [0,1,4] : []) {
  let scene = key.startsWith("5") ? key.slice(0,3)+"0" : "1001";
  const state=newRoute(flags), extraLines=new Set(), prompts=[];
  const gates={"1008_020":10,"1008_040":13,"3003":20};
  let idx, label=0, count=0, choices=0;
  const through=[];
  for(let jumps=0;jumps<210;jumps++){
    const r=new Runner();
    through.push(scene);
    r.load(scene,scripts.get(scene),programs.get(scene),state,idx,label);
    for(let i=0;i<10000;i++){
      const step=r.step();
      if(step.kind==="movie"){ r.afterMovie(); continue; }
      if(step.kind==="line"){
        if(r.idx===gates[scene]) extraLines.add(scene);
        count++; r.afterLine(); continue;
      }
      if(step.kind==="choice"){
        prompts.push(scene+"/"+r.idx);
        const copy=new Runner();
        copy.load(scene,scripts.get(scene),programs.get(scene),structuredClone(state),r.idx);
        assert.deepEqual(copy.step(),step);
        const value=path[choices++];
        assert(step.options.some(o=>o.value===value),scene+" option "+value);
        r.choose(value);
        continue;
      }
      if(step.kind==="goto"){
        scene=step.target; idx=step.idx; label=step.label??0;
        break;
      }
      assert.equal(step.kind,"end");
      assert.equal(scene,key.split("/")[0]);
      assert.equal(choices,path.length);
      for(const flag of key.split("/")[1].split("-").filter(Boolean)) assert(state.flags.includes(+flag));
      if(scene==="2412")assert(through.includes("2403")&&through.includes("2411"));
      if(scene==="3211"||scene==="3111")for(let i=3017;i<=3023;i++)assert(through.includes(String(i)));
      if(scene==="2413")assert(!through.includes("2403"));
      console.log(scene,count,"lines",choices,"choices");
      return {flags:state.flags,extraLines:[...extraLines],prompts};
    }
  }
  assert.fail("did not end "+key);
}
for(const [key,path] of endings) replay(key,path);

// Avoid feeding invented unlock combinations into the multi-playthrough
// checks. Start at 1001 with no prior endings, then carry only each actual
// clear's persistent marks into the next 1001. The two 2402 exits differ
// solely by the first selection in 2003, unlocked at the end of 2413.
const first=replay("2413/24",[..."21111111112111"].map(Number),[]);
assert.deepEqual(first.extraLines,[]);
assert(first.flags.includes(0) && first.flags.includes(1) && !first.flags.includes(4));
const second=replay("2412/23",[..."11111111112111"].map(Number),first.flags);
assert.deepEqual(second.extraLines,["1008_020","1008_040"]);
const coda=replay("3909/21-32",[..."211111212111132211111111"].map(Number),second.flags);
assert.deepEqual(coda.extraLines,second.extraLines);
assert(coda.flags.includes(4) && coda.flags.includes(5));
// Flag 5 removes 2024's locked prompt. Preserve the remaining choices
// exactly, including the original 3904 selection.
const again=replay("3909/21-32",[..."21111121211113211111111"].map(Number),coda.flags);
assert(coda.prompts.includes("2024/160"));
assert.deepEqual(again.prompts,coda.prompts.filter(id=>id!=="2024/160"));
assert.deepEqual(again.extraLines,["1008_020","1008_040","3003"]);
console.log("Consecutive clears 2413 -> 2412 -> 3909 -> 3909 preserved native repeat gates");

// Boundary cases are independent of the path discovery above.
function choices(id,n,g={},flags=[]){
  const p=programs.get(id), r=new Runner(), route=newRoute(flags);
  Object.assign(route.g,g);
  const idx=p.ops.map((op,i)=>op.t==="choice"?i:null).filter(i=>i!==null)[n];
  r.load(id,scripts.get(id),p,route,idx);
  return r.step().options.map(o=>o.value);
}
assert.deepEqual(choices("2003",0),[2]);
assert.deepEqual(choices("2003",0,{},[1]),[1,2]);
assert.deepEqual(choices("2013",0,{10:1}),[1]);
assert.deepEqual(choices("2013",0,{10:2}),[1,2]);
assert.deepEqual(choices("2019",0,{9:2,10:2}),[3]);
assert.deepEqual(choices("2019",0,{9:3,10:3}),[1,2,3]);
assert.deepEqual(choices("2019",0,{9:3,10:3,12:1}),[2,3]);
assert.deepEqual(choices("2019",1,{8:3,11:1}),[2]);
assert.deepEqual(choices("2019",1,{8:3}),[1,2]);
assert.deepEqual(choices("3014",0,{7:4,5:1,6:2}),[2]);
assert.deepEqual(choices("3014",0,{7:3,5:1,6:2}),[1,2]);
assert.deepEqual(choices("3016",0,{27:1}),[2]);
assert.deepEqual(choices("3016",0,{27:0}),[1,2]);
assert.deepEqual(choices("3016",1,{5:5}),[1]);
assert.deepEqual(choices("3016",1,{5:6}),[1,2]);
console.log("story gates passed");

