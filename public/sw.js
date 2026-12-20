// A deployment owns only its own scope and namespace. An app sharing the
// origin must never lose its caches when WA2 is upgraded.
const scope = self.registration.scope;
const namespace = "wa2-web:" + scope + ":";
const version = new URL(self.location.href).searchParams.get("v") || "local";
const build = namespace + version;
const shell = build + ":shell";
const runtime = build + ":runtime";
const assets = build + ":media";
// Active and waiting deployments can both be open under one controller.
// Reuse only entries whose identity comes from the requesting document.
const voices = namespace + "shared:voice-v2";
const scenes = namespace + "shared:sri-v1";
const ours = new Set([shell, runtime, assets, voices, scenes]);
const url = path => new URL(path, scope).href;
const manifestPath = "data/manifest.json";
const manifestURL = url(manifestPath);
// Only the first page can acquire media before a worker controls it. On
// upgrades ordinary HTTP cache entries may belong to either document.
const upgradeMarker=url(".wa2-upgrade");
const voicePack = /\/assets\/audio\/voice\/(?:ic|root)\/p(\d{5})(?:-(\d{1,2})(?:-[a-f0-9]{16})?)?\.bin$/;
const looseVoice = /\/assets\/audio\/voice\/(?:ic|root)\/v\d{5}\.ogg$/;
const sceneKey = (key, digest) => key + "?wa2-sri=" + encodeURIComponent(digest);
const sceneDigest = /^sha256-[A-Za-z0-9+/]{43}=$/;
const pcmStream=/\/assets\/audio\/se\/(?:ic|root)\/se\d{5}-([a-f0-9]{16})\.bin$/;

async function validStream(revision,response) {
  const max=20*1024*1024;
  if (Number(response.headers.get("Content-Length"))>max) return false;
  const data=await response.clone().arrayBuffer();
  if (data.byteLength<27 || data.byteLength>max) return false;
  const hash=new Uint8Array(await crypto.subtle.digest("SHA-256",data));
  return [...hash.subarray(0,8)].map(n=>n.toString(16).padStart(2,"0")).join("")===revision;
}

// SPA hosts frequently return index.html with HTTP 200 for missing assets.
// Check both new responses and pre-existing entries from older workers.
function validType(key, response) {
  const ext = new URL(key).pathname.split(".").pop().toLowerCase();
  const type = (response.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  if (ext === "htm" || ext === "html") return type === "text/html";
  if (type.includes("html")) return false;
  if (ext === "js") return /^(?:text|application)\/(?:x-)?(?:java|ecma)script$/.test(type);
  if (ext === "css") return type === "text/css";
  if (ext === "json") return type === "application/json" || type.endsWith("+json");
  if (/^(?:png|jpe?g|gif|webp|avif)$/.test(ext)) return type.startsWith("image/");
  if (ext === "txt") return type === "text/plain";
  return true;
}

async function precache(cache,key,policy="no-cache",signal,integrity) {
  const valid=async response=>response?.status===200 && !response.redirected && validType(key,response) &&
    (!integrity || await validDigest(response,integrity));
  let response=await fetch(key,{cache:policy,signal});
  if (!await valid(response)) {
    if (policy!=="force-cache" || response.status!==200) throw new Error("Missing app asset " + key);
    response=await fetch(key,{cache:"reload",signal});
    if (!await valid(response)) throw new Error("Invalid app asset " + key);
  }
  await cache.put(key,response);
}

async function inspectManifest(response, expected, canonical=false) {
  if (response?.status!==200 || response.redirected || !validType(manifestURL,response)) return "invalid";
  try {
    const data=await response.clone().json();
    if (!Array.isArray(data?.scripts?.root) || !Array.isArray(data?.scripts?.ic)) return "invalid";
    return data.build===expected || (canonical && data.build===version) ? "ok" : "mismatch";
  } catch { return "invalid"; }
}

// Keep this same-origin cache probe for SRI requests only. A module or
// catalog fetched in CORS mode can miss the probe even on the same host.
async function localCopy(req) {
  try {
    return await fetch(req,{mode:"same-origin",cache:"only-if-cached"});
  } catch { /* cache miss, unsupported policy or SRI failure */ }
}
async function releaseManifest(req,expected,canonical=false) {
  const response=await fetch(req,{cache:expected ? "force-cache" : "no-cache"});
  const result=await inspectManifest(response,expected,canonical);
  if (!expected || response.status!==200 || result==="ok") return {response,result};
  // A conditional 304 cannot repair a catalog with an unchanged ETag.
  const fresh=await fetch(req,{cache:"reload"});
  return {response:fresh,result:await inspectManifest(fresh,expected,canonical)};
}

// A new tab can be running the latest JS while the old SW remains active.
// Never substitute the active worker's catalog for the one the tab requested.
async function serveManifest(req) {
  const search=new URL(req.url).search;
  const expected=/^\?v=([\w.-]+)$/.exec(search)?.[1];
  if (search && !expected) return fetch(req);
  const name=expected ? namespace+expected+":shell" : shell;
  const hit=await caches.match(manifestURL,{cacheName:name}).catch(()=>null);
  if (await inspectManifest(hit,expected,!search)==="ok") return hit;
  const {response,result}=await releaseManifest(req,expected,!search);
  if (result==="ok" || !response.ok) return response;
  return new Response(null,{status:502,headers:result==="mismatch" ? {"X-WA2-Release-Mismatch":"1"} : {}});
}

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    // The worker starts after the initial page has loaded. Precache its actual
    // hashed entry points too, or the first offline reload is a blank page.
    const fresh = !await caches.has(shell);
    const cache = await caches.open(shell);
    // Automatic browser update checks can fetch new worker code under an
    // old ?v= URL before the new page registers its own version.
    if (self.registration.active?.scriptURL===self.location.href &&
        await cache.match(url("index.html"))) return;
    try {
      await installShell(cache);
      // Optional. Never let reuse of a previous visit break a clean install.
      await stageMediaIndexes(cache).catch(()=>{});
    } catch (error) {
      // An incomplete deployment must not accumulate a new orphan cache on
      // every load. Never delete a namespace that predated this install.
      if (fresh) await caches.delete(shell).catch(()=>{});
      throw error;
    }
    // Let the browser activate only when the previous worker has released
    // every tab. Replacing it mid-session can orphan old hashed bundles.
  })());
});

