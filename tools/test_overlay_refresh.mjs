// Use actual scenario instructions and INAS cells. Record draw calls only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { newRoute } from "../src/engine/flow.ts";
import { applyOverlay, drawOverlays, finishOverlays, layerTimes, restoreLayers } from "../src/engine/overlays.ts";
import { Runner } from "../src/engine/runner.ts";
import { Stage } from "../src/engine/stage.ts";

const read=name=>readFileSync("public/data/"+name,"utf8");
const data=name=>JSON.parse(read(name+".json"));
const manifest=data("manifest");
const rates=[30,60,90,120,144,165,240];
const errors=new Map();
let samples=0;
const check=(label,observed,expected)=>{
  if (observed===expected) return;
  const [count,first]=errors.get(label)??[0,{observed,expected}];
  errors.set(label,[count+1,first]);
};

globalThis.Image=class {
  complete=true;
  naturalWidth=1280;
  naturalHeight=720;
};
function surface() {
  const stack=[];
  const canvas={getContext:()=>ctx};
  const ctx={
    canvas,globalAlpha:1,globalCompositeOperation:"source-over",
    save(){stack.push([this.globalAlpha,this.globalCompositeOperation]);},
    restore(){[this.globalAlpha,this.globalCompositeOperation]=stack.pop();},
    scale(){}, translate(){}, fillRect(){},
    clearRect(){this.smoke=undefined; this.front=undefined;},
    drawImage(img,...rect) {
      const op=this.globalCompositeOperation;
      if(op==="screen" || op==="lighter") this.smoke={cell:rect.slice(0,2).join(),alpha:Math.round(this.globalAlpha*255)};
      if(op==="source-over" && img.getContext) this.front=Math.round(this.globalAlpha*255);
      if(op==="multiply") this.mask=rect.join();
    },
  };
  return canvas;
}
globalThis.document={hidden:false,createElement:surface};
Object.defineProperty(globalThis,"localStorage",{value:{getItem:()=>null,setItem(){}}});
const image=new Image();
function draw(layer,ms) {
  const ctx=surface().getContext();
  drawOverlays(ctx,manifest,[{layer,image}],ms,true);
  return ctx.smoke?.cell??ctx.mask;
}

// f0040's integer zoom arithmetic is independently checked in
// test_overlay_geometry. Here compare refreshes against each stable tick.
const eyes=data("scenario/2001");
for (const [pc,ops] of Object.entries(eyes.visuals)) {
  if (+pc<1181 || +pc>1201) continue;
  const move=ops.find(r=>r.action==="move");
  if (!move) continue;
  const steady=restoreLayers(eyes,+pc)[0];
  for (const hz of rates) {
    const layers=restoreLayers(eyes,+pc-1);
    const start=3600000;
    applyOverlay(layers,move,start);
    let now=start;
    for(let i=0;i*60<=hz*move.frames;i++,now+=1000/hz) {
      const tick=Math.floor(i*60/hz);
      check("mask "+pc,draw(layers[0],now),draw(layers[0],start+(tick+.1)*1000/60));
      samples++;
    }
    finishOverlays(layers);
    assert.equal(draw(layers[0],now),draw(steady,0),"skip/restore "+pc);
  }
}

const cells=manifest.animations["煙"].frames.flatMap(f=>Array(f[6]).fill(f.slice(0,2).join()));
for (const [id,slot,cue,duration,hold] of [["3013",82,87,2100,2000],["3905",1108,1113,1600,1500]]) {
  const program=data("scenario/"+id);
  const script=read("scripts/root/"+id+".txt");
  const live=restoreLayers(program,slot);
  // A sample a microsecond before the next cell is genuinely early.
  // Rounding to the nearest frame or rounding the saved age would expose it.
  const boundary=60000+4000/60;
  for(const [delta,tick] of [[-.001,3],[0,4],[.001,4]]) {
    const time=boundary+delta;
    const loaded=restoreLayers(program,slot,layerTimes(live,time));
    assert.equal(draw(live[0],time),cells[tick]);
    assert.equal(draw(loaded[0],0),cells[tick]);
  }
  for(const hz of rates) {
    // A save stores phase modulo 60s. Crossing that boundary cannot change
    // the current INAS cell, including at a mathematically exact tick.
    for(let i=0;i<=4*hz;i++) {
      const ms=60000+i*1000/hz;
      const stamp=JSON.parse(JSON.stringify(layerTimes(live,ms)));
      const restored=restoreLayers(program,slot,stamp);
      check(id+" restored crop",draw(restored[0],0),draw(live[0],ms));
      samples++;
    }
    for(const skip of [false,true]) {
      const ctx=surface().getContext(),stage=new Stage(),r=new Runner();
      r.load(id,script,program,newRoute(),cue-1);
      r.layers=restoreLayers(program,cue-2);
      r.layerMs=60000;
      r.bgStems=["b103200"];
      let now=3600000;
      stage.draw(ctx,r,manifest,"root",true,now);
      assert.deepEqual(r.step(true),{kind:"wait",ms:duration,plate:true});
      const plateMs=duration-100;
      assert.equal(r.transition.frames*1000/60,plateMs);
      for(let i=0;i*1000<duration*hz;i++,now+=1000/hz,r.layerMs+=1000/hz) {
        stage.draw(ctx,r,manifest,"root",true,now);
        const ms=Math.floor(i*1000/hz);
        const tick=Math.floor(i*60/hz);
        check(id+" smoke alpha",ctx.smoke?.alpha,255-Math.trunc(255*ms/duration));
        check(id+" smoke crop",ctx.smoke?.cell,cells[tick%cells.length]);
        check(id+" plate deadline",stage.fading,i*1000<plateMs*hz);
        if ((i*60)%hz===0)
          check(id+" plate alpha",ctx.front,Math.min(255,Math.floor(255*tick/r.transition.frames)));
        samples++;
        if (skip && ms>=500) {stage.finishTransition(r);break;}
      }
      assert.deepEqual(r.step(true),{kind:"wait",ms:hold});
      stage.draw(ctx,r,manifest,"root",true,now);
      assert.equal(ctx.smoke,undefined);
      assert.equal(ctx.front,255);
      assert.equal(stage.fading,false);
      stage.dispose();
    }
  }
}
assert.deepEqual(Object.fromEntries(errors),{});
console.log(samples,"samples: 2001 eyelids and both smoke overlaps, 30–240 Hz, save phase, skip and hold passed");
