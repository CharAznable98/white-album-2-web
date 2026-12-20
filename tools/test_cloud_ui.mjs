// Two isolated players. Only the randomly generated test identity is ever
// written. No credentials, profile data or authorization headers are logged.
import {expectBuild} from "./expect_build.mjs";
import {chromium,firefox,webkit} from "playwright-core";
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {cloudAccount,credentials} from "../src/engine/cloudSave.ts";
import {newRoute} from "../src/engine/flow.ts";
import {cursorAt,isSave} from "../src/engine/store.ts";
import {updateWeather} from "../src/engine/weather.ts";

// No real player records. Exercise the same strict import path as a
// different device receiving a new weather save and both 2003 branches.
const {ops,visuals}=JSON.parse(readFileSync("public/data/scenario/5003.json"));
const slot={scene:"5003",idx:253,scope:"root",version:1,cursor:cursorAt(ops[253]),route:newRoute(),
  weather:{...updateWeather(null,ops[247].rec),rainTick:91},bg:null,bgStems:visuals[247][0].stems,
  sprites:{},positions:{},filter:null,label:"test",at:new Date().toISOString()};
assert(isSave(slot));
const bits=Buffer.alloc(34);
for (const token of [249,270]) bits[token>>>3]|=1<<(token%8);
const markers=bits.toString("base64");

