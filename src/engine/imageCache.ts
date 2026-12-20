import {imageReader} from "./mediaReader.ts";
import type {LoadFailure} from "./loadStatus.ts";
import {effectiveType,network} from "./network.ts";

// A detached Image shares both the eventual draw source and its in-flight
// transfer with the stage. Archive names stay stable across WebP fallback.
type Pending={
  url:string; image:HTMLImageElement; started:number; hint?:AbortSignal; previewed?:boolean;
  timing?:PerformanceResourceTiming;
  settled?:Set<()=>void>; readers:number; outside?:boolean; discard?:()=>void;
};
const ready=new Map<string,HTMLImageElement>();
// Read-only access for save previews. A cache miss must not start a transfer.
export function cachedImage(url:string) { return ready.get(url); }
const loading=new Map<string,Pending>();
// Image lookups are synchronous, including calls by nested canvas layers.
// Keep the previous frame alive until every consumer of the new one has
// claimed its transfers. Never cancel untracked users or another canvas.
let drawing:Set<Pending>|undefined;
export class FrameImages {
  private held=new Set<Pending>();
  private spare=new Set<Pending>();

  include<T>(paint:()=>T):T {
    const parent=drawing;
    drawing=this.held;
    try {return paint();}
    finally {drawing=parent;}
  }

  draw<T>(paint:()=>T):T {
    const previous=this.held;
    this.held=this.spare;
    this.spare=previous;
    try { return this.include(paint); }
    finally {this.release(previous);}
  }

  discardExcept(keep?:ReadonlySet<string>) {
    this.release(this.held,keep);
  }

  private release(items:Set<Pending>,keep?:ReadonlySet<string>) {
    for (const item of items) {
      if (keep?.has(item.url)) continue;
      items.delete(item);
      if (--item.readers===0 && !item.outside) item.discard?.();
    }
  }
}
const failures=new Map<string,{retry:number;delay:number;reason:LoadFailure;manual?:boolean}>();
function rememberFailure(url:string,delay:number,reason:LoadFailure) {
  failures.set(url,{retry:performance.now()+delay,delay,reason});
  if (failures.size>256) failures.delete(failures.keys().next().value!);
}

// Slot images use the browser's lazy loader. Share a failed thumbnail's
// cooldown with restore so selecting the slot only fetches its original.
export function unavailableThumbnail(url:string) {
  if (!ready.has(url) && !loading.has(url) && !failures.has(url) &&
      url.startsWith("assets/save-previews/"))
    rememberFailure(url,10000,navigator.onLine===false?"offline":"unknown");
}
export function imageFailure(url:string) {
  if (!loading.has(url)) return failures.get(url)?.reason;
}
// Invalidate only the backoff. The next foreground read owns this retry,
// preserving the cache-busting query and the frame's cancellation token.
export function retryImage(url:string) {
  const failed=failures.get(url);
  if (failed && !loading.has(url)) failed.manual=true;
}
// The document's Resource Timing buffer usually fills during a long
// chapter. Observe only live image attempts without clearing that buffer.
function timingFor(item:PerformanceEntry,entry:Pending) {
  return item.startTime>=entry.started && item.name.split("#",1)[0]===entry.image.src?.split("#",1)[0];
}
function noteTimings(items:PerformanceEntry[]) {
  for (const item of items) {
    if ((item as PerformanceResourceTiming).initiatorType!=="img") continue;
    for (const entry of loading.values()) if (timingFor(item,entry))
      entry.timing=item as PerformanceResourceTiming;
  }
}
function observeImages() {
  if (typeof PerformanceObserver==="undefined") return;
  try {
    const observer=new PerformanceObserver(list=>noteTimings(list.getEntries()));
    observer.observe({entryTypes:["resource"]});
    return observer;
  } catch { /* Older browsers may lack resource observers. */ }
}
const observer=observeImages();
// Image.onerror alone does not distinguish a bad response from bad bytes.
function imageError(entry:Pending):LoadFailure {
  if (navigator.onLine===false) return "offline";
  const item=entry.timing ?? performance.getEntriesByType?.("resource")
    .find(row=>timingFor(row,entry)) as PerformanceResourceTiming|undefined;
  if (item?.responseStatus===404 || item?.responseStatus===410) return "missing";
  if (item && (item.responseStatus>=400 || item.responseStatus===0)) return "network";
  if (item?.responseStatus===200 && item.encodedBodySize>0) return "decode";
  return "unknown";
}
// Saves, the stage, gallery and every preload share one archive key. Only
// the actual browser transfer uses the optional pixel-identical WebP URL.
const compact=new Set<string>();
const entryPreviews=new Map<string,string>();
export function configurePlates(keys?:string[],entries?:string[]) {
  compact.clear();
  entryPreviews.clear();
  if (Array.isArray(keys)) for (const key of keys) {
    if (/^assets\/bgs\/(?:(?:ic_)?bak\/b\d+|bak\/B980100|root\/f\d{4}(?:_mask)?)\.png$/.test(key)) compact.add(key);
  }
  if (Array.isArray(entries)) for (const key of entries) {
    if (compact.has(key) && /^assets\/bgs\/(?:ic_)?bak\/b\d+\.png$/.test(key))
      entryPreviews.set(key,key.replace("assets/bgs/","assets/entry-previews/").slice(0,-4)+".avif");
  }
}
let bytes=0;
const weight=(image:HTMLImageElement)=>image.naturalWidth*image.naturalHeight*4 || 0;
function remember(url:string,image:HTMLImageElement) {
  ready.set(url,image);
  bytes+=weight(image);
  // Use decoded pixels, not PNG bytes. Allow a working set of layers
  // (panorama, mask, cast, weather) to exceed the soft memory limit.
  while (ready.size>24 || (bytes>64*1024**2 && ready.size>8)) {
    const [key,first]=ready.entries().next().value!;
    ready.delete(key);
    bytes-=weight(first);
  }
}
if (typeof window!=="undefined") window.addEventListener("online",()=>{
  for(const item of failures.values()) item.retry=0;
});

