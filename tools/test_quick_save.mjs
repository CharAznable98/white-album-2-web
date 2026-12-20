import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { defaultInputs, inputPrefs, isInputPrefs, INPUT_KEY } from "../src/engine/inputPrefs.ts";
import { QUICK_KEY } from "../src/engine/store.ts";
import { previewFast } from "./preview_fast.mjs";
import { beforeStop } from "./story_fixture.mjs";

const keys={log:"b",hide:"h",auto:"a",skip:"s",fullscreen:"f"};
assert.deepEqual(defaultInputs.keys,{...keys,quickSave:"q",quickLoad:"l"});
const old={...defaultInputs,keys:{...keys,log:"q",hide:"l"}};
const migrated=inputPrefs(old);
assert(isInputPrefs(migrated));
for(const [name,key] of Object.entries(old.keys)) assert.equal(migrated.keys[name],key);
assert.equal(inputPrefs({...old,keys:{...old.keys,quickSave:"x"}}),null);
assert.equal(inputPrefs({...old,keys:{...old.keys,hide:"q"}}),null);
assert.equal(inputPrefs({...old,keys:{...old.keys,extra:"j"}}),null);

const server=process.env.BASE ? null : await previewFast(0);
const base=process.env.BASE ?? server.resolvedUrls.local[0];
const browser=await chromium.launch({executablePath:process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync)});
const errors=[];
const button=(p,name)=>p.getByRole("button",{name,exact:true});
const read=(p,key)=>p.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);
const profile=async p=>{
  await button(p,"读档").click();
  await p.locator(".profile-transfer summary").click();
};
async function page(mobile) {
  const p=await browser.newPage({viewport:mobile?{width:320,height:568}:{width:1280,height:720},
    reducedMotion:"reduce",isMobile:mobile,hasTouch:mobile,serviceWorkers:"block"});
  p.setDefaultTimeout(7500);
  p.on("pageerror",e=>errors.push(e.message));
  await p.route(/\.(png|webp|jpe?g)(\?|$)/i,r=>r.fulfill({contentType:"image/svg+xml",body:
    '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#153456"/></svg>'}));
  return p;
}
const waitChoices=p=>p.waitForFunction(()=>window.__wa2?.scene==="2019" && window.__wa2.choices===3);
const waitLine=(p,id)=>p.waitForFunction(scene=>window.__wa2?.scene===scene && !!window.__wa2.line,id);
const upload=(p,data)=>p.locator(".profile-transfer input").setInputFiles({
  name:"profile.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(data))});
const commit=async p=>{
  await p.locator(".profile-preview").waitFor();
  await Promise.all([p.waitForEvent("load"),button(p,"确认替换全部进度").click()]);
  await button(p,"读档").waitFor();
};

try {
  const p=await page(false);
  const press=key=>p.keyboard.press(key);
  await p.goto(base+"#scene=2003");
  await waitLine(p,"2003");
  await press("l");
  await p.getByText("暂无可用的快速存档").waitFor();
  await press("b");
  await p.locator(".backlog-overlay").waitFor();
  await press("q");
  await press("Escape");
  await press("h");
  await p.locator(".hidden-dialogue").waitFor();
  await press("q");
  await press("h");
  await press("Control+q");
  assert.equal(await read(p,QUICK_KEY),null);
  await press("Escape");
  await button(p,"存档").click();
  await button(p,"存").first().click();
  const manual=await read(p,"wa2.save.0");
  assert.equal(manual.scene,"2003");
  await press("Escape");
  await press("Escape");
  await press("q");
  const initial=await read(p,QUICK_KEY);
  assert.equal(initial.idx,manual.idx);
  assert.equal(initial.cursor.kind,"line");
  await beforeStop(p);
  await press("Space");
  await waitChoices(p);
  const choices=await p.locator(".story-choices button").allTextContents();
  await p.evaluate(()=>{
    const write=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      if(key===window.rejectKey) throw new DOMException("full","QuotaExceededError");
      write.call(this,key,value);
    };
  });
  const reject=key=>p.evaluate(key=>{window.rejectKey=key;},key);
  const backups=()=>read(p,"wa2.checkpoints");
  const prior=await backups();
  await reject(QUICK_KEY);
  await press("q");
  await p.getByText(/快速存档失败/).waitFor();
  assert.deepEqual(await read(p,QUICK_KEY),initial);
  assert.deepEqual(await backups(),prior);
  await reject(null);
  await press("q");
  const decision=await read(p,QUICK_KEY);
  assert.equal(decision.cursor.kind,"choice");
  assert.deepEqual((await backups())[0],initial);
  assert.deepEqual(await read(p,"wa2.save.0"),manual);
  await p.locator(".story-choices button").nth(1).click();
  await waitLine(p,"2501");
  const later=await read(p,"wa2.save.auto");
  await reject("wa2.checkpoints");
  await press("l");
  await p.getByText(/已取消快速读档/).waitFor();
  assert.deepEqual(await read(p,"wa2.save.auto"),later);
  await reject(null);
  await press("l");
  await waitChoices(p);
  assert.deepEqual((await read(p,"wa2.save.auto")).route,decision.route);
  assert.deepEqual(await p.locator(".story-choices button").allTextContents(),choices);
  assert.deepEqual((await backups())[0].route,later.route);
  assert((await backups())[0].at>later.at,"stale autosave replaced the current return point");
  await press("Escape");
  await button(p,"读档").click();
  await button(p,"自动与备份").click();
  await p.getByRole("group",{name:"备份 1",exact:true}).getByRole("button",{name:"读",exact:true}).click();
  await waitLine(p,"2501");
  await press("Escape");
  await button(p,"回到标题").click();
  await profile(p);
  const downloading=p.waitForEvent("download");
  await button(p,"导出全部进度").click();
  const full=JSON.parse(readFileSync(await (await downloading).path(),"utf8"));
  assert.deepEqual(full.entries[QUICK_KEY],decision);
  assert.deepEqual(full.entries["wa2.save.0"],manual);

  const phone=await page(true);
  await phone.goto(base);
  await profile(phone);
  const legacy=structuredClone(full);
  delete legacy.entries[QUICK_KEY];
  legacy.entries[INPUT_KEY]=old;
  await upload(phone,legacy);
  await commit(phone);
  assert.deepEqual(await read(phone,INPUT_KEY),migrated);
  assert.equal(await read(phone,QUICK_KEY),null);
  await profile(phone);
  const invalid=structuredClone(full);
  invalid.entries[QUICK_KEY].bg="../invalid";
  await upload(phone,invalid);
  await phone.getByText(/校验失败/).waitFor();
  assert.equal(await read(phone,QUICK_KEY),null);
  full.entries[INPUT_KEY]=old;
  await upload(phone,full);
  await commit(phone);
  assert.deepEqual(await read(phone,QUICK_KEY),decision);
  const tap=name=>button(phone,name).tap();
  await tap("读档");
  await tap("快速读档");
  await waitChoices(phone);
  await phone.keyboard.press("q");
  await phone.locator(".backlog-overlay").waitFor();
  await phone.keyboard.press("Escape");
  await tap("菜单");
  await tap("设定");
  await tap("手势与按键");
  const select=(name,value)=>phone.getByRole("combobox",{name,exact:true}).selectOption(value);
  await select("快速存档","z");
  await select("快速读档","x");
  await tap("关闭");
  await tap("继续");
  await phone.keyboard.press("F1");
  assert.match(await phone.locator("dialog[open]").innerText(),/Z \/ X/);
  await phone.keyboard.press("F1");
  await phone.locator(".story-choices button").first().tap();
  await waitLine(phone,"2401");
  await phone.keyboard.press("x");
  await waitChoices(phone);
  await phone.keyboard.press("z");
  const fresh=await read(phone,QUICK_KEY);
  assert.notEqual(fresh.at,decision.at);
  await phone.locator(".story-choices button").nth(1).tap();
  await waitLine(phone,"2501");
  await tap("菜单");
  for(const [width,height] of [[320,568],[568,320],[390,844],[844,390]]) {
    await phone.setViewportSize({width,height});
    assert(await phone.locator(".save-quick").evaluate(el=>{
      const panel=el.closest(".panel");
      if(panel.scrollWidth>panel.clientWidth+1) return false;
      return [...el.querySelectorAll("button")].every(b=>{
        b.scrollIntoView({block:"center"});
        const box=b.getBoundingClientRect();
        return box.height>=44 && b.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
      });
    }),"unreachable quick actions "+width+"x"+height);
  }
  await tap("快速读档");
  await waitChoices(phone);
  await tap("菜单");
  await tap("快速存档");
  assert.notEqual((await read(phone,QUICK_KEY)).at,fresh.at);
  assert.deepEqual(await read(phone,"wa2.save.0"),manual);
  assert.deepEqual(errors,[]);
  console.log("Quick save: Q/L, legacy remap, quota rollback, 2019 branches, return point, profile and mobile passed");
} finally {
  await browser.close();
  await server?.close();
}