const base=new URL(process.env.BASE??"http://127.0.0.1:8788/");
const live=base.hostname==="white-album-2-web.pages.dev" && base.protocol==="https:" && process.argv.includes("--live");
assert(live || ["localhost","127.0.0.1"].includes(base.hostname));
const button=(p,name)=>p.getByRole("button",{name,exact:true});
const status=(p,message)=>p.locator(".cloud-save [role=status]").filter({hasText:message}).waitFor();
const cloud=p=>p.locator(".cloud-save");
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync);
for (const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:process.argv.includes("--webkit")?[webkit]:[chromium]) {
  const browser=await engine.launch(engine===chromium?{executablePath:chrome}:undefined);
  const name="test_"+crypto.randomUUID().slice(0,16);
  const secret=crypto.randomUUID();
  const traffic=[],errors=[];
  const guest=async mobile=>{
    const p=await browser.newPage({viewport:mobile?{width:320,height:568}:{width:1366,height:768},hasTouch:mobile,
      reducedMotion:"reduce",locale:"zh-CN",serviceWorkers:"block"});
    p.setDefaultTimeout(live?18000:7500);
    p.on("pageerror",e=>errors.push(e.name));
    if(live) {
      p.on("response",r=>{
        if(new URL(r.url()).pathname==="/api/save") console.log(mobile?"phone":"desktop",r.request().method(),r.status());
      });
    }
    p.on("request",r=>{
      const url=new URL(r.url());
      if(url.href.includes(secret)||url.href.includes(name)) errors.push("identity in URL");
      if(url.pathname!=="/api/save") return;
      traffic.push(r.method());
      const body=r.postDataBuffer();
      if(body?.includes("wa2.save")||body?.includes(secret)||body?.includes(name)) errors.push("plaintext request");
    });
    await p.goto(base.href,{waitUntil:"domcontentloaded"});
    await expectBuild(p);
    await button(p,"云存档").waitFor();
    return p;
  };
  const open=async p=>{
    await p.waitForFunction(()=>!document.querySelector(".cloud-save fieldset:disabled"));
    if(!(await cloud(p).isVisible())) await button(p,"云存档").click();
    await cloud(p).waitFor();
  };
  const login=async(p,create=false,pass=secret)=>{
    await open(p);
    assert.equal(await p.locator(".cloud-warning").count(),0);
    if(create) {
      await button(p,"注册").click();
      const warning=p.locator(".cloud-warning");
      assert.equal(await warning.innerText(),"账号仅用于云存档和跨平台同步。安全防护未经严谨设计，请勿使用常用密码，以防撞库。");
      assert.equal(await p.getByLabel("密码",{exact:true}).getAttribute("aria-describedby"),"cloud-warning");
    }
    await p.getByLabel("用户名",{exact:true}).fill(name);
    await p.getByLabel("密码",{exact:true}).fill(pass);
    if(create) await p.getByLabel("确认密码",{exact:true}).fill(pass);
    assert(await cloud(p).evaluate(el=>el.scrollWidth<=el.clientWidth+2),"cloud form overflow");
    await cloud(p).getByRole("button",{name:create?"注册并同步":"登录",exact:true}).click();
  };
  const set=async(p,key,label)=>p.evaluate(({slot,key,label})=>
    localStorage.setItem(key,JSON.stringify({...slot,label})),{slot,key:"wa2.save."+key,label});
  const label=(p,slot)=>p.evaluate(slot=>JSON.parse(localStorage.getItem("wa2.save."+slot))?.label,slot);
  const waitLabel=(p,key,value)=>p.waitForFunction(([key,value])=>
    JSON.parse(localStorage.getItem("wa2.save."+key))?.label===value,[key,value]);
  const sync=async p=>{
    await open(p);
    try{
      await Promise.all([p.waitForResponse(r=>r.url().endsWith("/api/save") && r.request().method()==="GET"),button(p,"立即同步").click()]);
    }catch(e){
      console.error("sync failure",traffic,errors,await p.locator(".cloud-save [role=status]").allTextContents());
      throw e;
    }
    await p.waitForFunction(()=>!document.querySelector(".cloud-save fieldset:disabled"));
  };
  let created=false;
  try {
    const a=await guest(false),b=await guest(true);
    await open(a);
    assert.deepEqual(traffic,[],"guest issued a cloud request");
    await a.evaluate(markers=>localStorage.setItem("wa2.read.2003",markers),markers);
    await set(a,"quick","initial");
    await login(a,true);
    await status(a,"已同步");
    created=true;
    await a.reload();
    await a.waitForFunction(name=>document.querySelector(".title-cloud")?.textContent.includes(name),name);
    await open(a);
    await status(a,"已同步");
    assert.equal(traffic.filter(x=>x==="PUT").length,1);
    await login(b,false,secret+"-wrong");
    await status(b,"用户名或密码不正确");
    await login(b);
    await waitLabel(b,"quick","initial").catch(async e=>{
      console.error("restore",await b.locator(".cloud-save [role=status]").allTextContents(),errors);
      throw e;
    });
    const recovered=await b.evaluate(()=>({slot:JSON.parse(localStorage.getItem("wa2.save.quick")),markers:localStorage.getItem("wa2.read.2003")}));
    assert.equal(recovered.markers,markers);
    assert(isSave(recovered.slot));
    assert.deepEqual(recovered.slot.weather,slot.weather);
    for(const p of [a,b]) assert(await p.evaluate(pass=>![JSON.stringify(localStorage),JSON.stringify(sessionStorage),location.href].some(v=>v.includes(pass)),secret));
    console.log(engine.name(),"guest, encrypted registration, persistent login and new device restore passed");

    await set(a,"0","left");await set(b,"1","right");
    await sync(a);await sync(b);
    await waitLabel(b,"0","left");
    assert.equal(await label(b,"1"),"right");
    await sync(a);await waitLabel(a,"1","right");
    await set(a,"quick","one");await set(b,"quick","two");
    await sync(a);await sync(b);
    await button(b,"采用云端").waitFor();
    assert.equal(await label(b,"quick"),"two");
    await button(b,"采用云端").click();
    await waitLabel(b,"quick","one");
    console.log(engine.name(),"disjoint merge and same-slot conflict passed");

    await open(b);
    await button(b,"历史版本").click();
    const versions=b.locator(".cloud-version");
    await versions.first().waitFor();
    await b.waitForFunction(()=>!document.querySelector(".cloud-save fieldset:disabled"));
    assert.equal(await versions.count(),3);
    await versions.first().click();
    await button(b,"确认恢复").click();
    await waitLabel(b,"quick","initial");
    await open(b);
    await button(b,"退出登录").click();
    await status(b,"已退出");
    await b.reload();
    await open(b);
    await button(b,"注册").waitFor();
    const before=traffic.length;
    await b.waitForTimeout(200);
    assert.equal(traffic.length,before);
    await sync(a);
    await waitLabel(a,"quick","initial");
    await open(a);
    await button(a,"删除账户").click();
    await button(a,"确认删除账户").click();
    await status(a,"已删除");
    created=false;
    await login(a);await status(a,"用户名或密码不正确");
    assert.deepEqual(errors,[]);
    console.log(engine.name(),"three prior versions, restore, logout, deletion passed");
  } finally {
    if(created){
      const native=globalThis.fetch;
      globalThis.fetch=(url,opts)=>native(new URL(url,base),opts);
      try {
        const api=await cloudAccount(await credentials(name,secret));
        const row=await api.read();
        if(row) await api.remove(row.tag);
      } finally {globalThis.fetch=native;}
    }
    await browser.close();
  }
}
