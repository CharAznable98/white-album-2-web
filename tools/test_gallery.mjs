import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { gallery, rememberArtwork, SHELF_KEY } from "../src/engine/gallery.ts";

const manifest=JSON.parse(readFileSync("public/data/manifest.json"));
const storage=new Map();
let writes=0;
globalThis.localStorage={ getItem:k=>storage.get(k)??null, setItem:(k,v)=>{storage.set(k,v); writes++;} };
assert.equal(gallery(manifest,"ic").cg.length,0);
assert.equal(gallery(manifest,"root").cg.length,0);
assert(gallery(manifest,"root").music.some(t=>t.id===1&&t.tail));
for (const name of ["tv100100","sys_00000","v100200_chr","T0000"]) rememberArtwork("ic","assets/bgs/ic/"+name+".png");
assert.equal(writes,0);
// Only metadata in Node. Never request or display this CG in a browser.
for(let i=0;i<100;i++) rememberArtwork("ic","assets/bgs/ic/v100100.png");
assert.equal(writes,1);
assert.match(gallery(manifest,"ic").cg[0].preview,/\/ic\/tv100100\.png$/);
assert.match(gallery(manifest,"ic").cg[0].image,/\/ic\/v100100\.png$/);
assert.equal(gallery(manifest,"root").cg.length,0);
storage.set(SHELF_KEY,JSON.stringify(["root|https://example.invalid/x","root|assets/bgs/root/v299999.png"]));
assert.equal(gallery(manifest,"root").cg.length,0);
storage.set(SHELF_KEY,JSON.stringify(["ic|assets/bgs/ic/v101301.png","ic|assets/bgs/ic_bak/b103103.png"]));
assert.deepEqual(gallery(manifest,"ic").cg.map(c=>c.image),["assets/bgs/ic/v101301.png"]);
assert(gallery(manifest,"ic").scenes.some(c=>c.image==="assets/bgs/ic_bak/b103103.png"));
rememberArtwork("ic","assets/bgs/root/v101301.png");
rememberArtwork("ic","assets/bgs/bak/b103103.png");
assert.deepEqual(gallery(manifest,"ic").cg.map(c=>c.image),["assets/bgs/root/v101301.png"]);
assert.deepEqual(gallery(manifest,"ic").scenes.filter(c=>c.id==="b103103").map(c=>c.image),
  ["assets/bgs/bak/b103103.png"]);

const base=process.env.BASE??"http://localhost:4174/";
const exe=process.env.CHROME||["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const browser=await chromium.launch({executablePath:exe});
try {
  const page=await browser.newPage({ viewport:{ width:390,height:844 },hasTouch:true,isMobile:true });
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const requested=[];
  await page.route("**/assets/bgs/**",async route=>{
    const path=new URL(route.request().url()).pathname;
    requested.push(path);
    if (/\/t?v\d{6}/i.test(path)) return route.abort();
    return route.continue();
  });
  page.setDefaultTimeout(4500);
  const button=name=>page.getByRole("button",{name,exact:true});
  await page.goto(base);
  await button("回想").click();
  await page.getByText("尚未解锁 CG").waitFor();
  await button("CC / Coda").click();
  await page.getByText("尚未解锁 CG").waitFor();
  await button("场景").click();
  await button("学校走廊").click();
  const image=page.locator(".album-photo img");
  await image.evaluate(i=>i.decode());
  assert.equal(await image.evaluate(i=>i.naturalWidth),1280);
  assert.match(await image.getAttribute("src"),/\/bak\/b100700\.png$/);
  await page.keyboard.press("ArrowRight");
  assert.match(await image.getAttribute("src"),/\/bak\/b101300\.png$/);
  await page.keyboard.press("Escape");
  await button("IC").click();
  await button("音乐").click();
  await page.locator(".album-music button").first().click();
  await page.getByText("播放中",{exact:true}).waitFor();
  await button("停止播放").click();
  await page.getByText("选择曲目试听").waitFor();
  for (const [width,height] of [[320,568],[390,844],[844,390],[768,1024],[1366,768]]) {
    await page.setViewportSize({width,height});
    for (const category of ["CG","场景","音乐"]) {
      await button(category).click();
      const valid=await page.locator(".album").evaluate(el=>[el,...el.querySelectorAll("header,.album-bar,.album-scroll,footer")].every(
        n=>n.scrollWidth<=n.clientWidth+1 && n.clientHeight>0));
      assert(valid,width+"x"+height+" "+category);
    }
  }
  await button("关闭").click();
  await page.locator(".album").waitFor({state:"detached"});
  assert.deepEqual(requested.filter(p=>/\/t?v\d{6}/i.test(p)),[]);
  assert.deepEqual(errors,[]);
  console.log("Gallery metadata, locked-art privacy, keyboard zoom, music and five viewport layouts passed");
} finally {await browser.close();}
