import type { Route } from "./flow.ts";
import { isSave, progressSession, type SaveBlob } from "./store.ts";
import { plainHistory } from "./rewind.ts";

const KEY = "wa2.journey.v1";
type Pick = { value: number; text: string };
export interface Decision {
  id: string;
  save: SaveBlob;
  picked: Pick[];
}

export function validDecision(value: unknown): value is Decision {
  const node = value as Decision;
  return !!node && typeof node.id === "string" && /^[a-f0-9]{24}$/.test(node.id) &&
    isSave(node.save) && !!node.save.route && node.save.cursor?.kind === "choice" &&
    Array.isArray(node.picked) && node.picked.every(p => p && Number.isSafeInteger(p.value) &&
      p.value > 0 && typeof p.text === "string" && p.text.length <= 512);
}

// Only the decisions touched by this reader can need repair after a concurrent
// write. Replacing a profile or clearing the journal must also clear the
// in-memory fallback, even if no new flag was earned during the replacement.
const own=new Map<string,Decision>();
let session:number|undefined, hadData=false;

function reconcile(nodes:Decision[]) {
  if (!own.size) return false;
  const byId=new Map(nodes.map(node=>[node.id,node]));
  let identities:Set<string>|undefined;
  let changed=false;
  for (const local of own.values()) {
    const remote=byId.get(local.id);
    if (!remote) {
      // Two tabs opening the same unanswered question can allocate different
      // IDs. An empty visit has no predecessor links pointing back to it.
      if (!local.picked.length) {
        identities??=new Set(nodes.map(n=>identity(n.save)));
        if (identities.has(identity(local.save))) continue;
      }
      nodes.push(structuredClone(local));
      changed=true;
      continue;
    }
    if (identity(remote.save)!==identity(local.save)) continue;
    for (const answer of local.picked) {
      if (remote.picked.some(p=>p.value===answer.value)) continue;
      remote.picked.push({...answer});
      changed=true;
    }
  }
  return changed;
}

function readLog(repair=false) {
  const current=progressSession();
  if (current<0) return {nodes:[] as Decision[],temporary:true};
  if (session!==current) {
    own.clear();
    session=current;
    hadData=false;
  }
  try {
    const raw=localStorage.getItem(KEY);
    const list: unknown = JSON.parse(raw ?? "[]");
    if (Array.isArray(list) && list.every(validDecision)) {
      if (!list.length && hadData) own.clear();
      hadData=list.length>0;
      const temporary=reconcile(list);
      if (repair && temporary) persist(list);
      return {nodes:list as Decision[],temporary};
    }
  } catch { /* storage unavailable */ }
  return { nodes: structuredClone([...own.values()]), temporary: true };
}

export function journey() { return readLog(); }

function persist(nodes: Decision[]) {
  if (session!==progressSession()) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(nodes));
    hadData=true;
  } catch { /* Reconcile with current storage again on the next decision. */ }
}

if (typeof window!=="undefined") {
  window.addEventListener("storage",event=>{
    if (!own.size || (event.key!==KEY && event.key!==null)) return;
    // Only write over a journal we could actually read and validate.
    readLog(true);
  });
}

// A single script prompt may be reached with different flags, counters, call
// stacks or predecessors. Never overwrite a decision with a different route.
function identity(save: SaveBlob) {
  const r = save.route!;
  return JSON.stringify([save.scene, save.cursor!.token, r.g, r.pick,
    r.stack.map(frame=>[frame.scene,frame.idx,frame.pick]),
    [...r.flags].sort((a,b) => a-b), !!r.preview, r.trail?.id, r.trail?.value]);
}

export function sameDecision(a:SaveBlob,b:SaveBlob) {
  return !!a.route && !!b.route && a.cursor?.kind==="choice" && b.cursor?.kind==="choice" &&
    identity(a)===identity(b);
}

function record(save: SaveBlob, option?: Pick) {
  const { nodes } = journey();
  const key = identity(save);
  const index = nodes.findIndex(n => identity(n.save) === key);
  const existing = index < 0 ? undefined : nodes.splice(index,1)[0];
  const id = existing?.id ?? Array.from(crypto.getRandomValues(new Uint8Array(12)),
    b=>b.toString(16).padStart(2, "0")).join("");
  const picked = existing?.picked ?? [];
  if (option && !picked.some(p => p.value === option.value))
    picked.push({ value: option.value, text: option.text });
  // Only keep recent context. The full history belongs to a manual save.
  const snapshot = structuredClone({ ...save, label: "分支", history: plainHistory(save.history?.slice(-2)) });
  const node={id,save:snapshot,picked};
  nodes.push(node);
  own.set(id,node);
  persist(nodes);
  return { id, nodes };
}

// The client tracks previous picks per script and prompt across playthroughs.
// Derive them from the route history, independent of the current unlocks.
export function noteChoice(save: SaveBlob) {
  const seen = new Set<number>();
  if (isSave(save) && save.cursor?.kind === "choice" && save.route) {
    for (const node of record(save).nodes) {
      if (node.save.scene === save.scene && node.save.cursor?.token === save.cursor.token)
        for (const pick of node.picked) seen.add(pick.value);
    }
  }
  return seen;
}

export function noteSelection(route: Route, save: SaveBlob | null, option: Pick) {
  if (!isSave(save) || save.cursor?.kind !== "choice" || !save.route) {
    delete route.trail;
    return;
  }
  route.trail = { id: record(save, option).id, value: option.value };
}

/** Path from the earliest recorded predecessor, ignoring orphaned imports. */
export function pathTo(nodes: Decision[], leaf: Decision) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const seen = new Set<string>();
  const path: Decision[] = [];
  let current: Decision | undefined = leaf;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    path.unshift(current);
    const previous: Route["trail"] = current.save.route?.trail;
    if (!previous) break;
    current = byId.get(previous.id);
    if (!current?.picked.some(p => p.value === previous.value)) break;
  }
  return path;
}

// A restored line can be many scenes past the last answer. Follow only
// witnessed answers in this tab's snapshot, never the shared autosave.
export function activeJourney(nodes:Decision[], stop?:SaveBlob|null) {
  const picks=new Map<string,number>();
  const last=stop?.route?.trail;
  const previous=last && nodes.find(n=>n.id===last.id && n.picked.some(p=>p.value===last.value));
  if (previous && last) {
    const path=pathTo(nodes,previous);
    for (const node of path.slice(1)) {
      const edge=node.save.route!.trail!;
      picks.set(edge.id,edge.value);
    }
    picks.set(last.id,last.value);
  }
  if (stop?.cursor?.kind==="choice" && stop.route) {
    const key=identity(stop);
    // Revisited prompts move to the end. A merge can retain two copies
    // with distinct IDs because later branches reference both of them.
    for (let i=nodes.length-1;i>=0;i--) {
      if (identity(nodes[i].save)===key) return {focus:nodes[i],picks};
    }
  }
  return {focus:previous,picks};
}
