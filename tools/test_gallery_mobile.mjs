// Use real scene identifiers only. No gallery or title art leaves the server.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { chromium, firefox, webkit } from "playwright-core";
import { SHELF_KEY } from "../src/engine/gallery.ts";
import { previewFast } from "./preview_fast.mjs";

const manifest=JSON.parse(readFileSync("public/data/manifest.json"));
const paths=manifest.bgs.bak.filter(id=>/^b[12]\d{5}$/.test(id)).sort()
  .map(id=>"/assets/bgs/bak/"+id+".png");
assert(paths.length>300);
const portrait={width:390,height:844}, landscape={width:844,height:390};
const server=process.env.BASE ? null : await previewFast(0);

async function check(engine) {
  const browser=await engine.launch(engine===chromium?{executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)}:{});
  try {
    const p=await browser.newPage({viewport:portrait,hasTouch:true,isMobile:engine!==firefox,serviceWorkers:"block"});
    p.setDefaultTimeout(5000);
    const errors=[],requests=[];
    p.on("pageerror",e=>errors.push(e.message));
    await p.addInitScript(({key,paths})=>{
      localStorage.setItem(key,JSON.stringify(paths.map(path=>"root|"+path.slice(1))));
    },{key:SHELF_KEY,paths});
    await p.route("**/*",route=>{
      const req=route.request(),url=new URL(req.url());
      if(req.resourceType()!=="image" && !/\.(png|webp|jpe?g|svg)$/i.test(url.pathname)) return route.continue();
      if(paths.includes(url.pathname)) requests.push(url.pathname+url.search);
      if(url.pathname===paths[0] && !url.search) return route.fulfill({status:503,body:"offline"});
      return route.fulfill({contentType:"image/svg+xml",body:
        '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#406a90"/></svg>'});
    });
    const button=name=>p.getByRole("button",{name,exact:true});
    const tiles=p.locator(".album-grid button");
    const photo=p.locator(".album-photo img");
    const visible=async(index,focused=false)=>{
      await p.waitForFunction(({index,focused})=>{
        const tile=document.querySelectorAll(".album-grid button")[index];
        if(!tile || (focused && document.activeElement!==tile)) return false;
        const box=tile.getBoundingClientRect();
        return tile.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)) &&
          tile.querySelector("img").naturalWidth===1280;
      },{index,focused});
    };
    await p.goto(process.env.BASE ?? server.resolvedUrls.local[0]);
    await button("回想").tap();
    await button("CC / Coda").tap();
    await button("场景").tap();
    assert.equal(await tiles.count(),paths.length);
    await visible(1);
    await tiles.first().locator('img[alt="预览加载失败"]').waitFor();
    const initial=requests.length;
    assert(initial>0 && initial<=16,"large cold gallery transfer: "+initial);
    await tiles.first().tap();
    await button("重新加载").waitFor();
    await p.keyboard.press("Tab");
    assert.equal(await button("重新加载").evaluate(el=>document.activeElement===el),true);
    await p.keyboard.press("Enter");
    await photo.waitFor();
    assert(requests.some(r=>r.startsWith(paths[0]+"?wa2-retry=")));
    assert.equal(await button("返回").evaluate(el=>document.activeElement===el),true);
    await p.keyboard.press("Escape");
    await visible(0,true);

    await tiles.nth(210).evaluate(el=>el.scrollIntoView({block:"center"}));
    await visible(210);
    for(const size of [landscape,{width:568,height:320},{width:568,height:255},
        {width:320,height:568},landscape]) {
      await p.setViewportSize(size);
      await visible(210);
    }
    await tiles.nth(210).tap();
    await photo.waitFor();
    await p.keyboard.press("ArrowRight");
    await button("下一张").tap();
    await photo.waitFor();
    assert.equal(await photo.getAttribute("src"),paths[212].slice(1));
    await p.setViewportSize(portrait);
    await p.keyboard.press("Escape");
    await visible(212,true);
    await p.keyboard.press("ArrowRight");
    await visible(213,true);
    const search=p.getByRole("searchbox");
    await search.fill("10");
    await p.waitForFunction(()=>document.querySelector(".album-scroll").scrollTop===0);
    await search.fill("");
    await visible(0);
    const roundTrip=requests.length;
    assert(roundTrip<50,"unbounded image downloads during rotation/search: "+roundTrip);
    await tiles.first().focus();
    await p.keyboard.press("End");
    await visible(paths.length-1,true);
    await p.keyboard.press("Enter");
    await photo.waitFor();
    await p.keyboard.press("ArrowRight");
    await button("重新加载").waitFor();
    await button("返回").tap();
    assert(await tiles.first().evaluate(el=>document.activeElement===el));
    await p.keyboard.press("End");
    await visible(paths.length-1,true);
    await p.keyboard.press("Home");
    assert(await tiles.first().evaluate(el=>document.activeElement===el));
    assert.deepEqual(errors,[]);
    console.log(engine.name(),{scenes:paths.length,initial,roundTrip},"rotation, retry, touch and keyboard passed");
  } finally {
    await browser.close();
  }
}

try {
  await check(chromium);
  if(existsSync(firefox.executablePath())) await check(firefox);
  if(existsSync(webkit.executablePath())) await check(webkit);
} finally {
  await server?.close();
}
