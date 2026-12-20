import assert from "node:assert/strict";
import { chapterPreview, configurePlates, FrameImages, getImage, interimPlate, preloadImage, preloadPreview, prepareSavedPreview, settleFrame, waitForStageArt, unavailableThumbnail, imageFailure, retryImage } from "../src/engine/imageCache.ts";
import {mock} from "node:test";
import { entryCast,upcomingImage,plateAfterClear } from "../src/engine/lookahead.ts";
import { readFileSync } from "node:fs";
import { Runner } from "../src/engine/runner.ts";
import { newRoute } from "../src/engine/flow.ts";

const m={scripts:{ic:["1002"]},bgs:{ic_bak:["b101","b102"]},sprites:{ic:["Foo"]}};
const runner=new Runner(),line={t:"line",token:0};
const pic={ev:"img",stems:["tv001","b101"],alternateStems:["b102"]};
const cue={t:"effect",rec:pic};
const plan=(ops,extras={})=>runner.load("1002","",{
  entry:{0:0},ops:[line,...ops,line],...extras
},newRoute());
plan([cue]);
assert.equal(upcomingImage(m,runner),"assets/bgs/ic_bak/b101.png");
runner.route.pick=1;
assert.equal(upcomingImage(m,runner),"assets/bgs/ic_bak/b102.png");
runner.paragraphs=2;
assert.equal(upcomingImage(m,runner),undefined);
for(const t of ["choice","branch","set","flag","goto","return","call","end","movie","line"]) {
  plan([{t},cue]);
  assert.equal(upcomingImage(m,runner),undefined,t);
}
plan([cue],{interludes:{1:{script:"catch",label:0}}});
assert.equal(upcomingImage(m,runner),undefined);
plan([],{visuals:{1:[{ev:"spr",file:"foo.TGA",show:true}]}});
assert.equal(upcomingImage(m,runner),"assets/sprites/ic/Foo.png");
assert.equal(runner.idx,0);
assert.deepEqual(runner.sprites,{});

{
  const url="assets/bgs/bak/b102210.png";
  const catalog={...JSON.parse(readFileSync("public/data/manifest.json")),entryPreviews:[url]};
  const program=JSON.parse(readFileSync("public/data/scenario/1001.json"));
  const scan=patch=>{
    const r=new Runner();
    r.load("1001","",{...program,...patch},newRoute());
    r.idx=17;
    const plan=plateAfterClear(catalog,r);
    assert.equal(r.idx,17);
    return plan;
  };
  assert.equal(scan().url,url);
  assert.equal(scan().stems,program.ops[20].rec.stems);
  for(const op of [{t:"branch"},{t:"choice"},{t:"movie"},{t:"line"},{t:"effect",rec:{ev:"wait",frames:60}}])
    assert.equal(scan({ops:program.ops.with(18,op)}),undefined);
  for (const change of [{visuals:{18:[{ev:"spr"}]}},{visuals:{19:[{ev:"exposure",frames:5}]}},
    {interludes:{18:{script:"catch"}}},{audioBefore:{19:[{ev:"waitSe"}]}}])
    assert.equal(scan(change),undefined);
}

{
  const catalog=JSON.parse(readFileSync("public/data/manifest.json"));
  const program=JSON.parse(readFileSync("public/data/scenario/1004.json"));
  const dest={scene:"1004"},plate="assets/bgs/bak/b100401.png";
  const scan=(p=program)=>entryCast(catalog,dest,p,plate);
  assert.deepEqual(scan(),["assets/sprites/ic/tak001111.png","assets/sprites/ic/set001101.png"]);
  assert.equal(entryCast(catalog,{...dest,idx:0},program,plate),undefined);
  assert.equal(entryCast(catalog,dest,program,"assets/bgs/bak/b101000.png"),undefined);
  for(const op of [{t:"branch",to:9},{t:"choice"},{t:"line"},{t:"call"},{t:"movie"},
     {t:"effect",rec:{ev:"wait",frames:20}},program.ops[6]]) {
    assert.equal(scan({...program,ops:program.ops.with(7,op)}),undefined);
  }
  for(const patch of [{sprClear:true},{alternateStems:["b101000"]}]) {
    const op={t:"effect",rec:{...program.ops[8].rec,...patch}};
    assert.equal(scan({...program,ops:program.ops.with(8,op)}),undefined);
  }
  assert.equal(scan({...program,interludes:{7:{script:"catch",label:1}}}),undefined);
}

