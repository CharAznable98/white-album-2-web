import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { newRoute } from "../src/engine/flow.ts";

const b = await chromium.launch({ executablePath:process.env.CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe" });
const base = process.env.BASE ?? "http://localhost:4174/";
const errors = [];
const btn = (p, name) => p.getByRole("button",{name,exact:true}).first();
const save = page=>page.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
const sameSound=(after,before)=>{
  // A tab reload captures the clock again when leaving the page.
  const left=structuredClone(after), right=structuredClone(before);
  assert(left.bgm.position.seconds>=right.bgm.position.seconds || left.bgm.position.part>right.bgm.position.part);
  for(const [key,c] of Object.entries(right)) {
    if (!c.position) continue;
    if (key!=="bgm") {
      assert.equal(left[key].position.part,0);
      assert(left[key].position.seconds>=c.position.seconds,key+" moved backwards");
    }
    delete left[key].position;
    delete c.position;
  }
  assert.deepEqual(left,right);
};
const go = async (page, url)=>{
  await page.goto(url);
  await page.waitForFunction(()=>!!window.__wa2?.line);
};
const page = async mobile=>{
  const p=await b.newPage({reducedMotion:"reduce", viewport:mobile?{width:390,height:844}:{width:1440,height:900}, hasTouch:mobile, isMobile:mobile});
  p.setDefaultTimeout(10000);
  p.on("pageerror",e=>{console.error(e.message);errors.push(e.message)});
  return p;
};
try {
  const p=await page(false);
  await go(p,base+"#scene=2003");
  const initial=await save(p);
  assert(initial?.cursor);
  assert.equal(initial.sound.bgm.url,"assets/audio/bgm/root/bgm00000.ogg");
  assert.equal(initial.sound.bgm.tail,"assets/audio/bgm/root/bgm00001.ogg");
  assert.equal(initial.sound.voice0.url,"assets/audio/voice/root/v00727.ogg");
  assert.equal(initial.sound.se0.url,"assets/audio/se/root/se00307.ogg");
  await p.reload();
  await p.waitForFunction(()=>!!window.__wa2?.line);
  sameSound((await save(p)).sound,initial.sound);
  await p.waitForFunction(cues=>Object.entries(cues).every(([key,clip])=>
    window.__wa2.audioState.active.some(source=>source.key===key && source.url===clip.url &&
      source.loop===clip.loop && source.scheduled===(clip.tail?2:1))),initial.sound);
  console.log("reload restored voice, intro + loop BGM and ambient channel");
  for(let i=0;i<6;i++)await p.keyboard.press("Space");
  const before=await save(p);
  assert(before.idx>initial.idx);
  assert.equal(before.sound.se0,undefined);
  assert.equal(before.sound.voice0.url,"assets/audio/voice/root/v00733.ogg");
  await p.reload();
  await p.waitForFunction(()=>!!window.__wa2?.line);
  const after=await save(p);
  sameSound(after.sound,before.sound);
  for(const k of ["idx","route","history","speaker","cursor","sprites","bgStems","weather","positions","camera","exposure"]) assert.deepEqual(after[k],before[k],k);
  console.log("reload",initial.idx,before.idx,after.idx);
  await btn(p,"菜单").click();
  await btn(p,"存档").click();
  await btn(p,"存").click();
  assert.equal(await p.locator(".toast").innerText(),"已存档");
  const downloaded=p.waitForEvent("download");
  await btn(p,"导出").click();
  const file=await downloaded;
  const data=JSON.parse(readFileSync(await file.path(),"utf8"));
  assert.equal(data.save.idx,before.idx);
  await p.keyboard.press("Escape");
  await p.keyboard.press("Escape");
  await p.keyboard.press("Space");
  await p.keyboard.press("b");
  const count=await p.locator(".history-line").count();
  await p.locator(".rewind").nth(1).click();
  await p.waitForFunction(idx=>window.__wa2.idx===idx,before.idx);
  await p.keyboard.press("b");
  assert.equal(await p.locator(".history-line").count(),count-1);
  await p.keyboard.press("Escape");
  await btn(p,"菜单").click();
  await btn(p,"存档").click();
  await p.evaluate(()=>{
    const set=Storage.prototype.setItem;
    Storage.prototype.setItem=function(k,v) {
      if(k==="wa2.save.1")throw new DOMException("quota","QuotaExceededError");
      set.call(this,k,v);
    };
  });
  await p.getByRole("button",{name:"存",exact:true}).nth(1).click();
  await p.locator(".toast",{hasText:"存档失败"}).waitFor();
  assert.equal(await p.evaluate(()=>localStorage.getItem("wa2.save.1")),null);
  console.log("rollback, slot export and quota failure passed");
  const phone=await page(true);
  await phone.goto(base);
  await btn(phone,"读档").tap();
  const input=phone.locator('input[type="file"]');
  await input.setInputFiles({name:"invalid.json",mimeType:"application/json",buffer:Buffer.from("{}")});
  await phone.getByRole("alert").waitFor();
  assert.equal(await save(phone),null);
  await input.setInputFiles(await file.path());
  await btn(phone,"确认载入").tap();
  await phone.waitForFunction(()=>!!window.__wa2?.line);
  assert.equal((await save(phone)).idx,before.idx);
  console.log("mobile invalid file and clean profile import passed");
  const ops=JSON.parse(readFileSync("public/data/scenario/2019.json")).ops;
  const route=newRoute();
  route.g[8]=route.g[9]=route.g[10]=3;
  const legacy={scene:"2019",scope:"root",label:"",at:"",idx:ops.findIndex(o=>o.t==="choice"),route,sprites:{},filter:null,bg:null,zoom:1.5,offsetY:-100};
  await phone.evaluate(s=>localStorage.setItem("wa2.save.auto",JSON.stringify(s)),legacy);
  await phone.goto(base+"?title=1");
  await phone.getByRole("button",{name:/自动档/}).tap();
  await phone.waitForFunction(()=>window.__wa2?.choices===3);
  await phone.reload();
  await phone.waitForFunction(()=>window.__wa2?.choices===3);
  await phone.keyboard.press("Enter");
  await phone.waitForFunction(()=>window.__wa2?.scene==="2401" && !!window.__wa2?.line);
  await btn(phone,"菜单").tap();
  await btn(phone,"读档").tap();
  for (const [width,height] of [[320,568],[390,844],[844,390],[768,1024],[1024,768]]) {
    await phone.setViewportSize({width,height});
    const bounds=await phone.locator(".save-overlay .panel").evaluate(panel=>({
      overflow:panel.scrollWidth-panel.clientWidth,
      height:panel.getBoundingClientRect().height,
      smallest:Math.min(...Array.from(panel.querySelectorAll(".save-library button"),b=>b.offsetHeight))
    }));
    assert(bounds.overflow<=1 && bounds.height<=height && bounds.smallest>=44, JSON.stringify({width,...bounds}));
  }
  await phone.setViewportSize({width:390,height:844});
  await btn(phone,"自动与备份").tap();
  await phone.locator(".save-row").nth(1).getByRole("button",{name:"读",exact:true}).tap();
  await phone.waitForFunction(()=>window.__wa2?.choices===3 && window.__wa2.scene==="2019");
  assert.deepEqual((await save(phone)).route,route);
  assert.deepEqual((await save(phone)).camera,{x:0,y:100,zoom:1.5});
  console.log("legacy branch, choice reload and inter-scene recovery passed");
  assert.deepEqual(errors,[]);
} finally { await b.close(); }
