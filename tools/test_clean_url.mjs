// node tools/test_clean_url.mjs [--all]
// BASE and WA2_EXPECT_BUILD may pin a Pages release. Never contact account APIs.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";
import {previewFast} from "./preview_fast.mjs";
import {expectBuild} from "./expect_build.mjs";

const server=process.env.BASE ? null : await previewFast(0);
const base=new URL(process.env.BASE ?? server.resolvedUrls.local[0]).href;
const chrome=process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync);

async function exercise(engine) {
  const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
  try {
    const handset=engine===webkit;
    const p=await browser.newPage({viewport:handset?{width:390,height:844}:{width:1280,height:720},
      isMobile:handset,hasTouch:handset,reducedMotion:"reduce",locale:"zh-CN",serviceWorkers:"block"});
    p.setDefaultTimeout(process.env.BASE?30000:10000);
    const errors=[],unexpected=[];
    p.on("pageerror",e=>errors.push(e.message));
    await p.route(url=>url.pathname==="/api/save",route=>{
      errors.push("unexpected cloud request");
      return route.abort();
    });
    // Observe every main-frame navigation, including transient pushState /
    // replaceState writes. Only an incoming bookmark may contain #scene.
    let expected=base, incoming;
    p.on("framenavigated",frame=>{
      if (frame!==p.mainFrame()) return;
      const url=frame.url();
      if (incoming && url===incoming) incoming=undefined;
      else if (url!==expected) unexpected.push(url);
    });
    const check=async label=>{
      assert.equal(await p.evaluate(()=>location.href),expected,label);
      assert.deepEqual(unexpected,[],label+" changed the address transiently");
      assert.deepEqual(errors,[],label);
    };
    const visit=async (url,bookmark="")=>{
      expected=url;
      incoming=bookmark?url+bookmark:undefined;
      await p.goto(incoming??url);
      await expectBuild(p);
    };
    const reload=async()=>{
      await p.reload();
      await expectBuild(p);
    };
    const button=(name,root=p)=>root.getByRole("button",{name,exact:true});
    const press=target=>handset?target.tap():target.click();
    const click=(name,root)=>press(button(name,root));
    const closed=()=>p.waitForFunction(()=>!history.state?.__wa2Back && !document.querySelector(".overlay"));
    const title=async label=>{
      await button("新游戏").waitFor();
      await closed();
      await check(label);
    };
    const line=async (scene,label)=>{
      await p.waitForFunction(id=>window.__wa2?.scene===id && !!window.__wa2.line,scene);
      await closed();
      await check(label);
      return p.evaluate(()=>({idx:window.__wa2.idx,text:window.__wa2.line}));
    };
    const exit=async()=>{
      await click("菜单");
      await click("回到标题");
      await title("return to title");
    };
    const slot=p.locator('.save-row[data-slot="0"]');
    const load=async()=>{
      await click("读档");
      await slot.waitFor();
      await check("load panel");
      await click("读",slot);
      assert.deepEqual(await line("1001","load manual save"),saved);
    };

    await visit(base);
    await title("title");
    await click("新游戏");
    await p.locator(".videohole").waitFor();
    await check("opening movie");
    await p.keyboard.press("Escape");
    const start=await line("1001","new game");
    await p.keyboard.press("Space");
    await p.waitForFunction(({idx,text})=>window.__wa2?.idx>idx && !!window.__wa2.line &&
      window.__wa2.line!==text,start);
    const saved=await line("1001","advance");
    await click("菜单");
    await click("存档");
    await click("存",slot);
    assert.equal(await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.0")).idx),saved.idx);
    await check("manual save");
    await click("关闭");
    await click("继续");
    assert.deepEqual(await line("1001","close menu"),saved);
    await exit();
    await reload();
    await title("refresh after exit");
    await load();
    await reload();
    assert.deepEqual(await line("1001","refresh after load"),saved);

    // A separately opened URL with a non-game fragment is still a title
    // entry. Its exact spelling, duplicate keys and escapes must survive.
    await visit(new URL("?from=reader%20test&ref=a&ref=b#about-us",base).href);
    await title("non-game URL");
    await load();
    await reload();
    assert.deepEqual(await line("1001","refresh with anchor"),saved);
    await exit();

    await visit(new URL("?from=bookmark%2Fone",base).href,"#scene=2003");
    const bookmark=await line("2003","consume legacy scene");
    await reload();
    assert.deepEqual(await line("2003","refresh legacy scene"),bookmark);
    await exit();
    console.log(engine.name(),"clean URL, manual save, title, reload, preserved anchor and legacy bookmark passed");
  } finally {await browser.close();}
}

try {
  for (const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium])
    await exercise(engine);
} finally {await server?.close();}