const calls=[];
globalThis.Image=class {
  constructor() {calls.push(this);}
  removeAttribute(name){assert.equal(name,"src");this.removed=true;}
  load(size=2048){this.naturalWidth=this.naturalHeight=size;this.onload();}
};
const start=url=>{
  const controller=new AbortController();
  preloadImage(url,controller.signal);
  return controller;
};
{
  const thumb="assets/save-previews/bak/b199999.webp";
  const plate="assets/bgs/bak/b199999.png";
  unavailableThumbnail(thumb);
  unavailableThumbnail(plate);
  assert.equal(imageFailure(plate),undefined);
  assert.equal(getImage(thumb),undefined);
  assert.equal(preloadImage(thumb,new AbortController().signal,"chapter"),false);
  assert.equal(calls.length,0,"slot 404 issued a second thumbnail transfer");
  retryImage(thumb);
  assert.equal(getImage(thumb),null);
  calls.at(-1).load(288);
  assert.equal(imageFailure(thumb),undefined);
  unavailableThumbnail(thumb);
  assert.equal(getImage(thumb),calls.pop(),"stale slot error invalidated a recovered preview");
}
const aborted=start("abort");
const stale=calls.at(-1).onerror;
aborted.abort();
assert(calls.at(-1).removed);
assert.equal(getImage("abort"),null);
stale();
assert.equal(calls.at(-1).src,"abort");
calls.at(-1).load();
assert.equal(getImage("abort"),calls.at(-1));
const adoption=start("adopt");
const arriving=calls.at(-1);
assert.equal(arriving.fetchPriority,"low");
assert.equal(getImage("adopt"),null);
adoption.abort();
assert.equal(arriving.fetchPriority,"high");
assert(!arriving.removed);
arriving.load();
assert.equal(getImage("adopt"),arriving);
start("retry");
calls.at(-1).onerror();
assert.equal(getImage("retry"),null);
assert.match(calls.at(-1).src,/^retry\?wa2-retry=/);
calls.at(-1).onerror();
assert.equal(getImage("retry"),undefined);
assert.equal(calls.length,5);
preloadImage("selected",new AbortController().signal,"entry");
calls.at(-1).onerror();
assert.equal(getImage("selected"),undefined,"a committed entry must respect the normal retry delay");
assert.equal(calls.length,6);
for(let i=0;i<9;i++) {
  assert.equal(getImage("large"+i),null);
  calls.at(-1).load();
  if(i===7) assert(getImage("large0"));
}
assert(getImage("large0"));
assert.equal(getImage("large1"),null);
calls.at(-1).load();
console.log("Artwork lookahead: route boundaries, warm handoff, abort, retry and decoded LRU passed");

const path="assets/bgs/bak/b106010.png";
const other="assets/bgs/ic_bak/b102010.png";
const unrelated="assets/sprites/b100201.png";
configurePlates([path,other,unrelated]);
const handle=start(path),image=calls.at(-1);
assert.equal(waitForStageArt(handle.signal,1000),undefined,"unclaimed artwork cannot block audio");
assert.equal(image.src,path.slice(0,-4)+".webp");
const watch=new AbortController();
let settled=false;
const painted=settleFrame([path],watch.signal).then(()=>{settled=true;});
assert.equal(getImage(path),null);
handle.abort();
const stage=waitForStageArt(watch.signal,1000);
assert(stage instanceof Promise);
await waitForStageArt(watch.signal,5);
assert(!settled,"image stall exceeds music budget");
assert.equal(image.fetchPriority,"high");
image.onerror();
assert.equal(image.src,path);
assert.equal(image.removed,undefined);
await Promise.resolve();
assert.equal(settled,false,"PNG fallback should hold the same waiter");
image.load();
await painted;
await stage;
assert.equal(getImage(path),image);
const late=start(other),dropped=calls.at(-1),callback=dropped.onerror;
late.abort();
callback();
assert(dropped.removed);
assert(dropped.src.endsWith(".webp"),"stale cancellation started PNG");
getImage(unrelated);
assert.equal(calls.at(-1).src,unrelated);
calls.at(-1).load();
const sky="assets/bgs/bak/B980100.png",wrongBank="assets/bgs/ic_bak/B980100.png";
configurePlates([sky,wrongBank]);
getImage(sky);
const secondSky=calls.at(-1);
assert.equal(secondSky.src,"assets/bgs/bak/B980100.webp");
secondSky.onerror();
assert.equal(secondSky.src,sky);
secondSky.load();
assert.equal(getImage(sky),secondSky);
getImage(wrongBank);
assert.equal(calls.at(-1).src,wrongBank);
calls.at(-1).load();
configurePlates();
console.log("Entry artwork: fallback, waiter continuity, cancellation, priority and scope passed");

