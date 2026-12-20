import assert from "node:assert/strict";
import {mock} from "node:test";
import {Stage} from "../src/engine/stage.ts";
import {Runner} from "../src/engine/runner.ts";
import {configurePlates,FrameImages} from "../src/engine/imageCache.ts";
import {currentLoads,recentFailures} from "../src/engine/loadStatus.ts";
import {applyOverlay} from "../src/engine/overlays.ts";

let now=100,online=true;
const images=[],timings=[];
Object.defineProperty(globalThis,"performance",{value:{now:()=>now,getEntriesByType:()=>timings}});
Object.defineProperty(globalThis,"navigator",{value:{get onLine(){return online;}}});
Object.defineProperty(globalThis,"localStorage",{value:{getItem(){return null;},setItem(){}}});
globalThis.Image=class {
  constructor() {images.push(this);}
  load(){this.naturalWidth=1280;this.naturalHeight=720;this.onload();}
  removeAttribute() {this.removed=true;}
  fail(responseStatus,encodedBodySize=0) {
    timings.push({name:this.src,startTime:now,responseStatus,encodedBodySize});
    this.onerror();
  }
};
const ctx={canvas:{},save(){},restore(){},drawImage(){},clearRect(){},fillRect(){}};
globalThis.document={hidden:false,createElement(){return {getContext:()=>ctx}}};
const runner=new Runner(),stage=new Stage(),reader=new FrameImages();
const path="assets/bgs/ic_bak/b100700.png";
const m={bgs:{ic_bak:["b100501","b100502","b100503","b100504","b100505","b100506","b100700"],ic:["layer"]},
  sprites:{ic:["actor","late"]},losslessPlates:[path],savePreviews:true};
