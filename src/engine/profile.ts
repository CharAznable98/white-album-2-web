import { DELETED_KEY, MANUAL_KEYS, QUICK_KEY, PROFILE_REVISION, exportSave, importSave, isSave, rememberTab, SaveReads, type SaveBlob } from "./store.ts";
import { validDeleted } from "./manualSaves.ts";
import { validMix } from "./voiceMix.ts";
import { validDecision } from "./journey.ts";
import { available, type Scenario, type Option } from "./flow.ts";
import { SHELF_KEY } from "./gallery.ts";
import { INPUT_KEY, inputPrefs } from "./inputPrefs.ts";

export const PROFILE_LIMIT = 8 * 1024 * 1024;
const UNDO = "wa2.restore.v1";
const fixed = ["wa2.settings", INPUT_KEY, "wa2.startup", "wa2.flags", SHELF_KEY, "wa2.journey.v1", "wa2.checkpoints",
  "wa2.save.auto", QUICK_KEY, ...MANUAL_KEYS, DELETED_KEY];
const allowed = (scenes:string[]) => [...fixed,...scenes.filter(s=>/^[1235]\d{3}(?:_\d+)*$/.test(s)).map(s=>"wa2.read."+s)];
const invalid = "备份内容无效或版本不兼容";

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error(invalid);
}
function object(v: unknown): asserts v is Record<string,unknown> {
  check(v && typeof v==="object" && !Array.isArray(v));
}
function fields(v: unknown, names: string) {
  object(v);
  check(Object.keys(v).every(k => names.split(" ").includes(k)));
}
function settings(s: unknown) {
  object(s);
  const ranges: Record<string,number[]> = {
    bgm:[0,1],se:[0,1],voice:[0,1],textSize:[90,150],textSpeed:[1,48],autoDelay:[400,3000],
    lineSpacing:[90,150],dialogOpacity:[40,100],
  };
  for (const [key,value] of Object.entries(s)) {
    if (key==="lang") check(value==="cn" || value==="jp");
    else if (key==="movieQuality") check(value==="high" || value==="standard" || value==="auto");
    else if (key==="skipUnread" || key==="timedDialogue") check(typeof value==="boolean");
    else if (key==="voiceMix") check(validMix(value));
    else if (key==="fontFamily") check(value==="serif" || value==="sans");
    else if (key==="windowStyle") check(value==="modern" || value==="classic");
    else {
      const range=ranges[key];
      check(Array.isArray(range) && typeof value==="number" && value>=range[0] && value<=range[1]);
    }
  }
}

type Raw = Map<string,string>;

function snapshot(keys:string[]): Raw {
  const result: Raw = new Map();
  for (const key of keys) {
    const value=localStorage.getItem(key);
    if (value!==null) result.set(key,value);
  }
  return result;
}

function encode(data:Raw) {
  const entries = Object.fromEntries([...data].map(([key,value])=>
    [key,key.startsWith("wa2.read.") ? value : JSON.parse(value)]));
  const raw=JSON.stringify({format:"wa2-web-profile",version:1,at:new Date().toISOString(),entries});
  check(new TextEncoder().encode(raw).length<=PROFILE_LIMIT);
  return raw;
}

export function previousProfile() {
  try { return localStorage.getItem(UNDO); } catch { return null; }
}

// Stage an undo copy before modifying any key. Release removed/shrunken data
// first, so a quota exception can be rolled back without needing extra space.
function replace(keys:string[], target:Raw) {
  const changed = keys.filter(key => (target.get(key) ?? null) !== localStorage.getItem(key));
  const delta = (k:string) => (target.get(k)?.length ?? 0) - (localStorage.getItem(k)?.length ?? 0);
  for (const key of changed.sort((a,b)=>delta(a)-delta(b))) {
    const value = target.get(key);
    if (value===undefined) localStorage.removeItem(key);
    else localStorage.setItem(key,value);
  }
}

function commit(keys:string[], target:Raw, initial:Raw) {
  const original=snapshot(keys);
  check(JSON.stringify([...original])===JSON.stringify([...initial]));
  const markerKeys=[UNDO,PROFILE_REVISION];
  const prior=snapshot(markerKeys);
  const revision=crypto.getRandomValues(new Uint32Array(4)).join("-");
  const recovery = encode(original);
  localStorage.setItem(UNDO,recovery);
  try {
    // Another tab may receive storage events while the profile is still
    // changing. Pause its merges until this transaction commits or rolls back.
    localStorage.setItem(PROFILE_REVISION,"~"+revision);
    replace(keys,target);
    localStorage.setItem(PROFILE_REVISION,revision);
    rememberTab(null);
  } catch (error) {
    replace(keys,original);
    replace(markerKeys,prior);
    throw error;
  }
}

// Only remember byte-identical saves validated against this running build.
// Never retain a restore closure, a whole script, or a cross-session trust flag.
export class ProfileChecks {
  private verified=new Map<string,Option[]|null>();
  private size=0;
  find(raw:string){return this.verified.get(raw);}
  remember(raw:string,choice:Option[]|null){
    if(this.verified.has(raw))return;
    this.verified.set(raw,choice);
    this.size+=raw.length;
    while(this.size>4*1024*1024){
      const first=this.verified.keys().next().value!;
      this.verified.delete(first);
      this.size-=first.length;
    }
  }
}

