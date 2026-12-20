// The uncompiled ck-gal.pak loops use L8 = 0..L19. Check every frame
// against their arithmetic, without fetching or displaying artwork.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyOverlay, drawOverlays, finishOverlays, restoreLayers } from "../src/engine/overlays.ts";

const f = Math.fround;
const integer = n => Math.trunc(n) || 0;
const eyelid = [1.6,32,1.6,1.4,1.2,1,.8,.6,.4,.2,0].map(f);

function expected(scene, index, i) {
  // SetBmpMove at offsets 224272 and 224580. The pivot scale belongs
  // to SetBmpZoom2 and is applied separately by the canvas transform.
  if (scene===1007) {
    const slide = side => side/4-side+side*(i+120)/3200;
    return (index ? [320-1280*i/3200,0,1280,720]
                  : [slide(1280),slide(720),1280,720]).map(integer);
  }
  // Sin (0x454960) takes degrees, rounding radians and result to float.
  const eased = n => f(n*f(Math.sin(f(f(90*i/n)*f(Math.PI/180)))));
  if (scene===2001) {
    // At 87000 the lid is static. Subsequent L44/L29 zoom bounds
    // feed L48/L33 before L49/L50 are calculated from the dimensions.
    const a=eyelid[index], b=index ? eyelid[index+1] : a;
    const frames=index===1 ? 60 : 15, elapsed=index===1 ? eased(60) : i;
    const zoom=f(a-f(f(f(a-b)*elapsed)/frames));
    const w=f(1280+f(1280*zoom)), h=f(720+f(720*zoom));
    return [(1280-w)/2,(720-h)/2,w,h].map(integer);
  }
  // 1002 and 1013 use the remaining frame count, with a different
  // vertical origin on the first and last layers respectively.
  const zoom=(scene===1002 ? [2,2,2,6] : [5,3,2])[index];
  const size = side => f(side+f(f(side*zoom*f(360-eased(360)))/360));
  const w=size(1280), h=size(720);
  const y=scene===1002 && index===0 ? 720-h : scene===1013 && index===2 ? h-720 : 0;
  return [(1280-w)/2,y,w,h].map(integer);
}

const origin = 3600524.37;
const image = {naturalWidth:1280};
function draw(layer, tick, animate=true) {
  let rect;
  const ctx={globalAlpha:1, save(){}, restore(){}, drawImage(_, ...args){ rect=args; }};
  drawOverlays(ctx,{},[{layer,image}],origin+tick*1000/60,animate);
  return rect;
}

let samples=0;
for (const [scene,count] of [[1002,4],[1007,2],[1013,3],[2001,10]]) {
  const program=JSON.parse(readFileSync(`public/data/scenario/${scene}.json`,"utf8"));
  const moves=Object.values(program.visuals).flat().filter(r=>r.action==="move");
  assert.equal(moves.length,count);
  for (const [index,r] of moves.entries()) {
    const layers={};
    const show={ev:"overlay",action:"show",slot:r.slot,z:0,name:"test"};
    applyOverlay(layers,show,origin);
    applyOverlay(layers,r,origin);
    const layer=layers[r.slot], label=`${scene} movement ${index}`;
    for (let frame=0;frame<=r.frames;frame++) {
      const rect=expected(scene,index,frame);
      assert.deepEqual(draw(layer,frame),rect,`${label} frame ${frame}`);
      assert.deepEqual(draw(layer,frame+.5),rect,`${label} 120Hz frame ${frame}`);
      samples++;
    }
    const end=expected(scene,index,r.frames);
    assert.deepEqual(draw(layer,-1),expected(scene,index,0),label+" early");
    assert.deepEqual(draw(layer,0,false),end,label+" reduced motion");
    finishOverlays(layers);
    assert.deepEqual(draw(layer,0),end,label+" skip");
    const restored=restoreLayers({visuals:{0:[show,r]}},0);
    assert.deepEqual(draw(restored[r.slot],0),end,label+" restore");
  }
}
console.log(`19 overlay movements, ${samples} integer frames and 120Hz repeats, skip and restore OK`);
