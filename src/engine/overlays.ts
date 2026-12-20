import { bgUrl, getImage, type Manifest } from "./manifest.ts";
import type { BnrRec } from "./types.ts";
import { rainSheet } from "./weather.ts";
import { drawBlended } from "./blend.ts";

const FRAME = 1000 / 60;
// Adding display deltas, subtracting a late origin or restoring phase modulo
// 60 seconds can land a few ulps before the same integer clock boundary.
// A nanosecond is far below the shortest script timer unit (1 ms).
export const VISUAL_EPSILON_MS = 1e-6;
type Frame = [number, number, number, number, number, number, number];
export type Animation = { fps: number; ticks: number; frames: Frame[] };
type Fade = { at: number; duration: number; from: number; to: number; timer?:boolean };
type Movement = { at: number; frames: number; start: number[]; target: number[]; sine: boolean };
type Layer = {
  name: string; z: number; atlas: boolean; created: number;
  blend: number; opacity: number; fades: Fade[];
  x: number; y: number; width: number; height: number;
  cx: number; cy: number; scale: number; move?: Movement;
};
export type Layers = Record<number, Layer>;

// Keep only timing data in saves. Layer identity, textures and positioning
// are always replayed from the local scenario, never from an imported URL.
export type LayerTime = {slot:number; age:number; fadeMs?:number; from?:number};
export function validLayerTimes(value:unknown):value is LayerTime[] {
  if (!Array.isArray(value) || value.length>5) return false;
  const slots=new Set<number>();
  for (const entry of value) {
    if (!entry || typeof entry!=="object" || Array.isArray(entry) ||
        Object.keys(entry).some(k=>!["slot","age","fadeMs","from"].includes(k))) return false;
    const {slot,age,fadeMs,from}=entry;
    if (!Number.isInteger(slot) || slot<0 || slot>4 || slots.has(slot) ||
        !Number.isFinite(age) || age<0 || age>=60000) return false;
    if (fadeMs!==undefined || from!==undefined) {
      if (!Number.isFinite(fadeMs) || fadeMs<0 || fadeMs>2500 ||
          !Number.isFinite(from) || from<0 || from>1) return false;
    }
    slots.add(slot);
  }
  return true;
}

export function layerTimes(layers:Layers, now:number):LayerTime[]|undefined {
  const result:LayerTime[]=[];
  for (const [slot,layer] of Object.entries(layers)) {
    // The 2, 4 and 5 second loops all divide one minute. The delayed
    // fades in 1007 are inside a blocking sequence without a save stop.
    const fade=layer.fades.find(f=>f.at<=now && now+VISUAL_EPSILON_MS<f.at+f.duration);
    if (!layer.atlas && !fade) continue;
    const time:LayerTime={slot:Number(slot),age:Math.max(0,now-layer.created)%60000};
    if (fade) {
      time.fadeMs=now-fade.at;
      time.from=fade.from;
    }
    result.push(time);
  }
  return result.length ? result : undefined;
}

function opacityAt(layer: Layer, now: number) {
  let value = layer.opacity;
  for (const fade of layer.fades) {
    if (now < fade.at) break;
    const elapsed=now-fade.at;
    if (elapsed+VISUAL_EPSILON_MS>=fade.duration) {
      value=fade.to;
      continue;
    }
    value = fade.timer
      ? (255-Math.trunc(255*Math.floor(elapsed+VISUAL_EPSILON_MS)/fade.duration))/255
      : fade.from + (fade.to-fade.from)*(elapsed/fade.duration);
  }
  return value;
}

// SetBmpMove/SetBmpZoom (0x455ab0/0x455b00) read integer arguments.
// The script VM stores float32 locals and truncates at 0x453e2f.
const f = Math.fround;
const coordinate = (n:number) => Math.trunc(f(n)) || 0;
const centered = (r:number[]) => r.length===4 && r[0]*2+r[2]===1280 && r[1]*2+r[3]===720;
function sineTick(tick:number, frames:number) {
  // Sin (0x454960) rounds the angle before evaluating it.
  const degrees=f(90*tick/frames);
  const radians=f(degrees*f(Math.PI/180));
  return f(frames*f(Math.sin(radians)));
}

