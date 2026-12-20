/** Manifest lookup helpers: scope + file resolution for web assets. */
import { configurePlates } from "./imageCache.ts";
import { compareMediaVersions } from "./mediaReader.ts";
import { observeStartup } from "./network.ts";

export interface Manifest {
  build?: string;
  mediaIndexes?:Record<string,string>;
  entryPlates?:Record<string,string | [normal:string|null,reduced:string|null]>;
  losslessPlates?:string[];
  entryPreviews?:string[];
  skyPatch?:string;
  savePreviews?:boolean;
  titleAssets?: Partial<Record<"ic"|"root"|"icPreview"|"rootPreview"|"logo",string>>;
  audioAliases?: Record<string,string>;
  musicBytes?: Record<string,number>;
  musicStarts?: Record<string,import("./musicStart.ts").MusicStart>;
  pcmEffects?: string[];
  pcmStreams?: Record<string,import("./streamEffect.ts").StreamSpec>;
  voicePacks?: import("./voicePacks.ts").VoiceIndex;
  animations?: Record<string,import("./overlays.ts").Animation>;
  integrity?: Record<string,string>;
  scriptRevisions?: Record<string,string>;
  scripts: Record<string, string[]>;
  movies: Record<string, string | null>;
  sprites: Record<string, string[]>;
  bgs: Record<string, string[]>;
  curves?: Record<string, number[]>;
  sound: {
    bgm: Record<string, Record<number, string[]>>;
    se: Record<string, Record<number, string>>;
    sample: string;
    voiceRoles?: Record<string,string>;
  };
}

let cached: Manifest | null = null;
export class ReleaseMismatch extends Error {
  constructor() { super("资源清单与游戏版本不一致，请刷新页面后重试"); }
}

// The same digest is required when playing a scene and validating a saved cursor.
export function fetchData(path:string, signal?:AbortSignal, m=cached, priority:RequestPriority="auto") {
  const integrity=m?.integrity?.[path.slice("data/".length)];
  if (m?.integrity && !integrity) throw new Error("Missing digest for "+path);
  const revision=m?.scriptRevisions?.[path.slice("data/".length)];
  if (revision!==undefined) {
    if (!integrity || !/^[a-f0-9]{16}$/.test(revision) || !path.endsWith(".txt")) throw new Error("Invalid script edition");
    path=path.slice(0,-4)+"."+revision+".txt";
  }
  return fetch(path,{signal,integrity,cache:"no-cache",priority});
}

type CatalogNode=HTMLScriptElement & {firstRead?:{response:Promise<Response|null>;timer:number}};

// The HTML may already be current while an edge or an older controller
// still serves the previous catalog. A distinct path bypasses that entry.
async function recoverCatalog():Promise<Manifest> {
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),6000);
  try {
    const r=await fetch(`data/manifest-${__BUILD__}.json`,{cache:"no-cache",signal:controller.signal});
    if (r.status===200 && !r.redirected && /^(?:application\/json|[^;]+\+json)(?:;|$)/i.test(r.headers.get("Content-Type")??"")) {
      const data=await r.json();
      if (data?.build===__BUILD__) return data;
    }
  } catch { /* Keep the original mismatch so boot can probe for newer HTML. */ }
  finally { clearTimeout(timer); }
  throw new ReleaseMismatch();
}

export async function loadManifest(): Promise<Manifest> {
  if (cached) return cached;
  const path="data/manifest.json"+(__PAGES__ ? "?v="+__BUILD__ : "");
  const node=__PAGES__ && typeof document!=="undefined"
    ? document.querySelector<CatalogNode>("script[data-wa2-catalog]") : null;
  // Take the matching in-flight request once. Retries, dev builds and
  // pages that disallow inline scripts fall back to a fresh transfer.
  const initial=node?.dataset.wa2Catalog===path ? node.firstRead : undefined;
  if (node) delete node.firstRead;
  const controller=new AbortController();
  const timeout=initial?.timer??setTimeout(()=>controller.abort(),15000);
  let data;
  try {
    const r = await (initial?.response??fetch(path, {cache:"no-cache",signal:controller.signal}));
    if (!r) throw new Error();
    if (r.headers.get("X-WA2-Release-Mismatch")!=="1") {
      if (!r.ok || r.headers.get("Content-Type")?.includes("text/html")) throw new Error();
      data = await r.json();
    }
  } catch {
    throw new Error("资源清单加载失败，请检查网络后重试");
  } finally { clearTimeout(timeout); }
  if (__PAGES__ && data?.build!==__BUILD__) data=await recoverCatalog();
  if (!Array.isArray(data?.scripts?.root) || !Array.isArray(data?.scripts?.ic) ||
      !data.bgs || !data.sprites || !data.sound || !data.movies)
    throw new Error("资源清单不完整，请重新加载");
  if (__PAGES__) {
    observeStartup();
    // Never make the title wait for an optional cache lookup.
    void compareMediaVersions(data.mediaIndexes);
  }
  cached = data as Manifest;
  configurePlates(cached.losslessPlates,cached.entryPreviews);
  return cached;
}

