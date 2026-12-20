// Read only the witnesses produced by verify_playthroughs.py. Exercise
// Runner.load/step/choose with the complete emitted programs, including
// scene calls and returns. No shortcut graph or synthetic affinity values.
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {newRoute} from "../src/engine/flow.ts";
import {importSave,exportSave,cursorAt} from "../src/engine/store.ts";
import {Runner} from "../src/engine/runner.ts";

const examples=JSON.parse(readFileSync(0,"utf8"));
const data=join(process.argv[2],"data");
const programs=new Map();
const read=path=>readFileSync(join(data,path),"utf8");
for(const id of JSON.parse(read("manifest.json")).scripts.root.filter(s=>/^[1235]/.test(s))){
  programs.set(id,{program:JSON.parse(read("scenario/"+id+".json")),text:read("scripts/root/"+id+".txt")});
}
let lines=0,choices=0,transfers=0,restores=0;
const byScene=new Map([...programs].map(([id,info])=>[id,info.program]));
const ids=[...byScene.keys()];
const controls=new Set(["branch","set","flag","decrement"]);
const outcomes=new Set(),scenes=new Set(),options=new Set(),masks=new Set();
for(const {start,flags,path,steps} of examples){
  const route=newRoute(flags);
  let scene=start,idx,runner,chosen=0;
  const events=[];
  for(const [i,expected] of steps.entries()){
    if(!runner) {
      const {program,text}=programs.get(scene);
      runner=new Runner();
      runner.load(scene,text,program,route,idx);
      scenes.add(scene);
      // Observe the actual control PCs the Runner reads. Do not evaluate
      // predicates here or feed the native path to its control flow.
      runner.events=new Proxy(program.ops,{get(rows,key){
        const op=rows[key];
        if(op && controls.has(op.t) && Number(key)===runner.idx)events.push(op.t+key+",");
        return op;
      }});
    }
    let result;
    for(let n=0;n<20000;n++){
      result=runner.step();
      if(result.kind==="movie"){
        events.push("m"+runner.idx+",");
        runner.afterMovie();
      } else if(result.kind==="line"){
        if(route.stack.length && !events.length){
          const point={scene,scope:"root",idx:runner.idx,version:1,route,cursor:cursorAt(runner.events[runner.idx]),
            sprites:{},positions:{},filter:null,bg:null,label:"test",at:""};
          assert.deepEqual((await importSave(exportSave(point),ids,byScene)).route,route);
          restores++;
        }
        lines++;
        events.push(runner.idx+":"+runner.events[runner.idx].token+":"+runner.speaker+",");
        runner.afterLine();
      } else break;
    }
    const where="Path "+start+"/"+path+" step "+i+" "+scene+" PC "+runner.idx;
    let target=null;
    if(result.kind==="choice"){
      target=result.options.map(o=>o.value);
      masks.add(scene+"/"+runner.idx+"/"+target.join("."));
    } else if(result.kind==="goto"){
      target=[result.target,result.idx??programs.get(result.target).program.entry[result.label??0]];
    }
    const digest=createHash("sha256").update(events.join("")).digest("hex");
    const frame=[scene,runner.idx,result.kind,target,digest,route.g,route.pick,
      route.flags.slice().sort((a,b)=>a-b),route.stack.map(x=>[x.scene,x.idx,x.pick])];
    assert.deepEqual(frame,expected,where);
    events.length=0;
    if(result.kind==="choice"){
      const point={scene,scope:"root",idx:runner.idx,version:1,route,cursor:cursorAt(runner.events[runner.idx]),
        sprites:{},positions:{},filter:null,bg:null,label:"test",at:""};
      const restored=await importSave(exportSave(point),ids,byScene);
      assert.deepEqual(restored.route,route,where);
      assert.equal(restored.idx,runner.idx,where);
      const check=new Runner();
      const {program,text}=programs.get(scene);
      check.load(scene,text,program,restored.route,restored.idx);
      assert.deepEqual(check.step(),result,where);
      choices++;
      restores++;
      const value=Number(path[chosen++]);
      options.add(scene+"/"+runner.idx+"/"+value);
      runner.choose(value);
    } else if(result.kind==="goto"){
      transfers++;
      [scene,idx]=target;
      runner=undefined;
    } else {
      assert.equal(result.kind,"end",where);
      assert.equal(i+1,steps.length,where);
      outcomes.add(scene);
    }
  }
  assert.equal(chosen,path.length);
}
assert.equal(scenes.size,programs.size);
assert.equal(options.size,63);
assert.deepEqual([...outcomes].sort(),["2025","2322","2412","2413","2517","3024","3111","3211","3909","5004","5104"]);
console.log("Runner matched native traces",JSON.stringify({lines,choices,restores,transfers,scenes:scenes.size,
  masks:masks.size,options:options.size,endings:outcomes.size}));