{
  const a=new FrameImages(),b=new FrameImages();
  const hint=start(other),plate=calls.at(-1);
  a.include(()=>getImage(other));
  hint.abort();
  a.draw(()=>{getImage(other);getImage(other);getImage("cast");});
  const cast=calls.at(-1);
  b.draw(()=>getImage(other));
  a.discardExcept(new Set([other]));
  assert(cast.removed && !plate.removed);
  b.draw(()=>{});
  assert(!plate.removed);
  const staleLoad=plate.onload,staleError=plate.onerror;
  const pending=settleFrame([other],watch.signal);
  const sound=waitForStageArt(watch.signal,1000);
  assert(pending && sound);
  a.draw(()=>{});
  assert(plate.removed);
  await Promise.all([pending,sound]);
  assert.equal(waitForStageArt(watch.signal,1000),undefined);
  a.draw(()=>getImage(other));
  const retry=calls.at(-1);
  assert.notEqual(retry,plate);
  assert.equal(retry.src,other);
  staleLoad();staleError();
  retry.load();
  a.discardExcept();
  assert.equal(getImage(other),retry);
  a.draw(()=>getImage("shared"));
  getImage("shared");
  a.discardExcept();
  assert(!calls.at(-1).removed);
  calls.at(-1).load();
}
console.log("Stage ownership: retained frames, separate readers, cancellation, waiters and immediate reuse passed");

{
  const path="assets/bgs/bak/b106011.png";
  const hint=new AbortController();
  const count=calls.length;
  configurePlates([path]);
  assert.equal(chapterPreview(path),undefined);
  preloadPreview(path,hint.signal);
  assert.equal(chapterPreview(path),null,"pending preview keeps the previous frame");
  const preview=calls.at(-1);
  assert.equal(preview.src,"assets/save-previews/bak/b106011.webp");
  preview.load(240);
  assert.equal(chapterPreview(path),preview);
  assert.equal(getImage(path),null);
  assert.equal(chapterPreview(path),undefined,"cannot defer a running transfer");
  assert.equal(interimPlate(path),preview);
  calls.at(-1).load();
  preloadPreview(path,hint.signal);
  assert.equal(chapterPreview(path),undefined);
  assert.equal(calls.length,count+2,"each size requested only once");
  hint.abort();
}

{
  const slow="assets/bgs/ic_bak/b105001.png";
  const stalled="assets/bgs/bak/b105002.png";
  configurePlates([slow,stalled]);
  globalThis.document={hidden:false};
  Object.defineProperty(navigator,"connection",{value:{effectiveType:"3g",saveData:false},configurable:true});
  mock.timers.enable({apis:["setTimeout"]});
  try {
    const hint=start(slow),full=calls.at(-1);
    assert.equal(interimPlate(slow),undefined,"speculation must not request the preview");
    getImage(slow);
    hint.abort();
    navigator.connection.saveData=true;
    assert.equal(interimPlate(slow),undefined);
    navigator.connection.saveData=false;
    navigator.connection.effectiveType="4g";
    assert.equal(interimPlate(slow),undefined,"fast links keep the 500 ms grace period");
    navigator.connection.effectiveType="3g";
    assert.equal(interimPlate(slow),null);
    const preview=calls.at(-1);
    assert.equal(preview.src,"assets/save-previews/ic_bak/b105001.webp");
    preview.load(240);
    assert.equal(interimPlate(slow),preview);
    const other=new AbortController();
    assert(preloadImage(stalled,other.signal,"chapter"));
    const unseen=calls.at(-1);
    mock.timers.tick(20001);
    assert(unseen.removed && !full.removed);
    getImage(stalled);
    assert.match(calls.at(-1).src,/b105002\.webp\?wa2-retry=/);
    calls.at(-1).load();
    other.abort();
    assert.equal(getImage(slow),null,"preserve original transfer past 20 seconds");
    mock.timers.tick(25000);
    assert(full.removed,"an unresponsive image must still time out");
  } finally {
    mock.timers.reset();
    delete navigator.connection;
    delete globalThis.document;
  }
}
console.log("Slow plates: active preview, data saver, bounded extension and compact retry passed");

