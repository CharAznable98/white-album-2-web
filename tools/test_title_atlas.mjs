// A menu must be legible and operable without downloading a glyph atlas.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium,firefox } from "playwright-core";
import { previewFast } from "./preview_fast.mjs";

const server=process.env.BASE?null:await previewFast(0);
const base=process.env.BASE??server.resolvedUrls.local[0];
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium","/usr/bin/google-chrome"].find(existsSync)});

async function layout(page,width,height) {
  await page.setViewportSize({width,height});
  const report=await page.evaluate(()=>{
    const buttons=[...document.querySelectorAll(".title-item,.title-tools button,.startup-link")];
    const errors=[];
    const cloud=document.querySelector(".title-cloud");
    const positions=()=>[...document.querySelectorAll(".startup-link,.title-item")]
      .map(el=>[el.offsetLeft,el.offsetTop,el.offsetWidth,el.offsetHeight]);
    const before=positions();
    cloud.style.display="none";
    const without=positions();
    cloud.style.removeProperty("display");
    if(JSON.stringify(before)!==JSON.stringify(without)) errors.push(["cloud moved menu",before,without]);
    const label=cloud.querySelector("span");
    if(label.clientWidth && label.scrollWidth>label.clientWidth &&
      (label.textContent==="登录" || getComputedStyle(label).textOverflow!=="ellipsis"))
      errors.push(["cloud label clipped",label.clientWidth,label.scrollWidth]);
    const hit=cloud.getBoundingClientRect();
    for(const other of document.querySelectorAll(".title-item,.startup-link,.title-credit,.title-tools button:not(.title-cloud)")) {
      const r=other.getBoundingClientRect();
      if (Math.min(hit.right,r.right)-Math.max(hit.left,r.left)>.5 &&
        Math.min(hit.bottom,r.bottom)-Math.max(hit.top,r.top)>.5) errors.push(["cloud overlaps",other.outerHTML.slice(0,90)]);
    }
    for (const button of buttons) {
      if(innerHeight<=308 || innerWidth<=319 || (innerHeight<=490 && innerWidth<=innerHeight))
        button.scrollIntoView({block:"center"});
      const r=button.getBoundingClientRect(), text=button.querySelector(".title-type");
      const x=r.left+r.width/2, y=r.top+r.height/2;
      const name=button.getAttribute("aria-label");
      if (r.width<43.99 || r.height<43.99 || r.left<-.1 || r.top<-.1 ||
          r.right>innerWidth+.1 || r.bottom>innerHeight+.1) errors.push([name,r.toJSON()]);
      if (document.elementFromPoint(x,y)?.closest("button")!==button) errors.push([name,"covered"]);
      if (!text) continue;
      const cell=text.getBoundingClientRect();
      if (Math.abs(x-cell.left-cell.width/2)>1 || cell.height>r.height || cell.width>r.width) errors.push([name,cell.toJSON()]);
      // Browser minimum fonts can be larger than the computed size.
      const range=document.createRange();
      range.selectNodeContents(text);
      const ink=range.getBoundingClientRect();
      if (ink.left<r.left-.5 || ink.right>r.right+.5 || ink.top<r.top-.5 || ink.bottom>r.bottom+.5)
        errors.push([name,"clipped text",ink.toJSON()]);
    }
    return errors;
  });
  assert.deepEqual(report,[],width+"x"+height+" hit areas, glyph centre and scale");
}

const compact=[[196,422],[240,432],[280,520],[320,160],[320,301],[360,320],[420,301],
  [431,320],[470,435],[480,300],[490,310],[320,568],[360,491],[500,500],[568,320],[390,844],[844,390]];

