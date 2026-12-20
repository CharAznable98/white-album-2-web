import { beforeStop } from "./story_fixture.mjs";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
const base=process.env.BASE??"http://localhost:4174/";
const browser=await chromium.launch({executablePath:process.env.CHROME??[
 "C:/Program Files/Google/Chrome/Application/chrome.exe",
 "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium"].find(existsSync)});
try {
  const p=await browser.newPage({viewport:{width:320,height:568},reducedMotion:"reduce",serviceWorkers:"block"});
  const errors=[];
  p.setDefaultTimeout(6500);
  p.on("pageerror",e=>errors.push(e.message));
  const save=()=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
  const line=scene=>p.waitForFunction(id=>window.__wa2?.scene===id && !!window.__wa2.line,scene);
  const btn=name=>p.getByRole("button",{name,exact:true});
  const jump=id=>p.evaluate(id=>location.hash="scene="+id,id);
  await p.goto(base);
  const decision=async ()=>{
    await beforeStop(p);
    await p.keyboard.press("Space");
    await p.waitForFunction(()=>window.__wa2?.choices===3);
    const at=await save();
    await btn("去编辑部露面").click();
    return at;
  };
  await decision();
  await line("2501");
  const good=await save();
  await p.route("**/data/scenario/2501.json",route=>route.fulfill({status:503}),{times:1});
  const at=await decision();
  const failed=p.getByRole("alertdialog",{name:/场景载入失败/});
  await failed.waitFor();
  assert.deepEqual(await save(),at);
  assert.equal(await p.evaluate(()=>document.activeElement?.textContent),"重试载入");
  await p.keyboard.press("Enter");
  await line("2501");
  const after=await save();
  assert.deepEqual(after.route,good.route);
  assert.equal(after.idx,good.idx);
  assert.equal(after.history.filter(item=>item.text==="▶ 去编辑部露面").length,1);
  // Returning to the original hash after an in-game transition must work.
  await jump("2019");
  await line("2019");
  for(const body of ["<!doctype html>missing","0,一段来自其他场景的文字"]) {
    await p.route("**/data/scripts/root/2003.txt",route=>route.fulfill({contentType:"text/plain",body}),{times:1});
    await jump("2003");
    await failed.waitFor();
    assert.equal((await save()).scene,"2019");
    await btn("重试载入").click();
    await line("2003");
    await jump("2019");
    await line("2019");
  }
  await p.context().setOffline(true);
  await jump("2003");
  await failed.getByText(/当前离线/).waitFor();
  await p.context().setOffline(false);
  await line("2003");
  let unblock;
  const hold=new Promise(resolve=>{unblock=resolve;});
  await p.route("**/data/scenario/5000.json",async route=>{await hold; await route.continue().catch(()=>{});});
  await jump("5000");
  await p.getByRole("dialog",{name:/正在载入场景/}).waitFor();
  await jump("2009");
  await line("2009");
  unblock();
  await p.waitForTimeout(250);
  assert.equal((await save()).scene,"2009");
  await p.route("**/data/scenario/5001.json",route=>route.abort());
  await jump("5001");
  await failed.waitFor();
  await btn("返回标题").click();
  await btn("新游戏").waitFor();
  await p.close();

  for(const error of ["NotAllowedError","NotSupportedError"]){
    const q=await browser.newPage({viewport:{width:568,height:320},hasTouch:true,isMobile:true,
      reducedMotion:"reduce",serviceWorkers:"block"});
    q.setDefaultTimeout(7000);
    q.on("pageerror",e=>errors.push(e.message));
    await q.addInitScript(error=>{
      const play=HTMLVideoElement.prototype.play;
      let first=true;
      HTMLVideoElement.prototype.play=function(){
        if(first && this.closest(".videohole")){
          first=false;
          return Promise.reject(new DOMException("Blocked",error));
        }
        return play.call(this);
      };
    },error);
    await q.goto(base+"#scene=1001");
    await q.getByRole("button",{name:error==="NotAllowedError"?"播放影片":"重试播放",exact:true}).tap();
    await q.waitForFunction(()=>{const v=document.querySelector(".videohole video");return v?.playsInline && v.currentTime>0 && !v.paused});
    await q.keyboard.press("Escape");
    await q.waitForFunction(()=>window.__wa2?.line?.includes("啊"));
    await q.close();
  }
  assert.deepEqual(errors,[]);
  console.log("Branch retry, stale text, offline reconnect, cancelled load, title, movie retry and inline playback passed");
} finally {await browser.close();}
