import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
const base=process.env.BASE??"http://localhost:4174/";
const b=await chromium.launch({executablePath:process.env.CHROME??"C:/Program Files/Google/Chrome/Application/chrome.exe"});
const page=async(mobile=false)=>{
  const p=await b.newPage({viewport:mobile?{width:320,height:568}:{width:1440,height:900},isMobile:mobile,hasTouch:mobile,reducedMotion:"reduce"});
  p.setDefaultTimeout(8000);
  p.on("pageerror",e=>console.log(e.message));
  return p;
};
const button=(p,name)=>p.getByRole("button",{name,exact:true}).first();
async function open(p){
  await button(p,"读档").click();
  await p.locator(".profile-transfer summary").click();
}
try{
  const p=await page();
  await p.goto(base+"#scene=2003");
  await p.waitForFunction(()=>!!window.__wa2?.line);
  await p.keyboard.press("Space");
  await p.waitForFunction(()=>["bgm","se0"].every(key=>{
    const cue=JSON.parse(localStorage.getItem("wa2.save.auto"))?.sound?.[key];
    return cue && window.__wa2Audio.position(key,cue.url,cue.tail)?.seconds>0;
  }));
  await button(p,"菜单").click();
  await button(p,"存档").click();
  assert.equal(await p.locator(".profile-transfer").count(),0);
  await button(p,"存").click();
  await button(p,"关闭").click();
  await button(p,"回到标题").click();
  const mixer=async page=>{
    await button(page,"设定").click();
    await page.locator(".voice-mixer summary").click();
    return page.locator("#voice-role-3");
  };
  const slider=await mixer(p);
  await slider.press("Home");
  await button(p,"关闭").click();
  await open(p);
  const download=p.waitForEvent("download");
  await button(p,"导出全部进度").click();
  const file=await download;
  const content=readFileSync(await file.path());
  const entries=JSON.parse(content).entries;
  assert(entries["wa2.save.0"].route);
  assert.deepEqual(entries["wa2.settings"].voiceMix,{"3":0});
  for(const key of ["bgm","se0"]) assert(entries["wa2.save.0"].sound[key].position.seconds>0);
  const phone=await page(true);
  await phone.goto(base);
  await phone.evaluate(()=>localStorage.setItem("wa2.flags","[4]"));
  await open(phone);
  const transfer=phone.locator(".profile-transfer");
  const input=transfer.locator('input[type="file"]');
  await input.setInputFiles({name:"bad.json",mimeType:"application/json",buffer:Buffer.from("{}")});
  await transfer.getByText(/校验失败/).waitFor();
  await input.setInputFiles({name:"backup.json",mimeType:"application/json",buffer:content});
  await transfer.locator(".profile-preview").waitFor();
  assert.equal(await phone.evaluate(()=>localStorage.getItem("wa2.flags")),"[4]");
  for(const [width,height] of [[320,568],[390,844],[844,390]]){
    await phone.setViewportSize({width,height});
    assert(await transfer.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  }
  const commit=async()=>{
    const nav=phone.waitForEvent("load");
    await button(phone,"确认替换全部进度").click();
    await nav;
    await button(phone,"读档").waitFor();
  };
  await commit();
  assert.deepEqual(await phone.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.0"))),entries["wa2.save.0"]);
  assert.equal(await (await mixer(phone)).inputValue(),"0");
  await button(phone,"关闭").click();
  await open(phone);
  await button(phone,"恢复导入前进度").click();
  await commit();
  assert.deepEqual(await phone.evaluate(()=>[localStorage.getItem("wa2.flags"),localStorage.getItem("wa2.save.0")]),["[4]",null]);
  assert.equal(await (await mixer(phone)).inputValue(),"1");
  console.log("Profile UI: desktop → mobile, muted role, BGM + SE offsets, title-only, invalid file, preview, dimensions and undo passed");
} finally { await b.close(); }
