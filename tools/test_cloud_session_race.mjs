// node tools/run_cloud_ui.mjs tools/test_cloud_session_race.mjs [--all]
// Exercise the real Pages handler using only the runner's private SQLite DB.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {existsSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";
import {cloudAccount,credentials} from "../src/engine/cloudSave.ts";

const base=new URL(process.env.BASE);
assert.equal(base.hostname,"127.0.0.1");
const request=globalThis.fetch;
globalThis.fetch=(path,init)=>request(new URL(path,base),init);
const chrome=process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync);
const button=(p,name)=>p.getByRole("button",{name,exact:true});
const status=(p,message)=>p.locator(".cloud-save [role=status]",{hasText:message}).waitFor();
const identity=(p,name)=>p.locator(".cloud-identity strong",{hasText:name}).waitFor();
const slot="wa2.save.2";
const save=label=>({scene:"2003",idx:0,scope:"root",label,at:new Date().toISOString(),sprites:{},filter:null,bg:null});
const read=async api=>JSON.parse((await api.read()).raw).entries[slot]?.label;
const local=p=>p.evaluate(key=>JSON.parse(localStorage.getItem(key))?.label,slot);
async function open(context) {
  const p=await context.newPage();
  p.setDefaultTimeout(10000);
  await p.goto(base.href,{waitUntil:"domcontentloaded"});
  await button(p,"云存档").click();
  return p;
}
async function register(p,name,pass=randomUUID()) {
  await button(p,"注册").click();
  await p.locator("[name=username]").fill(name);
  await p.locator("[name=password]").fill(pass);
  await p.locator("[name=confirm]").fill(pass);
  await button(p,"注册并同步").click();
  await identity(p,name);
  await status(p,"已同步");
  return cloudAccount(await credentials(name,pass));
}
for(const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]) {
  const browser=await engine.launch(engine===chromium?{executablePath:chrome}:undefined);
  const release=Promise.withResolvers();
  try {
    const ctx=await browser.newContext({locale:"zh-CN",serviceWorkers:"block",reducedMotion:"reduce"});
    // The IndexedDB fallback must also be safe when Web Locks is unavailable.
    await ctx.addInitScript(()=>Object.defineProperty(navigator,"locks",{value:undefined}));
    const a=await open(ctx),first="owner_"+engine.name(),second="guest_"+engine.name();
    const owner=await register(a,first);
    const b=await open(ctx);
    await identity(b,first);
    await status(b,"已同步");
    const old=await owner.read();
    const remote=JSON.parse(old.raw);
    const marker=randomUUID();
    remote.entries[slot]=save(marker);
    await owner.upload(JSON.stringify(remote),old.tag);
    // Reconnect with one local change and a different remote change.
    // Hold the response after the server has committed the merged PUT.
    const written=Promise.withResolvers();
    await a.route("**/api/save",async route=>{
      if(route.request().method()!=="PUT") return route.continue();
      const response=await route.fetch({timeout:9000}).catch(error=>{
        written.reject(error);
        return null;
      });
      if(!response) return route.abort();
      written.resolve(response.status());
      await release.promise;
      await route.fulfill({response});
    });
    await a.bringToFront();
    const merged=a.waitForRequest(r=>r.url().endsWith("/api/save") && r.method()==="PUT");
    await a.evaluate(()=>{
      localStorage.setItem("wa2.settings",JSON.stringify({textSize:125}));
      window.dispatchEvent(new Event("online"));
    });
    await status(a,"正在同步");
    await merged;
    assert.equal(await written.promise,204);
    await b.bringToFront();
    await button(b,"退出登录").click();
    const secret=randomUUID();
    const guest=await register(b,second,secret);
    assert.equal(await local(b),undefined);
    release.resolve();
    await identity(a,second);
    await Promise.all([
      b.waitForResponse(r=>r.url().endsWith("/api/save") && r.request().method()==="GET"),
      button(b,"立即同步").click(),
    ]);
    await status(b,"已同步");
    assert.equal(await read(owner),marker);
    assert.equal(await read(guest),undefined,"the first account's progress leaked into the second");
    assert.equal(await local(b),undefined,"an old response restored a different account's progress");
    console.log(engine.name(),"switch during reconnect did not restore or upload another account's saves");
    await ctx.close();

    // A separate offline device edits the same slot as a second writer.
    // An old conflict decision must not overwrite a newer remote change.
    const mobile=await browser.newContext({locale:"zh-CN",serviceWorkers:"block",hasTouch:true,
      reducedMotion:"reduce",viewport:{width:390,height:844}});
    const phone=await open(mobile);
    await phone.locator("[name=username]").fill(second);
    await phone.locator("[name=password]").fill(secret);
    await button(phone,"登录").click();
    await phone.waitForFunction(()=>JSON.parse(localStorage.getItem("wa2.settings"))?.textSize===125);
    if(!await phone.locator(".cloud-save").isVisible()) await button(phone,"云存档").click();
    await status(phone,"已同步");
    const update=async label=>{
      const current=await guest.read();
      const profile=JSON.parse(current.raw);
      profile.entries[slot]=save(label);
      return guest.upload(JSON.stringify(profile),current.tag);
    };
    const uploads=[];
    phone.on("request",r=>{
      if(r.url().endsWith("/api/save") && r.method()==="PUT") uploads.push(r.method());
    });
    await mobile.setOffline(true);
    await phone.waitForFunction(()=>navigator.onLine===false);
    await phone.evaluate(([key,data])=>localStorage.setItem(key,JSON.stringify(data)),[slot,save("phone")]);
    await update("desktop-1");
    await mobile.setOffline(false);
    await phone.locator(".cloud-conflict",{hasText:"desktop-1"}).waitFor();
    assert.equal(await local(phone),"phone");
    await update("desktop-2");
    await button(phone,"保留本机").click();
    await phone.locator(".cloud-conflict",{hasText:"desktop-2"}).waitFor();
    assert.equal(await local(phone),"phone");
    assert.equal(await read(guest),"desktop-2");
    // A rejected local write must abort the new baseline. If the browser
    // remembered "desktop-2" as applied, the next sync would upload "phone"
    // over it without another decision.
    await phone.evaluate(key=>{
      const set=Storage.prototype.setItem;
      Storage.prototype.setItem=function(name,value) {
        if(name===key) {
          Storage.prototype.setItem=set;
          throw new DOMException("full","QuotaExceededError");
        }
        return set.call(this,name,value);
      };
    },slot);
    await button(phone,"采用云端").click();
    await status(phone,"同步未完成");
    assert.equal(await local(phone),"phone");
    await button(phone,"立即同步").click();
    await status(phone,"两端进度不同");
    assert.equal(await read(guest),"desktop-2");
    await button(phone,"采用云端").click();
    await phone.waitForFunction(key=>JSON.parse(localStorage.getItem(key))?.label==="desktop-2",slot);
    assert.equal(await phone.evaluate(key=>JSON.parse(localStorage.getItem("wa2.restore.v1")).entries[key].label,slot),"phone");
    assert.deepEqual(uploads,[]);
    console.log(engine.name(),"offline edit, stale conflict and quota rollback preserved both versions");
  } finally {
    release.resolve();
    await browser.close();
  }
}
