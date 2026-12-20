/** Read-only story and layer timing audit. No artwork is decoded or displayed. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { assetScope, bgUrl } from "../src/engine/manifest.ts";
import { newRoute } from "../src/engine/flow.ts";
import { applyOverlay, drawOverlays, prepareOverlays, finishOverlays, restoreLayers, layerTimes } from "../src/engine/overlays.ts";
import { Runner } from "../src/engine/runner.ts";

const read = name => readFileSync("public/data/"+name,"utf8");
const m = JSON.parse(read("manifest.json"));
const counts = {};
const scenarios = {};
for (const id of m.scripts.root) {
  const program = JSON.parse(read("scenario/"+id+".json"));
  const active = new Set();
  for (const r of Object.values(program.visuals ?? {}).flat()) {
    if (r.ev !== "overlay" && r.ev !== "overlayWait") continue;
    scenarios[id] = program;
    const action = r.action ?? r.ev;
    counts[action] = (counts[action] ?? 0)+1;
    if (action === "show") {
      const url = bgUrl(m,assetScope(m,id),r.name);
      assert(url && existsSync("public/"+decodeURIComponent(url)),id+" missing "+r.name);
      active.add(r.slot);
      if (r.atlas) {
        const anim = m.animations[r.name];
        assert.equal(anim.fps,60);
        assert.equal(anim.frames.length,60);
        assert.equal(anim.frames.reduce((sum,f)=>sum+f[6],0),anim.ticks);
        for (const [x,y,w,h,,,ticks] of anim.frames) {
          assert(x>=0 && y>=0 && x+w<=512 && y+h<=2048 && ticks>0);
        }
      }
    } else if (action !== "overlayWait") {
      assert(active.has(r.slot),id+" uses absent slot "+r.slot);
      if (action === "hide") active.delete(r.slot);
    }
  }
  assert.equal(active.size,0,id+" leaked a layer");
}
assert.deepEqual(counts,{show:29,fade:87,hide:29,move:19,scale:9,anchor:7,overlayWait:12});

// Canvas spy records draw coordinates only. It does not load any file.
globalThis.Image = class { complete = true; naturalWidth = 1; };
function draws(layers,ms,animate=true) {
  const calls = [];
  drawOverlays({
    globalAlpha:1, save(){this.globalAlpha=1;}, restore(){}, scale(){}, translate(){},
    drawImage(image,...rect){ calls.push({src:decodeURIComponent(image.src),alpha:this.globalAlpha,rect}); }
  },m,prepareOverlays(m,"ic",layers),ms,animate);
  return calls;
}

const waits = [];
for (const id of ["1002","1007","1013","2001"]) {
  const program = scenarios[id];
  const entries = Object.entries(program.visuals);
  const first = Number(entries.find(([,rs])=>rs.some(r=>r.action==="move"))[0]);
  const last = Number(entries.filter(([,rs])=>rs.some(r=>r.ev==="overlayWait")).at(-1)[0]);
  const script = read("scripts/root/"+id+".txt");
  const runner = new Runner();
  runner.load(id,script,program,newRoute(),first);
  runner.layers = restoreLayers(program,first-1);
  for (let n=0; n<100 && runner.idx<=last; n++) {
    const step = runner.step(true);
    if (step.kind === "line") {
      runner.afterLine();
      continue;
    }
    if (step.kind !== "wait") break;
    const cue = program.visuals[runner.idx]?.find(r=>r.ev==="overlayWait");
    if (!cue || Math.abs(step.ms-cue.frames*1000/60)>.001) continue;
    waits.push(cue.frames);
    if (id === "1002" || id === "1013") {
      assert.equal(cue.release,id==="1002"?360:180);
      assert.equal(runner.tint(true).alpha,1);
      runner.elapsed = cue.release*1000/120;
      assert.deepEqual(runner.light(true),Array(3).fill(id==="1002"?192:191));
      runner.elapsed = step.ms;
      assert.equal(runner.tint(true),null);
      const start = runner.layers[0].move.at;
      const a = draws(runner.layers,start);
      assert.equal(a.length,id==="1002"?4:3);
      assert(a[0].rect[2]>1280);
      assert(draws(runner.layers,start+3000)[0].rect[2]<a[0].rect[2]);
      assert.equal(draws(runner.layers,start,false)[0].rect[2],1280);
    } else if (id === "1007") {
      const start = runner.layers[1].move.at;
      const visible = frame => draws(runner.layers,start+frame*1000/60).filter(c=>c.src.endsWith("b105300.png"));
      assert.equal(visible(500).length,1);
      assert.equal(visible(1540).length,2);
      assert.equal(visible(2200).length,1);
      assert.equal(visible(3150).length,0);
    } else {
      assert.equal(runner.layers[0].name,"f0040");
      assert.equal(runner.layers[0].blend,6);
      const movement=runner.layers[0].move;
      assert.equal(movement.sine,cue.frames===60);
      const half=draws(runner.layers,movement.at+step.ms/2)[0].rect;
      // Halfway through a 15-tick loop the script still displays tick 7.
      const progress=cue.frames===60 ? Math.SQRT1_2 : 7/15;
      const expected=movement.start.map((a,i)=>Math.trunc(Math.fround(a+(movement.target[i]-a)*progress)));
      assert.deepEqual(half,expected);
    }
  }
}
assert.deepEqual(waits,[360,3200,360,60,...Array(8).fill(15)]);

const layers = {};
const spotlight = Object.values(scenarios["1003"].visuals).flat().find(r=>r.atlas);
applyOverlay(layers,spotlight,0);
assert.notEqual(draws(layers,0)[0].rect[0],draws(layers,100)[0].rect[0]);
assert.deepEqual(draws(layers,0),draws(layers,5000));
applyOverlay(layers,{action:"fade",slot:0,blend:3,alpha:0,frames:60},0);
assert.equal(draws(layers,500)[0].alpha,127/255);
finishOverlays(layers);
assert.equal(draws(layers,500).length,0);

const program = scenarios["2001"];
const pc = Number(Object.keys(program.visuals).find(i=>
  program.ops[i]?.t==="line" && program.visuals[i].some(r=>r.ev==="overlayWait")));
const saved = new Runner();
saved.load("2001",read("scripts/root/2001.txt"),program,newRoute(),pc);
saved.restoreStop();
assert.equal(saved.step(true).kind,"line");
assert.equal(saved.layers[0].name,"f0040");
assert.equal(saved.layers[0].move,undefined);

// Compare the same animated light before and after a long session, during
// its first fade and after it has reached its steady opacity.
const concert=scenarios["1003"];
const live={};
for(const record of concert.visuals[945]) if(record.ev==="overlay") applyOverlay(live,record,0);
for (const time of [0, 237, 1333, 1950, 2517, 60983, 3600524]) {
  const stamp=layerTimes(live,time);
  const restored=restoreLayers(concert,948,JSON.parse(JSON.stringify(stamp)));
  for(const delta of [0,117,663,2500])
    assert.deepEqual(draws(restored,delta),draws(live,time+delta));
}
for(const [scene,idx,ms,hold] of [["3013",87,2100,2000],["3905",1113,1600,1500]]) {
  const s=new Runner(),p=scenarios[scene];
  s.load(scene,read("scripts/root/"+scene+".txt"),p,newRoute(),idx-1);
  s.layers=restoreLayers(p,idx-2);
  assert.deepEqual(s.step(true),{kind:"wait",ms,plate:true});
  assert.equal(s.layers[0].fades[0].duration,ms);
  assert.equal(s.layers[0].fades[0].timer,true);
  assert.deepEqual(s.step(true),{kind:"wait",ms:hold});
  assert.deepEqual(s.layers,{});
}
console.log("Story overlays",counts,"waits",waits);
