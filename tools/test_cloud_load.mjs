import {chromium} from "playwright-core";
import {existsSync,readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {credentials,cloudAccount} from "../src/engine/cloudSave.ts";
import {newRoute} from "../src/engine/flow.ts";
import {cursorAt,isSave,MANUAL_KEYS} from "../src/engine/store.ts";
const base=new URL(process.env.BASE);
assert.equal(base.hostname,"127.0.0.1");
const native=globalThis.fetch;
globalThis.fetch=(path,init)=>native(new URL(path,base),init);
const name="bench_"+crypto.randomUUID().slice(0,12),password=crypto.randomUUID();
const api=await cloudAccount(await credentials(name,password,true));
const entries={},at=new Date().toISOString();
let n=0;
for(const scene of JSON.parse(readFileSync("public/data/manifest.json")).scripts.root){
  if(!/^[1235]\d{3}$/.test(scene))continue;
  const {ops}=JSON.parse(readFileSync("public/data/scenario/"+scene+".json"));
  const idx=ops.findIndex(op=>op.t==="line");
  if(idx<0)continue;
  const save={scene,scope:"root",idx,version:1,route:newRoute(),cursor:cursorAt(ops[idx]),
    sprites:{},positions:{},bg:null,filter:null,label:"test"+n,at};
  assert(isSave(save));
  entries[MANUAL_KEYS[n++]]=save;
  if(n===60)break;
}
assert.equal(n,60);
const raw=()=>JSON.stringify({format:"wa2-web-profile",version:1,at:new Date().toISOString(),entries});
let tag=await api.upload(raw());
const browser=await chromium.launch({executablePath:process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/chromium"].find(existsSync)});
try {
  const p=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:"block",reducedMotion:"reduce"});
  await p.addInitScript(()=>Object.defineProperty(navigator,"connection",{value:{saveData:true}}));
  const requests=[];
  let waiting=0,peak=0,puts=0,fail=false;
  p.on("request",r=>{if(r.method()==="PUT")puts++});
  p.on("pageerror",e=>console.error(e.message));
  await p.route(/\/data\/(scenario|scripts)\//,async r=>{
    requests.push(r.request().url());
    peak=Math.max(peak,++waiting);
    await new Promise(done=>setTimeout(done,110));
    waiting--;
    if(fail)await r.fulfill({status:503,body:"unavailable"});
    else await r.continue();
  });
  await p.goto(base.href);
  await p.locator(".title-cloud").click();
  await p.fill("[name=username]",name);
  await p.fill("[name=password]",password);
  requests.length=0;
  const start=Date.now();
  await p.click(".cloud-save button[type=submit]");
  await p.waitForFunction(()=>document.querySelector(".cloud-save progress")?.max===60);
  await p.waitForFunction(()=>!!localStorage.getItem("wa2.save.59"),null,{timeout:65000});
  console.log(JSON.stringify({requests:requests.length,unique:new Set(requests).size,peak,ms:Date.now()-start,puts}));
  assert.equal(requests.length,60);
  assert(peak>=2 && peak<=4);
  assert.equal(puts,0);
  const sync=async()=>{
    if(!await p.locator(".cloud-save").isVisible())await p.locator(".title-cloud").click();
    await p.getByRole("button",{name:"立即同步"}).click();
    await p.waitForFunction(()=>!document.querySelector(".cloud-save fieldset:disabled") &&
      !document.querySelector(".cloud-save progress"));
  };
  const edit=entries["wa2.save.0"];
  const local=()=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.0")));
  const before=await local();
  requests.length=0;
  edit.label="other device";
  tag=await api.upload(raw(),tag);
  fail=true;
  await sync();
  assert.deepEqual(await local(),before);
  assert.equal(requests.length,1);
  fail=false;
  await sync();
  assert.deepEqual(await local(),edit);
  assert.equal(requests.length,2);
  const valid=await local();
  edit.cursor.token=999999;
  tag=await api.upload(raw(),tag);
  await sync();
  assert.deepEqual(await local(),valid);
  assert.equal(requests.length,3);
  assert.equal(puts,0);
  console.log("One slot fetched per edit or retry. 503 and incompatible cursors preserve local progress.");

  // Closing the title dialog and starting a game revokes permission to
  // replace the current reader, even if validation finishes successfully.
  entries["wa2.save.0"]=valid;
  tag=await api.upload(raw(),tag);
  const reader=await browser.newPage({serviceWorkers:"block",reducedMotion:"reduce"});
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  await reader.route("**/data/scenario/1002.json",async r=>{await gate;await r.continue();});
  await reader.goto(base.href);
  await reader.locator(".title-cloud").click();
  await reader.fill("[name=username]",name);
  await reader.fill("[name=password]",password);
  await reader.click(".cloud-save button[type=submit]");
  await reader.locator(".cloud-save progress").waitFor();
  await reader.keyboard.press("Escape");
  await reader.getByRole("button",{name:"新游戏",exact:true}).click();
  await reader.locator(".videohole video").waitFor({state:"attached"});
  await reader.keyboard.press("Escape");
  await reader.locator(".dialogue.revealed").waitFor();
  release();
  await reader.waitForFunction(()=>localStorage.getItem("wa2.cloud-event"));
  await reader.waitForTimeout(300);
  assert(await reader.locator(".dialogue.revealed").isVisible());
  assert.equal(await reader.evaluate(()=>localStorage.getItem("wa2.save.59")),null);
  await reader.keyboard.press("Escape");
  await reader.getByRole("button",{name:"回到标题"}).click();
  await reader.waitForFunction(()=>!!localStorage.getItem("wa2.save.59"));
  console.log("Login completed during play. Restore waited for the title.");
} finally {await browser.close();}
