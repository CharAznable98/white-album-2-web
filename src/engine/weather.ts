import type { BnrRec } from "./types";

export const rainSheet="雨640x360";
export const rainTicks=120; // 30 atlas frames, four 60 Hz ticks apiece
const rain=[rainSheet], petals=["sakura1_2","sakura2","sakura3"], snow=["weather"];
export const weatherSheets=(kind:number):readonly string[]=>kind===0 ? rain : kind===1 ? petals : snow;

export interface Weather {
  kind:number;
  sx:number;
  sy:number;
  count:number;
  enabled:boolean;
  // Optional for save slots from before the original bit fields were decoded.
  persistent?:boolean;
  filled?:boolean;
  layer?:number;
  depth?:number;
  variant?:number;
  // Runtime progress at a saved stop, independent of the cue's initial
  // fill bit and current target. Older saves only record the live count.
  live?:number;
  rainTick?:number;
  flight?:string;
}

// Version 1 weather snapshot. The number of live particles bounds every
// read before decoding. The header carries kind/version, signed velocities,
// spawn counter, generator state and fractional simulation time.
export const flightHeader=20;
export const flightStride=(kind:number)=>kind===1?15:kind===3?14:kind===4?25:23;
export function readFlight(w:Weather) {
  const live=w.live;
  if (![1,3,4,6].includes(w.kind) || w.variant || live===undefined || !Number.isInteger(live) ||
      live<0 || live>400 || typeof w.flight!=="string") return;
  const stride=flightStride(w.kind),size=flightHeader+live*stride;
  if (w.flight.length!==4*Math.ceil(size/3)) return;
  try {
    const text=atob(w.flight);
    if (text.length!==size || btoa(text)!==w.flight) return;
    const data=new DataView(Uint8Array.from(text,c=>c.charCodeAt(0)).buffer);
    if (data.getUint8(0)!==(16|w.kind) || data.getUint8(3)!==0 ||
        Math.abs(data.getInt8(1))>100 || Math.abs(data.getInt8(2))>100 ||
        !(Math.abs(data.getFloat64(12,true))<=1)) return;
    for(let i=flightHeader;i<size;i+=stride) {
      if(w.kind===4 || w.kind===6) {
        const phase=data.getFloat32(i+5,true);
        if (data.getUint8(i+4)>3 || !(Math.abs(phase)<1024)) return;
        const a=data.getFloat32(i+13,true),b=data.getFloat32(i+17,true);
        if(w.kind===4) {
          const factor=Math.abs(data.getFloat32(i+21,true));
          if (!(a>=100 && a<1400 && Math.abs(b)<120 && factor>=.4 && factor<=2)) return;
        } else {
          const speed=data.getUint16(i+21,true);
          if (!(Math.abs(a)<65536 && Math.abs(b)<65536 && speed>=100 && speed<500)) return;
        }
        continue;
      }
      const type=data.getUint8(i+12);
      if (w.kind===1 ? type>2 || data.getUint16(i+13,true)>=2304 :
          !(type<16 || type>=192 && type<240 || type>=248)) return;
      for (const offset of [i,i+4]) if (!(Math.abs(data.getFloat32(offset,true))<4096)) return;
      for (const offset of [i+8,i+10]) {
        const speed=data.getUint16(offset,true);
        if (speed<100 || speed>3400) return;
      }
    }
    return data;
  } catch { return; }
}

/** Direct entry to the original title (0x426322..0x426360). Both profiles
 * start 4/5 full, exclude the two near bands and sit behind the logo. */
export function titleSnow(dense:boolean):Weather {
  return {enabled:true,kind:3,sx:0,sy:dense ? 3 : 5,count:dense ? 400 : 200,
    layer:1,persistent:true,filled:true,variant:dense ? 0xe00 : 0x600};
}

/** A new SetWeather always replaces the emitter, even for the same kind.
 * ChangeWeather writes the targets in place, retaining particles in flight.
 * In both PC clients a field equal to -1000 leaves that target untouched. */
export function updateWeather(previous:Weather|null, r:BnrRec):Weather|null {
  if (!r.set && !previous?.enabled) return previous;
  const w = r.set ? {
    kind:Number(r.kind??3), sx:0, sy:10, count:128, enabled:true,
    filled:r.filled===true, layer:2, depth:Number(r.depth??0), persistent:false,
  } : previous!;
  const set = (key:string) => r[key]!=null && r[key]!==-1000;
  if (set("sx")) w.sx=Number(r.sx);
  if (set("sy")) w.sy=Number(r.sy);
  if (set("count")) w.count=Math.min(400,Math.max(0,Number(r.count)));
  if (set("layer")) w.layer=Number(r.layer);
  if (set("mode")) w.persistent=r.mode===1;
  // ChangeWeather writes a zero depth target, but the native updater
  // (40794b) only increments depth when below that target.
  return w;
}
