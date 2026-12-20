// A sentinel page makes "Back leaves the reader" observable. Use browser
// history traversal, rather than dispatching popstate or faking a hardware key.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, webkit } from "playwright-core";
import { previewFast } from "./preview_fast.mjs";
import { newRoute } from "../src/engine/flow.ts";

const server=process.env.BASE?null:await previewFast(0);
const base=(process.env.BASE??server.resolvedUrls.local[0]).replace(/\/?$/,"/");
const previous=base+"prior";
const prior=async p=>{await p.goBack();await p.waitForURL(previous)};
const tap=(p,name)=>p.getByRole("button",{name,exact:true}).tap();
const waitLine=(p,id)=>p.waitForFunction(id=>window.__wa2?.scene===id && !!window.__wa2.line,id);
const waitClear=p=>p.waitForFunction(()=>!history.state?.__wa2Back && !document.querySelector(".overlay, dialog[open]"));
const waitMenu=p=>p.waitForFunction(()=>history.state?.__wa2Back && !!document.querySelector(".menu-overlay"));
const errors=[];
async function page(browser,scene="2003") {
  const p=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:"block",hasTouch:true,
    isMobile:true,reducedMotion:"reduce",locale:"zh-CN"});
  p.setDefaultTimeout(5000);
  p.on("pageerror",e=>errors.push(e.message));
  await p.route(previous,r=>r.fulfill({contentType:"text/html",body:"<main>Prior page</main>"}));
  await p.route(/\.(png|webp|jpe?g|gif)(\?|$)/i,r=>r.fulfill({contentType:"image/svg+xml",body:
    '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="100%" height="100%" fill="#314d68"/></svg>'}));
  await p.goto(previous);
  await p.goto(scene?base+"#scene="+scene:base);
  if(scene) await waitLine(p,scene);
  else await p.getByRole("button",{name:"新游戏",exact:true}).waitFor();
  return p;
}

async function nested(browser) {
  const p=await page(browser);
  const before=await p.evaluate(()=>{
    history.replaceState({...history.state,foreign:12,__wa2Choice:"test"},"");
    return {length:history.length,idx:window.__wa2.idx};
  });
  for(const name of ["菜单","设定","手势与按键"]) await tap(p,name);
  await p.locator(".input-scroll").waitFor();
  await p.setViewportSize({width:844,height:390});
  await p.goBack();
  await p.locator(".settings-scroll").waitFor();
  await p.goBack();
  await p.locator(".settings-panel").waitFor({state:"hidden"});
  await waitMenu(p);
  await p.goBack();
  await waitClear(p);
  assert.deepEqual(await p.evaluate(()=>history.state),{foreign:12,__wa2Choice:"test",__wa2Scene:"2003"});
  assert.equal(await p.evaluate(()=>window.__wa2.idx),before.idx);
  // The wide action strip opens saves directly, whereas the menu nests them.
  await tap(p,"读档");
  await p.locator(".save-overlay").waitFor();
  await p.goBack();
  await waitClear(p);
  await tap(p,"菜单");
  await tap(p,"存档");
  await p.locator(".save-overlay").waitFor();
  await p.goBack();
  await p.locator(".save-overlay").waitFor({state:"hidden"});
  await waitMenu(p);
  await p.goBack();
  await waitClear(p);
  for(let i=0;i<4;i++) {
    await tap(p,"菜单");
    if(i%2) await p.keyboard.press("Escape");
    else await tap(p,"继续");
    await waitClear(p);
  }
  // A synchronous re-open can arrive before the previous history.back()
  // returns. Closing either the wrong menu or leaving an extra entry fails.
  await tap(p,"菜单");
  await p.evaluate(()=>{
    document.querySelector(".menu-overlay .resume").click();
    queueMicrotask(()=>document.querySelector('.topbar [data-tool="menu"]').click());
  });
  await waitMenu(p);
  await p.keyboard.press("F1");
  await p.locator("dialog.controls-guide[open]").waitFor();
  await p.goBack();
  await p.locator("dialog.controls-guide[open]").waitFor({state:"hidden"});
  await waitMenu(p);
  await p.goBack();
  await waitClear(p);
  assert((await p.evaluate(()=>history.length))<=before.length+1);
  // Forward may revisit a dismissed dialog's temporary history entry.
  await p.goForward();
  await waitClear(p);
  await prior(p);
  await p.close();
}

async function refreshed(browser) {
  const p=await page(browser);
  await tap(p,"菜单");
  await tap(p,"设定");
  await p.reload();
  await waitLine(p,"2003");
  await waitClear(p);
  await prior(p);
  await p.close();
}