// Pages redirects /index.html to the scope root. Navigation requests
// cannot consume a redirected response from CacheStorage. Also handle
// entries installed by the previous worker without dropping saved media.
function navigationShell(response) {
  if (response.status!==200 || !validType(url("index.html"),response)) return;
  if (!response.redirected) return response;
  if (response.url!==scope && response.url!==url("index.html")) return;
  const headers=new Headers(response.headers);
  headers.delete("Content-Encoding");
  headers.delete("Content-Length");
  return new Response(response.body,{headers});
}

function shellEntries(html) {
  const files=new Map();
  for (const match of html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)=["']([^"']+\.(?:js|css))["'][^>]*>/gi)) {
    const asset=url(match[1]);
    if (!asset.startsWith(scope)) continue;
    const integrity=/\bintegrity=["']([^"']*)["']/i.exec(match[0])?.[1];
    // Older releases are unsigned. An invalid digest is never an opt-out.
    if (integrity!==undefined && !sceneDigest.test(integrity)) throw Error("Invalid entry digest");
    files.set(asset,integrity);
  }
  return files;
}

// Browser preload scanners sometimes leave Request.integrity empty,
// even though the parser later enforces SRI. Read the active shell once
// for these requests. Other deployments keep their own entry URLs.
let installedFiles;
async function installedEntry(key) {
  installedFiles??=caches.match(url("index.html"),{cacheName:shell})
    .then(async index=>index && shellEntries(await index.text()))
    .catch(()=>undefined);
  return (await installedFiles)?.get(key);
}

