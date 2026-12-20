// node tools/run_cloud_ui.mjs tools/test_cloud_auto.mjs [--all]
// Use the real browser save paths and account endpoint on an ephemeral origin.
// No storage writes, timers, game internals or network responses are mocked.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";
import {expectBuild} from "./expect_build.mjs";
import {isSave} from "../src/engine/store.ts";

const base=new URL(process.env.BASE);
assert(["localhost","127.0.0.1"].includes(base.hostname));
const executablePath=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync);
const button=(p,name)=>p.getByRole("button",{name,exact:true});
const quick=p=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.quick")));
const stop=p=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
const waitLine=(p,prior)=>p.waitForFunction(idx=>{
  const save=JSON.parse(localStorage.getItem("wa2.save.auto"));
  return save?.scene==="1001" && save.cursor?.kind==="line" && save.idx!==idx;
},prior);
const isCloud=r=>new URL(r.url()).pathname==="/api/save";
const put=r=>isCloud(r) && r.request().method()==="PUT";

async function save(p,idx,touch=false) {
  if (touch) {
    await button(p,"菜单").tap();
    await button(p.locator(".reading-menu"),"快速存档").tap();
    await button(p,"继续").tap();
  } else await p.keyboard.press("q");
  await p.waitForFunction(idx=>JSON.parse(localStorage.getItem("wa2.save.quick"))?.idx===idx,idx);
  const value=await quick(p);
  assert(isSave(value));
  assert.equal(value.cursor.kind,"line");
  return value;
}
async function restore(p,expected) {
  const [get]=await Promise.all([
    p.waitForResponse(r=>isCloud(r) && r.request().method()==="GET"),
    p.reload({waitUntil:"domcontentloaded"}),
  ]);
  assert.equal(get.status(),200);
  await p.waitForFunction(idx=>JSON.parse(localStorage.getItem("wa2.save.quick"))?.idx===idx,expected.idx);
  await button(p,"自动档").waitFor();
  assert.deepEqual(await quick(p),expected,"restored quick slot including history and route");
  assert.equal((await stop(p)).idx,expected.idx);
}

for (const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:
  process.argv.includes("--webkit")?[webkit]:process.argv.includes("--firefox")?[firefox]:[chromium]) {
  const browser=await engine.launch(engine===chromium?{executablePath}:undefined);
  const name="auto_"+crypto.randomUUID().slice(0,16), password=crypto.randomUUID();
  const errors=[],traffic=[],requests=[];
  async function device(id,mobile) {
    const p=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1280,height:720},
      hasTouch:mobile,isMobile:mobile && engine!==firefox,reducedMotion:"reduce",locale:"zh-CN",serviceWorkers:"block"});
    p.setDefaultTimeout(12000);
    p.on("pageerror",e=>errors.push(e.name));
    p.on("request",r=>{if(isCloud(r)) requests.push({id,method:r.method()});});
    p.on("response",r=>{
      if(isCloud(r)) traffic.push({id,method:r.request().method(),status:r.status()});
    });
    await p.goto(base.href,{waitUntil:"domcontentloaded"});
    await expectBuild(p);
    await button(p,"云存档").waitFor();
    return p;
  }
  async function login(p,create=false) {
    await button(p,"云存档").click();
    const panel=p.locator(".cloud-panel");
    if (create) await button(panel,"注册").click();
    await panel.getByLabel("用户名",{exact:true}).fill(name);
    await panel.getByLabel("密码",{exact:true}).fill(password);
    if (create) await panel.getByLabel("确认密码",{exact:true}).fill(password);
    await button(panel,create?"注册并同步":"登录").click();
    await panel.locator("[role=status]").filter({hasText:"已同步"}).waitFor();
    await p.keyboard.press("Escape");
    await panel.waitFor({state:"detached"});
  }
  try {
    const a=await device("desktop",false), b=await device("phone",true);
    assert.notEqual(a.context(),b.context());
    assert.deepEqual(traffic,[]);
    await login(a,true);
    await login(b);
    assert.equal(await quick(b),null);
    traffic.length=0;

    await button(a,"新游戏").click();
    await a.locator(".videohole video").waitFor({state:"attached"});
    await a.keyboard.press("Escape");
    await waitLine(a);
    const line=await stop(a);
    const [first,response]=await Promise.all([save(a,line.idx),a.waitForResponse(put)]);
    assert(response.ok());
    assert.equal(await quick(b),null);
    await restore(b,first);
    console.log(engine.name(),"new game, quick save, automatic upload and phone reload passed");

    await button(b,"自动档").tap();
    await b.locator(".dialogue:not(.window-only)").waitFor();
    assert.equal((await stop(b)).idx,first.idx);
    await b.context().setOffline(true);
    await b.waitForFunction(()=>!navigator.onLine);
    const before=requests.length;
    for(let i=0;i<4 && (await stop(b)).idx===first.idx;i++) {
      await b.touchscreen.tap(195,420);
      await b.waitForTimeout(120);
    }
    await waitLine(b,first.idx);
    const second=await save(b,(await stop(b)).idx,true);
    assert.notEqual(second.idx,first.idx);
    assert(second.history?.length>(first.history?.length??0));
    // Cross the real 1.5-second quick-save deadline while still offline.
    await b.waitForTimeout(1850);
    assert.equal(requests.length,before,"no cloud attempts while offline");
    assert.deepEqual(await quick(b),second);
    assert.deepEqual(await quick(a),first);
    const [upload]=await Promise.all([b.waitForResponse(put),b.context().setOffline(false)]);
    assert(upload.ok());
    await a.keyboard.press("Escape");
    await button(a,"回到标题").click();
    await button(a,"云存档").waitFor();
    await restore(a,second);
    assert(await b.locator(".dialogue:not(.window-only)").isVisible(),"upload interrupted the active reader");
    assert.equal((await stop(b)).idx,second.idx);
    const backups=await a.evaluate(()=>JSON.parse(localStorage.getItem("wa2.checkpoints")));
    assert(backups.some(entry=>entry.idx===first.idx && entry.at===first.at),"overwritten quick slot checkpoint missing");
    assert.deepEqual(traffic.filter(x=>x.method==="PUT").map(x=>x.id),["desktop","phone"]);
    assert.deepEqual(errors,[]);
    console.log(engine.name(),"offline reading, reconnect upload and desktop recovery passed");
  } catch (error) {
    console.error(engine.name(),"cloud responses",traffic,"page errors",errors);
    throw error;
  } finally {await browser.close();}
}
