// Gate the two real title backgrounds. Check the intermediate layer and
// compare the final menu art over light and dark surfaces with the archive.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium} from "playwright-core";
import {newRoute} from "../src/engine/flow.ts";

const base=process.env.BASE??"http://localhost:4174/";
assert(["localhost","127.0.0.1"].includes(new URL(base).hostname));
const {titleAssets:a}=await (await fetch(new URL("data/manifest.json",base))).json();
assert(a?.rootPreview && a.icPreview && a.logo && !a.cn && !a.jp,"Use production media");
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync)});
const png=path=>path.replace(/\.webp$/,".png");
async function verify(bank,lang,mode) {
  const mobile=bank==="ic";
  const c=await browser.newContext({hasTouch:mobile,isMobile:mobile,serviceWorkers:"block",
    viewport:mobile?{width:390,height:844}:{width:1366,height:768}});
  const p=await c.newPage();
  p.setDefaultTimeout(10000);
  const gate=Promise.withResolvers(),requests=[],errors=[];
  const path=url=>new URL(url).pathname.slice(1);
  const art=[a[bank],a.logo];
  const preview=a[bank+"Preview"];
  p.on("pageerror",e=>errors.push(e.message));
  p.on("request",r=>{
    const key=path(r.url());
    if(/\/T0(000(-preview)?|010|100)\.(png|webp)$/.test(key))requests.push(key);
  });
  await p.route(/\/T0(000|010|100)\.webp$/,async r=>{
    const key=path(r.request().url());
    if(key===a[bank]) await gate.promise;
    if(mode==="broken" && key!==a[bank]) return r.fulfill({status:200,contentType:"image/webp",body:"broken"});
    await r.continue();
  });
  await p.addInitScript(({mode,lang,save})=>{
    if (save) localStorage.setItem("wa2.save.auto",JSON.stringify(save));
    localStorage.setItem("wa2.settings",JSON.stringify({lang}));
    if(mode==="saver") Object.defineProperty(navigator,"connection",{value:{saveData:true}});
  },{mode,lang,save:mobile?{scene:"1007",scope:"root",idx:4598,route:newRoute(),sprites:{},bg:null,
    filter:null,at:"",label:""}:null});
  try {
    await p.goto(base,{waitUntil:"domcontentloaded"});
    await p.waitForFunction(()=>document.querySelectorAll(".title-type").length===6 &&
      document.querySelector(".title-logo")?.naturalWidth>0);
    assert.equal(await p.locator(".title-bg").getAttribute("src"),a[bank]);
    if(mode==="saver")await p.waitForTimeout(240);
    else {
      await p.waitForFunction(name=>performance.getEntriesByName(new URL(name,location).href)
        .some(r=>r.encodedBodySize>0 && r.encodedBodySize<=16384),preview);
      assert(await p.evaluate(key=>{
        const plate=document.querySelector(".title-bg"),small=document.querySelector(".title-poster");
        const rect=el=>JSON.stringify(el.getBoundingClientRect());
        return !plate.complete && rect(plate)===rect(small) && getComputedStyle(small).backgroundImage.includes(key);
      },preview));
    }
    const first=p.getByRole("button",{name:"新游戏",exact:true});
    await first.click({trial:true});
    gate.resolve();
    await p.waitForFunction(()=>document.querySelector(".title-bg")?.naturalWidth===1280 &&
      !document.querySelector(".title-poster"));
    const wanted=mode==="saver"?[...art]:[...art,preview];
    if(mode==="broken")wanted.push(png(a.logo));
    assert.deepEqual(requests.sort(),wanted.sort());
    const mismatch=await p.evaluate(async originals=>{
      const images=[".title-bg",".title-logo"].map(s=>document.querySelector(s));
      const pixels=async (img,fill)=>{
        await img.decode();
        const canvas=document.createElement("canvas");
        canvas.width=img.naturalWidth;
        canvas.height=img.naturalHeight;
        const ctx=canvas.getContext("2d",{willReadFrequently:true});
        if(fill) {
          ctx.fillStyle=fill;
          ctx.fillRect(0,0,canvas.width,canvas.height);
        }
        ctx.drawImage(img,0,0);
        return ctx.getImageData(0,0,canvas.width,canvas.height).data;
      };
      for(const [i,img] of images.entries()) {
        const ref=new Image();
        ref.src=originals[i];
        // The build checks the unassociated source channels. Chromium
        // premultiplies WebP with truncation and PNG with rounding. Read
        // composited RGB, not unpremultiplied near-zero alpha noise.
        for(const fill of [null,"#253e5e","#fff"]) {
          const [actual,expected]=await Promise.all([pixels(img,fill),pixels(ref,fill)]);
          if (actual.length!==expected.length) return [originals[i],img.src,img.naturalWidth,img.naturalHeight,ref.naturalWidth,ref.naturalHeight];
          for (let j=0;j<actual.length;j+=4) {
            if (actual[j+3]!==expected[j+3]) return originals[i]+" alpha";
            if (!fill && actual[j+3]<255) continue;
            const tolerance=fill && i>0 ? 1 : 0;
            for(let k=j;k<j+3;k++)
              if(Math.abs(actual[k]-expected[k])>tolerance) return originals[i]+" "+fill+" "+k;
          }
        }
      }
      return null;
    },art.map(png));
    assert.equal(mismatch,null);
    assert.deepEqual(errors,[]);
    console.log(bank,lang,mode,"title camera, hit test, transfer counts, alpha and light/dark composites passed");
  } finally {gate.resolve();await c.close();}
}
try {
  await verify("root","cn","normal");
  await verify("ic","jp","normal");
  await verify("root","jp","saver");
  await verify("ic","cn","broken");
} finally {await browser.close();}