// Exercise the maximum username together with the optional autosave icon.
// All account traffic is intercepted; no real account is created.
async function cloudLayout(page) {
  await page.route("**/api/**",route=>route.fulfill({status:200,headers:{ETag:'"'+ "a".repeat(32)+'"'}}));
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>localStorage.setItem("wa2.save.auto",JSON.stringify({
    scene:"2019",scope:"root",idx:0,label:"",at:new Date().toISOString(),sprites:{},filter:null,bg:null,
  })));
  await page.reload();
  await page.locator(".title-tools [aria-label='自动档']").waitFor();
  const button=page.locator(".title-cloud");
  assert.equal(await button.getAttribute("aria-description"),"登录");
  await button.click();
  const panel=page.locator(".cloud-panel");
  await panel.getByRole("button",{name:"注册",exact:true}).click();
  const username="白色相簿".repeat(6);
  await panel.locator("input[name=username]").fill(username);
  for(const field of await panel.locator("input[type=password]").all()) await field.fill("test-layout-only");
  await panel.locator("button[type=submit]").click();
  await page.waitForFunction(name=>document.querySelector(".title-cloud span")?.textContent===name,username,{timeout:6000});
  await page.keyboard.press("Escape");
  assert.equal(await button.getAttribute("aria-description"),username);
  assert(await button.evaluate(b=>b===document.activeElement));
  for(const size of [...compact,[1280,720]]) await layout(page,...size);
  for(const [width,height,edge,bottom] of [[568,320,24,21],[734,335,44,21],[844,390,47,21],[390,844,0,34]]) {
    const style=await page.addStyleTag({content:".title-wrap {--safe-l:"+edge+"px;--safe-r:"+edge+"px;--safe-b:"+bottom+"px;}"});
    await layout(page,width,height);
    const bounds=await button.boundingBox();
    assert(bounds.x>=edge && bounds.x+bounds.width<=width-edge && bounds.y+bounds.height<=height-bottom,
      "cloud access respects device safe areas");
    await style.evaluate(el=>el.remove());
  }
}

async function pan(page,width,height) {
  await page.setViewportSize({width,height});
  await page.emulateMedia({reducedMotion:"no-preference"});
  await page.waitForFunction(()=>document.querySelector(".title-bg").getAnimations().length);
  const {time,crops}=await page.locator(".title-bg").evaluate(image=>{
    const animation=image.getAnimations()[0];
    animation.pause();
    const time=animation.effect.getTiming().duration;
    const crops=[0,.5,1].map(fraction=>{
      animation.currentTime=time*fraction;
      const r=image.getBoundingClientRect();
      return {top:r.top,bottom:r.bottom,ratio:r.height/image.naturalHeight};
    });
    return {time,crops};
  });
  assert(Math.abs(time-136/1.2*1000/60)<18,"pan time within a native tick");
  for (const [i,r] of crops.entries()) {
    assert(r.top<=.1 && r.bottom>=height-.1,"background covers viewport");
    assert(Math.abs((crops[0].top-r.top)/r.ratio-i*68)<.1,"136px native travel "+width+"x"+height);
  }
  await page.emulateMedia({reducedMotion:"reduce"});
  const paused=await page.locator(".title-bg").evaluate(img=>[img.getAnimations().length,img.getBoundingClientRect().top]);
  assert.equal(paused[0],0);
  assert(Math.abs(paused[1]-crops[2].top)<.1,"reduced motion shows final crop");
}

async function sample(page,lang,gold) {
  const rows=await page.locator(".title-type").evaluateAll(nodes=>nodes.map(n=>{
    const s=getComputedStyle(n);
    return {text:n.textContent,style:[s.fontFamily,s.fontSize,s.fontWeight,s.lineHeight,s.letterSpacing,
      s.webkitTextStroke,s.textShadow],color:s.color,image:s.backgroundImage};
  }));
  assert.deepEqual(rows.map(r=>r.text),lang==="jp"?["はじめから","つづきから","オプション","スペシャル","デジタルノベル","移植について"]
      :["开始游戏","继续游戏","系统设置","回想","电子小说","移植说明"]);
  assert.match(rows[0].style[0],/system-ui/);
  for(const [i,r] of rows.entries()) {
    assert.deepEqual(r.style,rows[0].style);
    assert.equal(r.image,"none");
    assert.equal(r.color,i===gold?"rgb(255, 226, 128)":"rgb(255, 255, 255)");
  }
}

