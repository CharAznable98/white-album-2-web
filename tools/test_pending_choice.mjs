// Real script decisions and browser navigation, with a failed target
// chapter and an interrupted wait. Never touch the developer's profile.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync,readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { beforeStop } from "./story_fixture.mjs";
import { previewFast } from "./preview_fast.mjs";

const server=await previewFast(0);
const home="http://127.0.0.1:"+server.httpServer.address().port+"/";
let unavailable=true;
server.middlewares.stack.unshift({route:"",handle:(req,res,next)=>{
  if (unavailable && req.url.includes("/scenario/2401.json")) {
    res.writeHead(503,{"Cache-Control":"no-store"}).end();
  } else next();
}});
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync)});
const receipt="wa2.pending-choice.v1";
const errors=[];
const read=(p,key="wa2.save.auto")=>p.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
const marker=p=>p.evaluate(key=>[!!history.state?.__wa2Choice,!!sessionStorage.getItem(key),
  history.state?.unrelated],receipt);
const button=(p,name)=>p.getByRole("button",{name,exact:true}).first();
const choose=(p,n)=>p.locator(".story-choices button").nth(n-1).click();
const choices=p=>p.waitForFunction(()=>window.__wa2?.choices===3);
const landed=(p,id)=>p.waitForFunction(id=>window.__wa2?.scene===id && !!window.__wa2.line,id);
const fail=p=>button(p,"重试载入").waitFor();
async function branch(scene="2019",choice=0,serviceWorkers="allow") {
  const context=await browser.newContext({reducedMotion:"reduce",serviceWorkers});
  const p=await context.newPage();
  p.setDefaultTimeout(8500);
  p.on("pageerror",e=>errors.push(e.message));
  await p.goto(home);
  await beforeStop(p,scene,choice);
  await p.keyboard.press("Space");
  await p.waitForFunction(()=>window.__wa2?.choices>0);
  await p.evaluate(()=>{
    history.replaceState({...history.state,unrelated:42},"");
    localStorage.setItem("wa2.save.0",localStorage.getItem("wa2.save.auto"));
  });
  return p;
}
function oneSelection(save,value) {
  assert.equal(save.route.trail.value,value);
  assert.equal(save.history.filter(h=>h.text.startsWith("▶ ")).length,1);
  assert.equal(save.history.filter(h=>h.stop?.cursor.kind==="choice").length,1);
}
try {
  const failed=await branch();
  const before=await read(failed);
  await choose(failed,1);
  await fail(failed);
  assert.deepEqual(await marker(failed),[true,true,42]);
  const journey=await read(failed,"wa2.journey.v1");
  assert.equal(journey.at(-1).picked.length,1);
  for(let i=0;i<2;i++) {
    assert.deepEqual(await read(failed),before);
    await failed.reload();
    await fail(failed);
    assert.deepEqual(await read(failed,"wa2.journey.v1"),journey);
    assert.deepEqual(await read(failed),before);
  }
  unavailable=false;
  await button(failed,"重试载入").click();
  await landed(failed,"2401");
  const result=await read(failed);
  oneSelection(result,1);
  assert.equal(result.route.trail.id,journey.at(-1).id);
  assert.deepEqual(await marker(failed),[false,false,42]);
  assert((await read(failed,"wa2.checkpoints")).some(s=>s.at===before.at));
  await failed.reload();
  await landed(failed,"2401");
  oneSelection(await read(failed),1);
  await failed.keyboard.press("PageUp");
  await choices(failed);
  await choose(failed,3);
  await landed(failed,"2019");
  oneSelection(await read(failed),3);
  await button(failed,"读档").click();
  await button(failed,"读").click();
  await choices(failed);
  assert.deepEqual(await marker(failed),[false,false,42]);
  await failed.context().close();
  console.log("Repeated 503, reload, retry, one history entry, PageUp reselection and manual restore passed");

  const waiting=await branch();
  const chosenText=await waiting.locator(".story-choices button").nth(1).textContent();
  await waiting.emulateMedia({reducedMotion:"no-preference"});
  await waiting.waitForTimeout(80);
  await choose(waiting,2);
  await waiting.waitForFunction(()=>window.__wa2?.scene==="2019" && window.__wa2.idx>2762 && !window.__wa2.choices);
  assert.equal((await read(waiting)).cursor.kind,"choice");
  assert.deepEqual(await marker(waiting),[true,true,42]);
  // Simulate a shared URL with a copy of the opener's sessionStorage.
  const shared=await waiting.context().newPage();
  const copied=await waiting.evaluate(()=>Object.entries(sessionStorage));
  await shared.addInitScript(items=>{for(const [k,v] of items) sessionStorage.setItem(k,v);},copied);
  await shared.goto(waiting.url());
  await shared.locator(".title-wrap").waitFor();
  assert.equal(new URL(waiting.url()).hash,"");
  assert.equal(await shared.evaluate(()=>history.state?.__wa2Scene),undefined);
  await shared.goto(home+"#scene=2019");
  await landed(shared,"2019");
  assert.equal(await shared.evaluate(()=>window.__wa2.startIdx),0);
  assert.equal((await read(shared)).route.trail,undefined);
  await shared.close();
  // The second tab has changed the shared automatic slot. This tab must
  // still recover its own selection after the visible scripted wait.
  await waiting.evaluate(()=>localStorage.setItem("wa2.settings",JSON.stringify({lang:"jp"})));
  await waiting.emulateMedia({reducedMotion:"reduce"});
  await waiting.reload();
  await landed(waiting,"2501");
  const translated=await read(waiting);
  oneSelection(translated,2);
  assert.equal(translated.scope,"root_jp");
  assert.equal(translated.history.at(-1).stop.scope,"root");
  assert.equal(translated.history.at(-1).text,"▶ "+chosenText);
  assert.deepEqual(await marker(waiting),[false,false,42]);
  await waiting.context().close();
  console.log("Interrupted wait, selection language and same-address tab isolation passed");

  const opening=await branch();
  await opening.emulateMedia({reducedMotion:"no-preference"});
  await opening.waitForTimeout(80);
  await choose(opening,1);
  await opening.waitForFunction(()=>window.__wa2?.scene==="2401" && !window.__wa2.line);
  assert.deepEqual(await opening.evaluate(()=>[location.hash,history.state?.__wa2Scene]),["","2019"]);
  assert.equal((await read(opening)).cursor.kind,"choice");
  await opening.emulateMedia({reducedMotion:"reduce"});
  await opening.reload();
  await landed(opening,"2401");
  oneSelection(await read(opening),1);
  await opening.context().close();

  // A real Coda preview increments g[6] before its wait. A legitimate
  // unlock from another tab must not change the original route's conditions.
  const preview=await branch("3005",2);
  const old=await read(preview);
  assert(old.route.preview);
  await preview.emulateMedia({reducedMotion:"no-preference"});
  await preview.waitForTimeout(80);
  await choose(preview,1);
  await preview.waitForFunction(()=>window.__wa2.idx>483 && !window.__wa2.line);
  await preview.evaluate(()=>localStorage.setItem("wa2.flags","[21]"));
  await preview.emulateMedia({reducedMotion:"reduce"});
  await preview.reload();
  await landed(preview,"3005");
  const recovered=await read(preview);
  oneSelection(recovered,1);
  assert.equal(recovered.route.g[6],old.route.g[6]+1);
  assert.deepEqual(recovered.route.flags,old.route.flags);
  assert(recovered.route.preview);
  assert.deepEqual(await read(preview,"wa2.flags"),[21]);
  await preview.context().close();
  console.log("Interrupted destination opening, preview isolation and single counter increment passed");

  unavailable=true;
  const abandoned=await branch();
  const context=abandoned.context();
  await choose(abandoned,1);
  await fail(abandoned);
  const link=abandoned.url();
  await abandoned.close();
  const reopened=await context.newPage();
  await reopened.goto(link);
  await reopened.locator(".title-wrap").waitFor();
  assert.equal(new URL(link).hash,"");
  await reopened.goto(home+"#scene=2019");
  await landed(reopened,"2019");
  assert.equal(await reopened.evaluate(()=>window.__wa2.startIdx),0);
  assert.equal((await read(reopened)).route.trail,undefined);
  await context.close();

  const heavy=await branch();
  await heavy.evaluate(()=>{
    const save=JSON.parse(localStorage.getItem("wa2.save.0"));
    save.history=Array.from({length:200},(_,i)=>({speaker:null,text:i+"："+save.label.repeat(200)}));
    localStorage.setItem("wa2.save.0",JSON.stringify(save));
  });
  await button(heavy,"读档").click();
  await button(heavy,"读").click();
  await heavy.waitForFunction(()=>!history.state?.__wa2Back && window.__wa2.choices===3 &&
    JSON.parse(localStorage.getItem("wa2.save.auto")).history.length===200);
  await heavy.evaluate(()=>document.activeElement.blur());
  await heavy.keyboard.down("Enter");
  for (let i=0;i<6;i++) await heavy.keyboard.down("Enter");
  await heavy.keyboard.up("Enter");
  await fail(heavy);
  const units=await heavy.evaluate(k=>sessionStorage.getItem(k).length,receipt);
  assert(units<1024,"pending selection must not embed the full history");
  assert.equal((await read(heavy,"wa2.journey.v1")).at(-1).picked.length,1);
  unavailable=false;
  await heavy.reload();
  await landed(heavy,"2401");
  const long=await read(heavy);
  assert.equal(long.history.length,199);
  oneSelection(long,1);
  await heavy.context().close();
  console.log("200 history entries, held Enter, one selection receipt of",units,"UTF-16 units");

  // A legitimate new translation keeps the same cursor and branch graph.
  // Require another explicit choice if its text no longer matches.
  unavailable=true;
  const updated=await branch("2019",0,"block");
  await choose(updated,1);
  await fail(updated);
  const script="scripts/root/2019.txt";
  const data=readFileSync("public/data/"+script,"utf8").split(",");
  data[before.cursor.token]+="。";
  const body=data.join(",");
  const manifest=JSON.parse(readFileSync("public/data/manifest.json"));
  manifest.integrity[script]="sha256-"+createHash("sha256").update(body).digest("base64");
  await updated.route(home+"data/manifest.json",route=>route.fulfill({json:manifest}));
  await updated.route(home+"data/"+script,route=>route.fulfill({contentType:"text/plain",body}));
  await updated.reload();
  await choices(updated);
  assert.deepEqual(await marker(updated),[false,false,42]);
  assert((await updated.evaluate(()=>window.__wa2.options[0])).endsWith("。"));
  await updated.context().close();
  console.log("Changed translation rejected a stale selection while retaining the decision cursor");

  for(const mode of ["other-route","clear","quota","mismatch"]) {
    const p=await branch();
    unavailable=true;
    if (mode==="quota") await p.evaluate(key=>{
      const original=Storage.prototype.setItem;
      Storage.prototype.setItem=function(k,v) {
        if (k===key) throw new DOMException("full","QuotaExceededError");
        return original.call(this,k,v);
      };
    },receipt);
    await choose(p,1);
    await fail(p);
    if (mode==="clear") await p.evaluate(()=>localStorage.removeItem("wa2.journey.v1"));
    if (mode==="other-route") await p.evaluate(()=>{
      // A different 2019 run reached the same prompt and chose the
      // same answer, but did not have the Mari option unlocked.
      const nodes=JSON.parse(localStorage.getItem("wa2.journey.v1"));
      nodes.at(-1).save.route.g[10]=0;
      localStorage.setItem("wa2.journey.v1",JSON.stringify(nodes));
    });
    if (mode==="mismatch") await p.evaluate(()=>history.replaceState({__wa2Scene:"2019",unrelated:42},""));
    await p.reload();
    await choices(p);
    assert.deepEqual(await marker(p),[false,false,42]);
    assert.equal((await read(p)).route.trail,undefined);
    await p.context().close();
  }
  assert.deepEqual(errors,[]);
  console.log("Cleared progress, quota and history-entry mismatch fall back to the decision");
} finally {
  await browser.close();
  await server.close();
}
