import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { chromium, webkit } from "playwright-core";
import { defaultInputs, INPUT_KEY } from "../src/engine/inputPrefs.ts";
import { newRoute } from "../src/engine/flow.ts";
import { beforeStop } from "./story_fixture.mjs";
import { previewFast } from "./preview_fast.mjs";

const server=process.env.BASE ? null : await previewFast(0);
const base=process.env.BASE ?? server.resolvedUrls.local[0];
const chrome=process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync);

async function exercise(browser,mobile) {
  const p=await browser.newPage({isMobile:mobile,hasTouch:mobile,reducedMotion:"reduce",
    serviceWorkers:"block",locale:"zh-CN",viewport:mobile?{width:390,height:844}:{width:1366,height:768}});
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  p.setDefaultTimeout(6500);
  await p.route(/\.(png|gif|webp|jpe?g)(\?|$)/i,r=>r.fulfill({contentType:"image/svg+xml",
    body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="100%" height="100%" fill="#153553"/></svg>'}));
  await p.route("**/assets/audio/**",r=>r.abort());
  // Feed the regular Gamepad API poller. In particular, do not invoke its
  // command handlers directly or let key bindings fall back to defaults.
  await p.addInitScript(({name,prefs})=>{
    const pad=window.pad={connected:true,index:0,mapping:"standard",axes:[0,0],
      buttons:Array.from({length:17},()=>({pressed:false}))};
    Object.defineProperty(navigator,"getGamepads",{value:()=>[pad]});
    localStorage.setItem(name,JSON.stringify(prefs));
  },{name:INPUT_KEY,prefs:{...defaultInputs,keys:{...defaultInputs.keys,auto:"z",log:"j"}}});
  const input=(buttons=[],axes=[0,0])=>p.evaluate(async ([buttons,axes])=>{
    window.pad.buttons.forEach((button,i)=>button.pressed=buttons.includes(i));
    window.pad.axes=axes;
    for(let i=0;i<3;i++) await new Promise(done=>requestAnimationFrame(done));
  },[buttons,axes]);
  const pad=async id=>{await input([id]);await input();};
  const cursor=()=>p.evaluate(()=>window.__wa2.idx);
  const at=i=>p.waitForFunction(i=>window.__wa2.idx===i && !!document.querySelector(".dialogue.revealed"),i);
  const auto=p.locator(".topbar [data-tool=auto]");
  const log=p.locator(".backlog-overlay");
  const clear=()=>p.waitForFunction(()=>!history.state?.__wa2Back && !document.querySelector(".overlay"));
  await p.goto(base+"#scene=2003");
  await p.locator(".dialogue.revealed").waitFor();
  await input();
  await at(15);
  await p.keyboard.down("ArrowDown");
  await at(18);
  await p.keyboard.down("ArrowDown");
  await p.keyboard.up("ArrowDown");
  await p.keyboard.press("Shift+ArrowDown");
  await input([], [0,.9]);
  await input();
  await input([6,7]);
  await input([7]);
  await input();
  assert.equal(await cursor(),18,"repeat, stick drift or chord advanced text");
  await input([13]);
  await at(21);
  await input([13]);
  assert.equal(await cursor(),21);
  await input();
  await pad(6);
  await at(18);
  await pad(7);
  await at(21);
  await pad(4);
  assert.equal(await auto.getAttribute("aria-pressed"),"true");
  await pad(13);
  assert.equal(await auto.getAttribute("aria-pressed"),"false");
  assert.equal(await cursor(),21,"stopping auto advanced text");
  await p.keyboard.press("ArrowUp");
  await log.waitFor();
  await p.keyboard.press("Control+f");
  await log.locator("input[type=search]").waitFor();
  for (const k of [4,6,7]) await pad(k);
  assert(await log.locator("input[type=search]").evaluate(el=>el===document.activeElement));
  assert.equal(await cursor(),21);
  await pad(1);
  await clear();
  await pad(12);
  await log.waitFor();
  await p.keyboard.press("Escape");
  await clear();
  await pad(3);
  await p.locator(".hidden-dialogue").waitFor();
  await p.keyboard.press("ArrowUp");
  for (const k of [4,6,7,12,13]) await pad(k);
  assert.equal(await cursor(),21);
  assert.equal(await log.count(),0);
  assert.equal(await auto.getAttribute("aria-pressed"),"false");
  await pad(0);
  await p.keyboard.press("ArrowRight");
  await at(24);
  await p.keyboard.press("PageUp");
  await at(21);

  // Crossing from a line to a route prompt must consume exactly one input.
  await beforeStop(p);
  await p.locator(".dialogue.revealed").waitFor();
  await input([13]);
  const choices=p.locator(".story-choices button");
  await choices.first().waitFor();
  await input([13]);
  assert.equal(await choices.first().getAttribute("data-highlighted"),"true");
  await input();
  await pad(7);
  await pad(4);
  assert.equal(await choices.count(),3);
  // At first the keyboard focus is still on the page. A second reading
  // arrow at the prompt must not commit a route or overwrite its save.
  const checkpoint=()=>p.evaluate(()=>localStorage.getItem("wa2.save.auto"));
  const decision=await checkpoint();
  assert.equal(JSON.parse(decision).cursor.kind,"choice");
  assert(!await p.locator(".story-choices :focus").count());
  await p.keyboard.down("ArrowRight");
  await p.keyboard.down("ArrowRight");
  await p.keyboard.up("ArrowRight");
  await input();
  assert.equal(await choices.count(),3,"Reading arrow committed a branch");
  assert(await choices.nth(1).evaluate(el=>el===document.activeElement));
  assert.equal(await choices.nth(1).getAttribute("data-highlighted"),"true");
  await p.keyboard.press("ArrowLeft");
  assert(await choices.first().evaluate(el=>el===document.activeElement));
  assert.equal(await checkpoint(),decision);
  await p.keyboard.press("ArrowDown");
  assert.equal(await choices.nth(1).getAttribute("data-highlighted"),"true");
  await pad(12);
  assert.equal(await choices.first().getAttribute("data-highlighted"),"true");
  assert.equal(await log.count(),0);
  await pad(13);
  await pad(0);
  await p.waitForFunction(()=>window.__wa2.scene==="2501" && !!window.__wa2.line);

  // Reuse the reader's real paging and save offsets in a multi-screen novel.
  const scene="5000",token=14;
  const idx=JSON.parse(readFileSync("public/data/scenario/5000.json","utf8")).ops
    .findIndex(op=>op.t==="line" && op.token===token);
  const blob={scene,idx,scope:"root",cursor:{kind:"line",token},route:newRoute(),
    sprites:{},bg:null,filter:null,at:"",label:""};
  await p.evaluate(blob=>{
    localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
    localStorage.setItem("wa2.settings",JSON.stringify({textSize:150,lineSpacing:150}));
  },blob);
  await p.setViewportSize({width:320,height:568});
  await p.goto(base+"?directional=novel");
  await p.getByRole("button",{name:/自动档/}).click();
  const body=p.locator(".novel-page .dialogue.revealed .dialogue-body");
  await body.waitFor();
  const position=()=>body.evaluate(el=>[el.scrollTop,JSON.parse(localStorage.getItem("wa2.save.auto")).readOffset??0]);
  await input();
  assert.deepEqual(await position(),[0,0]);
  await pad(7);
  const second=await position();
  assert(second.every(n=>n>0));
  await pad(6);
  assert.deepEqual(await position(),[0,0]);
  await p.keyboard.press("ArrowDown");
  await input();
  assert.deepEqual(await position(),second);
  assert.equal(await cursor(),idx);
  assert.deepEqual(errors,[]);
  console.log(browser.browserType().name(),"directional reading, held inputs, modals, branch and novel offsets passed");
}

try {
  for(const engine of [chromium,webkit]) {
    const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
    try { await exercise(browser,engine===webkit); }
    finally { await browser.close(); }
  }
} finally { await server?.close(); }
