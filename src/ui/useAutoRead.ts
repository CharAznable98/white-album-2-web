import {useEffect, useRef} from "react";

// One timer and one optional screen lock per visible reading interval.
// Slow or denied lock requests must never determine when a line advances.
export function useAutoRead(enabled:boolean, delay:number, advance:()=>void) {
  const step=useRef(advance);
  step.current=advance;
  useEffect(()=>{
    if (!enabled) return;
    const guide=document.querySelector<HTMLDialogElement>(".controls-guide");
    let stop:(()=>void)|undefined, parked=false;
    const sync=()=>{
      if (parked || document.hidden || guide?.open) {
        stop?.();
        stop=undefined;
        return;
      }
      if (stop) return;
      let active=true, lock:WakeLockSentinel|undefined;
      const timer=window.setInterval(()=>{
        if (active && !document.hidden && !guide?.open) step.current();
      },delay);
      stop=()=>{
        active=false;
        clearInterval(timer);
        if (lock && !lock.released) void lock.release().catch(()=>{});
      };
      // Browsers can refuse this for power, permission or platform reasons.
      void (async()=>{
        try {
          lock=await navigator.wakeLock?.request("screen");
          if (!active && lock && !lock.released) await lock.release();
        } catch { /* The timer remains independent of screen-lock support. */ }
      })();
    };
    const hide=()=>{parked=true;sync();};
    const show=()=>{parked=false;sync();};
    const observer=new MutationObserver(sync);
    if (guide) observer.observe(guide,{attributeFilter:["open"]});
    document.addEventListener("visibilitychange",sync);
    window.addEventListener("pagehide",hide);
    window.addEventListener("pageshow",show);
    sync();
    return ()=>{
      observer.disconnect();
      document.removeEventListener("visibilitychange",sync);
      window.removeEventListener("pagehide",hide);
      window.removeEventListener("pageshow",show);
      stop?.();
    };
  },[enabled,delay]);
}
