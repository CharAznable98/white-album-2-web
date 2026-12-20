import { INPUT_KEY, inputPrefs } from "./inputPrefs.ts";
import { SHELF_KEY } from "./gallery.ts";
import { sameDecision, type Decision } from "./journey.ts";
import type { DeletedSave } from "./manualSaves.ts";
import { DELETED_KEY, DELETED_LIMIT, type SaveBlob } from "./store.ts";

type Entries = Record<string, unknown>;
type Profile = {at:string; entries:Entries};
type Side = "local" | "remote";

// JSON object order is immaterial. Array order generally matters (history,
// call stacks, checkpoints) so only normalize known sets at their use sites.
function equal(a:unknown,b:unknown):boolean {
  if (a===b) return true;
  if (!a || !b || typeof a!=="object" || typeof b!=="object" || Array.isArray(a)!==Array.isArray(b)) return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length && keys.every(k=>equal((a as Entries)[k],(b as Entries)[k]));
}

function route(save:SaveBlob) {
  const r=save.route;
  return r && {...r,preview:!!r.preview,flags:[...r.flags].sort((a,b)=>a-b)};
}

// Re-entering a line resamples all animation, music, history and weather.
// The actual reading position includes novel pagination and ancestry.
function sameStop(a:SaveBlob|undefined,b:SaveBlob|undefined) {
  if (!a || !b) return a===b;
  return a.scope===b.scope && a.scene===b.scene &&
    equal(a.cursor??a.idx,b.cursor??b.idx) && equal(route(a),route(b)) &&
    (a.paragraph??0)===(b.paragraph??0) && (a.readOffset??0)===(b.readOffset??0);
}

export function equivalentProfiles(a:string,b:string):boolean {
  if (a===b) return true;
  const {"wa2.save.auto":autoA,...left}=JSON.parse(a).entries;
  const {"wa2.save.auto":autoB,...right}=JSON.parse(b).entries;
  return sameStop(autoA,autoB) && equal(left,right);
}

function readUnion(a:string,b:string) {
  const left=atob(a), right=atob(b);
  let out="";
  for (let i=0;i<Math.max(left.length,right.length);i++)
    out+=String.fromCharCode(left.charCodeAt(i)|right.charCodeAt(i));
  return btoa(out);
}

export function hasProgress(entries:Entries) {
  return Object.entries(entries).some(([key,value])=>key.startsWith("wa2.save.") ||
    (key.startsWith("wa2.read.") && /[^\x00]/.test(atob(value as string))) ||
    (Array.isArray(value) && value.length>0));
}

// Preferences are nonblocking. Merge independent edits, including per-actor
// volume, and keep this device's setting on a simultaneous edit.
function settings(base:unknown,local:unknown,remote:unknown):unknown {
  if (equal(local,base)) return remote;
  if (equal(remote,base) || equal(local,remote) || !local || !remote || typeof local!=="object" || typeof remote!=="object")
    return local;
  const l=local as Entries, r=remote as Entries, b=(base??{}) as Entries;
  const out:Entries={};
  for (const key of new Set([...Object.keys(l),...Object.keys(r)])) {
    const value=settings(b[key],l[key],r[key]);
    if (value!==undefined) out[key]=value;
  }
  return out;
}

// Both rings are newest-first. A restored/recycled item from the base must
// not come back merely because the other device added an unrelated item.
function ring<T>(base:T[],local:T[],remote:T[],limit:number,same:(a:T,b:T)=>boolean) {
  const result:T[]=[];
  const has=(list:T[],item:T)=>list.some(other=>same(other,item));
  // Revisiting an old checkpoint or deleting a restored slot again creates
  // a new snapshot, even though it will occupy the same place in the ring.
  const added=(item:T)=>!base.some(previous=>equal(previous,item));
  const l=local.filter(added), r=remote.filter(added);
  const append=(item:T)=>{ if (!has(result,item)) result.push(item); };
  for (let i=0;i<Math.max(l.length,r.length);i++) {
    if (i<l.length) append(l[i]);
    if (i<r.length) append(r[i]);
  }
  for (const item of local) if (has(remote,item)) append(item);
  return result.slice(0,limit);
}

