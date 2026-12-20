// Fresh storage, actual network and default motion. --limited throttles
// the page directly without a worker that might bypass Chrome's bandwidth cap.
import {chromium} from "playwright-core";
import {existsSync,readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {beforeStop} from "./story_fixture.mjs";
// --verify-loop follows 1007 -> 1008 until the second BGM buffer is audible.
// Example: node tools/measure_entry.mjs --slow --mobile --advance --verify-loop
// Partial cache race at 160, 180 or 210 kB/s (decimal kilobytes per second):
// SLOW_KB_S=180 node tools/measure_entry.mjs --entry --mobile --advance --tap-through --first-song --slow --verify-stream --partial-cache
// 1004: DWELL=4700 node tools/measure_entry.mjs --cast --advance --mobile --slow --read-cast --verify-loop --verify-prefix
const verifyLoop=process.argv.includes("--verify-loop");
const cast=process.argv.includes("--cast");
const reading=process.argv.includes("--read-cast");
if (reading) assert(cast && verifyLoop,"--read-cast requires --cast --verify-loop");
if (verifyLoop) assert(!["--watch","--entry"].some(flag=>process.argv.includes(flag)),
  "--verify-loop requires a chapter boundary");
const firstSong=process.argv.includes("--first-song");
if (firstSong) assert(process.argv.includes("--entry"),"Use --first-song with --entry");
const music=verifyLoop || firstSong ? (firstSong ? ["bgm00012.ogg","bgm00013.ogg"] :
  cast?["bgm00002.ogg","bgm00003.ogg"]:["bgm00024.ogg","bgm00025.ogg"]).map(name=>{
  // IC and root share these files. Match decoded buffers by Ogg stream
  // serial and byte count so the looping SE cannot be mistaken for BGM.
  const data=readFileSync(new URL("../public/assets/audio/bgm/ic/"+name,import.meta.url));
  assert.equal(data.toString("ascii",0,4),"OggS");
  return {name,serial:data.readUInt32LE(14),size:data.length};
}) : [];
const preview=process.argv.includes("--local") ? await (await import("./preview_fast.mjs")).previewFast(0,
  {productionMedia:process.argv.includes("--production-media")}):null;
const url=preview?.resolvedUrls.local[0]??process.env.BASE??"https://white-album-2-web.pages.dev/";
const advance=process.argv.includes("--advance");
const watch=process.argv.includes("--watch");
const tapThrough=process.argv.includes("--tap-through");
if (tapThrough) assert(process.argv.includes("--entry") && advance && !watch,
  "Use --entry --advance --tap-through to finish the two waits after skipping the opening");
const slow=process.argv.includes("--slow");
const limited=process.argv.includes("--limited") || slow;
const partialCache=process.argv.includes("--partial-cache");
if (partialCache) assert(slow && tapThrough && firstSong && process.argv.includes("--verify-stream"),
  "Use --partial-cache with --entry --advance --tap-through --first-song --slow --verify-stream");
const slowRate=Number(process.env.SLOW_KB_S??180);
if (slow) assert(Number.isSafeInteger(slowRate) && slowRate>0,"Invalid SLOW_KB_S");
// A second boundary starts with two sprites and voiced dialogue.
const from=cast?"1003":"1007",to=cast?"1004":"1008",plate=cast?"b100401":"b102010";
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});
async function run(mobile,chapter){
  const context=await browser.newContext({locale:"zh-CN",hasTouch:mobile,isMobile:mobile,
    serviceWorkers:limited?"block":"allow",
    viewport:mobile?{width:390,height:844}:{width:1366,height:768}});
  const p=await context.newPage();
  // On a heavily shared link the second checked loop cut carries the
  // song through +32 s. Observe the full loop after that handoff too.
  p.setDefaultTimeout(watch?95000:verifyLoop && slow?(slowRate<=120 ? 85000 : 60000):45000);
  if (process.argv.includes("--unknown")) await p.addInitScript(()=>{
    Object.defineProperty(navigator,"connection",{value:undefined});
  });
  else if (slow) await p.addInitScript(fastHint=>{
    // CDP's throughput cap alone doesn't reliably change NetworkInformation.
    Object.defineProperty(navigator,"connection",{value:Object.assign(new EventTarget(),
      {type:"cellular",effectiveType:fastHint?"4g":"3g",saveData:false})});
  },process.argv.includes("--fast-hint"));
  const reqs=[];
  let catalog;
  const warm=new Set();
  if (partialCache) p.on("response",res=>{
    if (res.ok() && /\/data\/manifest(?:-\d+)?\.json$/.test(new URL(res.url()).pathname)) catalog=res;
  });
  let active=false,zero;
  const now=()=>Math.round(performance.now());
  context.on("request",r=>{
    if(!active || !r.url().startsWith("http"))return;
    const row={url:new URL(r.url()).pathname,at:now(),sw:!!r.serviceWorker()};
    reqs.push(row);
    r.response().then(res=>{
      row.status=res?.status();
      row.header=now();
      return res?.finished();
    }).then(()=>row.end=now()).catch(()=>{});
  });
  p.on("pageerror",e=>console.log(e.message));
  await p.addInitScript(({stem,from,to,music})=>{
    const marks=window.trace={};
    const set=k=>marks[k]??=Math.round(performance.now());
    const original=CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage=function(image,...args){
      const result=original.call(this,image,...args);
      if (marks.start && image.src?.includes("/"+stem+"."))
        set(/\/(?:save|entry)-previews\//.test(image.src)?"preview":"full");
      return result;
    };
    addEventListener("click",e=>{if(e.target.closest('[aria-label="新游戏"]'))set("start")},true);
    addEventListener("keydown",e=>{if(e.code==="Space")set("start");if(e.code==="Escape")set("skip")},true);
    addEventListener("pointerup",()=>{if(window.__wa2?.scene===from)set("start")},true);
    addEventListener("playing",()=>set("playing"),true);
    addEventListener("ended",e=>{if(e.target instanceof HTMLVideoElement)set("ended");},true);
    const schedule=AudioBufferSourceNode.prototype.start;
    const tracks=window.tracks={ambient:[],oneShot:[]};
    const chapterAudio=window.chapterAudio={logo:[],sky:[],crowd:[]};
    const parts=new WeakMap(),meters=[];
    if(music.length) {
      window.loopProbe={starts:[],heard:[]};
      const decode=AudioContext.prototype.decodeAudioData;
      AudioContext.prototype.decodeAudioData=function(raw,...args){
        let part=music.findIndex(m=>m.size===raw.byteLength && m.serial===new DataView(raw).getUint32(14,true));
        if (part<0 && raw.byteLength>18 && raw.byteLength<music[1].size &&
            new DataView(raw).getUint32(14,true)===music[1].serial) part=2;
        if (part<0 && raw.byteLength>18 && raw.byteLength<music[0].size &&
            new DataView(raw).getUint32(14,true)===music[0].serial) part=3;
        const result=decode.call(this,raw,...args);
        if(part>=0) result.then(buffer=>parts.set(buffer,part),()=>{});
        return result;
      };
    }
    AudioBufferSourceNode.prototype.start=function(...args){
      const part=parts.get(this.buffer);
      if(part!==undefined) {
        const meter=this.context.createAnalyser();
        meter.fftSize=512;
        this.connect(meter);
        const [when,offset=0]=args;
        meters[part]={meter,when,data:new Float32Array(meter.fftSize)};
        window.loopProbe.starts.push({part,when,offset,loop:this.loop,queuedAt:this.context.currentTime,
          duration:args[2]??this.buffer.duration,rate:this.context.sampleRate});
      }
      const result=schedule.apply(this,args);
      if (marks.start && part===undefined) {
        const active=window.__wa2Audio?.state()?.active??[];
        if (to!=="1001" && this.context instanceof AudioContext && this.buffer.numberOfChannels===2) {
          for (const [name,match,frames,hz] of [
            ["logo",/se0(0828|1130)\.ogg$/,545737,44100],
            ["sky",/se0(0829|1131)\.ogg$/,378778,48000],
            ["crowd",/se00307\.ogg$/,546859,44100],
          ]) {
            const cue=active.find(c=>match.test(c.url) && c.scheduled);
            if (!cue || this.buffer.sampleRate!==hz ||
                (args[2]===undefined ? this.buffer.length!==frames : args[2]!==.5)) continue;
            if (!marks[name]) marks[name]=Math.round(performance.now()+Math.max(0,(args[0]??0)-this.context.currentTime)*1000);
            chapterAudio[name].push({when:args[0],offset:args[1]??0,part:args[2],loop:this.loop});
          }
        }
        for(const [stem,name,channels] of [["se00569","ambient",1],["se00568","oneShot",2]]) {
          if (this.buffer.numberOfChannels!==channels || !active.some(c=>c.url.endsWith("/"+stem+".ogg")&&c.scheduled)) continue;
          if (!marks[name]) marks[name]=Math.round(performance.now()+Math.max(0,(args[0]??0)-this.context.currentTime)*1000);
          tracks[name].push({when:args[0],offset:args[1]??0,part:args[2],duration:this.buffer.duration,loop:this.loop});
        }
      }
      return result;
    };
    function tick(){
      if(marks.start){
        meters.forEach(({meter,when,data},i)=>{
          if(window.loopProbe.heard[i] || meter.context.currentTime<when) return;
          meter.getFloatTimeDomainData(data);
          if(data.some(x=>Math.abs(x)>1e-5)) {
            window.loopProbe.heard[i]=true;
            set(["bgmIntro","bgmLoop","bgmPrefix","bgmIntro"][i]);
          }
        });
        if(document.querySelector(".videohole video"))set("video");
        if(["1001",to].includes(window.__wa2?.scene)&&window.__wa2?.idx>0)set("script");
        if(window.__wa2?.scene===to && document.querySelector(".dialogue-body")?.innerText.trim())set("line");
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  },{stem:chapter?plate:"b106010",from,to:chapter?to:"1001",music});
  try {
    await p.goto(url,{waitUntil:"domcontentloaded"});
    await p.locator(".title-item").first().waitFor();
    if (partialCache) {
      // Simulate a return after the player left before the second cue.
      // Read only the three warm assets from this page's actual release.
      // The second effect and music still compete on the throttled link.
      const manifest=await catalog.json();
      const ambient=manifest.pcmStreams?.["se/root/se00569.ogg"]?.path;
      assert.match(ambient,/^assets\/audio\/se\/root\/se00569-[a-f0-9]{16}\.bin$/);
      const plate="assets/bgs/bak/b106010.png";
      const paths=[ambient,"assets/bgs/root/sys_00000.png",
        manifest.losslessPlates?.includes(plate)?plate.replace(".png",".webp"):plate];
      await Promise.all(paths.map(async path=>{
        const target=new URL(path,p.url()).href;
        const response=await context.request.get(target);
        const contentType=response.headers()["content-type"];
        assert(response.status()===200 && !contentType?.includes("text/html"),"missing "+path);
        const body=await response.body();
        warm.add(path);
        await p.route(target,route=>{
          warm.delete(path);
          return route.fulfill({body,contentType});
        });
      }));
      console.log("partial cache",paths,"cold link (kB/s)",slowRate);
    }
    if(limited) {
      const cdp=await context.newCDPSession(p);
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions",{
        offline:false,latency:slow?140:100,downloadThroughput:slow?slowRate*1000:500000,uploadThroughput:125000,connectionType:"cellular3g",
      });
    }
    active=true;
    if(chapter) {
      await beforeStop(p,from,-1);
      // A click while the last line is typing reveals that line. It isn't
      // a chapter transition. Do not include that deliberate extra input.
      if(advance && !process.argv.includes("--reveal"))
        await p.waitForFunction(()=>document.querySelector(".dialogue.revealed"));
    }
    await p.waitForTimeout(Number(process.env.DWELL??1800));
    zero=now();
    const progress=()=>mobile?p.touchscreen.tap(180,150):p.keyboard.press("Space");
    const finishPause=async()=>{
      await p.waitForTimeout(350);
      await p.evaluate(()=>window.trace.advance=Math.round(performance.now()));
      await progress();
    };
    if(chapter) {
      await progress();
      if(advance) await finishPause();
    }
    else {
      const btn=p.getByRole("button",{name:"新游戏",exact:true});
      if(mobile)await btn.tap();else await btn.click();
      if(advance) {
        await p.waitForFunction(()=>window.__wa2?.idx===4);
        await finishPause();
      }
      await p.waitForFunction(()=>window.trace.playing);
      if (watch) await p.waitForFunction(()=>window.trace.ended);
      else {
        await p.waitForTimeout(Number(process.env.PLAY_MS??360));
        await p.keyboard.press("Escape");
        if (tapThrough) {
          // Finish only the two authored waits. Never send a blind tap
          // after the first line appears, even if the device stalls.
          for (const pc of [6,9]) {
            await p.waitForFunction(idx=>window.__wa2?.scene==="1001" && window.__wa2.idx===idx,pc);
            await p.waitForTimeout(350);
            assert.equal(await p.evaluate(()=>window.__wa2.idx),pc);
            await progress();
          }
        }
      }
    }
    if (firstSong) {
      await p.locator(".dialogue.revealed").waitFor();
      assert.equal(await p.evaluate(()=>window.__wa2.idx),12);
      await p.waitForTimeout(Number(process.env.READ_MS??350));
      await p.evaluate(()=>window.trace.songTap=Math.round(performance.now()));
      await progress();
      await p.waitForFunction(()=>window.__wa2.idx===15 && window.loopProbe.heard[0]);
      const {starts,heard}=await p.evaluate(()=>window.loopProbe);
      const pair=starts.filter(s=>s.part===0 || s.part===3);
      if (process.argv.includes("--verify-intro")) assert(heard[3],"First song did not start early");
      if (heard[3]) {
        assert(["0,8","0,20","0,32","0,8,32","0,20,32"].includes(pair.map(p=>p.offset).join(",")));
        assert.equal(pair.at(-1).part,0);
        for (let i=1;i<pair.length;i++) {
          const prev=pair[i-1],next=pair[i];
          assert.equal(prev.part,3);
          assert.equal(next.offset,prev.offset+prev.duration);
          assert(Math.abs(next.when-prev.when-prev.duration)*prev.rate<1,"first song gap");
          assert(next.queuedAt<next.when);
        }
      } else assert.deepEqual(pair.map(s=>[s.part,s.offset]),[[0,0]]);
      assert.equal(reqs.filter(r=>!r.sw && r.url.endsWith("/"+music[0].name)).length,1);
      console.log("first song",pair);
    }
    if (reading) {
      // Let each line finish before moving on. Exercise real voice packs
      // and expression changes while the short intro is playing.
      let previous=-1;
      for (;;) {
        await p.waitForFunction(i=>window.__wa2?.scene==="1004" && window.__wa2.idx!==i &&
          !!document.querySelector(".dialogue.revealed"),previous);
        previous=await p.evaluate(()=>window.__wa2.idx);
        if (previous>=35) break;
        await p.waitForTimeout(Number(process.env.READ_MS??300));
        await progress();
      }
      console.log("1004 reading reached",previous);
    }
    await p.waitForFunction(loop=>window.trace.line && window.trace.full &&
      (!loop || (window.loopProbe.heard[0] && window.loopProbe.heard[1])),verifyLoop).catch(async error=>{
      if(verifyLoop) console.log(to,"BGM at timeout",await p.evaluate(()=>window.loopProbe));
      throw error;
    });
    if(verifyLoop) {
      const {starts,heard}=await p.evaluate(()=>window.loopProbe);
      const requests=music.map(({name})=>reqs.filter(r=>!r.sw && r.url.endsWith("/"+name)));
      const early=starts[0]?.part===3;
      const sequence=early ? starts.slice(1) : starts;
      if (early) {
        const [opening,complete]=starts;
        assert(heard[3] && !opening.loop && opening.offset===0 && opening.duration===12);
        assert(Math.abs(complete.when-opening.when-opening.duration)*complete.rate<1,"intro gap");
        assert(complete.queuedAt<complete.when);
      }
      if (process.argv.includes("--verify-intro")) assert(early,"No early intro playback");
      const prefix=sequence[1]?.part===2;
      const extended=prefix && sequence[2]?.part===2;
      if (process.argv.includes("--verify-prefix")) assert(prefix,"Expected the verified loop opening");
      assert.deepEqual(sequence.map(s=>[s.part,s.loop,s.offset]),[
        [0,false,early?12:0],...(prefix?[[2,false,0]]:[]),...(extended?[[2,false,12]]:[]),
        [1,true,extended?32:prefix?12:0],
      ]);
      const [intro,loop]=sequence;
      if (prefix) {
        assert(heard[2],"No audible signal from the loop opening");
        for(let i=1;i<sequence.length-1;i++) {
          const cut=sequence[i],tail=sequence[i+1];
          assert.equal(cut.duration,i===1?12:20);
          assert.equal(cut.rate,tail.rate);
          assert(Math.abs(tail.when-cut.when-cut.duration)*tail.rate<1,"gap after the loop opening");
          assert(tail.queuedAt<tail.when);
          console.log("prefix scheduled",cut.duration,"seconds, tail margin (ms)",(tail.when-tail.queuedAt)*1000);
        }
      }
      const gapSamples=(loop.when-(intro.when+intro.duration-intro.offset))*intro.rate;
      const marginMs=(loop.when-loop.queuedAt)*1000;
      console.log(to,"BGM", {starts,requests:requests.map(rows=>rows.length),gapSamples,marginMs});
      for(const [index,rows] of requests.entries()) {
        assert.equal(rows.length,1,"Expected one player request for "+music[index].name);
        assert([200,206].includes(rows[0].status),music[index].name);
      }
      assert.equal(intro.rate,loop.rate);
      assert(Math.abs(gapSamples)<1,to+" music splice gap exceeds one sample");
      assert(marginMs>0,to+" loop was not queued ahead of the splice");
    }
    if (chapter && process.argv.includes("--verify-effects")) {
      const marks=await p.evaluate(()=>window.trace);
      const expected=cast?[["sky","se01131"]]:[...(!advance?[["logo","se01130"]]:[]),["crowd","se00307"]];
      for (const [name,id] of expected) {
        if (name!=="crowd") {
          const duration=name==="sky"?378778/48:545737/44.1;
          assert(marks[name]+duration<=marks.script,"card sound would extend past the scene handoff");
          if (cast) for (const actor of ["tak001111.png","set001101.png"]) {
            const actorFiles=reqs.filter(r=>!r.sw && r.url.endsWith("/"+actor));
            assert.equal(actorFiles.length,1,actor);
            assert(actorFiles[0].end-zero<marks.script-marks.start,"actor arrived after the card: "+actor);
          }
        }
        await p.waitForFunction(key=>window.chapterAudio[key].some(s=>s.part===undefined),name);
        const track=await p.evaluate(key=>window.chapterAudio[key],name);
        const rows=reqs.filter(r=>!r.sw && r.url.includes("/"+id));
        assert.equal(rows.length,1,name+" network request count");
        assert.match(rows[0].url,/-[a-f0-9]{16}\.bin$/);
        const gaps=track.slice(1).map((s,i)=>Math.abs(s.when-track[i].when-track[i].part));
        console.log(name,"scheduled",track.length,"parts, max gap (ms)",Math.max(0,...gaps)*1000);
        assert(Math.max(0,...gaps)<1e-6,name+" interrupted");
        assert.equal(track.at(-1).loop,name==="crowd");
        assert(Math.abs(track.at(-1).offset+track[0].when-track.at(-1).when)<1e-6);
      }
    }
    if(!chapter && (watch || process.argv.includes("--sound")))
      await p.waitForFunction(()=>window.trace.ambient && window.trace.oneShot);
    if (!chapter && process.argv.includes("--verify-stream")) {
      await p.waitForFunction(()=>Object.values(window.tracks).every(list=>list.some(s=>s.part===undefined)));
      assert.deepEqual([...warm],[],"partial cache missed an expected request");
      const recorded=await p.evaluate(()=>window.tracks);
      if (partialCache) {
        assert.equal(recorded.ambient.length,1,"cached ambience should play as a complete buffer");
        assert(recorded.oneShot.length>1,"cold second cue never streamed");
      }
      for(const [name,id,frames,count] of [["ambient","569",373175,1],["oneShot","568",682666,2]]) {
        const track=recorded[name];
        const rows=reqs.filter(r=>!r.sw && r.url.includes("/se00"+id));
        assert.equal(rows.length,1,name+" transferred more than once");
        assert.match(rows[0].url,/-[a-f0-9]{16}\.bin$/);
        const tail=track.at(-1),length=frames/48000;
        const maxGap=Math.max(0,...track.slice(1).map((s,i)=>Math.abs(s.when-track[i].when-track[i].part)));
        console.log(name,"scheduled",track.length,"parts, max gap (ms)",maxGap*1000,"duration",tail.duration);
        assert(maxGap<1e-6,name+" interrupted");
        assert.equal(tail.loop,count===1);
        assert(Math.abs(tail.duration-length)<1e-6);
        assert(Math.abs(tail.offset+track[0].when-tail.when)<1e-6);
      }
    }
    if(watch && process.argv.includes("--verify-handoff")) {
      const t=await p.evaluate(()=>window.trace);
      assert(t.ambient>=t.ended+950 && t.ambient<t.ended+1500,"ambient not on first cue");
      assert(t.oneShot>=t.ended+2950 && t.oneShot<t.ended+3600,"late second sound");
      assert(t.full<t.ended+1500 && !t.preview,"first shot did not use full scenery");
      for(const stem of ["se00569","se00568","b106010","f0000"]) {
        const rows=reqs.filter(r=>!r.sw && (r.url.includes("/"+stem+".") || r.url.includes("/"+stem+"-")));
        assert.equal(rows.length,1,"missing or duplicate "+stem);
        assert(rows[0].end-zero<t.ended-t.start,stem+" didn't finish before the movie ended");
      }
    }
    assert.deepEqual(await p.evaluate(()=>[window.__wa2.scene,window.__wa2.idx]),chapter?[to,reading?35:cast?11:8]:["1001",firstSong?15:12]);
    await p.waitForTimeout(600);
    for(const key of chapter?[to+".txt",to+".json",plate+".png",...(cast?["tak001111.png","set001101.png"]:[])]:["1001.txt","1001.json","b106010.png","mv010.mp4"]){
      const entries=reqs.filter(r=>!r.sw && !/\/(?:save|entry)-previews\//.test(r.url) &&
        r.url.replace(/\.webp$/,".png").endsWith("/"+key));
      assert.equal(entries.length,1,"expected one player request for "+key);
      assert([200,206].includes(entries[0].status),key);
      if(cast && key.endsWith(".png") && process.argv.includes("--verify-cast")) {
        const before=await p.evaluate(()=>window.trace.script-window.trace.start);
        assert(entries[0].end-zero<before,"late cast or background: "+key);
      }
    }
  } finally {
    console.log(mobile?"touch":"desktop",chapter?from+" → "+to:"title → 1001",await p.evaluate(()=>{
      const {start,...marks}=window.trace;
      const exit=marks.ended??marks.skip;
      return {version:document.querySelector('meta[name="wa2-build"]')?.content,
        network:navigator.connection?.effectiveType,
        ...(marks.songTap && marks.bgmIntro ? {firstSongMs:marks.bgmIntro-marks.songTap} : {}),
        ...(exit && marks.line ? {afterMovieMs:marks.line-exit,
          afterMovieAudio:[marks.ambient,marks.oneShot].map(at=>at?at-exit:null)} : {}),
        ...Object.fromEntries(Object.entries(marks).map(([k,v])=>[k,v-start]))};
    }));
    console.log(reqs.filter(r=>process.argv.includes("--verbose") || (!r.sw &&
      (/100[148]\.|b10|mv010|f0000|catch_IC|tak001111|set001101/.test(r.url) ||
      music.some(({name})=>r.url.endsWith("/"+name)))))
      .map(r=>[r.at-zero,r.sw?"worker":"page",r.status??"-",r.header-r.at,r.end-r.at,r.url].join(" ")).join("\n"));
    await context.close();
  }
}
try{
  for(const chapter of [false,true]) for(const mobile of [false,true]){
      if((cast||verifyLoop||process.argv.includes("--chapter"))&&!chapter || (watch||process.argv.includes("--entry"))&&chapter ||
       process.argv.includes("--desktop")&&mobile || process.argv.includes("--mobile")&&!mobile)continue;
    await run(mobile,chapter);
  }
} finally {await browser.close();await preview?.close()}
