// A committed save is the only trigger. Until an opted-in, reconciled
// session subscribes, there are no timers, event listeners or cloud calls.
type Change="manual"|"auto";
type Session={changed:(kind:Change)=>void; stop:()=>void};
let active:Session|undefined;

export function notifySave(kind:Change) {
  // A successful local write must stay successful even in a restricted tab.
  try {active?.changed(kind);} catch { /* optional cloud backup */ }
}

const second=1000;
const minute=60*second;

export function scheduleBackups(upload:()=>Promise<boolean>):()=>void {
  active?.stop();
  const page=typeof window==="undefined"?undefined:window;
  const doc=typeof document==="undefined"?undefined:document;
  let hidden=false, stopped=false, sending=false;
  let timer:ReturnType<typeof setTimeout>|undefined;
  let due=Infinity, armed=Infinity;
  let last=-Infinity,retryAt=0,backoff=minute;

  function paused() {
    return hidden || doc?.hidden || globalThis.navigator?.onLine===false;
  }
  function arm() {
    const next=stopped || sending || paused() ? Infinity : Math.max(due,retryAt);
    if (next===armed) return;
    clearTimeout(timer);
    armed=next;
    if (next!==Infinity) timer=setTimeout(send,Math.max(0,next-Date.now()));
  }
  async function send() {
    armed=Infinity;
    if (stopped || sending || paused()) return;
    sending=true;
    due=Infinity; // Writes during this upload belong to the following one.
    last=Date.now();
    let ok=false;
    try { ok=await upload(); }
    catch { /* Same backoff for a rejected or unsuccessful upload. */ }
    if (stopped) return;
    sending=false;
    if (ok) {
      backoff=minute;
      retryAt=0;
    } else {
      retryAt=Date.now()+backoff;
      backoff=Math.min(10*minute,backoff*2);
      due=Math.min(due,retryAt);
    }
    arm();
  }
  function changed(kind:Change) {
    // Use the first uncommitted deadline. Continuous reading cannot starve
    // a backup or create a fresh timer for every line. A manual save can
    // bring it forward while repeated quick saves still share a rate limit.
    const manual=kind==="manual";
    const when=Math.max(Date.now()+(manual?1500:15000),last+(manual?5000:minute));
    due=Math.min(due,when);
    arm();
  }
  const hide=()=>{hidden=true;arm();};
  const show=()=>{hidden=false;arm();};
  function stop() {
    if (stopped) return;
    stopped=true;
    clearTimeout(timer);
    page?.removeEventListener("pagehide",hide);
    page?.removeEventListener("pageshow",show);
    page?.removeEventListener("offline",arm);
    page?.removeEventListener("online",arm);
    doc?.removeEventListener("visibilitychange",arm);
    if (active?.stop===stop) active=undefined;
  }
  page?.addEventListener("pagehide",hide);
  page?.addEventListener("pageshow",show);
  page?.addEventListener("offline",arm);
  page?.addEventListener("online",arm);
  doc?.addEventListener("visibilitychange",arm);
  active={changed,stop};
  return stop;
}