try {
  for (const mobile of [false,true]) {
    const page=await browser.newPage({isMobile:mobile,hasTouch:mobile,
      deviceScaleFactor:mobile?3:2,serviceWorkers:"block",reducedMotion:"reduce"});
    page.setDefaultTimeout(6000);
    const errors=[];
    page.on("request",r=>{if(r.url().includes("/T0100.")) errors.push("obsolete atlas request");});
    page.on("pageerror",e=>errors.push(e.message));
    for (const lang of ["cn","jp"]) {
      await page.goto(base);
      await page.evaluate(lang=>localStorage.setItem("wa2.settings",JSON.stringify({lang})),lang);
      await page.reload();
      await page.waitForFunction(()=>document.querySelectorAll(".title-type").length===6);
      await page.locator(".title-bg").evaluate(img=>img.decode());
      {
        const sizes=mobile?[[320,568],[390,844],[580,620],[490,310],[568,320],[844,390],[768,1024]]:
          [[1024,768],[1280,720],[1366,768],[1920,1080],[2560,1440],[3840,2160]];
        for (const size of sizes) await layout(page,...size);
        if(mobile) for(const size of compact) await layout(page,...size);
        for (const size of mobile?[[390,844],[844,390]]:[[1280,720]]) await pan(page,...size);
      }
      for (const [width,height] of mobile?[[390,844],[568,320]]:[[1280,720],[2560,1440]]) {
        await layout(page,width,height);
        await page.mouse.move(0,0);
        await sample(page,lang,-1);
        if (!mobile) {
          await page.locator(".title-item").nth(2).hover();
          await sample(page,lang,2);
          if(lang==="cn") {
            await page.locator(".title-item").nth(3).hover();
            await sample(page,lang,3);
          }
        }
      }
    }
    if(mobile) await cloudLayout(page);
    assert.deepEqual(errors,[]);
    console.log(mobile?"Touch":"Desktop","CN/JP system text, touch targets, 136px pan and reduced motion passed");
    await page.close();
  }
  const enlarged=await firefox.launch({firefoxUserPrefs:{
    "font.minimum-size.zh-CN":32,"font.minimum-size.x-western":32,"font.minimum-size.ja":32,
  }});
  try {
    const p=await enlarged.newPage({hasTouch:true,serviceWorkers:"block",locale:"zh-CN",reducedMotion:"reduce"});
    for (const lang of ["cn","jp"]) {
      await p.goto(base);
      await p.evaluate(lang=>localStorage.setItem("wa2.settings",JSON.stringify({lang})),lang);
      await p.reload();
      await p.locator(".title-type").first().waitFor();
      for(const size of [...compact,[1280,720]]) await layout(p,...size);
    }
    await cloudLayout(p);
    console.log("Firefox 32px minimum, CN/JP, guest + long account, split screen and rotation passed");
  } finally {await enlarged.close();}
  if(process.argv.includes("--screenshots")) {
    for (const [width,height] of [[390,844],[844,390],[1280,720]]) {
      const p=await browser.newPage({viewport:{width,height},hasTouch:width<1000,isMobile:width<1000,
        locale:"zh-CN",serviceWorkers:"block",reducedMotion:"reduce"});
      await p.goto(base);
      await p.locator(".title-type").first().waitFor();
      await p.evaluate(async()=>{
        await document.fonts.ready;
        await Promise.all([...document.querySelectorAll(".title-wrap > img,.title-logo")].map(img=>img.decode()));
      });
      await layout(p,width,height);
      await p.screenshot({path:"tools/shots/menu-system-"+width+".png"});
      await p.close();
    }
  }
} finally {await browser.close(); await server?.close();}
