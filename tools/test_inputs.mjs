import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { defaultInputs, INPUT_KEY, isInputPrefs } from "../src/engine/inputPrefs.ts";
import { previewFast } from "./preview_fast.mjs";
import { beforeStop } from "./story_fixture.mjs";

assert(isInputPrefs(defaultInputs));
assert(!isInputPrefs(null));
assert(!isInputPrefs({}));
for (const bad of [{enabled:0}, {unexpected:1}, {keys:null}, {swipe:null},
  {keys:{...defaultInputs.keys,auto:"b"}}, {keys:{...defaultInputs.keys,log:"Escape"}},
  {swipe:{...defaultInputs.swipe,up:"skip"}},{swipe:{...defaultInputs.swipe,other:"none"}}]) {
  assert(!isInputPrefs({...defaultInputs,...bad}));
}

const server = process.env.BASE ? null : await previewFast(0);
const base = process.env.BASE ?? "http://127.0.0.1:" + server.httpServer.address().port + "/";
const browser = await chromium.launch({executablePath:process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium", "/usr/bin/google-chrome",
].find(existsSync)});

// Use Chrome's input pipeline so native scroll cancellation, the delayed
// click after a long press and a real two-contact pinch are all covered.
async function touchGuards() {
  const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
    reducedMotion:"reduce",serviceWorkers:"block"});
  p.setDefaultTimeout(6500);
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  const cdp=await p.context().newCDPSession(p);
  const touch=(type,...touchPoints)=>cdp.send("Input.dispatchTouchEvent",{type:"touch"+type,touchPoints});
  const center=async el=>{
    const r=await el.boundingBox();
    return {x:r.x+r.width/2,y:r.y+r.height/2,id:1};
  };
  const hold=async point=>{
    await touch("Start",point);
    await p.waitForTimeout(730);
    await touch("End");
  };
  const pair=async (first,second)=>{
    await touch("Start",first);
    await touch("Start",first,{...second,id:2});
    await touch("End",first);
    await touch("End");
  };
  const up=async point=>{
    await touch("Start",point);
    for (const dy of [12,30,54,75,90]) await touch("Move",{...point,y:point.y-dy});
    await touch("End");
  };
  const state=()=>p.evaluate(async()=>{
    for(let i=0;i<3;i++) await new Promise(done=>requestAnimationFrame(done));
    return [window.__wa2.scene,window.__wa2.idx,window.__wa2.voicePlays,window.__wa2.choices,
      document.querySelectorAll(".overlay,.hidden-dialogue").length];
  });
  const text=p.locator(".dialogue-body");
  const history=p.locator(".backlog-overlay");
  const blank={x:150,y:132,id:1};
  await p.goto(base+"#scene=2003");
  await p.locator(".dialogue.revealed:not(.scrollable)").waitFor();
  const original=await state();
  const menu=await center(p.getByRole("button",{name:"菜单",exact:true}));
  await p.keyboard.press("F1");
  assert.equal(await p.locator("dialog[open] section h3").first().innerText(),"触摸");
  await p.keyboard.press("F1");
  await up(await center(text));
  await history.waitFor();
  await p.keyboard.press("Escape");
  await history.waitFor({state:"detached"});
  await hold(blank);
  await hold(await center(p.locator(".dialogue-replay")));
  assert.deepEqual(await state(),original);
  await pair(blank,menu);
  await pair(menu,blank);
  assert.deepEqual(await state(),original);

  const fingers=distance=>[{x:195-distance,y:170,id:1},{x:195+distance,y:170,id:2}];
  await touch("Start",...fingers(45));
  for (let dx=50;dx<=140;dx+=10) await touch("Move",...fingers(dx));
  await touch("End");
  await p.waitForFunction(()=>visualViewport.scale>1.1 && document.querySelector(".reading-layer[data-zoomed]"));
  const top=await p.evaluate(()=>visualViewport.offsetTop);
  await up(blank);
  await p.waitForFunction(t=>visualViewport.offsetTop>t+2,top);
  assert.deepEqual(await state(),original);
  await cdp.send("Emulation.setPageScaleFactor",{pageScaleFactor:1});
  await p.waitForFunction(()=>!document.querySelector(".reading-layer[data-zoomed]"));
  await up(blank);
  await history.waitFor();
  await p.keyboard.press("Escape");
  await history.waitFor({state:"detached"});
  await beforeStop(p);
  await p.keyboard.press("Space");
  await p.waitForFunction(()=>window.__wa2.choices===3);
  const choice=p.locator(".story-choices button").nth(1);
  const start=await state();
  await hold(await center(choice));
  await pair(await center(choice),menu);
  assert.deepEqual(await state(),start);
  await choice.tap();
  await p.waitForFunction(()=>window.__wa2.scene==="2501");

  await p.setViewportSize({width:320,height:180});
  await p.evaluate(()=>localStorage.setItem("wa2.settings",JSON.stringify({textSize:150,lineSpacing:150})));
  await p.goto(base+"?touch=landscape#scene=2003");
  await p.locator(".dialogue.scrollable.revealed").waitFor();
  const landscape=await state();
  await up(await center(text));
  await p.waitForFunction(()=>document.querySelector(".dialogue-body").scrollTop>8);
  assert.deepEqual(await state(),landscape);
  assert.deepEqual(errors,[]);
  await p.context().close();
  console.log("Touch guard: text swipe, native scroll, hold, cross-toolbar contact, pinch/pan and explicit choice passed");
}

