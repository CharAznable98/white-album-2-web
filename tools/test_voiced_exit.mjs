// BASE=http://localhost:4174/ node tools/test_voiced_exit.mjs
// Use production media and a fresh profile. Both gates hold actual requests
// before delivery; neither the mixer nor the stage is replaced.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium} from "playwright-core";
import {newRoute} from "../src/engine/flow.ts";

const base=process.env.BASE??"http://localhost:4174/";
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync)});
const full=/\/assets\/bgs\/ic_bak\/b(?:102010|103800)\.(?:webp|png)$/;
const incoming=/\/(?:1008|1010)\.(?:txt|json)$|\/b(?:102010|103800)\.(?:webp|avif|png)$|\/catch_IC\.png$|\/(?:bgm0002[45]\.ogg|se00307[-.])/;

async function exercise(mode) {
  const p=await browser.newPage({serviceWorkers:"block",locale:"zh-CN",
    viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const short=mode==="short",silent=mode==="silent";
  const scene=short?"1009_030":"1007",idx=short?332:silent?4598:4590;
  const blob={scene,idx,scope:"root",route:newRoute(),sprites:{},bg:null,filter:null,at:"",label:""};
  const voice=Promise.withResolvers(),plate=Promise.withResolvers();
  const traffic=[],errors=[],clips=[];
  const advance=()=>p.touchscreen.tap(180,150);
  const revealed=idx=>p.waitForFunction(i=>window.__wa2?.idx===i && document.querySelector(".dialogue.revealed"),idx);
  try {
    p.setDefaultTimeout(9000);
    p.on("pageerror",e=>errors.push(e.message));
    p.on("request",req=>{
      const path=new URL(req.url()).pathname;
      if (incoming.test(path)) traffic.push(path);
    });
    await p.route(/\/audio\/voice\/ic\//,async route=>{
      clips.push(route.request().url());
      await voice.promise;
      if (!p.isClosed()) await route.continue();
    });
    await p.route(url=>full.test(url.pathname),async route=>{
      await plate.promise;
      if (!p.isClosed()) await route.continue();
    });
    await p.addInitScript(({mode,blob,pattern})=>{
      localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
      const link=Object.assign(new EventTarget(),{effectiveType:mode==="2g"?"2g":"3g",
        type:"cellular",rtt:160,saveData:mode==="saver"});
      Object.defineProperty(navigator,"connection",{value:link});
      const image=new RegExp(pattern),trace=window.exitTrace={drops:0,starts:[],draws:0};
      const start=AudioBufferSourceNode.prototype.start;
      let clock,when;
      AudioBufferSourceNode.prototype.start=function(...args) {
        const result=start.apply(this,args);
        if (!clock && window.__wa2Audio?.state().active.some(c=>
          c.key==="voice0" && /\/v0(?:4097|4988)\.ogg$/.test(c.url))) {
          clock=this.context;
          when=Math.max(args[0]??0,clock.currentTime);
          trace.duration=this.buffer.duration;
        }
        return result;
      };
      const proto=HTMLImageElement.prototype;
      const src=Object.getOwnPropertyDescriptor(proto,"src"),remove=proto.removeAttribute;
      Object.defineProperty(proto,"src",{...src,set(value){
        if (image.test(new URL(value,document.baseURI).pathname)) trace.starts.push({
          elapsed:clock ? clock.currentTime-when : -1,idx:window.__wa2.idx,priority:this.fetchPriority});
        return src.set.call(this,value);
      }});
      proto.removeAttribute=function(name){
        if (name==="src" && image.test(new URL(this.src,document.baseURI).pathname)) trace.drops++;
        return remove.call(this,name);
      };
      const draw=CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage=function(source,...args) {
        const result=draw.call(this,source,...args);
        if (source.src && image.test(new URL(source.src).pathname)) trace.draws++;
        return result;
      };
    },{mode,blob,pattern:full.source});
    await p.goto(base);
    await p.getByRole("button",{name:/自动档/}).click();
    await revealed(idx);
    if (silent) {
      await p.waitForTimeout(1800);
      assert.deepEqual(clips,[]);
      assert.deepEqual(traffic,[],"restoring the silent final line started a hint");
      return;
    }
    await advance();
    await p.waitForFunction(i=>window.__wa2?.idx===i && !!window.__wa2.line,short?335:4594);
    await p.waitForTimeout(650);
    assert.equal(clips.length,1,"missing or repeated voice transfer");
    assert.deepEqual(traffic,[],"preload competed with the voice transfer");
    assert.equal(await p.evaluate(()=>window.exitTrace.duration),undefined);
    voice.resolve();
    await p.waitForFunction(()=>window.exitTrace.duration>0);
    const duration=await p.evaluate(()=>window.exitTrace.duration);
    assert(Math.abs(duration-(short?2.523:9.731))<.1,"unexpected voice duration "+duration);
    if (short || mode==="saver" || mode==="2g") {
      await p.waitForTimeout(short?2800:1500);
      assert.deepEqual(traffic,[],mode+" should not predict a chapter");
      return;
    }
    await p.waitForFunction(()=>window.exitTrace.starts.length);
    const [hint]=await p.evaluate(()=>window.exitTrace.starts);
    assert.equal(hint.idx,4594);
    assert.equal(hint.priority,"low");
    assert(hint.elapsed>=.29 && duration-hint.elapsed>=6.99,"unexpected hint time "+hint.elapsed);
    assert.equal(traffic.length,1);
    assert.match(traffic[0],/\/bgs\/ic_bak\/b102010\.webp$/);
    if (mode==="menu" || mode==="optout") {
      if (mode==="menu") {
        await p.keyboard.press("Escape");
        await p.locator(".overlay").first().waitFor();
      } else await p.evaluate(()=>{
        navigator.connection.saveData=true;
        navigator.connection.dispatchEvent(new Event("change"));
      });
      await p.waitForFunction(()=>window.exitTrace.drops>0);
      await p.waitForTimeout(500);
      assert.equal(traffic.length,1,mode+" restarted a cancelled image");
      return;
    }
    if (mode==="ready") {
      const received=p.waitForResponse(r=>full.test(new URL(r.url()).pathname) && r.ok());
      plate.resolve();
      assert.equal(await (await received).finished(),null);
    }
    await p.evaluate(()=>{
      navigator.connection.rtt=280;
      navigator.connection.dispatchEvent(new Event("change"));
    });
    await revealed(4594);
    await advance();
    await revealed(4598);
    assert.equal(traffic.length,1,"scripts, preview or a duplicate plate started while reading");
    await advance();
    await p.waitForFunction(()=>!window.__wa2.line);
    await p.waitForTimeout(250);
    await advance();
    await p.waitForFunction(()=>window.__wa2?.scene==="1008");
    plate.resolve();
    await p.waitForFunction(()=>window.__wa2?.idx===8 && window.__wa2.line && window.exitTrace.draws);
    const trace=await p.evaluate(()=>window.exitTrace);
    assert.equal(trace.drops,0,"RTT change or normal advance cancelled the plate");
    assert.equal(trace.starts.length,1);
    assert.equal(traffic.filter(t=>full.test(t)).length,1);
    if (mode==="ready") assert(!traffic.some(t=>t.includes("-previews/")),"decoded plate requested a preview");
    console.log(mode,"plate queued after",Math.round(hint.elapsed*1000),"ms of voice, one request through 1008");
  } finally {
    voice.resolve();
    plate.resolve();
    await p.close();
    assert.deepEqual(errors,[],mode);
  }
}

try {
  for (const group of [["handoff","ready"],["menu","optout"],["short","silent","2g","saver"]])
    await Promise.all(group.map(exercise));
  console.log("Voiced chapter handoff, cancellation, short voice, silent restore and network opt-outs passed");
} finally { await browser.close(); }
