// Regression tests for switching scripts without bypassing authored waits.
// Use a separate context and the normal presentation clock, not reduced motion.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { newRoute } from "../src/engine/flow.ts";
import { cleanText } from "../src/engine/text.ts";
import { exportSave, importSave } from "../src/engine/store.ts";
import { previewFast } from "./preview_fast.mjs";

const server = process.env.BASE ? null : await previewFast(0);
const base = process.env.BASE ?? "http://127.0.0.1:"+server.httpServer.address().port+"/";
const browser = await chromium.launch({executablePath:process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/usr/bin/chromium",
].find(existsSync)});
const read = file => readFileSync(new URL("../public/"+file,import.meta.url),"utf8");
const scenes = ["1008","2003","2019","2501"];
const programs = new Map(scenes.map(id=>[id, JSON.parse(read("data/scenario/"+id+".json"))]));
const scripts = new Map();
for (const scene of scenes) for (const scope of ["root","root_jp"]) {
  const path="data/scripts/"+scope+"/"+scene+".txt";
  scripts.set(path,read(path).split(","));
}
const tokenText = (scope,scene,token)=>cleanText(scripts.get("data/scripts/"+scope+"/"+scene+".txt")[token]);
const route = newRoute([0,1,4]);
route.g[8]=route.g[9]=route.g[10]=3;

