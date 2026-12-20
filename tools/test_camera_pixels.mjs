/** Scripted camera targets on an asymmetric test pattern. No artwork, server
 * or persistent files. verify_camera.py checks the supplied program & pak. */
import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import {chromium} from "playwright-core";
import {build} from "esbuild";
import {cameraRect} from "../src/engine/camera.ts";

const shots=[
  ["2001",27,0,50,1.5],["2001",32,-120,0,1.5],["2001",49,120,0,2],
  ["2002",218,200,0,2],["2005",998,-80,10,1.2],
  ["2010",376,100,80,2.5],["2010",498,330,-80,3]
].map(([scene,pc,x,y,z])=>{
  const {visuals}=JSON.parse(readFileSync("public/data/scenario/"+scene+".json"));
  const cues=visuals[pc].filter(r=>["img","pan","scale"].includes(r.ev));
  const [img]=cues,pan=cues.find(r=>r.ev==="pan"),scale=cues.find(r=>r.ev==="scale");
  assert.deepEqual([img.offsetX,img.offsetY,img.zoom],[x,y,z]);
  if(scale) assert.equal(scale.frames,pan.frames);
  const samples=(pan?[0,.25,.5,.75,1]:[0]).map(f=>{
    const u=x+((pan?.x??x)-x)*f,v=y+((pan?.y??y)-y)*f;
    const zoom=z+((scale?.zoom??z)-z)*f;
    // One marker at the centre of the selected source region, one away
    // from the pivot. D3D moves the UV origin before scaling the quad.
    const marks=[[640+u,360+v,640,360],[640+u-80,360+v+40,640-80*zoom,360+40*zoom]];
    return {ms:(pan?.frames??0)*f*1000/60,marks};
  });
  return {scene,pc,cues,samples};
});
const bundle=await build({stdin:{resolveDir:process.cwd(),contents:[
  'export {Stage} from "./src/engine/stage.ts";',
  'export {Runner} from "./src/engine/runner.ts";',
  'export {newRoute} from "./src/engine/flow.ts";',
].join("\n")},bundle:true,write:false,format:"iife",globalName:"CameraTest"});
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync)});
try {
  const page=await browser.newPage({serviceWorkers:"block"});
  await page.route("**/*",r=>r.fulfill({contentType:"text/html",body:"<!doctype html>"}));
  await page.goto("http://camera.test/");
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const results=await page.evaluate(async shots=>{
    const {Stage,Runner,newRoute}=CameraTest;
    const make=()=>{
      const canvas=document.createElement("canvas");
      canvas.width=1280;canvas.height=720;
      return canvas.getContext("2d",{willReadFrequently:true});
    };
    const target=make(),texture=make(),rows=[];
    // Supply a new neutral decoded texture without requesting real files.
    const NativeImage=window.Image;
    window.Image=class extends NativeImage {
      set src(_) { super.src=texture.canvas.toDataURL(); }
      get src(){return super.src;}
    };
    for(const {scene,pc,cues,samples} of shots) for(const {ms,marks} of samples) {
      texture.fillStyle="black";texture.fillRect(0,0,1280,720);
      for(const [i,[u,v]] of marks.entries()) {
        texture.fillStyle=i?"lime":"red";texture.fillRect(u-3,v-3,6,6);
      }
      const id="plate"+rows.length;
      const manifest={bgs:{root:[id]},sprites:{}};
      const vm=new Runner(),stage=new Stage();
      vm.load(scene,",test",{ops:[{t:"line",token:1}],entry:{0:0},visuals:{0:cues}},newRoute());
      if(vm.step().kind!=="line") throw Error("unexpected camera wait");
      vm.bgStems=[id];
      vm.cameraMs=ms;
      for(let i=0;i<60;i++) {
        stage.draw(target,vm,manifest,"root",true,100);
        if(!stage.loadingPlate) break;
        await new Promise(requestAnimationFrame);
      }
      if(stage.loadingPlate) throw Error("synthetic plate not ready");
      stage.finishTransition();
      stage.draw(target,vm,manifest,"root",true,100);
      const values=marks.map(([,,x,y],i)=>target.getImageData(x,y,1,1).data[i]);
      rows.push({scene,pc,ms,values});
    }
    return rows;
  },shots);
  const bad=results.filter(r=>r.values.some(v=>v<250));
  assert.equal(bad.length,0,"incorrectly framed shots "+JSON.stringify(bad.slice(0,4)));
  assert.equal(cameraRect({x:699,y:0,zoom:1},1979,720).x,-699);
  assert.equal(cameraRect({x:0,y:2160,zoom:1},1280,3362).y,-2160);
  assert.equal(cameraRect({x:-150,y:50,zoom:1.3},1280,720).x,0,"preserve edge clamp");
  console.log("UV pan/zoom,",shots.length,"story cues,",results.length,"two-marker samples, panorama and edge clamp passed");
} finally {await browser.close();}
