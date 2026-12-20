/** Isolated Chrome check using the actual snow atlas. No title or story art. */
import assert from "node:assert/strict";
import { existsSync,readFileSync } from "node:fs";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const bundle=await build({
  stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
    import {createRoot} from "react-dom/client";
    import {StrictMode} from "react";
    import {TitleSnow} from "./src/ui/TitleSnow";
    const root=createRoot(document.querySelector("main"));
    root.render(<StrictMode><TitleSnow /></StrictMode>);
    window.unmount=()=>root.unmount();
  `},
  jsx:"automatic",bundle:true,write:false,define:{__PAGES__:"false"},
});
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});
try {
  for (const mobile of [false,true]) {
    const page=await browser.newPage({hasTouch:mobile,reducedMotion:"reduce",
      viewport:mobile?{width:390,height:844}:{width:1440,height:900}});
    let requests=0;
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.route("**/*",r=>{
      const url=new URL(r.request().url());
      if (url.origin!=="http://snow.test") return r.abort();
      if (url.pathname==="/") return r.fulfill({contentType:"text/html",body:"<!doctype html><main></main>"});
      if (url.pathname==="/data/manifest.json") {
        return r.fulfill({contentType:"application/json",body:readFileSync("public/data/manifest.json")});
      }
      if (url.pathname==="/assets/bgs/root/weather.png") {
        requests++;
        return r.fulfill({contentType:"image/png",body:readFileSync("public"+url.pathname)});
      }
      return r.abort();
    });
    await page.goto("http://snow.test");
    await page.evaluate(()=>{
      Object.defineProperty(navigator,"hardwareConcurrency",{value:8});
      const proto=CanvasRenderingContext2D.prototype;
      const clear=proto.clearRect,draw=proto.drawImage;
      window.framesDrawn=0;
      proto.clearRect=function(...args) {
        window.framesDrawn++;
        window.sizes=[];
        return clear.apply(this,args);
      };
      proto.drawImage=function(...args) {
        window.sizes.push(args[7]);
        return draw.apply(this,args);
      };
    });
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.waitForFunction(()=>window.sizes?.length>0);
    const pixels=await page.evaluate(()=>{
      const canvas=document.querySelector("canvas.title-snow[aria-hidden=true]");
      const data=canvas.getContext("2d").getImageData(0,0,1280,720).data;
      let clear=0,white=0;
      for (let i=0;i<data.length;i+=4) {
        if (!data[i+3]) clear++;
        else if (data[i]===255 && data[i+3]>32) white++;
      }
      return {clear,white,count:window.sizes.length,max:Math.max(...window.sizes)};
    });
    assert(pixels.clear>700000 && pixels.white>100,"transparent field with visible snow");
    assert(pixels.count>(mobile?100:220) && pixels.max<=(mobile?36:18),"appropriate density");
    const still=async()=>{
      const before=await page.evaluate(()=>window.framesDrawn);
      await page.waitForTimeout(140);
      assert.equal(await page.evaluate(()=>window.framesDrawn),before);
    };
    const moving=async()=>{
      const before=await page.evaluate(()=>window.framesDrawn);
      await page.waitForFunction(n=>window.framesDrawn>=n+3,before,{timeout:3000});
    };
    await still();
    await page.emulateMedia({reducedMotion:"no-preference"});
    await moving();
    await page.evaluate(()=>document.body.insertAdjacentHTML("beforeend","<div class=overlay></div>"));
    await still();
    await page.evaluate(()=>document.querySelector(".overlay").remove());
    await moving();
    await page.evaluate(()=>document.body.appendChild(document.createElement("dialog")).showModal());
    await still();
    await page.evaluate(()=>document.querySelector("dialog").close());
    await moving();
    await page.evaluate(()=>{
      Object.defineProperty(document,"hidden",{configurable:true,value:true});
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await still();
    await page.evaluate(()=>{
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await moving();
    await page.evaluate(()=>window.unmount());
    await still();
    assert.equal(requests,1);
    assert.deepEqual(errors,[]);
    await page.close();
    console.log(mobile?"Mobile":"Desktop","title snow: still, modal, visibility, cleanup passed",pixels);
  }
} finally {await browser.close();}
