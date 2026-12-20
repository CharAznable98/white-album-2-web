// Serve the actual persistence modules to separate browser renderers. No
// application build, user's browser profile or existing origin is touched.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {existsSync,readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {chromium} from "playwright-core";

const server=createServer((req,res)=>{
  if(req.url==="/") return res.writeHead(200,{"Content-Type":"text/html"}).end(
    '<script type="module">import * as s from "./store.ts";import * as p from "./profile.ts";import * as r from "./reading.ts";Object.assign(window,{s,p,r})</script>');
  if(!/^\/[\w.]+\.ts$/.test(req.url)) return res.writeHead(404).end();
  try {
    const file=new URL("../src/engine"+req.url,import.meta.url);
    res.writeHead(200,{"Content-Type":"text/javascript"}).end(stripTypeScriptTypes(readFileSync(file,"utf8")));
  } catch {res.end();}
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const home="http://127.0.0.1:"+server.address().port+"/";
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium","/usr/bin/google-chrome",
].find(existsSync)});
try {
  const context=await browser.newContext();
  const tab=async()=>{
    const page=await context.newPage();
    page.setDefaultTimeout(3500);
    await page.goto(home);
    await page.waitForFunction(()=>window.s && window.p);
    return page;
  };
  const pages=await Promise.all([tab(),tab()]);
  const [a,b]=pages;
  const empty=await a.evaluate(()=>p.backupProfile(["2003"]));
  const snapshot=page=>page.evaluate(()=>{
    window.owner=s.progressSession();
    r.bindReading(window.owner);
  });
  const save=(page,flags)=>page.evaluate(list=>{
    s.unlock(list,window.owner);
    return s.gameFlags();
  },flags);
  const expectBoth=page=>page.waitForFunction(()=>{
    const flags=JSON.parse(localStorage.getItem("wa2.flags")??"[]");
    return flags.length===4 && [1,3,24,25].every(f=>flags.includes(f));
  },null,{polling:5});
  const restore=async raw=>{
    const rev=await a.evaluate(async data=>{
      (await p.previewProfile(data,["2003"])).restore();
      return localStorage.getItem(s.PROFILE_REVISION);
    },raw);
    await b.waitForFunction(r=>localStorage.getItem(s.PROFILE_REVISION)===r,rev,{polling:5});
  };
  for(let i=0;i<25;i++) {
    if (i) await restore(empty);
    await Promise.all(pages.map(snapshot));
    const [left,right]=await Promise.all([save(a,[3,1,24]),save(b,[3,25])]);
    assert(left.includes(1) && right.includes(25),"unlock must be immediately visible to a new route");
    await Promise.all(pages.map(expectBoth));
  }
  // First lines following 2003/460 choices 1 and 2. Read through the
  // persistence API and separately check the actual on-disk receipts.
  const read=(page,token)=>page.evaluate(token=>{
    r.finishReading({scene:"2003",events:[{t:"line",token}],idx:0,afterLine(){}});
  },token);
  const bothRead=page=>page.waitForFunction(()=>{
    const bytes=atob(localStorage.getItem("wa2.read.2003")??"");
    return [249,270].every(t=>bytes.charCodeAt(t>>>3)&(1<<(t%8)));
  },null,{polling:5});
  for (let i=0;i<25;i++) {
    await restore(empty);
    await read(b,270);
    assert.equal(await b.evaluate(()=>localStorage.getItem("wa2.read.2003")),null);
    await Promise.all(pages.map(snapshot));
    await Promise.all([read(a,249),read(b,270)]);
    await Promise.all(pages.map(bothRead));
  }
  console.log("Chromium: 25 concurrent branch reads and profile replacements passed");
  await Promise.all([save(a,[3,1,24]),save(b,[3,25])]);
  await Promise.all(pages.map(expectBoth));
  // Hold a replacement halfway through its writes. A competing reader
  // must leave even a disjoint set of imported flags untouched, and a
  // rollback must not permanently disable that reader.
  const prior=await a.evaluate(()=>{
    const rev=localStorage.getItem(s.PROFILE_REVISION),flags=localStorage.getItem("wa2.flags");
    localStorage.setItem(s.PROFILE_REVISION,"~test");
    localStorage.setItem("wa2.flags","[4]");
    return {rev,flags};
  });
  await b.waitForFunction(()=>s.progressSession()===-1 && localStorage.getItem("wa2.flags")==="[4]");
  await save(b,[3,25]);
  assert.equal(await b.evaluate(()=>localStorage.getItem("wa2.flags")),"[4]");
  await a.evaluate(({rev,flags})=>{
    localStorage.setItem("wa2.flags",flags);
    localStorage.setItem(s.PROFILE_REVISION,rev);
  },prior);
  await b.waitForFunction(()=>s.progressSession()===window.owner);
  await Promise.all(pages.map(expectBoth));
  await restore(empty);
  assert.deepEqual(await save(b,[3,25]),[],"old reader wrote after a profile restore");
  await restore(await a.evaluate(()=>p.previousProfile()));
  await Promise.all(pages.map(expectBoth));
  await snapshot(b);
  const restored=await save(b,[3,25,22]);
  assert(restored.includes(22));
  await b.close();
  await a.waitForFunction(()=>s.gameFlags().includes(22));
  await a.reload();
  await a.waitForFunction(()=>window.s && s.gameFlags().includes(22));
  console.log("Chromium: 25 simultaneous endings, immediate route, restore, undo and writer close passed");
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
