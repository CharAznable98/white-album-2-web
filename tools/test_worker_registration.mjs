import {registerOffline} from "../src/engine/bootRecovery.ts";
import assert from "node:assert/strict";
const root="https://example.test/app/";
const target="sw.js?v=1800000000002";
const fake=(id,state)=>Object.assign(new EventTarget(),{scriptURL:root+"sw.js?v="+id,state});
const old=fake("1800000000001","activated"),next=fake("1800000000002","installing");
const future=fake("1800000000003","installed");
globalThis.document={baseURI:root};
globalThis.window=new EventTarget();
const pending=new Map(),timers=[];
let serial=0,calls=0;
globalThis.setTimeout=(fn,ms)=>{pending.set(++serial,fn);timers.push(ms);return serial;};
globalThis.clearTimeout=id=>pending.delete(id);
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const tick=async()=>{
  assert.equal(pending.size,1);
  const [[id,fn]]=pending;
  pending.delete(id);
  fn();
  await settle();
};
const sw={controller:old,getRegistration:async()=>reg,register:async url=>{
  calls++;assert.equal(url,target);throw new Error("offline");
}};
let reg={active:old,waiting:future};
let stop=registerOffline(sw,target);
await settle();
assert.equal(calls,0,"a stale tab must not register over a newer waiting release");
stop();

reg={active:old,installing:next};
stop=registerOffline(sw,target);
await settle();
assert.equal(calls,0,"follow the other tab's matching installer");
reg.installing=null;
next.state="redundant";
next.dispatchEvent(new Event("statechange"));
await tick();
assert.equal(calls,1);
reg.waiting=future;
await tick();
assert.equal(calls,1,"another tab upgraded before the retry");
assert.equal(pending.size,0);
stop();

reg={active:old};
calls=0;
timers.length=0;
stop=registerOffline(sw,target);
await settle();
for(let i=0;i<4;i++)await tick();
assert.deepEqual(timers,[1000,4000,12000,30000]);
assert.equal(calls,5);
for(let i=0;i<3;i++){
  window.dispatchEvent(new Event("online"));
  await settle();
}
assert.equal(calls,6);
assert(!pending.size);
stop();
calls=0;
stop=registerOffline(sw,target);
await settle();
stop();
window.dispatchEvent(new Event("online"));
await settle();
assert.equal(calls,1);
assert(!pending.size);
console.log("Newer releases protected, shared installer observed, bounded retries and cleanup passed");
