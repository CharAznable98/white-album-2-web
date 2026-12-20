import type { Scenario } from "./flow";

/** F (152) returns to neutral. FB (153) holds its target until the next cue.
 * A held color is always gray in the original scenarios. */
export type ExposureRGB = [number, number, number];
export type Exposure = {
  from: number;
  target: ExposureRGB;
  attack: number;
  release: number | null;
};

/** Older saves omitted the held brightness. The two L[0] sequences were
 * also exported as zero by an earlier decoder. Only recover unambiguous
 * values on the current straight-line segment, without replaying effects. */
export function restoreExposure(scene:string, program:Scenario | undefined, pc:number, saved?:number) {
  const fallback=saved ?? 128;
  const brokenLocal=saved===0 && (scene==="2402" || scene==="2516");
  if ((saved!==undefined && !brokenLocal) || !program?.visuals || program.ops[pc]?.t!=="line") return fallback;
  const starts=new Set(Object.values(program.entry));
  for(const op of program.ops) if(op.t==="branch") starts.add(op.to);
  for(let i=pc;i>=0;i--) {
    const op=program.ops[i];
    if (program.interludes?.[i] || !["line","speaker","filter","effect"].includes(op.t)) break;
    if (brokenLocal && i!==pc && op.t!=="speaker" && !(op.t==="effect" && op.rec.ev==="voice")) break;
    const cues=program.visuals[i];
    for(let j=(cues?.length??0)-1;j>=0;j--) {
      const cue=cues[j];
      if(cue.ev==="flash" || (cue.ev==="overlayWait" && cue.release)) return fallback;
      if(cue.ev==="exposure") {
        if(brokenLocal && cue.frames!==30) return fallback;
        return Number(cue.value);
      }
    }
    if(starts.has(i)) break;
  }
  return fallback;
}

function duration(frames: number, skip: boolean) {
  if (skip) return 0;
  return frames === -1 ? 15 : frames === -2 ? 30 : Math.max(0, Math.trunc(frames));
}

/** Count 60 Hz updates including the end-of-phase test on the next tick.
 * The client skip check zeros the lengths, not the phase transitions. */
export function exposureFrames(e: Exposure, skip = false) {
  return duration(e.attack, skip) + 1 + (e.release === null ? 0 : duration(e.release, skip) + 1);
}

function mix(a: number, b: number, tick: number, frames: number) {
  // The two integer divisions in 0x40D312..0x40D37C round separately.
  return Math.trunc(a * (frames - tick) / frames) + Math.trunc(b * tick / frames);
}

/** elapsedMs=0 is the first rendered update. Infinity resolves without animation. */
export function exposureRGB(e: Exposure, elapsedMs: number, skip = false): ExposureRGB {
  const tick = 1 + Math.floor(Math.max(0, elapsedMs) * 60 / 1000 + 1e-8);
  const attack = duration(e.attack, skip);
  const [r,g,b] = e.target;
  if (tick <= attack) {
    return [mix(e.from,r,tick,attack), mix(e.from,g,tick,attack), mix(e.from,b,tick,attack)];
  }
  if (e.release === null || tick === attack + 1) return [r,g,b];
  const t = tick - attack - 1;
  const release = duration(e.release, skip);
  if (t >= release) return [128,128,128];
  return [mix(r,128,t,release), mix(g,128,t,release), mix(b,128,t,release)];
}

/** The two scripted overlay loops recalculate L[26] for each iteration
 * starting at L[8]=0. Scene 1002 starts at 256, 1013 clamps at 128.
 * Neither loop has the separately rounded endpoints of an FB tween. */
export function overlayRGB(release: number, elapsedMs: number): ExposureRGB {
  const frame = Math.floor(Math.max(0,elapsedMs) * 60 / 1000 + 1e-8);
  const span = release === 360 ? 128 : 127;
  const value = frame >= release ? 128 : Math.trunc(128 + span - span * frame / release);
  return [value,value,value];
}

const byte = (v: number) => Math.max(0, Math.min(255, Math.trunc(v)));
const diffuse = (v: number) => byte(v*2);
const specular = (v: number) => byte(v*2-256);

/** Diagnostic intensity for a monochrome tint. Rendering uses the separate
 * diffuse and specular terms below, including for colored flashes. */
export function exposureTint([r,g,b]: ExposureRGB) {
  if (r !== g || g !== b) {
    const alpha = Math.max(...[r,g,b].map(v => Math.abs(v-128)/(v<128?128:127)));
    return {color:"rgb("+[r,g,b]+")",alpha};
  }
  if (r === 128) return null;
  return r < 128 ? {color:"#000",alpha:(128-r)/128} : {color:"#fff",alpha:Math.min(1,(r-128)/127)};
}

/** 0x43B290 packs two vertex colors. On the opaque logical canvas a
 * multiply followed by saturated addition reproduces their channel math.
 * Preserve the caller's DPR transform. No readback or CPU pixel loops. */
export function paintExposure(ctx: CanvasRenderingContext2D, rgb: ExposureRGB) {
  const [r,g,b] = rgb;
  if (r === 128 && g === 128 && b === 128) return;
  ctx.save();
  ctx.globalAlpha = 1;
  if (Math.min(r,g,b) < 128) {
    ctx.globalCompositeOperation = "multiply";
    ctx.fillStyle = "rgb("+rgb.map(diffuse)+")";
    ctx.fillRect(0,0,1280,720);
  }
  if (Math.max(r,g,b) > 128) {
    ctx.globalCompositeOperation = "lighter";
    ctx.fillStyle = "rgb("+rgb.map(specular)+")";
    ctx.fillRect(0,0,1280,720);
  }
  ctx.restore();
}
