// Observe the real PC7 WAIT. Keep both image responses pending until after
// advance so any second request cannot be hidden by the HTTP cache.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium} from "playwright-core";
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/chromium","/usr/bin/google-chrome"
].find(existsSync)});
const base=process.env.BASE??"http://localhost:4174/";
const shot=/\/(tak001111|b100401)\.(png|webp)(?:\?|$)/i;
const modes=["3g","4g","saver","2g","skip","cancel"];
async function check(mode) {
  const p=await browser.newPage({serviceWorkers:"block",hasTouch:true,isMobile:true,viewport:{width:390,height:844}});
  const requests=[],gate=Promise.withResolvers(),errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  p.setDefaultTimeout(12000);
  await p.addInitScript(mode=>{
    const link=Object.assign(new EventTarget(),{effectiveType:mode==="4g"?"4g":mode==="2g"?"2g":"3g",saveData:mode==="saver"});
    Object.defineProperty(navigator,"connection",{value:link});
    window.hints=[];
    const src=Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,"src");
    Object.defineProperty(HTMLImageElement.prototype,"src",{...src,set(value){
      if (/\/(tak001111|b100401)\.(png|webp)/i.test(value)) window.hints.push(this);
      src.set.call(this,value);
    }});
  },mode);
  await p.route(/\/assets\/audio\//,r=>r.abort());
  await p.route(/\.(?:png|webp)(?:\?|$)/i,async r=>{
    const url=r.request().url();
    const match=shot.exec(url);
    if (match && !url.includes("save-previews/")) {
      requests.push(match[1]);
      await gate.promise;
    }
    if (!p.isClosed()) await r.fulfill({contentType:"image/svg+xml",
      body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#176"/></svg>'});
  });
  try {
    await p.goto(base+"#scene=1002");
    await p.waitForFunction(()=>window.__wa2?.idx===8);
    if (mode==="skip") {
      await p.keyboard.press("Space");
      await p.waitForFunction(()=>window.__wa2.idx===14);
    } else if (mode==="saver" || mode==="2g") {
      await p.waitForTimeout(2350);
      assert.deepEqual(requests,[]);
      return;
    } else {
      await p.waitForTimeout(mode==="4g"?150:1100);
      assert.deepEqual(requests,[],mode+" competed with current shot");
      await p.waitForFunction(()=>window.hints.length===2);
      assert.equal(await p.evaluate(()=>window.__wa2.idx),8);
      if (mode==="cancel") {
        await p.evaluate(()=>{
          navigator.connection.saveData=true;
          navigator.connection.dispatchEvent(new Event("change"));
        });
        await p.waitForFunction(()=>window.hints.every(img=>!img.hasAttribute("src")));
        return;
      }
      await p.evaluate(()=>navigator.connection.dispatchEvent(new Event("change")));
      await p.keyboard.press("Space");
    }
    await p.waitForFunction(()=>window.__wa2.idx===14);
    gate.resolve();
    await p.waitForFunction(()=>window.__wa2.idx===16 && window.__wa2.line);
    assert.deepEqual(requests.sort(),["b100401","tak001111"]);
  } finally {
    gate.resolve();
    await p.close();
    assert.deepEqual(errors,[]);
  }
}
try {
  for (const mode of modes) { await check(mode); console.log("1002 WAIT",mode,"passed"); }
} finally { await browser.close(); }