// A partially delivered body can keep the installer alive indefinitely,
// including while validating a clone. Abort all outstanding entry requests
// on a failed attempt. Optional media inheritance has its own deadline.
async function installShell(cache) {
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),12000);
  try {
    await fetchShell(cache,controller.signal);
  } catch(error) {
    controller.abort();
    throw error;
  } finally {clearTimeout(timer);}
}
async function fetchShell(cache,signal) {
    let index = navigationShell(await fetch(url("index.html"), { cache: "no-cache", signal }));
    if (!index) throw new Error("Missing application shell");
    const releaseOf=html=>/<meta\s+name=["']wa2-build["']\s+content=["']([\w.-]+)["']/i.exec(html)?.[1];
    let html = await index.clone().text();
    const stamped=/^\d{13}$/.test(version);
    let marker=releaseOf(html);
    if (stamped && marker!==version) {
      // Pages redirects /index.html to /. During rollout that route can
      // lag behind the tab. Probe once on a separate cache key. Never
      // pair another release's shell with this worker's offline catalog.
      index=navigationShell(await fetch(url("?wa2-shell="+version),{
        cache:"no-store",redirect:"error",signal
      }));
      if (!index) throw new Error("Missing release shell");
      html=await index.clone().text();
      marker=releaseOf(html);
    }
    if ((stamped || marker) && marker!==version) throw new Error("Mismatched HTML release");
    const files=shellEntries(html);
    const manifest=async()=>{
      const target=marker ? manifestURL+"?v="+marker : manifestURL;
      // The page normally just loaded this build-specific URL. A stale
      // browser or CDN response must still pass the embedded build check.
      let {response,result}=await releaseManifest(new Request(target,{signal}),marker);
      if (result==="mismatch" && /^\d{13}$/.test(marker)) {
        // The page may already have recovered from a stale edge. Reuse
        // its verified release-specific response for offline launch too.
        const snapshot=new Request(url("data/manifest-"+marker+".json"),{signal});
        ({response,result}=await releaseManifest(snapshot,marker));
      }
      if (result!=="ok") throw new Error("Mismatched catalog release");
      await cache.put(manifestURL,response);
    };
    // Icon metadata is optional. A missing PWA icon or a stalled manifest
    // for home-screen shortcuts must not discard the playable offline shell.
    const optional=async path=>{
      const controller=new AbortController();
      const timer=setTimeout(()=>controller.abort(),3000);
      try {
        const policy=!self.registration.active && path==="favicon.png" ? "force-cache" : "no-cache";
        await precache(cache,url(path),policy,controller.signal);
      } catch { /* retry on ordinary demand */ }
      finally { clearTimeout(timer); }
    };
    await Promise.all([manifest(),optional("favicon.png"),optional("app.webmanifest"), ...[...files].map(([path,integrity]) => {
      // A first visit has just fetched these exact content-hashed files.
      const immutable=/\/assets\/[^/]+-[\w-]{8,}\.(?:js|css)$/.test(path);
      // Signed entry points can be reused during upgrades too. Reject
      // damaged HTTP cache entries and re-fetch with a fresh cache key.
      const reuse=immutable && (integrity || !self.registration.active);
      return precache(cache,path,reuse ? "force-cache" : "no-cache",signal,integrity);
    })]);
    await cache.put(url("index.html"), index);
}

// SRI identifies the exact bytes even across releases. Keep both integrity
// and cancellation requirements when repairing a stale browser cache entry.
async function fetchScene(req) {
  const hit=await localCopy(req);
  if (hit?.status===200 && !hit.redirected && validType(req.url,hit)) return hit;
  req.signal.throwIfAborted();
  return fetch(req,{cache:"reload"});
}

// A player can enter a scene while the worker is installing. The URL of
// its WindowClient is not necessarily updated by history.replaceState().
const priming=new Map();
async function primeScene(id,lang,release) {
  if (release!==undefined && (typeof release!=="string" || !/^[\w.-]+$/.test(release))) return;
  const cacheName=release ? namespace+release+":shell" : shell;
  const manifest=await caches.match(manifestURL,{cacheName});
  const catalog=await manifest?.json();
  if (catalog?.build!==release && !(release===undefined && catalog?.build===version)) return;
  const digests=catalog?.integrity;
  if (!digests) return;
  const scopes=lang==="ja" ? ["root_jp","root","ic"] : ["root","ic","root_jp"];
  const bank=scopes.find(key=>catalog.scripts?.[key]?.includes(id));
  if (!bank) return;
  const paths=["scenario/"+id+".json","scripts/"+bank+"/"+id+".txt"];
  await Promise.allSettled(paths.map(async path=>{
    const integrity=digests[path];
    if (typeof integrity!=="string" || !sceneDigest.test(integrity)) return;
    const revision=catalog.scriptRevisions?.[path];
    if (revision!==undefined && (!/^[a-f0-9]{16}$/.test(revision) || !path.endsWith(".txt"))) return;
    const target=url("data/"+(revision ? path.slice(0,-4)+"."+revision+".txt" : path));
    const key=sceneKey(target,integrity);
    if (priming.has(key)) return priming.get(key);
    const task=(async()=>{
      const hit=await caches.match(key,{cacheName:scenes});
      if (hit?.status===200 && validType(key,hit) && await validDigest(hit,integrity)) return;
      const controller=new AbortController();
      const timeout=setTimeout(()=>controller.abort(),15000);
      try {
        const res=await fetchScene(new Request(target,{integrity,signal:controller.signal}));
        if (res.status===200 && !res.redirected && validType(key,res) &&
            !/no-store/i.test(res.headers.get("Cache-Control") || "")) await remember(scenes,key,res);
      } finally { clearTimeout(timeout); }
    })().finally(()=>priming.delete(key));
    priming.set(key,task);
    return task;
  }));
}

// Never block worker activation or the next navigation on optional prefetch.
self.addEventListener("message", event=>{
  if (event.data?.type!=="cache-current-scene" || !event.source?.url?.startsWith(scope)) return;
  const scene="scene" in event.data ? event.data.scene :
    new URLSearchParams(new URL(event.source.url).hash.slice(1)).get("scene");
  if (typeof scene==="string" && /^[1235]\d{3}(?:_\d+)*$/.test(scene))
    event.waitUntil(primeScene(scene,event.data.lang,event.data.build).catch(()=>{}));
  // Only recover the title artwork this document actually displayed.
  // A deep link needs neither title background nor the logo.
  const {title}=event.data;
  if (typeof title==="string" && /^assets\/bgs\/(ic|root)\/T0000\.(png|webp)$/.test(title)) {
    const variant=(stem,value)=>stem+(value===stem+".webp"?".webp":".png");
    event.waitUntil(caches.open(shell).then(cache=>Promise.allSettled(
      [title,variant("assets/bgs/root/T0010",event.data.logo),"assets/bgs/root/T0020.png",
       "assets/bgs/root/T0101.png","assets/bgs/root/T0201.png","assets/bgs/root/weather.png"
      ].map(path=>precache(cache,url(path),"force-cache"))
    )).catch(()=>{}));
  }
});

// A stable path alone does not identify the bytes in a newer release.
// Download proof only for categories actually stored by an earlier visit.
function mediaGroup(path) {
  if (!path.startsWith("assets/") || /[?#]/.test(path) || voicePack.test("/"+path)) return;
  if (/^assets\/bgs\/(ic|root|patch)\/(T\d+|weather)\.(png|webp)$/.test(path)) return "title";
  const [,folder,bank]=path.split("/");
  return folder==="audio" ? bank : folder;
}
async function previousCaches() {
  return (await caches.keys()).filter(name=>name.startsWith(namespace) && !ours.has(name) &&
    /^[\w.-]+:(?:shell|media|runtime)$/.test(name.slice(namespace.length)));
}
async function previousMedia(names) {
  const entries=[];
  for (const name of names) {
    if (name.endsWith(":runtime")) continue;
    const cache=await caches.open(name);
    for (const req of await cache.keys()) {
      if (!req.url.startsWith(scope)) continue;
      const path=req.url.slice(scope.length);
      const group=mediaGroup(path);
      if (group) entries.push({cache,name,path,group});
    }
  }
  return entries;
}
function indexRequest(hash) {
  if (typeof hash!=="string" || !/^[a-f0-9]{64}$/.test(hash)) return;
  const bytes=hash.match(/../g).map(v=>parseInt(v,16));
  return {key:url("data/media-"+hash+".json"),integrity:"sha256-"+btoa(String.fromCharCode(...bytes))};
}
async function storedIndex(cacheName,index) {
  if (!index) return;
  const {key,integrity}=index;
  const hit=await caches.match(key,{cacheName});
  if (hit?.status===200 && !hit.redirected && validType(key,hit) && await validDigest(hit,integrity)) return hit;
}
async function stageMediaIndexes(cache) {
  const names=await previousCaches();
  if (!names.length) return;
  await cache.put(upgradeMarker,new Response(null));
  const {mediaIndexes,pcmStreams}=await (await cache.match(manifestURL)).json();
  if (!mediaIndexes) return;
  // The catalog already pins both hashes for a compatible old encoding.
  const groups=new Set();
  for (const {path,group} of await previousMedia(names)) {
    if (group!=="se" || !oldPcm(path,pcmStreams)) groups.add(group);
  }
  const signal=AbortSignal.timeout(4000);
  await Promise.allSettled([...groups].map(async group=>{
    const index=indexRequest(mediaIndexes[group]);
    if (!index) return;
    const {key,integrity}=index;
    for (const name of names) {
      if (!name.endsWith(":shell")) continue;
      const old=await storedIndex(name,index);
      if (old) return cache.put(key,old);
    }
    const response=await fetch(key,{cache:"force-cache",integrity,priority:"low",signal});
    if (response.status===200 && !response.redirected && validType(key,response) &&
        !/no-store/i.test(response.headers.get("Cache-Control") || "")) await cache.put(key,response);
  }));
}

// An older encoding of identical PCM can stay local. Both the complete file
// and its block table are pinned in the new release. Carry the verified table
// with the file so a second upgrade never needs an obsolete manifest.
function oldPcm(path,streams) {
  const match=pcmStream.exec("/"+path);
  if (!match) return;
  const logical=path.slice("assets/audio/".length,path.lastIndexOf("-"))+".ogg";
  const pins=streams?.[logical]?.legacy;
  if (!Array.isArray(pins) || pins.length!==2 || !pins.every(v=>sceneDigest.test("sha256-"+v))) return;
  const revision=Array.from(atob(pins[0]).slice(0,8),c=>c.charCodeAt(0).toString(16).padStart(2,"0")).join("");
  if (revision===match[1]) return {logical,digest:pins[0],table:"sha256-"+pins[1]};
}
async function oldPcmTable(name,headers,path,old) {
  let table=headers.get("X-WA2-PCM");
  if (!table) {
    const hit=await caches.match(manifestURL,{cacheName:name.replace(/:media$/,":shell")});
    table=JSON.stringify((await hit?.json())?.pcmStreams?.[old.logical]);
  }
  if (table && table.length<=8192 && await validDigest(new Blob([table]),old.table) &&
      JSON.parse(table).path===path) return table;
}

// All old tabs have closed. Re-read their keys to include media that finished
// while the worker waited. No network here, even on an offline restart.
async function inheritMedia(names) {
  const current=await caches.open(shell);
  const {mediaIndexes,pcmStreams}=await (await current.match(manifestURL)).json();
  if (!mediaIndexes) return;
  const indexes=new Map();
  for (const {cache,name,path,group} of await previousMedia(names)) {
    if (!indexes.has(group)) {
      const index=indexRequest(mediaIndexes[group]);
      const data=await storedIndex(shell,index).then(hit=>hit?.json()).catch(()=>null);
      indexes.set(group,data);
    }
    const old=group==="se" && oldPcm(path,pcmStreams);
    const digest=old?.digest || indexes.get(group)?.[path];
    if (!digest) continue;
    try {
      const key=url(path);
      const hit=await cache.match(key);
      if (hit?.status!==200 || hit.redirected || (hit.url && hit.url!==key) || !validType(key,hit) ||
          hit.headers.has("Content-Range") || /no-store/i.test(hit.headers.get("Cache-Control") || "")) continue;
      const bytes=await hit.blob();
      if (bytes.size>25*1024*1024) continue;
      if (!await validDigest(bytes,"sha256-"+digest)) continue;
      const headers=new Headers(hit.headers);
      if (old) {
        const table=await oldPcmTable(name,headers,path,old);
        if (!table) continue;
        headers.set("X-WA2-PCM",table);
      }
      headers.delete("Content-Encoding");
      headers.set("Content-Length",String(bytes.size));
      const response=new Response(bytes,{headers});
      if (group==="title") await current.put(key,response);
      else await remember(assets,key,response);
    } catch { /* A single evicted or damaged entry cannot block activation. */ }
  }
}

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const names=await previousCaches().catch(()=>[]);
    if (names.length) await inheritMedia(names).catch(()=>{});
    await Promise.allSettled(names.map(name=>caches.delete(name)));
    await self.clients.claim();
  })());
});

