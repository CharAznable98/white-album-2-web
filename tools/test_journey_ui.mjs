import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { beforeStop } from "./story_fixture.mjs";
const b=await chromium.launch({executablePath:process.env.CHROME??"C:/Program Files/Google/Chrome/Application/chrome.exe"});
const base=process.env.BASE??"http://localhost:4174/";
try {
  const p=await b.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,reducedMotion:"reduce"});
  p.setDefaultTimeout(9000);
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  const btn=(name)=>p.getByRole("button",{name,exact:true});
  const view=()=>p.locator(".journey");
  const open=async()=>{await btn("菜单").tap(); await btn("路线图").tap()};
  await p.goto(base);
  await btn("读档").tap();
  await btn("路线图").tap();
  await p.getByText(/到达第一个分支后/).waitFor();
  await btn("关闭").tap();
  await beforeStop(p);
  await p.keyboard.press("Space");
  await p.waitForFunction(()=>window.__wa2?.choices===3);
  const options=await p.evaluate(()=>window.__wa2.options);
  await open();
  for(const text of options) assert(!(await view().innerText()).includes(text));
  await p.keyboard.press("Escape");
  await p.keyboard.press("Escape");
  await p.locator(".story-choices button").nth(2).tap();
  await p.waitForFunction(()=>!!window.__wa2?.line);
  for(let i=0;i<40&&!await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")).cursor.kind==="choice");i++)
    await p.keyboard.press("Space");
  await p.waitForFunction(()=>window.__wa2?.choices===2);
  await p.reload();
  await p.waitForFunction(()=>window.__wa2?.choices===2);
  await open();
  const firstPick=view().locator(".journey-path button").first();
  assert((await firstPick.innerText()).includes(options[2]));
  assert(!(await view().innerText()).includes(options[0]));
  await firstPick.tap();
  assert((await view().locator(".journey-branches").innerText()).includes(options[2]));
  for(const [width,height] of [[320,568],[390,844],[844,390],[1366,768]]){
    await p.setViewportSize({width,height});
    assert(await view().evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  }
  await p.setViewportSize({width:390,height:844});
  await btn("回到此分支").tap();
  await p.waitForFunction(()=>window.__wa2?.choices===3);
  assert.deepEqual(await p.evaluate(()=>window.__wa2.options),options);
  await p.keyboard.press("Enter");
  await p.waitForFunction(()=>window.__wa2?.scene==="2401" && !!window.__wa2?.line);
  await p.goto(base+"?library");
  await btn("读档").tap();
  await btn("路线图").tap();
  const chart=await view().innerText();
  assert(chart.includes(options[0]) && chart.includes(options[2]) && !chart.includes(options[1]));
  assert.equal(await view().locator("select[aria-label=已到达的分支] option").count(),2);
  assert.deepEqual(errors,[]);
  console.log("Journey UI: real 2019 traversal, no unseen options, reload, earlier choice → 2401 and title persistence passed");
} finally {await b.close();}
