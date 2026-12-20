// Independent module instances model readers in two tabs. The only
// shared storage is this in-memory map, never a browser or player profile.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Runner} from "../src/engine/runner.ts";
import {newRoute} from "../src/engine/flow.ts";
import * as a from "../src/engine/store.ts";
import * as b from "../src/engine/store.ts?tab=b";
import * as left from "../src/engine/reading.ts";
import * as right from "../src/engine/reading.ts?tab=b";
import {bindGallery,gallery,rememberArtwork,SHELF_KEY} from "../src/engine/gallery.ts";
import {backupProfile,previewProfile,previousProfile} from "../src/engine/profile.ts";

const memory=new Map();
let fail;
globalThis.localStorage={
  getItem:key=>memory.get(key)??null,
  setItem(key,value) {
    if (fail==="commit" && key===a.PROFILE_REVISION && !value.startsWith("~")) {
      fail=undefined;
      throw new DOMException("quota","QuotaExceededError");
    }
    if (key===fail) throw new DOMException("quota","QuotaExceededError");
    memory.set(key,value);
  },
  removeItem:key=>memory.delete(key),
};
const text=path=>readFileSync(new URL("../public/data/"+path,import.meta.url),"utf8");
const manifest=JSON.parse(text("manifest.json"));
const scenes=manifest.scripts.root;
const flags=()=>JSON.parse(memory.get("wa2.flags")??"[]");
const start=(tab,scene,idx)=>{
  const session=tab.progressSession();
  const runner=new Runner();
  runner.load(scene,text("scripts/root/"+scene+".txt"),JSON.parse(text("scenario/"+scene+".json")),
    newRoute(tab.gameFlags()),idx);
  return {runner,session,end() {
    assert.equal(runner.step().kind,"end");
    tab.unlock(runner.route.flags,session);
  }};
};
const choice=()=>start(b,"2003",460).runner.step().options.map(o=>o.value);
const empty=await backupProfile(scenes);
assert.deepEqual(choice(),[2]);
const first=start(a,"2413",490),second=start(b,"2517",329);
first.end();
assert.deepEqual(flags(),[3,1,24]);
second.end();
assert.deepEqual(flags(),[3,1,24,25]);
assert.deepEqual(choice(),[1,2],"the second ending must not relock the first choice");
assert.deepEqual(a.gameFlags(),flags());

// A failed write remains available to the player and retries even if the
// next stop adds nothing, including a different tab's intervening progress.
const retry=start(a,"2322",424);
fail="wa2.flags";
retry.end();
assert(a.gameFlags().includes(22));
assert(!flags().includes(22));
fail=undefined;
start(b,"2412",304).end();
a.unlock(retry.runner.route.flags,retry.session);
assert.deepEqual(flags(),[3,1,24,25,23,22]);
const old=start(a,"2517",329);
const art=name=>rememberArtwork("ic","assets/bgs/ic/"+name+".png");
const unbind=bindGallery(old.session);
art("v100100");
const full=await backupProfile(scenes);
assert(!full.includes(a.PROFILE_REVISION));
const restore=async raw=>(await previewProfile(raw,scenes)).restore();
for(const key of ["wa2.restore.v1",a.PROFILE_REVISION,"commit"]) {
  const before=new Map(memory);
  fail=key;
  await assert.rejects(restore(empty));
  fail=undefined;
  assert.deepEqual(memory,before,"failed import must roll back the revision and every entry");
  assert.equal(a.progressSession(),old.session);
}
await restore(empty);
old.end();
assert.deepEqual(flags(),[]);
assert.deepEqual(choice(),[2]);
art("v100200");
assert(!memory.has(SHELF_KEY));
assert.equal(gallery(manifest,"ic").cg.length,0);
unbind();

// Restoring an identical set of flags must still retire the old reader.
const blank=start(b,"2413",490);
const undo=previousProfile();
await restore(empty);
blank.end();
assert.deepEqual(flags(),[]);
await restore(undo);
assert.deepEqual(choice(),[1,2]);
assert.equal(gallery(manifest,"ic").cg.length,1);
const stale=start(a,"2413",490);
memory.clear();
stale.end();
assert.deepEqual(flags(),[]);
assert.deepEqual(choice(),[2]);
assert.equal(gallery(manifest,"ic").cg.length,0);
start(a,"2413",490).end();
assert.deepEqual(choice(),[1,2],"a new game may unlock normally after reset");
const oldReader=start(b,"2517",329);
memory.delete("wa2.flags");
oldReader.end();
assert.deepEqual(flags(),[],"even a legacy profile may have its flags explicitly cleared");
fail=SHELF_KEY;
art("v100200");
assert.equal(gallery(manifest,"ic").cg.length,1);
fail=undefined;
art("v100200");
assert.deepEqual(JSON.parse(memory.get(SHELF_KEY)),["ic|assets/bgs/ic/v100200.png"]);
console.log("Progress: 2413 + 2517 preserve 2003 option 1, failed write retries, reset/import/undo and gallery isolation passed");

// Reach the real prompt after unlocking its first option in 2413.
function branch(value) {
  const {runner}=start(a,"2003",460);
  assert.deepEqual(runner.step().options.map(o=>o.value),[1,2]);
  runner.choose(value);
  assert.equal(runner.step().kind,"line");
  assert.equal(runner.idx,value===1?472:511);
  assert.equal(runner.route.g[14],value);
  return runner;
}
start(a,"2413",490).end();
const oldTab=left.bindReading(a.progressSession());
const x=branch(1),y=branch(2);
const beforeChoices=await backupProfile(scenes);
assert(!left.hasRead(x) && !right.hasRead(y));
left.finishReading(x);
assert(right.hasRead(branch(1)));
right.finishReading(y);
const both=await backupProfile(scenes);
const fresh=await import("../src/engine/reading.ts?tab=fresh");
assert(fresh.hasRead(branch(1)) && fresh.hasRead(branch(2)),"both routes must survive a reload");
await restore(beforeChoices);
const next=branch(1);
left.finishReading(next);
assert.equal(next.idx,473,"a retired tab can continue reading locally");
assert(!memory.has("wa2.read.2003"),"old tab must not contaminate a restored profile");
assert(!left.hasRead(branch(1)));
oldTab();
assert(!fresh.hasRead(branch(2)));
fail="wa2.read.2003";
left.finishReading(branch(1));
assert(left.hasRead(branch(1)));
fail=undefined;
right.finishReading(branch(2));
left.finishReading(branch(1));
assert(fresh.hasRead(branch(1)) && fresh.hasRead(branch(2)));
await restore(beforeChoices);
assert(!fresh.hasRead(branch(1)));
await restore(both);
assert(fresh.hasRead(branch(1)) && fresh.hasRead(branch(2)));
console.log("2003 branch read receipts survive two tabs, quota retry, backup and profile restore");
