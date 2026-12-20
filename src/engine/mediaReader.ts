// Multiple tabs may keep the prior worker active for an entire chapter.
// A query isolates mutable files from that worker's unversioned cache;
// leave content-addressed packs and unchanged categories reusable.
let shared:{worker:ServiceWorker;groups:Set<string>}|undefined;
function otherWorker() {
  if (typeof __PAGES__==="undefined" || !__PAGES__ || typeof navigator==="undefined") return;
  const worker=navigator.serviceWorker?.controller;
  if (!worker || worker.scriptURL===new URL("sw.js?v="+__BUILD__,document.baseURI).href) return;
  return worker;
}

export async function compareMediaVersions(indexes?:Record<string,string>) {
  const worker=otherWorker();
  if (!worker || !indexes) return;
  try {
    const scope=new URL("./",document.baseURI).href;
    const id=new URL(worker.scriptURL).searchParams.get("v");
    if (!id || !/^\d{13}$/.test(id)) return;
    const reply=await caches.match(scope+"data/manifest.json",{cacheName:"wa2-web:"+scope+":"+id+":shell"});
    const prior=await reply?.json();
    if (prior?.build!==id || !prior.mediaIndexes) return;
    const groups=new Set(Object.keys(indexes).filter(key=>/^[a-f0-9]{64}$/.test(indexes[key]) &&
      prior.mediaIndexes[key]===indexes[key]));
    shared={worker,groups};
  } catch { /* Restricted storage. Keep version isolation. */ }
}

export function mediaURL(path:string) {
  const worker=otherWorker();
  if (!worker || !path.startsWith("assets/") || /-[a-f0-9]{16}\.bin(?:\?|$)/.test(path)) return path;
  const [,kind,bank]=path.split("/");
  const group=kind==="audio" ? bank : /^assets\/bgs\/(ic|root|patch)\/(T\d+|weather)\.(png|webp)(?:\?|$)/.test(path)
    ? "title" : kind;
  if (shared?.worker===worker && shared.groups.has(group)) return path;
  return path+(path.includes("?")?"&":"?")+"wa2-media="+__BUILD__;
}

// Some engines stop the page's fetch without notifying its service worker.
// Bind cancellation to this transfer only. Older controllers must never see
// the private header, and a successful transfer sends no extra messages.
function readerToken(url:string) {
  if (typeof __PAGES__==="undefined" || !__PAGES__) return;
  const worker=navigator.serviceWorker?.controller;
  if (!worker || new URL(url,document.baseURI).origin!==location.origin ||
      worker.scriptURL!==new URL("sw.js?v="+__BUILD__,document.baseURI).href ||
      !crypto.randomUUID) return;
  const token=crypto.randomUUID();
  const cancel=()=>{
    try {worker.postMessage({type:"cancel-media",token});}
    catch { /* The controller may have been retired. */ }
  };
  return {token,cancel};
}

// Images can't set headers. A fragment is visible to a matching service
// worker but never sent to the CDN, even if the controller changes.
export function imageReader(url:string) {
  if (!/^assets\/(?:(?:bgs|sprites|save-previews)\/[^?#]+\.(?:png|webp)|entry-previews\/(?:ic_)?bak\/b\d+\.avif)(?:\?wa2-retry=\d+)?$/i.test(url)) return;
  const reader=readerToken(url);
  if (reader) return {src:url+"#wa2-reader="+reader.token,cancel:reader.cancel};
  const src=mediaURL(url);
  if (src!==url) return {src,cancel:()=>{}};
}

// Only a scheduling hint. The actual image still goes through the
// controller's normal version and integrity checks, never a blob URL.
export async function mediaCached(path:string) {
  if (typeof __PAGES__==="undefined" || !__PAGES__ || !navigator.serviceWorker?.controller) return false;
  try {
    const scope=new URL("./",document.baseURI).href;
    const cacheName="wa2-web:"+scope+":"+__BUILD__+":media";
    return !!await caches.match(new URL(path,scope),{cacheName});
  } catch { return false; }
}

function linkReader(url:string,signal:AbortSignal) {
  if (!/^assets\/audio\/(?:bgm|se|voice)\/(?:root|ic)\/[\w-]+\.(?:ogg|bin)(?:\?wa2-retry=\d+)?$/.test(url)) return;
  const reader=readerToken(url);
  if (!reader) return;
  const {token,cancel}=reader;
  signal.addEventListener("abort",cancel,{once:true});
  return {headers:{"X-WA2-Reader":token},release:()=>signal.removeEventListener("abort",cancel)};
}

export async function readMedia<T>(url:string,signal:AbortSignal,low:boolean,consume:(res:Response)=>Promise<T>) {
  signal.throwIfAborted();
  const reader=linkReader(url,signal);
  try {
    const response=await fetch(mediaURL(url),{signal,priority:low?"low":"auto",headers:reader?.headers});
    if (!response.ok || response.headers.get("Content-Type")?.includes("text/html"))
      throw Object.assign(new Error("音频加载失败 "+response.status),{status:response.status});
    return await consume(response);
  } finally {reader?.release();}
}
