// Keep the manual retry button available. Retry an initial load failure once
// when a valid shell takes control, connectivity returns or a short outage ends.
export function retryBoot(retry:()=>void) {
  const sw=navigator.serviceWorker;
  const cleanup=()=>{
    clearTimeout(timer);
    sw?.removeEventListener("controllerchange",resume);
    window.removeEventListener("online",resume);
  };
  const resume=()=>{
    cleanup();
    retry();
  };
  const timer=setTimeout(()=>{if (navigator.onLine!==false) resume();},1000);
  sw?.addEventListener("controllerchange",resume);
  window.addEventListener("online",resume);
  return cleanup;
}

// register() resolves before install finishes. A failed waitUntil() instead
// makes that installer redundant, so handle both failure notifications.
export function registerOffline(sw:ServiceWorkerContainer,url:string) {
  let stopped=false;
  let scheduled=false;
  let attempts=0;
  let timer:ReturnType<typeof setTimeout> | undefined;
  let installing:ServiceWorker | null=null;
  // A previous controller normally stays active until all its tabs close.
  // It cannot provide this build's offline shell. Only retry upgrades of
  // this app and never displace a newer controller or a waiting installer.
  const target=new URL(url,document.baseURI);
  const release=target.searchParams.get("v");
  const prior=(worker:ServiceWorker|null|undefined)=>{
    if (!worker) return true;
    const script=new URL(worker.scriptURL);
    const id=script.searchParams.get("v");
    return script.origin===target.origin && script.pathname===target.pathname &&
      !!release && /^\d{13}$/.test(release) && !!id && /^\d{13}$/.test(id) && id<release;
  };
  const detach=()=>{
    installing?.removeEventListener("statechange",changed);
    installing=null;
  };
  function cleanup() {
    clearTimeout(timer);
    window.removeEventListener("online",retry);
    detach();
  }
  function failed() {
    // During a rollout several edges can still serve the old shell even
    // after the new tab is playable. Space retries out and reserve one
    // extra attempt for a real reconnection. No reload or takeover.
    const delays=sw.controller ? [1000,4000,12000,30000] : [1000];
    if (stopped || !prior(sw.controller) || attempts>delays.length+1) return;
    scheduled=true;
    if (attempts<=delays.length) timer=setTimeout(retry,delays[attempts-1]);
    window.addEventListener("online",retry);
  }
  function changed() {
    const state=installing?.state;
    if (state==="installing") return;
    detach();
    if (state==="redundant") failed();
  }
  async function retry() {
    if (!scheduled || stopped || navigator.onLine===false) return;
    scheduled=false;
    cleanup();
    void register();
  }
  function observe(worker:ServiceWorker) {
    installing=worker;
    installing.addEventListener("statechange",changed);
    changed();
  }
  async function register() {
    attempts++;
    try {
      // Check the registration before the first call as well as retries.
      // An older page can still be controlled by the previous release
      // while another tab already has the new one installed or in flight.
      if (sw.controller || attempts>1) {
        const current=await sw.getRegistration();
        if (stopped || !prior(current?.waiting)) return;
        if (current?.installing?.scriptURL===target.href) return observe(current.installing);
        if (!prior(current?.installing)) return;
        if (current?.active && new URL(current.active.scriptURL).pathname===target.pathname &&
            !prior(current.active)) return;
      }
      const reg=await sw.register(url);
      if (stopped || !prior(sw.controller) || !reg || !prior(reg.active) || reg.waiting) return;
      if (!reg.installing) return failed();
      if (reg.installing.scriptURL===target.href) observe(reg.installing);
    } catch { failed(); }
  }
  const active=sw.controller && new URL(sw.controller.scriptURL);
  const activeId=active?.searchParams.get("v");
  if (!active || active.pathname!==target.pathname || !activeId || !release ||
      !/^\d{13}$/.test(activeId) || !/^\d{13}$/.test(release) || activeId<=release) void register();
  return ()=>{stopped=true;cleanup();};
}