function rectAt(layer: Layer, now: number) {
  const { move, x, y, width, height } = layer;
  if (!move) return [x,y,width,height];
  const { start, target, frames } = move;
  // L8 is an integer loop counter. RunEx or the exposure call yields
  // one frame; a second refresh within that tick must reuse the rectangle.
  const tick = Math.max(0,Math.floor((now-move.at+VISUAL_EPSILON_MS)/FRAME));
  if (tick>=frames) return [coordinate(target[0]),coordinate(target[1]),
    coordinate(target[2] ?? width),coordinate(target[3] ?? height)];
  const elapsed = move.sine ? sineTick(tick,frames) : tick;
  if (centered(start) && centered(target)) {
    // The 2001 mask calculates zoom first, then size, then origin.
    // Interpolating the four endpoints directly loses a pixel on ticks
    // 20 and 45 of the initial zoom (L44, L29, L43 in the script).
    const size = (side:number, i:number) => {
      const a=f(start[i]/side-1), b=f(target[i]/side-1);
      const delta=f(f(a-b)*elapsed);
      const scale=f(a-f(delta/frames));
      return f(side+f(side*scale));
    };
    const w=size(1280,2), h=size(720,3);
    return [(1280-w)/2,(720-h)/2,w,h].map(coordinate);
  }
  const rect = start.map((a,i)=>coordinate(a+(target[i]-a)*elapsed/frames));
  return [rect[0],rect[1],rect[2] ?? width,rect[3] ?? height];
}

export function applyOverlay(layers: Layers, r: BnrRec, now=performance.now()) {
  const slot = Number(r.slot);
  if (r.action === "show") {
    layers[slot] = {
      name: String(r.name), z: Number(r.z), atlas: !!r.atlas, created: now,
      blend: 1, opacity: 1, fades: [], x: 0, y: 0, width: 1280, height: 720,
      cx: 0, cy: 0, scale: 1
    };
    return;
  }
  const layer = layers[slot];
  if (!layer) return;
  switch (r.action) {
    case "hide":
      delete layers[slot];
      break;
    case "anchor":
      layer.x = Number(r.x);
      layer.y = Number(r.y);
      break;
    case "scale":
      layer.cx = Number(r.cx);
      layer.cy = Number(r.cy);
      layer.scale = Number(r.scale);
      break;
    case "move":
      layer.move = { at: now, frames: Number(r.frames), sine: !!r.sine,
        start: r.start as number[], target: r.target as number[] };
      break;
    case "fade": {
      // 1007 uses a strict greater-than test on its frame counter.
      const at = now + (r.delay ? Number(r.delay)+1 : 0)*FRAME;
      layer.blend = Number(r.blend);
      // Scene 1007 schedules two fades on the same layer in one loop.
      const from = opacityAt(layer,at);
      if (at === now) {
        layer.opacity = from;
        layer.fades.length = 0;
      }
      layer.fades.push({ at, from, to: Number(r.alpha)/255, duration: Number(r.timerMs??Number(r.frames)*FRAME),
        timer:r.timerMs!==undefined });
      break;
    }
  }
}

export function finishOverlays(layers: Layers) {
  for (const layer of Object.values(layers)) {
    layer.opacity = opacityAt(layer,Infinity);
    layer.fades.length = 0;
    if (layer.move) {
      [layer.x,layer.y,layer.width,layer.height] = rectAt(layer,Infinity);
      delete layer.move;
    }
  }
}

// Layers are local to each story script. Every current group is balanced,
// including across branch boundaries, so legacy saves need no new fields.
export function restoreLayers(program: { visuals?: Record<number,BnrRec[]> }, pc: number, times?:LayerTime[]) {
  const layers: Layers = {};
  const lastFade=new Map<number,Fade>();
  for (const [index,events] of Object.entries(program.visuals ?? {})) {
    if (Number(index) > pc) break;
    for (const r of events) {
      if (r.ev !== "overlay") continue;
      applyOverlay(layers,r,0);
      const slot=Number(r.slot);
      if (r.action==="show" || r.action==="hide") lastFade.delete(slot);
      const fades=layers[slot]?.fades;
      if (fades?.length) lastFade.set(slot,fades[fades.length-1]);
    }
    finishOverlays(layers);
  }
  for (const time of times??[]) {
    const layer=layers[time.slot];
    if (!layer) continue;
    layer.created=-time.age;
    const fade=lastFade.get(time.slot);
    if (fade && time.fadeMs!==undefined && time.from!==undefined && time.fadeMs<fade.duration)
      layer.fades=[{...fade,at:-time.fadeMs,from:time.from}];
  }
  return layers;
}