// The page can ask for an arbitrary part of a previously downloaded movie.
// Only slice complete cached files. Unsupported multi-ranges go to the server.
function byteRange(header,size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return {start,end};
}
function unsatisfiable(size) {
  return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + size } });
}
async function partial(full, header) {
  const body = await full.blob();
  const size = body.size;
  const bounds=byteRange(header,size);
  if (!bounds) return null;
  const {start,end}=bounds;
  if (start > end || start >= size) return unsatisfiable(size);
  const headers = new Headers(full.headers);
  headers.delete("Content-Encoding");
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Length", String(end - start + 1));
  headers.set("Content-Range", "bytes " + start + "-" + end + "/" + size);
  return new Response(body.slice(start, end + 1), { status: 206, headers });
}

// CacheStorage rejects HTTP 206 responses. A common bytes=0- request already
// returns the entire file, so promote it only after checking Content-Range.
function completeResponse(response) {
  if (response.status === 200) return response.clone();
  const range = /^bytes 0-(\d+)\/(\d+)$/.exec(response.headers.get("Content-Range") || "");
  if (response.status !== 206 || !range || Number(range[1]) + 1 !== Number(range[2])) return null;
  const copy = response.clone();
  const headers = new Headers(copy.headers);
  headers.delete("Content-Range");
  return new Response(copy.body, { headers });
}

// An abort can reach the worker before its fetch event. Keep a small set of
// short-lived cancellations, always keyed by both the sender and the reader.
const mediaReaders=new Map(),earlyAborts=new Map();
const readerId=/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
self.addEventListener("message",event=>{
  if (event.data?.type!=="cancel-media" || !event.source?.id || !event.source.url?.startsWith(scope) ||
      typeof event.data.token!=="string" || !readerId.test(event.data.token)) return;
  const id=event.source.id+":"+event.data.token;
  const active=mediaReaders.get(id);
  if (active) return active.abort();
  if (earlyAborts.size>=128) earlyAborts.delete(earlyAborts.keys().next().value);
  earlyAborts.set(id,performance.now()+5000);
});
function mediaRequest(event) {
  const req=event.request;
  const fragment=req.destination==="image" && /#wa2-reader=([\da-f-]{36})$/.exec(req.url);
  const token=fragment ? fragment[1] : req.headers.get("X-WA2-Reader");
  if (!token) return;
  const headers=new Headers(req.headers);
  headers.delete("X-WA2-Reader");
  // Keep the same HTTP cache and CacheStorage key on every frame.
  const request=fragment ? new Request(req.url.split("#")[0],req) : new Request(req,{headers});
  const id=event.clientId+":"+token;
  if (!event.clientId || !readerId.test(token) || mediaReaders.has(id) || mediaReaders.size>=128)
    return {request};
  const handle=new AbortController();
  if (earlyAborts.get(id)>performance.now()) handle.abort();
  earlyAborts.delete(id);
  mediaReaders.set(id,handle);
  return {request,handle,done:()=>mediaReaders.delete(id)};
}