type ImageHint="speculative"|"chapter"|"entry";
function request(url:string,hint?:AbortSignal,kind:"stage"|ImageHint|"restore"="stage") {
  const hit=ready.get(url);
  if (hit) {
    if (!hint) {
      ready.delete(url);
      ready.set(url,hit);
    }
    return hit;
  }
  const pending=loading.get(url);
  if (pending) {
    if (!hint && pending.hint) {
      pending.hint=undefined;
      pending.image.fetchPriority="high";
    }
    return null;
  }
  const failed=failures.get(url);
  if (failed && (hint || (!failed.manual && (performance.now()<failed.retry || navigator.onLine===false)))) return;
  if (loading.size>=24 || (kind==="speculative" && loading.size)) return null;
  if (failed) failed.manual=false;
  const image=new Image();
  const entry:Pending={url,image,hint,started:performance.now(),readers:0};
  loading.set(url,entry);
  image.decoding="async";
  if (hint) image.fetchPriority=kind==="restore" ? "auto" : "low";
  const finish=(state:"loaded"|"failed"|"cancelled",reason?:LoadFailure)=>{
    if (loading.get(url)!==entry) return;
    clearTimeout(timeout);
    hint?.removeEventListener("abort",cancel);
    image.onerror=image.onload=null;
    if (state==="failed" && observer) noteTimings(observer.takeRecords());
    loading.delete(url);
    entry.discard=undefined;
    entry.settled?.forEach(notify=>notify());
    if (state==="cancelled") return;
    if (state==="failed" || !image.naturalWidth) {
      // Only a prediction may fail without delaying the first real read.
      // A chosen entry or save has already started its foreground transfer.
      const speculative=(kind==="speculative" || kind==="chapter") && entry.hint;
      const delay=speculative ? 0 : Math.min(60000,(failed?.delay || 500)*2);
      rememberFailure(url,delay,reason??imageError(entry));
      return;
    }
    failures.delete(url);
    remember(url,image);
    if (entry.hint) void image.decode?.().catch(()=>{});
  };
  let reader:ReturnType<typeof imageReader>;
  const start=(path:string)=>{
    entry.timing=undefined;
    reader=imageReader(path);
    image.src=reader?.src??path;
  };
  const stop=()=>{
    image.removeAttribute("src");
    reader?.cancel();
  };
  entry.discard=()=>{
    finish("cancelled");
    stop();
  };
  const cancel=()=>{ if (entry.hint) entry.discard?.(); };
  // A visible preview lets the player read while the full plate shares a
  // slow link with audio. Don't discard 20 s of progress in that case.
  // Missing layers without a preview still have the original deadline.
  const expire=()=>{finish("failed","timeout");stop();};
  let timeout=setTimeout(()=>{
    if (entry.previewed && variant) timeout=setTimeout(expire,25000);
    else expire();
  },20000);
  hint?.addEventListener("abort",cancel,{once:true});
  let variant=compact.has(url);
  const failedImage=()=>{
    if (loading.get(url)!==entry) return;
    if (!variant) { finish("failed"); return; }
    // Keep the original request's cancellation, priority, deadline and
    // waiters. A stale edge or decoder failure must not expose a blank frame.
    variant=false;
    compact.delete(url);
    start(url);
  };
  image.onload=()=>image.naturalWidth ? finish("loaded") : failedImage();
  image.onerror=failedImage;
  const path=variant ? url.slice(0,-4)+".webp" : url;
  start(failed ? path+"?wa2-retry="+Date.now() : path);
  if(image.complete && image.naturalWidth) finish("loaded");
  return ready.get(url) ?? null;
}

