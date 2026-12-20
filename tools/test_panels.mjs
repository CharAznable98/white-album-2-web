import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { previewFast } from "./preview_fast.mjs";

const server = process.env.BASE ? null : await previewFast(0);
const base = process.env.BASE ?? "http://127.0.0.1:"+server.httpServer.address().port+"/";
const browser = await chromium.launch({executablePath:process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium", "/usr/bin/google-chrome",
].find(existsSync)});
try {
  const p = await browser.newPage({hasTouch:true, isMobile:true, reducedMotion:"reduce", serviceWorkers:"block"});
  p.setDefaultTimeout(4500);
  const errors = [];
  p.on("pageerror", err=>errors.push(err.message));
  await p.route(/\/t?v\d{6}/i, r=>r.abort());
  const button = name=>p.getByRole("button",{name,exact:true}).last();
  const modal = p.locator(".overlay").last();
  const escape = ()=>p.keyboard.press("Escape");
  async function verify(container, label) {
    await container.waitFor();
    const failures = await container.evaluate(root=>{
      const wrong=[];
      for (const el of root.querySelectorAll("button:enabled,input:enabled:not([type=hidden]),select,summary,iframe,.replay")) {
        if (!el.getClientRects().length || el.closest("details:not([open]) > :not(summary)")) continue;
        el.scrollIntoView({block:"center",inline:"nearest"});
        const r=el.getBoundingClientRect();
        const target=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        if(!el.contains(target) || r.left<-.5 || r.right>innerWidth+.5 ||
          (el.type==="range" && r.width<60) || (el.tagName==="BUTTON" && r.height<43.5)) {
          wrong.push([el.tagName,el.innerText.slice(0,8),r.x,r.y,r.width,r.height,target?.tagName]);
        }
      }
      return wrong;
    });
    assert.deepEqual(failures,[],label+" "+JSON.stringify(p.viewportSize()));
  }
  const sizes = [[240,320],[280,500],[320,240],[390,196],[568,220],[844,390],[768,1024],[1280,768]];
  await p.goto(base);
  for(const [width,height] of sizes) {
    await p.setViewportSize({width,height});
    await verify(p.locator(".title-wrap"),"title");
    assert.equal(await button("回想").innerText(),"回想");
    for (const name of ["追加","章节选择","读档","操作说明","设定","回想"]) {
      const trigger=button(name);
      await trigger.tap();
      const layer=name==="操作说明"?p.locator("dialog[open]"):modal;
      await layer.waitFor();
      if(name==="读档") {
        await layer.locator(".cloud-save summary").tap();
        await verify(layer,"cloud controls");
        await layer.locator(".cloud-save summary").tap();
        await layer.locator(".profile-transfer summary").tap();
        await p.keyboard.press("Tab");
        assert.equal(await p.evaluate(()=>document.activeElement.innerText),"导出全部进度");
      }
      if(name==="设定") {
        await p.keyboard.press("Shift+Tab");
        assert.equal(await p.evaluate(()=>document.activeElement.innerText),"关闭");
      }
      if(name==="回想") {
        await button("音乐").tap();
        await verify(layer,"tracks");
        await button("场景").tap();
        await p.locator(".album-grid button").first().tap();
        await verify(p.locator(".album-photo"),"photo");
        await button("返回").tap();
      }
      await verify(layer,name);
      await layer.locator("button").filter({hasText:/^关闭$/}).last().tap();
      await layer.waitFor({state:"detached"});
    }
    await button("手册").tap();
    const index=modal.locator("select");
    const pages=await index.locator("option").evaluateAll(opts=>opts.map(o=>o.value));
    assert.equal(pages.length,13);
    for (const id of width===240 ? pages : ["first","setup"]) {
      await index.selectOption(id);
      const frame=modal.locator("iframe");
      await p.frameLocator("iframe").locator("html[lang=zh-CN]").waitFor();
      assert(await frame.evaluate(el=>{
        const doc=el.contentDocument;
        return doc.body.scrollWidth<=el.clientWidth+1 && doc.documentElement.scrollWidth<=el.clientWidth+1;
      }),"manual overflow "+id+" "+width);
    }
    await verify(modal,"manual");
    await p.frameLocator("iframe").locator("body").press("Escape");
    await modal.waitFor({state:"detached"});
  }
  await p.goto(base+"#scene=2003");
  await p.waitForSelector(".dialogue.revealed");
  const state=()=>p.evaluate(()=>[window.__wa2.scene,window.__wa2.idx]);
  const start=await state();
  for(const [width,height] of sizes) {
    await p.setViewportSize({width,height});
    await p.keyboard.press("Escape");
    await verify(modal,"game menu");
    assert.equal(await modal.getByRole("button",{name:/^(回想|重听语音|记录)$/}).count(),0);
    const history=modal.getByRole("button",{name:"历史",exact:true});
    const journey=modal.getByRole("button",{name:"路线图",exact:true});
    assert(Math.abs((await history.boundingBox()).width-(await journey.boundingBox()).width)<1);
    assert.equal(await p.locator(".save-library").count(),0,"save slots mounted before requested");
    await button("设定").tap();
    await verify(modal,"game settings");
    await escape();
    await p.locator(".settings-panel").waitFor({state:"detached"});
    await history.tap();
    await p.getByRole("dialog",{name:"历史",exact:true}).waitFor();
    await verify(p.locator(".backlog-overlay"),"backlog");
    await button("关闭").tap();
    assert.deepEqual(await state(),start);
  }
  await p.setViewportSize({width:320,height:568});
  await button("菜单").tap();
  await button("存档").tap();
  await modal.getByRole("button",{name:"存",exact:true}).last().tap();
  await verify(modal,"save");
  await button("读").tap();
  await modal.waitFor({state:"detached"});
  assert.deepEqual(await state(),start);
  // Check desktop mouse/keyboard separately at the CSS viewport sizes of
  // 1280x768 at 100%, 200%, and 400% desktop zoom.
  const desktop=await browser.newPage({reducedMotion:"reduce", serviceWorkers:"block"});
  desktop.setDefaultTimeout(4000);
  desktop.on("pageerror",err=>errors.push(err.message));
  await desktop.route(/\/t?v\d{6}/i, r=>r.abort());
  await desktop.goto(base);
  for(const scale of [1,2,4]) {
    await desktop.setViewportSize({width:1280/scale,height:768/scale});
    const trigger=desktop.getByRole("button",{name:"设定",exact:true});
    await trigger.click();
    const settings=desktop.getByRole("dialog",{name:"设定"});
    await verify(settings,"desktop settings");
    await desktop.keyboard.press("Shift+Tab");
    await desktop.keyboard.press("Enter");
    await settings.waitFor({state:"detached"});
    await desktop.waitForFunction(el=>document.activeElement===el,await trigger.elementHandle());
    await desktop.getByRole("button",{name:"手册",exact:true}).click();
    const manual=desktop.getByRole("dialog",{name:"手册"});
    await verify(manual,"desktop manual");
    await manual.getByRole("button",{name:"关闭"}).click();
    await manual.waitFor({state:"detached"});
  }
  assert.deepEqual(errors,[]);
  console.log("Panel hit testing, scrolling, keyboard focus and 13 manual pages passed",sizes.length,"sizes");
} finally { await browser.close(); await server?.close(); }
