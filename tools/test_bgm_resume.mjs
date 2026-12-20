import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { musicPosition } from "../src/engine/audio.ts";
import { validSoundState } from "../src/engine/sound.ts";

const pos=(part,seconds)=>({part,seconds});
const intro=pos(0,2), tail=pos(1,1.25);
assert.deepEqual(musicPosition(intro,[5,7],true,1),pos(0,3));
assert.deepEqual(musicPosition(intro,[5,7],true,3),pos(1,0));
assert.deepEqual(musicPosition(intro,[5,7],true,19),pos(1,2));
assert.deepEqual(musicPosition(tail,[0,7],true,14),tail);
assert.deepEqual(musicPosition(intro,[5],true,9),pos(0,1));
assert.deepEqual(musicPosition(intro,[5,7],false,19),pos(1,7));
const single={url:"assets/audio/bgm/root/bgm00000.ogg",loop:true,vol:1};
assert(validSoundState({bgm:single}));
for (const position of [tail,pos(-1,0),pos(0,-1),pos(0,Infinity),pos(0,86401),null])
  assert(!validSoundState({bgm:{...single,position}}));

const browser=await chromium.launch({executablePath:process.env.CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe"});
try {
  const p=await browser.newPage({reducedMotion:"reduce"});
  p.setDefaultTimeout(8000);
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  const click=(name,i=0)=>p.getByRole("button",{name,exact:true}).nth(i).click();
  await p.addInitScript(()=>{
    window.played=[];
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(when,offset=0,...args){
      window.played.push({when,offset,duration:this.buffer.duration,loop:this.loop});
      return start.call(this,when,offset,...args);
    };
  });
  await p.goto((process.env.BASE ?? "http://localhost:4174/")+"#scene=2003");
  await p.waitForFunction(()=>!!window.__wa2?.line);
  await p.keyboard.press("Shift");
  await p.waitForFunction(()=>window.__wa2.audioState.active.some(c=>c.key==="bgm"&&c.scheduled===2));
  const cue=await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")).sound.bgm);
  const position=()=>p.evaluate(c=>window.__wa2Audio.bgmPosition(c.url,c.tail),cue);
  await p.waitForFunction(c=>window.__wa2Audio.bgmPosition(c.url,c.tail).seconds>.2,cue);
  await p.evaluate(()=>window.__wa2Audio.suspend());
  await p.waitForFunction(()=>window.__wa2Audio.state().ctx==="suspended");
  const paused=await position();
  await p.waitForTimeout(150);
  assert.deepEqual(await position(),paused);
  await p.evaluate(()=>window.__wa2Audio.resume());
  await p.waitForFunction(()=>window.__wa2Audio.state().ctx==="running");
  await click("存档");
  await click("存");
  const save=await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.0")));
  const cursor=save.sound.bgm.position;
  assert.equal(cursor.part,0);
  assert(cursor.seconds>paused.seconds);
  await p.keyboard.press("Escape");
  await p.evaluate(({save,tail})=>{
    save.sound.bgm.position=tail;
    localStorage.setItem("wa2.save.1",JSON.stringify(save));
    delete save.sound.bgm.position;
    localStorage.setItem("wa2.save.2",JSON.stringify(save));
  },{save,tail});
  // Dialogue and effects may start while B downloads. Check the splice
  // on the audio clock independently of those channels' call order.
  const joined=(a,b)=>!a.loop && b.loop && Math.abs(a.when+a.duration-a.offset-b.when)<1e-6;
  const introClip=clips=>clips.find((a,i)=>clips.slice(i+1).some(b=>joined(a,b)));
  const clips=await p.evaluate(()=>window.played);
  const first=introClip(clips);
  assert(first);
  const duration=clips.find(b=>joined(first,b)).duration;
  const waitBgm=()=>p.waitForFunction(duration=>window.played.some(c=>c.loop && c.duration===duration),duration);
  const load=async i=>{
    await click("读档");
    await p.evaluate(()=>{window.played=[]});
    await click("读",i);
    await waitBgm();
    return p.evaluate(()=>window.played);
  };
  const resumed=await load(1);
  assert(resumed.some(s=>s.loop && s.offset===tail.seconds));
  assert(!resumed.some(s=>s.duration===first.duration));
  assert.equal((await position()).part,1);
  await p.waitForFunction(c=>window.__wa2Audio.bgmPosition(c.url,c.tail).seconds>1.4,cue);
  const leaving=await position();
  await p.reload();
  await p.waitForFunction(()=>!!window.__wa2?.line);
  await p.keyboard.press("Shift");
  await waitBgm();
  const restored=await p.evaluate(duration=>window.played.find(c=>c.duration===duration).offset,duration);
  assert(restored>=leaving.seconds);
  await p.keyboard.press("Space");
  const checkpoint=await p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
  assert.equal(checkpoint.sound.bgm.position.part,1);
  await p.keyboard.press("Space");
  await p.keyboard.press("b");
  await p.evaluate(()=>{window.played=[]});
  await p.locator(".rewind").nth(1).click();
  await waitBgm();
  assert.equal(await p.evaluate(duration=>window.played.find(c=>c.duration===duration).offset,duration),
    checkpoint.sound.bgm.position.seconds);
  assert.equal(introClip(await load(0)).offset,cursor.seconds);
  assert.equal(introClip(await load(2)).offset,0);
  assert.deepEqual(errors,[]);
  console.log("BGM cursor, suspend, B-only loop resume, intro rollback, legacy playback passed",cursor);
} finally {await browser.close()}
