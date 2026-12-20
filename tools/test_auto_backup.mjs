import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {mock} from "node:test";
import {scheduleBackups} from "../src/engine/autoBackup.ts";
import {newRoute} from "../src/engine/flow.ts";
import {deleteSave,deletedSaves,renameSave,restoreDeleted} from "../src/engine/manualSaves.ts";
import {cursorAt,DELETED_KEY,MANUAL_KEYS,readSave,writeAuto,writeCheckpoint,writeQuick,writeSave} from "../src/engine/store.ts";

const data=new Map();
let blocked,denyDelete;
Object.defineProperty(globalThis,"localStorage",{value:{
  getItem:key=>data.get(key)??null,
  setItem:(key,value)=>{
    if (key===blocked) throw new DOMException("full","QuotaExceededError");
    data.set(key,value);
  },
  removeItem:key=>{
    if (key===denyDelete) throw new DOMException("blocked","SecurityError");
    data.delete(key);
  },
}});
const {ops}=JSON.parse(readFileSync("public/data/scenario/2003.json"));
const lines=ops.flatMap((op,i)=>op.t==="line"?[i]:[]);
const save=(i=0)=>({version:1,scene:"2003",idx:lines[i],scope:"root",at:new Date().toISOString(),label:"测试",
  route:newRoute(),cursor:cursorAt(ops[lines[i]]),speaker:4,sprites:{},bg:null,filter:null});

mock.timers.enable({apis:["Date","setTimeout"],now:10000});
const tick=async ms=>{mock.timers.tick(ms);await Promise.resolve();};
let calls=0;
const upload=async()=>{calls++;return true;};
let stop;
try {
  // Subscribe with existing saves in Node, without a window or document.
  assert(writeSave(0,save()));
  stop=scheduleBackups(upload);
  assert(writeCheckpoint(save()));
  assert(!writeSave(-1,save()));
  blocked=MANUAL_KEYS[1];
  assert(!writeSave(1,save()));
  blocked=undefined;
  await tick(120000);
  assert.equal(calls,0);
  assert(writeSave(1,save()));
  await tick(1499);
  assert.equal(calls,0);
  await tick(1);
  assert.equal(calls,1);
  stop();

  // Edits notify after the whole transaction, never for rolled back changes.
  calls=0;
  stop=scheduleBackups(upload);
  renameSave(0,readSave(0),"新备注");
  await tick(1500);
  assert.equal(calls,1);
  denyDelete=MANUAL_KEYS[0];
  assert.throws(()=>deleteSave(0,readSave(0)),/blocked/);
  await tick(60000);
  assert.equal(calls,1);
  denyDelete=undefined;
  deleteSave(0,readSave(0));
  await tick(1500);
  assert.equal(calls,2);
  denyDelete=DELETED_KEY;
  assert.throws(()=>restoreDeleted(deletedSaves()[0]),/blocked/);
  await tick(60000);
  assert.equal(calls,2);
  denyDelete=undefined;
  assert.equal(restoreDeleted(deletedSaves()[0]),0);
  await tick(1500);
  assert.equal(calls,3);
  stop();

  // A constant stream of new lines must neither starve nor flood the server.
  calls=0;
  stop=scheduleBackups(upload);
  for (let i=0;i<135;i++) {
    assert(writeAuto(save(i%2)));
    await tick(1000);
    assert.equal(calls,i<14?0:i<74?1:i<134?2:3);
  }
  assert(writeAuto(save()));
  assert(writeQuick(save()));
  await tick(3000);
  assert(writeSave(0,save()));
  await tick(1999);
  assert.equal(calls,3);
  await tick(1);
  assert.equal(calls,4);
  await tick(60000);
  assert.equal(calls,4);
  stop();

  const page=new EventTarget(),doc=new EventTarget(),network={onLine:true};
  for (const [key,value] of Object.entries({window:page,document:doc,navigator:network}))
    Object.defineProperty(globalThis,key,{value,configurable:true});
  const online=value=>{network.onLine=value;page.dispatchEvent(new Event(value?"online":"offline"));};
  const hidden=value=>{doc.hidden=value;doc.dispatchEvent(new Event("visibilitychange"));};
  calls=0;
  stop=scheduleBackups(upload);
  assert(writeQuick(save()));
  hidden(true);
  await tick(60000);
  online(false);
  hidden(false);
  await tick(60000);
  assert.equal(calls,0);
  page.dispatchEvent(new Event("pagehide"));
  online(true);
  await tick(60000);
  assert.equal(calls,0);
  page.dispatchEvent(new Event("pageshow"));
  await tick(1);
  assert.equal(calls,1);
  hidden(true);
  assert(writeAuto(save()));
  await tick(60000);
  assert.equal(calls,1);
  hidden(false);
  await tick(1);
  assert.equal(calls,2);
  online(false);
  assert(writeQuick(save()));
  await tick(60000);
  assert.equal(calls,2);
  online(true);
  await tick(1);
  assert.equal(calls,3);
  stop();

  // A slow request cannot overlap another or clear its queued edits.
  calls=0;
  const pending=Promise.withResolvers();
  stop=scheduleBackups(()=>++calls===1?pending.promise:Promise.resolve(true));
  assert(writeQuick(save()));
  await tick(1500);
  assert(writeQuick(save()));
  assert(writeAuto(save()));
  await tick(60000);
  assert.equal(calls,1);
  pending.resolve(true);
  await Promise.resolve();
  await tick(1);
  assert.equal(calls,2);
  stop();

  // Rejections and negative results back off, and later writes cannot
  // defeat the retry limit. A replacement session inherits no pending work.
  calls=0;
  stop=scheduleBackups(async()=>{if (++calls%2) throw new Error("offline");return false;});
  assert(writeSave(0,save()));
  await tick(1500);
  assert.equal(calls,1);
  for (const delay of [60,120,240,480,600,600]) {
    const previous=calls;
    assert(writeQuick(save()));
    await tick(delay*1000-1);
    assert.equal(calls,previous);
    await tick(1);
    assert.equal(calls,previous+1);
  }
  const previousStop=stop;
  stop=scheduleBackups(upload);
  previousStop();
  await tick(900000);
  assert.equal(calls,7);
  assert(writeQuick(save()));
  await tick(1500);
  assert.equal(calls,8);
  assert(writeAuto(save()));
  stop();
  hidden(true);hidden(false);
  online(false);online(true);
  await tick(900000);
  assert.equal(calls,8);
  console.log("Automatic backups passed: committed writes, throttling, pause/resume, serial uploads, retry and cleanup.");
} finally {
  stop?.();
  mock.timers.reset();
}