// One network reader, driven by the page. A clone writing to CacheStorage
// would keep pulling a discarded scene or audio cue until the last byte.
// Account for unfinished transfers AND waiting cache writes across buckets.
const staging={used:0,limit:48*1024*1024};
const streamedMedia=/^assets\/(?:movies\/[^/]+\.mp4|(?:bgs|sprites|save-previews)\/.+\.(?:png|webp)|entry-previews\/(?:ic_)?bak\/b\d+\.avif|audio\/.+\.(?:ogg|bin))$/i;
function streamAsset(event,name,key,response,handle,transfer) {
  const encoded=response.headers.has("Content-Encoding");
  const length=encoded || !response.headers.has("Content-Length") ? null :
    Number(response.headers.get("Content-Length"));
  const limit=voicePack.test(key) ? 384*1024 : 25*1024*1024;
  const range=response.headers.get("Content-Range");
  if (!response.body || (length!==null && (!Number.isSafeInteger(length) || length<1 || length>limit)) ||
      !(response.status===200 && !range ||
        (response.status===206 && length && range==="bytes 0-"+(length-1)+"/"+length))) return response;
  const headers=new Headers(response.headers);
  // fetch() exposes decoded bytes. Neither the transfer encoding nor the
  // compressed length describes the body seen by the game or offline reads.
  if (encoded) {
    headers.delete("Content-Encoding");
    headers.delete("Content-Length");
  }
  const reader=response.body.getReader();
  let finish,size=0,reserved=0,parts=[],closed=false;
  if (transfer) transfer.streaming=true;
  event.waitUntil(new Promise(resolve=>{finish=resolve;}));
  const discard=()=>{
    staging.used-=reserved;
    reserved=0;
    parts=null;
  };
  // Fixed-size slabs also bound bookkeeping for tiny HTTP chunks. Exceeding
  // the budget only disables caching this transfer, never its playback.
  function append(value) {
    if (!parts) return;
    if (size+value.byteLength>(length??limit)) return discard();
    for(let pos=0;pos<value.byteLength;) {
      if (size===reserved) {
        const capacity=Math.min(65536,(length??limit)-size);
        if (staging.used+capacity>staging.limit) return discard();
        parts.push(new Uint8Array(capacity));
        reserved+=capacity;
        staging.used+=capacity;
      }
      const slab=parts[parts.length-1];
      const n=Math.min(value.byteLength-pos,reserved-size);
      slab.set(value.subarray(pos,pos+n),slab.length-(reserved-size));
      size+=n;
      pos+=n;
    }
  }
  async function settle(complete) {
    if (closed) return;
    closed=true;
    transfer?.done?.();
    try {
      if (!complete || !parts || !size || (length!==null && size!==length)) return;
      const last=parts.length-1;
      parts[last]=parts[last].subarray(0,parts[last].length-(reserved-size));
      const body=new Blob(parts);
      parts=null;
      const stored=new Headers(headers);
      stored.delete("Content-Range");
      stored.set("Content-Length",String(size));
      await remember(name,key,new Response(body,{headers:stored}));
    } catch { /* optional storage must not interrupt the reader */ }
    finally {discard(); finish();}
  }
  const stream=new ReadableStream({
    async pull(controller) {
      try {
        const {value,done}=await reader.read();
        if (closed) return;
        if (!done) {
          append(value);
          controller.enqueue(value);
          return;
        }
        controller.close();
        void settle(true);
      } catch (error) {
        void settle(false);
        controller.error(error);
      }
    },
    cancel(reason) {
      // Firefox can cancel the consumer's stream while reader.cancel() alone
      // leaves the worker's network connection running until EOF.
      handle.abort();
      void settle(false);
      return reader.cancel(reason).catch(()=>{});
    },
  },{highWaterMark:0});
  return new Response(stream,{status:response.status,statusText:response.statusText,headers});
}

// Bound both object count and response bytes. Serialize writes per bucket so
// concurrent voice and scene requests cannot defeat accounting or eviction.
const buckets = new Map([
  [assets, { limit:128*1024*1024, count:384 }],
  [voices, { limit:32*1024*1024, count:384 }],
  [runtime, { limit:8*1024*1024, count:384 }],
  [scenes, { limit:24*1024*1024, count:768 }],
]);
async function sizeOf(response) {
  const length=response.headers.get("Content-Length");
  if (length && /^\d+$/.test(length) && !response.headers.has("Content-Encoding")) return Number(length);
  return (await response.clone().blob()).size;
}
// The Ogg page checksum detects damaged audio even when the WA2V offsets
// and OggS markers survived. Its CRC-32 is non-reflected with zero seed.
let oggTable;
function validOgg(view,start,end,wholeVoice=false) {
  if (!oggTable) oggTable=Uint32Array.from({length:256},(_,i)=>{
    let crc=i<<24;
    for(let bit=0;bit<8;bit++) crc=(crc<<1)^((crc>>>31)*0x04c11db7);
    return crc;
  });
  const bytes=new Uint8Array(view.buffer);
  let serial=0,sequence=0;
  while (start<end) {
    if (start+27>end || view.getUint32(start)!==0x4f676753 || bytes[start+4]!==0) return false;
    const tableEnd=start+27+bytes[start+26];
    if (tableEnd>end) return false;
    let next=tableEnd;
    for (let i=start+27;i<tableEnd;i++) next+=bytes[i];
    if (next>end) return false;
    // A clean page boundary can still be a truncated recording. Each
    // voice is a single stream, unlike arbitrary audio containers.
    if (wholeVoice) {
      if (!sequence) serial=view.getUint32(start+14,true);
      if (view.getUint32(start+14,true)!==serial || view.getUint32(start+18,true)!==sequence ||
          !!(bytes[start+5]&2)!==(sequence===0) || !!(bytes[start+5]&4)!==(next===end)) return false;
      sequence++;
    }
    let crc=0;
    for (let i=start;i<next;i++) {
      const byte=i>=start+22 && i<start+26 ? 0 : bytes[i];
      crc=(crc<<8)^oggTable[(crc>>>24)^byte];
    }
    if ((crc>>>0)!==view.getUint32(start+22,true)) return false;
    start=next;
  }
  return !wholeVoice || sequence>0;
}

