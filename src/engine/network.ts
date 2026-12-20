type Network=EventTarget & {saveData?:boolean;effectiveType?:string;type?:string};
export const network=()=>(navigator as Navigator & {connection?:Network}).connection;

// Measure only bodies that really crossed the network. The application
// and catalog overlap, so count their bytes together and their time once.
// Exclude connection setup and gaps between disjoint requests.
export function startupTransfer(resources:PerformanceResourceTiming[],origin:string) {
  let end=0,ms=0,bytes=0;
  const items=resources.filter(r=>r.name.startsWith(origin+"/") &&
    /\/(?:assets\/index-[\w-]+\.js|data\/manifest(?:-\d+)?\.json)(?:\?|$)/.test(r.name) &&
    r.transferSize>300 && r.encodedBodySize>0 && r.responseStart>0 && r.responseEnd>r.responseStart);
  for (const r of items.sort((a,b)=>a.responseStart-b.responseStart)) {
    ms+=Math.max(0,r.responseEnd-Math.max(end,r.responseStart));
    end=Math.max(end,r.responseEnd);
    bytes+=r.encodedBodySize;
  }
  if (bytes<65536) return;
  return {ms,bytes};
}

export function slowStartup(resources:PerformanceResourceTiming[],origin:string) {
  const sample=startupTransfer(resources,origin);
  return sample && sample.ms>=500 && sample.bytes/sample.ms<250;
}

let constrained=false;
const key="wa2.preload.slowUntil";
function clearHint() {
  try { sessionStorage.removeItem(key); } catch { /* private browsing */ }
}
export function observeStartup() {
  if (typeof window==="undefined" || document.hidden || !performance.getEntriesByType) return;
  const entries=performance.getEntriesByType("resource") as PerformanceResourceTiming[];
  const sample=slowStartup(entries,location.origin);
  constrained=sample===true;
  // A same-tab reload can get the entire shell from cache, with no
  // observable bytes. Never renew the hint without a new measurement.
  if (sample===false) clearHint();
  else try {
    const now=Date.now(),ttl=300000;
    if (sample) sessionStorage.setItem(key,String(now+ttl));
    else {
      const until=Number(sessionStorage.getItem(key));
      constrained=until>now && until<=now+ttl;
    }
  } catch { /* The current measurement works without storage. */ }
  if (!constrained) return;
  // Don't switch policies under an active handoff on a routine RTT
  // update. A reconnect or network switch invalidates the observation.
  const link=network(),type=link?.type,initial=link?.effectiveType;
  const reset=()=>{
    constrained=false;
    clearHint();
    link?.removeEventListener?.("change",changed);
    window.removeEventListener("online",reset);
  };
  const changed=()=>{
    if (link?.type!==type || link?.effectiveType!==initial) reset();
  };
  link?.addEventListener?.("change",changed);
  window.addEventListener("online",reset);
}

export function effectiveType(link=network()) {
  const hint=link?.effectiveType;
  return constrained && (!hint || hint==="4g") ? "3g" : hint;
}
