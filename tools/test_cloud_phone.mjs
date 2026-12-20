// node tools/run_cloud_ui.mjs tools/test_cloud_phone.mjs [--all]
// Run only with the isolated local Pages handler and temporary SQLite D1.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";
import {newRoute} from "../src/engine/flow.ts";

const base=new URL(process.env.BASE);
assert(base.protocol==="http:" && base.hostname==="127.0.0.1");
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync);
const button=(p,name)=>p.getByRole("button",{name,exact:true});
const tap=(p,name)=>button(p,name).tap();
const status=p=>p.locator(".cloud-save [role=status]");
const write=(p,label)=>p.evaluate(save=>localStorage.setItem("wa2.save.0",JSON.stringify(save)),
  {scene:"1008",scope:"root",idx:9,version:1,cursor:{kind:"line",token:2},route:newRoute(),
    bg:"b102010",sprites:{},filter:null,at:new Date().toISOString(),label});
const restored=(p,label)=>p.waitForFunction(text=>JSON.parse(localStorage.getItem("wa2.save.0"))?.label===text,label);
const form=p=>p.locator(".cloud-save");
const input=(p,label)=>p.getByLabel(label,{exact:true});
const open=async p=>{
  if(!await form(p).isVisible()) await tap(p,"云存档");
  await form(p).waitFor();
};
const sync=async p=>{
  await open(p);
  await Promise.all([p.waitForResponse(r=>r.url().endsWith("/api/save") && r.request().method()==="GET"),tap(p,"立即同步")]);
  await p.waitForFunction(()=>!document.querySelector(".cloud-save fieldset:disabled"));
};
const visible=async (target,label)=>{
  await target.waitFor();
  const rect=await target.evaluate(el=>{
    const {top,bottom,left,right}=el.getBoundingClientRect(),v=visualViewport;
    const panel=el.closest(".cloud-panel,.save-library").getBoundingClientRect();
    return {top,bottom,left,right,minY:Math.max(panel.top,v.offsetTop),maxY:Math.min(panel.bottom,v.offsetTop+v.height),
      clipped:(!el.matches("input") && el.scrollWidth>el.clientWidth+1) || left<0 || right>innerWidth};
  });
  assert(!rect.clipped && rect.top>=rect.minY-1 && rect.bottom<=rect.maxY+1,label+" "+JSON.stringify(rect));
};

async function exercise(engine){
  const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
  const errors=[],name="player_"+crypto.randomUUID().slice(0,16),pass=crypto.randomUUID();
  const guest=async (width,height)=>{
    const p=await browser.newPage({viewport:{width,height},serviceWorkers:"block",hasTouch:true,
      isMobile:engine!==firefox,reducedMotion:"reduce",locale:"zh-CN"});
    p.setDefaultTimeout(8000);
    p.on("pageerror",e=>errors.push(e.name));
    await p.goto(base.href);
    await tap(p,"云存档");
    return p;
  };
  try{
    const p=await guest(320,568);
    await input(p,"用户名").fill(name);
    await input(p,"密码").fill(pass);
    // iOS can pan/shrink only the visual viewport, leaving innerHeight
    // and the CSS layout viewport unchanged. Simulate those metrics first.
    await p.evaluate(()=>{
      Object.defineProperties(visualViewport,{
        offsetTop:{value:48,configurable:true},height:{value:210,configurable:true},
      });
      visualViewport.dispatchEvent(new Event("resize"));
    });
    await visible(input(p,"密码"),"keyboard covers focused input");
    await p.evaluate(()=>{
      delete visualViewport.offsetTop;
      delete visualViewport.height;
      visualViewport.dispatchEvent(new Event("resize"));
    });
    await p.setViewportSize({width:320,height:235});
    let release;
    const pause=new Promise(done=>{release=done;});
    await p.route("**/api/save",async route=>{await pause;await route.continue();},{times:1});
    await input(p,"密码").press("Enter");
    await status(p).filter({hasText:"正在登录"}).waitFor();
    await visible(status(p),"loading hidden");
    release();
    await status(p).filter({hasText:"用户名或密码不正确"}).waitFor();
    await visible(status(p),"wrong password hidden");
    await tap(form(p),"注册");
    assert.equal(await status(p).innerText(),"","login failure leaked into registration");
    await input(p,"密码").fill(pass);
    await input(p,"确认密码").fill(pass+"x");
    await input(p,"确认密码").press("Enter");
    await status(p).filter({hasText:"两次输入的密码不一致"}).waitFor();
    await visible(status(p),"mismatch hidden");
    await input(p,"确认密码").fill(pass);
    await write(p,"初始进度");
    await tap(form(p),"注册并同步");
    await status(p).filter({hasText:"已同步"}).waitFor();
    await visible(status(p),"registration success hidden");
    const desktop=await guest(1366,768);
    await input(desktop,"用户名").fill(name);
    await input(desktop,"密码").fill(pass+"wrong");
    await tap(form(desktop),"登录");
    await status(desktop).filter({hasText:"用户名或密码不正确"}).waitFor();
    await input(desktop,"密码").fill(pass);
    await tap(form(desktop),"登录");
    await restored(desktop,"初始进度");
    await write(desktop,"另一台设备");
    await write(p,"小屏手机");
    await sync(desktop);
    await sync(p);
    const conflict=p.locator(".cloud-conflict");
    await conflict.waitFor();
    await visible(status(p),"conflict hidden");
    assert.match(await conflict.innerText(),/小屏手机[\s\S]+另一台设备/);
    await tap(p,"采用云端");
    await restored(p,"另一台设备");
    await open(p);
    await tap(p,"历史版本");
    await p.locator(".cloud-version").first().tap();
    await visible(button(p,"确认恢复"),"confirmation hidden");
    await tap(p,"确认恢复");
    await restored(p,"初始进度");
    await open(p);
    await tap(p,"退出登录");
    await status(p).filter({hasText:"已退出"}).waitFor();
    await tap(p,"关闭");
    await tap(p,"读档");
    await p.locator(".cloud-save summary").tap();
    await input(p,"用户名").fill(name);
    await input(p,"密码").fill(pass+"wrong");
    await input(p,"密码").press("Enter");
    await status(p).filter({hasText:"用户名或密码不正确"}).waitFor();
    await visible(status(p),"embedded error hidden");
    await input(p,"密码").fill(pass);
    await tap(form(p),"登录");
    await p.waitForFunction(()=>document.querySelector(".cloud-save summary")?.textContent.includes("player_"));
    assert(await form(p).evaluate(el=>el.open),"embedded login closed its own status panel");
    await p.waitForFunction(()=>!document.querySelector(".cloud-save fieldset:disabled"));
    await status(p).filter({hasText:/已同步|两端进度不同/}).waitFor();
    await visible(status(p),"embedded login status hidden");
    assert.deepEqual(errors,[]);
    console.log(engine.name(),"phone cloud dialogs passed");
  } finally{await browser.close();}
}

for (const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]) await exercise(engine);