{
  const path="assets/bgs/ic_bak/b102011.png",second="assets/bgs/bak/b101901.png";
  configurePlates([path,second],[path]);
  const slot=new Set([path,"assets/sprites/ic/actor.png"]);
  const start=calls.length;
  const hint=new AbortController();
  const painted=prepareSavedPreview(slot,hint.signal);
  assert.equal(calls.length,start+1);
  const image=calls.at(-1);
  assert.equal(image.src,"assets/entry-previews/ic_bak/b102011.avif");
  assert.equal(image.fetchPriority,"auto");
  image.load(1280);
  await painted;
  assert.equal(getImage(path),null);
  const original=calls.at(-1);
  assert.equal(interimPlate(path),image);
  original.load(1280);
  assert.equal(prepareSavedPreview(slot,hint.signal),undefined);
  assert.equal(getImage(path),original);
  assert.equal(calls.length,start+2);
  mock.timers.enable({apis:["setTimeout"]});
  try {
    let done=false;
    const delayed=prepareSavedPreview(new Set([second]),hint.signal).then(()=>{done=true;});
    assert.equal(calls.at(-1).src,"assets/save-previews/bak/b101901.webp");
    mock.timers.tick(849);
    await Promise.resolve();
    assert(!done);
    mock.timers.tick(1);
    await delayed;
    hint.abort();
    assert(calls.at(-1).removed);
    assert.equal(prepareSavedPreview(new Set([second]),hint.signal),undefined);
  } finally { mock.timers.reset(); }
}
console.log("Saved scenery: preview before foreground, single upgrade, deadline and cancellation passed");

// A chapter preview is never a gallery unlock or the final plate. A
// decoder without AVIF support still gets a thumbnail and lossless art.
{
  const path="assets/bgs/ic_bak/b102012.png",thumb="assets/bgs/bak/b100501.png";
  let now=100;
  const clock=mock.method(performance,"now",()=>now);
  const hint=new AbortController();
  try {
    configurePlates([path,thumb],[path]);
    preloadPreview(path,hint.signal);
    const high=calls.at(-1);
    preloadPreview(thumb,hint.signal);
    const small=calls.at(-1);
    now+=975;
    assert.equal(chapterPreview(path),null,"a slow 1008 AVIF still owns the stage");
    assert.equal(chapterPreview(thumb),undefined,"ordinary thumbnails retain their short deadline");
    now+=300;
    assert.equal(chapterPreview(path),undefined,"a stalled preview cannot starve the full plate");
    high.load(1280);
    assert.equal(chapterPreview(path),high);
    small.load(288);
  } finally {hint.abort();clock.mock.restore();}
}
{
  const path="assets/bgs/ic_bak/b103800.png";
  const failed="assets/bgs/bak/b100500.png";
  const hint=new AbortController();
  configurePlates([path,failed],[path,failed,"assets/bgs/bak/../other.png"]);
  preloadPreview(path,hint.signal);
  const image=calls.at(-1);
  assert.equal(image.src,"assets/entry-previews/ic_bak/b103800.avif");
  image.load(1280);
  assert.equal(chapterPreview(path),image);
  assert.equal(getImage(path),null);
  const full=calls.at(-1);
  assert.equal(full.src,"assets/bgs/ic_bak/b103800.webp");
  assert.equal(interimPlate(path),image);
  full.load(1280);
  assert.equal(getImage(path),full);
  preloadPreview(failed,hint.signal);
  assert.equal(calls.at(-1).src,"assets/entry-previews/bak/b100500.avif");
  calls.at(-1).onerror();
  assert.equal(getImage(failed),null);
  const lossless=calls.at(-1);
  globalThis.document={hidden:false};
  Object.defineProperty(navigator,"connection",{value:{effectiveType:"3g"},configurable:true});
  try {
    assert.equal(interimPlate(failed),null);
    const thumb=calls.at(-1);
    assert.equal(thumb.src,"assets/save-previews/bak/b100500.webp");
    thumb.load(288);
    assert.equal(interimPlate(failed),thumb);
    lossless.load(1280);
    assert.equal(getImage(failed),lossless);
  } finally {
    hint.abort();
    delete navigator.connection;
    delete globalThis.document;
  }
}