configurePlates(m.losslessPlates);
const last=()=>images.at(-1);
const draw=()=>reader.draw(()=>stage.draw(ctx,runner,m,"ic",false));
const tick=ms=>{now+=ms;mock.timers.tick(ms);};
mock.timers.enable({apis:["setTimeout"]});
try {
  runner.bgStems=["b100501"];
  runner.sprites={a:"actor.tga"};
  draw();
  assert(stage.loadingPlate);
  assert.equal(images.length,2);
  tick(200);
  last().load();
  draw();
  assert.equal(currentLoads().length,0,"short wait should stay silent");
  tick(500);
  assert.equal(currentLoads()[0].fraction,50);
  images[0].fail(404);
  draw();draw();
  assert.equal(currentLoads()[0].failure,"missing");
  assert.equal(recentFailures().length,1);
  assert.equal(recentFailures()[0].elapsed,700);
  currentLoads()[0].retry();
  draw();
  assert.match(last().src,/b100501\.png\?wa2-retry=/);
  last().load();
  draw();
  assert(!stage.loadingPlate);
  assert.equal(currentLoads().length,0);

  runner.bgStems=["b100502"];
  draw();
  tick(20000);
  draw();
  assert.equal(currentLoads()[0].failure,"timeout");
  const stale=currentLoads()[0].retry;
  runner.bgStems=null;
  runner.sprites={};
  draw();
  assert(!stage.loadingPlate,"script clear is allowed");
  tick(1000);
  assert.equal(currentLoads().length,0);
  const count=images.length;
  stale();draw();
  assert.equal(images.length,count,"retired cut was retried");

  applyOverlay(runner.layers,{ev:"overlay",slot:0,action:"show",name:"layer",z:14},0);
  draw();
  last().fail(200,32);
  draw();
  assert(stage.loadingLayers);
  assert.equal(currentLoads()[0].failure,"decode");
  applyOverlay(runner.layers,{ev:"overlay",slot:0,action:"hide"},0);
  draw();
  assert(!stage.loadingLayers);
  assert.equal(currentLoads().length,0);

  online=false;
  runner.bgStems=["b100503"];
  draw();
  last().fail(0);
  draw();
  assert.equal(currentLoads()[0].failure,"offline");
  currentLoads()[0].retry();
  draw();
  assert.match(last().src,/b100503\.png\?wa2-retry=/);
  online=true;
  last().load();draw();
  assert(!stage.loadingPlate);

  runner.bgStems=["b100700"];
  draw();
  last().fail(503); // WebP, then fallback PNG
  last().fail(503);
  draw();
  assert.match(last().src,/save-previews\/ic_bak\/b100700\.webp$/);
  last().load();
  draw();
  assert(!stage.loadingPlate);
  tick(2000);
  draw();
  assert.match(last().src,/b100700\.png\?wa2-retry=/);
  tick(1000);
  draw();
  assert(!stage.loadingPlate,"full upgrade cannot block preview");
  assert.equal(currentLoads().length,0);

  // A slow plate affects what can be painted but never restarts the
  // transition clock. Sample at fixed stage times, independent of RAF.
  const stamps=[];
  const target={...ctx,drawImage(){stamps.push(this.globalAlpha);}};
  const frame=()=>reader.draw(()=>stage.draw(target,runner,m,"ic",true,now));
  const cutTo=name=>{
    runner.bgStems=[name];
    runner.transition={code:1,frames:60};
    frame();
    assert(stage.loadingPlate);
  };
  runner.camera={x:0,y:0,zoom:1,pan:{x:240,y:0,frames:60}};
  runner.cameraMs=0;
  cutTo("b100504");
  for (let n=0;n<4;n++) {
    tick(100);
    frame();
  }
  assert.equal(stage.snapshot(runner).x,96,"pan fell behind during image decoding");
  last().load();frame();
  assert(stage.fading);
  assert(Math.abs(stamps.at(-1)-.4)<.01,"late transfer replayed the start of the fade");
  tick(610);frame();
  assert(!stage.fading);

  runner.shake={type:1,direction:0,strength:6,frames:15,amount:32,flags:256};
  cutTo("b100505");
  assert.deepEqual(stage.messageOffset,[0,-6],"message shake waits on pixels");
  last().fail(503);frame();
  assert.equal(currentLoads()[0].failure,"network");
  tick(1200);
  frame(); // automatic retry after the authored deadline
  assert.match(last().src,/b100505\.png\?wa2-retry=/);
  last().load();frame();
  assert(!stage.fading,"expired cue restarted after retry");
  assert.deepEqual(stage.messageOffset,[0,0],"expired shake restarted after retry");
  assert.equal(stamps.at(-1),1);

  cutTo("b100506");
  tick(100);
  stage.finishTransition(runner);
  last().load();frame();
  assert(!stage.fading,"late image replayed a skipped transition");
  assert.equal(stamps.at(-1),1);
  assert.equal(currentLoads().length,0);
  // The background alone can replace an empty stage. A missing actor
  // must not leave the player reading over black after a cut.
  runner.bgStems=null;
  runner.shake=undefined;
  runner.transition=undefined;
  draw();
  runner.bgStems=["b100506"];
  runner.sprites={a:"late.tga"};
  runner.transition={code:1,frames:30};
  stamps.length=0;
  frame();
  const actor=last();
  assert.match(actor.src,/late\.png/);
  tick(650);
  frame();
  assert.deepEqual(currentLoads().map(item=>item.kind),["image"]);
  assert.equal(stamps.at(-1),1,"decoded background never reached the visible canvas");
  const painted=stamps.length;
  tick(16);
  frame();
  assert.equal(stamps.length,painted,"waiting actor repainted an unchanged canvas");
  actor.load();
  frame();
  assert(stamps.length>painted,"late actor failed to repaint");
  assert(!stage.fading,"actor arrival restarted the transition");
  assert.equal(currentLoads().length,0);
  stage.dispose();
  console.log("Stage progress, clear, retry, offline, timeout, overlays, previews and late cue clocks passed");
} finally {
  reader.discardExcept();
  stage.dispose();
  mock.timers.reset();
}
