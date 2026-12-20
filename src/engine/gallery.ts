import { bgUrl, musicUrls, type Manifest } from "./manifest.ts";
import { progressSession } from "./store.ts";

export type Chapter = "ic" | "root";
export interface Picture { id:string; name:string; image:string; preview:string }
export const SHELF_KEY = "wa2.gallery.v1";

// Store the chapter of the actual scene as well as the archive URL. The same
// numeric CG can have a different drawing in the other chapter's archive.
const artwork = /^(ic|root)\|assets\/bgs\/(ic|root|ic_bak|bak)\/([bv][12]\d{5})\.png$/i;
const viewed = new Set<string>();
const pending = new Set<string>();
let session:number|undefined;
let owner:number|undefined;
export function bindGallery(reader:number) {
  owner=reader;
  return ()=>{owner=undefined;};
}
function syncShelf() {
  const current=progressSession();
  if (current!==session) {
    session=current;
    viewed.clear();
    pending.clear();
  }
  try {
    const stored:unknown = JSON.parse(localStorage.getItem(SHELF_KEY) ?? "[]");
    if (Array.isArray(stored)) {
      viewed.clear();
      for (const id of stored) if (typeof id==="string" && artwork.test(id)) viewed.add(id);
      for (const id of pending) viewed.add(id);
      return true;
    }
  } catch { /* Session-only shelf in restricted browsing mode. */ }
  return false;
}

export function rememberArtwork(chapter:string, image:string) {
  const id = chapter+"|"+image;
  if (!artwork.test(id)) return;
  const writable=syncShelf();
  if (owner!==undefined && owner!==session) return;
  if (viewed.has(id) && !pending.size) return;
  viewed.add(id);
  pending.add(id);
  if (!writable) return;
  try {
    localStorage.setItem(SHELF_KEY, JSON.stringify([...viewed]));
    pending.clear();
  }
  catch { /* Remains available for the lifetime of this tab. */ }
}

const landmarks:Record<Chapter,Record<string,string>> = {
  ic:{ b100101:"放学以后", b100401:"黄昏时分" },
  root:{ b101300:"校园", b100700:"学校走廊" },
};

export function gallery(m:Manifest, chapter:Chapter) {
  syncShelf();
  const cg:Picture[] = [];
  const scenes:Picture[] = [];
  const available = new Set(viewed);
  // A small, non-spoiling sample so the player can inspect the art before
  // reading. No CG or thumbnail is ever offered on a fresh profile.
  for (const id of Object.keys(landmarks[chapter])) {
    const image = bgUrl(m,chapter,id);
    if (image) available.add(chapter+"|"+image);
  }
  for (const id of [...available].sort()) {
    const match = id.match(artwork);
    if (!match || match[1] !== chapter) continue;
    const [, , archive, name] = match;
    let image = bgUrl(m,chapter,name);
    // Older IC builds selected the IC archive for duplicate names. Keep
    // precisely that viewed version until the canonical one is also seen.
    if (chapter==="ic" && image && !available.has(chapter+"|"+image) &&
        archive===(name.startsWith("b")?"ic_bak":"ic") && m.bgs[archive]?.includes(name))
      image="assets/bgs/"+archive+"/"+name+".png";
    // Never trust an imported/stale URL as a source. Re-resolve it against
    // today's manifest and check that it points at exactly the viewed art.
    if (!image || chapter+"|"+image !== id) continue;
    if (name.startsWith("v")) {
      const thumb = "t"+name;
      const preview = m.bgs[archive]?.includes(thumb) ? "assets/bgs/"+archive+"/"+thumb+".png" : image;
      cg.push({id:name, name:"CG "+name.slice(1),image,preview});
    } else {
      scenes.push({id:name, name:landmarks[chapter][name] ?? "场景 "+name.slice(1),image,preview:image});
    }
  }
  for (const list of [scenes,cg]) list.sort((a,b)=>a.id.localeCompare(b.id));
  const music = Object.keys(m.sound.bgm[chapter] ?? {}).map(Number).sort((a,b)=>a-b)
    .map(id=>{
      const [url,tail] = musicUrls(m,chapter,id);
      return { id, url, tail, name:"曲目 "+String(id).padStart(3,"0") };
    });
  return {cg,scenes,music};
}
