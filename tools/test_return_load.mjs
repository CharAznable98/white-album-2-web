// Exercise the local save path, which must not depend on a cloud import or
// downloading the caller while the player is in the middle of a subscene.
import {chromium,firefox,webkit} from "playwright-core";
import {existsSync,readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {cursorAt,isSave} from "../src/engine/store.ts";
import {newRoute} from "../src/engine/flow.ts";
import {previewFast} from "./preview_fast.mjs";
import {expectBuild} from "./expect_build.mjs";

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const get=id=>JSON.parse(readFileSync("public/data/scenario/"+id+".json")).ops;
const engines=process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium];
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/chromium"].find(existsSync);
async function check(engine){
  const browser=await engine.launch(engine===chromium?{executablePath:chrome}:{});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:"reduce",hasTouch:true,serviceWorkers:"block"});
    page.setDefaultTimeout(10000);
    const errors=[],parents=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("request",r=>{
      if(/\/data\/(?:scripts\/root|scenario)\/301[45]\.(?:txt|json)/.test(r.url()))parents.push(r.url());
    });
    await page.addInitScript(()=>Object.defineProperty(navigator,"connection",{value:{saveData:true}}));
    await page.goto(base);
    await expectBuild(page);
    const slot=()=>page.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
    const enter=async save=>{
      assert(isSave(save));
      await page.evaluate(save=>{
        localStorage.setItem("wa2.save.auto",JSON.stringify(save));
        localStorage.setItem("wa2.settings",JSON.stringify({textSpeed:48,timedDialogue:false}));
      },save);
      await page.goto(new URL("?title=1",base).href);
      parents.length=0;
      await page.getByRole("button",{name:/自动档/}).tap();
    };
    for(const scene of ["3014_2","3014_3"]){
      const ops=get(scene),idx=ops.findLastIndex(op=>op.t==="line");
      const call=parent=>({scene:parent,idx:get(parent).findIndex(op=>op.t==="call" && op.scene===scene)+1,
        pick:parent==="3014"?2:0});
      for(const parent of ["3014","3015"]){
        const route=newRoute([21]);
        route.g[25]=parent==="3014"?2:1;
        const save={scene,idx,scope:"root",route,sprites:{},positions:{},bg:null,filter:null,at:new Date().toISOString(),label:"test"};
        const wrong=call(parent==="3014"?"3015":"3014");
        const damaged={...save,version:1,cursor:cursorAt(ops[idx]),route:{...route,stack:[wrong]}};
        await enter(damaged);
        const alert=page.getByRole("alertdialog");
        await alert.getByText("存档不兼容",{exact:false}).waitFor();
        assert.deepEqual(await slot(),damaged);
        assert.deepEqual(parents,[]);
        await alert.getByRole("button",{name:"返回标题"}).tap();
        await page.locator(".title-cloud").waitFor();
        await enter(save);
        await page.locator(".dialogue.revealed").waitFor();
        const repaired=await slot();
        assert.equal(repaired.scene,scene);
        assert.deepEqual(repaired.route.stack,[call(parent)]);
        assert.deepEqual(parents,[],"validation fetched a parent scene");
        await page.keyboard.press("Enter");
        await page.waitForFunction(parent=>window.__wa2?.scene===parent && !!window.__wa2.line,parent);
        const returned=await slot();
        assert.equal(returned.scene,parent);
        assert.equal(returned.route.pick,call(parent).pick);
        assert.deepEqual(returned.route.stack,[]);
        console.log(engine.name(),scene,"returned",parent,returned.idx);
      }
    }
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
}
try{for(const engine of engines) await check(engine);}
finally{await server?.close();}
