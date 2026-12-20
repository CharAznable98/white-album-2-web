import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {newRoute} from "../src/engine/flow.ts";
import {Runner} from "../src/engine/runner.ts";
import {restoreCast,restoredPlate} from "../src/engine/cast.ts";
import {characterCenter} from "../src/engine/stage.ts";
import {cursorAt,isSave,importSave,exportSave} from "../src/engine/store.ts";
const json=s=>JSON.parse(readFileSync("public/data/"+s+".json"));
const read=id=>json("scenario/"+id);
const script=id=>readFileSync("public/data/scripts/root/"+id+".txt","utf8");
const scenes=json("manifest").scripts.root;
const make=(scene,pc,p=read(scene))=>{
  const r=new Runner();
  r.load(scene,script(scene),p,newRoute(),pc);
  return r;
};
const centers=[352,640,928,256,1024,160,1120,160,480,800,1120];
for(const [slot,x] of centers.entries()) assert.equal(characterCenter(slot,0,1),x);

const seen={near:0,fade:0,transparent:0,raised:0,cut:0};
const names=new Set();
for(const id of scenes){
  const p=read(id);
  for(const op of p.ops){
    const rec=op.rec;
    if(rec?.ev==="img" && rec.transition===-1) seen.cut++;
    if(rec?.ev!=="spr") continue;
    if(rec.base>=100000){
      assert.match(rec.file,/1\d{5}\.tga$/);
      names.add(rec.file);
      seen.near++;
    }
    if(rec.alpha!==undefined) seen.transparent++;
    if(rec.fade) seen.fade++;
    if(rec.priority) seen.raised++;
  }
}
assert.deepEqual(seen,{near:74,fade:12217,transparent:5,raised:1,cut:174});
assert.equal(names.size,39);

const p=read("3904");
for(const choice of [1,2]){
  const r=make("3904",741,p);
  assert.equal(r.step().options.length,2);
  r.choose(choice);
  const visited=new Set();
  for(let guard=0;guard<600;guard++){
    const s=r.step();
    if(s.kind==="goto") break;
    assert.equal(s.kind,"line");
    if(/^v210[34]0/.test(r.bgStems?.[0])){
      visited.add(r.bgStems[0]);
      assert.equal(r.route.pick,choice-1);
      const old=r.bgStems.map(n=>n.slice(0,-1)+(+n.at(-1)&~1));
      assert.deepEqual(restoredPlate(p,r.idx,r.route.pick,old),r.bgStems);
    }
    r.afterLine();
  }
  assert.deepEqual([...visited],[210300,210400,210402,210404,210406].map(v=>"v"+(v+choice-1)));
}

const q=read("1005"), legacy={sprites:{set:"set001115.tga"},positions:{set:1}};
const restored=make("1005",392,q);
restoreCast(restored,q,392,legacy);
assert.equal(restored.sprites.set,"set101115.tga");
assert.equal(legacy.sprites.set,"set001115.tga");
const alpha=make("1013",622);
assert.equal(alpha.step(true).actor,true);
assert.equal(alpha.spriteStyle.kaz.alpha,128);
assert.equal(alpha.sprites.kaz,"kaz102115.tga");
const save={scene:"1005",idx:392,scope:"root",label:"",at:"",route:newRoute(),bg:null,filter:null,
  sprites:alpha.sprites,spriteStyle:alpha.spriteStyle,cursor:cursorAt(q.ops[392])};
assert(isSave(save));
assert.deepEqual((await importSave(exportSave(save),scenes,new Map([["1005",q]]))).spriteStyle,save.spriteStyle);
for(const style of [{other:{alpha:1}},{kaz:{alpha:-1}},{kaz:{alpha:257}},{kaz:{priority:2}},{kaz:{url:"x"}}])
  assert(!isSave({...save,spriteStyle:style}));
const cue={ev:"spr",show:true,file:"set001115.tga",prefix:"set",slot:0,fade:15};
const swap=new Runner();
swap.load("1005","a",{
  entry:{0:0},ops:[{t:"effect",rec:cue},{t:"line",token:0}],
  visuals:{0:[{ev:"spr",prefix:"kaz",show:false,fade:30}]}
},newRoute());
swap.sprites.kaz="kaz001115.tga";
assert.deepEqual(swap.step(true),{kind:"wait",actor:true,ms:30*(1000/60)});
assert.deepEqual(swap.sprites,{});
assert.equal(swap.idx,0);
assert(swap.step(true).actor);
assert.equal(swap.sprites.set,cue.file);
assert.equal(swap.idx,1);
assert.equal(swap.step(true).kind,"line");
console.log("Both 3904 paths, close-up migration, sprite layer import, unmerged actor fades and slot centers passed",seen);
