import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";
import {previewFast} from "./preview_fast.mjs";
import {expectBuild} from "./expect_build.mjs";
const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync);

try {
  for(const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]) {
    const b=await engine.launch(engine===chromium?{executablePath:chrome}:{});
    try {
      const p=await b.newPage({viewport:{width:390,height:844},hasTouch:true,locale:"zh-CN",
        reducedMotion:"reduce",serviceWorkers:"block"});
      p.setDefaultTimeout(6500);
      const errors=[];
      p.on("pageerror",e=>errors.push(e.message));
      await p.goto(base);
      await expectBuild(p);
      const trigger=p.getByRole("button",{name:"移植说明"});
      const dlg=p.getByRole("dialog",{name:"移植说明"});
      const manual=p.locator(".port-manual");
      await trigger.waitFor();
      if(process.env.SHOTS && engine===chromium) {
        await p.waitForFunction(()=>[...document.querySelectorAll(".title-wrap img")].every(i=>i.naturalWidth));
        await p.screenshot({path:process.env.SHOTS+"/port-menu.png"});
      }
      await trigger.tap();
      await dlg.waitFor();
      if(process.env.SHOTS && engine===chromium) await p.screenshot({path:process.env.SHOTS+"/port-detail.png"});
      const names=await dlg.locator("dd").allTextContents();
      assert.deepEqual(names.slice(0,3),["CharAznable98","white-album-2-web","© Leaf"]);
      const repository=dlg.getByRole("link",{name:"white-album-2-web",exact:true});
      assert.equal(await repository.getAttribute("href"),"https://github.com/CharAznable98/white-album-2-web");
      assert.equal(await repository.getAttribute("target"),"_blank");
      assert.equal(await repository.getAttribute("rel"),"noopener noreferrer");
      await dlg.getByText("本版本仅供学习使用，请支持正版",{exact:true}).waitFor();
      const profile="https://github.com/CharAznable98";
      const author=dlg.getByRole("link",{name:"CharAznable98",exact:true});
      assert.equal(await author.getAttribute("href"),profile);
      assert.equal(await author.getAttribute("target"),"_blank");
      const rel=(await author.getAttribute("rel")).split(/\s+/);
      assert(rel.includes("noopener") && rel.includes("noreferrer"));
      // Exercise a real popup without making the regular suite depend on GitHub.
      if (!process.argv.includes("--github")) {
        await p.context().route(profile,r=>r.fulfill({contentType:"text/html",body:"<title>Profile</title>"}));
      }
      const [tab]=await Promise.all([p.context().waitForEvent("page",{timeout:12000}),author.tap()]);
      try {
        await tab.waitForURL(profile,{waitUntil:"domcontentloaded",timeout:15000});
        assert(await tab.evaluate(()=>window.opener===null && document.referrer===""));
        if (process.argv.includes("--github")) assert.match(await tab.title(),/CharAznable98/i);
      } finally {await tab.close();}
      assert.equal(p.url(),base);
      assert(await dlg.isVisible());
      console.log(engine.name(),"profile opened separately, credits retained");
      for(const [width,height] of [[320,568],[844,390],[568,320],[1280,720],[390,844]]) {
        await p.setViewportSize({width,height});
        await repository.scrollIntoViewIfNeeded();
        await repository.tap({trial:true});
        await manual.scrollIntoViewIfNeeded();
        assert(await dlg.evaluate(el=>{
          const close=el.querySelector("header button").getBoundingClientRect();
          const link=el.querySelector(".port-manual").getBoundingClientRect();
          const body=el.querySelector(".port-body");
          return body.scrollWidth<=body.clientWidth+1 && close.top>=0 && close.bottom<=innerHeight &&
            link.top>=close.bottom-1 && link.bottom<=innerHeight && !!document.elementFromPoint(close.x+10,close.y+10)?.closest("button");
        }),width+"x"+height);
      }
      await manual.tap();
      const doc=p.frameLocator("iframe[title=手册正文]");
      const rows=doc.locator("tr");
      await rows.first().waitFor();
      assert.equal(await p.locator("select[aria-label=手册目录]").inputValue(),"thanks");
      const roster=await rows.evaluateAll(trs=>[2,3].map(i=>[...new Set(trs.slice(1).flatMap(tr=>
        tr.cells[i].textContent.trim().replaceAll("\u00a0"," ").split("、")).filter(Boolean))].join("、")));
      assert.deepEqual(names.slice(4),roster);
      assert((await doc.locator("body").textContent()).includes(names[3]));
      await p.keyboard.press("Escape");
      await dlg.waitFor();
      await p.waitForFunction(()=>document.activeElement?.classList.contains("port-manual"));
      await p.keyboard.press("Escape");
      await dlg.waitFor({state:"detached"});
      assert(await trigger.evaluate(el=>el===document.activeElement));
      await p.getByRole("button",{name:"手册",exact:true}).tap();
      assert.equal(await p.locator("select[aria-label=手册目录]").inputValue(),"first");
      await p.keyboard.press("Escape");
      await p.locator(".manual-panel").waitFor({state:"detached"});
      await p.context().setOffline(true);
      await trigger.tap();
      await dlg.getByText("CharAznable98").waitFor();
      await dlg.getByRole("button",{name:"关闭"}).tap();
      assert.equal(p.url(),base);
      assert.deepEqual(errors,[]);
      console.log(engine.name(),"attribution, manual roster, focus, rotation and offline notice passed");
    } finally {await b.close();}
  }
} finally {await server?.close();}
