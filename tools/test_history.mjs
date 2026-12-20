// Reading history: existing story data, real audio completion and modal input.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, firefox } from "playwright-core";
import { previewFast } from "./preview_fast.mjs";
import { beforeStop } from "./story_fixture.mjs";

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const options={reducedMotion:"reduce",serviceWorkers:"block",hasTouch:true,locale:"zh-CN"};
const errors=[];
const sizes=[[196,422],[240,320],[320,160],[390,196],[320,568],[390,844],[844,390],[768,1024],[1440,900]];
const save=p=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
const key=(p,k)=>p.keyboard.press(k);
const button=(p,name)=>p.getByRole("button",{name,exact:true}).last();
const focused=el=>el.evaluate(e=>e===document.activeElement);
const state=p=>p.evaluate(()=>[window.__wa2.scene,window.__wa2.idx]);
async function start(p,n) {
  p.setDefaultTimeout(9000);
  p.on("pageerror",e=>errors.push(e.message));
  await p.goto(base);
  await p.evaluate(()=>localStorage.setItem("wa2.settings",JSON.stringify({
    textSize:150,lineSpacing:150,fontFamily:"serif",
  })));
  await p.goto(base+"?test-history#scene=2003");
  await p.waitForSelector(".dialogue.revealed");
  for(let i=0;i<n;i++) await key(p,"Space");
  assert.equal((await save(p)).history.length,n);
}

async function layout(p) {
  const panel=p.locator(".history-panel");
  for (const [width,height] of sizes) {
    await p.setViewportSize({width,height});
    await panel.locator(".history-body,.backlog").evaluateAll(els=>els.forEach(el=>el.scrollTop=0));
    // Let resize and scroll observers switch between pinned tools and the
    // offscreen search shortcut before deciding which controls to exercise.
    await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    const options=panel.locator(".history-options");
    const compact=await options.isVisible();
    assert(await panel.locator(".history-line p").first().evaluate(p=>
      p.getBoundingClientRect().top<innerHeight-36),"No initial history line "+width+"x"+height);
    if (compact) await options.tap();
    const issues=await panel.evaluate(async root=>{
      await new Promise(done=>requestAnimationFrame(done));
      const issues=[];
      for(const box of [root,...root.querySelectorAll(".history-body,.history-tools,.backlog")]) {
        if (box.scrollWidth>box.clientWidth+1 || box.clientHeight<44) {
          issues.push([box.className,box.clientHeight,box.scrollWidth-box.clientWidth]);
        }
      }
      for(const target of root.querySelectorAll("button:enabled,input,select,p.replay")) {
        if (!target.getClientRects().length) continue;
        target.scrollIntoView({block:"center",inline:"nearest"});
        const r=target.getBoundingClientRect();
        const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        if (!target.contains(hit) || r.left<-.5 || r.right>innerWidth+.5 || r.width<43.5 || r.height<43.5)
          issues.push([target.tagName,r.x,r.y,r.width,r.height,hit?.className]);
      }
      return issues;
    });
    assert.deepEqual(issues,[],width+"x"+height);
    if (compact) await options.tap();
  }
}