async function validVoice(response) {
  const max=25*1024*1024;
  if (!response.headers.has("Content-Encoding") && Number(response.headers.get("Content-Length"))>max) return false;
  const raw=await response.clone().arrayBuffer();
  return raw.byteLength<=max && validOgg(new DataView(raw),0,raw.byteLength,true);
}

async function validPack(pack,response) {
  const max=384*1024;
  if (Number(response.headers.get("Content-Length"))>max && !response.headers.has("Content-Encoding")) return false;
  const data=await response.clone().arrayBuffer();
  const view=new DataView(data);
  if (data.byteLength<20 || data.byteLength>max || view.getUint32(0)!==0x57413256 ||
      view.getUint32(4,true)!==Number(pack[1])) return false;
  let start=view.getUint32(8,true);
  const count=(start-12)/4;
  if (!Number.isInteger(count) || count<2 || count>16 || start>=data.byteLength ||
      (pack[2] && String(count)!==pack[2])) return false;
  for(let i=0;i<count;i++) {
    const end=view.getUint32(12+4*i,true);
    if(end<=start || end>data.byteLength || !validOgg(view,start,end,true)) return false;
    start=end;
  }
  return start===data.byteLength;
}
async function validDigest(hit,integrity) {
  const digest=await crypto.subtle.digest("SHA-256",await (hit instanceof Blob ? hit : hit.clone()).arrayBuffer());
  return "sha256-"+btoa(String.fromCharCode(...new Uint8Array(digest)))===integrity;
}
async function putBounded(state,name,key,response) {
  // Validate a clone, leaving the original network response streaming.
  if (looseVoice.test(key) && !await validVoice(response)) return;
  const pack=voicePack.exec(key);
  if (pack && !await validPack(pack,response)) return;
  const stream=pcmStream.exec(key);
  if (stream && !await validStream(stream[1],response)) return;
  const cache = await caches.open(name);
  if (!state.sizes) {
    const sizes=new Map();
    let used=0;
    for (const req of await cache.keys()) {
      const item=await cache.match(req);
      if (!item) continue;
      const size=await sizeOf(item);
      sizes.set(req.url,size);
      used+=size;
    }
    state.used=used;
    state.sizes=sizes;
  }
  const size=await sizeOf(response);
  if (size>state.limit) return;
  const removeOldest=async()=>{
    const oldest=state.sizes.keys().next().value;
    await cache.delete(oldest);
    state.used-=state.sizes.get(oldest);
    state.sizes.delete(oldest);
  };
  while (state.sizes.size && (state.sizes.size>=state.count && !state.sizes.has(key) ||
      state.used+size-(state.sizes.get(key)||0)>state.limit)) await removeOldest();
  try { await cache.put(key,response.clone()); }
  catch (e) {
    // Retry once, evicting only our own data. The network response remains
    // independent so a full device cannot break playback.
    if (e.name!=="QuotaExceededError" || !state.sizes.size) throw e;
    const target=state.used-size;
    do { await removeOldest(); } while (state.sizes.size && state.used>target);
    await cache.put(key,response);
  }
  state.used+=size-(state.sizes.get(key)||0);
  state.sizes.delete(key);
  state.sizes.set(key,size);
}
function remember(name,key,response) {
  const state=buckets.get(name);
  state.writes=(state.writes || Promise.resolve()).then(()=>putBounded(state,name,key,response)).catch(()=>{});
  return state.writes;
}

// Initial artwork and sound can arrive before clients.claim(). If the
// connection then fails, a normal no-cache request cannot revalidate them.
// Reuse only a local copy from this deployment, never for code or scripts.
async function offlineMedia(req,path,pack) {
  if (!/^\d{13}$/.test(version) || self.registration.waiting ||
      req.signal.aborted || req.cache==="no-store" || req.cache==="reload" ||
      new URL(req.url).search || req.headers.has("Range") ||
      !/^assets\/(?:(?:bgs|sprites)\/.+\.(?:png|webp)|audio\/(?:bgm|se|voice)\/(?:root|ic)\/[\w-]+\.(?:ogg|bin))$/i.test(path))
    return;
  // A fallback here would bypass the checks in inheritMedia, even after
  // rejecting a changed file. HTTP Date cannot distinguish two builds
  // published within one second or separate edges with clock skew.
  if (await caches.match(upgradeMarker,{cacheName:shell})) return;
  const hit=await localCopy(req);
  if (hit?.status!==200 || hit.redirected || hit.url!==req.url || !validType(req.url,hit) ||
      /no-store/i.test(hit.headers.get("Cache-Control") || "")) return;
  // Use HTTP dates from the same origin, not the reader's wall clock.
  // The manifest's deployment timestamp can be earlier than a build stamp
  // from a fast build machine. Reject ambiguous or older copies.
  const catalog=await caches.match(manifestURL,{cacheName:shell});
  const served=Date.parse(catalog?.headers.get("Date"));
  const published=Date.parse(catalog?.headers.get("Last-Modified"));
  const stamp=Math.floor(Number(version)/1000)*1000;
  const bounds=[stamp,published].filter(time=>time<=served);
  const earliest=bounds.length ? Math.max(...bounds) : served;
  if (!(Date.parse(hit.headers.get("Date"))>=earliest)) return;

  // Keep this fallback out of CacheStorage. A later online visit must
  // revalidate the original URL. The application still validates decoding.
  if (pack) return await validPack(pack,hit) ? hit : undefined;
  if (looseVoice.test(req.url)) return await validVoice(hit) ? hit : undefined;
  const stream=pcmStream.exec(req.url);
  if (stream) return await validStream(stream[1],hit) ? hit : undefined;
  if (path.startsWith("assets/audio/")) {
    const bytes=await hit.clone().arrayBuffer();
    if (bytes.byteLength<27 || bytes.byteLength>20*1024*1024) return;
    const view=new DataView(bytes);
    if (path.endsWith(".ogg")) {
      if (!validOgg(view,0,bytes.byteLength)) return;
    } else {
      // WA2P has its own bounded RIFF and Adler-32 checks in the decoder.
      if (!path.startsWith("assets/audio/se/") || view.getUint32(0)!==0x57413250 ||
          view.getUint32(4,true)<=bytes.byteLength || view.getUint32(4,true)>20*1024*1024) return;
    }
  } else {
    const image=await createImageBitmap(await hit.clone().blob());
    image.close();
  }
  return hit;
}

