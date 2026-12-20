// A read-only release check. Use a clean profile and never transfer local saves.
import {chromium} from "playwright-core";
import {readFileSync,existsSync} from "node:fs";
import assert from "node:assert/strict";

const target=new URL(process.env.BASE??"https://white-album-2-web.pages.dev/");
const local=readFileSync("dist/index.html","utf8");
const version=local.match(/name="wa2-build" content="(\d+)"/)?.[1];
assert(version,"Build dist before checking the release");
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});
try {
  const p=await browser.newPage({viewport:{width:1366,height:768},hasTouch:true,locale:"zh-CN",reducedMotion:"reduce"});
  p.setDefaultTimeout(20000);
  const errors=[];
  const analytics=process.argv.includes("--analytics");
  const beacon=analytics ? p.waitForResponse(r=>{
    const url=new URL(r.url());
    return r.request().method()==="POST" && url.pathname.startsWith("/cdn-cgi/rum") &&
      [target.host,"cloudflareinsights.com"].includes(url.host);
  },{timeout:35000}).catch(()=>null) : null;
  p.on("pageerror",e=>errors.push(e.message));
  p.on("response",r=>{if(r.status()>=400)errors.push([r.status(),new URL(r.url()).pathname]);});
  const response=await p.goto(target.href,{waitUntil:"domcontentloaded",timeout:45000});
  assert.equal(response?.status(),200);
  assert.equal(new URL(p.url()).origin,target.origin);
  assert.equal(await p.locator('meta[name="wa2-build"]').getAttribute("content"),version);
  for(const [,file] of local.matchAll(/(?:href|src)="(\/assets\/index-[^"]+\.(?:css|js))"/g))
    assert.equal(await p.locator('[src="'+file+'"],[href="'+file+'"]').count(),1,file);
  await p.waitForFunction(()=>document.querySelectorAll(".title-type").length===6 &&
    [...document.querySelectorAll(".title-wrap img")].every(i=>i.naturalWidth>0));
  await p.waitForFunction(()=>navigator.serviceWorker.controller?.state==="activated");
  assert.equal(await p.evaluate(async()=>new URL((await navigator.serviceWorker.ready).active.scriptURL).searchParams.get("v")),version);
  for(const [width,height,button] of [[1366,768,"设定"],[390,844,"读档"],[844,390,"章节选择"]]){
    await p.setViewportSize({width,height});
    await p.getByRole("button",{name:button,exact:true}).tap();
    const panel=p.getByRole("dialog",{name:button,exact:true});
    await panel.waitFor();
    assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await panel.getByRole("button",{name:"关闭",exact:true}).click();
    await panel.waitFor({state:"detached"});
  }
  assert.deepEqual(errors,[]);
  console.log(target.host,version,"HTML, JS, CSS, title artwork, active worker and desktop / portrait / landscape menus passed");
  if(analytics){
    assert.equal(await p.locator('script[src^="https://static.cloudflareinsights.com/beacon"]').count(),1);
    const ack=await beacon;
    assert(ack?.ok(),"Web Analytics did not acknowledge the visit");
    console.log(target.host,"Web Analytics POST",ack.status());
  }
  if(process.argv.includes("--story")){
    await p.setViewportSize({width:390,height:844});
    await p.goto(new URL("#scene=2003",target).href);
    const dialogue=p.locator(".dialogue.revealed .dialogue-body");
    await dialogue.waitFor();
    const first=await dialogue.innerText();
    const strip=p.locator(".topbar button");
    assert.equal(await strip.count(),5);
    await p.getByRole("button",{name:"菜单",exact:true}).tap();
    await p.locator(".reading-menu").waitFor();
    assert.equal(await p.locator(".save-library").count(),0);
    await p.getByRole("button",{name:"存档",exact:true}).tap();
    await p.locator(".save-overlay .save-row").first().waitFor();
    await p.goBack();
    await p.locator(".reading-menu").waitFor();
    await p.goBack();
    await p.locator(".menu-overlay").waitFor({state:"detached"});
    assert.equal(await p.evaluate(()=>window.__wa2.idx),15);
    assert.equal(first.replace(/\s+/g,""),"「是吗…对方给你打电话了啊。太好了呢，美穗子」");
    const plays=await p.evaluate(()=>window.__wa2.voicePlays);
    await p.getByRole("button",{name:"重听本句"}).tap();
    await p.waitForFunction(n=>window.__wa2.voicePlays>n,plays);
    await p.setViewportSize({width:844,height:390});
    await p.locator('.topbar[data-layout="rail"]').waitFor();
    assert.equal(await strip.count(),5);
    await p.getByRole("button",{name:"菜单",exact:true}).tap();
    await p.locator(".reading-menu").waitFor();
    await p.getByRole("button",{name:"读档",exact:true}).tap();
    await p.locator(".save-overlay .save-row").first().waitFor();
    await p.keyboard.press("Escape");
    await p.locator(".save-overlay").waitFor({state:"detached"});
    await p.locator(".reading-menu .resume").tap();
    await p.locator(".menu-overlay").waitFor({state:"detached"});
    assert.equal((await dialogue.innerText()).replace(/\s+/g,""),first.replace(/\s+/g,""));
    await p.keyboard.press("q");
    await p.waitForFunction(()=>!!localStorage.getItem("wa2.save.quick"));
    await p.keyboard.press("Enter");
    await p.waitForFunction(()=>window.__wa2.idx!==15 && !!window.__wa2.line);
    await p.keyboard.press("l");
    await p.waitForFunction(()=>window.__wa2.idx===15 && !!window.__wa2.line);
    await dialogue.waitFor();
    assert.equal((await dialogue.innerText()).replace(/\s+/g,""),first.replace(/\s+/g,""));
    assert.deepEqual(errors,[]);
    console.log(target.host,"scene 2003 Chinese dialogue, voice replay, rotation and quick save/load passed");
  }
} finally {await browser.close()}
