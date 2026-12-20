/** Calendar cards use the four existing system sheets. No story art is opened. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { calendarFace, digits, weekdays, calendarPose } from "../src/engine/calendar.ts";
import { Runner } from "../src/engine/runner.ts";
import { newRoute } from "../src/engine/flow.ts";

const read=key=>JSON.parse(readFileSync("public/data/"+key+".json","utf8"));
const cards=[], manifest=read("manifest");
for (const scene of manifest.scripts.root) {
  const p=read("scenario/"+scene);
  for (const [idx,op] of p.ops.entries()) {
    if (op.rec?.ev!=="cal") continue;
    const r=new Runner();
    r.load(scene,readFileSync("public/data/scripts/root/"+scene+".txt","utf8"),p,newRoute(),idx);
    let wait;
    for(let i=0;i<10 && !r.pendingCal;i++){
      const step=r.step(true);
      wait=step;
      if(step.kind!=="wait") break;
    }
    const card=r.pendingCal;
    assert.deepEqual({ev:"cal",...card},{scene,...op.rec});
    if(card.mode) {
      assert.equal(wait.calendar,card);
      assert.equal(wait.ms,181*1000/60);
      assert.equal(r.idx,idx+1);
    } else assert.equal(wait.calendar,undefined);
    const face=calendarFace(card);
    assert.match(face.date,/^20\d\d\/(0[1-9]|1[012])\/(0[1-9]|[12]\d|3[01])$/);
    assert.match(face.label,/^\d{4}年\d{1,2}月\d{1,2}日( 星期[日一二三四五六])?$/);
    assert(face.background.endsWith(scene.startsWith("3") ? "01.png" : "00.png"));
    cards.push(card);
  }
}
assert.deepEqual(calendarPose(0),{x:276,y:176,plate:0,ink:1,length:0,offset:0});
assert.deepEqual(calendarPose(45),{x:254,y:176,plate:1,ink:1,length:640,offset:0});
assert.deepEqual(calendarPose(90),{x:231,y:176,plate:1,ink:1,length:1280,offset:0});
assert.deepEqual(calendarPose(135),{x:209,y:176,plate:192/255,ink:128/255,length:1280,offset:640});
assert.deepEqual(calendarPose(150),{x:201,y:176,plate:128/255,ink:0,length:1280,offset:1280});
assert.equal(calendarPose(180).plate,0);
assert.equal(cards.length,232);
assert.equal(cards.filter(c=>c.mode===1).length,189);
assert.equal(cards.filter(c=>c.mode===0).length,43);
assert.equal(cards.filter(c=>c.dow===-1).length,229);
const cardOf=scene=>cards.find(c=>c.scene===scene);
assert.equal(calendarFace(cardOf("2001")).label,"2010年11月24日 星期三");
assert.equal(calendarFace(cardOf("3110")).label,"2013年3月23日 星期日");
assert.equal(calendarFace(cardOf("3211")).label,"2013年3月8日 星期六");
const special=cards.find(c=>c.dow===7);
assert.equal(calendarFace(special).label,"2013年3月1日");
const typo=cards.find(c=>c.y===201);
assert.equal(typo.scene,"2029");
assert.equal(calendarFace(typo).label,"2011年1月29日 星期六");
assert.equal(typo.y,201);
assert.equal(cards.filter(c=>calendarFace(c).label==="2013年2月29日 星期五").length,4);

const sheets=new Map([
  [calendarFace(cardOf("2001")).background,[1280,720]],
  [calendarFace(cardOf("3110")).background,[1280,720]],
  [digits,[472,48]], [weekdays,[728,32]],
]);
for(const [file,expected] of sheets){
  const png=readFileSync("public/"+file);
  assert.equal(png.toString("ascii",1,4),"PNG");
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],expected);
  assert(manifest.bgs.root.includes(file.split("/").at(-1).split(".")[0]));
}
console.log("Calendar events, chapter artwork, explicit weekdays and story dates passed",cards.length);

if (process.argv.includes("--browser")) {
  const { chromium }=await import("playwright-core");
  const { build }=await import("esbuild");
  const {outputFiles}=await build({
    stdin:{contents:[
      'import { createRoot } from "react-dom/client";',
      'import { Calendar } from "./src/ui/Calendar.tsx";',
      'const root=createRoot(document.querySelector(".stage"));',
      'window.show=(card,compact)=>root.render(<Calendar card={card} reduced compact={compact}/>);'
    ].join("\n"),loader:"tsx",resolveDir:process.cwd()},
    bundle:true,write:false,outfile:"calendar-test.js",jsx:"automatic",
  });
  const executablePath=process.env.CHROME || [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ].find(existsSync);
  const browser=await chromium.launch({executablePath});
  try {
    const page=await browser.newPage();
    const requested=new Set();
    await page.route("**/*",route=>{
      const file=new URL(route.request().url()).pathname.slice(1);
      if(!file) return route.fulfill({contentType:"text/html",body:'<!doctype html><div class="stage"></div>'});
      if(!sheets.has(file)) return route.abort();
      requested.add(file);
      return route.fulfill({path:"public/"+file,contentType:"image/png"});
    });
    await page.goto("https://calendar.test/");
    await page.addStyleTag({path:"src/styles.css"});
    for(const file of outputFiles){
      if(file.path.endsWith(".css")) await page.addStyleTag({content:file.text});
      else await page.addScriptTag({content:file.text});
    }
    for(const [width,height] of [[1280,720],[844,390],[390,844],[320,568],[1024,1366]]){
      await page.setViewportSize({width,height});
      for(const [card,compact] of [[cardOf("2001"),false],[cardOf("3110"),false],[cardOf("3110"),true],[special,false]]){
        await page.evaluate(([c,s])=>window.show(c,s),[card,compact]);
        const small=compact || card.mode===0;
        const layer=page.locator('.story-date[data-compact="'+small+'"]');
        await layer.getByText(calendarFace(card).label,{exact:true}).waitFor({state:"attached"});
        const strip=layer.locator(".story-date-strip");
        const rect=await strip.boundingBox();
        assert(rect && rect.width>100 && rect.height>=12);
        assert(rect.x>=0 && rect.y>=0 && rect.x+rect.width<=width && rect.y+rect.height<=height);
        assert.equal(await strip.locator("image").count(),card.dow===7 ? 10 : 11);
        assert.equal(await layer.evaluate(e=>getComputedStyle(e).pointerEvents),"none");
        assert.equal(await layer.evaluate(e=>getComputedStyle(e).animationName),"none");
      }
    }
    assert.deepEqual(requested,new Set(sheets.keys()));
    console.log("Calendar rendering, responsive layout and reduced motion passed");
  } finally { await browser.close(); }
}