// null is pending. undefined indicates a failed request in backoff.
// The stage retains the last frame for both if the layer is essential.
export function getImage(url:string):HTMLImageElement|null|undefined {
  const result=request(url);
  if (result===null) {
    const item=loading.get(url);
    if (item) {
      if (!drawing) item.outside=true;
      else if (!drawing.has(item)) {
        drawing.add(item);
        item.readers++;
      }
    }
  }
  return result;
}

const thumbnail=(url:string)=>url.replace("assets/bgs/","assets/save-previews/").replace(/\.png$/,".webp");
// A chapter AVIF can share a 100 kB/s connection with its two scripts
// and the beginning of both audio tracks. Let the small frame finish
// before starting a competing full plate or abandoning it for a thumbnail.
const chapterPreviewMs=1200;
// Chapter entries can keep the stage at native resolution while the
// lossless image arrives. Restoring a save still reuses its own thumbnail.
function previewPath(url:string) {
  const path=entryPreviews.get(url);
  if (path) {
    if (ready.has(path)) return path;
    const entry=loading.get(path);
    if (entry && performance.now()-entry.started<chapterPreviewMs+200) return path;
  }
  return thumbnail(url);
}
// Only confirmed handoffs may request the temporary frame before the
// stage claims it. Never add a second request to a decoded original.
export function preloadPreview(url:string,signal:AbortSignal) {
  if (ready.has(url) || !compact.has(url) || !/^assets\/bgs\/(?:ic_)?bak\/b\d+\.png$/.test(url)) return;
  const entry=entryPreviews.get(url);
  if (entry && preloadImage(entry,signal,"chapter")) return;
  preloadImage(thumbnail(url),signal,"chapter");
}

export function hasEntryPreview(url:string) {
  const path=entryPreviews.get(url);
  return !!path && ready.has(path) && !ready.has(url) && !loading.has(url);
}
export function chapterPreview(url:string) {
  if (loading.has(url) || ready.has(url)) return;
  const path=previewPath(url);
  const pending=loading.get(path);
  const budget=entryPreviews.get(url)===path ? chapterPreviewMs : 600;
  if (ready.has(path) || (pending && performance.now()-pending.started<budget)) return getImage(path);
}
// Outside a handoff, wait until the stage has claimed a slow transfer.
export function interimPlate(url:string) {
  const item=loading.get(url);
  const preview=previewPath(url);
  const hit=ready.get(preview);
  if (hit) {
    if (item && !item.hint) item.previewed=true;
    return hit;
  }
  if (item?.hint || document.hidden || navigator.onLine===false) return;
  // A fast 404 or decode error can beat the normal preview grace period.
  // Try the matching preview once while the original is in backoff.
  if (!item && (!failures.has(url) || failures.has(preview))) return;
  const link=network(),speed=effectiveType(link);
  // Only the active scene can request a thumbnail. A confirmed 3G link
  // already takes longer than the usual half-second grace period.
  if (link?.saveData || (item && speed!=="3g" && performance.now()-item.started<500)) return;
  // A slow foreground transfer on an otherwise fast link can outlast
  // several lines too. Avoid requesting both preview sizes in parallel.
  const entry=entryPreviews.get(url);
  if (entry && (speed==="4g" || speed==="3g" || !speed) && !failures.has(entry) &&
      !loading.has(entry) && !loading.has(preview)) return getImage(entry);
  return getImage(preview);
}
export function preloadImage(url:string,signal:AbortSignal,kind:ImageHint="speculative") {
  if(signal.aborted) return false;
  request(url,signal,kind);
  return ready.has(url) || loading.has(url);
}

