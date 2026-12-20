// Real choice instructions. Each fresh browser context owns only test progress.
import {chromium,firefox,webkit} from "playwright-core";
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {newRoute} from "../src/engine/flow.ts";
import {cursorAt} from "../src/engine/store.ts";

const base=process.env.BASE??"http://localhost:4174/";
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync);
for (const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]) {
  const browser=await engine.launch(engine===chromium?{executablePath:chrome}:undefined);
  try {
    const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,
      reducedMotion:"reduce",serviceWorkers:"block"});
    p.setDefaultTimeout(12000);
    const errors=[];
    p.on("pageerror",e=>errors.push(e.message));
    await p.addInitScript(()=>{
      const pad=window.pad={connected:true,index:0,mapping:"standard",axes:[0,0],
        buttons:Array.from({length:17},()=>({pressed:false}))};
      Object.defineProperty(navigator,"getGamepads",{value:()=>[pad]});
    });
    const press=key=>p.evaluate(async key=>{
      for(const pressed of [true,false]) {
        window.pad.buttons[key].pressed=pressed;
        for(let i=0;i<4;i++) await new Promise(requestAnimationFrame);
      }
    },key);
    const rows=p.locator(".story-choices button");
    const selected=()=>p.locator('.story-choices [data-highlighted="true"]').textContent();
    const auto=()=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
    await p.goto(base+"?title=1",{waitUntil:"domcontentloaded"});
    let serial=0;
    async function open(scene,g={},flags=[],lang="cn",group=0) {
      const ops=JSON.parse(readFileSync("public/data/scenario/"+scene+".json")).ops;
      const idx=ops.flatMap((op,i)=>op.t==="choice"?[i]:[])[group];
      const route=newRoute(flags);
      Object.assign(route.g,g);
      const save={scene,idx,scope:lang==="cn"?"root":"root_jp",label:"",at:"",sprites:{},bg:null,
        filter:null,route,cursor:cursorAt(ops[idx])};
      await p.evaluate(({save,lang})=>{
        localStorage.setItem("wa2.save.auto",JSON.stringify(save));
        localStorage.setItem("wa2.settings",JSON.stringify({lang,textSize:130}));
      },{save,lang});
      await p.goto(base+"?slot=decision"+(++serial),{waitUntil:"domcontentloaded"});
      await p.getByRole("button",{name:/自动档/}).tap();
      await rows.first().waitFor();
      assert.equal(await rows.count(),ops[idx].options.length,scene+" must retain every script row");
      assert(!await rows.evaluateAll(bs=>bs.some(b=>b.offsetHeight<44 || b.scrollWidth>b.clientWidth+1)));
    }
    const disabled=()=>rows.evaluateAll(bs=>bs.map(b=>b.disabled));
    await open("2003");
    assert.deepEqual(await disabled(),[true,false]);
    assert.deepEqual(await rows.locator("span").evaluateAll(rs=>rs.map(s=>s.dataset.prefix)),["１．","２．"]);
    const before=await auto();
    await rows.first().hover();
    const box=await rows.first().boundingBox();
    await p.touchscreen.tap(box.x+box.width/2,box.y+box.height/2);
    await p.mouse.click(box.x+box.width/2,box.y+box.height/2);
    await p.keyboard.press("ArrowUp");
    assert.equal(await selected(),await rows.last().textContent());
    assert.deepEqual(await auto(),before);
    assert(!await p.locator(".story-choices [data-seen]").count());
    await p.keyboard.press("Enter");
    await p.waitForFunction(()=>!!window.__wa2?.line);
    assert.equal((await auto()).route.g[14],2);
    await open("2003",{},[1],"jp");
    assert.deepEqual(await disabled(),[false,false]);
    assert.equal(await rows.last().getAttribute("data-seen"),"true");
    assert.equal(await rows.first().getAttribute("data-seen"),null);
    assert.match(await rows.last().evaluate(b=>getComputedStyle(b,"::before").backgroundImage),/sys_00011\.png/);
    await open("2003",{},[1],"cn",1);
    assert(!await p.locator(".story-choices [data-seen]").count(),"mark leaked to the next prompt");
    await open("2019",{9:3});
    assert.deepEqual(await disabled(),[false,true,false]);
    await press(13);
    assert.equal(await selected(),await rows.last().textContent());
    await press(12);
    assert.equal(await selected(),await rows.first().textContent());
    await p.keyboard.press("ArrowDown");
    assert.equal(await selected(),await rows.last().textContent());
    await p.keyboard.press("ArrowUp");
    assert.equal(await selected(),await rows.first().textContent());
    await press(0);
    await p.waitForFunction(()=>window.__wa2?.scene==="2401" && !!window.__wa2?.line);
    await open("2019",{10:3});
    assert.deepEqual(await disabled(),[true,false,false]);
    assert.equal(await rows.first().getAttribute("data-seen"),"true");
    for(const [width,height] of [[1366,768],[844,390],[320,568]]) {
      await p.setViewportSize({width,height});
      await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
      assert(await rows.evaluateAll(bs=>bs.every(b=>b.scrollWidth<=b.clientWidth+1)));
      if(process.env.SHOTS) await p.screenshot({path:process.env.SHOTS+"/rows-"+width+".png"});
    }
    await rows.nth(1).tap();
    await p.waitForFunction(()=>window.__wa2?.scene==="2501" && !!window.__wa2?.line);
    assert.deepEqual(errors,[]);
    console.log(engine.name(),"locked, unlocked, prior selections, cross-language, mouse, touch, keyboard & gamepad passed");
  } finally {await browser.close();}
}