export { getImage } from "./imageCache.ts";

// The client resolves names on a case-insensitive filesystem. Keep the real
// archive spelling in the URL so that the same assets work on Linux servers.
const fileIndexes = new WeakMap<string[], Map<string, string>>();
function lookup(names: string[] | undefined, name: string) {
  if (!names) return;
  let index = fileIndexes.get(names);
  if (!index) {
    index = new Map(names.map(file => [file.toLowerCase(), file]));
    fileIndexes.set(names, index);
  }
  return index.get(name.toLowerCase());
}

// Both clients search the root picture archive before IC, even in chapter
// 1001. The audio bank selector is separate. See tools/test_art_scope.py.
export function spriteUrl(m: Manifest, _scope: string, name: string): string | null {
  for (const sc of ["root","ic"]) {
    const file = lookup(m.sprites[sc], name);
    if (file) return `assets/sprites/${sc}/${encodeURIComponent(file)}.png`;
  }
  return null;
}

export function bgUrl(m: Manifest, scope: string, name: string): string | null {
  // Old saves include gallery thumbnails as the first fallback. Never draw
  // one in place of a full-resolution background.
  if (/^tv\d+$/i.test(name)) return null;
  const order = /^b\d+$/i.test(name) ? ["bak","ic_bak"]
    : /^[vh]\d+$/i.test(name) ? ["patch","root","ic"]
    : ["patch", ...scopeOrder(m, scope)];
  for (const sc of order) {
    const file = lookup(m.bgs[sc], name);
    if (file) return `assets/bgs/${sc}/${encodeURIComponent(file)}.png`;
  }
  return null;
}

export function sceneryPreview(m:Manifest,scene:string,name:string) {
  if (!/^b\d+$/i.test(name)) return null;
  const original=bgUrl(m,assetScope(m,scene),name);
  if (!original) return null;
  return {original,url:m.savePreviews ?
    original.replace("assets/bgs/","assets/save-previews/").replace(/\.png$/,".webp") : original};
}

export function musicUrls(m: Manifest, scope: string, track: number): string[] {
  for (const sc of scopeOrder(m, scope)) {
    const names = m.sound.bgm[sc]?.[track];
    if (names) return names.map(name => `assets/audio/bgm/${sc}/${name}.ogg`);
  }
  return [];
}

export function soundUrl(m: Manifest, scope: string, id: number): string | null {
  for (const sc of scopeOrder(m, scope)) {
    const name = m.sound.se[sc]?.[id];
    if (name) return `assets/audio/se/${sc}/${name}.ogg`;
  }
  return null;
}

export function voiceUrl(clip: unknown): string | null {
  return typeof clip === "string" && /^(ic|root)\/v\d{5}$/.test(clip)
    ? `assets/audio/voice/${clip}.ogg` : null;
}

/** Chapter identity, used for audio, gallery progress and UI artwork. */
export function assetScope(m: Manifest, sceneId: string): string {
  return (m.scripts.ic ?? []).includes(sceneId) ? "ic" : scriptScope(m, sceneId);
}

export function movieUrl(m: Manifest, id: number): string | null {
  const key = String(id).padStart(3, "0");
  const direct = m.movies[key];
  if (direct) return direct;
  const ic = m.movies["ic" + key];
  return ic ?? null;
}

function scopeOrder(m: Manifest, scope: string): string[] {
  return scope === "ic" ? ["ic", "root"] : ["root", "ic"];
}

export function scriptScope(m: Manifest, id: string, lang = "cn"): string {
  if (lang === "jp" && (m.scripts["root_jp"] ?? []).includes(id)) return "root_jp";
  if ((m.scripts["root"] ?? []).includes(id)) return "root";
  if ((m.scripts["ic"] ?? []).includes(id)) return "ic";
  if ((m.scripts["root_jp"] ?? []).includes(id)) return "root_jp";
  return "root";
}
