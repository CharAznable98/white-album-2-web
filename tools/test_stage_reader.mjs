// Use a production controller and a real socket. Browser-side cancellation
// alone cannot prove that the upstream stopped sending the discarded plate.
import {preview} from "vite";
import {existsSync,readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {chromium,firefox,webkit} from "playwright-core";
import {cursorAt,isSave} from "../src/engine/store.ts";
import {newRoute} from "../src/engine/flow.ts";

const target="assets/bgs/ic_bak/b102010.webp";
const data=readFileSync("dist/"+target);
const {ops}=JSON.parse(readFileSync("dist/data/scenario/2401.json"));
const save={scene:"2401",scope:"root",idx:32,version:1,route:newRoute(),cursor:cursorAt(ops[32]),
  sprites:{izu:"izu004022.tga"},positions:{izu:1},spriteStyle:{},bg:null,bgStems:["b205903"],
  filter:null,at:"",label:""};
assert(isSave(save));
let rows;
const server=await preview({
  configFile:false,build:{outDir:"dist"},preview:{port:0,host:"127.0.0.1",open:false},
  plugins:[{name:"stage-reader",configurePreviewServer(s){
    s.middlewares.use((req,res,next)=>{
      if(req.url!=="/"+target)return next();
      const sample={closed:false,bytes:0};
      rows.push(sample);
      if(rows.length>1)return next();
      res.writeHead(200,{"Content-Type":"image/webp","Content-Length":data.length,"Cache-Control":"no-cache"});
      const timer=setInterval(()=>{
        if(sample.bytes>=262144){res.destroy();return;}
        res.write(data.subarray(sample.bytes,sample.bytes+4096));
        sample.bytes+=4096;
      },40);
      res.once("close",()=>{clearInterval(timer);sample.closed=true;});
    });
  }}],
});
async function run(engine) {
  rows=[];
  const browser=await engine.launch(engine===chromium?{executablePath:process.env.CHROME??[
    "C:/Program Files/Google/Chrome/Application/chrome.exe","/usr/bin/chromium","/usr/bin/google-chrome",
  ].find(existsSync)}:{});
  try {
    const p=await browser.newPage({locale:"zh-CN",viewport:{width:390,height:844},hasTouch:true,reducedMotion:"reduce"});
    p.setDefaultTimeout(12000);
    const errors=[];
    p.on("pageerror",e=>errors.push(e.message));
    await p.addInitScript(save=>{
      localStorage.setItem("wa2.save.quick",JSON.stringify(save));
      const draw=CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage=function(img,...args){
        const result=draw.call(this,img,...args);
        if(img.src?.includes("/bgs/bak/b205903."))window.plate=img.src;
        if(img.src?.includes("/sprites/root/izu004022."))window.actor=img.src;
        if(img.src?.includes("/bgs/ic_bak/b102010."))window.returned=img.src;
        return result;
      };
    },save);
    await p.goto(server.resolvedUrls.local[0]);
    await p.waitForFunction(()=>navigator.serviceWorker.controller && document.querySelector(".title-bg")?.naturalWidth);
    await p.evaluate(()=>location.hash="scene=1008");
    await p.waitForFunction(()=>window.__wa2?.scene==="1008" && window.__wa2.idx===8 && window.__wa2.line);
    await p.keyboard.press("q");
    const old=await p.evaluate(save=>{
      const old=JSON.parse(localStorage.getItem("wa2.save.quick"));
      localStorage.setItem("wa2.save.quick",JSON.stringify(save));
      return old;
    },save);
    assert.equal(old.scene,"1008");
    const start=Date.now();
    while(!rows[0]?.bytes && Date.now()-start<3000)await p.waitForTimeout(30);
    assert(rows[0]?.bytes && !rows[0].closed);
    await p.keyboard.press("l");
    await p.waitForFunction(()=>window.__wa2?.scene==="2401" && window.plate && window.actor);
    await p.waitForTimeout(250);
    assert(rows[0].closed && rows[0].bytes<262144,JSON.stringify(rows));
    assert.equal(rows.length,1);
    assert.equal(await p.evaluate(path=>caches.match(path).then(r=>!!r),target),false);
    await p.evaluate(old=>localStorage.setItem("wa2.save.quick",JSON.stringify(old)),old);
    await p.keyboard.press("l");
    await p.waitForFunction(()=>window.__wa2?.scene==="1008" && window.returned);
    assert.equal(rows.length,2);
    const until=Date.now()+3000;
    while(!await p.evaluate(path=>caches.match(path).then(r=>!!r),target) && Date.now()<until)await p.waitForTimeout(40);
    assert.equal(await p.evaluate(async path=>(await (await caches.match(path)).blob()).size,target),data.length);
    assert.deepEqual(errors,[]);
    console.log(engine.name(),"1008 → 2401 → 1008: closed at",rows[0].bytes,"bytes, full retry cached",data.length);
  } finally {await browser.close();}
}
try {for(const engine of [chromium,firefox,webkit])await run(engine);}
finally {await server.close();}