function decisions(base:Decision[],local:Decision[],remote:Decision[],conflict:()=>Side) {
  const index=(nodes:Decision[])=>new Map(nodes.map(node=>[node.id,node]));
  const b=index(base), l=index(local), r=index(remote);
  const result:Decision[]=[];
  // Keep distinct IDs even for an identical prompt. Saves and rewind stops
  // may already reference either predecessor by ID.
  for (const id of new Set([...l.keys(),...r.keys()])) {
    const old=b.get(id), left=l.get(id), right=r.get(id);
    let node:Decision|undefined;
    if (equal(left,old)) node=right;
    else if (equal(right,old) || equal(left,right)) node=left;
    else if (left && right && sameDecision(left.save,right.save)) {
      const picked=new Map(left.picked.map(p=>[p.value,p]));
      for (const pick of right.picked) if (!picked.has(pick.value)) picked.set(pick.value,pick);
      node={...left,picked:[...picked.values()]};
    } else node=conflict()==="remote"?right:left;
    if (node) result.push(node);
  }
  return result;
}

/** Inputs have passed previewProfile. Validate the combined size before applying or uploading. */
export function mergeProfiles(base:string|null,local:string,remote:string,prefer?:Side):{raw:string;conflicts:string[]} {
  const here:Profile=JSON.parse(local), there:Profile=JSON.parse(remote);
  const l=here.entries, r=there.entries, b:Entries=base===null?{}:JSON.parse(base).entries;
  // The title writes preferences before the first game. This shortcut is
  // only for first login: deleting the last manual save after sync is real.
  if (base===null && !hasProgress(l) && hasProgress(r)) return {raw:remote,conflicts:[]};
  const entries:Entries={}, conflicts=new Set<string>();
  for (const key of new Set([...Object.keys(l),...Object.keys(r)])) {
    const old=b[key], left=l[key], right=r[key];
    const conflict=()=>{
      if (!prefer) conflicts.add(key);
      return prefer??"local";
    };
    const choose=()=>conflict()==="remote"?right:left;
    const lists=<T>():[T[],T[],T[]]=>[(old??[]) as T[],(left??[]) as T[],(right??[]) as T[]];
    const same=key==="wa2.save.auto"
      ? (a:unknown,b:unknown)=>sameStop(a as SaveBlob,b as SaveBlob)
      : equal;
    let value:unknown;
    if (same(left,right) || same(left,old)) value=right;
    else if (same(right,old)) value=left;
    else if (key.startsWith("wa2.read.")) value=readUnion((left??"") as string,(right??"") as string);
    else if (key==="wa2.flags" || key===SHELF_KEY) {
      const [,localItems,cloudItems]=lists<number|string>();
      // Avoid uploading an identical set in a different discovery order.
      const union=[...new Set([...cloudItems,...localItems])];
      value=union.length>(key==="wa2.flags"?256:4096)?choose():union;
    } else if (key==="wa2.journey.v1") {
      const nodes=decisions(...lists<Decision>(),conflict);
      value=nodes.length>4096?choose():nodes;
    } else if (key==="wa2.checkpoints") {
      value=ring(...lists<SaveBlob>(),8,sameStop);
    } else if (key===DELETED_KEY) {
      value=ring(...lists<DeletedSave>(),DELETED_LIMIT,(a,b)=>a.slot===b.slot && equal(a.save,b.save));
    } else if (key==="wa2.settings") value=settings(old,left,right);
    else if (key===INPUT_KEY && left && right) {
      const prefs=inputPrefs(left)!;
      const merged=settings(inputPrefs(old)??undefined,prefs,inputPrefs(right)) as typeof prefs;
      // Distinct edits can still assign the same key to two shortcuts.
      value=inputPrefs(merged)??{...merged,keys:prefs.keys};
    } else if (key===INPUT_KEY || key==="wa2.startup") value=left;
    else value=choose();
    if (value!==undefined) entries[key]=value;
  }
  const raw=equal(entries,r)?remote:equal(entries,l)?local:JSON.stringify({...here,entries});
  return {raw,conflicts:[...conflicts]};
}
