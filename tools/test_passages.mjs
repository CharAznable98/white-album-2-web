import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { passage, hasRead, finishReading } from "../src/engine/reading.ts";
import { Runner } from "../src/engine/runner.ts";
import { newRoute } from "../src/engine/flow.ts";
import { cleanText } from "../src/engine/text.ts";

const data = new Map();
Object.defineProperty(globalThis,"localStorage",{value:{
  getItem:key=>data.get(key)??null,
  setItem:(key,value)=>data.set(key,value)
}});
const read=f=>readFileSync("public/data/"+f,"utf8");
let novels=0, continued=0;
const stops={root:0,root_jp:0};
const counts=new Map(),unequal=[];
for(const id of JSON.parse(read("manifest.json")).scripts.root) {
  const p=JSON.parse(read("scenario/"+id+".json"));
  for(const scope of ["root","root_jp"]) {
    const tokens=read("scripts/"+scope+"/"+id+".txt").split(",");
    const r=new Runner();
    r.load(id,"",p,newRoute());
    r.tokens=tokens;
    for(const [i,op] of p.ops.entries()) {
      if(op.t!=="line") continue;
      const page=p.pages?.[i];
      assert.equal(!!page?.novel,id.startsWith("5"));
      r.idx=i; r.paragraph=0;
      const parts=tokens[op.token].split("\\k").filter(item=>item.trim());
      if (page?.novel) {
        const key=id+"/"+op.token;
        if (scope==="root") counts.set(key,parts.length);
        else if (counts.get(key)!==parts.length) unequal.push([key,counts.get(key),parts.length]);
      }
      if(!page?.novel) assert.equal(parts.length,1);
      const prefix=(page?.before??[]).map(t=>tokens[t]).join("");
      if(scope==="root") {
        if(page?.novel) novels++;
        else if(page?.before.length) continued++;
      }
      let shown=prefix;
      for (let part=0;part<parts.length;part++) {
        r.paragraph=part;
        const result=passage(r);
        assert.equal(r.paragraphs,parts.length);
        assert.equal(result.excerpt,cleanText(parts[part]));
        assert.equal(result.text.slice(result.start),result.excerpt,id+"/"+op.token);
        shown+=parts[part];
        assert.equal(result.text.trim(),cleanText(shown));
        if(part) stops[scope]++;
        if(page?.novel) assert(op.token<256 && parts.length<=16);
      }
    }
  }
}
assert.deepEqual(stops,{root:3571,root_jp:3570});
assert.deepEqual(unequal,[["5000/14",3,2]]);
assert.equal(novels,623);
assert.equal(continued,110);
const program=JSON.parse(read("scenario/5000.json"));
const start=program.ops.findIndex(o=>o.t==="line");
const runner=new Runner();
runner.load("5000",read("scripts/root/5000.txt"),program,newRoute(),start);
runner.restoreStop();
assert.equal(runner.step(true).kind,"line");
passage(runner);
assert(!hasRead(runner));
finishReading(runner);
assert.equal(runner.idx,start);
assert.equal(runner.paragraph,1);
assert.equal(runner.step(true).kind,"line");
assert.deepEqual(runner.sounds,[]);
assert(!hasRead(runner));
runner.paragraph=0;
assert(hasRead(runner));
function newspaper(scope,paragraph) {
  const r=new Runner();
  r.load("5000",read("scripts/"+scope+"/5000.txt"),program,newRoute(),
    program.ops.findIndex(o=>o.t==="line" && o.token===14));
  r.paragraph=paragraph;
  passage(r);
  return r;
}
finishReading(newspaper("root",1));
assert(!hasRead(newspaper("root_jp",1)),"the second half of the Japanese stop is unread");
const partial=data.get("wa2.read.5000");
finishReading(newspaper("root",2));
assert(hasRead(newspaper("root_jp",1)));
data.set("wa2.read.5000",partial);
const other=await import("../src/engine/reading.ts?test=legacy");
assert(!other.hasRead(newspaper("root_jp",1)),"ambiguous old read bit must not skip unseen text");
other.finishReading(newspaper("root_jp",1));
for (const n of [1,2]) assert(other.hasRead(newspaper("root",n)));
assert(!other.hasRead(newspaper("root",0)));
console.log("Bilingual paragraph stops, continuation and per-paragraph skip", {novels,continued,stops});
