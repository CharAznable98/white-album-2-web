/** Original AMP tables and script instructions, synthetic neutral plates.
 * No character art or story background is read. Run from the project root. */
import assert from "node:assert/strict";
import { existsSync,readFileSync } from "node:fs";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { grade } from "../src/engine/stage.ts";
import { Runner } from "../src/engine/runner.ts";
import { newRoute } from "../src/engine/flow.ts";
import { restoreCast } from "../src/engine/cast.ts";

const json=name=>JSON.parse(readFileSync("public/data/"+name+".json"));
const m=json("manifest");
const opening=new Runner();
opening.load("1001",readFileSync("public/data/scripts/root/1001.txt","utf8"),json("scenario/1001"),newRoute(),19);
assert.equal(opening.chroma,256);
assert.equal(opening.step(false).kind,"line");
assert.equal(opening.chroma,0);
assert.equal(opening.filter?.toLowerCase(),"sepia");
opening.idx=135;
let next=opening.step(false);
for(let i=0;i<12 && next.kind==="wait";i++) next=opening.step(false);
assert.equal(next.target,"1002");
assert.equal(opening.chroma,255);
assert.equal(opening.filter,null);
const mixed=new Uint8ClampedArray([0,0,255,37,231,98,32,219]);
grade(mixed,m.curves.sepia,0);
assert.deepEqual([...mixed],[47,32,17,37,172,141,98,219],"77/151/28 grayscale and channel-before-master lookup");

// Keep the actual relative order of the lighting, plate and actor commands.
// Cut the voice and timers so only the rendering state is under test.
function stop(scene,indices,restore=false) {
  const {ops}=json("scenario/"+scene);
  const sample=indices.map(i=>ops[i]);
  const program={entry:{0:0},ops:[...sample,{t:"line",token:1}]};
  const r=new Runner();
  r.load(scene,",test",program,newRoute());
  assert.equal(r.step(false).kind,"line");
  const state={bgStems:r.bgStems,tod:r.tod,sprites:r.sprites,positions:r.positions,spriteStyle:r.spriteStyle};
  if(!restore) return state;
  const saved=JSON.parse(JSON.stringify(state));
  const resumed=new Runner();
  restoreCast(resumed,program,sample.length,saved);
  return {...saved,sprites:resumed.sprites,positions:resumed.positions,spriteStyle:resumed.spriteStyle};
}
const evening=stop("1002",[11,12,13]);
const night=stop("1002",[1062,1063,1077]);
const indoor=stop("1002",[1130,1131,1132]);
const custom=stop("2019",[109,110,111]);
const original=stop("1005",[880]);
const changed=stop("1005",[982,984]);
const replacement=stop("1005",[982,984,985]);
const filter=json("scenario/1005").ops[983];
assert.equal(filter.t,"filter");
assert.equal(readFileSync("public/data/scripts/root/1005.txt","utf8").split(",")[filter.token],"sepia.AMP");
assert.deepEqual([evening,night,indoor,custom].map(r=>[r.bgStems[0],r.tod]),[
  ["b100401",1],["b103512",2],["b102403",3],["b207901",1],
]);
const cases=[
  {name:"color after flashback",state:{...evening,tod:0,chroma:255},rgb:[127,127,127],bg:[39,39,39]},
  {name:"evening",state:evening,rgb:[147,122,119]},
  {name:"night",state:night,rgb:[106,109,136]},
  {name:"indoor",state:indoor,rgb:[132,136,123]},
  {name:"restore night",state:stop("1002",[1062,1063,1077],true),rgb:[106,109,136]},
  {name:"night + sepia",state:{...night,filter:"sepia"},rgb:[150,120,104],bg:[68,47,26]},
  {name:"override",state:custom,rgb:[128,128,128],scope:"root"},
  {name:"daylight",state:{...evening,tod:0},rgb:[128,128,128]},
  {name:"actor removed",state:{...evening,sprites:{}},rgb:[40,40,40]},
  {name:"1005 old plate",state:original,rgb:[40,40,40]},
  {name:"1005 PC984",state:{...changed,filter:"sepia"},retain:true,rgb:[170,139,96]},
  {name:"1005 PC985",state:{...replacement,filter:"sepia"},rgb:[170,139,96],bg:[68,47,26]},
];

const code=await build({entryPoints:["src/engine/stage.ts"],bundle:true,write:false,format:"iife",
  platform:"browser",globalName:"ToneTest"});
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});
try {
  const page=await browser.newPage({serviceWorkers:"block"});
  await page.route("**/*",r=>{
    const url=new URL(r.request().url());
    if(url.origin!=="http://stage.test") return r.abort();
    if(url.pathname==="/") return r.fulfill({contentType:"text/html",body:"<!doctype html>"});
    const actor=url.pathname.startsWith("/assets/sprites/");
    const shape=actor
      ? '<rect width="100" height="720" fill-opacity=".5"/><rect x="100" width="100" height="720"/>'
      : '<rect width="1280" height="720"/>';
    return r.fulfill({contentType:"image/svg+xml",body:'<svg xmlns="http://www.w3.org/2000/svg" width="'+
      (actor?200:1280)+'" height="720" fill="'+(actor?"#808080":"#282828")+'">'+shape+'</svg>'});
  });
  await page.goto("http://stage.test/");
  await page.addScriptTag({content:code.outputFiles[0].text});
  const result=await page.evaluate(async ({cases,manifest})=>{
    const canvas=document.createElement("canvas");
    canvas.width=1280;
    canvas.height=720;
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    const stage=new ToneTest.Stage();
    const sample=x=>Array.from(ctx.getImageData(x,500,1,1).data).slice(0,3);
    const shots=[];
    let reads=0;
    const proto=CanvasRenderingContext2D.prototype,read=proto.getImageData;
    proto.getImageData=function(...args) {
      if(args[2]>1) reads++;
      return read.apply(this,args);
    };
    let runner;
    for(const {state,scope,retain} of cases) {
      if(retain) Object.assign(runner,state,{bgStems:runner.bgStems});
      else runner={chroma:state.filter==="sepia"?0:256,...state,layers:{},layerMs:0,bgFadeMs:0,camera:{zoom:1,x:0,y:0},cameraMs:0,light:()=>[128,128,128]};
      const render=()=>stage.draw(ctx,runner,manifest,scope??"ic",true);
      for(let i=0;i<120;i++) {
        render();
        if(!stage.loadingPlate) break;
        await new Promise(done=>requestAnimationFrame(done));
      }
      if(stage.loadingPlate) throw Error("unresolved synthetic texture");
      const shot={bg:sample(5),actor:sample(700),edge:sample(590)};
      // Rebuilding the plate for camera movement must not reread textures.
      const before=reads;
      runner.camera={zoom:1.05,x:0,y:0};
      render();
      shots.push({...shot,extraReads:reads-before});
    }
    return shots;
  },{cases,manifest:{bgs:m.bgs,sprites:m.sprites,curves:m.curves}});
  for (const [i,{name,rgb,bg=[40,40,40]}] of cases.entries()) {
    const row=result[i];
    assert.deepEqual(row.bg,bg,name+" changed the background");
    assert.deepEqual(row.actor,rgb,name+" actor tone");
    for(let c=0;c<3;c++) assert(Math.abs(row.edge[c]-(bg[c]+rgb[c])/2)<=2,name+" alpha edge");
    assert.equal(row.extraReads,0,name+" repeated grade on camera movement");
  }
  console.log("Stage tone: native day, evening, night, indoor, AMP override, sepia, alpha, restore and camera reuse passed");
} finally {await browser.close();}
