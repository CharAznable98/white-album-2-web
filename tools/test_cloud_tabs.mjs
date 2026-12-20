// node tools/run_cloud_ui.mjs tools/test_cloud_tabs.mjs [--all]
// Only use a disposable D1 database. No production origin or real credentials.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {existsSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";
import {cloudAccount,credentials} from "../src/engine/cloudSave.ts";

const base=new URL(process.env.BASE);
assert.equal(base.hostname,"127.0.0.1");
const networkFetch=globalThis.fetch;
globalThis.fetch=(path,init)=>networkFetch(new URL(path,base),init);
const chrome=process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync);
const button=(p,name)=>p.getByRole("button",{name,exact:true});
const identity=(p,name)=>p.locator(".cloud-identity strong",{hasText:name}).waitFor();
for (const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]) {
  const browser=await engine.launch(engine===chromium?{executablePath:chrome}:undefined);
  try {
    const ctx=await browser.newContext({locale:"zh-CN",reducedMotion:"reduce"});
    ctx.setDefaultTimeout(10000);
    const deletes=[],errors=[];
    ctx.on("request",req=>{
      if (req.method()==="DELETE" && req.url().endsWith("/api/save")) deletes.push(req.method());
    });
    const open=async(context=ctx)=>{
      const page=await context.newPage();
      page.setDefaultTimeout(10000);
      page.on("pageerror",e=>errors.push(e.name));
      await page.goto(base.href,{waitUntil:"domcontentloaded"});
      await button(page,"云存档").click();
      return page;
    };
    const register=async(page,name,password=randomUUID())=>{
      await button(page,"注册").click();
      await page.locator("[name=username]").fill(name);
      await page.locator("[name=password]").fill(password);
      await page.locator("[name=confirm]").fill(password);
      await button(page,"注册并同步").click();
      await identity(page,name);
    };
    const alice="Alice_"+engine.name(),bob="Bob_"+engine.name(),bobPassword=randomUUID();
    const first=await open();
    await register(first,alice);
    await button(first,"删除账户").click();
    const confirm=button(first,"确认删除账户");
    await confirm.waitFor();
    const oldButton=await confirm.elementHandle();
    const second=await open();
    await identity(second,alice);
    await button(second,"退出登录").click();
    await register(second,bob,bobPassword);
    await first.bringToFront();
    await identity(first,bob);
    assert.equal(await confirm.count(),0,"old confirmation transferred to the new account");
    assert.equal(await oldButton.evaluate(el=>el.isConnected),false);
    await oldButton.evaluate(el=>el.click());
    await button(first,"立即同步").click();
    await first.locator("[role=status]",{hasText:"已同步"}).waitFor();
    assert.deepEqual(deletes,[]);
    await button(first,"删除账户").click();
    assert((await first.locator(".cloud-save").innerText()).includes("「"+bob+"」"));
    await button(first,"取消").click();
    assert.deepEqual(errors,[]);
    console.log(engine.name(),"cross-tab switch retired the previous account's deletion confirmation");

    // Restoring from the title must never invalidate a second live reader.
    const reader=await ctx.newPage();
    await reader.goto(base.href+"#scene=2003");
    await reader.waitForFunction(()=>window.__wa2?.line && !!localStorage.getItem("wa2.save.auto"));
    const apiOther=await cloudAccount(await credentials(bob,bobPassword));
    const original=await apiOther.read();
    const cloud=JSON.parse(original.raw);
    cloud.entries["wa2.save.2"]={scene:"2003",idx:0,scope:"root",label:"parallel",at:new Date().toISOString(),sprites:{},filter:null,bg:null};
    await apiOther.upload(JSON.stringify(cloud),original.tag);
    await first.bringToFront();
    await button(first,"立即同步").click();
    await first.locator("[role=status]",{hasText:"其他标签页正在游玩"}).waitFor();
    assert.equal(await first.evaluate(()=>localStorage.getItem("wa2.save.2")),null);
    await reader.bringToFront();
    const prev=await reader.evaluate(()=>window.__wa2.idx);
    await reader.locator(".dialogue.revealed").waitFor();
    await reader.keyboard.press("Enter");
    await reader.waitForFunction(prev=>JSON.parse(localStorage.getItem("wa2.save.auto")).idx!==prev,prev);
    await reader.close();
    await first.bringToFront();
    await button(first,"立即同步").click();
    await first.waitForFunction(()=>!!localStorage.getItem("wa2.save.2"));
    console.log(engine.name(),"live reader protected, next autosave and deferred merge passed");

    // Another device has local progress from a different account. Even
    // non-overlapping slots must stay private across a change of owner.
    for (const creating of [false,true]) {
      const shared=await browser.newContext({locale:"zh-CN",reducedMotion:"reduce"});
      const p=await open(shared);
      const marker="private_"+randomUUID();
      await p.evaluate(label=>localStorage.setItem("wa2.save.0",JSON.stringify({
        scene:"2003",idx:0,scope:"root",label,at:new Date().toISOString(),sprites:{},filter:null,bg:null,
      })),marker);
      await register(p,"Owner_"+Number(creating)+engine.name());
      await button(p,"退出登录").click();
      const writes=[];
      shared.on("request",req=>{
        if (req.method()==="PUT" && req.url().endsWith("/api/save")) writes.push(req.method());
      });
      const target=creating?"New_"+engine.name():bob;
      const password=creating?randomUUID():bobPassword;
      if (creating) await register(p,target,password);
      else {
        await p.locator("[name=username]").fill(target);
        await p.locator("[name=password]").fill(password);
        await button(p,"登录").click();
      }
      await button(p,"采用云端").waitFor();
      await button(p,"上传本机进度").waitFor();
      assert.equal(writes.length,Number(creating));
      const api=await cloudAccount(await credentials(target,password));
      const before=await api.read();
      assert.equal(JSON.parse(before.raw).entries["wa2.save.0"],undefined);
      assert.equal(await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.0")).label),marker);
      await button(p,"采用云端").click();
      await p.waitForFunction(()=>localStorage.getItem("wa2.save.0")===null);
      assert.equal(await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.restore.v1")).entries["wa2.save.0"].label),marker);
      assert.equal(await api.read(before.tag),null,"adopting the remote save unexpectedly overwrote it");
      assert.equal(writes.length,Number(creating));
      assert.deepEqual(errors,[]);
      await shared.close();
      console.log(engine.name(),creating?"registration":"login","kept previous saves local and recoverable");
    }
  } finally {await browser.close();}
}