function frameAt(anim: Animation, ms: number): Frame {
  let tick = Math.floor((Math.max(0,ms)+VISUAL_EPSILON_MS)*anim.fps/1000) % anim.ticks;
  for (const frame of anim.frames) {
    if (tick < frame[6]) return frame;
    tick -= frame[6];
  }
  return anim.frames[0];
}

// The original rain atlas contains tightly cropped half-resolution frames.
// Its per-frame origin compensates for trimming, including asymmetric margins.
export function drawRain(ctx: CanvasRenderingContext2D, m: Manifest, scope: string, ms: number) {
  const name = rainSheet;
  const anim = m.animations?.[name];
  const url = anim && bgUrl(m,scope,name);
  const image = url && getImage(url);
  if (!anim || !image || !image.naturalWidth) return false;
  const [x,y,w,h,dx,dy] = frameAt(anim,ms);
  ctx.drawImage(image,x,y,w,h,640+dx*2,360+dy*2,w*2,h*2);
  return true;
}

// Resolve all slots in z order. The stage reports unfinished layers while
// drawOverlays paints each ready slot at the current script time.
export function prepareOverlays(m:Manifest, scope:string, layers:Layers) {
  return Object.values(layers).sort((a,b)=>a.z-b.z).map(layer=>{
    const url=bgUrl(m,scope,layer.name);
    return {layer,url,image:url ? getImage(url) : undefined};
  });
}

export function drawOverlays(ctx: CanvasRenderingContext2D, m: Manifest,
                             stack: ReturnType<typeof prepareOverlays>, now: number, animated: boolean,
                             weather?: {back?:()=>void; front:()=>void}) {
  let redraw=false;
  // Local snow and petals use z=1 and z=10 in the same render target
  // as scene layers. Persistent snow also precedes foreground steam:
  // both at 0x1043, with higher object IDs (snow) drawn first.
  let back=weather?.back, front=weather?.front;
  for (const {layer,url,image} of stack) {
    if (back && layer.z>1) { back(); back=undefined; }
    if (front && layer.z>10) { front(); front=undefined; }
    if (!image || !image.naturalWidth) {
      if (url) redraw=true;
      continue;
    }
    const time = animated ? now : Infinity;
    if ((layer.move && time+VISUAL_EPSILON_MS<layer.move.at+layer.move.frames*FRAME) ||
        layer.fades.some(f=>time+VISUAL_EPSILON_MS<f.at+f.duration)) redraw=true;
    const opacity = opacityAt(layer,time);
    if (opacity<=0 && layer.blend!==4 && layer.blend!==6) continue;
    const [x,y,w,h] = rectAt(layer,time);
    const anim = layer.atlas ? m.animations?.[layer.name] : undefined;
    if (layer.atlas && !anim) continue; // Never show a raw atlas on old manifests.
    ctx.save();
    if (layer.scale !== 1) {
      ctx.translate(layer.cx, layer.cy);
      ctx.scale(layer.scale,layer.scale);
      ctx.translate(-layer.cx,-layer.cy);
    }
    if (anim) {
      if (animated) redraw=true;
      const [sx,sy,sw,sh,dx,dy] = frameAt(anim,animated ? now-layer.created : 0);
      drawBlended(ctx,layer.blend,opacity,image,sx,sy,sw,sh,x+dx,y+dy,sw,sh);
    } else {
      drawBlended(ctx,layer.blend,opacity,image,x,y,w,h);
    }
    ctx.restore();
  }
  back?.();
  front?.();
  return redraw;
}