/** The player chose a save. Its plate and cast can travel together while
 * the script is verified. A stage read adopts each request as usual. */
export function prepareSavedFrame(urls:Iterable<string>,signal:AbortSignal) {
  if (signal.aborted) return;
  for (const url of urls) request(url,signal,"restore");
}

// On a constrained connection give the selected save's small background
// the script's head start. The deadline runs from the tap, not from the
// end of the script transfer. Leave full artwork and cast to the stage.
export function prepareSavedPreview(frame:ReadonlySet<string>,signal:AbortSignal) {
  if (signal.aborted) return;
  const url=frame.values().next().value;
  if (!url || !compact.has(url) || ready.has(url) ||
      !/^assets\/bgs\/(?:ic_)?bak\/b\d+\.png$/.test(url)) return;
  const entry=entryPreviews.get(url);
  const small=thumbnail(url);
  const path=entry && !failures.has(entry) && !ready.has(small) && !loading.has(small) ? entry : small;
  request(path,signal,"restore");
  const pending=loading.get(path);
  if (pending) return waitForImages(new Set([pending]),signal,850);
}

// Hold the previous line and frame together through short differences in
// transfer time. Do not let a dropped image consume the scene's 15 s timeout.
export function settleFrame(urls:Iterable<string>,signal:AbortSignal,preview?:{original:string;url:string}|null) {
  const waiting=new Set<Pending>();
  for (const url of urls) {
    const item=loading.get(url);
    if (item) waiting.add(item);
  }
  return waitForImages(waiting,signal,800,preview);
}

// Extra sound must not take bandwidth away from the first visible frame.
// A failed or cancelled image leaves the sound on its normal demand path.
export async function preparedImages(urls:string[],signal:AbortSignal) {
  const active=new Set<Pending>();
  for (const url of urls) {
    const item=loading.get(url);
    if (item) active.add(item);
  }
  await waitForImages(active,signal,20000);
  return !signal.aborted && urls.every(url=>ready.has(url));
}

// Only wait for the stage's current transfers. Future scenes, speculative
// sprites and thumbnails cannot hold up a music loop.
export function waitForStageArt(signal:AbortSignal,ms:number) {
  const active=new Set<Pending>();
  for (const [url,item] of loading) {
    if (!item.hint && /^assets\/(bgs|sprites)\//.test(url)) active.add(item);
  }
  return waitForImages(active,signal,ms);
}

function waitForImages(waiting:Set<Pending>,signal:AbortSignal,ms:number,preview?:{original:string;url:string}|null) {
  if (!waiting.size || signal.aborted || ms<=0) return;
  return new Promise<void>(resolve=>{
    const finish=()=>{
      clearTimeout(timer);
      clearTimeout(warm);
      signal.removeEventListener("abort",finish);
      for (const item of waiting) item.settled?.delete(done);
      resolve();
    };
    let left=waiting.size;
    const done=()=>{ if (--left===0) finish(); };
    const timer=setTimeout(finish,ms);
    // After a half second of confirmed image delay, give the matching
    // slot thumbnail a head start. Fast reads never request this variant.
    const warm=preview && preview.url!==preview.original ? setTimeout(()=>{
      if (loading.has(preview.original) && !document.hidden && navigator.onLine)
        request(preview.url,signal,"restore");
    },500) : undefined;
    signal.addEventListener("abort",finish,{once:true});
    for (const item of waiting) (item.settled??=new Set()).add(done);
  });
}
