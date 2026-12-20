import { flushSync } from "react-dom";

// Keep one disposable, same-URL entry while a dialog is open. Re-arm it
// only if Back left another layer, so UI closes never accumulate history.
const marker = "__wa2Back";
const layers = ".overlay[role=dialog], .overlay [role=dialog], dialog.controls-guide[open], dialog.journey-chart[open]";
let retiring:{base:string; url:string; state:unknown} | undefined;

function snapshot(base:string) {
  const state={...history.state};
  delete state[marker];
  return {base,url:location.href,state:Object.keys(state).length?state:null};
}

// Only the current history entry identifies the last resumable scene.
// Never publish a player's position in the address bar or the share URL.
const field="__wa2Scene";
let current:string|null=history.state?.[field]??null;
export const readerScene=()=>current;
export const legacyScene=()=>/^#scene=([1235]\d{3}(?:_\d+)*)$/.exec(location.hash)?.[1];

export function setReaderScene(scene:string|null) {
  current=scene;
  try {
    const legacy=legacyScene();
    if (!legacy && (history.state?.[field]??null)===scene) return;
    const state={...history.state};
    if (scene) state[field]=scene;
    else delete state[field];
    const next=Object.keys(state).length ? state : null;
    if (legacy) history.replaceState(next,"",location.pathname+location.search);
    else history.replaceState(next,"");
    // A cached load can finish before a pending dialog Back completes.
    if (retiring) retiring=snapshot(retiring.base);
  } catch { /* embedded views may restrict history */ }
}

function topLayer() {
  const open = document.querySelectorAll<HTMLElement>(layers);
  return Array.from(open).reverse().find(el=>!el.hidden && !el.closest("[hidden]"));
}

function dismiss(top: HTMLElement) {
  // The input subpage has its own Back control. Escape there would close
  // the entire settings dialog. Other layers already implement Escape.
  const back = top.querySelector<HTMLButtonElement>(".input-scroll ~ .input-footer > button:first-child");
  if (back) back.click();
  else document.body.dispatchEvent(new KeyboardEvent("keydown",{
    key:"Escape",code:"Escape",bubbles:true,cancelable:true,
  }));
}

export function installBrowserBack() {
  let armed:string | undefined = history.state?.[marker];
  let lastURL=location.href;
  const crossed=new Set<string>();
  let internalHash:{oldURL:string;newURL:string} | undefined;
  let queued=false;
  let forwarding=false;

  function retire() {
    queued=false;
    if (!armed || retiring || forwarding || topLayer()) return;
    // The user clicked Close, pressed Escape, or chose a save. A load
    // can already have updated the deep link and its resume metadata.
    retiring=snapshot(armed);
    armed=undefined;
    try {
      history.back();
    } catch { retiring=undefined; }
  }

  function sync() {
    if (retiring || forwarding) return;
    const top=topLayer();
    if (top && !armed) {
      try {
        history.pushState({...history.state,[marker]:location.href},"");
        armed=lastURL=location.href;
        crossed.delete(armed);
      } catch { /* embedded reader */ }
    } else if (!top && armed && !queued) {
      // Wait for the same UI action to finish replacing dialogs, without
      // racing the next task's explicit reload or navigation.
      queued=true;
      queueMicrotask(retire);
    }
  }

  function traverse() {
    const passedDialog=forwarding;
    forwarding=false;
    const previous=armed;
    const from=lastURL;
    lastURL=location.href;
    armed=history.state?.[marker];
    const retiringEntry=retiring;
    retiring=undefined;
    if (retiringEntry && !armed && retiringEntry.base===location.href) {
      const {state,url,base}=retiringEntry;
      if (url!==base) internalHash={oldURL:url,newURL:base};
      history.replaceState(state,"",url);
      lastURL=url;
      sync();
      return;
    }
    // Forward may revisit a discarded dialog entry. Do not require an
    // extra Back press to leave the underlying reader.
    if (armed) {
      if (from===location.href && crossed.has(armed) && !topLayer() &&
          current===(history.state?.[field]??null)) {
        // Forward is asynchronous. A render between here and the destination
        // popstate must not retire this marker by issuing a competing Back.
        forwarding=true;
        try { history.forward(); return; }
        catch { forwarding=false; }
      }
      if (crossed.has(armed)) restoreEntry();
      sync();
      return;
    }
    // A real hash navigation belongs to the application's scene router.
    if (!previous || passedDialog) { restoreEntry(); return; }
    if (location.href!==previous) {
      // A hand-entered hash put the dialog entry between two real scenes.
      // Browser Forward should pass through it in the same direction.
      crossed.add(previous);
      return;
    }
    const top=topLayer();
    if (top) flushSync(()=>dismiss(top));
    sync();
  }

  function restoreEntry() {
    if (legacyScene()) return; // hashchange will consume the incoming link
    const scene=history.state?.[field]??null;
    if (current!==scene) window.dispatchEvent(new CustomEvent("wa2-traverse",{detail:scene}));
  }

  function hash(event:HashChangeEvent) {
    const skip=internalHash;
    internalHash=undefined;
    if (skip && event.oldURL===skip.oldURL && event.newURL===skip.newURL)
      event.stopImmediatePropagation();
  }

  window.addEventListener("popstate",traverse);
  window.addEventListener("hashchange",hash,true);
  const observer=new MutationObserver(changes=>{
    if (changes.some(c=>c.type==="attributes" ||
      [...c.addedNodes,...c.removedNodes].some(n=>n.nodeType===Node.ELEMENT_NODE))) sync();
  });
  observer.observe(document.body,{subtree:true,childList:true,attributeFilter:["open","hidden"]});
  // Refreshing a dialog URL reopens the underlying page, without a dialog.
  sync();
}