export async function previewProfile(raw:string, scenes:string[], memo?:ProfileChecks,
  progress?:(done:number,total:number)=>void) {
  check(new TextEncoder().encode(raw).length<=PROFILE_LIMIT);
  const file:unknown=JSON.parse(raw);
  object(file);
  fields(file,"format version at entries");
  check(file.format==="wa2-web-profile" && file.version===1 && typeof file.at==="string" && Number.isFinite(Date.parse(file.at)));
  object(file.entries);
  const keys=allowed(scenes);
  const original=snapshot(keys);
  const entries = new Map<string,string>();
  const programs = new Map<string,Scenario>();
  const scripts = new Map<string,string[]>();
  const counts = { saves:0, checkpoints:0, read:0, flags:0, gallery:0, decisions:0, settings:false };
  let deleted=0;
  const reads=new SaveReads();
  const jobs:Array<()=>Promise<void>>=[];
  function validateSave(value:unknown,accept:(save:SaveBlob,choice:Option[]|null)=>void) {
    check(isSave(value));
    const source=exportSave(value);
    const known=memo?.find(source);
    if(known!==undefined){
      accept(value,known);
      return;
    }
    jobs.push(async()=>{
      const save=await importSave(source,scenes,programs,scripts,reads);
      const op=programs.get(save.scene)?.ops[save.idx];
      const options=op?.t==="choice"?op.options:null;
      accept(save,options);
      if(memo && source===exportSave(save)) memo.remember(source,options);
    });
  }

  for (const [key,value] of Object.entries(file.entries)) {
    check(keys.includes(key));
    if (key.startsWith("wa2.read.")) {
      check(typeof value==="string" && value.length<=4096 && btoa(atob(value))===value);
      entries.set(key,value);
      counts.read++;
    } else if (key==="wa2.startup") {
      check(value===0 || value===1);
      entries.set(key,String(value));
    } else if (key===INPUT_KEY) {
      const prefs=inputPrefs(value);
      check(prefs);
      entries.set(key,JSON.stringify(prefs));
    } else if (key==="wa2.settings") {
      settings(value);
      entries.set(key,JSON.stringify(value));
      counts.settings=true;
    } else if (key.startsWith("wa2.save.")) {
      validateSave(value,save=>entries.set(key,JSON.stringify(save)));
      counts.saves++;
    } else {
      check(Array.isArray(value));
      if (key===SHELF_KEY) {
        check(value.length<=4096 && value.every(s=>typeof s==="string" &&
          /^(ic|root)\|assets\/bgs\/(ic|root|ic_bak|bak)\/[bv][12]\d{5}\.png$/i.test(s)));
        counts.gallery=value.length;
      } else if (key==="wa2.flags") {
        check(value.length<=256 && value.every(n=>Number.isSafeInteger(n) && n>=0 && n<=65535));
        counts.flags=value.length;
      } else if (key===DELETED_KEY) {
        check(validDeleted(value));
        for (const item of value) validateSave(item.save,save=>{item.save=save;});
        deleted=value.length;
      } else if (key==="wa2.checkpoints") {
        check(value.length<=8);
        value.forEach((item,i)=>validateSave(item,save=>{value[i]=save;}));
        counts.checkpoints=value.length;
      } else if (key==="wa2.journey.v1") {
        const ids=new Set<string>();
        check(value.length<=4096);
        for (const node of value) {
          check(validDecision(node) && !ids.has(node.id));
          ids.add(node.id);
          fields(node,"id save picked");
          validateSave(node.save,(save,options)=>{
            node.save=save;
            check(options && node.picked.length<=options.length);
            const picks=new Set<number>();
            for (const pick of node.picked) {
              fields(pick,"value text");
              const option=options[pick.value-1];
              check(!picks.has(pick.value) && option && available(option,save.route!));
              picks.add(pick.value);
            }
          });
        }
        counts.decisions=value.length;
      } else throw new Error(invalid);
    }
  }
  if(jobs.length){
    let next=0,done=0,cancelled=false;
    progress?.(0,jobs.length);
    const worker=async()=>{
      while(next<jobs.length){
        await jobs[next++]();
        if(!cancelled)progress?.(++done,jobs.length);
      }
    };
    try {await Promise.all(Array.from({length:Math.min(jobs.length,4)},worker));}
    catch(error){cancelled=true;next=jobs.length;reads.cancel();throw error;}
  }
  // Serialize arrays only after all nested saves have been normalized.
  for(const [key,value] of Object.entries(file.entries))
    if(Array.isArray(value)) entries.set(key,JSON.stringify(value));
  return { at:file.at, counts, deleted, restore:()=>commit(keys,entries,original) };
}

export function localProfile(scenes:string[]) {
  return encode(snapshot(allowed(scenes)));
}

export async function backupProfile(scenes:string[]) {
  const raw=localProfile(scenes);
  // Refuse to promise a backup that the same client would not restore.
  await previewProfile(raw,scenes);
  return raw;
}

export type Preview = Awaited<ReturnType<typeof previewProfile>>;