async function saved(browser) {
  const p=await page(browser,"");
  const blob={scene:"1008",scope:"root",idx:9,route:newRoute(),bg:"b102010",
    sprites:{},filter:null,at:"",label:""};
  await p.evaluate(save=>localStorage.setItem("wa2.save.0",JSON.stringify(save)),blob);
  await tap(p,"读档");
  const row=p.locator('.save-row[data-slot="0"]');
  const more=row.locator(".save-more");
  await more.tap();
  assert.equal(await more.getAttribute("aria-expanded"),"true");
  await row.locator('[data-action="note"]').tap();
  await row.locator("input").waitFor();
  await p.goBack();
  await row.locator("input").waitFor({state:"hidden"});
  await row.locator('[data-action="load"]').tap();
  await waitLine(p,"1008");
  await waitClear(p);
  await p.waitForTimeout(150);
  assert.deepEqual(await p.evaluate(()=>[location.hash,history.state?.__wa2Scene]),["","1008"]);
  assert.equal(await p.evaluate(()=>window.__wa2.idx),9,"an internal hash event restarted the saved scene");
  await prior(p);
  await p.close();
}

async function hashNavigation(browser) {
  const p=await page(browser);
  await p.evaluate(()=>{location.hash="scene=2501"});
  await waitLine(p,"2501");
  await tap(p,"菜单");
  await p.goBack();
  await waitClear(p);
  assert.deepEqual(await p.evaluate(()=>[location.hash,history.state?.__wa2Scene]),["","2501"]);
  await p.goBack();
  await waitLine(p,"2003");
  await p.goForward();
  await waitLine(p,"2501");
  await tap(p,"菜单");
  await tap(p,"回到标题");
  await waitClear(p);
  await p.locator(".title-wrap").waitFor();
  assert.equal(new URL(p.url()).hash,"");
  await p.goBack();
  await waitLine(p,"2003");
  await prior(p);
  await p.close();
}

// First queue the real Back operation, then let a cold slot finish loading,
// then deliver Back. This reproduces the ordering seen under CPU contention
// without relying on either the network or the renderer winning a timer race.
async function pendingLoad(browser) {
  const p=await page(browser);
  const save={scene:"1008",scope:"root",idx:9,route:newRoute(),bg:"b102010",
    sprites:{},filter:null,at:"",label:""};
  let resume;
  const gate=new Promise(resolve=>{resume=resolve;});
  await p.route("**/data/scenario/1008.json",async route=>{await gate;await route.continue()});
  await p.evaluate(blob=>{
    localStorage.setItem("wa2.save.0",JSON.stringify(blob));
    const back=history.back.bind(history);
    history.back=()=>{
      delete history.back;
      window.deliverBack=back;
    };
  },save);
  await tap(p,"菜单");
  await tap(p,"读档");
  await p.locator('.save-row[data-slot="0"] [data-action="load"]').tap();
  await p.waitForFunction(()=>!!window.deliverBack);
  resume();
  await waitLine(p,"1008");
  assert.deepEqual(await p.evaluate(()=>[location.hash,history.state?.__wa2Scene]),["","1008"]);
  await p.evaluate(()=>window.deliverBack());
  await waitClear(p);
  await p.waitForTimeout(120);
  assert.deepEqual(await p.evaluate(()=>[location.hash,window.__wa2.scene,window.__wa2.idx]),
    ["","1008",9]);
  await prior(p);
  await p.close();
}
async function hashDuringMenu(browser) {
  const p=await page(browser);
  await tap(p,"菜单");
  await p.evaluate(()=>{location.hash="scene=2401"});
  await waitLine(p,"2401");
  await waitClear(p);
  await p.goBack();
  await waitLine(p,"2003");
  await waitClear(p);
  await p.goForward();
  await waitLine(p,"2401");
  await p.goBack();
  await waitLine(p,"2003");
  await waitClear(p);
  // Pause only the code's second Forward at the intermediate menu marker.
  // Let a real DOM update and the observer's queued retirement run in that
  // gap. Never let a competing Back silently erase an in-flight Forward.
  for(let round=0;round<3;round++) {
    await p.evaluate(()=>{
      const next=history.forward.bind(history);
      const back=history.back.bind(history);
      window.reversals=0;
      history.back=()=>{ window.reversals++; back(); };
      history.forward=()=>{
        delete history.forward;
        window.continueForward=next;
      };
    });
    await p.goForward();
    await p.waitForFunction(()=>!!window.continueForward);
    const pending=await p.evaluate(async()=>{
      const node=document.createElement("i");
      document.body.append(node);
      node.remove();
      await Promise.resolve(); // mutation observer
      await Promise.resolve(); // queued retirement
      return [location.hash,!!history.state?.__wa2Back,window.reversals];
    });
    assert.deepEqual(pending,["",true,0],"pending Forward must not trigger Back");
    await p.evaluate(()=>{
      delete history.back;
      window.continueForward();
      delete window.continueForward;
    });
    await waitLine(p,"2401");
    await waitClear(p);
    await p.goBack();
    await waitLine(p,"2003");
    await waitClear(p);
  }
  await prior(p);
  await p.close();
}
try {
  for(const engine of [chromium,webkit]) {
    const b=await engine.launch(engine===chromium?{executablePath:process.env.CHROME??[
      "C:/Program Files/Google/Chrome/Application/chrome.exe",
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
      "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)}:{});
    try {
      for(const run of [nested,refreshed,saved,pendingLoad,hashNavigation,hashDuringMenu]) {
        await run(b);
        assert.deepEqual(errors,[]);
        console.log(engine.name(),run.name,"passed");
      }
    } finally {await b.close()}
  }
} finally {await server?.close()}