try {
  const phone = {width:390,height:844};
  const p = await browser.newPage({viewport:phone,hasTouch:true,isMobile:true,reducedMotion:"reduce",serviceWorkers:"block"});
  const session = await p.context().newCDPSession(p);
  const errors = [];
  p.setDefaultTimeout(5000);
  p.on("pageerror",e=>errors.push(e.message));
  await p.route(/\/t?v\d{6}/i, r=>r.abort());
  await p.addInitScript(()=>{
    const pad = window.pad = {connected:true,index:0,mapping:"standard",axes:[0,0],
      buttons:Array.from({length:17},()=>({pressed:false}))};
    Object.defineProperty(navigator,"getGamepads",{value:()=>[pad]});
  });
  async function pad(id) {
    await p.evaluate(async id=>{
      for (const down of [true,false]) {
        window.pad.buttons[id].pressed=down;
        for(let i=0;i<3;i++) await new Promise(r=>requestAnimationFrame(r));
      }
    },id);
  }
  async function swipe(dx,dy,cancel=false) {
    for (const amount of [0,.5,1]) await session.send("Input.dispatchTouchEvent",{
      type:amount?"touchMove":"touchStart",touchPoints:[{x:185+dx*amount,y:135+dy*amount}]
    });
    await session.send("Input.dispatchTouchEvent",{type:cancel?"touchCancel":"touchEnd",touchPoints:[]});
  }
  const button = name=>p.getByRole("button",{name,exact:true}).last();
  const editor = p.locator(".input-scroll");
  const checkbox = editor.getByRole("checkbox");
  const select = name=>editor.getByRole("combobox",{name,exact:true});
  const data = ()=>p.evaluate(key=>JSON.parse(localStorage.getItem(key)),INPUT_KEY);
  const log = p.locator(".backlog-overlay"), menu = p.locator(".menu-overlay");
  const state = ()=>p.evaluate(()=>[window.__wa2.scene,window.__wa2.idx]);
  const press = key=>p.keyboard.press(key);
  const inputPage = async ()=>{
    await button("设定").tap();
    await button("手势与按键").tap();
    await editor.waitFor();
  };
  await p.goto(base);
  await p.evaluate(key=>localStorage.setItem(key,"{malformed"),INPUT_KEY);
  await p.reload();
  await inputPage();
  assert(await checkbox.isChecked());
  assert(await checkbox.evaluate(el=>document.activeElement===el));
  assert.equal(await select("查看历史").inputValue(),"b");
  assert.equal(await select("上滑").inputValue(),"log");
  for(const [width,height] of [[240,320],[320,568],[390,196],[568,220],[844,390],[1280,768]]) {
    await p.setViewportSize({width,height});
    assert(await editor.evaluate(el=>{
      const all=el.parentElement.querySelectorAll("select,input,button");
      return el.scrollWidth<=el.clientWidth+1 && Array.from(all).every(control=>{
        control.scrollIntoView({block:"center"});
        const r=control.getBoundingClientRect();
        return control.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      });
    }),"input controls fit "+width+"x"+height);
  }
  await p.setViewportSize(phone);
  await select("上滑").selectOption("hide");
  await select("下滑").selectOption("log");
  await select("左滑").selectOption("advance");
  await select("右滑").selectOption("menu");
  await select("查看历史").selectOption("h");
  assert.equal(await select("隐藏对白").inputValue(),"b");
  await select("查看历史").selectOption("q");
  await select("隐藏对白").selectOption("w");
  await select("自动阅读").selectOption("z");
  await select("跳过").selectOption("x");
  await select("全屏").selectOption("c");
  await checkbox.uncheck();
  assert(await select("左滑").isDisabled());
  await button("返回设定").tap();
  await p.waitForFunction(()=>document.activeElement.innerText==="手势与按键");
  await button("关闭").tap();
  assert.equal(await p.locator(".title-wrap .hint,.title-wrap .foot").count(),0);
  await button("操作说明").tap();
  const shortcuts=await p.locator(".controls-guide[open] dl dt").allTextContents();
  for(const binding of ["Q","Z / X","W / C"])
    assert(shortcuts.some(text=>text.endsWith(binding)),binding);
  await p.keyboard.press("Escape");
  await p.goto(base+"#scene=2003");
  await p.waitForSelector(".dialogue.revealed");
  const before=await state();
  await swipe(0,-100);
  await swipe(-110,0);
  assert.equal(await p.locator(".hidden-dialogue,.overlay").count(),0);
  assert.deepEqual(await state(),before);
  await press("Escape");
  await inputPage();
  await select("查看历史").focus();
  await press("q");
  assert.equal(await log.count(),0);
  await checkbox.check();
  assert.deepEqual((await data()).swipe,{up:"hide",down:"log",left:"advance",right:"menu"});
  await button("关闭").tap();
  await press("Escape");
  await press("F1");
  const help=await p.locator("dialog[open]").innerText();
  assert.match(help,/右键 \/ 上滚 \/ Q/);
  assert.match(help,/上滑隐藏对白，下滑查看历史，左滑继续阅读，右滑打开菜单/);
  await press("F1");
  await press("b");
  await press("h");
  await p.evaluate(()=>window.dispatchEvent(new KeyboardEvent("keydown",{key:"q",ctrlKey:true})));
  await p.evaluate(()=>window.dispatchEvent(new KeyboardEvent("keydown",{key:"q",isComposing:true})));
  await swipe(0,38);
  await swipe(-80,80);
  await swipe(-90,0,true);
  assert.equal(await p.locator(".hidden-dialogue,.overlay").count(),0);
  assert.deepEqual(await state(),before);
  await swipe(0,-100);
  await p.locator(".hidden-dialogue").waitFor();
  await press("w");
  await swipe(0,100);
  await log.waitFor();
  await press("q");
  await log.waitFor({state:"detached"});
  await pad(2);
  await log.waitFor();
  await pad(1);
  await pad(3);
  await p.locator(".hidden-dialogue").waitFor();
  await pad(0);
  await p.mouse.click(180,120,{button:"right"});
  await log.waitFor();
  await press("q");
  await p.mouse.wheel(0,-100);
  await log.waitFor();
  await press("Escape");
  await swipe(105,0);
  await menu.waitFor();
  await press("Escape");
  await press("x");
  await p.getByText("未读剧情已保护，可在设定中允许跳过",{exact:true}).waitFor();
  assert.equal(await button("跳过").getAttribute("aria-pressed"),"false");
  await press("z");
  assert.equal(await button("自动").getAttribute("aria-pressed"),"true");
  await press("z");
  assert.deepEqual(await state(),before);
  await swipe(-115,0);
  await p.waitForFunction(i=>window.__wa2.idx!==i,before[1]);
  const next=await state();
  await p.waitForTimeout(160);
  assert.deepEqual(await state(),next);
  await beforeStop(p);
  for(let i=0;i<4 && !await p.locator(".story-choices").count();i++) await press("Space");
  await p.locator(".story-choices").waitFor();
  const choice=await state();
  await swipe(-110,0);
  await swipe(0,110);
  assert.deepEqual(await state(),choice);
  assert.equal(await log.count(),0);
  await press("Escape");
  await inputPage();
  await button("重置操作").tap();
  assert.deepEqual(await data(),defaultInputs);
  await p.evaluate(()=>{
    Storage.prototype.setItem = () => { throw new DOMException("Test quota", "QuotaExceededError"); };
  });
  await checkbox.uncheck();
  await p.getByText(/本次修改仅在当前页面生效/).waitFor();
  assert(await select("左滑").isDisabled());
  assert.deepEqual(errors,[]);
  console.log("Input preferences, remapped keys, help, gestures, disabled swipes, gamepad and choice guards passed");
  await touchGuards();
} finally { await browser.close(); await server?.close(); }
