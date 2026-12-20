// node tools/probe_boot_transfer.mjs [--live] [--scene=2003] [--json]
// A fresh Chromium profile includes the SW installation in its NetLog. A
// Playwright page trace alone misses the worker, and response URLs alone
// cannot distinguish a 200 body read from HTTP cache versus from the CDN.
import assert from "node:assert/strict";
import { existsSync,mkdtempSync,readFileSync,rmdirSync,unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { preview } from "vite";

const live=process.argv.includes("--live");
const scene=process.argv.find(arg=>arg.startsWith("--scene="))?.slice(8);
if (scene!==undefined) assert.match(scene,/^[1235]\d{3}(?:_\d+)*$/);
const server=live ? null : await preview({
  configFile:false,build:{outDir:"dist"},preview:{host:"127.0.0.1",port:0,open:false},
});
const home=live ? "https://white-album-2-web.pages.dev/" : "http://127.0.0.1:"+server.httpServer.address().port+"/";

function summarize({constants,events}) {
  const types=Object.fromEntries(Object.entries(constants.logEventTypes).map(([name,id])=>[id,name]));
  const rows=[],open=new Map();
  for(const event of events) {
    const name=types[event.type],id=event.source.id,p=event.params;
    if(name==="URL_REQUEST_START_JOB" && p?.url) {
      open.delete(id);
      if (!p.url.startsWith(home)) continue;
      const path=p.url.slice(home.length);
      const row={path:"/"+path,ms:Number(event.time),via:"",status:null,encoded:0,decoded:0};
      rows.push(row);
      open.set(id,row);
    }
    const row=open.get(id);
    if (!row) continue;
    if (name.startsWith("HTTP_TRANSACTION_") && name.endsWith("SEND_REQUEST_HEADERS"))
      row.via=p.headers.some(v=>/^referer: .*\/sw\.js\?/i.test(v)) ? "worker":"page";
    if (name==="HTTP_TRANSACTION_READ_RESPONSE_HEADERS") {
      const code=Number(p.headers[0].split(" ")[1]);
      if (code>=200) row.status=code;
    }
    if (name==="URL_REQUEST_JOB_BYTES_READ") row.encoded+=p.byte_count;
    if (name==="URL_REQUEST_JOB_FILTERED_BYTES_READ") row.decoded+=p.byte_count;
  }
  assert(rows.length && rows[0].status===200 && rows[0].decoded,"No first navigation in NetLog");
  const start=rows[0].ms;
  const bodies=new Set();
  let bytes=0,repeat=0;
  for(const row of rows) {
    row.ms-=start;
    // Uncompressed bodies often have only FILTERED_BYTES_READ. A 304 or
    // memory/disk hit can emit both events but transfers no response body.
    row.bytes=row.status>=200 && row.status<300 ? row.encoded || row.decoded : 0;
    delete row.encoded;
    if (row.status===null) row.status=row.decoded ? "local" : "miss";
    bytes+=row.bytes;
    const path=row.path==="/index.html" ? "/" : row.path;
    if (row.status===200 && row.bytes) {
      if (bodies.has(path)) repeat+=row.bytes;
      bodies.add(path);
    }
  }
  return {bytes,repeat,requests:rows.filter(r=>typeof r.status==="number").length,
    revalidated:rows.filter(r=>r.status===304).length,rows};
}

const folder=mkdtempSync(join(tmpdir(),"wa2-boot-")),log=join(folder,"netlog.json");
let browser;
try {
  browser=await chromium.launch({executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium","/usr/bin/google-chrome",
  ].find(existsSync),args:["--log-net-log="+log]});
  const page=await browser.newPage();
  const started=performance.now();
  const elapsed=()=>Math.round(performance.now()-started);
  await page.goto(home+(scene?"#scene="+scene:""),{waitUntil:"domcontentloaded"});
  const build=await page.locator('meta[name="wa2-build"]').getAttribute("content");
  const [uiMs,controlMs]=await Promise.all([
    page.locator(scene?".dialogue-body,.story-choices":".title-item").first().waitFor().then(elapsed),
    page.waitForFunction(()=>!!navigator.serviceWorker.controller).then(elapsed),
  ]);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(1000);
  await browser.close();
  const {rows,...summary}=summarize(JSON.parse(readFileSync(log,"utf8")));
  const result={home,build,scene:scene??"title",uiMs,controlMs,...summary};
  if (process.argv.includes("--json")) console.log(JSON.stringify({...result,rows},null,2));
  else {
    console.table(rows);
    console.log("HTTP 2xx encoded body bytes, excluding headers. /index.html and / share an entry.");
    console.log(result);
  }
} finally {
  await browser?.close();
  await server?.close();
  if (existsSync(log)) unlinkSync(log);
  rmdirSync(folder);
}
