import { useLayoutEffect, useState } from "react";

// The desktop mask is also the dialogue background. CSS may load them
// separately (CORS with Origin vs. no-cors). Under Vary: Origin the mask's
// HTTP cache entry is unreachable with a same-origin only-if-cached probe.
// Until clients.claim(), give both layers one same-origin transfer. Retain
// just this one small PNG for the document, including subsequent scenes.
let pending:Promise<string | null> | undefined;
async function loadPlate() {
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),15000);
  let url:string|undefined;
  try {
    const response=await fetch("assets/bgs/root/sys_00001.png",{
      mode:"same-origin",redirect:"error",signal:controller.signal,
    });
    if (response.status!==200 || !/^image\/png(?:;|$)/i.test(response.headers.get("Content-Type") || ""))
      return null;
    url=URL.createObjectURL(await response.blob());
    // A CSP that disallows blob: images must still get the normal CSS URL.
    const image=new Image();
    image.src=url;
    await image.decode();
    return 'url("'+url+'")';
  } catch {
    if (url) URL.revokeObjectURL(url);
    return null;
  } finally { clearTimeout(timeout); }
}

export function usePlateMask(dialogue:boolean) {
  const [image,setImage]=useState<string|null>();
  const needed=__PAGES__ && dialogue && "serviceWorker" in navigator &&
    (pending!==undefined || (!navigator.serviceWorker.controller &&
      matchMedia("(orientation: landscape) and (min-width: 960px) and (min-height: 600px)").matches));
  useLayoutEffect(()=>{
    if (!needed || image!==undefined) return;
    let active=true;
    (pending??=loadPlate()).then(value=>{if (active) setImage(value);});
    return ()=>{active=false;};
  },[needed,image]);
  return needed && image!==null ? image??"none" : undefined;
}
