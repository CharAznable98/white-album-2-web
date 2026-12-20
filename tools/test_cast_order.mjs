/** Exercise actor ordering with real scene instructions and synthetic art only.
 * At 1003 PC324 both TAK and IOO alpha are 255 at (912,480). */
import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import {build} from "esbuild";
import {chromium} from "playwright-core";
import {Runner} from "../src/engine/runner.ts";
import {newRoute} from "../src/engine/flow.ts";
import {restoreCast} from "../src/engine/cast.ts";
import {cursorAt,isSave,exportSave,importSave} from "../src/engine/store.ts";

const scenario=JSON.parse(readFileSync("public/data/scenario/1003.json"));
const script=readFileSync("public/data/scripts/root/1003.txt","utf8");
const r=new Runner();
r.load("1003",script,scenario,newRoute(),315);
assert.equal(r.step().kind,"line");
assert.equal(r.idx,324);
assert.deepEqual(r.positions,{tak:4,chi:3,ioo:1});
const state=runner=>structuredClone({sprites:runner.sprites,positions:runner.positions,spriteStyle:runner.spriteStyle});
const first=state(r);
const raised=structuredClone(first);
raised.spriteStyle.ioo={...raised.spriteStyle.ioo,priority:1};
const reused=structuredClone(first);
reused.spriteStyle={tak:{slot:2},chi:{slot:4},ioo:{slot:0}};
const legacy=new Runner();
restoreCast(legacy,scenario,324,{sprites:r.sprites,positions:r.positions});

const source=await build({entryPoints:["src/engine/stage.ts"],bundle:true,write:false,format:"iife",
  platform:"browser",globalName:"OrderTest"});
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync)});
try {
  const page=await browser.newPage({serviceWorkers:"block"});
  await page.route("**/*",request=>{
    const path=new URL(request.request().url()).pathname;
    if(path==="/") return request.fulfill({contentType:"text/html",body:"<!doctype html>"});
    const prefix=path.match(/^\/assets\/sprites\/ic\/(tak|ioo|chi)\d+\.png$/)?.[1];
    if(!prefix) return request.abort();
    const fill={tak:"red",chi:"lime",ioo:"blue"}[prefix];
    return request.fulfill({contentType:"image/svg+xml",body:
      '<svg xmlns="http://www.w3.org/2000/svg" width="768" height="720"><rect width="768" height="720" fill="'+fill+'"/></svg>'});
  });
  await page.goto("http://order.test/");
  await page.addScriptTag({content:source.outputFiles[0].text});
  const samples=await page.evaluate(async cases=>{
    const canvas=document.createElement("canvas");
    canvas.width=1280;
    canvas.height=720;
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    const stage=new OrderTest.Stage();
    const manifest={sprites:{ic:Object.values(cases[0].sprites).map(f=>f.slice(0,-4)),root:[]}};
    const results=[];
    for (const cast of cases) {
      const runner={...cast,chroma:256,layers:{},camera:{x:0,y:0,zoom:1},cameraMs:0,bgFadeMs:0,light:()=>[128,128,128]};
      for(let i=0;i<60;i++) {
        stage.draw(ctx,runner,manifest,"ic",false);
        if(!stage.loadingPlate) break;
        await new Promise(requestAnimationFrame);
      }
      if(stage.loadingPlate) throw Error("synthetic texture not ready");
      results.push([40,400,912,1200].map(x=>[...ctx.getImageData(x,480,1,1).data.slice(0,3)]));
    }
    return results;
  },[first,raised,state(legacy),reused]);
  const green=[0,255,0],red=[255,0,0],blue=[0,0,255];
  assert.deepEqual(samples[0],[green,green,red,red],"1003 PC324 lower actor ID must draw on top");
  assert.deepEqual(samples[1],[green,blue,blue,red],"explicit priority takes precedence");
  assert.deepEqual(samples[2],samples[0],"legacy restore");
  assert.deepEqual(samples[3],samples[1],"allocation order can differ from insertion order");
} finally {await browser.close();}

const slots=runner=>Object.fromEntries(Object.entries(runner.spriteStyle).map(([name,s])=>[name,s.slot]));
assert.deepEqual(slots(r),{tak:0,chi:1,ioo:2});
assert.deepEqual(slots(legacy),slots(r));
const blob={...first,scene:"1003",scope:"root",idx:324,cursor:cursorAt(scenario.ops[324]),
  route:newRoute(),bg:null,filter:null,label:"",at:""};
const cache=new Map([["1003",scenario]]);
assert(isSave(blob));
const loaded=await importSave(exportSave(blob),["1003"],cache);
assert.deepEqual(loaded.spriteStyle,first.spriteStyle);
for (const slot of [-1,8,1,0.5,"0",null])
  assert(!isSave({...blob,spriteStyle:{...blob.spriteStyle,tak:{slot}}}),"invalid or duplicated slot "+slot);

const show=(actor,position=1)=>({ev:"spr",prefix:actor,slot:position,show:true,file:actor+"001001.tga",fade:15});
const hide=(actor,fade=15)=>({ev:"spr",prefix:actor,show:false,fade});
const commit={ev:"img",sprClear:false,clear:true,fade:15};
const full={...commit,sprClear:true};
const batches=[
  [[show("tak"),show("ioo"),show("chi")],{tak:0,ioo:1,chi:2}],
  [[{...show("ioo",4),file:"ioo001005.tga",alpha:128,priority:1}],{tak:0,ioo:1,chi:2}],
  [[hide("tak"),show("set")],{set:0,ioo:1,chi:2}],
  [[hide("ioo",0),{...show("kaz"),fade:0},commit],{set:0,chi:2,kaz:3}],
  [[show("tak")],{set:0,tak:1,chi:2,kaz:3}],
  [[hide("chi",0),{...show("chi",3),fade:0},commit],{set:0,tak:1,chi:2,kaz:3}],
  [[full,show("kaz")],{kaz:0}],
];
const ops=batches.flatMap(([events])=>[...events.map(rec=>({t:"effect",rec})),{t:"line",token:0}]);
const vm=new Runner();
vm.load("1003","x",{entry:{0:0},ops},newRoute());
for(const [i,[,expected]] of batches.entries()) {
  assert.equal(vm.step().kind,"line");
  assert.deepEqual(slots(vm),expected,"batch "+i);
  if(i===1) {
    assert.equal(vm.positions.ioo,4);
    assert.deepEqual(vm.spriteStyle.ioo,{slot:1,alpha:128,priority:1});
  }
  const restored=new Runner();
  restoreCast(restored,{entry:{0:0},ops},vm.idx,state(vm));
  assert.deepEqual(state(restored),state(vm));
  vm.afterLine();
}
console.log("1003 PC324 overlap, priority, slot reuse, deferred CRW, save validation and restore passed");
