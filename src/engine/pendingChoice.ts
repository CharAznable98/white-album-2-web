import type { Manifest } from "./manifest";
import type { Route } from "./flow";
import { journey, sameDecision } from "./journey.ts";
import type { SaveBlob } from "./store.ts";

export type PendingChoice=NonNullable<Route["trail"]>;
const key="wa2.pending-choice.v1";
const field="__wa2Choice";
const limit=12*1024;

// The URL is shareable. Only the original history entry holds this nonce,
// and only its tab has both the receipt and the ordinary pre-choice stop.
export function clearPendingChoice() {
  try { sessionStorage.removeItem(key); } catch { /* private browsing */ }
  try {
    if (!history.state?.[field]) return;
    const state={...history.state};
    delete state[field];
    history.replaceState(Object.keys(state).length ? state : null,"");
  } catch { /* no matching receipt remains */ }
}

function identity(m:Manifest,save:SaveBlob) {
  const digest=m.integrity?.["scenario/"+save.scene+".json"];
  const script=m.integrity?.["scripts/"+save.scope+"/"+save.scene+".txt"];
  if (!digest || !script || !save.route || save.cursor?.kind!=="choice") return;
  return JSON.stringify([save.scene,save.idx,save.cursor.token,save.at,digest,script,save.route]);
}

export function rememberChoice(m:Manifest,save:SaveBlob|null,pick?:PendingChoice) {
  if (!save || !pick) return false;
  const stop=identity(m,save);
  if (!stop) return false;
  try {
    const nonce=Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
    // pagehide already persists the full stop. Never duplicate the log on
    // the input path, even when a long novel has filled the history.
    const receipt=JSON.stringify({nonce,stop,pick});
    if (receipt.length>limit) return false;
    sessionStorage.setItem(key,receipt);
    history.replaceState({...history.state,[field]:nonce},"");
    return true;
  } catch {
    // Leave the ordinary decision save intact on quota/privacy failures.
    clearPendingChoice();
    return false;
  }
}

export function pendingChoice(m:Manifest,save:SaveBlob|null):PendingChoice|undefined {
  const navigation=performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming|undefined;
  if (!save || navigation?.type!=="reload") return;
  try {
    const nonce=history.state?.[field];
    if (typeof nonce!=="string" || !nonce) return;
    const raw=sessionStorage.getItem(key);
    if (!raw || raw.length>limit) return;
    const receipt=JSON.parse(raw);
    if (receipt?.nonce!==nonce || !receipt.stop || receipt.stop!==identity(m,save)) return;
    const pick=receipt.pick;
    // The route log must still contain this actual selection. Clearing or
    // replacing the user's progress must not resurrect an obsolete branch.
    const node=journey().nodes.find(n=>n.id===pick?.id);
    if (!node || !sameDecision(node.save,save) ||
        !node.picked.some(p=>p.value===pick.value)) return;
    return {id:node.id,value:pick.value};
  } catch { return; }
}
