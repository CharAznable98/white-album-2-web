import { cachedImage } from "../engine/imageCache";
import { sceneryPreview, type Manifest } from "../engine/manifest";
import type { SaveBlob } from "../engine/store";

// One same-tab fallback for a cold quick load. Store only the source plate,
// never the visible canvas (which may include actors or a previous route).
// Raw pixels are immediately drawable even when the script is already cached.
const key="wa2.quick-scenery.v1";
const width=64,height=36;
function surface() {
  const canvas=document.createElement("canvas");
  canvas.width=width;
  canvas.height=height;
  return canvas.getContext("2d")!;
}

export function rememberQuickScenery(manifest:Manifest,blob:SaveBlob) {
  try {
    const preview=sceneryPreview(manifest,blob.scene,blob.bg??blob.bgStems?.[0]??"");
    const image=preview && (cachedImage(preview.original) ?? cachedImage(preview.url));
    if (!preview || !image) return sessionStorage.removeItem(key);
    const ctx=surface();
    ctx.imageSmoothingQuality="high";
    ctx.drawImage(image,0,0,width,height);
    const pixels=btoa(String.fromCharCode(...ctx.getImageData(0,0,width,height).data));
    sessionStorage.setItem(key,JSON.stringify({build:manifest.build,original:preview.original,pixels}));
  } catch { /* Optional cache, independent of the save itself. */ }
}

export function quickScenery(manifest:Manifest,original:string) {
  try {
    const stored=sessionStorage.getItem(key);
    if (!stored || stored.length>width*height*4*4/3+512) return;
    const row=JSON.parse(stored);
    if (row.build!==manifest.build || row.original!==original) return;
    const pixels=atob(row.pixels);
    if (pixels.length!==width*height*4) return;
    const ctx=surface();
    const data=ctx.createImageData(width,height);
    for (let i=0;i<pixels.length;i++) data.data[i]=pixels.charCodeAt(i);
    ctx.putImageData(data,0,0);
    return {original,canvas:ctx.canvas};
  } catch { /* Storage disabled or corrupt. Use the normal preview. */ }
}