async function serve(event, path,transfer) {
  const req = transfer?.request ?? event.request;
  req.signal.throwIfAborted();
  if (path===manifestPath) return serveManifest(req);
  const navigation = path === "" || path === "index.html";
  const data = path.startsWith("data/");
  const media = path.startsWith("assets/") && !/\.(js|css)$/i.test(path);
  const pack=media && voicePack.exec(url(path));
  const stream=media && pcmStream.exec(url(path));
  const verified=data && sceneDigest.test(req.integrity) && !new URL(req.url).search;
  const signedEntry=/^assets\/index-[\w-]+\.(?:js|css)$/.test(path) &&
    (sceneDigest.test(req.integrity) ? req.integrity : await installedEntry(req.url));
  const name = navigation ? shell : pack?.[2] ? voices : verified ? scenes : media ? assets : runtime;
  const retry = media && /^\?wa2-retry=\d+$/.test(new URL(req.url).search);
  const key = navigation ? url("index.html") : verified ? sceneKey(req.url,req.integrity) : retry ? url(path) : req.url;
  let damaged=false;
  const cached = async () => {
    try {
      for (const cacheName of name===assets || name===runtime ? [name,shell] : [name]) {
        const hit=await caches.match(key,{cacheName});
        if (!hit) continue;
        if (navigation) return navigationShell(hit);
        if (validType(key,hit) && (!pack || await validPack(pack,hit)) &&
            (!looseVoice.test(key) || await validVoice(hit)) &&
            (!stream || await validStream(stream[1],hit)) &&
            (!(verified || signedEntry) || await validDigest(hit,signedEntry || req.integrity))) return hit;
        damaged=true;
      }
    } catch { return undefined; }
  };
  const range = req.headers.get("Range");
  if (!navigation && (!data || verified) && !retry) {
    const hit = await cached();
    if (hit) {
      if (!range) return hit;
      if (!req.headers.has("If-Range")) {
        const slice = await partial(hit, range);
        if (slice) return slice;
      }
    }
  }
  let response;
  const handle=streamedMedia.test(path) ? transfer?.handle ?? new AbortController() : undefined;
  try {
    // A cache-first HTML page would never discover a new build identifier.
    const options=retry || damaged ? {cache:"reload"} : navigation || data ? {cache:"no-cache"} : {};
    if (handle) options.signal=AbortSignal.any ? AbortSignal.any([req.signal,handle.signal]) : handle.signal;
    // Reconstructing a native no-cors video request with any nonempty
    // RequestInit (even just a signal) strips its privileged Range header.
    // Forward it intact. Stream cancellation still closes the body reader.
    response = range && req.mode==="no-cors" ? await fetch(req) :
      verified && !range ? await fetchScene(req) : await fetch(req,options);
    if (response.ok && !validType(key,response)) {
      return (!retry && await cached()) || new Response(null,{status:502,statusText:"Unexpected asset type"});
    }
    if ((navigation || data) && response.status >= 500) return await cached() || response;
  } catch (error) {
    if (handle?.signal.aborted || req.signal.aborted) throw error;
    const hit = !retry && await cached();
    if (hit && !range) return hit;
    if (media && !retry && !damaged) {
      const fallback=await offlineMedia(req,path,pack).catch(()=>undefined);
      if (fallback) return fallback;
    }
    throw error;
  }
  // Install owns the matching app shell. Never overwrite it with the next
  // version's HTML while a new worker is still downloading its dependencies.
  if (name===shell || !response.ok || response.redirected || response.url !== req.url ||
      (!retry && new URL(req.url).search) ||
      /no-store/i.test(response.headers.get("Cache-Control") || "")) return response;
  if (handle) return streamAsset(event,name,key,response,handle,transfer);
  if (signedEntry && (response.status!==200 || !await validDigest(response,signedEntry)))
    return new Response(null,{status:502,statusText:"Unexpected entry digest"});
  if (signedEntry && damaged) {
    // The calling page can belong to another deployment. Only repair a
    // shell entry if that shell itself specifies this exact digest.
    const copy=response.clone();
    event.waitUntil((async()=>{
      const cache=await caches.open(shell);
      if (await installedEntry(key)===signedEntry) {
        await cache.put(key,copy);
        await (await caches.open(runtime)).delete(key);
      } else await remember(runtime,key,copy);
    })().catch(()=>{}));
    return response;
  }
  const copy = completeResponse(response);
  if (copy) event.waitUntil(remember(name, key, copy).catch(() => {}));
  return response;
}