async function interactive(browser) {
  const p=await browser.newPage(options);
  await p.addInitScript(()=>{
    const pad=window.testPad={connected:true,index:0,mapping:"standard",axes:[0,0],
      buttons:Array.from({length:17},()=>({pressed:false}))};
    Object.defineProperty(navigator,"getGamepads",{value:()=>[pad]});
  });
  const pad=i=>p.evaluate(async i=>{
    for(const pressed of [true,false]) {
      window.testPad.buttons[i].pressed=pressed;
      for(let j=0;j<3;j++) await new Promise(done=>requestAnimationFrame(done));
    }
  },i);
  await start(p,15);
  const original=await save(p);
  const first=original.history[0], second=original.history[1];
  // Reload to get a mix of compacted text-only and complete rewind points.
  await p.reload();
  await p.waitForSelector(".dialogue.revealed");
  const initial=await state(p);
  const dialog=p.locator(".backlog-overlay");
  const rows=dialog.locator(".history-line");
  const search=dialog.getByRole("searchbox");
  const filter=dialog.getByRole("combobox");
  await button(p,"菜单").tap();
  await button(p,"存档").tap();
  await p.locator('[data-slot="0"]').getByRole("button",{name:"存",exact:true}).tap();
  await p.locator(".toast").waitFor();
  await button(p,"关闭").tap();
  await button(p,"历史").tap();
  await dialog.waitFor();
  assert.equal(await p.locator(".toast").count(),0,"save notification covers the history header");
  await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  assert(await focused(button(p,"关闭")));
  assert.equal(await rows.count(),16);
  assert.equal(await rows.first().getAttribute("aria-current"),"true");
  assert.equal(await rows.last().locator(".rewind").count(),0);
  assert(await rows.last().locator("p").evaluate(e=>parseFloat(getComputedStyle(e).fontSize)>=25));
  await layout(p);
  await key(p,"Control+f");
  assert(await focused(search));
  await p.keyboard.type("bb");
  assert.equal(await rows.count(),0);
  await button(p,"清除筛选").click();
  assert(await focused(search));
  await search.fill(first.speaker+" "+first.text);
  assert.equal(await rows.count(),1);
  await key(p,"Enter");
  assert(await focused(rows.first().locator("p")));
  await key(p,"Enter");
  await p.waitForFunction(v=>window.__wa2.voice===v && window.__wa2.audioState.active.some(
    c=>c.key==="voice0" && c.url===v && c.scheduled>0),first.voice);
  await key(p,"Space");
  assert.equal(await dialog.locator("[data-playing]").count(),0);
  await key(p,"/");
  await search.fill("");
  await filter.selectOption({label:first.speaker});
  assert.equal(await rows.count(),16);
  await filter.selectOption("rewind");
  const restorable=original.history.filter(h=>h.stop).length+1;
  assert.equal(await rows.count(),restorable);
  await filter.selectOption("voice");
  await button(p,"正序阅读").tap();
  assert((await rows.first().innerText()).includes(first.text));
  await key(p,"End");
  assert(await focused(rows.last().locator("p")));
  await key(p,"Home");
  assert(await focused(rows.first().locator("p")));
  await button(p,"连续重听").tap();
  await p.waitForFunction(v=>window.__wa2.voice===v,first.voice);
  await p.waitForFunction(v=>window.__wa2.voice===v,second.voice,{timeout:20000});
  assert.equal(await rows.nth(1).getAttribute("data-playing"),"true");
  await button(p,"停止连播").tap();
  await p.waitForFunction(()=>!window.__wa2.audioState.active.some(c=>c.key==="voice0"));
  await button(p,"连续重听").tap();
  await search.fill(first.text);
  assert.equal(await dialog.locator("[data-playing]").count(),0);
  await button(p,"连续重听").tap();
  await key(p,"Escape");
  await dialog.waitFor({state:"detached"});
  assert(!await p.evaluate(()=>window.__wa2.audioState.active.some(c=>c.key==="voice0")));
  assert.deepEqual(await state(p),initial);
  await pad(2);
  await dialog.waitFor();
  await pad(13);
  assert(await focused(search));
  await pad(13);
  assert(await focused(filter));
  await pad(15);
  assert.equal(await filter.inputValue(),"rewind");
  await pad(13);
  await pad(0);
  assert((await rows.first().innerText()).includes(original.history.find(h=>h.stop).text));
  await pad(1);
  await dialog.waitFor({state:"detached"});
  assert.deepEqual(await state(p),initial);
  await key(p,"b");
  const prior=original.history.at(-3);
  await search.fill(prior.text);
  await rows.first().locator(".rewind").tap();
  await p.waitForFunction(idx=>window.__wa2.idx===idx,prior.stop.idx);
  assert.deepEqual((await save(p)).route,prior.stop.route);
  await beforeStop(p);
  await key(p,"Space");
  await p.locator(".story-choices button").first().tap();
  await p.waitForFunction(()=>window.__wa2?.line);
  await key(p,"b");
  await filter.selectOption("choice");
  assert.equal(await rows.count(),1);
  await button(p,"重选").tap();
  await p.waitForFunction(()=>window.__wa2?.choices===3);
  console.log("History search, ordering, replay, cancellation, controller and both rewinds passed");
}

try {
  const chrome=await chromium.launch({executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/google-chrome","/usr/bin/chromium",
  ].find(existsSync)});
  try { await interactive(chrome); } finally { await chrome.close(); }
  const ff=await firefox.launch({firefoxUserPrefs:{
    "font.minimum-size.zh-CN":26,"font.minimum-size.x-western":26,
    "font.size.variable.zh-CN":28,"font.size.variable.x-western":28,
  }});
  try {
    const p=await ff.newPage(options);
    await start(p,4);
    await key(p,"b");
    await layout(p);
    console.log("History hit testing in Chrome and enlarged Firefox passed",sizes.length,"sizes");
  } finally { await ff.close(); }
  assert.deepEqual(errors,[]);
} finally { await server?.close(); }