try {
  const p = await browser.newPage({
    viewport:{width:1280,height:800}, reducedMotion:"no-preference", serviceWorkers:"block", hasTouch:true,
  });
  p.setDefaultTimeout(9000);
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await p.route(/\/t?v\d{6}/i,r=>r.abort());
  const button = name=>p.getByRole("button",{name,exact:true});
  const menu = p.locator(".menu-overlay");
  const save = ()=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
  const key = name=>p.keyboard.press(name);
  const controls = async()=>{ await button("菜单").tap(); await button("设定").tap(); };
  const resume = async()=>{ await button("关闭").tap(); await button("继续").tap(); };
  const flags = ()=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.flags")));
  const options = p.locator(".story-choices button");
  const at = async (scene,token,scope)=>{
    await p.waitForFunction(([scene,token,scope])=>{
      const s=JSON.parse(localStorage.getItem("wa2.save.auto"));
      return window.__wa2?.scene===scene && s?.version===1 && s.scene===scene &&
        s.cursor.token===token && s.scope===scope && s.idx===window.__wa2.idx;
    },[scene,token,scope]);
    const s=await save();
    assert.equal(await p.locator("html").getAttribute("lang"),scope==="root"?"zh-CN":"ja");
    if (s.cursor.kind==="line") {
      const text=tokenText(scope,scene,token);
      assert.equal(s.label,text.slice(0,48));
      assert.equal(await p.locator(".dialogue-body").textContent(),text);
      assert.deepEqual(await p.locator(".dialogue-speaker").allTextContents(),
        s.speaker ? [tokenText(scope,scene,s.speaker)] : []);
    }
    // The normal import verifier checks every persisted rewind point against
    // its own source language, including selections made before a switch.
    await importSave(exportSave(s),scenes,programs,scripts);
    return s;
  };
  const seed = async(scene,token,extra={})=>{
    const idx=programs.get(scene).ops.findIndex(o=>o.t==="line"?o.token===token:o.options?.[0].token===token);
    assert(idx>=0);
    const blob={scene,scope:"root",idx,route,sprites:{},bg:null,filter:null,at:"",label:"",...extra};
    await p.evaluate(blob=>{
      localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
      localStorage.setItem("wa2.flags",JSON.stringify(blob.route.flags));
      localStorage.setItem("wa2.settings",JSON.stringify({lang:"cn",textSpeed:48}));
    },blob);
    await p.goto(base+"?motion="+scene+"-"+token);
    await p.getByRole("button",{name:/自动档/}).tap();
    return at(scene,token,"root");
  };
  const translated = async (stop,scope)=>{
    await button(scope==="root"?"中文":"日本語").tap();
    const s=await at(stop.scene,stop.cursor.token,scope);
    for (const field of ["idx","cursor","speaker","route","history"]) assert.deepEqual(s[field],stop[field],field);
    assert.equal(s.sound?.voice0?.url,stop.sound?.voice0?.url);
    return s;
  };
  await p.goto(base);

  // The client keeps the first row dimmed. Enter must select original ID 2.
  const locked=await seed("2003",245,{route:newRoute()});
  assert.deepEqual(await options.allTextContents(),["这家伙，难对付啊","和她在一起总觉得很舒服"]);
  assert.deepEqual(await options.evaluateAll(bs=>bs.map(b=>b.disabled)),[true,false]);
  await controls();
  await translated(locked,"root_jp");
  assert.deepEqual(await options.evaluateAll(bs=>bs.map(b=>b.disabled)),[true,false]);
  await translated(locked,"root");
  await resume();
  await key("Enter");
  await p.waitForFunction(()=>JSON.parse(localStorage.getItem("wa2.save.auto"))?.route?.g[14]===2);
  assert.equal((await save()).route.g[9],1);
  assert.deepEqual(await flags(),[]);

  // A real speaker whose CN and JP names differ. Changing language must
  // replace the current line, never append another copy of it.
  const shop=await seed("2019",5,{speaker:4});
  await controls();
  await translated(shop,"root_jp");
  assert.equal(await p.locator(".dialogue-speaker").textContent(),"店員");
  await translated(shop,"root");
  assert.equal(await p.locator(".dialogue-speaker").textContent(),"店员");
  await resume();
  await p.locator(".dialogue.revealed").waitFor();
  await key("Space");
  const next=await at("2019",7,"root");
  assert.equal(next.history.length,1);
  assert.equal(next.history[0].speaker,"店员");
  assert(next.sound.voice0.url.endsWith("/v05317.ogg"));
  await controls();
  await translated(next,"root_jp");
  await p.reload();
  const resumed=await at("2019",7,"root_jp");
  assert.deepEqual(resumed.history,next.history);
  assert.deepEqual(resumed.route,route);
  assert.equal(resumed.sound.voice0.url,next.sound.voice0.url);

  // Hold the translated response after a music-synchronized wait. No stale
  // line may appear in history, on screen or in autosave while it loads.
  const synced=await seed("1008",402,{clockMs:0});
  await p.locator(".dialogue.revealed").waitFor();
  await key("Space");
  await p.waitForFunction(i=>window.__wa2.idx>i,synced.idx);
  await controls();
  await button("日本語").tap();
  await button("关闭").tap();
  await button("存档").tap();
  await menu.getByRole("button",{name:"存",exact:true}).first().tap();
  assert.equal(await p.evaluate(()=>localStorage.getItem("wa2.save.0")),null);
  assert.deepEqual(await save(),synced);
  await button("关闭").tap();
  await button("继续").tap();
  const path="**/scripts/root_jp/1008.txt";
  const {promise,resolve}=Promise.withResolvers();
  await p.route(path,async request=>{await promise; await request.continue();},{times:1});
  try {
    const request=p.waitForRequest(path);
    await key("Space");
    await request;
    assert.deepEqual(await save(),synced);
    assert(!(await p.locator(".stage").textContent()).includes("排山倒海"));
  } finally { resolve(); }
  const afterWait=await at("1008",403,"root_jp");
  assert(afterWait.clockMs>=12850);
  assert.deepEqual(afterWait.history.map(h=>h.text),[tokenText("root","1008",402)]);
  assert.deepEqual(afterWait.route,route);
  await p.reload();
  const reloaded=await at("1008",403,"root_jp");
  assert(reloaded.clockMs>=afterWait.clockMs);
  assert.deepEqual(reloaded.history,afterWait.history);

  // Restoring an active choice can default to the first option. Once the
  // player highlights another entry, switching languages must retain it.
  await seed("2019",1496);
  await p.locator(".dialogue.revealed").waitFor();
  await key("Space");
  const decision=await at("2019",1497,"root");
  assert.equal(decision.cursor.kind,"choice");
  await p.reload();
  await at("2019",1497,"root");
  const cn=["给千晶打电话","去编辑部露面","那种事情，怎么能够去考虑"];
  const jp=["千晶に電話する","編集部に顔を出す","そんなこと、思っていいわけがない"];
  assert.deepEqual(await options.allTextContents(),cn);
  await key("ArrowDown");
  await controls();
  for (const scope of ["root_jp","root","root_jp"]) {
    await translated(decision,scope);
    assert.deepEqual(await options.allTextContents(),scope==="root"?cn:jp);
    assert.equal(await options.nth(1).getAttribute("data-highlighted"),"true");
  }
  await resume();
  await key("Enter");
  await options.first().waitFor({state:"detached"});
  await controls();
  await button("中文").tap();
  const previous=await save();
  assert.equal(previous.cursor.kind,"choice");
  assert.equal(previous.scope,"root_jp");
  await resume();
  await key("Space");
  const chosen=await at("2501",5,"root");
  assert.equal(chosen.route.trail.value,2);
  assert.deepEqual(chosen.route.flags,route.flags);
  assert.deepEqual(chosen.history.map(l=>l.text),[tokenText("root","2019",1496),"▶ "+jp[1]]);
  await p.reload();
  assert.deepEqual((await at("2501",5,"root")).history,chosen.history);
  await button("阅读历史").tap();
  assert.equal(await p.locator(".history-line").count(),3);
  await button("重选").tap();
  const replay=await at("2019",1497,"root");
  assert.deepEqual(replay.history,decision.history);
  assert.deepEqual(replay.route,decision.route);
  assert.deepEqual(await options.allTextContents(),cn);
  // The private history entry must describe a recoverable stop. A refresh during the target
  // scene's opening fade used to reset all counters and erase prior history.
  await button(cn[1]).tap();
  await options.first().waitFor({state:"detached"});
  await key("Space");
  await p.waitForFunction(()=>window.__wa2?.scene==="2501" && !window.__wa2.line);
  assert.deepEqual(await p.evaluate(()=>[location.hash,history.state?.__wa2Scene]),["","2019"]);
  assert.deepEqual(await save(),replay);
  await p.reload();
  // The pending decision is replayed once. Speed up its authored wait, but
  // never submit the selection again or advance the destination's first line.
  await p.waitForFunction(idx=>window.__wa2?.scene==="2019" && window.__wa2.idx>idx &&
    !window.__wa2.choices && !window.__wa2.line,replay.idx);
  assert.deepEqual(await save(),replay);
  await key("Space");
  const completed=await at("2501",5,"root");
  assert.deepEqual(await p.evaluate(()=>[location.hash,history.state?.__wa2Scene]),["","2501"]);
  assert.deepEqual(completed.route,chosen.route);
  assert.deepEqual(completed.history.map(l=>l.text),[tokenText("root","2019",1496),"▶ "+cn[1]]);
  assert.equal(completed.history.filter(l=>l.stop?.cursor.kind==="choice").length,1);
  await key("PageUp");
  const interrupted=await at("2019",1497,"root");
  assert.deepEqual(interrupted.history,decision.history);
  assert.deepEqual(interrupted.route,decision.route);
  assert.deepEqual(await options.allTextContents(),cn);
  assert.deepEqual(await p.evaluate(()=>[location.hash,history.state?.__wa2Scene]),["","2019"]);
  assert.deepEqual(await flags(),route.flags);
  assert.deepEqual(errors,[]);
  console.log("CN/JP speaker, locked option IDs, waits, delayed translation, selection highlight, reload and rewind passed");
} finally { await browser.close(); await server?.close(); }