// The optional HD catalog must not block installation. A failed lookup can
// recover on the next playback, even if the original install was offline.
let catalogFlight;
function validFilm(file,name) {
  return file?.name===name && file.chunk===4194304 &&
    Number.isSafeInteger(file.size) && file.size>0 &&
    Array.isArray(file.integrity) && file.integrity.length===Math.ceil(file.size/file.chunk) &&
    file.integrity.every(tag=>typeof tag==="string" && /^sha256-[A-Za-z0-9+/]{43}=$/.test(tag));
}
async function fetchFilmCatalog(key) {
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),5000);
  try {
    const response=await fetch(key,{cache:"reload",signal:controller.signal});
    if (response.status!==200 || response.redirected || !validType(key,response)) return;
    const catalog=await response.clone().json();
    if (!catalog || !Object.keys(catalog).length || !Object.entries(catalog).every(([id,file])=>
      /^\d{3}$/.test(id) && /^mv\d{3}-[a-f0-9]{12}$/.test(file?.name) &&
      file.name.slice(2,5)===id && validFilm(file,file.name))) return;
    if (!/no-store/i.test(response.headers.get("Cache-Control") || ""))
      await caches.open(shell).then(cache=>cache.put(key,response)).catch(()=>{});
    return catalog;
  } finally { clearTimeout(timer); }
}
async function filmInfo(name,id) {
  const key=url("film/index.json");
  try {
    const hit=await caches.match(key,{cacheName:shell});
    const file=(await hit?.json())?.[id];
    if (validFilm(file,name)) return file;
  } catch { /* missing storage or unusable cached JSON */ }
  catalogFlight??=fetchFilmCatalog(key).catch(()=>undefined).finally(()=>{catalogFlight=undefined;});
  const file=(await catalogFlight)?.[id];
  return validFilm(file,name) ? file : undefined;
}

async function fetchFilmBlock(target,integrity,length,controller) {
  const timer=setTimeout(()=>controller.abort(),15000);
  const {signal}=controller;
  const read=async cache=>{
    const response=await fetch(target,{signal,cache,integrity});
    if (response.status!==200 || response.redirected) throw new Error("Missing movie block");
    const bytes=new Uint8Array(await response.arrayBuffer());
    if (bytes.length!==length) throw new Error("Truncated movie block");
    return bytes;
  };
  try {
    return await read("force-cache");
  } catch (error) {
    // SRI can reject after the browser has already stored a damaged response.
    // Bypass that entry once, retaining both integrity and the original deadline.
    if (signal.aborted || navigator.onLine===false) throw error;
    return await read("reload");
  } finally { clearTimeout(timer); }
}

// Concurrent probes and seeks often touch the same block. Share only the
// in-flight transfer. Cancelling one reader must not break another reader.
const filmBlocks=new Map();
async function filmBlock(target,integrity,length,signal) {
  signal.throwIfAborted();
  const key=target+":"+integrity+":"+length;
  let task=filmBlocks.get(key);
  if (!task) {
    task={controller:new AbortController(),readers:0};
    task.promise=fetchFilmBlock(target,integrity,length,task.controller).finally(()=>{
      if (filmBlocks.get(key)===task) filmBlocks.delete(key);
    });
    filmBlocks.set(key,task);
  }
  task.readers++;
  const release=()=>{
    if (--task.readers===0 && filmBlocks.get(key)===task) {
      filmBlocks.delete(key);
      task.controller.abort();
    }
  };
  signal.addEventListener("abort",release,{once:true});
  try {
    const bytes=await task.promise;
    signal.throwIfAborted();
    return bytes;
  } finally {
    signal.removeEventListener("abort",release);
    if (!signal.aborted) release();
  }
}

// The player sees one seekable MP4. Bound memory to one block per reader
// and use the HTTP cache so a long film cannot evict saved scene media.
async function streamFilm(req,name,id) {
  const file=await filmInfo(name,id);
  if (!file) return new Response(null,{status:404});
  const {chunk,size}=file;
  const range=req.headers.get("Range");
  const bounds=range ? byteRange(range,size) : {start:0,end:size-1};
  if (!bounds || bounds.start>bounds.end || bounds.start>=size) return unsatisfiable(size);
  const {start,end}=bounds;
  const headers=new Headers({
    "Content-Type":"video/mp4","Accept-Ranges":"bytes","Content-Length":String(end-start+1),
    "Cache-Control":"no-store",
  });
  if (range) headers.set("Content-Range","bytes "+start+"-"+end+"/"+size);
  const options={status:range ? 206 : 200,headers};
  if (req.method==="HEAD") return new Response(null,options);
  let position=start;
  const controller=new AbortController();
  req.signal.throwIfAborted();
  const stop=()=>{
    req.signal.removeEventListener("abort",stop);
    controller.abort();
  };
  req.signal.addEventListener("abort",stop,{once:true});
  const body=new ReadableStream({
    async pull(writer) {
      const index=Math.floor(position/chunk);
      const offset=index*chunk;
      const target=url("film/"+name+"/"+index+".bin");
      try {
        const bytes=await filmBlock(target,file.integrity[index],Math.min(chunk,size-offset),controller.signal);
        const next=Math.min(end+1,offset+bytes.length);
        writer.enqueue(bytes.subarray(position-offset,next-offset));
        position=next;
        if (position>end) {
          writer.close();
          req.signal.removeEventListener("abort",stop);
        }
      } catch (error) {
        stop();
        throw error;
      }
    },
    cancel:stop,
  },{highWaterMark:0});
  return new Response(body,options);
}

self.addEventListener("fetch", event => {
  const req = event.request;
  if (!req.url.startsWith(scope)) return;
  const path = req.url.slice(scope.length).split(/[?#]/)[0];
  const film=/^film\/(mv(\d{3})-[a-f0-9]{12})\.mp4$/.exec(path);
  if (film && (req.method==="GET" || req.method==="HEAD")) {
    event.respondWith(streamFilm(req,film[1],film[2]));
    return;
  }
  if (req.method !== "GET") return;
  if (path && !/^(?:index\.html$|favicon\.png$|app\.webmanifest$|assets\/|manual\/|data\/)/.test(path)) return;
  const transfer=streamedMedia.test(path) ? mediaRequest(event) : undefined;
  const task=serve(event,path,transfer);
  event.respondWith(transfer ? task.finally(()=>{if (!transfer.streaming) transfer.done?.();}) : task);
});
