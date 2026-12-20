// Production Stage and FrameImages in a browser. Requests stay pending
// while the test samples a deterministic 500 ms cue on a real canvas.
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {transform} from "esbuild";
import {chromium,firefox,webkit} from "playwright-core";

const chrome=process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/google-chrome","/usr/bin/chromium"
].find(existsSync);
const modules=new Map(),origin="http://partial-stage.test/";
const old=[32,32,32,32],next=[96,152,96,216],overlay=[96,152,248,216];
const values={b100001:32,b100002:96,b100003:72,set001001:152,set001002:176,tak001001:216,chi001001:192,overlay:248};

async function check(browser,mode) {
  const page=await browser.newPage({serviceWorkers:"block"});
  const layer=mode.startsWith("overlay"),face=mode.startsWith("face"),plate=mode==="plate";
  const swap=mode==="face-swap" || mode==="face-runner",fresh=mode==="face-runner";
  const baseOnly=mode==="base-only";
  const target=baseOnly?"b100002":layer?"overlay":face?"set001002":plate?"b100002":"tak001001";
  const fail=mode.endsWith("fail"),leave=mode.endsWith("leave");
  const gate=Promise.withResolvers(),errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(4000);
  await page.route("**/*",async route=>{
    const {pathname}=new URL(route.request().url());
    if(pathname==="/") return route.fulfill({contentType:"text/html",body:'<!doctype html><canvas width="1280" height="720"></canvas>'});
    if(/^\/engine\/\w+(\.ts)?$/.test(pathname)) {
      const path="src"+pathname+(pathname.endsWith(".ts")?"":".ts");
      if(!modules.has(path)) modules.set(path,transform(readFileSync(path,"utf8"),{loader:"ts",format:"esm"}));
      return route.fulfill({contentType:"text/javascript",body:(await modules.get(path)).code});
    }
    const name=pathname.match(/\/(\w+)\.png$/)?.[1];
    if(!Object.hasOwn(values,name)) return route.abort();
    if(name===target) {
      if(fail && !route.request().url().includes("wa2-retry="))
        return route.fulfill({status:503,body:"Unavailable"});
      await gate.promise;
    }
    const width=pathname.includes("sprites")?120:1280;
    const [x,w]=name==="overlay"?[600,80]:[0,width];
    if(!page.isClosed()) await route.fulfill({contentType:"image/svg+xml",body:
      '<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="720"><rect x="'+x+'" width="'+w+
      '" height="720" fill="rgb('+Array(3).fill(values[name])+')"/></svg>'});
  });
  try {
    await page.goto(origin);
    await page.evaluate(async ({layer,face,swap,fresh,baseOnly})=>{
      const {Stage}=await import("./engine/stage.ts");
      const {Runner}=await import("./engine/runner.ts");
      const {FrameImages,getImage}=await import("./engine/imageCache.ts");
      const {applyOverlay}=await import("./engine/overlays.ts");
      const {currentLoads}=await import("./engine/loadStatus.ts");
      const stage=new Stage(),frames=new FrameImages();
      // Simulate an independent consumer (e.g. another canvas) so the
      // old load really does complete after this stage has changed scenes.
      const other=new FrameImages();
      window.retain=()=>other.include(()=>getImage(layer?"assets/bgs/ic/overlay.png":"assets/sprites/ic/tak001001.png"));
      window.release=()=>other.discardExcept();
      const ctx=document.querySelector("canvas").getContext("2d",{willReadFrequently:true});
      const manifest={bgs:{ic_bak:["b100001","b100002","b100003"],ic:["overlay"]},
        sprites:{ic:["set001001","set001002","tak001001","chi001001"]}};
      // Exercise the extra offscreen grading pass on the expression cuts.
      const newRunner=()=>Object.assign(new Runner(),{scene:"1003",chroma:face?0:256,positions:{set:0,tak:2,chi:2}});
      let r=newRunner();
      const received=window.received={};
      window.Image=class extends Image {
        constructor() {
          super();
          this.addEventListener("load",()=>received[this.src.split("/").pop().split(".")[0]]=true);
        }
      };
      const samples=window.samples=[];
      window.paint=now=>{
        frames.draw(()=>stage.draw(ctx,r,manifest,"ic",true,now));
        const pixels=[80,352,640,928].map(x=>ctx.getImageData(x,360,1,1).data[0]);
        samples.push(pixels);
        return {pixels,fading:stage.fading,redraw:stage.needsRedraw};
      };
      window.resetFrame=()=>{
        // Emulate a discarded backing store, including any colour-graded textures.
        const surfaces=[ctx.canvas,stage.front.canvas,stage.back.canvas,
          ...Array.from(stage.graded.values(),item=>item.canvas)];
        for(const cv of surfaces) {
          cv.dispatchEvent(new Event("contextlost"));
          cv.width=cv.width;
        }
        for(const cv of surfaces) cv.dispatchEvent(new Event("contextrestored"));
        stage.restoreSurface();
      };
      window.cut=name=>{
        r.bgStems=[name];
        r.transition={code:1,frames:30};
        r.sprites=name==="b100002"?{set:"set001001.tga",tak:"tak001001.tga"}:{};
        r.layers={};
      };
      window.retry=()=>currentLoads().find(row=>row.kind==="image" && row.failure)?.retry?.();
      window.failed=()=>currentLoads().some(row=>row.kind==="image" && row.failure);
      window.change=()=>{
        if(baseOnly) {
          r.bgStems=null;
          applyOverlay(r.layers,{action:"show",slot:0,name:"b100002",z:0},1100);
          applyOverlay(r.layers,{action:"show",slot:1,name:"overlay",z:5},1100);
          return;
        }
        if(face) {
          // Two saves in the same room should not share the old actor's
          // expression. Consecutive instructions in one runner should.
          if(fresh) {
            r=newRunner();
            window.cut("b100002");
          }
          r.sprites.set="set001002.tga";
          if(swap) {
            delete r.sprites.tak;
            r.sprites.chi="chi001001.tga";
          }
          r.bgFadeMs=500;
        } else window.cut("b100002");
        if(layer) applyOverlay(r.layers,{action:"show",slot:0,name:"overlay",z:14},1100);
      };
      window.cut(face?"b100002":"b100001");
      window.paint(100);
    },{layer,face,swap,fresh,baseOnly});
    const loaded=async paths=>page.waitForFunction(names=>names.every(name=>window.received[name]),paths);
    const draw=t=>page.evaluate(t=>window.paint(t),t);
    await loaded(face?["b100002","set001001","tak001001"]:["b100001"]);
    assert.deepEqual((await draw(1000)).pixels,face?next:old);
    await page.evaluate(()=>{window.samples.length=0;window.change();window.paint(1100);});
    await loaded(baseOnly?["overlay"]:["b100002","set001001","tak001001"].filter(name=>name!==target));
    if(swap) await loaded(["chi001001"]);
    if(fail) await page.waitForFunction(()=>{window.paint(1150);return window.failed();});
    for(const time of [1200,1350,1500,1590]) {
      const view=await draw(time);
      if(time===1350) {
        await page.evaluate(()=>window.resetFrame());
        assert.deepEqual((await draw(time)).pixels,view.pixels,mode+" lost mid-fade pixels");
      }
    }
    const held=await draw(1650);
    const expected=baseOnly?old:swap?[96,fresh?96:152,96,192]:plate?old:face||layer?next:[96,152,96,96];
    assert.deepEqual(held.pixels,expected,mode+" at +550 ms");
    assert(held.redraw,mode+" stopped polling while a layer was missing");
    await page.evaluate(()=>window.resetFrame());
    assert.deepEqual((await draw(1660)).pixels,held.pixels,mode+" lost held pixels");
    if(leave) {
      assert.equal(await page.evaluate(()=>window.retain()),null,"missing active reader");
      await page.evaluate(()=>{window.cut("b100003");window.paint(1700);});
      await loaded(["b100003"]);
      assert.deepEqual((await draw(2300)).pixels,[72,72,72,72]);
    } else if(fail) {
      await page.evaluate(()=>{window.retry();window.paint(1700);});
    }
    gate.resolve();
    await loaded([target]);
    if(leave) await page.evaluate(()=>window.release());
    for(const time of [2350,2450,3000]) {
      const result=await draw(time);
      assert.deepEqual(result.pixels,leave?[72,72,72,72]:baseOnly?[96,96,248,96]:layer?overlay:face?[96,176,96,swap?192:216]:next,mode);
      assert(!result.fading,mode+" restarted a completed transition");
    }
    if(mode==="actor") {
      await page.evaluate(()=>{
        window.cut("b100001");
        window.paint(3200);
        window.paint(3440);
        window.cut("b100002");
        window.paint(3450);
      });
      const overlap=await draw(3575);
      assert(overlap.fading && overlap.pixels[0]>64 && overlap.pixels[0]<80);
      await page.evaluate(()=>window.resetFrame());
      assert.deepEqual((await draw(3575)).pixels,overlap.pixels,"lost interrupted blend");
      assert.deepEqual((await draw(4000)).pixels,next);
    }
    assert(await page.evaluate(()=>window.samples.every(px=>px.every(value=>value>=30))),mode+" flashed black");
    assert.deepEqual(errors,[]);
    console.log(browser.browserType().name(),mode,held.pixels,"passed");
  } finally {gate.resolve();await page.close();}
}
const failures=[];
for (const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]) {
  const browser=await engine.launch(engine===chromium?{executablePath:chrome}:undefined);
  try {
    for(const mode of ["actor","actor-fail","overlay","overlay-fail","face","face-swap","face-runner",
                       "plate","actor-leave","overlay-leave","base-only"]) {
      try {await check(browser,mode);}
      catch(err) {console.error(engine.name(),mode,err.message);failures.push(engine.name()+" "+mode);}
    }
  } finally {await browser.close();}
}
assert.deepEqual(failures,[]);
