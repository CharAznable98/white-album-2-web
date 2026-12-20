// Keep the actual 2019 choice reachable with enlarged fonts, including
// when two earlier rows are locked. No locator.click() auto-scrolling.
import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import {chromium,firefox,webkit} from "playwright-core";
import {createServer} from "vite";
import {newRoute} from "../src/engine/flow.ts";
import {cursorAt} from "../src/engine/store.ts";

const server=process.env.BASE ? null : await createServer({
  logLevel:"error",server:{host:"127.0.0.1",port:0,hmr:false,watch:null}
});
await server?.listen();
const base=process.env.BASE??server.resolvedUrls.local[0];
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync);
const ops=JSON.parse(readFileSync("public/data/scenario/2019.json")).ops;
const idx=ops.findIndex(op=>op.t==="choice");
const cursor=cursorAt(ops[idx]);
const screens=[[320,568],[568,320],[240,432],[432,240],[280,653],[653,280],
  [200,320],[320,200],[844,390],[390,844],[500,500],[320,320],[360,640]];

async function check(browser,lang) {
  const page=await browser.newPage({hasTouch:true,viewport:{width:320,height:568},
    reducedMotion:"reduce",serviceWorkers:"block"});
  page.setDefaultTimeout(9500);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const view=page.locator(".story-choices");
  const rows=view.locator("button");
  const scope=lang==="cn"?"root":"root_jp";
  const open=async unlocked=>{
    const route=newRoute();
    if(unlocked) route.g[9]=route.g[10]=3;
    const save={idx,scope,cursor,route,scene:"2019",at:"",label:"",sprites:{},filter:null,bg:null};
    await page.evaluate(({save,lang})=>{
      localStorage.setItem("wa2.save.auto",JSON.stringify(save));
      localStorage.setItem("wa2.settings",JSON.stringify({textSize:150,lineSpacing:150,lang}));
    },{save,lang});
    await page.goto(base+"?fold="+Number(unlocked),{waitUntil:"domcontentloaded"});
    await page.getByRole("button",{name:/自动档/}).tap();
    await view.waitFor();
    assert.equal(await rows.count(),3);
    assert.deepEqual(await rows.evaluateAll(bs=>bs.map(b=>b.disabled)),[!unlocked,!unlocked,false]);
  };
  async function inspect([width,height]) {
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(done)))));
    const hit=await view.evaluate(el=>{
      const active=el.querySelector('button[data-highlighted="true"]');
      const a=el.getBoundingClientRect(), r=active.getBoundingClientRect();
      const x=r.x+r.width/2, y=(Math.max(a.top,r.top)+Math.min(a.bottom,r.bottom))/2;
      const bar=document.querySelector(".stage > .topbar").getBoundingClientRect();
      return {x,y,selected:[...el.children].indexOf(active),
        font:parseFloat(getComputedStyle(active).fontSize),
        visible:Math.min(a.bottom,r.bottom)-Math.max(a.top,r.top), h:r.height, room:a.height,
        excess:el.scrollHeight-el.clientHeight,
        target:active.contains(document.elementFromPoint(x,y)),
        clear:(bar.top>=a.bottom-.5 || bar.bottom<=a.top+.5 || bar.left>=a.right-.5 || bar.right<=a.left+.5),
        widthOk:[...el.children].every(b=>b.clientWidth>=44 && b.scrollWidth<=b.clientWidth+1)};
    });
    const where=[lang,width,height,JSON.stringify(hit)].join(" ");
    assert.equal(hit.selected,2,where);
    assert(hit.target && hit.clear && hit.widthOk && hit.font>=26 && hit.visible>=44,where);
    assert(hit.visible>=Math.min(hit.h,hit.room-10)-1,where);
    if(width===320 && height===568) assert(hit.excess<=1,where);
    return hit;
  }

  try {
    await page.goto(base+"?title=1",{waitUntil:"domcontentloaded"});
    await open(false);
    for(const size of screens) await inspect(size);
    const tap=async size=>{
      const {x,y}=await inspect(size);
      await page.touchscreen.tap(x,y);
      await page.waitForFunction(idx=>window.__wa2?.scene==="2019" && window.__wa2.idx>idx && !!window.__wa2.line,idx);
    };
    await tap([320,200]);
    await open(true);
    assert.equal(await rows.last().getAttribute("data-seen"),"true");
    await page.keyboard.press("ArrowUp");
    for(const size of screens) await inspect(size);
    // Allow deliberate touch scrolling back to an earlier choice.
    await inspect([320,200]);
    await view.evaluate(el=>{el.scrollTop=0;});
    await page.waitForFunction(()=>document.querySelector(".story-choices[data-below]:not([data-above])"));
    await tap([240,432]);

    // After arrow navigation a real mouse move must update Enter's target
    // too. In contrast, rotating the screen cannot change that selection.
    await page.setViewportSize({width:844,height:390});
    await open(true);
    await page.keyboard.press("ArrowUp");
    const box=await rows.nth(1).boundingBox();
    await page.mouse.move(0,0);
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.waitForFunction(()=>document.querySelector(".story-choices button:nth-child(2)")?.dataset.highlighted==="true");
    assert(await rows.nth(1).evaluate(button=>button===document.activeElement));
    await page.keyboard.press("Enter");
    await page.waitForFunction(()=>window.__wa2?.scene==="2501");
    assert.deepEqual(errors,[]);
    console.log(browser.browserType().name(),lang,"locked and previously selected answer visible and tappable",screens.length,"sizes");
  } finally {await page.close();}
}

try {
  for(const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]){
    const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
    try {for(const lang of ["cn","jp"]) await check(browser,lang);}
    finally {await browser.close();}
  }
} finally {await server?.close();}

